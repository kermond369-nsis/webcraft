// Diagnostic timings only. Use mesh-benchmark.mjs for uninstrumented comparisons.
// The SSR plugin preserves the order of production calls and their buffer copies.
import { createServer } from 'vite';

const KEY = 'webcraft.mesh-profile.v2';
const HOOK = `globalThis[Symbol.for('${KEY}')]`;
const STAGES = ['generate', 'lighting', 'mesh', 'transfer'];
const PASSES = ['opaque', 'custom', 'translucent'];
const args = process.argv.slice(2);
const selfCheck = args.includes('--self-check');
const jsonOnly = args.includes('--json');
const unknown = args.filter((arg) => arg !== '--self-check' && arg !== '--json');
if (unknown.length) throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);

function once(code, anchor, label) {
  const at = code.indexOf(anchor);
  if (at < 0 || code.indexOf(anchor, at + anchor.length) >= 0) {
    throw new Error(`mesh-profile cannot find unique anchor: ${label}`);
  }
  return at;
}

function mark(code, anchor, action, label, after = false) {
  const at = once(code, anchor, label);
  const indent = code.slice(code.lastIndexOf('\n', at) + 1, at);
  const probe = `${indent}${HOOK}?.${action};`;
  if (after) return `${code.slice(0, at + anchor.length)}\n${probe}${code.slice(at + anchor.length)}`;
  return `${code.slice(0, at)}${HOOK}?.${action};\n${indent}${code.slice(at)}`;
}

function wrapCall(code, start, key, label, end = start) {
  const at = once(code, start, label);
  const found = end === start ? at + start.length : code.indexOf(end, at + start.length);
  if (found < 0) throw new Error(`mesh-profile cannot find call end: ${label}`);
  const stop = end === start ? found : found + end.length;
  const indent = code.slice(code.lastIndexOf('\n', at) + 1, at);
  return (
    `${code.slice(0, at)}${HOOK}?.open('${key}');\n` +
    `${indent}${code.slice(at, stop)}\n${indent}${HOOK}?.close('${key}');${code.slice(stop)}`
  );
}

function instrumentWorker(source) {
  let code = source;
  code = mark(code, 'const worldGen = getGenerator(req.seed);', "open('generate')", 'generate start');
  code = mark(code, 'computeInitialChunkLight(chunk);', "close('generate')", 'generate end');
  code = wrapCall(code, 'computeInitialChunkLight(chunk);', 'lighting', 'lighting');
  code = mark(code, 'const meshAccessor = createWorkerMeshAccessor(chunk, worldGen);', "open('mesh')", 'mesh start');
  code = mark(code, 'const meshes = meshChunk(chunk, meshAccessor);', "close('mesh')", 'mesh end', true);
  // Stop this timer at function return so it also includes Array.from(bufferSet).
  return mark(code, 'const subChunks: Array<TransferredSubChunkData | null>', "open('transfer')", 'transfer start');
}

const SPLIT_CUSTOM = 'buildCustomPass(chunk, sy, world, customBuilder, buildCustomBlock);';
let mesherLayout = null;

function instrumentMesher(source) {
  let code = source;
  mesherLayout = code.includes(SPLIT_CUSTOM) ? 'split' : 'combined';
  const fill = 'const hasNonOpaqueCube = fillNeighborhoodCache(chunk, sy, world);';
  code = wrapCall(code, fill, 'fillNeighborhoodCache', 'neighborhood');
  code = wrapCall(code, 'buildOpaquePass(opaqueBuilder, sub);', 'opaque', 'opaque pass');
  if (mesherLayout === 'combined') {
    return wrapCall(
      code,
      'buildCustomAndTranslucentPasses(chunk, sy, world, customBuilder, translucentBuilder);',
      'custom+translucent',
      'combined pass',
    );
  }
  code = wrapCall(code, SPLIT_CUSTOM, 'custom', 'custom pass');
  return wrapCall(
    code,
    'buildTranslucentPass(chunk, sy, world, translucentBuilder, {',
    'translucent',
    'translucent pass',
    '});',
  );
}

