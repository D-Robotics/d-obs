/**
 * 进程级共享连接池。
 *
 * 各存储模块此前各自懒建 pg 连接池，配置几乎相同（同一个中心库、max 2–4）。
 * 交互与查询类存储在此共享一个实例；以下三类保留各自的专用池，不要接到这里：
 *  - 接入与鉴权路径（日志/事件摄入、凭据校验）：避免被慢查询排队拖住；
 *  - 带独立超时或 application_name 的池：合并会改变超时语义；
 *  - 一次性脚本（用完即 end）：关闭共享池会波及其他存储。
 */

type SharedQueryPool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

const sharedPools = new Map<string, Promise<SharedQueryPool>>();

/** 共享池连接上限；可用 RDK_PG_POOL_MAX 覆盖。 */
export function sharedPoolMax(): number {
  const configured = Number(process.env.RDK_PG_POOL_MAX ?? '');
  if (!Number.isFinite(configured) || configured <= 0) return 10;
  return Math.min(200, Math.floor(configured));
}

// 非 async：直接返回缓存的 Promise，保证同一连接串拿到的是同一个引用（async 函数每次都会再包一层）。
// 泛型只用于把完整的 pg.Pool 交给调用方自己声明的结构化类型（均为 pg.Pool 接口的子集）。
export function sharedPool<T extends SharedQueryPool = SharedQueryPool>(connectionString: string): Promise<T> {
  let ready = sharedPools.get(connectionString);
  if (!ready) {
    ready = (async () => {
      const pgMod = (await import('pg' as string)) as {
        default: {
          Pool: new (cfg: { connectionString: string; max?: number }) => SharedQueryPool & {
            on: (event: 'error', listener: (error: Error) => void) => unknown;
          };
        };
      };
      const pool = new pgMod.default.Pool({ connectionString, max: sharedPoolMax() });
      // 空闲连接被服务端断开时 pg 会向池派发 error 事件；没有监听器会变成未捕获异常。
      pool.on('error', (error) => {
        console.warn('[pg-shared-pool] idle client error:', error.message);
      });
      return pool;
    })().catch((error) => {
      sharedPools.delete(connectionString);
      throw error;
    });
    sharedPools.set(connectionString, ready);
  }
  return ready as Promise<T>;
}

/** 仅供测试：丢弃已缓存的共享池引用（不关闭连接）。 */
export function resetSharedPoolsForTests(): void {
  sharedPools.clear();
}
