import type { Request, RequestHandler, Response, Router } from 'express';
import { z, ZodError } from 'zod';
import { requireSshLogAccess, sessionOwner } from './ssh-log-routes.js';
import { requireOpsMutationGuard } from './observability-route-kit.js';
import { registerPlatformOperations } from './platform-operations.js';
import {
  robotBenchmarkInputSchema,
  robotBenchmarkRunInputSchema,
  robotEpisodeClassificationSchema,
  robotEpisodeInputSchema,
  robotPerceptionDiagnosisInputSchema,
  robotSkillInputSchema,
  robotSnapshotInputSchema,
  RobotEpisodeError,
  getConfiguredRobotEpisodeService,
  type RobotEpisodeService,
} from './robot-episode-service.js';
import { ROBOT_EPISODE_API, ROBOT_EPISODE_OPERATIONS } from './robot-episode-operations.js';
import { renderRobotEpisodePage } from './robot-episode-page.js';
import {
  ROBOT_EPISODE_CONTRACT,
  ROBOT_EPISODE_STATUSES,
  ROBOT_FAILURE_LAYERS,
  ROBOT_FAILURE_TYPES,
  ROBOT_PERCEPTION_DIAGNOSIS_SOURCES,
  ROBOT_PERCEPTION_VERDICTS,
  ROBOT_TASK_ENVIRONMENTS,
} from '../../shared/robot-episode.js';
export { ROBOT_EPISODE_API, ROBOT_EPISODE_CONTRACT, ROBOT_EPISODE_OPERATIONS } from './robot-episode-operations.js';
export { getConfiguredRobotEpisodeService } from './robot-episode-service.js';

export type RobotEpisodeRouteOptions = {
  service?: RobotEpisodeService;
  getService?: () => RobotEpisodeService;
  access?: RequestHandler;
  owner?: (req: Request) => string;
};

const emptyInput = z.object({}).strict();
const episodeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const listQuerySchema = z.object({
  status: z.enum(ROBOT_EPISODE_STATUSES).optional(),
  failureType: z.enum(ROBOT_FAILURE_TYPES).optional(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).optional(),
  skillId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/).optional(),
  environment: z.enum(ROBOT_TASK_ENVIRONMENTS).optional(),
  scenarioKey: z.string().trim().min(1).max(128).optional(),
  robotId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
}).strict();
const summaryQuerySchema = z.object({
  skillId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/).optional(),
  environment: z.enum(ROBOT_TASK_ENVIRONMENTS).optional(),
}).strict();
const perceptionListQuerySchema = z.object({
  source: z.enum(ROBOT_PERCEPTION_DIAGNOSIS_SOURCES).optional(),
  verdict: z.enum(ROBOT_PERCEPTION_VERDICTS).optional(),
  experimentId: z.string().trim().min(1).max(100).optional(),
  runId: z.string().trim().min(1).max(100).optional(),
  episodeId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
}).strict();
const exportQuerySchema = z.object({
  sinceRevision: z.coerce.number().int().min(0).optional(),
}).strict();

function failure(res: Response, error: unknown): void {
  if (error instanceof ZodError) {
    res.status(400).json({ ok: false, error: 'robot_episode_invalid_request' });
    return;
  }
  if (error instanceof RobotEpisodeError && /^robot_episode_[a-z0-9_]+$/.test(error.code)) {
    res.status(error.status).json({ ok: false, error: error.code });
    return;
  }
  // File system paths, payloads and internal errors stay server-side.
  res.status(503).json({ ok: false, error: 'robot_episode_unavailable' });
}

