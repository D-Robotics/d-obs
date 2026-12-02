import { z } from 'zod';
import type { Request, RequestHandler, Response } from 'express';
import { DataCenterError, type DataCenterService } from './data-center-service.js';
import { observabilityRequestCorrelationId, resolveTraceAccess } from './observability-route-kit.js';
import { sessionOwner } from './ssh-log-routes.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import { getRunObservability, type RunObservabilityDetail } from '../observability/run-observability-service.js';
import { createCentralPostgresTelemetryAuditGuard } from '../observability/governance-postgres-audit-sink.js';

const input = z.object({
  locator: z.string().trim().min(1).max(4096),
  project: z.string().trim().min(1).max(120),
  datasetName: z.string().trim().min(1).max(160),
  expectedBehavior: z.string().trim().min(1).max(500),
}).strict();

export function projectTraceRegressionCase(detail: RunObservabilityDetail, expectedBehavior: string) {
  const { run, coverage } = detail;
  if (!['error', 'failed', 'timeout', 'completed_partial'].includes(run.outcome)) {
    throw new DataCenterError('data_center_trace_case_requires_failure', 409);
  }
  const expectation = sanitizeOpsSummary(expectedBehavior, 500);
  if (!expectation) throw new DataCenterError('data_center_trace_case_expected_behavior_required');
  return {
    contract: 'rdk.trace-regression-case.v1' as const,
    reviewed: true as const,
    source: {
      runRef: run.runRef,
      environment: run.environment,
      outcome: run.outcome,
      startedAt: run.startedAt,
      studioVersion: run.producer.studioVersion,
      mossVersion: run.producer.mossVersion,
      elapsedMs: Number.isFinite(run.elapsedMs) && run.elapsedMs > 0 ? run.elapsedMs : null,
      firstTextMs: Number.isFinite(run.firstTextMs) && run.firstTextMs > 0 ? run.firstTextMs : null,
      coverage: coverage.state,
    },
    expectedBehavior: expectation,
  };
}

export function saveTraceRegressionCase(
  service: () => DataCenterService,
  reply: (res: Response, data: object, status?: number) => unknown,
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    const owner = sessionOwner(req);
    if (!owner.startsWith('sso:')) throw new DataCenterError('data_center_identity_required', 403);
    const reviewed = input.parse(req.body);
    const { actor, accessScope, accountScopeId } = resolveTraceAccess(req, reviewed.locator);
    if (!actor) throw new DataCenterError('data_center_trace_case_not_found', 404);
    const audit = createCentralPostgresTelemetryAuditGuard();
    const receipt = {
      actorId: actor.actorId, actorRole: actor.role, accountScopeId,
      action: 'read' as const, targetType: 'run' as const, targetIdentifier: reviewed.locator,
      purposeCode: 'operations_trace_review', requestCorrelationId: observabilityRequestCorrelationId(req),
    };
    if (!accessScope) {
      await audit.append({ ...receipt, accountScopeId: accountScopeId || 'unresolved-scope',
        action: 'access_denial', decision: 'denied', result: 'denied' });
      throw new DataCenterError('data_center_trace_case_not_found', 404);
    }
    await audit.append({ ...receipt, decision: 'allowed', result: 'authorized' });
    const lookup = await getRunObservability(reviewed.locator, accessScope);
    if (lookup.status !== 'found') {
      await audit.append({ ...receipt, decision: 'denied', result: 'denied' });
      throw new DataCenterError('data_center_trace_case_not_found', 404);
    }
    await audit.append({ ...receipt, decision: 'allowed', result: 'completed' });
    const data = projectTraceRegressionCase(lookup.detail, reviewed.expectedBehavior);
    const archived = await service().archiveTraceRegressionCase(owner, {
      datasetName: reviewed.datasetName, project: reviewed.project,
      bytes: Buffer.from(JSON.stringify(data, null, 2) + '\n'),
    });
    reply(res, archived, archived.reused ? 200 : 201);
  };
}

/** This explicit review and pin action requires a stable signed-in SSO owner. */
export const requireTraceRegressionSession: RequestHandler = (req, res, next) => {
  if (sessionOwner(req).startsWith('sso:')) next();
  else res.status(403).json({ ok:false, error:'data_center_identity_required' });
};
