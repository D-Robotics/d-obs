/**
 * 架构适应度：server/ 源码静态导入图必须无环，跨模块依赖必须走显式白名单。
 *
 * 静态导入环在 ESM 下是否炸出 "Cannot access before initialization" 取决于求值顺序，
 * 属于「现在能跑、下次改动就炸」的隐患，因此按源码级从严判定：仅类型的 `import type`
 * 与 `export … from` 同样计入；惰性 `import()` 不在加载期求值，不计入。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(full, out);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$|\.d\.ts$|\.spec\./.test(entry.name)) out.push(full);
  }
  return out;
}

const sourceFiles = listSourceFiles(serverRoot);
const sourceSet = new Set(sourceFiles);

function resolveImport(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), specifier);
  const candidates = [/\.js$/.test(base) ? [base.replace(/\.js$/, '.ts')] : [], base, `${base}.ts`].flat();
  return candidates.find((candidate) => sourceSet.has(candidate)) ?? null;
}

function listStaticImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

const importGraph = new Map<string, string[]>();
for (const file of sourceFiles) {
  const targets = new Set<string>();
  for (const specifier of listStaticImports(file)) {
    const resolved = resolveImport(file, specifier);
    if (resolved && resolved !== file) targets.add(resolved);
  }
  importGraph.set(file, [...targets]);
}

/** Tarjan 强连通分量；返回成员数 ≥2 的分量。 */
function findCycles(graph: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;
  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node)!, index.get(next)!));
      }
    }
    if (low.get(node) === index.get(node)) {
      const members: string[] = [];
      let popped = '';
      do {
        popped = stack.pop()!;
        onStack.delete(popped);
        members.push(popped);
      } while (popped !== node);
      if (members.length > 1) components.push(members.sort());
    }
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return components.sort((a, b) => b.length - a.length);
}

const relative = (file: string): string => path.relative(serverRoot, file).split(path.sep).join('/');

/**
 * 已登记在案、尚未消除的循环依赖（棘轮基线）。
 *
 * 视觉工作台的 11 个文件里有一组真实的值级环：access → service（VisionWorkshopError）
 * → delivery（验收求值）→ readiness（visionRecoveryStatus）→ calibration
 * （visionCalibrationMapping）→ access。拆解要把错误类型、验收求值与恢复状态下沉为叶子模块，
 * 并把 11 个文件互相引用的类型集中进一份 types 模块；改动面覆盖该模块全部文件，
 * 单独一次提交风险偏高，故先按现状登记，稳定后逐组消账。
 *
 * 规则：只允许减少，不允许新增；新增环会被断言直接打回，消除后必须同步删除条目。
 */
const KNOWN_CYCLES: string[][] = [[
  'vision-workshop/vision-workshop-access.ts',
  'vision-workshop/vision-workshop-ai-debug.ts',
  'vision-workshop/vision-workshop-ai-model.ts',
  'vision-workshop/vision-workshop-calibration-mapping.ts',
  'vision-workshop/vision-workshop-calibration.ts',
  'vision-workshop/vision-workshop-capacity.ts',
  'vision-workshop/vision-workshop-delivery.ts',
  'vision-workshop/vision-workshop-device.ts',
  'vision-workshop/vision-workshop-mcp-projection.ts',
  'vision-workshop/vision-workshop-readiness.ts',
  'vision-workshop/vision-workshop-service.ts',
]];

test('server 源码导入图无新增循环依赖', () => {
  assert.ok(sourceFiles.length > 300, `源文件数量异常：${sourceFiles.length}`);
  const cycles = findCycles(importGraph);
  const key = (members: string[]): string => members.map(relative).sort().join('|');
  const knownSet = new Set(KNOWN_CYCLES.map(members => [...members].sort().join('|')));
  const unexpected = cycles.filter(members => !knownSet.has(key(members)));
  assert.deepEqual(
    unexpected.map(members => members.map(relative).sort()),
    [],
    `新增了 ${unexpected.length} 组循环依赖：\n${unexpected
      .map((members, i) => `  #${i + 1} (${members.length} 文件)：${members.map(relative).join(' | ')}`)
      .join('\n')}`,
  );
  const actual = new Set(cycles.map(key));
  assert.deepEqual(
    KNOWN_CYCLES.filter(members => !actual.has([...members].sort().join('|'))),
    [],
    '已登记的循环依赖已被消除，请同步从 KNOWN_CYCLES 删除对应条目（棘轮只允许收紧）',
  );
});


const VISION_WORKSHOP_DIR = 'vision-workshop/';

/** 视觉工作台可以引用的外部模块：守卫、操作目录、MCP 分派与模型通道。 */
const VISION_WORKSHOP_MAY_IMPORT = new Set([
  'monitoring/observability-route-kit.ts',
  'monitoring/platform-operation-metadata.ts',
  'monitoring/platform-operation-types.ts',
  'monitoring/platform-operations.ts',
  'monitoring/rdk-log-evidence.ts',
  'monitoring/ssh-log-routes.ts',
  'observability/agent-mcp.ts',
  'observability/copilot-model.ts',
]);

/** 可以引用视觉工作台的外部文件：进程入口、路由装配、数据中心桥、操作目录登记、平台 MCP 分派与插件桥。 */
const MAY_IMPORT_VISION_WORKSHOP = new Set([
  'main.ts',
  'monitoring/data-center-vision-bridge.ts',
  'monitoring/observability-routes.ts',
  'monitoring/platform-operation-metadata.ts',
  'monitoring/platform-operations.ts',
  'plugins/plugin-camera-workshop.ts',
]);

test('视觉工作台与平台其余部分之间只经显式白名单互相引用', () => {
  const outbound: string[] = [];
  const inbound: string[] = [];
  for (const [from, targets] of importGraph) {
    const fromInside = relative(from).startsWith(VISION_WORKSHOP_DIR);
    for (const to of targets) {
      const toInside = relative(to).startsWith(VISION_WORKSHOP_DIR);
      if (fromInside === toInside) continue;
      const edge = `${relative(from)} -> ${relative(to)}`;
      if (fromInside) outbound.push(edge);
      else inbound.push(edge);
    }
  }
  assert.deepEqual(
    outbound.filter((edge) => !VISION_WORKSHOP_MAY_IMPORT.has(edge.split(' -> ')[1]!)),
    [],
    '视觉工作台引用了白名单之外的平台模块；确需新增时同步更新白名单，并在提交说明里写明依赖理由',
  );
  assert.deepEqual(
    inbound.filter((edge) => !MAY_IMPORT_VISION_WORKSHOP.has(edge.split(' -> ')[0]!)),
    [],
    '平台其余部分出现了白名单之外的对视觉工作台的引用；装配应收敛在既有入口',
  );
});
