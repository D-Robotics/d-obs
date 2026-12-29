/**
 * 异地拨测心跳摄取（多团队版）。
 *
 * 入口位于 /api/health/external-probe-report（SSO 公共豁免范围），必须携带
 * 独立 256-bit 探针 token：
 *  - 平台自带探针：x-rdk-external-probe-token（token 文件，常量时间比较），
 *    写入归属 'platform'；
 *  - 租户探针：x-rdk-tenant-probe-token（库内哈希查找，60s 缓存），写入归属
 *    该租户。两类 token 同为 64-hex；先匹配平台 token，再走租户查找，两者
 *    命中任一才接受上报，否则 401。
 *
 * 只接受固定检查 key、布尔状态、计数和短摘要。租户上报的 alert_key 统一
 * 命名空间化为 `t.<tenantId>.<key>`，与平台自身的裸 key 互不冲突。
 */
import { addMissingColumn } from './overview-queries.js';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sanitizeOpsSummary } from './ops-event-store.js';
import { ensureIncidentOperationsSchema } from './observability-store.js';
import { findTenantByToken, listTenants, validTenantId } from './tenant-store.js';

const TOKEN_PATH =
  String(process.env.RDK_EXTERNAL_PROBE_TOKEN_PATH ?? '').trim() ||
  '/var/lib/rdstudio-alert-worker/external-probe-token';
const ALLOWED_KEYS = new Set([
  'external-dns',
  'external-tls',
  'external-health',
  'external-entry-asset',
]);

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export interface ProbeReportIdentity {
  /** 'platform' 或租户 tenantId。 */
  scopeId: string;
  source: string;
}

type Pool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

let cachedToken = '';
let cachedTokenAt = 0;
async function fileToken(): Promise<string> {
  if (cachedToken && Date.now() - cachedTokenAt < 60_000) return cachedToken;
  const token = String(await readFile(TOKEN_PATH, 'utf8')).trim();
  if (!TOKEN_PATTERN.test(token)) throw new Error('external probe token is not configured');
  cachedToken = token;
  cachedTokenAt = Date.now();
  return token;
}

async function platformTokenMatches(provided: string): Promise<boolean> {
  try {
    return sameToken(provided, await fileToken());
  } catch {
    return false;
  }
}

function sameToken(actual: string, expected: string): boolean {
  return TOKEN_PATTERN.test(actual) && TOKEN_PATTERN.test(expected) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

async function dedicatedProbeIdentity(provided: string): Promise<ProbeReportIdentity | null> {
  const scopeId = process.env.RDK_TENANT_PROBE_REPORT_ONLY_SCOPE?.trim();
  const path = process.env.RDK_TENANT_PROBE_REPORT_ONLY_TOKEN_FILE?.trim();
  if (!path?.startsWith('/') || !validTenantId(scopeId) || !TOKEN_PATTERN.test(provided)) return null;
  const expected = (await readFile(path, 'utf8')).trim();
  if (!sameToken(provided, expected)) return null;
  // Deployment-owned monitor identity. This credential is accepted only at
  // probe ingestion, including when interactive tenant access is disabled.
  return (await listTenants()).some(tenant => tenant.tenantId === scopeId)
    ? { scopeId, source: `tenant:${scopeId}` } : null;
}

/** 兼容旧签名：平台自带探针 token 校验。 */
export async function externalProbeTokenMatches(provided: unknown): Promise<boolean> {
  const actual = String(provided ?? '').trim();
  if (!TOKEN_PATTERN.test(actual)) return false;
  return platformTokenMatches(actual);
}

/**
 * 解析一次上报的身份：平台 token → platform；否则按租户 token 哈希查找。
 * 返回 null 表示两类凭证都不匹配（401）。租户查找失败（数据库不可用等）
 * 视为凭证无法验证，fail-closed 返回 null，不得让异常穿透到 Express 的
 * async handler 造成进程崩溃。
 */
export async function resolveProbeReportIdentity(
  platformHeader: unknown,
  tenantHeader: unknown,
  options: { allowReportOnlyCredential?: boolean } = {},
): Promise<ProbeReportIdentity | null> {
  const platform = String(platformHeader ?? '').trim();
  if (platform && TOKEN_PATTERN.test(platform) && (await platformTokenMatches(platform))) {
    return { scopeId: 'platform', source: '106.53' };
  }
  const provided = String(tenantHeader ?? '').trim();
  if (options.allowReportOnlyCredential) {
    const dedicated = await dedicatedProbeIdentity(provided).catch(() => null);
    if (dedicated) return dedicated;
  }
  try {
    const tenant = await findTenantByToken(provided);
    if (tenant) return { scopeId: tenant.tenantId, source: `tenant:${tenant.tenantId}` };
  } catch {
    // 租户 token 校验依赖数据库；数据库不可用时无法区分"错 token"和
    // "暂时查不到"，一律拒绝该凭证。
  }
  return null;
}

export interface ExternalProbeReport {
  generatedAt: string;
  source: '106.53';
  checks: Array<{
    key: string;
    title: string;
    enabled: boolean;
    ok: boolean;
    active: boolean;
    failures: number;
    successes: number;
    detail: string;
  }>;
}

export function parseExternalProbeReport(value: unknown): ExternalProbeReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const generatedAt = String(input.generatedAt ?? '').trim();
  if (!Number.isFinite(Date.parse(generatedAt))) return null;
  if (input.source !== '106.53' || !Array.isArray(input.checks)) return null;
  const checks: ExternalProbeReport['checks'] = [];
  for (const raw of input.checks.slice(0, 8)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const key = String(item.key ?? '').trim();
    if (
      !ALLOWED_KEYS.has(key) ||
      typeof item.enabled !== 'boolean' ||
      typeof item.ok !== 'boolean' ||
      typeof item.active !== 'boolean'
    ) {
      return null;
    }
    checks.push({
      key,
      title: sanitizeOpsSummary(item.title, 120) || key,
      enabled: item.enabled,
      ok: item.ok,
      active: item.active,
      failures: Math.max(0, Math.min(1000, Math.floor(Number(item.failures) || 0))),
      successes: Math.max(0, Math.min(1000, Math.floor(Number(item.successes) || 0))),
      detail: sanitizeOpsSummary(item.detail, 300),
    });
  }
  if (checks.length !== ALLOWED_KEYS.size || new Set(checks.map((item) => item.key)).size !== checks.length) {
    return null;
  }
  return { generatedAt: new Date(generatedAt).toISOString(), source: '106.53', checks };
}

