import { disposeConfiguredCollectionWorkspaceService } from './monitoring/collection-workspace-routes.js';
/**
 * d-obs standalone entry.
 *
 * Mounts the full d-obs observability workbench standalone
 * root. Access control keeps the upstream semantics from D-010: admin token
 * via RDK_CREDITS_ADMIN_TOKEN (x-admin-token header, timing-safe, fail-closed)
 * plus an optional SSO admin allowlist in RDK_FLYWHEEL_ADMIN_USER_IDS.
 *
 * Multi-team tenancy:
 *  - External probe ingest is mounted at the upstream-compatible path
 *    /api/health/external-probe-report. It accepts either the platform token
 *    file (x-rdk-external-probe-token) or a tenant token
 *    (x-rdk-tenant-probe-token, sha256-hashed in studio_obs_tenants).
 *  - Teams self-register tenants at POST /api/ops/tenants/register, gated by
 *    RDK_TENANT_REGISTRATION_TOKEN (x-registration-token, timing-safe,
 *    fail-closed: unset means the endpoint is disabled).
 */
import { visionWorkshopJsonIngress } from './vision-workshop/vision-workshop-json-ingress.js';
import { disposeConfiguredPlugins } from './monitoring/plugin-routes.js';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { createOpsObservabilityRouter } from './monitoring/observability-routes.js';
import { disposeConfiguredSshLogCollector } from './monitoring/ssh-log-routes.js';
import { disposeConfiguredRdkLogCaptureService } from './monitoring/rdk-log-routes.js';
import {
  parseExternalProbeReport,
  recordExternalProbeReport,
  resolveProbeReportIdentity,
} from './monitoring/external-probe-ingest.js';
import {
  ackDeviceCommand,
  claimDeviceCommands,
  parseDeviceHeartbeat,
  recordDeviceHeartbeat,
  resolveDeviceIdentity,
} from './monitoring/device-registry.js';
import { createTenant } from './monitoring/tenant-store.js';
import { createOpsEventIngestRouter } from './monitoring/ops-event-ingest.js';
import { createPublicObservabilityRouter } from './public-api/public-observability-routes.js';
import { createAiEcosystemRouter } from './observability/ai-ecosystem-routes.js';
import { flushMetricQueueNow } from './observability/ai-ecosystem-metrics-store.js';
import { startConfiguredAiEcosystemGrpcServer, type AiEcosystemGrpcRuntime } from './observability/ai-ecosystem-grpc.js';
import { startTelemetryGovernanceRuntime } from './observability/governance-runtime-service.js';
import { resolveTrustProxySetting } from './trusted-proxy.js';
import { flushSelfLogs, installSelfProcessGuards, recordSelfLog } from './observability/self-log-reporter.js';
import { installNodeConsoleErrorTelemetry } from './monitoring/node-console-error-telemetry.js';
import { createHealthRouter } from './monitoring/health-routes.js';
import { getObservabilityPageAssets } from './monitoring/observability-page-assets.js';
import { createHeavyRouteBackpressureMiddleware } from './monitoring/runtime-resilience.js';
import { installAsyncRouteGuard, unhandledRouteErrorMiddleware } from './async-route-guard.js';
import { createFeishuOpsEvents } from './monitoring/feishu-ops-events.js';
import { createOtlpIngestGuard } from './observability/ingest-guard.js';

// 自观测回灌：进程级错误守卫 + console ERROR/WARN 摘要写入 OTLP 日志域
//（生产 NODE_ENV=production 时激活，见 node-console-error-telemetry.ts）。
installSelfProcessGuards();
installNodeConsoleErrorTelemetry({
  component: 'web',
  selfLogSink: (entry) => recordSelfLog('web', entry),
});

const app = express();
app.disable('x-powered-by');
// 反代信任：默认只在直连对端是回环时采信 X-Forwarded-For，让登录限流之类按
// 真实客户端地址计数（生产是 nginx 反代到 127.0.0.1:18093）。取值说明见
// server/trusted-proxy.ts。
app.set('trust proxy', resolveTrustProxySetting());
app.use(createHealthRouter());
app.use(createHeavyRouteBackpressureMiddleware());
const feishuOpsEvents = createFeishuOpsEvents();
app.use(feishuOpsEvents.router);
app.use(visionWorkshopJsonIngress());
app.use(express.json({ limit: '2mb' }));

