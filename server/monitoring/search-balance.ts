/** Shared by the alert, evidence and time series. Only actual provider
 * rejections from production runs count, not successful cooldown skips. */
export function searchBalancePredicate(prefix: '' | 'e.' = ''): string {
  return `${prefix}event_code = 'deepseek_search_balance' and ${prefix}outcome = 'degraded'
    and ${prefix}metadata->>'environment' = 'production'
    and ${prefix}metadata->>'client_type' <> 'local-dev'
    and coalesce(${prefix}correlation->>'client_type', '') <> 'local-dev'`;
}
