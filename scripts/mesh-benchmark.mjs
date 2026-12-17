import { createHash } from 'node:crypto';
import { createServer } from 'vite';

const full = process.argv.includes('--full');
const json = process.argv.includes('--json');
const summaryOnly = process.argv.includes('--summary');

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

try {
  const { executeChunkBuildTask } = await vite.ssrLoadModule('/src/workers/chunk.worker.ts');
  const passNames = ['opaque', 'custom', 'translucent'];
  const seed = 20250117;

  const tasks = full
    ? (() => {
        const coords = [];
        const radius = 10;
        for (let cz = -radius; cz <= radius; cz++) {
          for (let cx = -radius; cx <= radius; cx++) {
            if (cx * cx + cz * cz <= (radius + 0.5) ** 2) coords.push([cx, cz]);
          }
        }
        return coords;
      })()
    : [
        [-10, 0], [-6, 4], [-3, -5], [-2, 2], [-1, 0], [0, 0], [1, -1],
        [2, 3], [4, -6], [7, 2], [10, 0], [0, 10], [0, -10], [-8, -8], [8, 8],
      ];

  const totals = {
    chunks: 0,
    transferBytes: 0,
    meshBytes: 0,
    vertices: 0,
    triangles: 0,
    u16Meshes: 0,
    u32Meshes: 0,
    maxVertexCount: 0,
  };
  const bytesByPass = { opaque: 0, custom: 0, translucent: 0 };
  const ranges = {
    maxColorByte: 0,
    maxRecoveredColor: 0,
    maxColorAlpha: 0,
    maxUv: 0,
    maxSurfaceLayerByte: 0,
    maxAbsNormalByte: 0,
    maxAbsNormalW: 0,
  };
  const aggregate = createHash('sha256');
  const perChunk = [];

  for (const [cx, cz] of tasks) {
    const { response, transferables } = executeChunkBuildTask({
      jobId: totals.chunks + 1,
      seed,
      cx,
      cz,
    });
    if (response.error) throw new Error(response.error);

    totals.chunks++;
    for (const buffer of new Set(transferables)) {
      totals.transferBytes += buffer.byteLength;
    }

    const chunkHash = createHash('sha256');
    const passSummary = {};
    for (let sy = 0; sy < response.meshes.length; sy++) {
      const mesh = response.meshes[sy];
      for (const pass of passNames) {
        const data = mesh[pass];
        const keys = Object.keys(data).sort();
        const vertexCount = data.positions.length / 3;
        const triangleCount = data.indices.length / 3;
        let passBytes = 0;
        for (const key of keys) {
          const array = data[key];
          passBytes += array.byteLength;
          const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
          aggregate.update(`${cx},${cz},${sy},${pass},${key}:`);
          aggregate.update(bytes);
          chunkHash.update(`${sy},${pass},${key}:`);
          chunkHash.update(bytes);
        }
        bytesByPass[pass] += passBytes;
        totals.meshBytes += passBytes;
        totals.vertices += vertexCount;
        totals.triangles += triangleCount;
        totals.maxVertexCount = Math.max(totals.maxVertexCount, vertexCount);
        if (data.indices.byteLength === 0) {
          // Empty passes carry no index format decision.
        } else if (data.indices instanceof Uint16Array) {
          totals.u16Meshes++;
        } else {
          totals.u32Meshes++;
        }
        // R0 stores separate float attributes. Only the packed format has byte ranges.
        if (vertexCount > 0 && data.surface) {
          for (let i = 0; i < vertexCount; i++) {
            const p4 = i * 4;
            ranges.maxColorByte = Math.max(
              ranges.maxColorByte,
              data.colors[p4],
              data.colors[p4 + 1],
              data.colors[p4 + 2],
            );
            ranges.maxColorAlpha = Math.max(ranges.maxColorAlpha, data.colors[p4 + 3]);
            ranges.maxSurfaceLayerByte = Math.max(ranges.maxSurfaceLayerByte, data.surface[p4]);
            ranges.maxAbsNormalByte = Math.max(
              ranges.maxAbsNormalByte,
              Math.abs(data.normals[p4]),
              Math.abs(data.normals[p4 + 1]),
              Math.abs(data.normals[p4 + 2]),
            );
            ranges.maxAbsNormalW = Math.max(ranges.maxAbsNormalW, Math.abs(data.normals[p4 + 3]));
            ranges.maxUv = Math.max(ranges.maxUv, data.uvs[i * 2], data.uvs[i * 2 + 1]);
          }
        }
        passSummary[`${sy}.${pass}`] = {
          vertices: vertexCount,
          triangles: triangleCount,
          bytes: passBytes,
          indexType: data.indices.constructor.name,
        };
      }
    }
    perChunk.push({ cx, cz, sha256: chunkHash.digest('hex'), ...passSummary });
  }

  const timingChunks = [];
  for (let cz = -2; cz <= 2; cz++) {
    for (let cx = -2; cx <= 2; cx++) timingChunks.push([cx, cz]);
  }
  for (const [cx, cz] of timingChunks) {
    executeChunkBuildTask({ jobId: 1, seed: 117, cx, cz });
  }

  const samples = [];
  for (let round = 0; round < 5; round++) {
    for (const [cx, cz] of timingChunks) {
      const start = performance.now();
      executeChunkBuildTask({ jobId: 1, seed: 117, cx, cz });
      samples.push(performance.now() - start);
    }
  }
  samples.sort((a, b) => a - b);
  const percentile = (p) => samples[Math.min(samples.length - 1, Math.floor((samples.length - 1) * p))];

  ranges.maxRecoveredColor = Number((ranges.maxColorByte / 100).toFixed(4));
  const format = Object.keys(
    executeChunkBuildTask({ jobId: 1, seed: 117, cx: 0, cz: 0 }).response.meshes[0].opaque,
  );
  const report = {
    node: process.version,
    seed,
    mode: full ? 'full-349' : 'sample-15',
    format,
    totals,
    bytesByPass,
    ranges: format.includes('surface') ? ranges : null,
    sha256: aggregate.digest('hex'),
    timingMs: {
      samples: samples.length,
      p50: Number(percentile(0.5).toFixed(3)),
      p95: Number(percentile(0.95).toFixed(3)),
      min: Number(samples[0].toFixed(3)),
      max: Number(samples.at(-1).toFixed(3)),
    },
    chunks: full || summaryOnly ? undefined : perChunk,
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(JSON.stringify(report, null, 2));
    console.error(
      `${report.mode}: ${totals.vertices} verts, ${totals.triangles} tris, ` +
        `${totals.meshBytes} mesh bytes, ${(totals.transferBytes / 1048576).toFixed(2)} MiB transfer; ` +
        `P50=${report.timingMs.p50} ms P95=${report.timingMs.p95} ms; sha256=${report.sha256}`,
    );
  }
} finally {
  await vite.close();
}
