#!/usr/bin/env node
/**
 * Robot learning platform MCP launcher for WorkBuddy. Node >=22; no dependencies.
 *
 * - Finds the platform checkout/package (env, ~/.config/rdk-platform/learning.json,
 *   legacy ~/.config/rdk-robot-learning-platform/plugin.json, or nearby discovery).
 * - Starts the platform's own MCP adapter (services/duck-lab-mcp/server.ts) unchanged.
 * - If the platform is not configured/ready yet, serves a minimal MCP exposing
 *   rdk_platform_status with the exact error and fix hint, so the connector still
 *   reports a readable state instead of failing to start.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { MCP_SERVER_INFO, launchCommand, publicStatus, resolvePlatform } from './learning-platform.mjs';

const INPUT_LIMIT = 128 * 1024;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const FALLBACK_TOOL = {
  name: 'rdk_platform_status',
  description: '读取机器人学习平台连接状态。连接器尚未找到或无法启动学习平台 MCP 时，返回错误码、修复提示与候选路径。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};

function statusPayload(env) {
  const resolution = resolvePlatform(env);
  if (resolution.ok) {
    return publicStatus(resolution, {
      connected: false,
      restartRequired: true,
      message: '已找到机器人学习平台，但当前连接器仍处于未就绪兜底模式。请新开对话或重新启用 robot-learning 连接器以加载完整工具。',
    });
  }
  return publicStatus(resolution, {
    connected: false,
    message: '机器人学习平台 MCP 尚未就绪，按 hint 修复后新开对话或重新启用 robot-learning 连接器。',
  });
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export function dispatchFallback(message, env = process.env) {
  if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || message.id !== undefined && typeof message.id !== 'string' && !(typeof message.id === 'number' && Number.isFinite(message.id))) {
    return rpcError(null, -32600, 'invalid request');
  }
  if (message.id === undefined) return null;
  const { id, method } = message;
  const params = message.params ?? {};
  if (!record(params)) return rpcError(id, -32602, 'invalid params');
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(params.protocolVersion) ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
        instructions: '机器人学习平台连接器尚未就绪，仅提供 rdk_platform_status 用于读取真实原因与修复提示；修复后请新开对话或重新启用连接器。',
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [FALLBACK_TOOL] } };
  if (method !== 'tools/call') return rpcError(id, -32601, 'unknown method');
  if (params.name !== FALLBACK_TOOL.name) {
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'learning_platform_connector_not_ready' }], isError: true } };
  }
  if (params.arguments !== undefined && (!record(params.arguments) || Object.keys(params.arguments).length)) {
    return rpcError(id, -32602, 'invalid params');
  }
  const status = statusPayload(env);
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(status) }],
      structuredContent: status,
      isError: false,
    },
  };
}

export async function runFallback(env = process.env) {
  let pending = Buffer.alloc(0);
  let oversized = false;
  async function output(value) {
    if (value && !process.stdout.write(JSON.stringify(value) + '\n')) await once(process.stdout, 'drain');
  }
  async function line() {
    if (oversized) await output(rpcError(null, -32600, 'input_too_large'));
    else if (pending.length) {
      let message;
      try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pending)); }
      catch { await output(rpcError(null, -32700, 'parse error')); return; }
      await output(dispatchFallback(message, env));
    }
  }
  for await (const chunk of process.stdin) {
    let start = 0;
    for (let i = 0; i <= chunk.length; i++) {
      if (i !== chunk.length && chunk[i] !== 10) continue;
      if (!oversized) {
        const fragment = chunk.subarray(start, i);
        if (pending.length + fragment.length > INPUT_LIMIT) { pending = Buffer.alloc(0); oversized = true; }
        else pending = Buffer.concat([pending, fragment]);
      }
      if (i !== chunk.length) { await line(); pending = Buffer.alloc(0); oversized = false; }
      start = i + 1;
    }
  }
  await line();
}

const HELP = `RDK robot learning platform MCP launcher
Usage: node mcp/learning-bridge.mjs [--check|--help]
--check  validate discovery/config/runtime and print JSON without starting MCP.
Reads RDK_RLP_CONFIG, ~/.config/rdk-platform/learning.json or
~/.config/rdk-robot-learning-platform/plugin.json; RDK_ROBOT_LEARNING_PLATFORM_ROOT,
_NODE and _MCP_MODE override.`;

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes('--help')) { process.stdout.write(HELP + '\n'); return; }
  if (argv.includes('--check')) {
    const resolution = resolvePlatform(env);
    const payload = resolution.ok
      ? {
          ok: true,
          root: resolution.root,
          mode: resolution.mode,
          entry: resolution.entry,
          nodeVersion: resolution.nodeVersion,
          packageVersion: resolution.packageVersion,
          configPath: resolution.configPath,
          command: resolution.node,
        }
      : publicStatus(resolution);
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  const resolution = resolvePlatform(env);
  if (!resolution.ok) { await runFallback(env); return; }
  const launch = launchCommand(resolution, resolution.config);
  const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, stdio: 'inherit', windowsHide: true });
  const forward = signal => { if (!child.killed) child.kill(signal); };
  const onInterrupt = () => forward('SIGINT');
  const onTerminate = () => forward('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  child.once('error', error => {
    process.stderr.write(`[rdk-platform] learning MCP could not start: ${error.message}\n`);
    process.exit(1);
  });
  child.once('exit', (code, signal) => {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
    process.exit(code ?? (signal === 'SIGINT' ? 130 : 143));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(`[rdk-platform] ${error.message}\n`); process.exitCode = 1; });
}