function registrationTokenMatches(provided: unknown): boolean {
  const expected = String(process.env.RDK_TENANT_REGISTRATION_TOKEN ?? '').trim();
  if (!expected) return false;
  const actual = String(provided ?? '').trim();
  if (!actual || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

/** 团队自助注册：凭注册 token 建租户，返回一次性明文探针 token。 */
app.post('/api/ops/tenants/register', async (req, res) => {
  if (!String(process.env.RDK_TENANT_REGISTRATION_TOKEN ?? '').trim()) {
    // fail-closed：没配注册 token 就等于关闭自助注册。
    res.status(503).json({ ok: false, error: 'tenant_registration_disabled' });
    return;
  }
  if (!registrationTokenMatches(req.header('x-registration-token'))) {
    res.status(401).json({ ok: false, error: 'invalid_registration_token' });
    return;
  }
  try {
    const { tenant, token } = await createTenant({
      tenantId: req.body?.tenantId,
      displayName: req.body?.displayName,
      createdBy: 'self-registration',
    });
    res.status(201).json({
      ok: true,
      tenant,
      // 明文 token 只在创建响应里出现一次；库里只有 sha256 哈希。
      probeToken: token,
      probe: {
        reportUrl: '/api/health/external-probe-report',
        tokenHeader: 'x-rdk-tenant-probe-token',
      },
    });
  } catch (error) {
    const message = String((error as Error)?.message ?? '');
    if (message.includes('already_exists')) {
      res.status(409).json({ ok: false, error: 'tenant_already_exists' });
      return;
    }
    res.status(400).json({ ok: false, error: message || 'tenant_registration_failed' });
  }
});

app.post('/api/health/external-probe-report', async (req, res) => {
  try {
    // Identity resolution may hit PostgreSQL (tenant tokens). Keep it inside
    // the boundary: Express 4 does not catch rejected async handlers.
    const identity = await resolveProbeReportIdentity(
      req.header('x-rdk-external-probe-token'),
      req.header('x-rdk-tenant-probe-token'),
      { allowReportOnlyCredential: true },
    );
    if (!identity) {
      res.status(401).json({ ok: false, error: 'invalid_probe_token' });
      return;
    }
    const report = parseExternalProbeReport(req.body);
    if (!report) {
      res.status(400).json({ ok: false, error: 'invalid_probe_report' });
      return;
    }
    await recordExternalProbeReport(report, identity);
    res.status(202).json({ ok: true, tenant: identity.scopeId });
  } catch {
    res.status(503).json({ ok: false, error: 'probe_store_unavailable' });
  }
});
// 边缘设备心跳摄取：独立 256-bit 设备 token（x-rdk-device-token），批量样本
// 支持弱网补传（时间戳允许回填，见 device-registry.ts 的窗口约束）。
app.post('/api/edge/heartbeat', async (req, res) => {
  try {
    // Token lookup is asynchronous and can fail when the central database is
    // unavailable. Keep lookup, parsing and persistence in one response-safe
    // boundary instead of allowing an Express 4 rejection to escape.
    const deviceId = await resolveDeviceIdentity(req.header('x-rdk-device-token'));
    if (!deviceId) {
      res.status(401).json({ ok: false, error: 'invalid_device_token' });
      return;
    }
    const heartbeat = parseDeviceHeartbeat(req.body);
    if (!heartbeat || !heartbeat.samples.length) {
      res.status(400).json({ ok: false, error: 'invalid_device_heartbeat' });
      return;
    }
    const result = await recordDeviceHeartbeat(deviceId, heartbeat, req.ip ?? '');
    res.status(202).json({ ok: true, device: deviceId, accepted: result.accepted, serverTime: Date.now() });
  } catch {
    res.status(503).json({ ok: false, error: 'device_store_unavailable' });
  }
});
// 下行命令：设备凭 token 认领（pending→delivered）与回执（delivered→ok/failed）。
app.post('/api/edge/commands/claim', async (req, res) => {
  try {
    const deviceId = await resolveDeviceIdentity(req.header('x-rdk-device-token'));
    if (!deviceId) {
      res.status(401).json({ ok: false, error: 'invalid_device_token' });
      return;
    }
    const commands = await claimDeviceCommands(deviceId);
    res.status(200).json({ ok: true, commands: commands.map((cmd) => ({ id: cmd.id, type: cmd.type, payload: cmd.payload })) });
  } catch {
    res.status(503).json({ ok: false, error: 'device_store_unavailable' });
  }
});
app.post('/api/edge/commands/:commandId/ack', async (req, res) => {
  try {
    const deviceId = await resolveDeviceIdentity(req.header('x-rdk-device-token'));
    if (!deviceId) {
      res.status(401).json({ ok: false, error: 'invalid_device_token' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = String(body.status ?? '');
    if (status !== 'ok' && status !== 'failed') {
      res.status(400).json({ ok: false, error: 'invalid_command_status' });
      return;
    }
    const command = await ackDeviceCommand({ deviceId, commandId: String(req.params.commandId ?? ''), status, result: String(body.result ?? '') });
    if (!command) {
      res.status(404).json({ ok: false, error: 'command_not_found' });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false, error: 'device_store_unavailable' });
  }
});
// agent 自更新脚本源（只读、无敏感内容；设备端 update-agent 命令从这里拉取）。
app.get('/api/edge/agent-script', async (_req, res) => {
  for (const candidate of ['tools/edge-agent.mjs', '../tools/edge-agent.mjs']) {
    try {
      const source = await readFile(candidate, 'utf8');
      res.type('text/javascript; charset=utf-8').send(source);
      return;
    } catch {
      // 尝试下一个相对路径
    }
  }
  res.status(404).json({ ok: false, error: 'agent_script_unavailable' });
});
// 事件级埋点摄取：租户/平台 token 鉴权，逐条消毒去重后写 studio_ops_events。
app.use(createOpsEventIngestRouter());
app.use(createOtlpIngestGuard());
app.use(createAiEcosystemRouter());
app.use(createPublicObservabilityRouter());
app.use(createOpsObservabilityRouter());
// 必须在全部路由挂载之后安装：把异步处理器的拒绝接入错误链，并在栈尾兜底回 JSON。
const asyncRouteGuard = installAsyncRouteGuard(app);
app.use(unhandledRouteErrorMiddleware());
console.log(`[d-obs] async route guard installed: wrapped=${asyncRouteGuard.wrapped}`);

const port = Number(process.env.PORT ?? 47110);
const host = String(process.env.RDK_OBSERVABILITY_HOST ?? '').trim() || '127.0.0.1';

// Trace / Run 受保护读取要等治理运行时把保留策略与 tombstone 重放完
// （readiness 'ready'）才放开。standalone 入口此前从不启动它，导致链路追踪
// 视图永远返回空页。fail-open：启动失败只保持 trace 域关闭，不阻断工作台。
void startTelemetryGovernanceRuntime().catch((error) => {
  console.warn('[d-obs] telemetry governance runtime failed to start:', String(error));
});
const server = app.listen(port, host, () => {
  const address = server.address();
  const boundPort = address && typeof address !== 'string' ? address.port : port;
  const displayHost = host.includes(':') ? `[${host}]` : host;
  console.log(`[d-obs] observability workbench listening on http://${displayHost}:${boundPort}/ops-observability`);
  // Pre-warm Brotli-9 external CSS/JS/SourceMap bundles at boot so first user pays 0ms compression overhead.
  setImmediate(() => {
    try {
      const assets = getObservabilityPageAssets();
      console.log(
        `[d-obs] pre-warmed workbench assets: html=${(assets.stats.htmlShellBrotliBytes / 1024).toFixed(1)}KB br, ` +
          `css=${(assets.stats.cssBrotliBytes / 1024).toFixed(1)}KB br, js=${(assets.stats.jsBrotliBytes / 1024).toFixed(1)}KB br`,
      );
    } catch (error) {
      console.warn('[d-obs] asset pre-warm failed:', String(error));
    }
  });
});
// Align keep-alive timeouts above Nginx upstream keepalive (60s) to eliminate premature-close 502 races.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
let grpcRuntime: AiEcosystemGrpcRuntime | null = null;
void startConfiguredAiEcosystemGrpcServer()
  .then((runtime) => {
    grpcRuntime = runtime;
    if (runtime) console.log(`[d-obs] OTLP/gRPC receiver listening on ${runtime.address}`);
  })
  .catch((error) => {
    console.warn('[d-obs] OTLP/gRPC receiver failed to start:', String(error));
  });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    grpcRuntime?.server.forceShutdown();
    server.close(async () => {
      await feishuOpsEvents.drain();
      await disposeConfiguredPlugins().catch(() => undefined);
      await disposeConfiguredCollectionWorkspaceService().catch(() => undefined);
      await disposeConfiguredRdkLogCaptureService().catch(() => undefined);
      await disposeConfiguredSshLogCollector().catch(() => undefined);
      // 退出前把异步指标队列刷完（有上限，防卡死退出）。
      await flushMetricQueueNow().catch(() => undefined);
      await flushSelfLogs().catch(() => undefined);
      process.exit(0);
    });
  });
}
