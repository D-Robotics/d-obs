/**
 * Pooled access to the vision-workshop codec worker thread.
 *
 * 主线程只负责提交任务与取回结果：输入缓冲区复制一份后转移给工作线程（调用方仍持有原字节，
 * 复制按约 4 MiB 分段并让出事件循环），工作线程产出的 PNG 与归档整段转移回来。
 *
 * 工作线程在首次任务时才启动，空闲时 unref 并在一段时间后退出，因此脚本与测试进程不会被拖住。
 *
 * 回退：工作线程必须有独立的入口文件。单文件打包产物（例如发给学员的快速上手包）把整个运行时
 * 压成一个文件，没有这个文件；线程池此时在主线程同步执行同一份内核，行为与引入工作线程之前
 * 一致，只告警一次。线程无法创建或在完成首个任务前异常退出时同样回退，图像操作不会因此整体失败。
 * 逐文件部署的生产运行时始终走工作线程。
 */
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { restoreBuffers, runCodecKernel, takeOwnership, type CodecFailure, type CodecJob } from './vision-workshop-codec-worker.js';

// 源码（tsx，工作线程继承 execArgv）与 dist 构建产物（.js）只能存在其一，按实际存在的文件解析入口。
const WORKER_URL = ['vision-workshop-codec-worker.ts', 'vision-workshop-codec-worker.js']
  .map((name) => new URL(name, import.meta.url))
  .find((url) => existsSync(url)) ?? null;

const requested = Number(process.env.RDK_VISION_CODEC_WORKERS);
const POOL_SIZE = Number.isInteger(requested) && requested > 0
  ? Math.min(requested, 8)
  : Number.isInteger(requested) && requested <= 0
    ? 0
    : Math.max(1, Math.min(4, availableParallelism() - 1));
const IDLE_MS = 30_000;

/** A kernel refusal or a worker-level failure; `message` always carries the externally visible text. */
export class CodecJobError extends Error {
  readonly code?: string;
  readonly status?: number;
  constructor(readonly failure: CodecFailure) {
    super(failure.message);
    this.name = 'CodecJobError';
    this.code = failure.code;
    this.status = failure.status;
  }
}
const workerFailed = (message: string): CodecJobError => new CodecJobError({ name: 'CodecWorkerError', message });

export type CodecPoolMode = 'worker' | 'sync';

export interface CodecPoolOptions {
  /** 工作线程入口；null 表示本运行环境没有独立的工作线程文件（单文件打包产物）。 */
  workerUrl: URL | null;
  /** 并发线程数上限；0 表示配置上停用工作线程。 */
  poolSize?: number;
  spawn?: (url: URL) => Worker;
  warn?: (message: string) => void;
}

export interface CodecPool {
  /** 在工作线程（或回退时在主线程）执行一个内核并采纳其结果。 */
  run<T>(job: CodecJob): Promise<T>;
  mode(): CodecPoolMode;
  /** 当前存活的工作线程数（含等待退役的空闲线程）。 */
  workerCount(): number;
  /** 回退到主线程同步执行的原因；走工作线程时为 null。 */
  syncReason(): string | null;
}

interface Pending { resolve: (value: unknown) => void; reject: (error: unknown) => void }
interface Slot { worker: Worker; pending: Pending | null; job: CodecJob | null; idle: NodeJS.Timeout | null; completed: number }

function syncFailure(failure: CodecFailure): CodecJobError { return new CodecJobError(failure); }

