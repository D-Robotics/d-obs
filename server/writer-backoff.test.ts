import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writerBackoff } from './writer-backoff.js';

test('a stuck holder times out without treating a free observation as progress', async () => {
  let now = 0;
  const wait = writerBackoff(() => now);
  assert.equal(await wait('first'), true);
  now = 9000;
  assert.equal(await wait(), true);
  now = 10000;
  assert.equal(await wait('first'), false);
});
test('actual owner turnover extends a busy queue but never the total budget', async () => {
  let now = 0;
  const wait = writerBackoff(() => now);
  for (const time of [0, 9000, 18000, 27000]) {
    now = time;
    assert.equal(await wait(String(time)), true);
  }
  now = 30000;
  assert.equal(await wait('last'), false);
});
