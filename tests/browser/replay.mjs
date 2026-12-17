// Both endpoints are local production builds. Reuse the same browser and isolate each world.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { preview } from 'vite';

const [baseline, repetitions = '2', seconds = '12', warmup = '3'] = process.argv.slice(2);
assert.ok(baseline, 'Pass the directory of the R0 production build');
const gpu = !process.argv.includes('--webgl');
const destination = 'dist-ssr/' + (gpu ? 'gpu' : 'gl');
await mkdir(destination, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.WEBCRAFT_CHROME,
  args: gpu ? ['--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});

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
  renderer.render = () => {};
  window.settle = async () => {
    for (let i = 0; i < 20000; i++) {
      const state = cm.getStats();
      if (state.loadedChunks >= 349 && !state.pendingChunks && !state.pendingUploads && !cm.remeshQueue.size) return;
      await frame();
    }
    throw new Error('Failed to finish streaming');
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
  const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(v => v.toString(16).padStart(2, '0')).join('');
  const icons = new TextEncoder().encode(JSON.stringify([...g.atlas.iconDataUrls]));
  return {
    seed: g.getSeed(), backend: g.getBackendName(), distance: cm.getRenderDistance(),
    atlas: await hash(g.atlas.textureArray.image.data), icons: await hash(icons),
  };
}

function distribution(samples) {
  samples.sort((a, b) => a - b);
  const pct = p => +samples[Math.ceil(samples.length * p) - 1].toFixed(2);
  return samples.length ? [pct(0.5), pct(0.95)] : [];
}

const records = [];
async function measure(version, round) {
  const server = await preview({
    base: '/webcraft/', build: { outDir: version === 'r0' ? baseline : 'dist' },
    preview: { host: '127.0.0.1', port: 0, open: false },
  });
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    await page.addInitScript(profile);
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => window.__webcraft?.initialized);
    const spawn = await page.evaluate(() => Math.round(performance.now()));
    const info = await page.evaluate(configure);
    console.log(version, round, spawn, browser.version(), page.workers().length, info);
    assert.equal(info.seed, 20250117);
    assert.equal(info.distance, 10);
    for (const name of ['spawn', 'tunnel', 'canopy', 'shore', 'circuit', 'travel']) {
      await page.evaluate(n => window.scene(n), name);
      await page.waitForTimeout(Number(warmup) * 1000);
      if (round === 1) await page.screenshot({ path: destination + '/' + version + '-' + name + '.png' });
      const samples = await page.evaluate(([n, s]) => window.runScene(n, s), [name, Number(seconds)]);
      const record = {
        version, round, name, spawn, ...info, frames: samples.logic.length,
        interval: distribution(samples.intervals), logic: distribution(samples.logic),
        draws: distribution(samples.draws), triangles: distribution(samples.triangles),
        peak: Math.max(...samples.pending), edit: distribution(samples.edits),
      };
      console.log(version, round, name, record.frames, record.interval, record.logic, record.draws, record.edit);
      records.push(record);
      await writeFile(destination + '/replay.json', JSON.stringify(records, null, 2));
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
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
