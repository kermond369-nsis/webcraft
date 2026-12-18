import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { preview } from 'vite';

const server = process.env.WEBCRAFT_URL ? null : await preview({
  base: '/webcraft/',
  preview: { host: '127.0.0.1', port: 0, open: false },
});
const url = process.env.WEBCRAFT_URL || server.resolvedUrls.local[0];
const errors = [];
const options = process.argv.slice(2);
const gpu = options.includes('--gpu');
const browser = await chromium.launch({
  executablePath: process.env.WEBCRAFT_CHROME,
  args: gpu ? ['--enable-unsafe-webgpu', '--enable-precise-memory-info'] : [
    '--disable-features=WebGPU', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--enable-precise-memory-info',
  ],
});
console.log(browser.version(), url);

function attach(context) {
  return context.newPage().then(page => {
    page.setDefaultTimeout(60000);
    page.on('pageerror', error => { console.error(error); errors.push(error.message); });
    page.on('console', msg => {
      if (msg.text().includes('Pointer lock rejected')) console.log(msg.text().split('\n')[0]);
      if (msg.type() === 'error' && !msg.text().includes('favicon.ico')) {
        errors.push(msg.text());
        console.error(msg.text().slice(0, 300));
      }
    });
    page.on('crash', () => errors.push('page crashed'));
    return page;
  });
}

async function open(context) {
  const page = await attach(context);
  await page.goto(url);
  await ready(page);
  return page;
}

/** A second page of the same world must stay blocked without starting the game or its workers. */
async function conflict(context) {
  const page = await attach(context);
  await page.goto(url);
  const panel = page.locator('[data-role=world-lock-conflict]');
  await panel.waitFor();
  const state = await page.evaluate(() => {
    const box = document.querySelector('[data-role=world-lock-conflict]').getBoundingClientRect();
    const top = document.elementFromPoint(400, 300);
    return {
      game: window.__webcraft === undefined,
      canvas: document.querySelector('#canvas-container canvas') === null,
      cover: [box.width, box.height],
      topmost: !!top?.closest('[data-role=world-lock-conflict]'),
      text: document.querySelector('[data-role=world-lock-conflict] h2').textContent,
    };
  });
  assert.deepEqual(state, {
    game: true, canvas: true, cover: [800, 600], topmost: true, text: '存档冲突：世界已在另一个页面中打开',
  });
  assert.equal(page.workers().length, 0);
  return page;
}

async function ready(page) {
  await page.waitForFunction(() => window.__webcraft?.initialized);
  await page.evaluate(() => {
    window.g = window.__webcraft;
    window.cm = g.getChunkManager();
    window.inv = g.getInventory();
    window.player = g.getPlayer();
    window.hud = g.getHUD();
    window.storageManager = g.saveManager;
  });
  const state = await page.evaluate(() => ({
    seed: g.getSeed(), backend: g.getBackendName(), ms: Math.round(performance.now()),
    canvas: [g.getRenderer().domElement.width, g.getRenderer().domElement.height],
    save: g.saveAvailable, ready: cm.isChunkLoaded(Math.floor(player.posX / 16), Math.floor(player.posZ / 16)),
  }));
  console.log('spawn', state, page.workers().length, 'workers');
  assert.equal(state.backend, gpu ? 'WebGPU' : 'WebGL2', 'Unexpected renderer fallback');
  assert.deepEqual(state.canvas, [800, 600]);
  assert.ok(state.ready && state.save && page.workers().length);
}

