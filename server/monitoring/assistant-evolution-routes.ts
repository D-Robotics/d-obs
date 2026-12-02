import type { Request, RequestHandler, Response, Router } from 'express';
import { z, ZodError } from 'zod';
import {
  AssistantPlaybookRuleSchema,
  buildRehearsalBenchmark,
  distillAssistantSignals,
  normalizeSafeView,
  type AssistantEvalCase,
} from '../evolution/assistant-evolution-policy.js';
import {
  AssistantEvolutionError,
  type AssistantEvolutionService,
} from '../evolution/assistant-evolution-store.js';
import type { RsiFailureInboxService } from '../evolution/rsi-failure-inbox.js';
import {
  ASSISTANT_EVOLUTION_API,
  ASSISTANT_EVOLUTION_CONTRACT,
  ASSISTANT_EVOLUTION_OPERATIONS,
} from './assistant-evolution-operations.js';
import { getConfiguredAssistantEvolutionService } from './assistant-evolution-runtime.js';
import { requireOpsMutationGuard } from './observability-route-kit.js';
import { PLATFORM_OPERATION_METADATA } from './platform-operation-metadata.js';
import { registerPlatformOperations } from './platform-operations.js';
import {
  getConfiguredPlatformAssistantTasks,
  platformAssistantTaskScope,
} from './platform-assistant-task-routes.js';
import type { PlatformAssistantTaskService } from './platform-assistant-tasks.js';
import { getConfiguredRsiFailureInboxService } from './rsi-failure-routes.js';
import { requireSshLogAccess, sessionOwner } from './ssh-log-routes.js';

export {
  ASSISTANT_EVOLUTION_API,
  ASSISTANT_EVOLUTION_CONTRACT,
  ASSISTANT_EVOLUTION_OPERATIONS,
  ASSISTANT_EVOLUTION_EXCLUSIONS,
} from './assistant-evolution-operations.js';

export type AssistantEvolutionRouteOptions = {
  service?: AssistantEvolutionService;
  getService?: () => AssistantEvolutionService;
  tasks?: PlatformAssistantTaskService;
  getTasks?: () => PlatformAssistantTaskService;
  failureInbox?: RsiFailureInboxService;
  getFailureInbox?: () => RsiFailureInboxService;
  catalogOperationIds?: Iterable<string>;
  access?: RequestHandler;
  owner?: (req: Request) => string;
};

const emptyQuery = z.object({}).strict();
const revisionInput = z
  .object({ expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) })
  .strict();

const proposeInput = revisionInput
  .extend({
    mode: z.enum(['auto', 'rehearsal', 'custom']).default('auto'),
    customRule: AssistantPlaybookRuleSchema.optional(),
    disableRuleId: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/)
      .optional(),
  })
  .strict();

const rollbackInput = revisionInput
  .extend({ versionId: z.string().uuid() })
  .strict();

const runtimeInput = revisionInput
  .extend({ enabled: z.boolean() })
  .strict();

const simulateInput = z
  .object({
    message: z.string().max(1_000).optional(),
    view: z.string().max(64).optional(),
    failedOperationId: z.string().max(300).optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    errorCode: z.string().max(64).optional(),
    assistantErrorCode: z.string().max(64).optional(),
    versionId: z.string().uuid().optional(),
  })
  .strict();

function failure(res: Response, error: unknown): void {
  if (error instanceof ZodError) {
    res.status(400).json({ ok: false, error: 'assistant_evo_invalid_request' });
    return;
  }
  if (
    error instanceof AssistantEvolutionError &&
    /^assistant_evo_[a-z0-9_]+$/.test(error.code) &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
  ) {
    res.status(error.status).json({ ok: false, error: error.code });
    return;
  }
  res.status(503).json({ ok: false, error: 'assistant_evo_unavailable' });
}

