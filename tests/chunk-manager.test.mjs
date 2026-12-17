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
