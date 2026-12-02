/**
 * 登录 → AI 对话 → 只读工具调用的真实业务拨测。
 *
 * 默认关闭；启用前必须配置专用 canary 账号。每轮会产生两个真实 AI run 并消耗该账号额度，
 * 所以由 worker 按 synthetic.intervalMinutes 调度，而不是每分钟执行。
 */
import type { AlertConfig, AlertRuleKey } from './alert-config.js';
import { buildSyntheticProbeRequestHeaders, syntheticProbeSigningConfigured } from './synthetic-probe-auth.js';
import { sanitizeOpsSummary } from './ops-event-store.js';

export interface SyntheticProbeResult {
  key: Extract<AlertRuleKey, 'synthetic-login' | 'synthetic-ai-chat' | 'synthetic-tool-call'>;
  ok: boolean;
  elapsedMs: number;
  summary: string;
}

function internalBaseUrl(): string {
  const healthUrl =
    String(process.env.RDK_ALERT_INTERNAL_HEALTH_URL ?? '').trim() ||
    'http://127.0.0.1:18090/api/health';
  try {
    const url = new URL(healthUrl);
    return `${url.protocol}//${url.host}`;
  } catch {
    return 'http://127.0.0.1:18090';
  }
}

function probeTimeoutMs(config: AlertConfig, key: AlertRuleKey): number {
  const critical = config.rules[key].criticalThreshold;
  return Math.max(5_000, Math.min(120_000, Math.ceil(critical)));
}

async function loginCanary(config: AlertConfig): Promise<{
  result: SyntheticProbeResult;
  sessionId: string;
}> {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${internalBaseUrl()}/api/sso/direct/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'rdstudio-synthetic-probe/1',
      },
      body: JSON.stringify({
        method: 'account',
        userName: config.synthetic.username,
        password: config.synthetic.password,
      }),
      signal: AbortSignal.timeout(probeTimeoutMs(config, 'synthetic-login')),
    });
    const elapsedMs = Date.now() - startedAt;
    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      sessionId?: string;
      error?: string;
    } | null;
    const sessionId = String(data?.sessionId ?? '').trim();
    if (!response.ok || data?.ok !== true || !/^[a-f0-9]{64}$/i.test(sessionId)) {
      return {
        result: {
          key: 'synthetic-login',
          ok: false,
          elapsedMs,
          summary: `真实登录失败：HTTP ${response.status} / ${sanitizeOpsSummary(data?.error, 120) || '无有效会话'}`,
        },
        sessionId: '',
      };
    }
    const verifyResponse = await fetch(`${internalBaseUrl()}/api/sso/me`, {
      method: 'GET',
      headers: {
        'x-rdk-sso-session': sessionId,
        'user-agent': 'rdstudio-synthetic-probe/1',
      },
      signal: AbortSignal.timeout(probeTimeoutMs(config, 'synthetic-login')),
    });
    const verified = (await verifyResponse.json().catch(() => null)) as {
      user?: { id?: string } | null;
      sessionId?: string;
    } | null;
    if (
      !verifyResponse.ok ||
      !verified?.user?.id ||
      String(verified.sessionId ?? '') !== sessionId
    ) {
      return {
        result: {
          key: 'synthetic-login',
          ok: false,
          elapsedMs: Date.now() - startedAt,
          summary: `登录返回会话，但 /api/sso/me 验证失败（HTTP ${verifyResponse.status}）`,
        },
        sessionId: '',
      };
    }
    return {
      result: {
        key: 'synthetic-login',
        ok: true,
        elapsedMs,
        summary: `专用 canary 账号登录成功，${elapsedMs}ms`,
      },
      sessionId,
    };
  } catch (error) {
    return {
      result: {
        key: 'synthetic-login',
        ok: false,
        elapsedMs: Date.now() - startedAt,
        summary: `真实登录请求失败：${sanitizeOpsSummary(error, 180) || 'unknown_error'}`,
      },
      sessionId: '',
    };
  }
}

