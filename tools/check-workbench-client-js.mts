/**
 * TypeScript Compiler API static analyzer for the assembled d-obs browser
 * workbench bundle (workbench.<hash>.js + V3 Source Map).
 *
 * Catches client-side bugs at build/CI time before they ever hit a browser:
 *   1. Zero TypeScript/ECMAScript parse or syntax errors across all 30+ modules
 *   2. Zero duplicate top-level const/let/class declarations across modules
 *   3. Zero unguarded `event.target.closest(...)` calls (Document/Text node safety)
 *   4. Zero forbidden `document.write(...)` or bare `eval(...)` calls
 *   5. Valid V3 Source Map linked by `//# sourceMappingURL=`
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { getObservabilityPageAssets } from '../server/monitoring/observability-page-assets.js';

export interface ClientJsIssue {
  rule:
    | 'syntax'
    | 'duplicate-top-level'
    | 'unguarded-target-closest'
    | 'forbidden-api'
    | 'source-map'
    | 'inline-event-handler';
  line: number;
  message: string;
}

export interface ClientJsAuditResult {
  ok: boolean;
  jsBytes: number;
  lineCount: number;
  sourceMapSources: number;
  issues: ClientJsIssue[];
}

function isGuardedClosestCall(node: ts.CallExpression): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isConditionalExpression(cur)) {
      const condText = cur.condition.getText();
      if (/typeof\s+[^&|]+closest\s*===\s*['"]function['"]|instanceof\s+Element|\.closest\b/.test(condText)) {
        return true;
      }
    }
    if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      const leftText = cur.left.getText();
      if (/\.closest\b|instanceof\s+Element/.test(leftText)) return true;
    }
    if (ts.isIfStatement(cur)) {
      const condText = cur.expression.getText();
      if (/typeof\s+[^&|]+closest\s*===\s*['"]function['"]|instanceof\s+Element/.test(condText)) {
        return true;
      }
    }
    if (ts.isFunctionLike(cur) || ts.isBlock(cur)) break;
    cur = cur.parent;
  }
  return false;
}

export function analyzeWorkbenchClientJs(
  jsSource: string,
  sourceMapJsonText?: string,
  expectedMapFilename?: string,
  servedHtmlShell?: string,
): ClientJsAuditResult {
  const issues: ClientJsIssue[] = [];
  const sourceFile = ts.createSourceFile(
    'workbench.js',
    jsSource,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  // 1. Parse / syntax diagnostics via TypeScript compiler
  const parseDiags = (sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  for (const diag of parseDiags) {
    const pos = typeof diag.start === 'number'
      ? sourceFile.getLineAndCharacterOfPosition(diag.start).line + 1
      : 1;
    issues.push({
      rule: 'syntax',
      line: pos,
      message: ts.flattenDiagnosticMessageText(diag.messageText, ' '),
    });
  }

  // 2. Duplicate top-level lexical declarations (const/let/class)
  const topLexical = new Map<string, number>();
  for (const stmt of sourceFile.statements) {
    if (ts.isVariableStatement(stmt)) {
      const flags = stmt.declarationList.flags;
      const isLexical = Boolean(flags & (ts.NodeFlags.Const | ts.NodeFlags.Let));
      if (!isLexical) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const name = decl.name.text;
          const line = sourceFile.getLineAndCharacterOfPosition(decl.name.getStart(sourceFile)).line + 1;
          const prev = topLexical.get(name);
          if (prev !== undefined) {
            issues.push({
              rule: 'duplicate-top-level',
              line,
              message: `Duplicate top-level lexical identifier '${name}' (first declared at line ${prev})`,
            });
          } else {
            topLexical.set(name, line);
          }
        }
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      const name = stmt.name.text;
      const line = sourceFile.getLineAndCharacterOfPosition(stmt.name.getStart(sourceFile)).line + 1;
      const prev = topLexical.get(name);
      if (prev !== undefined) {
        issues.push({
          rule: 'duplicate-top-level',
          line,
          message: `Duplicate top-level class '${name}' (first declared at line ${prev})`,
        });
      } else {
        topLexical.set(name, line);
      }
    }
  }

  // 3. AST walk: unguarded event.target.closest(...) & forbidden APIs
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'closest') {
        const targetText = expr.expression.getText(sourceFile).trim();
        if (/^(?:event|evt|e)\.target$/i.test(targetText) && !isGuardedClosestCall(node)) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          issues.push({
            rule: 'unguarded-target-closest',
            line,
            message: `Unguarded ${targetText}.closest(...) may throw on Document/Text nodes; guard with typeof ...closest === 'function'`,
          });
        }
      }
      if (
        ts.isPropertyAccessExpression(expr)
        && expr.expression.getText(sourceFile) === 'document'
        && (expr.name.text === 'write' || expr.name.text === 'writeln')
      ) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        issues.push({
          rule: 'forbidden-api',
          line,
          message: `Forbidden document.${expr.name.text}() call in workbench client JS`,
        });
      }
      if (ts.isIdentifier(expr) && expr.text === 'eval') {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        issues.push({
          rule: 'forbidden-api',
          line,
          message: 'Forbidden bare eval() call in workbench client JS',
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  // 4. Source map validation
  let sourceMapSources = 0;
  if (sourceMapJsonText !== undefined) {
    try {
      const parsed = JSON.parse(sourceMapJsonText) as {
        version?: number;
        sources?: string[];
        mappings?: string;
      };
      if (parsed.version !== 3 || !Array.isArray(parsed.sources) || !parsed.mappings) {
        issues.push({ rule: 'source-map', line: 1, message: 'Invalid V3 Source Map structure' });
      } else {
        sourceMapSources = parsed.sources.length;
      }
      if (expectedMapFilename && !jsSource.includes(`//# sourceMappingURL=${expectedMapFilename}`)) {
        issues.push({
          rule: 'source-map',
          line: 1,
          message: `Missing //# sourceMappingURL=${expectedMapFilename} directive`,
        });
      }
    } catch (err) {
      issues.push({
        rule: 'source-map',
        line: 1,
        message: `Malformed Source Map JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // 5. Strict CSP readiness: no inline HTML on* event handler attributes in served HTML shell
  if (servedHtmlShell) {
    const htmlWithoutScripts = servedHtmlShell.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const htmlLines = htmlWithoutScripts.split('\n');
    for (let i = 0; i < htmlLines.length; i += 1) {
      const m = htmlLines[i].match(/\s(on(?:click|change|input|submit|keydown|keyup|load|error|focus|blur))\s*=/i);
      if (m) {
        issues.push({
          rule: 'inline-event-handler',
          line: i + 1,
          message: `Inline HTML event attribute '${m[1]}=' violates strict hash-based script-src CSP`,
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    jsBytes: Buffer.byteLength(jsSource, 'utf8'),
    lineCount: jsSource.split('\n').length,
    sourceMapSources,
    issues,
  };
}

function main(): void {
  const assets = getObservabilityPageAssets();
  const result = analyzeWorkbenchClientJs(
    assets.js.raw.toString('utf8'),
    assets.jsMap.raw.toString('utf8'),
    assets.jsMap.filename,
    assets.defaultHtml.raw.toString('utf8'),
  );
  console.log(
    `WORKBENCH_CLIENT_JS_AUDIT ${result.ok ? 'PASS' : 'FAIL'} ` +
      `bytes=${result.jsBytes} lines=${result.lineCount} sourceMapModules=${result.sourceMapSources} issues=${result.issues.length}`,
  );
  for (const issue of result.issues) {
    console.error(`  - [${issue.rule}] line ${issue.line}: ${issue.message}`);
  }
  if (!result.ok) process.exit(1);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
