import assert from 'node:assert/strict';

async function settle(page) {
  await page.waitForFunction(() => {
    const state = cm.getStats();
    return state.loadedChunks >= 137 && !state.pendingChunks && !state.pendingUploads &&
      !state.pendingRemeshes;
  }, null, { timeout: 300000 });
}

async function sample(page, seconds, moves, phase) {
  const data = await page.evaluate(() => ({
    ...cm.getStats(),
    position: g.getPlayer().getPosition(),
    heapMiB: Math.round(performance.memory.usedJSHeapSize / 1048576),
    nodes: cm.worldGroup.children.length,
    geometries: g.getRenderer().renderer.info.memory.geometries,
    renderObjects: g.getRenderer().renderer._objects?._renderObjects?.size,
    pendingSaves: g.saveManager.pendingChunks.size,
  }));
  console.log(JSON.stringify({ seconds, moves, phase, ...data }));
  return data;
}

// Stream, remesh, save and evict a 12-chunk path. Keep time of day and weather fixed.
export async function soak(page) {
  await settle(page);
  await sample(page, 0, 0, 'spawn');
  const start = Date.now();
  let report = start + 60000;
  let moves = 0;
  while (Date.now() - start < 1800000) {
    const x = 8 + 16 * (12 - Math.abs(moves % 24 - 12));
    await page.evaluate(async x => {
      g.teleportPlayer(x, 56, 8);
      await cm.ensureSpawnChunksLoaded(x, 8, 0);
      const id = cm.getBlock(x, 55, 8);
      const meta = cm.getMeta(x, 55, 8);
      if (!cm.setBlock(x, 55, 8, id === 3 ? 0 : 3) || !cm.setBlock(x, 55, 8, id, meta)) {
        throw new Error('Edit cycle failed at x=' + x);
      }
    }, x);
    moves++;
    await page.waitForTimeout(1000);
    // Compare the same settled view after each complete out-and-back trip.
    if (x === 8 && moves > 1) {
      await settle(page);
      await sample(page, Math.round((Date.now() - start) / 1000), moves, 'return');
    }
    if (Date.now() >= report) {
      await sample(page, Math.round((Date.now() - start) / 1000), moves, 'minute');
      report += 60000;
    }
  }
  await page.evaluate(() => g.teleportPlayer(8, 56, 8));
  await settle(page);
  await page.evaluate(() => g.saveWorld());
  const final = await sample(page, Math.round((Date.now() - start) / 1000), moves, 'saved');
  assert.equal(final.pendingSaves, 0);
  assert.equal(final.pendingChunks + final.pendingUploads + final.pendingRemeshes, 0);
}
