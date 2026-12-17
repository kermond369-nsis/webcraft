// Both endpoints are local production builds. Reuse the same browser and isolate each world.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { preview } from 'vite';

const rawArgs = process.argv.slice(2);
const knownFlags = new Set(['--webgl', '--travel-only', '--walk', '--hardware']);
const flags = new Set(rawArgs.filter(value => value.startsWith('--')));
for (const flag of flags) assert.ok(knownFlags.has(flag), 'Unknown option ' + flag);
const [baseline, repetitions = '2', seconds = '12', warmup = '3'] =
  rawArgs.filter(value => !value.startsWith('--'));
assert.ok(baseline, 'Pass the directory of the R0 production build');
const gpu = !flags.has('--webgl');
const hardware = flags.has('--hardware');
const viewport = hardware ? { width: 3840, height: 2160 } : { width: 800, height: 600 };
const travelOnly = flags.has('--travel-only');
const runWalk = flags.has('--walk');
assert.ok(Number.isInteger(+repetitions) && +repetitions > 0, 'Expected a positive round count');
assert.ok(Number.isFinite(+seconds) && +seconds > 0, 'Expected a positive sample duration');
assert.ok(Number.isFinite(+warmup) && +warmup >= 0, 'Expected a non-negative warmup duration');
const destination = process.env.WEBCRAFT_REPLAY_DIR ||
  ('dist-ssr/' + (hardware ? 'hardware-' : '') + (gpu ? 'gpu' : 'gl'));
await mkdir(destination, { recursive: true });

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// Check the entry the browser actually loaded against the selected production directory.
async function verifyArtifact(page, directory) {
  const entry = await page.locator('script[type="module"][src]').first().getAttribute('src');
  assert.ok(entry?.startsWith('./assets/'), 'Expected a relative production entry');
  const disk = await readFile(join(directory, entry));
  const served = await page.request.get(new URL(entry, page.url()).href);
  assert.equal(served.status(), 200);
  const digest = sha256(disk);
  assert.equal(sha256(await served.body()), digest, 'Preview served a different bundle');
  return { entry, sha256: digest };
}

assert.notEqual(resolve(baseline), resolve('dist'), 'Expected two production directories');

const launchArgs = [];
if (!gpu) launchArgs.push('--disable-features=WebGPU');
if (!hardware && gpu) launchArgs.push('--enable-unsafe-webgpu');
if (!hardware && !gpu) launchArgs.push('--enable-unsafe-swiftshader', '--use-angle=swiftshader');
const browser = await chromium.launch({
  executablePath: process.env.WEBCRAFT_CHROME,
  headless: !hardware,
  args: launchArgs,
});
const browserVersion = browser.version();
console.log('browser', browserVersion, 'destination', destination);

async function graphicsInfo(page) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { gpu: system } = await session.send('SystemInfo.getInfo');
    const adapter = await page.evaluate(() => {
      const renderer = window.__webcraft.getRenderer();
      if (window.__webcraft.getBackendName() === 'WebGPU') {
        const info = renderer.renderer.backend.device.adapterInfo;
        if (!info) return null;
        const { vendor, architecture, device, description, isFallbackAdapter } = info;
        return { vendor, architecture, device, description, isFallbackAdapter };
      }
      const gl = renderer.domElement.getContext('webgl2');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? { renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) } : null;
    });
    return {
      adapter, primary: system.devices[0], angle: system.auxAttributes?.glRenderer,
      webgpu: system.featureStatus?.webgpu, webgl: system.featureStatus?.webgl,
    };
  } finally {
    await session.detach();
  }
}

function profile() {
  window.start = 0;
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = callback => raf(now => {
    window.start = performance.now();
    callback(now);
  });
}

