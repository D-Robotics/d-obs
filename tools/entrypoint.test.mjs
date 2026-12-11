import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isMainImport } from './entrypoint.mjs';

const here = resolve('tools');

test('isMainImport: 经软链路径启动时仍判定为入口，被其他模块导入时判定为非入口', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'entrypoint-test-'));
  try {
    // 保留目录层级：探测脚本通过相对路径引用 entrypoint.mjs。
    const real = join(dir, 'releases', 'r1', 'tools');
    await mkdir(real, { recursive: true });
    await cp(join(here, 'entrypoint.mjs'), join(real, 'entrypoint.mjs'));
    const probe = join(real, 'probe.mjs');
    await writeFile(probe, [
      "import { isMainImport } from './entrypoint.mjs';",
      "process.stdout.write(isMainImport(import.meta.url) ? 'MAIN' : 'IMPORTED');",
    ].join('\n'));
    await mkdir(join(dir, 'link'));
    const link = join(dir, 'link', 'current');
    await symlink(join(dir, 'releases', 'r1'), link);

    const direct = spawnSync(process.execPath, [link + '/tools/probe.mjs'], { encoding: 'utf8' });
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(direct.stdout, 'MAIN', '软链路径启动必须被识别为入口');

    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(probe).href)}).then(() => process.stdout.write('LOADED'))`], { encoding: 'utf8' });
    assert.equal(imported.stdout, 'IMPORTEDLOADED', '被导入时探测脚本不得执行入口逻辑');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('isMainImport: 未传模块地址、入口参数不存在时都返回 false 而不是抛错', () => {
  const helper = pathToFileURL(join(here, 'entrypoint.mjs')).href;
  assert.equal(isMainImport(undefined), false, '未传模块地址时不得默认取工具文件自身的地址');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `process.argv[1] = '/nonexistent/entry-probe.mjs'; const { isMainImport } = await import(${JSON.stringify(helper)}); process.stdout.write(String(isMainImport('file:///nowhere.mjs')));`], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'false', '入口参数指向不存在的文件时返回 false');
});

test('standalone-distributed tools import only Node builtins (they are served or packaged as single files)', async () => {
  const { readFile: read } = await import('node:fs/promises');
  for (const name of ['data-center-upload.mjs', 'vision-workshop-device-runner.mjs']) {
    const source = await read(join(here, name), 'utf8');
    const specifiers = [...source.matchAll(/^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((match) => match[1]);
    assert.ok(specifiers.length > 0, `${name} 应有导入语句`);
    assert.deepEqual(specifiers.filter((item) => !item.startsWith('node:')), [], `${name} 不得依赖同级或仓库内文件`);
  }
});
