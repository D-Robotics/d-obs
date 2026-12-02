import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { grantDelegatedOpsRequest, isOpsAdminRequest } from './observability-access.js';
import { getSessionSsoUser } from './observability-access-adapter.js';
import { recordOpsConfigurationAudit } from './observability-store.js';
import { findMembership } from './tenant-members-store.js';

const readMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const readOnlyPost = new Set(['/api/ops/observability/boards/query']);
const resourceKeys = ['board', 'panel', 'strategy', 'window', 'member'] as const;

function editResultReference(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const response = body as Record<string, unknown>;
  for (const key of resourceKeys) {
    const resource = response[key] as { id?: unknown; ssoUserId?: unknown } | undefined;
    const id = key === 'member' ? resource?.ssoUserId : resource?.id;
    if ((typeof id === 'number' || typeof id === 'string') && /^[A-Za-z0-9_.@:-]{1,128}$/.test(String(id))) {
      return `${key}=${id}`;
    }
  }
  return undefined;
}

/** Give members of the configured tenant the workbench's existing operator role. */
export const observabilityTenantOperator: RequestHandler = async (req, res, next) => {
  const tenant = process.env.RDK_OBSERVABILITY_OPERATOR_TENANT?.trim();
  if (!tenant || !/^\/api\/ops\//i.test(req.path)) return next();

  const user = getSessionSsoUser(req);
  if (!user?.id) return next();
  if (!isOpsAdminRequest(req)) {
    if (req.header('x-tenant-token')) return next();
    const membership = await findMembership(tenant, user.id).catch(() => null);
    if (!membership) return next();
    grantDelegatedOpsRequest(req);
    res.setHeader('Cache-Control', 'no-store');
  }

  const path = req.path.replace(/\/$/, '');
  if (readMethods.has(req.method) || /^\/api\/ops\/auth(?:\/|$)/i.test(path)
      || (req.method === 'POST' && readOnlyPost.has(path.toLowerCase()))) {
    return next();
  }

  const auditId = randomUUID();
  const actor = user.id;
  // Use the request path only. Query strings, credentials and edit payloads
  // stay out of the general audit. Domain handlers keep their own change details.
  const target = `${req.method} ${path.slice(0, 360)}`;
  const details = { auditId, actorId: actor, target };
  try {
    await recordOpsConfigurationAudit({
      actor, action: 'operator_edit_requested', summary: `提交 ${target} · ${auditId}`, details,
    });
  } catch {
    res.status(503).json({ ok: false, error: 'observability_edit_audit_unavailable' });
    return;
  }

  res.setHeader('X-RDK-Ops-Audit-Id', auditId);
  let resource: string | undefined;
  const json = res.json;
  res.json = function (body: unknown) {
    if (this.statusCode >= 200 && this.statusCode < 300) resource = editResultReference(body);
    return json.call(this, body);
  };
  let resultRecorded = false;
  const recordResult = (status: number | null) => {
    if (resultRecorded) return;
    resultRecorded = true;
    const result = status === null ? '响应中断，结果待核对' : `HTTP ${status}`;
    void recordOpsConfigurationAudit({
      actor, action: 'operator_edit_result',
      summary: [target, resource, result, auditId].filter(Boolean).join(' · '),
      details: { ...details, status, resource },
    }).catch(() => {
      console.error('[observability-edit-audit] result unavailable', auditId, status);
    });
  };
  res.once('finish', () => recordResult(res.statusCode));
  res.once('close', () => recordResult(res.writableFinished ? res.statusCode : null));
  next();
};