async function configure() {
  const g = window.__webcraft;
  const cm = g.getChunkManager();
  const renderer = g.getRenderer();
  const p = g.getPlayer();
  window.cm = cm;
  // Keep the menu pause state for a reproducible sun angle, camera and weather.
  document.querySelector('#menu-root').style.visibility = 'hidden';
  const render = renderer.render.bind(renderer);
  const frame = () => new Promise(requestAnimationFrame);
  const queueState = () => {
    const { pendingChunks, pendingUploads, pendingRemeshes } = cm.getStats();
    // R0 exposes the border queue only on the manager and has no upload queue.
    return {
      requests: pendingChunks,
      uploads: pendingUploads ?? null,
      remeshes: pendingRemeshes ?? cm.remeshQueue.size,
    };
  };
  renderer.render = () => {};
  window.settle = async (walking = false) => {
    const start = performance.now();
    do {
      const queues = queueState();
      const stopped = !walking || Math.hypot(p.velX, p.velZ) < 0.05;
      if (stopped && cm.loadedChunks >= 349 && !queues.requests && !queues.uploads && !queues.remeshes) {
        return {
          waitedMs: +(performance.now() - start).toFixed(2),
          queues, chunks: cm.getStats(), position: p.getPosition(),
        };
      }
      await frame();
    } while (performance.now() - start < 180000);
    throw new Error('Streaming timeout: ' + JSON.stringify(cm.getStats()));
  };
  await window.settle();
  let previous;
  let active;
  window.begin = () => {
    previous = 0;
    active = { intervals: [], logic: [], draws: [], triangles: [], pending: [], edits: [] };
  };
  window.finish = () => {
    const snapshot = active;
    active = null;
    return snapshot;
  };
  renderer.render = () => {
    const now = performance.now();
    const logic = now - window.start;
    render();
    if (active) {
      const stats = renderer.getRenderStats();
      if (previous) active.intervals.push(now - previous);
      previous = now;
      active.logic.push(logic);
      active.draws.push(stats.drawCalls);
      active.triangles.push(stats.triangles);
      active.pending.push(cm.getStats().pendingChunks);
    }
  };
  const camera = (x, y, z, yaw, pitch) => {
    p.setRotation(yaw, pitch);
    g.teleportPlayer(x, y, z);
  };
  window.scene = async name => {
    if (name === 'spawn') camera(2.5, 21.05, 0.5, 0, -0.18);
    if (name === 'tunnel') {
      // Cut a two-high, one-wide tunnel across a chunk seam with a narrow exit.
      for (let z = 4; z >= -9; z--) {
        for (let y = -21; y <= -18; y++) {
          for (let x = 4; x <= 6; x++) {
            const air = x === 5 && y > -21 && y < -18;
            cm.setBlockBatched(x, y, z, air ? 0 : 3, 0, true);
          }
        }
      }
      cm.setBlockBatched(5, -20, -5, 12, 0, true);
      cm.flushDirtySubChunks();
      camera(5.5, -20, 3.5, 0, -0.06);
    }
    if (name === 'canopy') camera(4, 28, 8, -0.6, -0.43);
    if (name === 'shore') {
      for (let x = 1; x < 15; x++) {
        for (let z = 0; z < 9; z++) {
          cm.setBlockBatched(x, 42, z, 3, 0, true);
          cm.setBlockBatched(x, 43, z, x < 7 ? 11 : x < 10 ? 14 : 9, 0, true);
        }
      }
      cm.flushDirtySubChunks();
      camera(8.5, 45, 12.5, 0, -0.49);
    }
    if (name === 'circuit') {
      for (let x = 2; x < 14; x++) {
        cm.setBlockBatched(x, 51, 5, 3, 0, true);
        cm.setBlockBatched(x, 52, 5, x === 2 ? 24 : x === 13 ? 36 : 22, 0, true);
      }
      cm.flushDirtySubChunks();
      camera(7.5, 54, 11, 0, -0.49);
    }
    if (name === 'travel') camera(8, 35, 8, -1.57, -0.25);
    await window.settle();
    await frame();
    await frame();
  };
  window.runScene = async (name, duration) => {
    const start = performance.now();
    let step = -1;
    window.begin();
    while (performance.now() - start < duration * 1000) {
      const next = Math.floor((performance.now() - start) / 250);
      if (next !== step) {
        step = next;
        if (name === 'circuit') {
          const stamp = performance.now();
          g.getRedstoneEngine().onBlockInteracted(2, 52, 5);
          g.stepRedstoneTick();
          active.edits.push(performance.now() - stamp);
        }
        if (name === 'travel') camera(8 + 4 * (16 - Math.abs(16 - step % 32)), 35, 8, -1.57, -0.25);
      }
      await frame();
    }
    return window.finish();
  };
  window.prepareWalk = async () => {
    g.setRedstonePaused(false);
    camera(15.5, 59.05, 8.5, -Math.PI / 2, -0.08);
    await window.settle();
    // The entire path lies within the loaded radius. Turn back before either end.
    for (let x = 8; x <= 92; x++) {
      for (let z = 7; z <= 9; z++) {
        cm.setBlockBatched(x, 58, z, 3, 0, true);
        for (let y = 59; y <= 61; y++) cm.setBlockBatched(x, y, z, 0, 0, true);
      }
      if (cm.getBlock(x, 58, 8) !== 3) throw new Error('Missing walkway at x=' + x);
    }
    cm.flushDirtySubChunks();
    await window.settle();
    document.querySelector('#menu-root').style.visibility = '';
  };
  window.runWalk = async duration => {
    const clock = typeof g.getWorldTick === 'function' ? 'getWorldTick' : 'getGameTick';
    const startTick = g[clock]();
    const startPos = p.getPosition();
    const columns = new Set([Math.floor(p.posX / 16)]);
    let distance = 0;
    let direction = 1;
    const started = performance.now();
    window.begin();
    while (performance.now() - started < duration * 1000) {
      const x = p.posX;
      await frame();
      if (!g.input.isGameplayActive() || !g.input.isKeyDown('KeyW')) throw new Error('Walk interrupted');
      if (Math.abs(p.posY - 59) > 0.5) throw new Error('Player left the walkway');
      columns.add(Math.floor(p.posX / 16));
      distance += Math.abs(p.posX - x);
      if ((direction > 0 && p.posX >= 88) || (direction < 0 && p.posX <= 12)) {
        direction *= -1;
        p.setRotation(-direction * Math.PI / 2, -0.08);
      }
    }
    const walk = {
      clock, tickDelta: g[clock]() - startTick, startPos, endPos: p.getPosition(),
      distance: +distance.toFixed(3), columns: [...columns],
      elapsedMs: +(performance.now() - started).toFixed(2),
    };
    return { ...window.finish(), walk };
  };
  const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(v => v.toString(16).padStart(2, '0')).join('');
  const icons = new TextEncoder().encode(JSON.stringify([...g.atlas.iconDataUrls]));
  const canvas = renderer.domElement;
  const backend = g.getBackendName();
  const context = backend === 'WebGPU' ? 'webgpu' : 'webgl2';
  if (backend !== renderer.getRenderStats().backend || !canvas.getContext(context)) {
    throw new Error('Renderer and canvas disagree on ' + backend);
  }
  return {
    seed: g.getSeed(), backend, distance: cm.getRenderDistance(),
    atlas: await hash(g.atlas.textureArray.image.data), icons: await hash(icons),
    canvas: [canvas.width, canvas.height], dpr: window.devicePixelRatio,
  };
}

