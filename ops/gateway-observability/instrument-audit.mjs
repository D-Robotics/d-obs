import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const [source, destination] = process.argv.slice(2);
assert.ok(source && destination && path.resolve(source) !== path.resolve(destination));
const observerFile = 'gateway-observer.mjs';
const gatewayFile = 'gateway.mjs';
const read = name => fs.readFileSync(path.join(source, name), 'utf8');
function replace(text, before, after, expected = 1) {
  assert.equal(text.split(before).length - 1, expected, before);
  return text.replaceAll(before, () => after);
}

let observer = read(observerFile);
observer = replace(observer, "export function observeRequest(req, res, run) {", `function parseAuditTraceparent(value) {
  if (typeof value !== 'string') return null;
  const parts = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/.exec(value);
  return parts && !/^0+$/.test(parts[1]) && !/^0+$/.test(parts[2]) ? value : null;
}
export function observeRequest(req, res, run) {`);
observer = replace(observer, "  res.setHeader('X-Request-ID', id);", `  res.setHeader('X-Request-ID', id);
  const traceparent = parseAuditTraceparent(req.headers.traceparent);`);
observer = replace(observer, "method: req.method, pid: process.pid});", "method: req.method, pid: process.pid, ...(traceparent ? {traceparent} : {})});");
observer = replace(observer, "meaningful: info.meaningful, attempts: state.attempts});", "meaningful: info.meaningful, attempts: state.attempts, ...(Number.isSafeInteger(state.fallbackHops) ? {fallbackHops:state.fallbackHops} : {})});");
observer = replace(observer, "export function observerId()", `export function observerRouteEvaluated() {
  const state = context.getStore();
  if (state && state.fallbackHops === undefined) state.fallbackHops = 0;
}
export function observerFallback() {
  const state = context.getStore();
  if (state && state.fallbackHops !== undefined) state.fallbackHops++;
}
export function observerId()`);
let gateway = read(gatewayFile);
gateway = replace(gateway, "observedFetch, observerId} from './gateway-observer.mjs'", "observedFetch, observerId, observerRouteEvaluated, observerFallback} from './gateway-observer.mjs'");
gateway = replace(gateway, '    for (const candidate of targets) {', '    observerRouteEvaluated();\n    for (const candidate of targets) {');
assert.equal((gateway.match(/attempt\.fallback = true;/g) || []).length, 4);
gateway = gateway.replace(/^(\s*)attempt\.fallback = true;/gm, '$1attempt.fallback = true;\n$1observerFallback();');
fs.writeFileSync(path.join(destination, observerFile), observer, {flag:'wx',mode:0o600});
fs.writeFileSync(path.join(destination, gatewayFile), gateway, {flag:'wx',mode:0o600});