async function distance(page, value) {
  await page.locator('[data-role=render-distance]').evaluate((slider, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  assert.equal(await page.evaluate(() => cm.getRenderDistance()), value);
}

async function enter(page, mobile) {
  await page.locator('[data-mode=creative]').click();
  await page.locator(mobile ? '[data-mobile-mode=on]' : '[data-mobile-mode=off]').click();
  await page.locator('[data-role=resume]').click();
  await page.waitForFunction(() => g.input.isGameplayActive());
}

async function input(page, mobile) {
  await distance(page, 6);
  await enter(page, mobile);
  const initial = await page.evaluate(() => player.isFlying);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('e');
    await page.waitForFunction(() => hud.isInventoryOpen() && !g.input.isGameplayActive());
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.keyboard.press('8');
    await page.keyboard.press('f');
    // Give the user-sized inspection interval between consecutive browser lock requests.
    if (!mobile) await page.waitForTimeout(650);
    await page.keyboard.press('e');
    await page.waitForFunction(() => !hud.isInventoryOpen() &&
      (g.input.isGameplayActive() || g.menuOverlay.isVisible()));
    if (await page.evaluate(() => g.menuOverlay.isVisible())) {
      console.log('browser rejected automatic relock, resuming from menu', i);
      await page.waitForTimeout(5000);
      await page.locator('[data-role=resume]').click();
      await page.waitForFunction(() => g.input.isGameplayActive());
    }
  }
  assert.deepEqual(await page.evaluate(() => [inv.selectedHotbarIndex, player.isFlying]), [0, initial]);
  await page.keyboard.press('8');
  await page.keyboard.press('f');
  await page.waitForFunction(start => inv.selectedHotbarIndex === 7 && player.isFlying !== start, initial);
  console.log('S5', mobile ? 'touch' : 'desktop', '10 cycles');
  if (mobile) {
    await page.locator('[data-action=inventory]').tap();
    await page.waitForFunction(() => hud.isInventoryOpen());
    await page.keyboard.press('e');
    await page.waitForFunction(() => g.input.isGameplayActive());
    const isolated = await page.evaluate(() => {
      for (const code of ['KeyE', 'Digit1', 'KeyF', 'KeyE']) {
        window.dispatchEvent(new KeyboardEvent('keydown', { code }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code }));
      }
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
        resolve([inv.selectedHotbarIndex, player.isFlying]))));
    });
    assert.deepEqual(isolated, [7, !initial]);
    return;
  }
  await page.evaluate(() => inv.setSlot(8, 105, 1));
  await page.keyboard.press('9');
  await page.waitForFunction(() => inv.selectedHotbarIndex === 8);
  await page.mouse.down({ button: 'right' });
  for (const [i, mode] of ['first', 'third_back', 'third_front', 'first'].entries()) {
    await page.waitForFunction(mode => player.getCameraMode() === mode &&
      player.isSpyglassZoomActive() === (mode === 'first') &&
      hud.isSpyglassActive() === (mode === 'first'), mode);
    if (i < 3) await page.keyboard.press('F5');
  }
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(() => !hud.isSpyglassActive() && !player.isSpyglassZoomActive());
  console.log('S6 spyglass and F5');

  await page.evaluate(() => {
    g.teleportPlayer(8.5, 49, 8.5);
    player.setRotation(0, 0);
    cm.setBlock(8, 50, 5, 3);
    inv.setSlot(0, 14, 12);
    inv.selectHotbar(0);
  });
  await page.waitForFunction(() => player.targetHit?.blockPos[2] === 5);
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(() => cm.getBlock(8, 50, 6) === 14);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => cm.getBlock(8, 50, 6) === 0);
  await page.keyboard.press('p');
  await page.waitForFunction(() => g.getRedstoneEngine().paused);
  const tick = await page.evaluate(() => g.getGameTick());
  await page.keyboard.press('.');
  await page.waitForFunction(t => g.getGameTick() === t + 2, tick);
  await page.evaluate(() => {
    inv.setSlot(0, 336, 1);
    window.startWater = null;
    const set = cm.setBlock.bind(cm);
    cm.setBlock = (...args) => {
      const ok = set(...args);
      if (ok && args[3] === 11 && args[0] === 8 && args[2] === 6) {
        if (args[1] === 50) window.startWater ??= g.getWorldTick();
        if (args[1] === 49) window.firstDown ??= g.getWorldTick();
      }
      return ok;
    };
  });
  await page.waitForFunction(() => player.targetHit?.blockPos[2] === 5);
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(() => window.firstDown !== undefined);
  assert.equal(await page.evaluate(() => window.firstDown - window.startWater), 5);
  console.log('mouse place, mine, P, period and water bucket');

  await page.evaluate(() => document.exitPointerLock());
  await page.waitForFunction(() => g.menuOverlay.isVisible());
  await page.evaluate(() => {
    const canvas = g.getRenderer().domElement;
    canvas.requestPointerLock = () => document.dispatchEvent(new Event('pointerlockerror'));
  });
  await page.locator('[data-role=resume]').click();
  await page.waitForFunction(() => g.menuOverlay.isVisible());
  const paused = await page.evaluate(() => g.getWorldTick());
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await page.evaluate(() => g.getWorldTick()), paused);
  await page.evaluate(() => { delete g.getRenderer().domElement.requestPointerLock; });
  await page.locator('[data-role=resume]').click();
  await page.waitForFunction(t => g.input.isPointerLocked() && g.getWorldTick() > t, paused);
  console.log('S7 injected pointerlockerror and actual relock');
}