export async function checkMossProbeResponse(response: Response, expectedTool: string | null): Promise<void> {
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw Error('invalid_probe_stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const started = new Set<string>();
  let succeeded = false, complete = false, buffered = '', output = '', bytes = 0;
  function frame(raw: string) {
    const lines = raw.split(/\r?\n/);
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    if (!event || !['error', 'run_complete', 'text', 'tool_start', 'tool_result'].includes(event)) return;
    const data = JSON.parse(lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')) as Record<string, unknown>;
    if (event === 'error') throw Error(sanitizeOpsSummary(data.code ?? data.error_kind, 80) || 'agent_error');
    if (event === 'run_complete') {
      if (data.completed !== 'complete' || data.cancelled === true) throw Error('run_incomplete');
      complete = true;
    }
    if (event === 'text' && data.studioUpdateNotice !== true && typeof data.delta === 'string') {
      output = (output + data.delta).slice(0, 4096);
    }
    if (event === 'tool_start' || event === 'tool_result') {
      if (!expectedTool || data.toolName !== expectedTool || typeof data.toolCallId !== 'string') throw Error('unexpected_probe_tool');
      if (event === 'tool_start') started.add(data.toolCallId);
      else if (started.has(data.toolCallId) && data.isError === false && !data.aborted) succeeded = true;
    }
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1_000_000) throw Error('probe_stream_limit');
      buffered += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffered))) {
        frame(buffered.slice(0, boundary.index));
        buffered = buffered.slice(boundary.index + boundary[0].length);
      }
    }
    if (!complete || (expectedTool ? !succeeded : output.trim() !== 'RDK_PROBE_OK'))
      throw Error('probe_completion_evidence_missing');
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function runAgentSseProbe(input: {
  config: AlertConfig;
  sessionId: string;
  key: 'synthetic-ai-chat' | 'synthetic-tool-call';
  message: string;
  expectedTool: string | null;
}): Promise<SyntheticProbeResult> {
  // 签名材料缺失时拒绝执行（fail closed，零耗时）：无签名的 AI/工具拨测会被
  // 服务端拒收，与其发出必然失败的请求，不如在这里直接给出可操作原因。
  if (!syntheticProbeSigningConfigured()) {
    return {
      key: input.key,
      ok: false,
      elapsedMs: 0,
      summary:
        '未配置 RDK_SYNTHETIC_PROBE_HMAC_SECRET（或 SSO_DIRECT_AES_KEY 兜底），已拒绝执行未签名的拨测请求',
    };
  }
  const startedAt = Date.now();
  const timeoutMs = probeTimeoutMs(input.config, input.key);
  try {
    const sessionId = `${input.config.synthetic.sessionIdPrefix}-${input.key}-${startedAt}`;
    const response = await fetch(`${internalBaseUrl()}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'text/event-stream', 'x-rdk-sso-session': input.sessionId,
        'user-agent': 'rdstudio-synthetic-probe/1', ...buildSyntheticProbeRequestHeaders({ sessionId, message: input.message }),
      },
      body: JSON.stringify({ sessionId, message: input.message, agentProvider: 'moss', chatScope: 'global',
        executionMode: 'plan', workflowMode: 'plan', uiLocale: 'zh' }),
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    await checkMossProbeResponse(response, input.expectedTool);
    const elapsedMs = Date.now() - startedAt;
    return {
      key: input.key,
      ok: true,
      elapsedMs,
      summary: input.expectedTool
        ? `Studio 对话完成且 ${input.expectedTool} 工具调用成功，${elapsedMs}ms`
        : `Studio 对话返回验收标记，${elapsedMs}ms`,
    };
  } catch (error) {
    return {
      key: input.key,
      ok: false,
      elapsedMs: Date.now() - startedAt,
      summary: `AI 拨测请求失败：${sanitizeOpsSummary(error, 180) || 'unknown_error'}`,
    };
  }
}

export function syntheticCredentialsConfigured(config: AlertConfig): boolean {
  return Boolean(config.synthetic.username.trim() && config.synthetic.password);
}

async function logoutCanary(sessionId: string): Promise<void> {
  await fetch(`${internalBaseUrl()}/api/sso/logout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-rdk-sso-session': sessionId,
      'user-agent': 'rdstudio-synthetic-probe/1',
    },
    body: '{}',
    signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined);
}

export async function runSyntheticProbeCycle(config: AlertConfig): Promise<SyntheticProbeResult[]> {
  const login = await loginCanary(config);
  const results = [login.result];
  if (!login.sessionId) {
    if (config.rules['synthetic-ai-chat'].enabled) {
      results.push({
        key: 'synthetic-ai-chat',
        ok: false,
        elapsedMs: 0,
        summary: '前置真实登录失败，未执行 AI 对话拨测',
      });
    }
    if (config.rules['synthetic-tool-call'].enabled) {
      results.push({
        key: 'synthetic-tool-call',
        ok: false,
        elapsedMs: 0,
        summary: '前置真实登录失败，未执行工具调用拨测',
      });
    }
    return results;
  }

  // 拨测**必须**在结束时登出 canary 会话。
  //
  // 真机排查（2026-09-17）：主站 worker 的 synthetic-ai-chat / synthetic-tool-call 自 08-05
  // 起持续报「DSH history exceeded the event bound」，而同一天手动跑同一份代码却立刻成功。
  // 原因是 `runAgentDshProbe` 抛错时这里直接冒泡出去，`logoutCanary` 从来不会执行：
  // canary 的会话留在登录态，下一次登录拿回同一个会话，历史事件只增不减，
  // 于是 probe 永远在同一个超限错误上打转——一次偶发失败被自己锁成了永久故障。
  // 用 try/finally 保证无论成败都登出，偶发失败不会自我固化。
  try {
    const probes: Promise<SyntheticProbeResult>[] = [];
    if (config.rules['synthetic-ai-chat'].enabled) {
      probes.push(runAgentSseProbe({
        config,
        sessionId: login.sessionId,
        key: 'synthetic-ai-chat',
        message: '这是 d-obs 系统拨测。请不要调用工具，只回复固定字符串 RDK_PROBE_OK。',
        expectedTool: null,
      }));
    }
    if (config.rules['synthetic-tool-call'].enabled) {
      probes.push(runAgentSseProbe({
        config,
        sessionId: login.sessionId,
        key: 'synthetic-tool-call',
        message:
          '这是 d-obs 系统拨测。你必须调用只读 device_list_all 工具查看当前设备列表，然后简短结束；不要调用其他工具。',
        expectedTool: 'device_list_all',
      }));
    }
    results.push(...await Promise.all(probes));
  } finally {
    await logoutCanary(login.sessionId).catch(() => undefined);
  }
  return results;
}