export function registerAssistantEvolutionRoutes(
  router: Router,
  options: AssistantEvolutionRouteOptions = {},
): void {
  const service =
    options.getService ?? (() => options.service ?? getConfiguredAssistantEvolutionService());
  const tasks =
    options.getTasks ?? (() => options.tasks ?? getConfiguredPlatformAssistantTasks());
  const failureInbox =
    options.getFailureInbox ?? (() => options.failureInbox ?? getConfiguredRsiFailureInboxService());
  const catalogIds = () =>
    options.catalogOperationIds
      ? [...options.catalogOperationIds]
      : Object.keys(PLATFORM_OPERATION_METADATA);
  const access = options.access ?? requireSshLogAccess;
  const owner = options.owner ?? sessionOwner;

  const identity: RequestHandler = (req, res, next) => {
    if (req.opsTenantAccess) {
      res.status(403).json({ ok: false, error: 'assistant_evo_operator_scope_required' });
      return;
    }
    const resolved = owner(req);
    if (!resolved.trim() || resolved === 'ops-admin') {
      res.status(403).json({ ok: false, error: 'assistant_evo_identity_required' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.header('x-rdk-ops-read-only') === '1') res.setHeader('x-rdk-ops-read-only', '1');
    next();
  };

  const writable: RequestHandler = (req, res, next) => {
    if (req.header('x-rdk-ops-read-only') === '1') {
      res.status(403).json({ ok: false, error: 'platform_read_only_operation_denied' });
      return;
    }
    next();
  };

  const wrap =
    (handler: (req: Request, res: Response) => unknown): RequestHandler =>
    async (req, res) => {
      try {
        emptyQuery.parse(req.query);
        await handler(req, res);
      } catch (error) {
        failure(res, error);
      }
    };

  const reply = (req: Request, res: Response, data: object, status = 200) =>
    res.status(status).json({
      ok: true,
      contract: ASSISTANT_EVOLUTION_CONTRACT,
      ...data,
      readOnly: req.header('x-rdk-ops-read-only') === '1',
    });

  const scanSignals = async (req: Request, account: string) => {
    const [exportedTasks, inboxOverview] = await Promise.all([
      tasks()
        .exportCases(platformAssistantTaskScope(req))
        .catch(() => ({ cases: [] })),
      failureInbox()
        .overview(account)
        .catch(() => ({ records: [] })),
    ]);
    return distillAssistantSignals({
      tasks: exportedTasks.cases,
      failureRecords: inboxOverview.records,
      catalogOperationIds: catalogIds(),
    });
  };

  const get = (suffix: string, handler: (req: Request, res: Response) => unknown) =>
    router.get(ASSISTANT_EVOLUTION_API + suffix, access, identity, wrap(handler));
  const post = (
    suffix: string,
    handler: (req: Request, res: Response) => unknown,
    allowReadOnly = false,
  ) =>
    router.post(
      ASSISTANT_EVOLUTION_API + suffix,
      access,
      identity,
      requireOpsMutationGuard,
      ...(allowReadOnly ? [] : [writable]),
      wrap(handler),
    );

  get('/overview', async (req, res) => {
    const account = owner(req);
    const [overview, distilled] = await Promise.all([
      service().overview(account),
      scanSignals(req, account),
    ]);
    reply(req, res, {
      overview,
      signals: distilled.signals,
      signalStats: distilled.stats,
      availableOperations: catalogIds().slice(0, 120),
    });
  });

  get('/signals', async (req, res) => {
    const account = owner(req);
    const distilled = await scanSignals(req, account);
    reply(req, res, {
      signals: distilled.signals,
      stats: distilled.stats,
    });
  });

  post('/propose', async (req, res) => {
    const account = owner(req);
    const parsed = proposeInput.parse(req.body);
    const catalog = catalogIds();
    const distilled = await scanSignals(req, account);

    let cases: AssistantEvalCase[];
    if (parsed.mode === 'rehearsal') {
      cases = buildRehearsalBenchmark(catalog);
    } else if (parsed.mode === 'custom') {
      if (!parsed.customRule && !parsed.disableRuleId) {
        throw new AssistantEvolutionError('assistant_evo_custom_rule_required', 400);
      }
      cases = distilled.cases.length ? distilled.cases : [];
    } else {
      if (!distilled.cases.some((c) => c.slice === 'adaptive')) {
        throw new AssistantEvolutionError('assistant_evo_no_real_signals', 409);
      }
      cases = distilled.cases;
    }

    const overview = await service().propose(account, {
      expectedRevision: parsed.expectedRevision,
      cases,
      catalogOperationIds: catalog,
      customRule: parsed.customRule,
      disableRuleId: parsed.disableRuleId,
    });
    reply(req, res, {
      overview,
      signals: distilled.signals,
      signalStats: distilled.stats,
    });
  });

  post('/replay', async (req, res) => {
    const account = owner(req);
    const parsed = revisionInput.parse(req.body);
    const overview = await service().replay(account, {
      expectedRevision: parsed.expectedRevision,
      catalogOperationIds: catalogIds(),
    });
    reply(req, res, { overview });
  });

  post('/accept', async (req, res) => {
    const account = owner(req);
    const parsed = revisionInput.parse(req.body);
    const overview = await service().accept(account, {
      expectedRevision: parsed.expectedRevision,
      catalogOperationIds: catalogIds(),
    });
    reply(req, res, { overview });
  });

  post('/reject', async (req, res) => {
    const account = owner(req);
    const parsed = revisionInput.parse(req.body);
    const overview = await service().reject(account, {
      expectedRevision: parsed.expectedRevision,
    });
    reply(req, res, { overview });
  });

  post('/rollback', async (req, res) => {
    const account = owner(req);
    const parsed = rollbackInput.parse(req.body);
    const overview = await service().rollback(account, {
      expectedRevision: parsed.expectedRevision,
      versionId: parsed.versionId,
    });
    reply(req, res, { overview });
  });

  post('/runtime', async (req, res) => {
    const account = owner(req);
    const parsed = runtimeInput.parse(req.body);
    const overview = await service().setRuntimeEnabled(account, {
      expectedRevision: parsed.expectedRevision,
      enabled: parsed.enabled,
    });
    reply(req, res, { overview });
  });

  post(
    '/simulate',
    async (req, res) => {
      const account = owner(req);
      const parsed = simulateInput.parse(req.body ?? {});
      const simulation = await service().simulate(account, {
        message: parsed.message,
        view: normalizeSafeView(parsed.view),
        failedOperationId: parsed.failedOperationId?.trim() || undefined,
        httpStatus: parsed.httpStatus,
        errorCode: parsed.errorCode?.trim() || undefined,
        assistantErrorCode: parsed.assistantErrorCode?.trim() || undefined,
        versionId: parsed.versionId,
      });
      reply(req, res, { simulation });
    },
    true,
  );

  registerPlatformOperations(router, ASSISTANT_EVOLUTION_OPERATIONS);
}
