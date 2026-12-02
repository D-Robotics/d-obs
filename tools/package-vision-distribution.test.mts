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
      studioVersion: '1.5.10',
      classroomVersion: '1.5.9-rc.26',
      verify: true,
    });
    assert.equal(receipt.studio.version, '1.5.10');
    assert.equal(receipt.classroom.version, '1.5.9-rc.26');
    assert.ok(receipt.classroomManifestPath);
    assert.ok(receipt.verified);
    assert.equal(receipt.verified.studio.cameraBridgeVersion, '1.5.10');
    assert.equal(receipt.verified.studio.cameraPluginVersionTool, '1.5.10');
    assert.equal(receipt.verified.studio.courseServerVersion, '1.5.10');
    assert.equal(receipt.verified.classroom.cameraBridgeVersion, '1.5.9-rc.26');
    assert.equal(receipt.verified.classroom.cameraPluginVersionTool, '1.5.9-rc.26');
    assert.equal(receipt.verified.classroom.courseServerVersion, '1.5.9-rc.26');
    assert.ok(receipt.verified.studio.courseTools >= 16);

    // Tampering with bridge.mjs version inside ZIP must be caught by verifyVisionDistribution
    const studioZip = await readFile(path.join(out, 'studio.zip'));
    const entries = extractZipEntries(studioZip);
    const bridgeKey = 'rdk-camera-workshop/mcp/bridge.mjs';
    entries.set(
      bridgeKey,
      Buffer.from(entries.get(bridgeKey)!.toString('utf8').replace("'1.5.10'", "'1.2.0'"), 'utf8'),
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
