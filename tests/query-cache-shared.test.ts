import test from 'node:test';
import assert from 'node:assert/strict';

import { recordCachedRead, recordLiveQuery, recordQueryFailure } from '../lib/data-source';
import {
  DATA_TAG,
  SHARED_TTL_SECONDS,
  invalidateQueryCache,
  memoRead,
  queryCacheSize,
} from '../lib/query-cache';

/**
 * The shared layer puts values where every instance can read them, which makes
 * the cost of caching the wrong thing much higher than it was for the
 * per-process memo: a snapshot fallback stored here would be served to
 * everybody, for the whole TTL, behind a badge that says Live.
 *
 * Next's cache needs a request scope that a test process does not have, so what
 * these tests pin down is everything around it: that the layer is skipped
 * cleanly when it cannot work, that it can never be the reason a read fails,
 * and that the degraded-read rule still holds on both paths.
 */

const liveRead = <T>(produce: () => T) => async () => {
  recordLiveQuery();
  return produce();
};

const snapshotFallback = <T>(produce: () => T) => async () => {
  recordQueryFailure('test', new Error('connection refused'));
  recordCachedRead('test', 'Bundled snapshot is being used.');
  return produce();
};

/** Pretend to be inside Next, so the shared path is attempted. */
async function asNextRuntime<T>(body: () => Promise<T>): Promise<T> {
  const previous = process.env.NEXT_RUNTIME;
  process.env.NEXT_RUNTIME = 'nodejs';
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = previous;
  }
}

test('the shared cache is skipped outside the Next runtime, and the memo still works', async () => {
  invalidateQueryCache();
  assert.equal(process.env.NEXT_RUNTIME, undefined, 'a test process is not the Next runtime');

  let calls = 0;
  const run = liveRead(() => `call ${++calls}`);
  assert.equal(await memoRead('outside', [{}], run), 'call 1');
  assert.equal(await memoRead('outside', [{}], run), 'call 1');
  assert.equal(calls, 1);
});

test('a shared cache that cannot work never breaks the read', async () => {
  // NEXT_RUNTIME is set but there is no request scope, so unstable_cache
  // refuses. The read must go direct rather than propagate that failure: the
  // shared layer is an optimisation, never a dependency.
  invalidateQueryCache();
  await asNextRuntime(async () => {
    let calls = 0;
    const run = liveRead(() => `value ${++calls}`);

    assert.equal(await memoRead('fallback', [{}], run), 'value 1');
    assert.equal(calls, 1, 'the read still ran exactly once');
    assert.equal(queryCacheSize(), 1, 'and a clean read was still memoised locally');

    // And the memo still serves the second caller.
    assert.equal(await memoRead('fallback', [{}], run), 'value 1');
    assert.equal(calls, 1);
  });
});

test('a degraded read is not cached on the shared path either', async () => {
  invalidateQueryCache();
  await asNextRuntime(async () => {
    let calls = 0;
    const run = snapshotFallback(() => `snapshot ${++calls}`);

    assert.equal(await memoRead('degraded-shared', [{}], run), 'snapshot 1');
    assert.equal(queryCacheSize(), 0, 'a snapshot-backed value must be kept nowhere');

    assert.equal(await memoRead('degraded-shared', [{}], run), 'snapshot 2');
    assert.equal(calls, 2, 'every request must try the database again');
  });
});

test('a read that never reached the database is not cached on the shared path', async () => {
  invalidateQueryCache();
  await asNextRuntime(async () => {
    let calls = 0;
    const run = async () => `computed ${++calls}`;
    await memoRead('noquery-shared', [{}], run);
    await memoRead('noquery-shared', [{}], run);
    assert.equal(calls, 2);
    assert.equal(queryCacheSize(), 0);
  });
});

test('a genuine failure still surfaces rather than being retried forever', async () => {
  invalidateQueryCache();
  await asNextRuntime(async () => {
    let calls = 0;
    const run = async () => {
      calls++;
      recordLiveQuery();
      throw new Error('relation does not exist');
    };
    await assert.rejects(() => memoRead('broken-shared', [{}], run), /relation does not exist/);
    assert.equal(queryCacheSize(), 0);
    // Once through the shared path, once direct when the layer refused: it must
    // not loop, and the error must reach the caller.
    assert.ok(calls <= 2, `expected at most one retry, got ${calls}`);
  });
});

test('the import contract names a tag and a backstop TTL', () => {
  // invalidateDashboardData() expires this tag, which is what makes an import
  // visible on every instance rather than only on the one that ran it. The TTL
  // only bounds writes this deployment did not make, such as the CLI importer.
  assert.equal(DATA_TAG, 'healpath-data');
  assert.ok(SHARED_TTL_SECONDS > 0 && SHARED_TTL_SECONDS <= 900, 'a backstop, not a freeze');
});

test('invalidation still clears what this process holds', async () => {
  invalidateQueryCache();
  await asNextRuntime(async () => {
    await memoRead('invalidate-shared', [{}], liveRead(() => 'kept'));
    assert.equal(queryCacheSize(), 1);

    const { invalidateDashboardData } = await import('../lib/data-refresh');
    invalidateDashboardData();
    assert.equal(queryCacheSize(), 0);
  });
});
