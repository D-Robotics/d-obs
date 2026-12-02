/** Shared operations-admin gate for the observability routes and action API. */
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

import {
  deploymentAllowsAnonymousLocalOperator,
  getSessionSsoUser,
  isMultiUserWebDeployment,
} from './observability-access-adapter.js';

function adminTokenMatches(provided: string): boolean {
  const expected = String(process.env.RDK_CREDITS_ADMIN_TOKEN ?? '').trim();
  if (!expected || !provided) return false;
  const actualBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

/**
 * A caller that presents an admin-token header is making an explicit
 * credentialed request.  Treat a malformed/incorrect token as a hard denial,
 * even on single-user deployments where an absent token is intentionally
 * allowed for the local operator.  Keeping this distinction here lets the
 * public bootstrap dispatch token-only requests before the global SSO gate
 * without accidentally turning an invalid credential into anonymous access.
 */
export function hasInvalidAdminToken(req: Request): boolean {
  const provided = String(req.header('x-admin-token') ?? '').trim();
  if (!provided || adminTokenMatches(provided)) return false;
  // A browser may retain a stale token header while carrying a valid SSO
  // session.  In that case the session remains the source of authority; the
  // token must not shadow a legitimate authenticated request.  Token-only
  // callers have no session and still fail closed below.
  return !getSessionSsoUser(req);
}

function opsAdminUserIds(): Set<string> {
  return new Set(
    String(process.env.RDK_FLYWHEEL_ADMIN_USER_IDS ?? '')
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

const delegatedOpsRequests = new WeakSet<Request>();

/** The router grants this only after resolving a permitted route and SSO membership. */
export function grantDelegatedOpsRequest(req: Request): void {
  delegatedOpsRequests.add(req);
}

export function isDelegatedOpsRequest(req: Request): boolean {
  return delegatedOpsRequests.has(req);
}

/**
 * Operations access is intentionally independent of the central-store
 * feature flag: the caller may need a clear 403/503 from either route family.
 * In multi-user deployments only the constant-time admin token or an
 * explicitly configured SSO administrator is accepted.
 */
export function isOpsAdminRequest(req: Request): boolean {
  if (isDelegatedOpsRequest(req)) return true;
  const providedToken = String(req.header('x-admin-token') ?? '').trim();
  if (providedToken) {
    if (adminTokenMatches(providedToken)) return true;
    const sessionUser = getSessionSsoUser(req);
    if (!sessionUser) return false;
    return !isMultiUserWebDeployment() || opsAdminUserIds().has(sessionUser.id);
  }
  if (isMultiUserWebDeployment()) {
    const user = getSessionSsoUser(req);
    return Boolean(user && opsAdminUserIds().has(user.id));
  }
  // Single-user mode is anonymous only when the listener is actually bound to
  // loopback.  `SSO_REQUIRED=0` is not a network trust boundary: if a desktop
  // or local-dev process is deliberately exposed on LAN/0.0.0.0, an unauthenticated
  // caller must not gain access to the action/remediation surface.
  return deploymentAllowsAnonymousLocalOperator();
}

export function resolveOpsActorId(req: Request): string {
  const user = getSessionSsoUser(req);
  if (user) return user.email || user.name || user.id;
  return adminTokenMatches(String(req.header('x-admin-token') ?? '')) ? 'admin-token' : 'ops-admin';
}

/**
 * 租户只读访问：x-tenant-token 命中 studio_obs_tenants 的活跃 token（哈希
 * 查找）。租户身份与运营管理员互斥——带 admin token 的请求按管理员处理，
 * 不会同时获得租户作用域；租户 token 只授予本租户检查/事故/通知的只读视图。
 *
 * SSO 组员身份（source: 'member'）：请求携带有效主站会话与 x-rdk-obs-tenant
 * 头，且该用户是此租户的组员时，同样落进 opsTenantAccess——下游复用租户
 * 数据过滤链路；owner 角色额外获得组员管理与本租户探针 token 轮换权限。
 */
export interface ResolvedTenantAccess {
  tenantId: string;
  displayName: string;
  /** SSO 组员通道携带的角色；租户探针 token 通道无此字段。 */
  role?: 'owner' | 'member';
  /** 身份来源：'token' = 租户探针 token；'member' = SSO 组员。 */
  source: 'token' | 'member';
}

export async function resolveTenantTokenAccess(
  req: Request,
): Promise<ResolvedTenantAccess | null> {
  const { findTenantByToken } = await import('./tenant-store.js');
  // 数据库不可用时凭证无法验证，fail-closed 返回 null（调用方按 401 处理），
  // 不让异常穿透 async handler 造成进程崩溃。
  const tenant = await findTenantByToken(String(req.header('x-tenant-token') ?? '').trim()).catch(
    () => null,
  );
  return tenant ? { tenantId: tenant.tenantId, displayName: tenant.displayName, source: 'token' } : null;
}

/** SSO 组员作用域：主站会话 + x-rdk-obs-tenant 头 → 查 studio_obs_tenant_members。 */
export async function resolveTenantMemberAccess(
  req: Request,
): Promise<ResolvedTenantAccess | null> {
  const user = getSessionSsoUser(req);
  if (!user?.id) return null;
  const tenantId = String(req.header('x-rdk-obs-tenant') ?? '').trim();
  if (!tenantId) return null;
  const { findMembership } = await import('./tenant-members-store.js');
  // 数据库不可用 fail-closed：返回 null（调用方拒绝），异常不上抛。
  const membership = await findMembership(tenantId, user.id).catch(() => null);
  if (!membership) return null;
  return {
    tenantId: membership.tenantId,
    displayName: membership.tenantDisplayName,
    role: membership.role,
    source: 'member',
  };
}

export function hasInvalidTenantToken(req: Request): boolean {
  const provided = String(req.header('x-tenant-token') ?? '').trim();
  // 没带租户 token → 不影响；带了格式合法但（此刻）不匹配任何活跃租户的
  // token → 显式拒绝，不允许退化成匿名/管理员访问。真实匹配判定在
  // resolveTenantTokenAccess（异步查库）；这里只拦截"带错凭证还期待访问"。
  return provided.length > 0 && !getSessionSsoUser(req) && !adminTokenMatches(provided)
    ? true
    : false;
}