export function registerRobotEpisodeRoutes(router: Router, options: RobotEpisodeRouteOptions = {}): void {
  const service = options.getService ?? (() => options.service ?? getConfiguredRobotEpisodeService());
  const access = options.access ?? requireSshLogAccess;
  const owner = options.owner ?? sessionOwner;
  const identity: RequestHandler = (req, res, next) => {
    if (req.opsTenantAccess) {
      res.status(403).json({ ok: false, error: 'robot_episode_operator_scope_required' });
      return;
    }
    const resolved = owner(req);
    if (!resolved.trim() || resolved === 'ops-admin') {
      res.status(403).json({ ok: false, error: 'robot_episode_identity_required' });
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
  const wrap = (handler: (req: Request, res: Response) => unknown, querySchema: z.ZodTypeAny = emptyInput): RequestHandler => async (req, res) => {
    try {
      querySchema.parse(req.query);
      await handler(req, res);
    } catch (error) {
      failure(res, error);
    }
  };
  const reply = (res: Response, data: object, status = 200) =>
    res.status(status).json({ ok: true, contract: ROBOT_EPISODE_CONTRACT, ...data });

  const get = (suffix: string, handler: (req: Request, res: Response) => unknown, querySchema: z.ZodTypeAny = emptyInput) =>
    router.get(ROBOT_EPISODE_API + suffix, access, identity, wrap(handler, querySchema));
  const post = (suffix: string, handler: (req: Request, res: Response) => unknown) =>
    router.post(ROBOT_EPISODE_API + suffix, access, identity, requireOpsMutationGuard, writable, wrap(handler));

  router.get('/ops-observability/robot-episodes', (_req, res) => res.type('html').send(renderRobotEpisodePage()));

  get('/capabilities', (req, res) => reply(res, {
    capabilities: service().capabilities(),
    readOnly: req.header('x-rdk-ops-read-only') === '1',
  }));

  get('/skills', async (req, res) => reply(res, await service().listSkills(owner(req))));
  post('/skills', async (req, res) => {
    const result = await service().registerSkill(owner(req), robotSkillInputSchema.parse(req.body ?? {}));
    reply(res, result, result.created ? 201 : 200);
  });

  get('/episodes', async (req, res) => {
    const filter = listQuerySchema.parse(req.query);
    reply(res, await service().listEpisodes(owner(req), filter));
  }, listQuerySchema);
  post('/episodes', async (req, res) => {
    const result = await service().ingestEpisode(owner(req), robotEpisodeInputSchema.parse(req.body ?? {}));
    reply(res, result, result.created ? 201 : 200);
  });
  get('/episodes/:episodeId/lineage', async (req, res) => {
    reply(res, await service().episodeLineage(owner(req), episodeId.parse(req.params.episodeId)));
  });
  get('/episodes/:episodeId', async (req, res) => {
    reply(res, await service().getEpisode(owner(req), episodeId.parse(req.params.episodeId)));
  });
  post('/episodes/:episodeId/classification', async (req, res) => {
    const body = robotEpisodeClassificationSchema.parse(req.body ?? {});
    const result = await service().confirmFailure(owner(req), episodeId.parse(req.params.episodeId), body);
    reply(res, result);
  });

  get('/summary', async (req, res) => {
    const filter = summaryQuerySchema.parse(req.query);
    reply(res, await service().summary(owner(req), filter));
  }, summaryQuerySchema);

  get('/snapshots', async (req, res) => reply(res, await service().listSnapshots(owner(req))));
  post('/snapshots', async (req, res) => {
    const result = await service().createSnapshot(owner(req), robotSnapshotInputSchema.parse(req.body ?? {}));
    reply(res, result, result.created ? 201 : 200);
  });
  get('/snapshots/:snapshotId', async (req, res) => {
    reply(res, await service().getSnapshot(owner(req), episodeId.parse(req.params.snapshotId)));
  });

  get('/benchmarks', async (req, res) => reply(res, await service().listBenchmarks(owner(req))));
  post('/benchmarks', async (req, res) => {
    const result = await service().createBenchmark(owner(req), robotBenchmarkInputSchema.parse(req.body ?? {}));
    reply(res, result, result.created ? 201 : 200);
  });
  get('/benchmarks/:benchmarkId/runs', async (req, res) => {
    reply(res, await service().listBenchmarkRuns(owner(req), episodeId.parse(req.params.benchmarkId)));
  });
  post('/benchmarks/:benchmarkId/runs', async (req, res) => {
    const result = await service().runBenchmark(
      owner(req),
      episodeId.parse(req.params.benchmarkId),
      robotBenchmarkRunInputSchema.parse(req.body ?? {}),
    );
    reply(res, result, result.created ? 201 : 200);
  });

  get('/perception-diagnoses', async (req, res) => {
    const filter = perceptionListQuerySchema.parse(req.query);
    reply(res, await service().listPerceptionDiagnoses(owner(req), filter));
  }, perceptionListQuerySchema);
  post('/perception-diagnoses', async (req, res) => {
    const result = await service().ingestPerceptionDiagnosis(owner(req), robotPerceptionDiagnosisInputSchema.parse(req.body ?? {}));
    reply(res, result, result.created ? 201 : 200);
  });
  get('/perception-diagnoses/:diagnosisId', async (req, res) => {
    reply(res, await service().getPerceptionDiagnosis(owner(req), episodeId.parse(req.params.diagnosisId)));
  });

  get('/export', async (req, res) => {
    const query = exportQuerySchema.parse(req.query);
    reply(res, await service().exportBundle(owner(req), query.sinceRevision ?? 0));
  }, exportQuerySchema);

  registerPlatformOperations(router, ROBOT_EPISODE_OPERATIONS);
}
