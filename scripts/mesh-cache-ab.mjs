import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

try {
  const { WorldGenerator } = await vite.ssrLoadModule('/src/world/WorldGenerator.ts');
  const { Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
  const { computeInitialChunkLight } = await vite.ssrLoadModule('/src/voxel/LightingEngine.ts');
  const { meshChunk } = await vite.ssrLoadModule('/src/voxel/GreedyMesher.ts');
  const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
  const { createWorkerMeshAccessor } =
    await vite.ssrLoadModule('/src/voxel/mesh/WorkerMeshAccessor.ts');

  const fixtures = [
    { seed: 20250117, cx: -3, cz: -2 },
    { seed: 20250117, cx: 0, cz: 0 },
    { seed: 20250117, cx: 3, cz: -4 },
    { seed: 117, cx: -1, cz: 2 },
    { seed: 117, cx: 0, cz: 0 },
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

  const generators = new Map();
  const prepared = [];
  for (let i = 0; i < fixtures.length; i++) {
    const { seed, cx, cz } = fixtures[i];
    let generator = generators.get(seed);
    if (!generator) {
      generator = new WorldGenerator(seed);
      generators.set(seed, generator);
    }
    const chunk = new Chunk(cx, cz);
    generator.generateChunk(chunk);
    for (const [lx, wy, lz, id, meta] of edgeEdits) {
      chunk.setBlock(lx, wy, lz, id, meta, false);
    }
    computeInitialChunkLight(chunk);
    prepared.push({ id: i, seed, cx, cz, chunk, generator });
  }

  const bufferOf = (value) =>
    Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  const arrayNames = ['positions', 'uvs', 'normals', 'surface', 'colors', 'indices'];
  const digestMesh = (meshes) => {
    const hash = createHash('sha256');
    for (let sy = 0; sy < meshes.length; sy++) {
      for (const pass of ['opaque', 'custom', 'translucent']) {
        const data = meshes[sy][pass];
        for (const name of arrayNames) {
          hash.update(`${sy},${pass},${name}:`);
          hash.update(bufferOf(data[name]));
        }
      }
    }
    return hash.digest('hex');
  };
  const digestLight = (chunk) => {
    const hash = createHash('sha256');
    for (let sy = 0; sy < chunk.subChunks.length; sy++) {
      hash.update(`${sy}:`);
      const sub = chunk.subChunks[sy];
      if (sub) hash.update(bufferOf(sub.light));
    }
    return hash.digest('hex');
  };

  const stats = {
    uncached: {
      blockReads: 0,
      metaReads: 0,
      lightReads: 0,
      terrainQueries: 0,
      sampleCacheHits: 0,
      surfaceHeightQueries: 0,
      surfaceHeightCacheHits: 0,
    },
    cached: {
      blockReads: 0,
      metaReads: 0,
      lightReads: 0,
      terrainQueries: 0,
      sampleCacheHits: 0,
      surfaceHeightQueries: 0,
      surfaceHeightCacheHits: 0,
    },
  };
  const fixtureDigests = [];

  for (const fixture of prepared) {
    const referenceChunk = new Chunk(fixture.cx, fixture.cz);
    fixture.generator.generateChunk(referenceChunk);
    for (const [lx, wy, lz, id, meta] of edgeEdits) {
      referenceChunk.setBlock(lx, wy, lz, id, meta, false);
    }
    computeInitialChunkLight(referenceChunk);

    assert.deepEqual(
      bufferOf(fixture.chunk.serializeRaw()),
      bufferOf(referenceChunk.serializeRaw()),
      `voxel bytes differ at ${fixture.seed}:${fixture.cx},${fixture.cz}`,
    );
    for (let sy = 0; sy < fixture.chunk.subChunks.length; sy++) {
      const a = fixture.chunk.subChunks[sy];
      const b = referenceChunk.subChunks[sy];
      assert.equal(a === null, b === null);
      if (a && b) {
        assert.deepEqual(
          bufferOf(a.light),
          bufferOf(b.light),
          `light bytes differ at ${fixture.seed}:${fixture.cx},${fixture.cz} sy=${sy}`,
        );
      }
    }

    const uncachedAccessor = createWorkerMeshAccessor(fixture.chunk, fixture.generator, {
      cacheSamples: false,
    });
    const cachedAccessor = createWorkerMeshAccessor(referenceChunk, fixture.generator, {
      cacheSamples: true,
    });
    const uncachedMeshes = meshChunk(fixture.chunk, uncachedAccessor);
    const cachedMeshes = meshChunk(referenceChunk, cachedAccessor);

    for (const [name, value] of Object.entries(uncachedAccessor.stats)) {
      stats.uncached[name] += value;
    }
    for (const [name, value] of Object.entries(cachedAccessor.stats)) {
      stats.cached[name] += value;
    }

    for (let sy = 0; sy < uncachedMeshes.length; sy++) {
      for (const pass of ['opaque', 'custom', 'translucent']) {
        const a = uncachedMeshes[sy][pass];
        const b = cachedMeshes[sy][pass];
        for (const name of arrayNames) {
          assert.ok(a[name] instanceof b[name].constructor);
          assert.deepEqual(
            bufferOf(a[name]),
            bufferOf(b[name]),
            `mesh bytes differ at ${fixture.seed}:${fixture.cx},${fixture.cz} sy=${sy} ${pass}.${name}`,
          );
        }
      }
    }

    fixtureDigests.push({
      fixture: `${fixture.seed}:${fixture.cx},${fixture.cz}`,
      bytesHash: createHash('sha256').update(bufferOf(fixture.chunk.serializeRaw())).digest('hex'),
      lightHash: digestLight(fixture.chunk),
      meshHash: digestMesh(cachedMeshes),
    });
  }

  for (let i = 0; i < 2; i++) {
    for (const fixture of prepared) {
      meshChunk(
        fixture.chunk,
        createWorkerMeshAccessor(fixture.chunk, fixture.generator, { cacheSamples: false }),
      );
      meshChunk(
        fixture.chunk,
        createWorkerMeshAccessor(fixture.chunk, fixture.generator, { cacheSamples: true }),
      );
    }
  }

  const timings = { uncached: [], cached: [] };
  const rounds = 11;
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 === 0 ? ['uncached', 'cached'] : ['cached', 'uncached'];
    for (let i = 0; i < prepared.length; i++) {
      const fixture = prepared[(i + round) % prepared.length];
      for (const mode of order) {
        const start = performance.now();
        const accessor = createWorkerMeshAccessor(fixture.chunk, fixture.generator, {
          cacheSamples: mode === 'cached',
        });
        meshChunk(fixture.chunk, accessor);
        timings[mode].push(performance.now() - start);
      }
    }
  }

  const summarize = (samples) => {
    const sorted = [...samples].sort((a, b) => a - b);
    const percentile = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
    return {
      samples: sorted.length,
      p50: Number(percentile(0.5).toFixed(3)),
      p95: Number(percentile(0.95).toFixed(3)),
      min: Number(sorted[0].toFixed(3)),
      max: Number(sorted.at(-1).toFixed(3)),
    };
  };

  const report = {
    fixtures: fixtureDigests,
    stats,
    timingMs: {
      uncached: summarize(timings.uncached),
      cached: summarize(timings.cached),
    },
  };
  report.stats.terrainQueryReductionPct =
    Number((100 * (1 - stats.cached.terrainQueries / stats.uncached.terrainQueries)).toFixed(2));
  report.timingMs.p50DeltaPct =
    Number((100 * (report.timingMs.cached.p50 / report.timingMs.uncached.p50 - 1)).toFixed(2));
  report.timingMs.p95DeltaPct =
    Number((100 * (report.timingMs.cached.p95 / report.timingMs.uncached.p95 - 1)).toFixed(2));

  console.log(JSON.stringify(report, null, 2));
} finally {
  await vite.close();
}