let poolReady: Promise<Pool> | null = null;
async function pool(): Promise<Pool> {
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  if (!connectionString) throw new Error('central database is not configured');
  if (!poolReady) {
    poolReady = (async () => {
      const pgMod = (await import('pg' as string)) as {
        default: { Pool: new (cfg: { connectionString: string; max?: number }) => Pool };
      };
      return new pgMod.default.Pool({ connectionString, max: 2 });
    })().catch((error) => {
      poolReady = null;
      throw error;
    });
  }
  return poolReady;
}

/** 租户行的 alert_key 命名空间：t.<tenantId>.<checkKey>。 */
export function tenantAlertKey(tenantId: string, checkKey: string): string {
  return `t.${tenantId}.${checkKey}`;
}

export async function ensureTenantColumns(p: Pool): Promise<void> {
  await p.query(
    `create table if not exists public.studio_external_probe_status (
       tenant_id text not null default 'platform',
       source text not null,
       reported_at timestamptz not null,
       status text not null,
       checks jsonb not null default '[]'::jsonb,
       primary key (tenant_id, source)
     )`,
  );
  // 旧部署升级：表可能以旧形态存在（无 tenant_id 列，主键可能是单列
  // source、也可能整个没有主键）。先补列，再处理主键，顺序不能反：
  // 复合 PK 引用 tenant_id，列缺失时 add primary key 会失败。
  // This also runs on every probe. An unconditional ALTER queues all later
  // catalog reads behind pg_dump's shared lock, even on an up-to-date table.
  await p.query(addMissingColumn('studio_external_probe_status', 'tenant_id', "text not null default 'platform'"));
  // 每分钟拨测都会走到这里：先查现有主键再决定是否补建，
  // 否则 PG 服务端每次都会把 42P16 写进日志（应用层吞掉也挡不住）。
  const pkRows = await p
    .query(
      `select conname, pg_get_constraintdef(oid) as def
         from pg_catalog.pg_constraint
        where conrelid = 'public.studio_external_probe_status'::regclass
          and contype = 'p'`,
    )
    .catch(() => ({ rows: [] as { conname: unknown; def: unknown }[] }));
  for (const row of pkRows.rows) {
    const name = String(row.conname);
    const def = String(row.def);
    // 只删不含 tenant_id 的旧单列主键；复合主键保留。
    if (/studio_external_probe_status/.test(name) && !def.includes('tenant_id')) {
      await p.query(`alter table public.studio_external_probe_status drop constraint ${name}`);
    }
  }
  if (pkRows.rows.length === 0) {
    await p
      .query(
        `alter table public.studio_external_probe_status
           add primary key (tenant_id, source)`,
      )
      .catch((error) => {
        // 约束查询失败回落到此路径时，已有主键则忽略：42P10 已建、42P16 multiple primary keys。
        const code = (error as { code?: string }).code;
        if (code === '42P10' || code === '42P16' || code === '42P07') return undefined;
        throw error;
      });
  }
  await p.query(
    `create index if not exists studio_external_probe_status_tenant_idx
       on public.studio_external_probe_status (tenant_id)`,
  );
}