async function snapshots(page, context) {
  await distance(page, 6);
  await page.evaluate(async () => {
    await storageManager.writeTail;
    const native = Response.prototype.arrayBuffer;
    let unblock, signal;
    const gate = new Promise(r => { unblock = r; });
    const entered = new Promise(r => { signal = r; });
    Response.prototype.arrayBuffer = async function () {
      Response.prototype.arrayBuffer = native;
      const data = await native.call(this);
      signal();
      await gate;
      return data;
    };
    try {
      cm.setBlock(4, 51, 4, 144);
      const first = g.saveWorld('auto');
      await entered;
      cm.setBlock(4, 51, 4, 3);
      inv.selectHotbar(2);
      const second = g.saveWorld('manual');
      unblock();
      await Promise.all([first, second]);
    } finally {
      unblock();
      Response.prototype.arrayBuffer = native;
    }
  });
  await page.reload();
  await ready(page);
  assert.deepEqual(await page.evaluate(() => [cm.getBlock(4, 51, 4), inv.selectedHotbarIndex]), [3, 2]);
  const rolledBack = await page.evaluate(async () => {
    cm.setBlock(4, 51, 4, 144);
    inv.selectHotbar(5);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args);
      if (this.name === 'chunks') this.transaction.abort();
      return result;
    };
    try {
      await g.saveWorld('manual');
      return false;
    } catch (error) {
      return error.code === 'write-failed';
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });
  assert.equal(rolledBack, true);
  // Only one page may own the world. A separate SaveManager reads the last commit and
  // cannot observe the owner's pending cache.
  const blocked = await conflict(context);
  assert.deepEqual(await page.evaluate(async () => {
    const reader = new storageManager.constructor();
    await reader.init();
    try {
      const meta = await reader.loadWorldMeta(g.worldId);
      const chunk = await reader.loadChunk(g.worldId, 0, 0);
      return [chunk.getBlock(4, 51, 4), meta.hotbarIndex];
    } finally {
      reader.close();
    }
  }), [3, 2]);
  await page.evaluate(async () => {
    await g.saveWorld('manual');
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    window.dispatchEvent(new Event('beforeunload'));
    await storageManager.writeTail;
  });
  await page.close();
  await blocked.waitForFunction(async () => {
    const { held } = await navigator.locks.query();
    return !held.some(lock => lock.name.startsWith('webcraft:world:'));
  });
  await blocked.click('[data-role=world-lock-conflict] button');
  await ready(blocked);
  assert.deepEqual(await blocked.evaluate(() => [cm.getBlock(4, 51, 4), inv.selectedHotbarIndex]), [144, 5]);
  await (await conflict(context)).close();
  console.log('S1 compression race, transaction abort, blocked second page, independent read, pagehide and takeover');
}

