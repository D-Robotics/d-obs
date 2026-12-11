/**
 * 运营可观测性（事故 / 巡检 / 审计 / 对象注册表）共享的 PostgreSQL 池访问器。
 *
 * 从 observability-store 下沉为无依赖叶子：store 聚合层与只做有界 SQL 的模块
 * （对象注册表、维护窗口、状态页、飞书事件、告警证据）取同一份池，含回归测试
 * 注入语义；这些模块不必为此 import 整个 store。
 */
type PgQueryResult = { rows: Array<Record<string, unknown>>; rowCount?: number | null };
export type OpsObservabilityPool = {
  query: (text: string, params?: unknown[]) => Promise<PgQueryResult>;
};

function centralDbUrl(): string {
  return String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
}

let poolReady: Promise<OpsObservabilityPool> | null = null;
let testPool: OpsObservabilityPool | null = null;

/**
 * 测试注入的底层落点。业务侧回归测试请用 observability-store 的
 * configureOpsObservabilityPoolForTest：它同时重置事故 / 审计 schema 缓存。
 */
export function setOpsObservabilityTestPool(p: OpsObservabilityPool | null): void {
  testPool = p;
}

async function pool(): Promise<OpsObservabilityPool> {
  if (testPool) return testPool;
  if (!centralDbUrl()) throw new Error('RDK_CHAT_CREDITS_DB_URL 未配置');
  if (!poolReady) {
    poolReady = (async () => {
      const pgMod = (await import('pg' as string)) as {
        default: { Pool: new (cfg: { connectionString: string; max?: number }) => OpsObservabilityPool };
      };
      return new pgMod.default.Pool({ connectionString: centralDbUrl(), max: 3 });
    })().catch((error) => {
      poolReady = null;
      throw error;
    });
  }
  return poolReady;
}

/**
 * 维护窗口路由等平台运营面板入口共享的池访问器：
 * 与 store 内部同一份池（含测试注入语义），调用方拿到后只做有界 SQL。
 */
export async function getOpsObservabilityPool(): Promise<OpsObservabilityPool> {
  return pool();
}