/**
 * 按上报身份写入探针状态/检查/事故行。平台身份保持裸 key（向后兼容），
 * 租户身份写 `t.<tid>.<key>`，同时带 tenant_id 列，读侧按租户过滤。
 *
 * 写入前先完成两份 bootstrap：ensureTenantColumns 负责拨测状态表（含旧形态
 * 升级），ensureIncidentOperationsSchema 负责告警域三表（裸库上探针可能先于
 * 看板启动，探针自身也写 checks/incidents，不能假定表已存在）。
 */
export async function recordExternalProbeReport(
  report: ExternalProbeReport,
  identity: ProbeReportIdentity = { scopeId: 'platform', source: '106.53' },
): Promise<void> {
  const tenantId = identity.scopeId;
  const p = await pool();
  await ensureTenantColumns(p);
  await ensureIncidentOperationsSchema(p);
  await p.query(
    `insert into public.studio_external_probe_status (tenant_id, source, reported_at, status, checks)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (tenant_id, source) do update
       set reported_at = excluded.reported_at,
           status = excluded.status,
           checks = excluded.checks`,
    [
      tenantId,
      identity.source,
      report.generatedAt,
      report.checks.some((item) => item.active) ? 'critical' : 'healthy',
      JSON.stringify(report.checks),
    ],
  );
  for (const check of report.checks) {
    const alertKey = tenantId === 'platform' ? check.key : tenantAlertKey(tenantId, check.key);
    const severity = check.key === 'external-dns' ? 'warning' : 'critical';
    await p.query(
      `insert into public.studio_alert_checks
         (alert_key, title, category, enabled, severity, unhealthy, active, summary, checked_at,
          failure_streak, success_streak, tenant_id)
         values ($1, $2, 'probe', $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (alert_key) do update
         set title = excluded.title,
             category = 'probe',
             enabled = excluded.enabled,
             severity = excluded.severity,
             unhealthy = excluded.unhealthy,
             active = excluded.active,
             summary = excluded.summary,
             checked_at = excluded.checked_at,
             failure_streak = excluded.failure_streak,
             success_streak = excluded.success_streak,
             tenant_id = excluded.tenant_id`,
      [
        alertKey,
        check.title,
        check.enabled,
        severity,
        check.enabled ? !check.ok : false,
        check.enabled ? check.active : false,
        check.enabled
          ? tenantId === 'platform'
            ? `异地 106.53：${check.detail}`
            : `租户 ${tenantId} 拨测：${check.detail}`
          : '规则已停用',
        report.generatedAt,
        check.failures,
        check.successes,
        tenantId,
      ],
    );
    if (check.enabled && check.active) {
      await p.query(
        `insert into public.studio_alert_incidents
           (alert_key, title, severity, status, summary, first_seen_at, last_seen_at, occurrence_count, tenant_id)
         values ($1, $2, $3, 'open', $4, $5, $5, 1, $6)
         on conflict (alert_key) do update
           set status = case when public.studio_alert_incidents.status = 'resolved'
                                or (public.studio_alert_incidents.status = 'silenced'
                                    and coalesce(public.studio_alert_incidents.silence_until, now()) <= now())
                           then 'open' else public.studio_alert_incidents.status end,
               summary = excluded.summary,
               last_seen_at = excluded.last_seen_at,
               severity = excluded.severity,
               occurrence_count = public.studio_alert_incidents.occurrence_count + 1,
               silence_until = case when public.studio_alert_incidents.status = 'silenced'
                                        and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                     then null else public.studio_alert_incidents.silence_until end,
               silence_reason = case when public.studio_alert_incidents.status = 'silenced'
                                         and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                      then null else public.studio_alert_incidents.silence_reason end,
               acknowledged_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_at end,
               acknowledged_by = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_by end,
               resolved_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.resolved_at end,
               tenant_id = excluded.tenant_id`,
        [alertKey, check.title, severity, check.detail, report.generatedAt, tenantId],
      );
    } else {
      await p.query(
        `update public.studio_alert_incidents
         set status = 'resolved', last_seen_at = $2, resolved_at = $2,
             summary = '异地拨测已恢复'
         where alert_key = $1 and status = 'open'`,
        [alertKey, report.generatedAt],
      );
    }
  }
}
