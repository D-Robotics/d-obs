/**
 * 异步路由错误处理。
 *
 * Express 4 只捕获处理器同步抛出的异常；`async` 处理器返回的 Promise 一旦被拒绝，
 * 请求会一直挂到客户端超时，错误只以 unhandledRejection 的形式出现在进程日志里。
 * 这里在全部路由挂载完成之后遍历路由栈，把处理器返回的 Promise 接到错误处理链上，
 * 并在栈尾补一个兜底错误中间件，统一返回 JSON 而不泄露内部信息。
 */
import type { ErrorRequestHandler, Express, NextFunction, Request, RequestHandler, Response } from 'express';

type StackLayer = {
  route?: { stack: Array<{ handle?: unknown }> };
  handle?: { stack?: StackLayer[] } | unknown;
};

const guarded = new WeakMap<object, RequestHandler>();
const guardWrappers = new WeakSet<object>();

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

function logRouteError(scope: string, req: Request, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[route-error] ${scope} ${req.method} ${req.originalUrl}: ${message.slice(0, 200)}`);
}

/**
 * 只包 3 参数的处理器：4 参数的是错误中间件，由 Express 自己的分发负责。
 * 响应尚未开始时交给 `next(error)`；响应已经开始则中断连接——流式响应不可能再改成 500，
 * 留着半开连接只会让客户端一直等。
 */
function guardHandler(handler: unknown): unknown {
  if (typeof handler !== 'function' || handler.length > 3 || guardWrappers.has(handler)) return handler;
  const existing = guarded.get(handler);
  if (existing) return existing;
  const wrapped: RequestHandler = function (this: unknown, req, res, next) {
    const result = (handler as (this: unknown, req: Request, res: Response, next: NextFunction) => unknown).apply(
      this,
      [req, res, next],
    );
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch((error: unknown) => {
        if (res.writableEnded) {
          logRouteError('响应已完成后的异步错误', req, error);
          return;
        }
        logRouteError('未处理的路由异常', req, error);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        next(error);
      });
    }
    return result;
  };
  Object.defineProperty(wrapped, 'name', { value: (handler as { name?: string }).name || 'guarded', configurable: true });
  guardWrappers.add(wrapped);
  guarded.set(handler as object, wrapped);
  return wrapped;
}

function guardStack(layers: StackLayer[]): number {
  let wrapped = 0;
  for (const layer of layers) {
    if (Array.isArray(layer.route?.stack)) {
      for (const sub of layer.route.stack) {
        const next = guardHandler(sub.handle);
        if (next !== sub.handle) {
          sub.handle = next;
          wrapped += 1;
        }
      }
    }
    const nested = (layer.handle as { stack?: StackLayer[] } | undefined)?.stack;
    if (Array.isArray(nested)) wrapped += guardStack(nested);
  }
  return wrapped;
}

/** 必须在所有路由与子路由挂载之后调用；重复调用无副作用。 */
export function installAsyncRouteGuard(app: Express): { wrapped: number } {
  const router = (app as unknown as { _router?: { stack?: StackLayer[] }; router?: { stack?: StackLayer[] } })._router
    ?? (app as unknown as { router?: { stack?: StackLayer[] } }).router;
  return { wrapped: Array.isArray(router?.stack) ? guardStack(router.stack) : 0 };
}

/** 置于栈尾：响应未开始时统一回 JSON；已开始的交给 Express 默认处理（关闭连接）。 */
export function unhandledRouteErrorMiddleware(): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const candidate = (error as { status?: unknown; statusCode?: unknown } | null)?.status
      ?? (error as { statusCode?: unknown } | null)?.statusCode;
    const status = typeof candidate === 'number' && candidate >= 400 && candidate <= 599 ? candidate : 500;
    const type = (error as { type?: unknown } | null)?.type;
    if (status >= 500) {
      logRouteError('兜底错误处理', req, error);
      res.status(status).json({ ok: false, error: status === 503 ? 'service_unavailable' : 'internal_error' });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    res.status(status).json({
      ok: false,
      error: typeof type === 'string' && /^[a-z0-9_.-]{1,64}$/.test(type) ? type : 'bad_request',
      message: message.slice(0, 200),
    });
  };
}
