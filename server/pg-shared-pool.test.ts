import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resetSharedPoolsForTests, sharedPool, sharedPoolMax } from './pg-shared-pool.js';

// pg 的连接池在首次查询前不会建连，这里用不可达地址即可，不会产生网络请求。
const DB_URL = 'postgres://shared-pool-test:x@127.0.0.1:1/shared_pool_test';

test('sharedPool 对同一连接串复用同一个池，不同连接串各自建池', async () => {
  resetSharedPoolsForTests();
  const first = sharedPool(DB_URL);
  assert.equal(sharedPool(DB_URL), first, '同一连接串必须拿到同一个引用');
  const other = sharedPool('postgres://shared-pool-test:x@127.0.0.1:1/another_db');
  assert.notEqual(other, first, '不同连接串不得复用');
  assert.equal(typeof (await first).query, 'function');
  resetSharedPoolsForTests();
  const afterReset = sharedPool(DB_URL);
  assert.notEqual(afterReset, first, '重置后应重新建池');
  await afterReset;
  resetSharedPoolsForTests();
});

test('sharedPoolMax 读取 RDK_PG_POOL_MAX 并收敛到安全区间', () => {
  const previous = process.env.RDK_PG_POOL_MAX;
  try {
    delete process.env.RDK_PG_POOL_MAX;
    assert.equal(sharedPoolMax(), 10);
    for (const [raw, expected] of [['24', 24], ['0', 10], ['-3', 10], ['abc', 10], ['99999', 200]] as const) {
      process.env.RDK_PG_POOL_MAX = raw;
      assert.equal(sharedPoolMax(), expected, `RDK_PG_POOL_MAX=${raw}`);
    }
  } finally {
    if (previous === undefined) delete process.env.RDK_PG_POOL_MAX;
    else process.env.RDK_PG_POOL_MAX = previous;
  }
});