function distribution(samples) {
  samples.sort((a, b) => a - b);
  const pct = p => +samples[Math.ceil(samples.length * p) - 1].toFixed(2);
  return samples.length ? [pct(0.5), pct(0.95)] : [];
}

async function walk(page) {
  await page.evaluate(() => window.prepareWalk());
  await page.locator('[data-mobile-mode=off]').click();
  await page.locator('[data-role=resume]').click();
  await page.waitForFunction(() => {
    const g = window.__webcraft;
    return g.input.isGameplayActive() && !g.menuOverlay.isVisible() && g.getPlayer().grounded;
  });
  await page.waitForTimeout(Number(warmup) * 1000);
  await page.keyboard.down('KeyW');
  try {
    const samples = await page.evaluate(s => window.runWalk(s), Number(seconds));
    assert.ok(samples.walk.columns.length > 1 && samples.walk.distance > 0, 'No chunk crossing');
    assert.ok(samples.walk.tickDelta > 0, 'Simulation clock did not advance');
    return samples;
  } finally {
    await page.keyboard.up('KeyW');
  }
}

const records = [];
async function measure(version, round) {
  const outDir = version === 'r0' ? baseline : 'dist';
  const server = await preview({
    base: '/webcraft/', build: { outDir },
    preview: { host: '127.0.0.1', port: 0, open: false },
  });
  let context;
  try {
    context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    await page.addInitScript(profile);
    if (hardware && !gpu) {
      // On desktop Chrome, WebGPU can stay available with --disable-features=WebGPU.
      // Exercise Three's adapter-unavailable fallback while retaining native ANGLE.
      await page.addInitScript(() => {
        if (navigator.gpu) navigator.gpu.requestAdapter = async () => null;
      });
    }
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => window.__webcraft?.initialized);
    const spawn = await page.evaluate(() => Math.round(performance.now()));
    const artifact = await verifyArtifact(page, outDir);
    const graphics = await graphicsInfo(page);
    console.log('graphics', JSON.stringify(graphics));
    if (hardware) {
      assert.ok(graphics.adapter, 'Game adapter unavailable');
      assert.doesNotMatch(JSON.stringify(graphics.adapter), /swiftshader|llvmpipe|basic render|warp|software/i);
      if (gpu) assert.equal(graphics.adapter.isFallbackAdapter, false, 'Expected a hardware GPU');
    }
    const info = await page.evaluate(configure);
    const workers = page.workers().length;
    console.log(version, round, spawn, browserVersion, workers, info, artifact);
    assert.equal(info.seed, 20250117);
    assert.equal(info.distance, 10);
    assert.equal(info.backend, gpu ? 'WebGPU' : 'WebGL2', 'Unexpected renderer fallback');
    assert.deepEqual(info.canvas, [viewport.width, viewport.height]);
    // Desktop Chrome can report e.g. 1.0000000298 with display scaling.
    assert.ok(Math.abs(info.dpr - 1) < 1e-6, 'Unexpected DPR ' + info.dpr);
    const scenes = ['spawn', 'tunnel', 'canopy', 'shore', 'circuit', 'travel'];
    if (runWalk) scenes.push('walk');
    for (const name of scenes) {
      let samples;
      if (name === 'walk') {
        samples = await walk(page);
      } else {
        await page.evaluate(n => window.scene(n), name);
        if (travelOnly && name !== 'travel') continue;
        await page.waitForTimeout(Number(warmup) * 1000);
        if (round === 1) await page.screenshot({ path: join(destination, version + '-' + name + '.png') });
        samples = await page.evaluate(([n, s]) => window.runScene(n, s), [name, Number(seconds)]);
      }
      const final = await page.evaluate(walking => window.settle(walking), name === 'walk');
      assert.ok(samples.intervals.length, 'Expected at least two rendered frames');
      const record = {
        version, round, name, seconds: +seconds, warmup: +warmup, spawn, browser: browserVersion,
        workers, ...info, artifact, graphics, frames: samples.logic.length,
        interval: distribution(samples.intervals), logic: distribution(samples.logic),
        draws: distribution(samples.draws), triangles: distribution(samples.triangles),
        peak: Math.max(...samples.pending), edit: distribution(samples.edits), walk: samples.walk, final,
      };
      console.log(version, round, name, record.frames, record.interval, record.logic, record.draws, final.queues);
      records.push(record);
      await writeFile(join(destination, 'replay.json'), JSON.stringify(records, null, 2));
    }
    assert.deepEqual(errors, []);
  } finally {
    await context?.close();
    await server.close();
  }
}

try {
  for (let i = 1; i <= Number(repetitions); i++) {
    for (const version of i % 2 ? ['r0', 'current'] : ['current', 'r0']) await measure(version, i);
  }
} finally {
  await browser.close();
}
