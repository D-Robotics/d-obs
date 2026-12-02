import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [source, destination] = process.argv.slice(2);
assert.ok(source && destination && resolve(source) !== resolve(destination));
let observer = readFileSync(source, 'utf8');
function replace(before, after) {
  assert.equal(observer.split(before).length, 2, before);
  observer = observer.replace(before, () => after);
}
replace("    if (state.firstByte == null) state.firstByte = now - state.start;",
  "    state.lastBodyAt = now;\n    if (state.firstByte == null) state.firstByte = now - state.start;");
replace("    const chat = endpoint.endsWith('/chat/completions');", `    const contentType = String(res.getHeader('content-type') || '').toLowerCase();
    const responseMode = sse ? 'stream' : contentType.includes('application/json') ? 'buffered' : 'other';
    if (sse && info.meaningful && state.firstContent == null && state.lastBodyAt != null)
      state.firstContent = state.lastBodyAt - state.start;
    const chat = endpoint.endsWith('/chat/completions');`);
replace("emit('end', id, {outcome, status: res.statusCode,", "emit('end', id, {outcome, responseMode, status: res.statusCode,");
writeFileSync(destination, observer, { flag: 'wx', mode: 0o600 });
