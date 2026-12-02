/**
 * Zero-dependency real headless-Chrome E2E smoke test runner (Node 22 native CDP).
 *
 * Modes:
 *   1. Self-contained local mode (default): spawns d-obs on an ephemeral loopback
 *      port with an ephemeral admin token, opens /ops-observability in real
 *      headless Chrome/Chromium via CDP, runs authenticated view switching,
 *      Command Palette modal verification, Settings configSource verification,
 *      and desktop/mobile responsive checks.
 *   2. Remote/live mode (--url https://...): opens an existing instance (public
 *      or authenticated via --admin-token-env <ENV_VAR>, never taking secrets in
 *      CLI argv) and verifies zero uncaught exceptions, zero HTTP 5xx responses,
 *      and real browser rendering.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SmokeCliOptions {
  url: string;
  adminTokenEnv: string;
  chromePath: string;
  useDist: boolean;
  noProxy: boolean;
  timeoutMs: number;
  json: boolean;
}

export interface BrowserErrorEvent {
  kind: 'exception' | 'console' | 'log' | 'http_error';
  message: string;
  url?: string;
  status?: number;
}

export interface SmokeEvaluationInput {
  authenticated: boolean;
  degradedNoDb?: boolean;
  targetOrigin: string;
  exceptions: string[];
  consoleErrors: string[];
  logErrors: Array<{ text: string; url?: string }>;
  httpResponses: Array<{ url: string; status: number }>;
}

export interface SmokeEvaluationResult {
  ok: boolean;
  fatal: BrowserErrorEvent[];
  ignoredUnauthProbes: number;
  ignoredNoDb503s: number;
}

export interface SmokePerformanceMetrics {
  coldCoreWireBytes: number;
  warmCoreWireBytes: number;
  externalAssetsVerified: number;
  warmDiskCacheHits: number;
  strictCspVerified: boolean;
  cspViolations: number;
  domContentLoadedMs: number;
  loadMs: number;
  firstContentfulPaintMs: number;
}

export interface SmokeReport {
  ok: boolean;
  mode: 'local' | 'remote';
  url: string;
  authenticated: boolean;
  degradedNoDb: boolean;
  chromeBinary: string;
  durationMs: number;
  title: string;
  authGateActive: boolean;
  checkedViews: string[];
  settingsConfigSourceText: string;
  signalHygieneVerified: boolean;
  commandPaletteVerified: boolean;
  desktopOverflowPx: number;
  mobileOverflowPx: number;
  performance: SmokePerformanceMetrics;
  totalHttpResponses: number;
  ignoredUnauthProbes: number;
  ignoredNoDb503s: number;
  fatal: BrowserErrorEvent[];
}

export function parseCliArgs(argv: string[]): SmokeCliOptions {
  const opts: SmokeCliOptions = {
    url: '',
    adminTokenEnv: '',
    chromePath: '',
    useDist: false,
    noProxy: false,
    timeoutMs: 45_000,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url') {
      opts.url = String(argv[++i] ?? '').trim();
    } else if (arg === '--admin-token-env') {
      opts.adminTokenEnv = String(argv[++i] ?? '').trim();
    } else if (arg === '--chrome') {
      opts.chromePath = String(argv[++i] ?? '').trim();
    } else if (arg === '--dist') {
      opts.useDist = true;
    } else if (arg === '--no-proxy') {
      opts.noProxy = true;
    } else if (arg === '--timeout-ms') {
      const n = Number(argv[++i] ?? '');
      if (Number.isFinite(n) && n >= 5_000) opts.timeoutMs = Math.trunc(n);
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        [
          'Usage: npm run ops:e2e-smoke -- [options]',
          '  --url <http(s)://...>       Target an existing server instead of spawning local d-obs',
          '  --admin-token-env <VAR>     Read admin token from env var (never pass secrets in argv)',
          '  --chrome <path>             Explicit Chrome/Chromium binary path',
          '  --dist                      In local mode, run compiled dist/server/main.js',
          '  --no-proxy                  Pass --no-proxy-server to headless Chrome',
          '  --timeout-ms <ms>           Per-phase timeout (default 45000)',
          '  --json                      Print JSON report only',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function findChromeBinary(
  explicit = '',
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (p: string) => boolean = existsSync,
): string | null {
  const candidates = [
    explicit,
    env.CHROME_PATH ?? '',
    env.CHROMIUM_PATH ?? '',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ]
    .map((p) => p.trim())
    .filter(Boolean);

  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

export function evaluateSmokeDiagnostics(input: SmokeEvaluationInput): SmokeEvaluationResult {
  const fatal: BrowserErrorEvent[] = [];
  let ignoredUnauthProbes = 0;
  let ignoredNoDb503s = 0;
  const degradedNoDb = Boolean(input.degradedNoDb);

  for (const message of input.exceptions) {
    fatal.push({ kind: 'exception', message });
  }
  for (const message of input.consoleErrors) {
    fatal.push({ kind: 'console', message });
  }

  for (const entry of input.logErrors) {
    const isUnauthNetworkNotice =
      !input.authenticated
      && /\bstatus of (401|403)\b/i.test(entry.text);
    if (isUnauthNetworkNotice) {
      ignoredUnauthProbes += 1;
      continue;
    }
    const isDegradedNoDb503 =
      degradedNoDb
      && /\bstatus of 503\b/i.test(entry.text);
    if (isDegradedNoDb503) {
      ignoredNoDb503s += 1;
      continue;
    }
    const isFavicon404 =
      /\bstatus of 404\b/i.test(entry.text)
      && typeof entry.url === 'string'
      && /\/favicon\.ico(?:\?|$)/i.test(entry.url);
    if (isFavicon404) continue;
    // Action Loop (/api/ops/observability/actions) intentionally requires human SSO identity
    // (dual-person approval boundary) and rejects static admin-token-only sessions with 403.
    const isSsoOnlyActionLoopGate =
      input.authenticated
      && typeof entry.url === 'string'
      && /\/api\/ops\/observability\/actions(?:\?|$)/i.test(entry.url)
      && /\bstatus of 403\b/i.test(entry.text);
    if (isSsoOnlyActionLoopGate) {
      ignoredUnauthProbes += 1;
      continue;
    }
    const isExpectedDegradedAuthOrOptional =
      degradedNoDb
      && typeof entry.url === 'string'
      && /\/api\/ops\/observability\/(?:plugins|collection|vision-workshop|auth|access|action)/i.test(entry.url)
      && /\bstatus of (403|404|503)\b/i.test(entry.text);
    if (isExpectedDegradedAuthOrOptional) {
      ignoredNoDb503s += 1;
      continue;
    }
    fatal.push({
      kind: 'log',
      message: entry.url ? `${entry.text} (${entry.url})` : entry.text,
      url: entry.url,
    });
  }

  for (const resp of input.httpResponses) {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(resp.url).origin === input.targetOrigin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) continue;
    if (resp.status >= 500) {
      if (degradedNoDb && resp.status === 503 && new URL(resp.url).pathname.startsWith('/api/ops/')) {
        ignoredNoDb503s += 1;
        continue;
      }
      fatal.push({
        kind: 'http_error',
        message: `HTTP ${resp.status} on ${resp.url}`,
        url: resp.url,
        status: resp.status,
      });
    } else if (!input.authenticated && (resp.status === 401 || resp.status === 403)) {
      ignoredUnauthProbes += 1;
    } else if (input.authenticated && (resp.status === 401 || resp.status === 403)) {
      const pathPart = new URL(resp.url).pathname;
      if (pathPart.includes('/api/ops/observability/config') || pathPart.includes('/api/ops/observability/overview')) {
        fatal.push({
          kind: 'http_error',
          message: `Authenticated API rejected with HTTP ${resp.status}: ${pathPart}`,
          url: resp.url,
          status: resp.status,
        });
      }
    }
  }

  return { ok: fatal.length === 0, fatal, ignoredUnauthProbes, ignoredNoDb503s };
}

async function allocateLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttpOk(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'timeout';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  private readonly listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      const data = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof data.id === 'number') {
        const entry = this.pending.get(data.id);
        if (!entry) return;
        this.pending.delete(data.id);
        if (data.error) entry.reject(new Error(data.error.message || 'CDP command failed'));
        else entry.resolve(data.result);
      } else if (data.method) {
        const handlers = this.listeners.get(data.method);
        if (handlers) {
          for (const h of handlers) h(data.params ?? {});
        }
      }
    });
  }

  static async connect(wsUrl: string, timeoutMs: number): Promise<CdpClient> {
    return await new Promise<CdpClient>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`CDP WebSocket connect timeout (${wsUrl})`));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${String(err)}`));
      });
    });
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const list = this.listeners.get(method) ?? [];
    list.push(handler);
    this.listeners.set(method, list);
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    const id = this.nextId++;
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate exception';
      throw new Error(`Browser evaluate failed: ${msg}`);
    }
    return res.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function launchChromeCdp(
  chromeBinary: string,
  userDataDir: string,
  noProxy: boolean,
  timeoutMs: number,
): Promise<{ proc: ChildProcess; wsUrl: string }> {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,900',
    ...(noProxy ? ['--no-proxy-server'] : []),
    'about:blank',
  ];

  const proc = spawn(chromeBinary, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const debugPort = await new Promise<number>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools port. stderr=${stderrBuf.slice(-400)}`));
    }, timeoutMs);

    const onChunk = (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    proc.stderr?.on('data', onChunk);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (code=${code}). stderr=${stderrBuf.slice(-400)}`));
    });
  });

  const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  const targets = (await targetsRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Could not find CDP page target in headless Chrome');
  }
  return { proc, wsUrl: pageTarget.webSocketDebuggerUrl };
}

async function stopChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  proc.kill('SIGTERM');
  const deadline = Date.now() + 4_000;
  while (proc.exitCode === null && Date.now() < deadline) {
    await sleep(100);
  }
  if (proc.exitCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

export async function runBrowserSmoke(options: SmokeCliOptions): Promise<SmokeReport> {
  const startedAt = Date.now();
  const chromeBinary = findChromeBinary(options.chromePath);
  if (!chromeBinary) {
    throw new Error('No Chrome/Chromium binary found (set CHROME_PATH or install google-chrome/chromium)');
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'd-obs-e2e-'));
  const chromeProfileDir = path.join(tmpRoot, 'chrome-profile');

  let localServerProc: ChildProcess | null = null;
  let chromeProc: ChildProcess | null = null;
  let cdp: CdpClient | null = null;

  const mode: 'local' | 'remote' = options.url ? 'remote' : 'local';
  const localDbUrl = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? process.env.DOBS_TEST_DATABASE_URL ?? '').trim();
  const degradedNoDb = mode === 'local' && !localDbUrl;
  let targetUrl = options.url;
  let adminToken = '';

  try {
    if (mode === 'local') {
      const port = await allocateLoopbackPort();
      adminToken = `e2e_${randomBytes(16).toString('hex')}`;
      targetUrl = `http://127.0.0.1:${port}/ops-observability`;
      const serverArgs = options.useDist
        ? ['dist/server/main.js']
        : ['--import', 'tsx', 'server/main.ts'];
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PORT: String(port),
        RDK_OBSERVABILITY_HOST: '127.0.0.1',
        RDK_CREDITS_ADMIN_TOKEN: adminToken,
        RDK_ALERT_STATE_PATH: path.join(tmpRoot, 'alert-state.json'),
        RDK_ALERT_CONFIG_PATH: path.join(tmpRoot, 'alert-config.json'),
        RDK_SSH_LOG_STATE_DIR: path.join(tmpRoot, 'ssh-logs'),
        RDK_OTLP_GRPC_PORT: '',
        RDK_CHAT_CREDITS_DB_URL: localDbUrl,
        NODE_ENV: 'test',
      };
      let serverErr = '';
      localServerProc = spawn(process.execPath, serverArgs, {
        cwd: repoRoot,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      localServerProc.stderr?.on('data', (chunk: Buffer) => {
        serverErr += chunk.toString('utf8');
      });
      try {
        await waitForHttpOk(`http://127.0.0.1:${port}/healthz`, options.timeoutMs);
      } catch (err) {
        throw new Error(`${err instanceof Error ? err.message : String(err)} | stderr=${serverErr.slice(-400)}`);
      }
    } else if (options.adminTokenEnv) {
      adminToken = String(process.env[options.adminTokenEnv] ?? '').trim();
      if (!adminToken) {
        throw new Error(`Environment variable ${options.adminTokenEnv} is empty or unset`);
      }
    }

    const authenticated = Boolean(adminToken);
    const targetOrigin = new URL(targetUrl).origin;
    const launched = await launchChromeCdp(chromeBinary, chromeProfileDir, options.noProxy, options.timeoutMs);
    chromeProc = launched.proc;
    cdp = await CdpClient.connect(launched.wsUrl, options.timeoutMs);

    const exceptions: string[] = [];
    const consoleErrors: string[] = [];
    const logErrors: Array<{ text: string; url?: string }> = [];
    const httpResponses: Array<{ url: string; status: number }> = [];
    let phase: 'cold' | 'warm' = 'cold';

    interface TrackedNetworkRequest {
      phase: 'cold' | 'warm';
      url: string;
      status: number;
      fromDiskCache: boolean;
      cacheControl: string;
      contentEncoding: string;
      csp: string;
      permissionsPolicy: string;
      linkHeader: string;
      encodedDataLength: number;
    }
    const trackedById = new Map<string, TrackedNetworkRequest>();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = (params.exceptionDetails ?? {}) as {
        text?: string;
        exception?: { description?: string };
      };
      exceptions.push(details.exception?.description || details.text || 'uncaught exception');
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type !== 'error') return;
      const args = Array.isArray(params.args) ? params.args : [];
      const text = args
        .map((a: Record<string, unknown>) => String(a.value ?? a.description ?? ''))
        .filter(Boolean)
        .join(' ');
      consoleErrors.push(text || 'console.error');
    });

    cdp.on('Log.entryAdded', (params) => {
      const entry = (params.entry ?? {}) as { level?: string; text?: string; url?: string };
      if (entry.level === 'error') {
        logErrors.push({ text: String(entry.text ?? 'browser log error'), url: entry.url });
      }
    });

    cdp.on('Network.responseReceived', (params) => {
      const requestId = String(params.requestId ?? '');
      const response = (params.response ?? {}) as {
        url?: string;
        status?: number;
        fromDiskCache?: boolean;
        headers?: Record<string, string>;
      };
      if (response.url && typeof response.status === 'number') {
        httpResponses.push({ url: response.url, status: response.status });
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(response.headers ?? {})) {
          headers[k.toLowerCase()] = String(v ?? '');
        }
        if (requestId) {
          trackedById.set(requestId, {
            phase,
            url: response.url,
            status: response.status,
            fromDiskCache: Boolean(response.fromDiskCache),
            cacheControl: headers['cache-control'] ?? '',
            contentEncoding: headers['content-encoding'] ?? '',
            csp: headers['content-security-policy'] ?? '',
            permissionsPolicy: headers['permissions-policy'] ?? '',
            linkHeader: headers['link'] ?? '',
            encodedDataLength: 0,
          });
        }
      }
    });

    cdp.on('Network.loadingFinished', (params) => {
      const requestId = String(params.requestId ?? '');
      const item = trackedById.get(requestId);
      if (item && typeof params.encodedDataLength === 'number') {
        item.encodedDataLength = params.encodedDataLength;
      }
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__dobsCspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__dobsCspViolations.push({
            directive: e.violatedDirective || e.effectiveDirective || 'unknown',
            blockedURI: e.blockedURI || '',
          });
        });
        ${authenticated ? `try { sessionStorage.setItem('d_obs_admin_token', ${JSON.stringify(adminToken)}); } catch {}` : ''}
      `,
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    let loaded = false;
    cdp.on('Page.loadEventFired', () => {
      loaded = true;
    });

    await cdp.send('Page.navigate', { url: targetUrl });
    const loadDeadline = Date.now() + options.timeoutMs;
    while (!loaded && Date.now() < loadDeadline) {
      await sleep(100);
    }
    if (!loaded) throw new Error(`Page load timed out for ${targetUrl}`);

    // Wait for initial async bootstrapping (/auth/me, /overview, /config)
    await sleep(authenticated ? 1_200 : 800);

    const initialMetrics = await cdp.evaluate<{
      title: string;
      textLen: number;
      authGateActive: boolean;
      overflowPx: number;
    }>(`(() => ({
      title: document.title || '',
      textLen: (document.body?.innerText || '').trim().length,
      authGateActive: document.body?.classList?.contains('auth-gate') || false,
      overflowPx: Math.max(0, Math.round((document.documentElement?.scrollWidth || 0) - window.innerWidth)),
    }))()`);

    if (!initialMetrics.title || initialMetrics.textLen < 40) {
      exceptions.push(`Rendered page appears blank (title="${initialMetrics.title}", textLen=${initialMetrics.textLen})`);
    }
    if (authenticated && initialMetrics.authGateActive) {
      exceptions.push('Authenticated E2E session remained stuck on auth-gate');
    }

    const checkedViews: string[] = [];
    let settingsConfigSourceText = '';
    let signalHygieneVerified = false;
    let commandPaletteVerified = false;

    const coldTiming = await cdp.evaluate<{
      domContentLoadedMs: number;
      loadMs: number;
      firstContentfulPaintMs: number;
    }>(`(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      return {
        domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : 0,
        loadMs: nav ? Math.round(nav.loadEventEnd) : 0,
        firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : 0,
      };
    })()`);

    if (authenticated && !initialMetrics.authGateActive) {
      const viewsToVisit = [
        'overview',
        'alerts/center',
        'alerts/rules',
        'signals/metrics',
        'traces/runs',
        'platform/general',
      ];
      for (const viewHash of viewsToVisit) {
        const rootView = viewHash.split('/')[0];
        await cdp.evaluate(`(() => { location.hash = ${JSON.stringify('#' + viewHash)}; })()`);
        await sleep(300);
        const activeInfo = await cdp.evaluate<{ hash: string; visibleCount: number; targetVisible: boolean }>(`(() => {
          const target = document.getElementById(${JSON.stringify('view-' + rootView)});
          return {
            hash: location.hash,
            visibleCount: document.querySelectorAll('.view:not(.hidden)').length,
            targetVisible: Boolean(target && !target.classList.contains('hidden')),
          };
        })()`);
        if (!activeInfo.targetVisible || activeInfo.visibleCount < 1) {
          exceptions.push(`View #${viewHash} failed to activate #view-${rootView} (visibleCount=${activeInfo.visibleCount})`);
        }
        if (viewHash === 'alerts/center') {
          await sleep(350);
          signalHygieneVerified = await cdp.evaluate<boolean>(`Boolean(document.getElementById('incidentSignalHygiene'))`);
        }
        checkedViews.push(viewHash);
      }

      if (!degradedNoDb && !signalHygieneVerified) {
        exceptions.push('Alert Center (#alerts/center) missing #incidentSignalHygiene triage panel');
      }

      // Verify Settings view exposes explicit configSource truth badge when central DB is active
      settingsConfigSourceText = await cdp.evaluate<string>(`(() => {
        const text = document.body?.innerText || '';
        const m = text.match(/配置来源\\s*·\\s*(PostgreSQL 真源|本机配置文件|内置默认值)/);
        return m ? m[0] : '';
      })()`);
      if (!degradedNoDb && !settingsConfigSourceText) {
        exceptions.push('Settings workspace (#platform/general) missing configSource badge');
      }

      // Verify Command Palette modal opens cleanly and closes on Escape
      commandPaletteVerified = await cdp.evaluate<boolean>(`(async () => {
        const trigger = document.getElementById('globalSearchTrigger');
        const backdrop = document.getElementById('commandPaletteBackdrop');
        if (!trigger || !backdrop) return false;
        trigger.click();
        await new Promise(r => setTimeout(r, 120));
        const opened = backdrop.classList.contains('open') || !backdrop.hidden;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        const closed = !backdrop.classList.contains('open') || backdrop.hidden;
        return Boolean(opened && closed);
      })()`);
      if (!commandPaletteVerified) {
        exceptions.push('Command Palette failed open/close modal roundtrip');
      }
    }

    // Mobile responsive sanity pass (390x844)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(250);
    const mobileOverflowPx = await cdp.evaluate<number>(
      `Math.max(0, Math.round((document.documentElement?.scrollWidth || 0) - window.innerWidth))`,
    );

    const coldCspViolations = await cdp.evaluate<Array<{ directive: string; blockedURI: string }>>(
      `Array.isArray(window.__dobsCspViolations) ? window.__dobsCspViolations : []`,
    );

    // Warm repeat-visit pass: navigate away & return to prove immutable CSS/JS disk-cache hit
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: 'about:blank' });
    await sleep(150);
    phase = 'warm';
    loaded = false;
    await cdp.send('Page.navigate', { url: targetUrl });
    const warmDeadline = Date.now() + options.timeoutMs;
    while (!loaded && Date.now() < warmDeadline) {
      await sleep(100);
    }
    if (!loaded) throw new Error(`Warm reload timed out for ${targetUrl}`);
    await sleep(350);

    const warmCspViolations = await cdp.evaluate<Array<{ directive: string; blockedURI: string }>>(
      `Array.isArray(window.__dobsCspViolations) ? window.__dobsCspViolations : []`,
    );
    const allCspViolations = [...coldCspViolations, ...warmCspViolations];
    for (const v of allCspViolations) {
      exceptions.push(`CSP violation: ${v.directive} blocked ${v.blockedURI || 'inline'}`);
    }

    const isCoreAsset = (u: string) => /\/ops-observability\/assets\/workbench\.[a-f0-9]+\.(?:css|js)$/i.test(u);
    const isPageShell = (u: string) => /\/ops-observability\/?(?:\?.*)?(?:#.*)?$/i.test(u);

    const allTracked = [...trackedById.values()];
    const coldPageResp = allTracked.find((r) => r.phase === 'cold' && isPageShell(r.url) && r.status === 200);
    const strictCspVerified = Boolean(
      coldPageResp
      && /script-src\s+[^;]*'sha256-[A-Za-z0-9+/=]+'/.test(coldPageResp.csp)
      && !/script-src\s+[^;]*'unsafe-inline'/.test(coldPageResp.csp)
      && /rel=preload;\s*as=script/i.test(coldPageResp.linkHeader)
      && coldPageResp.permissionsPolicy.length > 0,
    );
    if (!strictCspVerified) {
      exceptions.push('Page response missing strict hash-based CSP, Permissions-Policy, or script preload Link header');
    }
    const coldAssets = allTracked.filter((r) => r.phase === 'cold' && isCoreAsset(r.url));
    const externalAssetsVerified = coldAssets.filter(
      (r) =>
        r.status === 200
        && /\bimmutable\b/i.test(r.cacheControl)
        && /^(?:br|gzip)$/i.test(r.contentEncoding),
    ).length;
    const coldCoreWireBytes = allTracked
      .filter((r) => r.phase === 'cold' && (isCoreAsset(r.url) || isPageShell(r.url)))
      .reduce((sum, r) => sum + r.encodedDataLength, 0);

    const warmAssets = allTracked.filter((r) => r.phase === 'warm' && isCoreAsset(r.url));
    const warmDiskCacheHits = warmAssets.filter((r) => r.fromDiskCache || r.encodedDataLength === 0).length;
    const warmCoreWireBytes = allTracked
      .filter((r) => r.phase === 'warm' && (isCoreAsset(r.url) || isPageShell(r.url)))
      .reduce((sum, r) => sum + r.encodedDataLength, 0);

    if (externalAssetsVerified < 2) {
      exceptions.push(
        `Expected >=2 compressed immutable external workbench assets (CSS+JS), got ${externalAssetsVerified}`,
      );
    }
    if (coldCoreWireBytes > 550_000) {
      exceptions.push(`Cold page+assets wire budget exceeded: ${coldCoreWireBytes} bytes > 550000`);
    }
    if (warmDiskCacheHits < 2) {
      exceptions.push(`Expected >=2 immutable disk-cache hits on warm reload, got ${warmDiskCacheHits}`);
    }
    if (warmCoreWireBytes > 80_000) {
      exceptions.push(`Warm reload wire budget exceeded: ${warmCoreWireBytes} bytes > 80000`);
    }

    const performance: SmokePerformanceMetrics = {
      coldCoreWireBytes,
      warmCoreWireBytes,
      externalAssetsVerified,
      warmDiskCacheHits,
      strictCspVerified,
      cspViolations: allCspViolations.length,
      domContentLoadedMs: coldTiming.domContentLoadedMs,
      loadMs: coldTiming.loadMs,
      firstContentfulPaintMs: coldTiming.firstContentfulPaintMs,
    };

    const evaluation = evaluateSmokeDiagnostics({
      authenticated,
      degradedNoDb,
      targetOrigin,
      exceptions,
      consoleErrors,
      logErrors,
      httpResponses,
    });

    return {
      ok: evaluation.ok,
      mode,
      url: targetUrl,
      authenticated,
      degradedNoDb,
      chromeBinary,
      durationMs: Date.now() - startedAt,
      title: initialMetrics.title,
      authGateActive: initialMetrics.authGateActive,
      checkedViews,
      settingsConfigSourceText,
      signalHygieneVerified,
      commandPaletteVerified,
      desktopOverflowPx: initialMetrics.overflowPx,
      mobileOverflowPx,
      performance,
      totalHttpResponses: httpResponses.length,
      ignoredUnauthProbes: evaluation.ignoredUnauthProbes,
      ignoredNoDb503s: evaluation.ignoredNoDb503s,
      fatal: evaluation.fatal,
    };
  } finally {
    cdp?.close();
    await stopChild(chromeProc);
    await stopChild(localServerProc);
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const report = await runBrowserSmoke(options);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      [
        `E2E_BROWSER_SMOKE ${report.ok ? 'PASS' : 'FAIL'} (${report.durationMs}ms)`,
        `  mode=${report.mode} authenticated=${report.authenticated} url=${report.url}`,
        `  title=${JSON.stringify(report.title)} authGate=${report.authGateActive}`,
        `  views=${report.checkedViews.length ? report.checkedViews.join(',') : '(unauth-landing)'}`,
        `  configSourceBadge=${JSON.stringify(report.settingsConfigSourceText || 'n/a')} hygiene=${report.signalHygieneVerified} palette=${report.commandPaletteVerified}`,
        `  perf(cold=${(report.performance.coldCoreWireBytes / 1024).toFixed(1)}KB, warm=${(report.performance.warmCoreWireBytes / 1024).toFixed(1)}KB, cacheHits=${report.performance.warmDiskCacheHits}/2, strictCSP=${report.performance.strictCspVerified}, cspViolations=${report.performance.cspViolations}, FCP=${report.performance.firstContentfulPaintMs}ms, DCL=${report.performance.domContentLoadedMs}ms)`,
        `  overflow(desktop=${report.desktopOverflowPx}px, mobile=${report.mobileOverflowPx}px) httpResponses=${report.totalHttpResponses}`,
      ].join('\n'),
    );
    if (report.fatal.length > 0) {
      console.error('Fatal browser smoke errors:');
      for (const err of report.fatal) {
        console.error(`  - [${err.kind}] ${err.message}`);
      }
    }
  }
  if (!report.ok) process.exit(1);
  process.exit(0);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[ops:e2e-smoke] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