async function legacy(page) {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/r0-save.json', import.meta.url), 'utf8'));
  assert.equal(fixture.source, '56721e4');
  assert.equal(fixture.meta.worldTick, undefined);
  await page.evaluate(async ({ meta, chunk }) => {
    await storageManager.writeTail;
    chunk.payload = Uint8Array.from(atob(chunk.payload), char => char.charCodeAt(0));
    const tx = storageManager.db.transaction(['chunks', 'worlds'], 'readwrite');
    tx.objectStore('chunks').put(chunk);
    tx.objectStore('worlds').put(meta);
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    g.dispose();
  }, fixture);
  const verify = async id => {
    await page.reload();
    await ready(page);
    const state = await page.evaluate(() => ({
      clocks: [g.getWorldTick(), g.getGameTick(), g.tickScheduler.peek()?.targetTick],
      inventory: [inv.getSlots().length, inv.getSlot(35).count, inv.getArmorSlots().length, inv.getArmorSlot(3).blockId],
      anchor: g.survivalVitals.getRespawnPos()?.bedPos,
      blocks: [cm.getBlock(4, 51, 4), cm.getBlockEntity(5, 51, 4)?.data.slots[0].count, cm.getBlock(6, 51, 4)],
      entities: [g.getEntityManager().getAll()[0]?.morph, g.getItemEntityManager().getAll()[0]?.count],
    }));
    assert.deepEqual(state, {
      clocks: [100, 100, 105], inventory: [36, 27, 4, 109], anchor: [4, 51, 4],
      blocks: [144, 17, id], entities: ['gold', 5],
    });
  };
  await verify(0);
  await page.evaluate(async () => {
    cm.setBlock(6, 51, 4, 3);
    await g.saveWorld('manual');
    g.dispose();
  });
  await verify(3);
  console.log('R0 cold migration, edited WCK, chest, equipment, entities, bed and absolute redstone tick');
}

async function resets(page) {
  await distance(page, 6);
  await page.locator('[data-mobile-mode=on]').click();
  await page.evaluate(async () => {
    await storageManager.writeTail;
    cm.setBlock(4, 57, 4, 144);
    const original = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      const request = original.call(this, key);
      if (this.name === 'worlds') {
        IDBObjectStore.prototype.delete = original;
        request.onsuccess = () => this.transaction.abort();
      }
      return request;
    };
  });
  const seed = page.locator('[data-role=seed-input]');
  const button = page.locator('[data-role=new-world]');
  // Audio initializes on the first user gesture, before the lifetime comparison.
  await page.locator('[data-mode=survival]').click();
  await page.keyboard.press('F3');
  await page.keyboard.press('F3');
  assert.equal(await page.evaluate(() => {
    g.sound.setMuted(true);
    const muted = g.sound.isMuted();
    g.sound.setMuted(false);
    return muted && !g.sound.isMuted() && g.sound.ctx?.state === 'running';
  }), true);
  await seed.fill('117');
  await button.click();
  await page.waitForFunction(() => document.querySelector('[data-role=save-status]').textContent.includes('重置失败'));
  assert.deepEqual(await page.evaluate(() => [g.getSeed(), cm.getBlock(4, 57, 4)]), [20250117, 144]);
  await page.evaluate(async () => {
    await g.saveWorld('manual');
    const read = storageManager.loadChunkData.bind(storageManager);
    const old = await read('default', 0, 0);
    g.teleportPlayer(400, 48, 0);
    let delayed = false;
    storageManager.loadChunkData = (id, cx, cz) => {
      if (!cx && !cz && !delayed) {
        delayed = true;
        return new Promise(r => { window.finishRead = () => r(old); });
      }
      return read(id, cx, cz);
    };
    g.teleportPlayer(4, 48, 4);
    window.before = [g.autosaveTimerId, g.input.keyDownListeners.size, g.input.pointerLockListeners.size];
    window.oldAudio = g.sound.ctx;
    window.oldWorkers = cm.requests.pool.slots.map(slot => slot.worker);
  });
  for (let i = 0; i < 10; i++) {
    const next = 117 + i;
    await seed.fill(String(next));
    await button.click();
    await page.waitForFunction(s => g.getSeed() === s && !g.resettingWorld &&
      !g.menuOverlay.isVisible() && !document.querySelector('[data-role=new-world]').disabled, next);
    if (!i) await page.evaluate(() => window.finishRead());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => g.menuOverlay.isVisible());
    assert.equal(await page.evaluate(() => cm.isChunkLoaded(Math.floor(player.posX / 16), Math.floor(player.posZ / 16))), true);
    assert.notEqual(await page.evaluate(() => cm.getBlock(4, 57, 4)), 144);
  }
  assert.deepEqual(await page.evaluate(() => {
    const after = [g.autosaveTimerId, g.input.keyDownListeners.size, g.input.pointerLockListeners.size];
    return [
      before.every((v, i) => v === after[i]),
      oldWorkers.every((w, i) => w === cm.requests.pool.slots[i].worker),
      g.sound.ctx === oldAudio,
      g.rafId !== null,
    ];
  }), [true, true, true, true]);
  assert.equal(await page.evaluate(async () => (await storageManager.loadWorldMeta('default')).seed), 126);
  await page.evaluate(() => { g.dispose(); g.dispose(); });
  await page.waitForFunction(() => oldAudio.state === 'closed');
  assert.equal(await page.evaluate(() => !g.rafId && !g.autosaveTimerId &&
    !cm.requests.pool.slots.length && !g.input.keyDownListeners.size &&
    !g.input.pointerLockListeners.size && !document.querySelector('#canvas-container canvas')), true);
  console.log('S2 abort delete, late same-coordinate read, 10 resets, input/worker/audio/RAF teardown');
}

