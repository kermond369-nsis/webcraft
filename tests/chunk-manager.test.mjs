import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { MeshBasicMaterial, Scene } from 'three/webgpu';
import { createServer } from 'vite';

// Use Vite's TypeScript loader and the real WorkerPool fallback in Node.
const vite = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { ChunkManager } = await vite.ssrLoadModule('/src/voxel/ChunkManager.ts');
const { CHUNK_SIZE, Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const { WorkerPool } = await vite.ssrLoadModule('/src/workers/WorkerPool.ts');

function createManager(t, options = {}) {
  const material = new MeshBasicMaterial();
  const manager = new ChunkManager({
    scene: new Scene(),
    materials: { opaque: material, custom: material, translucent: material },
    seed: 117,
    renderDistance: 10,
    ...options,
  });
  t.after(() => {
    manager.dispose();
    material.dispose();
  });
  return manager;
}

test('a worker from the old world cannot finish the new spawn request', async (t) => {
  const manager = createManager(t);
  const oldSpawn = manager.ensureSpawnChunksLoaded(0, 0, 0);
  let releaseRead;
  const read = new Promise((resolve) => {
    releaseRead = resolve;
  });
  manager.reset(118, () => read);
  let ready = false;
  const newSpawn = manager.ensureSpawnChunksLoaded(0, 0, 0).then(() => {
    ready = true;
  });

  await oldSpawn;
  await setImmediate();
  assert.equal(ready, false);
  assert.equal(manager.getStats().pendingChunks, 1);
  releaseRead(null);
  await newSpawn;
  assert.ok(manager.isChunkLoaded(0, 0));
});

test('a stale save lookup cannot remove a replacement request for the same chunk', async (t) => {
  let finishOldRead;
  let finishNewRead;
  const oldRead = new Promise((resolve) => {
    finishOldRead = resolve;
  });
  const newRead = new Promise((resolve) => {
    finishNewRead = resolve;
  });
  const manager = createManager(t, { loadSavedChunk: () => oldRead });
  const oldSpawn = manager.ensureSpawnChunksLoaded(-1, 0, 0);
  manager.reset(118, () => newRead);
  const newSpawn = manager.ensureSpawnChunksLoaded(-1, 0, 0);
  finishOldRead(null);
  await oldSpawn;
  await setImmediate();
  assert.equal(manager.getStats().pendingChunks, 1);

  const saved = new Chunk(-1, 0);
  saved.setBlock(CHUNK_SIZE - 1, 50, 0, BlockId.RED_BED);
  finishNewRead(saved.serializeRaw());
  await newSpawn;
  assert.equal(manager.getBlock(-1, 50, 0), BlockId.RED_BED);
});

test('disposing a world releases spawn waiters even during a stalled save lookup', async (t) => {
  const manager = createManager(t, { loadSavedChunk: () => new Promise(() => {}) });
  const spawn = manager.ensureSpawnChunksLoaded(0, 0, 0);
  manager.dispose();
  await spawn;

  assert.equal(manager.getStats().pendingChunks, 0);
  assert.equal(manager.loadedChunks, 0);
});

test('shrinking view distance unloads distant edits at rest and retains the margin', async (t) => {
  const unloaded = [];
  const manager = createManager(t, { onChunkUnload: (chunk) => unloaded.push(chunk) });
  for (const cx of [10, 8, 0]) {
    await manager.ensureSpawnChunksLoaded(cx * CHUNK_SIZE, 0, 0);
  }
  manager.getChunk(10, 0).setBlock(1, 50, 1, BlockId.RED_BED);
  manager.setRenderDistance(6);

  assert.equal(manager.isChunkLoaded(10, 0), false);
  assert.ok(manager.isChunkLoaded(8, 0));
  assert.equal(unloaded.length, 1);
  assert.ok(unloaded[0].dirtySave);
  assert.equal(unloaded[0].getBlock(1, 50, 1), BlockId.RED_BED);
});

test('both sides of a cached seam expire on eviction, reset and disposal', async (t) => {
  const manager = createManager(t, { loadSavedChunk: (cx, cz) => new Chunk(cx, cz).serializeRaw() });
  const loadPair = async () => {
    await manager.ensureSpawnChunksLoaded(-16, 0, 0);
    await manager.ensureSpawnChunksLoaded(0, 0, 0);
    return [manager.getChunk(-1, 0), manager.getChunk(0, 0)];
  };
  const original = await loadPair();
  assert.ok(original.every(Boolean));
  const checkGone = () => {
    for (const cx of [-1, 0]) {
      assert.equal(manager.isChunkLoaded(cx, 0), false);
      assert.equal(manager.getChunk(cx, 0), undefined);
    }
  };
  await manager.ensureSpawnChunksLoaded(640, 0, 0);
  checkGone();
  const reloaded = await loadPair();
  for (const i of [0, 1]) assert.notEqual(reloaded[i], original[i]);
  manager.reset(118);
  checkGone();
  await loadPair();
  manager.dispose();
  checkGone();
});

test('a slow mount defers background work, then stitching resumes on the next frame', async (t) => {
  const manager = createManager(t);
  await manager.ensureSpawnChunksLoaded(0, 0, 0);
  manager.queueSubChunkRemesh(0, 0, 0);
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(manager, 'scheduleSpiralLoads', () => {});
  t.mock.method(manager.requests, 'flushReady', () => { now += 5; }, { times: 1 });
  const compact = t.mock.method(manager.meshes, 'compactUntil');
  manager.update(0, 0);
  assert.equal(manager.getStats().pendingRemeshes, 1);
  assert.ok(compact.mock.calls[0].arguments[0] <= now);
  manager.update(0, 0);
  assert.equal(manager.getStats().pendingRemeshes, 0);
});

test('an unreadable ordinary chunk never becomes procedural and spawn can retry', async (t) => {
  const saved = new Chunk(0, 0);
  saved.setBlock(4, 50, 4, BlockId.RED_BED);
  let reads = 0;
  const manager = createManager(t, {
    loadSavedChunk: async () => {
      if (++reads < 3) throw new Error('read denied');
      return saved.serializeRaw();
    },
  });
  manager.requestChunkLoad(0, 0, 1);
  await setImmediate();
  assert.equal(manager.isChunkLoaded(0, 0), false);
  await assert.rejects(manager.ensureSpawnChunksLoaded(0, 0, 0), /0,0/);
  assert.equal(manager.getStats().pendingChunks, 0);
  await manager.ensureSpawnChunksLoaded(0, 0, 0);
  assert.equal(manager.getBlock(4, 50, 4), BlockId.RED_BED);
});

test('empty or invalid WCK bytes fail the spawn instead of replacing the saved world', async (t) => {
  for (const bytes of [new Uint8Array(), new Uint8Array([1, 2, 3])]) {
    const manager = createManager(t, { loadSavedChunk: () => bytes });
    await assert.rejects(manager.ensureSpawnChunksLoaded(0, 0, 0), /0,0/);
    assert.equal(manager.loadedChunks, 0);
    assert.equal(manager.getStats().pendingChunks, 0);
  }
});

test('cancelling queued work and disposing an active build settle both promises', async () => {
  const pool = new WorkerPool(1);
  const active = pool.buildChunk(0, 0, 117);
  const queued = pool.buildChunk(1, 0, 117);
  assert.equal(pool.cancelPending('1,0'), true);
  pool.dispose();
  await Promise.all([assert.rejects(active, /cancelled/), assert.rejects(queued, /cancelled/)]);
});

test('a delayed read is ignored after leaving and returning within one world', async (t) => {
  let release;
  const manager = createManager(t, { loadSavedChunk: () => new Promise(r => { release = r; }) });
  const oldSpawn = manager.ensureSpawnChunksLoaded(0, 0, 0);
  const oldRejected = assert.rejects(oldSpawn, /0,0/);
  manager.setLoadSavedChunkHook(() => null);
  await manager.ensureSpawnChunksLoaded(640, 0, 0);
  await oldRejected;
  await manager.ensureSpawnChunksLoaded(0, 0, 0);
  const replacement = manager.getChunk(0, 0);
  release(new Chunk(0, 0).serializeRaw());
  await setImmediate();
  assert.equal(manager.getChunk(0, 0), replacement);
});
