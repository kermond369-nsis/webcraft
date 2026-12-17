import { createServer } from 'vite';
import assert from 'node:assert/strict';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

async function clocks() {
  const { Game } = await vite.ssrLoadModule('/src/core/Game.ts');
  const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
  const { RedstoneEngine } = await vite.ssrLoadModule('/src/systems/redstone/RedstoneEngine.ts');
  const { FluidAndWorkstationSystem } =
    await vite.ssrLoadModule('/src/systems/fluids/FluidAndWorkstationSystem.ts');

  const rows = [];
  for (const speed of [1, 2, 4, 0]) {
    const blocks = new Map([['0,40,0', [BlockId.WATER, 0]]]);
    const world = {
      getBlock(x, y, z) { return blocks.get([x, y, z].join(','))?.[0] ?? BlockId.AIR; },
      getMeta(x, y, z) { return blocks.get([x, y, z].join(','))?.[1] ?? 0; },
      setBlock(x, y, z, id, meta = 0) {
        blocks.set([x, y, z].join(','), [id, meta]);
        return true;
      },
      getSkyLight() { return 15; },
      getPower() { return 0; },
      isChunkLoaded() { return true; },
    };

    // Use the actual constructor, scheduler and simulation step. Skip GPU and DOM initialization.
    const game = new Game({});
    const idle = { tick() {} };
    const redstone = new RedstoneEngine(world, game.tickScheduler);
    const fluids = new FluidAndWorkstationSystem(world);
    Object.assign(game, {
      worldTime: 0,
      gameMode: 'creative',
      chunkManager: world,
      redstoneEngine: redstone,
      fluidSystem: fluids,
      player: {
        getPosition: () => [8, 41, 8],
        consumeMovedHorizDist: () => 0,
        consumeJumped: () => false,
      },
      weatherSystem: { tick() {}, getWeather: () => 'clear' },
      copperSystem: idle,
      cavesSystem: idle,
      entityManager: { tick() {}, getAll: () => [] },
      itemEntityManager: { tick() {}, countEntitiesInBox: () => 0 },
      projectileManager: idle,
      statusEffects: { tick() {}, getModifiers: () => ({}) },
      survivalVitals: { tick() {}, isUsingFood: () => false },
    });
    redstone.paused = speed === 0;
    redstone.setSimSpeed(speed || 1);
    fluids.scheduleFluidUpdate(0, 40, 0);
    let firstDown = null;
    for (let slot = 1; slot <= 20; slot++) {
      game.stepSimulationSlot();
      if (firstDown === null && world.getBlock(0, 39, 0) === BlockId.WATER) {
        firstDown = slot;
      }
    }
    rows.push({ speed, slots: game.worldTime, redstoneTicks: game.getGameTick(), firstDown });
  }
  console.table(rows);
  assert.deepEqual(rows.map(row => row.slots), [20, 20, 20, 20]);
  assert.deepEqual(rows.map(row => row.redstoneTicks), [20, 40, 80, 0]);
  if (process.argv.includes('--accept')) {
    assert.deepEqual(rows.map(row => row.firstDown), [5, 5, 5, 5]);
  }
}

async function meshes() {
  const { executeChunkBuildTask } = await vite.ssrLoadModule('/src/workers/chunk.worker.ts');
  const totals = { chunks: 0, bytes: 0, vertices: 0, triangles: 0 };
  const bytesByPass = { opaque: 0, custom: 0, translucent: 0 };
  const radius = 10;
  for (let cz = -radius; cz <= radius; cz++) {
    for (let cx = -radius; cx <= radius; cx++) {
      if (cx * cx + cz * cz > (radius + 0.5) ** 2) continue;
      const { response, transferables } = executeChunkBuildTask({
        jobId: ++totals.chunks, seed: 20250117, cx, cz,
      });
      assert.ifError(response.error);
      for (const buffer of new Set(transferables)) totals.bytes += buffer.byteLength;
      for (const mesh of response.meshes) {
        for (const pass of Object.keys(bytesByPass)) {
          const data = mesh[pass];
          totals.vertices += data.positions.length / 3;
          totals.triangles += data.indices.length / 3;
          for (const array of Object.values(data)) bytesByPass[pass] += array.byteLength;
        }
      }
    }
  }
  assert.equal(totals.chunks, 349);
  console.log(totals, bytesByPass, 'MiB', (totals.bytes / 1048576).toFixed(2));
}

try {
  if (process.argv.includes('--mesh')) await meshes();
  else await clocks();
} finally {
  await vite.close();
}
