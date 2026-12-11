import type { Request, Response, Router } from 'express';
import {
  isOpsAdminRequest,
  requireObservabilityAccess,
  requireObservabilityAccessTenantAware,
  resolveAdminTenantScope,
  tenantScopeGate,
} from './observability-route-kit.js';
import { telemetryGovernanceProtectedReadsReady } from '../observability/governance-runtime-service.js';
import { loadAlertConfig } from './alert-config.js';
import { readGatewayAudit } from './gateway-audit-traffic.js';
import { resolveGatewayTraceLinks } from './gateway-trace-links.js';
import { getOpsIncidentOccurrence } from './observability-store.js';
import { getOpsObservabilityPool } from './ops-observability-pool.js';
import { alertEvidenceTimestamp, readAlertEvidenceSnapshot } from './studio-alert-evidence-store.js';
import { InvalidTokenBudgetPointError, readTokenBudgetEvidence, TOKEN_BUDGET_RULE } from './studio-alert-token-budget-evidence.js';
import { InvalidToolFailureGroup, readToolFailureEvidence } from './studio-alert-tool-failure-evidence.js';
import { InvalidSkillHitPoint, readCurrentSkillHitAnchor, readSkillHitEvidence, SKILL_HIT_RULE } from './studio-alert-skill-hit-evidence.js';

const GATEWAY_QUALITY_RULE = 'gateway-request-quality';

function platformGatewayView(req: Request): boolean {
  return !req.opsTenantAccess && (req.query.tenant === undefined || req.query.tenant === 'platform') && isOpsAdminRequest(req);
}


