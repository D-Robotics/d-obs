/**
 * Query surface shared by the observability action loop and its read-only
 * schema readiness probe.
 *
 * This is a dependency-free leaf on purpose: `observability-action-schema`
 * only inspects the catalog and must not import the state machine it guards,
 * while the loop, routes and worker all type their pool against this one shape.
 */
type PgResult = { rows: Array<Record<string, unknown>>; rowCount?: number | null };
export type ActionStorePool = { query: (sql: string, params?: unknown[]) => Promise<PgResult> };
