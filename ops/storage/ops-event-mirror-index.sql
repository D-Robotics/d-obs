-- Run once outside a transaction. Keep this predicate in sync with the log mirror.
-- No payload columns: the worker only visits matching rows newer than its cursor.
CREATE INDEX CONCURRENTLY IF NOT EXISTS studio_ops_events_mirror_created_idx
ON public.studio_ops_events (created_at)
WHERE event_code IN ('tool_call','client_error','client_observation','console_error',
                     'dependency_unavailable','process_unhandled_error','policy_refresh_failed')
   OR (event_code IN ('sso_login_attempt','sso_auth_attempt','sso_infrastructure_request','sso_client_failure')
       AND outcome IN ('error','degraded'));