export function registerAlertEvidenceRoutes(router: Router): void {
  router.get('/api/ops/observability/gateway/traffic',
    requireObservabilityAccess,
    async (req: Request, res: Response) => {
      if (!platformGatewayView(req)) {
        res.status(404).json({ ok: false, error: 'gateway_traffic_not_found' });
        return;
      }
      try {
        const { rules } = await loadAlertConfig();
        const rule = rules[GATEWAY_QUALITY_RULE];
        const toMs = Date.now();
        const fromMs = toMs - rule.windowMinutes * 60_000;
        const { traffic, collectorAge } = await readGatewayAudit({ fromMs, toMs, minSamples: rule.minSamples });
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, traffic, collectorAge, stale: collectorAge === null || collectorAge >= rules['gateway-audit-freshness'].threshold, windowStart: new Date(fromMs).toISOString(), windowEnd: new Date(toMs).toISOString() });
      } catch {
        res.status(503).json({ ok: false, error: 'gateway_traffic_unavailable' });
      }
    });

  router.get('/api/ops/observability/alerts/:alertKey/evidence',
    tenantScopeGate,
    requireObservabilityAccessTenantAware,
    async (req: Request, res: Response) => {
      const rawAt = req.query.at;
      const at = rawAt === undefined ? undefined : alertEvidenceTimestamp(rawAt);
      if (rawAt !== undefined && (!at || typeof rawAt !== 'string')) {
        res.status(400).json({ ok: false, error: 'invalid_alert_evidence_time' });
        return;
      }
      try {
        const tenantId = req.opsTenantAccess?.tenantId ?? await resolveAdminTenantScope(req) ?? 'platform';
        const alertKey = String(req.params.alertKey);
        if (req.query.view === 'gateway-traffic') {
          if (alertKey !== GATEWAY_QUALITY_RULE || tenantId !== 'platform' || !platformGatewayView(req)) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const rawOpened = req.query.opened;
          const opened = typeof rawOpened === 'string' ? alertEvidenceTimestamp(rawOpened) : null;
          if (rawOpened !== undefined && (!opened || at)) {
            res.status(400).json({ ok: false, error: 'invalid_alert_evidence_time' });
            return;
          }
          let bounds: { from: string; through: string } | undefined;
          if (opened) {
            const occurrence = await getOpsIncidentOccurrence(alertKey, opened, tenantId, null);
            const through = occurrence?.incident.resolvedAt ?? occurrence?.incident.lastSeenAt;
            if (!through) {
              res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
              return;
            }
            bounds = { from: opened, through };
          }
          const snapshot = await readAlertEvidenceSnapshot(await getOpsObservabilityPool(), alertKey, at ?? undefined, tenantId, bounds);
          if (!snapshot) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          let gatewayTraffic = snapshot.evidence.gatewayTraffic;
          let traceLinks = {};
          const canReadTraces = telemetryGovernanceProtectedReadsReady();
          if (!gatewayTraffic || (canReadTraces && gatewayTraffic.failureSamples?.some(sample => sample.sampleRef))) {
            // Re-read only the original window for private Trace context. Never
            // accept a raw Trace identifier from a URL or disclose it in the response.
            const fromMs = Date.parse(snapshot.evidence.windowStart);
            const toMs = Date.parse(snapshot.evidence.windowEnd);
            const result = await readGatewayAudit({ fromMs, toMs, historical: true }).catch(() => undefined);
            if (!gatewayTraffic && result?.traffic.routes.length) {
              gatewayTraffic = result.traffic;
              snapshot.evidence.source = 'historical-reconstruction';
            }
            if (canReadTraces && gatewayTraffic?.failureSamples && result?.traceParents.size) {
              traceLinks = await resolveGatewayTraceLinks(await getOpsObservabilityPool(), gatewayTraffic.failureSamples, result.traceParents).catch(() => ({}));
            }
          }
          res.setHeader('Cache-Control', 'no-store');
          res.json({ ok: true, ...snapshot, gatewayTraffic: gatewayTraffic ?? null, traceLinks });
          return;
        }
        if (req.query.view === 'skill-hit') {
          if (alertKey !== SKILL_HIT_RULE || tenantId !== 'platform' || req.opsTenantAccess ||
              (req.query.tenant !== undefined && req.query.tenant !== 'platform') || !isOpsAdminRequest(req)) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const rawPoint = req.query.point;
          const point = typeof rawPoint === 'string' ? alertEvidenceTimestamp(rawPoint) : null;
          if (rawPoint !== undefined && !point) throw new InvalidSkillHitPoint();
          const rawAnchor = req.query.asOf;
          const requestedAnchor = typeof rawAnchor === 'string' ? alertEvidenceTimestamp(rawAnchor) : null;
          if (rawAnchor !== undefined && (!requestedAnchor || at)) throw new InvalidSkillHitPoint();
          const pool = await getOpsObservabilityPool();
          const currentAnchor = !at ? await readCurrentSkillHitAnchor(pool, requestedAnchor ?? undefined) : null;
          const snapshot = currentAnchor ? null : await readAlertEvidenceSnapshot(pool, alertKey, at ?? undefined, tenantId);
          const anchor = currentAnchor ?? snapshot?.evidence.windowEnd;
          if (!anchor || (requestedAnchor && !currentAnchor)) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const skillHit = await readSkillHitEvidence(pool, anchor,
            point ?? undefined, telemetryGovernanceProtectedReadsReady());
          res.setHeader('Cache-Control', 'no-store');
          res.json({ ok: true, alertKey, occurredAt: snapshot?.occurredAt ?? null, currentAnchor, skillHit });
          return;
        }
        if (req.query.view === 'tool-failures') {
          if (alertKey !== 'tool-failure-repeat' || tenantId !== 'platform' || req.opsTenantAccess ||
              (req.query.tenant !== undefined && req.query.tenant !== 'platform') || !isOpsAdminRequest(req)) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const group = req.query.group;
          if (group !== undefined && (typeof group !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(group))) {
            throw new InvalidToolFailureGroup();
          }
          const pool = await getOpsObservabilityPool();
          const snapshot = await readAlertEvidenceSnapshot(pool, alertKey, at ?? undefined, tenantId);
          if (!snapshot) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const toolFailures = await readToolFailureEvidence(pool, snapshot, group, telemetryGovernanceProtectedReadsReady());
          res.setHeader('Cache-Control', 'no-store');
          res.json({ ok: true, ...snapshot, toolFailures });
          return;
        }
        if (req.query.view === 'token-budget') {
          const platformView = req.query.tenant === undefined || req.query.tenant === 'platform';
          if (alertKey !== TOKEN_BUDGET_RULE || !platformView || tenantId !== 'platform' ||
              req.opsTenantAccess || !isOpsAdminRequest(req)) {
            res.status(404).json({ ok: false, error: 'token_budget_evidence_not_found' });
            return;
          }
          const hours = req.query.hours === undefined || req.query.hours === '24' ? 24 :
            req.query.hours === '2' ? 2 : req.query.hours === '168' ? 168 : null;
          if (hours === null) {
            res.status(400).json({ ok: false, error: 'invalid_token_budget_hours' });
            return;
          }
          const point = req.query.point === undefined ? undefined :
            typeof req.query.point === 'string' ? alertEvidenceTimestamp(req.query.point) : null;
          if (point === null) {
            res.status(400).json({ ok: false, error: 'invalid_token_budget_point' });
            return;
          }
          const pool = await getOpsObservabilityPool();
          const snapshot = at ? await readAlertEvidenceSnapshot(pool, alertKey, at, tenantId) : undefined;
          if (snapshot === null) {
            res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
            return;
          }
          const tokenBudget = await readTokenBudgetEvidence(pool, {
            hours, point, snapshot,
            includeRunReferences: req.query.summary !== '1' && telemetryGovernanceProtectedReadsReady(),
          });
          if (!tokenBudget) {
            res.status(404).json({ ok: false, error: 'token_budget_evidence_not_found' });
            return;
          }
          res.setHeader('Cache-Control', 'no-store');
          res.json({ ok: true, alertKey, occurredAt: snapshot?.occurredAt ?? tokenBudget.asOf,
            ...(snapshot ? { evidence: snapshot.evidence } : {}), tokenBudget });
          return;
        }
        const snapshot = await readAlertEvidenceSnapshot(await getOpsObservabilityPool(), alertKey, at ?? undefined, tenantId);
        if (!snapshot) {
          res.status(404).json({ ok: false, error: 'alert_evidence_not_found' });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, ...snapshot });
      } catch (error) {
        if (error instanceof InvalidSkillHitPoint) {
          res.status(400).json({ ok: false, error: 'invalid_skill_hit_point' });
        } else if (error instanceof InvalidToolFailureGroup) {
          res.status(400).json({ ok: false, error: 'invalid_tool_failure_group' });
        } else if (error instanceof InvalidTokenBudgetPointError) {
          res.status(400).json({ ok: false, error: 'invalid_token_budget_point' });
        } else {
          res.status(503).json({ ok: false, error: 'alert_evidence_unavailable' });
        }
      }
    });
}