const profilePlugin = {
  name: 'webcraft-mesh-profile',
  enforce: 'pre',
  transform(rawCode, id) {
    const file = id.split('?', 1)[0].replaceAll('\\', '/');
    const isWorker = file.endsWith('/src/workers/chunk.worker.ts');
    const isMesher = file.endsWith('/src/voxel/GreedyMesher.ts');
    if (!isWorker && !isMesher) return null;
    const source = rawCode.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    return { code: isWorker ? instrumentWorker(source) : instrumentMesher(source), map: null };
  },
};

let active = null;
const collector = {
  begin() { active = { ms: {}, open: {}, hits: {} }; },
  open(key) { if (active) active.open[key] = performance.now(); },
  close(key) {
    const started = active?.open[key];
    if (started === undefined) return;
    active.ms[key] = (active.ms[key] ?? 0) + (performance.now() - started);
    active.hits[key] = (active.hits[key] ?? 0) + 1;
    delete active.open[key];
  },
  finish() {
    const done = active;
    active = null;
    return done;
  },
};

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p) => sorted[Math.floor((sorted.length - 1) * p)];
  return { p50: Number(pick(0.5).toFixed(3)), p95: Number(pick(0.95).toFixed(3)) };
}

function measureOutput(response, totals) {
  for (const mesh of response.meshes) {
    for (const pass of PASSES) {
      const data = mesh[pass];
      totals[pass].vertices += data.positions.length / 3;
      for (const value of Object.values(data)) {
        totals[pass].bytes += value.byteLength;
        if (value.byteLength > 0) totals[pass].arrays++;
      }
    }
  }
}

const vite = await createServer({
  plugins: [profilePlugin],
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

globalThis[Symbol.for(KEY)] = collector;
try {
  const { executeChunkBuildTask } = await vite.ssrLoadModule('/src/workers/chunk.worker.ts');
  if (mesherLayout === null) throw new Error('mesh-profile did not load GreedyMesher.ts');
  const seed = 117;
  const coords = [];
  for (let cz = -2; cz <= 2; cz++) {
    for (let cx = -2; cx <= 2; cx++) coords.push([cx, cz]);
  }
  for (const [cx, cz] of coords) executeChunkBuildTask({ jobId: 1, seed, cx, cz });
  const passNames = mesherLayout === 'split' ? PASSES : ['opaque', 'custom+translucent'];
  const stages = [...STAGES, 'fillNeighborhoodCache'];
  const series = Object.fromEntries(['full', ...stages, ...passNames].map((name) => [name, []]));
  const output = Object.fromEntries(PASSES.map(pass => [pass, { bytes: 0, vertices: 0, arrays: 0 }]));
  const hits = {};
  let samples = 0;
  for (let pass = 0; pass < (selfCheck ? 1 : 5); pass++) {
    for (const [cx, cz] of coords) {
      collector.begin();
      const started = performance.now();
      let built;
      let state;
      try {
        built = executeChunkBuildTask({ jobId: samples + 1, seed, cx, cz });
        collector.close('transfer');
      } finally {
        state = collector.finish();
      }
      const fullMs = performance.now() - started;
      if (built.response.error) throw new Error(built.response.error);
      for (const key of [...stages, 'opaque']) {
        if (!state.hits[key]) throw new Error(`missing ${key} probe at ${cx},${cz}`);
      }
      if (Object.keys(state.open).length) throw new Error(`unclosed probe at ${cx},${cz}`);
      for (const key of Object.keys(state.hits)) hits[key] = (hits[key] ?? 0) + state.hits[key];
      series.full.push(fullMs);
      for (const key of [...stages, ...passNames]) series[key].push(state.ms[key] ?? 0);
      measureOutput(built.response, output);
      samples++;
    }
  }
  if (passNames.some((name) => !hits[name])) throw new Error('Missed a pass probe');
  const report = {
    mode: selfCheck ? 'self-check' : 'full-125',
    node: process.version,
    seed,
    warmup: coords.length,
    samples,
    timingMs: {
      full: stats(series.full),
      stages: Object.fromEntries(stages.map((name) => [name, stats(series[name])])),
      passes: Object.fromEntries(passNames.map((name) => [name, stats(series[name])])),
    },
    output,
    selfCheck: selfCheck ? { passed: true } : undefined,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!jsonOnly) console.error(`${report.mode}: ${JSON.stringify(report.timingMs)}`);
} finally {
  delete globalThis[Symbol.for(KEY)];
  await vite.close();
}