export function createCodecPool(options: CodecPoolOptions): CodecPool {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const maxWorkers = options.poolSize ?? POOL_SIZE;
  const spawnWorker = options.spawn ?? ((url: URL) => new Worker(url));
  const slots = new Set<Slot>();
  const queue: Array<{ job: CodecJob; done: Pending }> = [];
  let reason: string | null = !options.workerUrl
    ? 'vision_codec_worker_missing'
    : maxWorkers <= 0 ? 'vision_codec_worker_disabled' : null;
  if (reason) warn(syncNotice(reason));

  function syncNotice(cause: string): string {
    return `[vision-codec] codec worker unavailable (${cause}); image codecs run on the event loop`;
  }
  function enterSync(cause: string): void {
    if (reason) return;
    reason = cause;
    warn(syncNotice(cause));
  }
  /** 回退执行：与工作线程共用同一份内核；每个任务让出一次事件循环后再开始，避免连续任务把 I/O 饿死。 */
  function runSync<T>(job: CodecJob): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      setImmediate(() => {
        const result = runCodecKernel(job);
        if (result.ok) resolve(result.value as T);
        else reject(syncFailure(result.failure));
      });
    });
  }
  function flushSync(): void {
    for (const next of queue.splice(0)) void runSync(next.job).then(next.done.resolve, next.done.reject);
  }

  function retire(slot: Slot): void {
    slots.delete(slot);
    if (slot.idle) { clearTimeout(slot.idle); slot.idle = null; }
    void slot.worker.terminate();
  }

  /** 线程异常：完成过任务的线程崩溃时按失败结束在途任务；尚未完成过任务视为无法启动，整体回退。 */
  function failed(slot: Slot, error: unknown): void {
    retire(slot);
    const pending = slot.pending; const job = slot.job;
    slot.pending = null; slot.job = null;
    if (slot.completed === 0) {
      enterSync('vision_codec_worker_start_failed');
      if (pending && job) void runSync(job).then(pending.resolve, pending.reject);
      flushSync();
      return;
    }
    pending?.reject(error);
    void drain();
  }

  function spawn(): Slot | undefined {
    let worker: Worker;
    try { worker = spawnWorker(options.workerUrl!); }
    catch {
      enterSync('vision_codec_worker_start_failed');
      flushSync();
      return undefined;
    }
    const slot: Slot = { worker, pending: null, job: null, idle: null, completed: 0 };
    slots.add(slot);
    // 空闲线程不得独自维持进程存活；执行任务期间 ref，保证一次性脚本能等到结果。
    slot.worker.unref();
    slot.worker.on('message', (message: { ok: boolean; value?: unknown; failure?: CodecFailure }) => {
      const pending = slot.pending;
      slot.pending = null; slot.job = null;
      slot.completed += 1;
      if (!pending) return;
      if (message.ok) pending.resolve(restoreBuffers(message.value));
      else pending.reject(new CodecJobError(message.failure ?? workerFailed('vision_codec_worker_failed').failure));
      release(slot);
      void drain();
    });
    slot.worker.on('error', () => { if (slots.has(slot)) failed(slot, workerFailed('vision_codec_worker_failed')); });
    slot.worker.on('exit', () => { if (slots.has(slot)) failed(slot, workerFailed('vision_codec_worker_failed')); });
    return slot;
  }

  /** 任务结束后线程回到空闲：不再维持进程存活，并在一段时间没有新任务后退出以释放内存。 */
  function release(slot: Slot): void {
    slot.worker.unref();
    slot.idle = setTimeout(() => retire(slot), IDLE_MS);
    slot.idle.unref();
  }

  let draining = false;
  /** 把排队任务依次交给空闲线程；输入复制可能在段间让出事件循环，因此同一时刻只允许一个分发流程。 */
  async function drain(): Promise<void> {
    if (reason || draining) return;
    draining = true;
    try {
      while (queue.length && !reason) {
        // 线程在复制输入期间即被占用，避免并发的分发流程把同一任务或同一线程分配两次。
        const slot = [...slots].find((candidate) => !candidate.pending) ?? (slots.size < maxWorkers ? spawn() : undefined);
        if (!slot) return;
        const next = queue.shift()!;
        slot.pending = next.done;
        slot.job = next.job;
        if (slot.idle) { clearTimeout(slot.idle); slot.idle = null; }
        slot.worker.ref();
        try {
          const { job, transfer } = await takeOwnership(next.job);
          // 复制期间线程可能已经异常退出；其失败路径已经结束了该任务。
          if (slot.pending !== next.done) continue;
          slot.worker.postMessage({ job }, transfer);
        } catch (error) {
          // 提交在本线程失败（例如载荷不可克隆）时，只结束这一个任务，线程仍可继续使用。
          slot.pending = null; slot.job = null;
          release(slot);
          next.done.reject(error);
        }
      }
    } finally { draining = false; }
  }

  return {
    run<T>(job: CodecJob): Promise<T> {
      if (reason) return runSync<T>(job);
      return new Promise<T>((resolve, reject) => {
        queue.push({ job, done: { resolve: (value) => resolve(value as T), reject } });
        void drain();
      });
    },
    mode: () => (reason ? 'sync' : 'worker'),
    workerCount: () => slots.size,
    syncReason: () => reason,
  };
}

const defaultPool = createCodecPool({ workerUrl: WORKER_URL });

/** Run one codec kernel off the event loop and adopt its result. */
export function runCodecJob<T>(job: CodecJob): Promise<T> { return defaultPool.run<T>(job); }

/** Workers that currently exist, including idle ones awaiting retirement; for diagnostics and tests. */
export function codecWorkerCount(): number { return defaultPool.workerCount(); }

/** 当前执行方式：worker（工作线程）或 sync（主线程回退）。 */
export function codecWorkerMode(): CodecPoolMode { return defaultPool.mode(); }
