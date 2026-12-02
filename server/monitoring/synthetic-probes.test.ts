import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMossProbeResponse } from './synthetic-probes.js';

const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
const completed = event('run_complete', { completed: 'complete' });
const stream = (...frames: string[]) => new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } });

test('plain canary requires the visible marker and successful completion', async () => {
  const notice = event('text', { delta: 'Studio 已有新版本', studioUpdateNotice: true });
  await checkMossProbeResponse(stream(event('text', { delta: 'RDK_' }), event('text', { delta: 'PROBE_OK' }), notice, completed), null);
  await assert.rejects(checkMossProbeResponse(stream(completed), null), /evidence_missing/);
  await assert.rejects(checkMossProbeResponse(stream(event('text', { delta: 'RDK_PROBE_OK 附加输出' }), completed), null), /evidence_missing/);
  await assert.rejects(checkMossProbeResponse(stream(event('text', { delta: 'RDK_PROBE_OK' }), event('run_complete', { completed: 'partial' })), null), /run_incomplete/);
});

test('tool canary verifies the requested start and successful result on the same call', async () => {
  const tool = { toolName: 'device_list_all', toolCallId: 'call-a' };
  const start = event('tool_start', tool);
  const success = event('tool_result', { ...tool, isError: false });
  await checkMossProbeResponse(stream(start, success, completed), tool.toolName);
  await assert.rejects(checkMossProbeResponse(stream(success, completed), tool.toolName), /evidence_missing/);
  await assert.rejects(checkMossProbeResponse(stream(start, event('tool_result', { ...tool, isError: true }), completed), tool.toolName), /evidence_missing/);
  await assert.rejects(checkMossProbeResponse(stream(start, success, completed), null), /unexpected_probe_tool/);
});