async function respawn(page) {
  await distance(page, 6);
  await page.locator('[data-mobile-mode=on]').click();
  await page.locator('[data-role=resume]').click();
  await page.waitForFunction(() => g.input.isGameplayActive());
  for (const mode of ['retry', 'intact', 'removed']) {
    await page.evaluate(async mode => {
      g.teleportPlayer(-8, 51, -8);
      await cm.ensureSpawnChunksLoaded(-8, -8, 0);
      cm.setBlock(-8, 49, -8, 3);
      cm.setBlock(-8, 50, -8, 144);
      g.playerWorldAccess.onInteractBlock(-8, 50, -8, 144);
      if (mode === 'removed') cm.setBlock(-8, 50, -8, 0);
      g.teleportPlayer(200, 51, 10);
      if (cm.isChunkLoaded(-1, -1)) throw Error('bed chunk still loaded');
      const read = storageManager.loadChunkData.bind(storageManager);
      window.bedReads = 0;
      storageManager.loadChunkData = async (id, cx, cz) => {
        if (cx === -1 && cz === -1) {
          bedReads++;
          storageManager.loadChunkData = read;
          if (mode === 'retry') throw new Error('injected read denial');
        }
        return read(id, cx, cz);
      };
      g.damagePlayer(200, 'void');
    }, mode);
    const button = page.locator('[data-role=death-respawn]');
    await button.click();
    if (mode === 'retry') {
      await page.waitForFunction(() => !g.respawnPending &&
        !document.querySelector('[data-role=death-respawn]').disabled);
      assert.deepEqual(await page.evaluate(() => g.survivalVitals.getRespawnPos().bedPos), [-8, 50, -8]);
      await button.click();
    }
    await page.waitForFunction(() => !g.respawnPending && !g.survivalVitals.isDead);
    const state = await page.evaluate(() => [Math.floor(player.posX), g.survivalVitals.getRespawnPos()?.bedPos ?? null, bedReads]);
    assert.deepEqual(state, mode === 'removed' ? [2, null, 1] : [-8, [-8, 50, -8], 1]);
  }
  console.log('S3 negative coordinates, unload, failed bed read, retry, intact and destroyed beds');
}

