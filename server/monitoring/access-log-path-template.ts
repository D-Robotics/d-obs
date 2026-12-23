/**
 * 访问日志请求路径模板化与同源聚合。
 *
 * 借鉴 Drain3 / LogReduce 的日志模板指纹思路：把路径中的动态段（数字、UUID、十六进制、
 * 长 token）折叠为占位符，再按「状态码 + 路径模板」聚合计数，避免每个具体 ID 都被当成
 * 独立异常，让告警摘要直接指向重复出现的故障模板。
 */

export interface AccessLogFailureEntry {
  status: number;
  path: string;
}

export interface AccessLogTemplateCount {
  status: number;
  path: string;
  /** 聚合键：`<status> <normalizedPath>` */
  template: string;
  count: number;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS_SEGMENT = /^\d+$/;
const HEX_SEGMENT = /^[0-9a-f]{8,}$/i;
const TOKEN_SEGMENT = /^[A-Za-z0-9_-]{16,}$/;

/** 去掉 query/hash 并把动态路径段替换为占位符；空路径归并为 '/'。 */
export function normalizeAccessLogPath(rawPath: string): string {
  const path = String(rawPath ?? '').split(/[?#]/)[0] ?? '';
  if (!path || path === '/') return '/';
  const normalized = path
    .split('/')
    .map((segment) => {
      if (!segment) return segment;
      if (UUID_SEGMENT.test(segment)) return ':uuid';
      if (DIGITS_SEGMENT.test(segment)) return ':id';
      if (HEX_SEGMENT.test(segment)) return ':hex';
      if (TOKEN_SEGMENT.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment)) return ':token';
      return segment;
    })
    .join('/');
  return (normalized || '/').slice(0, 120);
}

/** 按「状态码 + 路径模板」聚合失败请求，返回计数降序的前 limit 个模板与去重模板总数。 */
export function summarizeAccessLogTemplates(
  entries: readonly AccessLogFailureEntry[],
  limit = 3,
): { templates: AccessLogTemplateCount[]; distinct: number } {
  const counts = new Map<string, AccessLogTemplateCount>();
  for (const entry of entries) {
    const status = Number.isFinite(entry?.status) ? Math.trunc(entry.status) : 0;
    const path = normalizeAccessLogPath(entry?.path ?? '');
    const template = `${status} ${path}`;
    const existing = counts.get(template);
    if (existing) existing.count += 1;
    else counts.set(template, { status, path, template, count: 1 });
  }
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 3;
  const templates = [...counts.values()]
    .sort((left, right) => right.count - left.count || left.template.localeCompare(right.template))
    .slice(0, safeLimit);
  return { templates, distinct: counts.size };
}
