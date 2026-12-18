import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { acquireWorldLock } = await vite.ssrLoadModule('/src/storage/WorldLock.ts');

const webLocks = globalThis.navigator?.locks;

test('web locks admit one writer per world and hand over after release', {
  skip: !webLocks && 'this Node.js runtime has no navigator.locks; the browser suite covers Web Locks',
}, async () => {
  const env = { locks: webLocks };
  const first = await acquireWorldLock('lock-a', env);
  const second = await acquireWorldLock('lock-a', env);
  const other = await acquireWorldLock('lock-b', env);
  assert.equal(first.acquired, true);
  assert.equal(second.acquired, false);
  assert.equal(other.acquired, true);
  first.release();
  other.release();
  await new Promise(resolve => setTimeout(resolve, 0));
  const next = await acquireWorldLock('lock-a', env);
  assert.equal(next.acquired, true);
  next.release();
});

test('broadcast fallback keeps one owner among simultaneous and later starters', async () => {
  const env = { channel: name => new BroadcastChannel(name), probeMs: 60 };
  const locks = [];
  try {
    for (let round = 0; round < 20; round++) {
      const racers = await Promise.all([1, 2, 3, 4].map(() => acquireWorldLock('race', env)));
      locks.push(...racers);
      const owners = racers.filter(lock => lock.acquired);
      assert.equal(owners.length, 1, `round ${round}`);
      const late = await acquireWorldLock('race', env);
      locks.push(late);
      assert.equal(late.acquired, false);
      owners[0].release();
    }
    const next = await acquireWorldLock('race', env);
    locks.push(next);
    assert.equal(next.acquired, true);
  } finally {
    for (const lock of locks) lock.release();
  }
});

test('without any lock primitive the single page still starts', async () => {
  const lock = await acquireWorldLock('none', {});
  assert.equal(lock.acquired, true);
});
