import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { WorldGenerator } = await vite.ssrLoadModule('/src/world/WorldGenerator.ts');
const { Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { computeInitialChunkLight } =
  await vite.ssrLoadModule('/src/voxel/LightingEngine.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const { meshChunk } = await vite.ssrLoadModule('/src/voxel/GreedyMesher.ts');
const { createWorkerMeshAccessor } =
  await vite.ssrLoadModule('/src/voxel/mesh/WorkerMeshAccessor.ts');

const fixtures = [
  { seed: 20250117, cx: -3, cz: -2 },
  { seed: 20250117, cx: 0, cz: 0 },
  { seed: 117, cx: -1, cz: 2 },
  { seed: 117, cx: 2, cz: 1 },
];

const edgeEdits = [
  [0, 20, 0, BlockId.STONE, 0],
  [15, 20, 7, BlockId.STONE, 0],
  [8, 21, 15, BlockId.WATER, 0],
  [15, 21, 15, BlockId.OAK_LOG, 1],
  [0, 22, 15, BlockId.REDSTONE_DUST, 15],
  [7, 22, 0, BlockId.GLASS, 0],
];

const arrayNames = ['positions', 'uvs', 'normals', 'surface', 'colors', 'indices'];

function bufferOf(value) {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function prepareChunk(fixture, generator) {
  const chunk = new Chunk(fixture.cx, fixture.cz);
  generator.generateChunk(chunk);
  for (const [lx, wy, lz, id, meta] of edgeEdits) {
    chunk.setBlock(lx, wy, lz, id, meta, false);
  }
  computeInitialChunkLight(chunk);
  return chunk;
}

test('cached worker boundary sampling is byte-identical and reduces terrain queries', () => {
  const totals = {
    uncachedTerrain: 0,
    cachedTerrain: 0,
    cachedHits: 0,
    surfaceQueriesUncached: 0,
    surfaceQueriesCached: 0,
  };
  const generators = new Map();

  for (const fixture of fixtures) {
    let generator = generators.get(fixture.seed);
    if (!generator) {
      generator = new WorldGenerator(fixture.seed);
      generators.set(fixture.seed, generator);
    }
    const uncachedChunk = prepareChunk(fixture, generator);
    const cachedChunk = prepareChunk(fixture, generator);

    assert.deepEqual(
      bufferOf(uncachedChunk.serializeRaw()),
      bufferOf(cachedChunk.serializeRaw()),
    );
    for (let sy = 0; sy < uncachedChunk.subChunks.length; sy++) {
      const a = uncachedChunk.subChunks[sy];
      const b = cachedChunk.subChunks[sy];
      assert.equal(a === null, b === null);
      if (a && b) assert.deepEqual(bufferOf(a.light), bufferOf(b.light));
    }

    const uncachedAccessor = createWorkerMeshAccessor(uncachedChunk, generator, {
      cacheSamples: false,
    });
    const cachedAccessor = createWorkerMeshAccessor(cachedChunk, generator, {
      cacheSamples: true,
    });
    const uncachedMeshes = meshChunk(uncachedChunk, uncachedAccessor);
    const cachedMeshes = meshChunk(cachedChunk, cachedAccessor);

    for (let sy = 0; sy < uncachedMeshes.length; sy++) {
      for (const pass of ['opaque', 'custom', 'translucent']) {
        const a = uncachedMeshes[sy][pass];
        const b = cachedMeshes[sy][pass];
        for (const name of arrayNames) {
          assert.equal(a[name].constructor, b[name].constructor);
          assert.deepEqual(bufferOf(a[name]), bufferOf(b[name]));
        }
      }
    }

    totals.uncachedTerrain += uncachedAccessor.stats.terrainQueries;
    totals.cachedTerrain += cachedAccessor.stats.terrainQueries;
    totals.cachedHits += cachedAccessor.stats.sampleCacheHits;
    totals.surfaceQueriesUncached += uncachedAccessor.stats.surfaceHeightQueries;
    totals.surfaceQueriesCached += cachedAccessor.stats.surfaceHeightQueries;
  }

  assert.ok(totals.cachedHits > 0);
  assert.equal(totals.surfaceQueriesCached, totals.surfaceQueriesUncached);
  assert.ok(totals.cachedTerrain < totals.uncachedTerrain * 0.6);
});
