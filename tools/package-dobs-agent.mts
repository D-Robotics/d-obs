import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVisionArchive } from '../server/vision-workshop/vision-workshop-export.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.join(root, 'plugins/d-obs-agent');
// Explicit allowlist: configuration, tests, credentials and working-tree artifacts never enter the ZIP.
const files = ['.codex-plugin/plugin.json', '.mcp.json', 'README.md', 'mcp/bridge.mjs', 'mcp/studio-config.mjs', 'skills/d-obs-query/SKILL.md'];
const entries = await Promise.all(files.map(async name => ({ name, data: await readFile(path.join(plugin, name)) })));
entries.push({ name: 'LICENSE', data: await readFile(path.join(root, 'LICENSE')) });
const manifest = { version: '0.1.0', publication: 'not_published', productionConnection: 'unverified',
  files: entries.map(entry => ({ path: entry.name, bytes: entry.data.length, sha256: createHash('sha256').update(entry.data).digest('hex') })) };
entries.push({ name: 'SOURCE-MANIFEST.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') });
const output = path.resolve(process.argv[2] ?? path.join(root, 'output/d-obs-agent-0.1.0.zip'));
await mkdir(path.dirname(output), { recursive: true });
const archive = await createVisionArchive(entries);
await writeFile(output, archive, { flag: 'wx' });
console.log(JSON.stringify({ output, bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), ...manifest }));