async function streaming(page) {
  await page.evaluate(() => {
    // Suppress intermediate frames while the software renderer catches up with workers.
    g.renderer.render = () => {};
  });
  const settle = async minimum => page.waitForFunction(minimum => {
    const stats = cm.getStats();
    return stats.loadedChunks >= minimum && stats.pendingChunks === 0 &&
      stats.pendingUploads === 0 && stats.pendingRemeshes === 0;
  }, minimum, { timeout: 300000 });
  await settle(349);
  await page.evaluate(() => cm.setBlock(160, 51, 1, 144));
  await distance(page, 6);
  assert.deepEqual(await page.evaluate(() => [cm.loadedChunks, cm.isChunkLoaded(10, 0)]), [197, false]);
  await page.evaluate(() => g.saveWorld('manual'));
  await distance(page, 10);
  await settle(349);
  assert.equal(await page.evaluate(() => cm.getBlock(160, 51, 1)), 144);
  if (options.includes('--full')) {
    await distance(page, 14);
    await settle(665);
    await distance(page, 6);
    await settle(197);
    assert.equal(await page.evaluate(() => cm.loadedChunks), 197);
    await distance(page, 10);
    await settle(349);
  }
  const stats = await page.evaluate(async () => {
    delete g.renderer.render;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { ...cm.getStats(), ...g.renderer.getRenderStats() };
  });
  assert.ok(stats.worldTriangles > 10000 && stats.overlayDrawCalls > 0);
  console.log('S4 edit recovered after shrinking and expanding', stats);
}

async function deadlines(page) {
  await distance(page, 6);
  await page.evaluate(async () => {
    g.setRedstonePaused(true);
    cm.setBlock(8, 50, 8, 78, 2);
    g.getCopperSystem().handleLightningStrike(8, 50, 8, g.getWorldTick());
    for (let i = 0; i < 8; i++) g.stepSimulationSlot();
    cm.setBlock(4, 50, 4, 126, 7);
    g.getFluidSystem().scanChunk(cm.getChunk(0, 0));
    cm.setBlock(5, 50, 5, 11);
    g.getFluidSystem().scheduleFluidUpdate(5, 50, 5);
    g.stepSimulationSlot();
    g.stepSimulationSlot();
    await g.saveWorld();
    g.dispose();
  });
  await page.reload();
  await ready(page);
  const result = await page.evaluate(() => {
    g.setRedstonePaused(true);
    const before = [g.getWorldTick(), g.getGameTick()];
    let water, rod, compost;
    for (let i = 1; i <= 19; i++) {
      g.stepSimulationSlot();
      if (cm.getBlock(5, 49, 5) === 11) water ??= i;
      if ((cm.getMeta(8, 50, 8) & 8) === 0) rod ??= i;
      if (cm.getMeta(4, 50, 4) === 8) compost ??= i;
    }
    return { before, water, rod, compost };
  });
  assert.deepEqual(result, { before: [10, 0], water: 3, rod: 6, compost: 18 });
  console.log('cold deadlines after save at world 10, redstone 0', result);
}

async function scenario(name, run, touch = false) {
  console.log('testing', name);
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 }, hasTouch: touch, deviceScaleFactor: 1,
  });
  try {
    const page = await open(context);
    await run(page, context);
    assert.deepEqual(errors, []);
  } catch (error) {
    const active = context.pages()[0];
    if (active) console.error(await active.evaluate(() => ({
      slot: window.inv?.getSelectedSlot(), target: window.player?.targetHit,
      locked: !!document.pointerLockElement, menu: window.g?.menuOverlay?.isVisible(),
      message: document.querySelector('[data-role=save-status]')?.textContent,
    })).catch(() => null));
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const cases = {
    desktop: p => input(p, false), touch: p => input(p, true),
    snapshots, legacy, deadlines, resets, respawn, streaming,
  };
  if (options.includes('edits')) {
    cases.edits = async page => {
      const { editLatency } = await import('./edit-latency.mjs');
      await distance(page, 6);
      await enter(page, false);
      await editLatency(page);
    };
  }
  if (options.includes('soak')) {
    cases.soak = async page => {
      await distance(page, 6);
      const { soak } = await import('./soak.mjs');
      await soak(page);
    };
  }
  const selected = options.filter(s => !s.startsWith('--'));
  for (const name of selected.length ? selected : Object.keys(cases)) {
    assert.ok(Object.hasOwn(cases, name), 'Unknown browser scenario ' + name);
    await scenario(name, cases[name], name === 'touch');
  }
} finally {
  await browser.close();
  await server?.close();
}
