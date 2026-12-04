import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  createDeflateZip,
  extractZipEntries,
  packageVisionDistribution,
  verifyVisionDistribution,
} from './package-vision-distribution.mts';

test('packageVisionDistribution builds studio.zip & classroom.zip directly from repo sources and passes blackbox MCP verification', async () => {
  const out = await mkdtemp(path.join(tmpdir(), 'vision-dist-test-'));
  try {
    await writeFile(path.join(out, 'classroom.html'), '<!doctype html><title>lesson fixture</title>\n', 'utf8');
    const receipt = await packageVisionDistribution({
      outputDir: out,
      studioVersion: '1.5.11',
      classroomVersion: '1.5.9-rc.27',
      verify: true,
    });
    assert.equal(receipt.studio.version, '1.5.11');
    assert.equal(receipt.classroom.version, '1.5.9-rc.27');
    assert.ok(receipt.studio.bytes < 4 * 1024 * 1024, `expected slim studio.zip (<4 MiB), got ${receipt.studio.bytes}`);
    assert.ok(
      receipt.classroom.bytes < 4 * 1024 * 1024,
      `expected slim classroom.zip (<4 MiB), got ${receipt.classroom.bytes}`,
    );
    assert.ok(receipt.classroomManifestPath);
    assert.ok(receipt.verified);
    assert.equal(receipt.verified.studio.cameraBridgeVersion, '1.5.11');
    assert.equal(receipt.verified.studio.cameraPluginVersionTool, '1.5.11');
    assert.equal(receipt.verified.studio.courseServerVersion, '1.5.11');
    assert.equal(receipt.verified.classroom.cameraBridgeVersion, '1.5.9-rc.27');
    assert.equal(receipt.verified.classroom.cameraPluginVersionTool, '1.5.9-rc.27');
    assert.equal(receipt.verified.classroom.courseServerVersion, '1.5.9-rc.27');
    assert.ok(receipt.verified.studio.courseTools >= 16);

    // Verify new bringup/preview permissions and dynamic slim asset omission inside studio.zip
    const studioZip = await readFile(path.join(out, 'studio.zip'));
    const entries = extractZipEntries(studioZip);
    const mcpJson = JSON.parse(entries.get('rdk-camera-workshop/.mcp.json')!.toString('utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string>; permissions?: { tools?: Record<string, string> } }>;
    };
    // The packaged launch configuration must keep the onboarding diagnostics that the README contract describes.
    assert.equal(mcpJson.mcpServers['rdk-camera-workshop']?.env?.RDK_CAMERA_WORKSHOP_ONBOARDING, '1');
    assert.equal(mcpJson.mcpServers['rdk-camera-workshop']?.permissions?.tools?.vision_camera_bringup_flow, 'approval');
    assert.equal(mcpJson.mcpServers['rdk-camera-workshop']?.permissions?.tools?.vision_ai_debug_preview, 'readonly');
    assert.equal(mcpJson.mcpServers['rdk-camera-workshop']?.permissions?.tools?.vision_camera_frame_preview, 'readonly');
    assert.ok(entries.has('rdk-camera-workshop/web/isp-example/gamma-20.png'));
    assert.ok(!entries.has('rdk-camera-workshop/web/isp-example/gamma-15.png'));

    // Tampering with bridge.mjs version inside ZIP must be caught by verifyVisionDistribution
    const bridgeKey = 'rdk-camera-workshop/mcp/bridge.mjs';
    entries.set(
      bridgeKey,
      Buffer.from(entries.get(bridgeKey)!.toString('utf8').replace("'1.5.11'", "'1.2.0'"), 'utf8'),
    );
    await writeFile(
      path.join(out, 'studio.zip'),
      createDeflateZip([...entries.entries()].map(([name, data]) => ({ name, data }))),
    );
    await assert.rejects(verifyVisionDistribution(out), /mismatch|Integrity/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
