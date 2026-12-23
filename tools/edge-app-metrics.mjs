#!/usr/bin/env node
/**
 * 应用层指标写入助手：给板端应用（推理脚本 / ROS 节点 / 视频流水线）提供一行式埋点。
 *
 * 写出的 JSON 文件由 edge-agent 每轮读取并合并成 app_<key> 指标上报 d-obs
 * （默认 /run/rdk-edge-agent/app-metrics.json，可用 RDK_EDGE_APP_METRICS_FILE 覆盖）。
 * 文件带 ts 时间戳，超过 5 分钟不更新会被 agent 视为过期忽略——应用卡死时不会
 * 继续上报僵尸帧率。
 *
 * 用法（CLI，可反复调用，默认合并已有字段）：
 *   node tools/edge-app-metrics.mjs fps=29.5 infer_ms=12.3 ros_nodes=4
 *   node tools/edge-app-metrics.mjs --reset            # 清空
 *   node tools/edge-app-metrics.mjs --file /tmp/app.json fps=30
 *
 * 用法（模块）：
 *   import { reportAppMetrics } from './edge-app-metrics.mjs';
 *   await reportAppMetrics({ fps, infer_ms: inferMs, drop_frames: dropped });
 *
 * 其它语言直接用同样格式写文件即可（Python）：
 *   json.dump({"ts": time.time(), "metrics": {"fps": 29.5, "infer_ms": 12.3}},
 *             open("/run/rdk-edge-agent/app-metrics.json.tmp", "w"))
 *   os.replace("....tmp", "/run/rdk-edge-agent/app-metrics.json")
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_APP_METRICS_PATH = '/run/rdk-edge-agent/app-metrics.json';
const MAX_KEYS = 12;

export function resolveAppMetricsPath(options = {}) {
  return options.file || String(process.env.RDK_EDGE_APP_METRICS_FILE || '').trim() || DEFAULT_APP_METRICS_PATH;
}

export async function reportAppMetrics(values, options = {}) {
  const file = resolveAppMetricsPath(options);
  const metrics = {};
  if (options.merge !== false) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      const source = parsed && typeof parsed === 'object' && parsed.metrics && typeof parsed.metrics === 'object'
        ? parsed.metrics
        : parsed;
      if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [key, value] of Object.entries(source)) {
          const num = Number(value);
          if (key !== 'ts' && key !== 'timestamp' && key !== 'metrics' && Number.isFinite(num)) metrics[key] = num;
        }
      }
    } catch {
      // 首次写入或旧文件损坏：从空对象开始
    }
  }
  for (const [key, value] of Object.entries(values || {})) {
    if (key === 'ts' || key === 'timestamp' || key === 'metrics') continue;
    const num = Number(value);
    if (!Number.isFinite(num)) continue;
    metrics[String(key).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 24)] = num;
  }
  const keys = Object.keys(metrics).slice(0, MAX_KEYS);
  const limited = {};
  for (const key of keys) limited[key] = metrics[key];

  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ ts: Date.now(), metrics: limited })}\n`, 'utf8');
  await rename(tmp, file);
  return { file, metrics: limited };
}

async function main(argv = process.argv.slice(2)) {
  const fileIndex = argv.indexOf('--file');
  const file = fileIndex >= 0 ? argv[fileIndex + 1] : undefined;
  const reset = argv.includes('--reset');
  const values = {};
  for (const arg of argv) {
    const match = /^([a-zA-Z_][a-zA-Z0-9_.]*)=(-?\d+(?:\.\d+)?)$/.exec(arg);
    if (match) values[match[1]] = Number(match[2]);
  }
  if (!reset && !Object.keys(values).length) {
    process.stderr.write(
      '用法: node tools/edge-app-metrics.mjs [--file <path>] [--reset] key=number [key=number ...]\n' +
        '例如: node tools/edge-app-metrics.mjs fps=29.5 infer_ms=12.3 ros_nodes=4\n',
    );
    return 2;
  }
  const result = await reportAppMetrics(reset ? {} : values, { file, merge: !reset });
  process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then((code) => { process.exitCode = code ?? 0; }).catch((error) => {
    process.stderr.write(`[edge-app-metrics] ${error?.message || error}\n`);
    process.exitCode = 1;
  });
}
