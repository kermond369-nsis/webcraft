import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Game } = await vite.ssrLoadModule('/src/core/Game.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const { Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { RedstoneEngine } = await vite.ssrLoadModule('/src/systems/redstone/RedstoneEngine.ts');
const { CopperSystem } = await vite.ssrLoadModule('/src/systems/copper/CopperSystem.ts');
const { WeatherSystem } = await vite.ssrLoadModule('/src/systems/copper/WeatherSystem.ts');
const { FluidAndWorkstationSystem } =
  await vite.ssrLoadModule('/src/systems/fluids/FluidAndWorkstationSystem.ts');

// Real world step, redstone heap and fluid queue, with the DOM and GPU left uninitialized.
function simulation(speed = 1) {
  const game = new Game({});
  const chunk = new Chunk(0, 0);
  const world = {
    getBlock: (x, y, z) => chunk.getBlock(x, y, z),
    setBlock: (x, y, z, id, meta = 0) => chunk.setBlock(x, y, z, id, meta),
    getMeta: (x, y, z) => chunk.getMeta(x, y, z),
    setMeta: (x, y, z, meta) => chunk.setMeta(x, y, z, meta),
    getSkyLight: () => 15,
    getPower: () => 0,
    isChunkLoaded: (cx, cz) => cx === 0 && cz === 0,
  };
  const counts = { copper: [], weather: [], entities: 0, vitals: 0, movement: 0 };
  const redstone = new RedstoneEngine(world, game.tickScheduler);
  redstone.paused = !speed;
  redstone.setSimSpeed(speed || 1);
  Object.assign(game, {
    worldTime: 0, gameMode: 'creative', chunkManager: world, redstoneEngine: redstone,
    fluidSystem: new FluidAndWorkstationSystem(world),
    player: {
      getPosition: () => [8, 41, 8],
      consumeMovedHorizDist() { counts.movement++; return 0; },
      consumeJumped: () => false,
    },
    weatherSystem: { tick(t) { counts.weather.push(t); }, getWeather: () => 'clear' },
    copperSystem: { tick(t) { counts.copper.push(t); } },
    cavesSystem: { tick() {} },
    entityManager: { tick() { counts.entities++; }, getAll: () => [] },
    itemEntityManager: { tick() {}, countEntitiesInBox: () => 0 },
    projectileManager: { tick() {} },
    statusEffects: { tick() {}, getModifiers: () => ({}) },
    survivalVitals: { tick() { counts.vitals++; }, isUsingFood: () => false, setRespawnPos() {} },
    hud: { showToast() {} }, menuOverlay: { setRedstonePaused() {} },
    sound: { unlock() {}, playClick() {} },
  });
  return { game, world, chunk, counts };
}

for (const speed of [1, 2, 4, 0]) {
  test('water first falls at step 5 with redstone speed ' + speed, () => {
    const { game, world, counts } = simulation(speed);
    world.setBlock(8, 40, 8, BlockId.WATER);
    game.getFluidSystem().scheduleFluidUpdate(8, 40, 8);
    let first;
    for (let slot = 1; slot <= 20; slot++) {
      game.stepSimulationSlot();
      if (world.getBlock(8, 39, 8) === BlockId.WATER) first ??= slot;
    }
    assert.equal(first, 5);
    assert.equal(game.getGameTick(), 20 * speed);
    assert.equal(game.getWorldTick(), 20);
    assert.deepEqual(counts.copper, Array.from({ length: 20 }, (_, i) => i + 1));
    assert.deepEqual(counts.weather, counts.copper);
  });
}

test('period advances two redstone ticks without sampling copper or advancing water', () => {
  const { game, counts } = simulation(4);
  game.stepSimulationSlot();
  game.stepRedstoneTick();
  assert.equal(game.getGameTick(), 6);
  assert.deepEqual(counts.copper, [1]);
  assert.equal(game.getWorldTick(), 1);
});

test('world deadlines survive midnight and sleeping in a bed', () => {
  const { game, world } = simulation(0);
  game.worldTime = 23998;
  world.setBlock(8, 40, 8, BlockId.WATER);
  game.getFluidSystem().scheduleFluidUpdate(8, 40, 8);
  game.stepSimulationSlot();
  game.stepSimulationSlot();
  assert.equal(game.worldTime, 0);
  game.worldTime = 15000;
  assert.equal(game.playerWorldAccess.onInteractBlock(2, 39, 2, BlockId.RED_BED), true);
  assert.equal(game.worldTime, 0);
  game.stepSimulationSlot();
  game.stepSimulationSlot();
  assert.equal(world.getBlock(8, 39, 8), BlockId.AIR);
  game.stepSimulationSlot();
  assert.equal(world.getBlock(8, 39, 8), BlockId.WATER);
});

test('menu pauses fixed steps, long frames cap at five and new worlds drop the remainder', () => {
  const { game, counts } = simulation(2);
  game.advanceSimulation(49, false);
  game.advanceSimulation(3000, true);
  assert.equal(game.getWorldTick(), 0);
  game.advanceSimulation(1, false);
  game.advanceSimulation(3000, false);
  assert.equal(game.getWorldTick(), 6);
  assert.deepEqual([counts.entities, counts.vitals, counts.movement], [6, 6, 6]);
  game.advanceSimulation(49, false);
  game.tickScheduler.schedule(1, 2, 3, 30, 1);
  game.restoreClocks();
  game.advanceSimulation(1, false);
  assert.deepEqual([game.getWorldTick(), game.getGameTick(), game.tickScheduler.size], [0, 0, 0]);
});

test('legacy target 105 fires once at the fifth extra redstone tick, in priority then FIFO order', () => {
  for (const speed of [1, 2, 4]) {
    const { game } = simulation(speed);
    const heap = game.tickScheduler;
    heap.setCurrentTick(100);
    for (const priority of [1, -1, -1]) heap.schedule(8, 40, 8, 5, 1, priority);
    game.restoreClocks({ gameTick: 100, scheduledTicks: heap.serialize().reverse() });
    assert.equal(game.getWorldTick(), 100);
    const fired = [];
    const pop = heap.popDue.bind(heap);
    heap.popDue = (...args) => {
      const ticks = pop(...args);
      for (const tick of ticks) fired.push([heap.getCurrentTick(), tick.seqId]);
      return ticks;
    };
    for (let slot = 0; slot < 8; slot++) game.stepSimulationSlot();
    assert.deepEqual(fired, [[105, 2], [105, 3], [105, 1]]);
    for (const invalid of [-2, NaN, Infinity, 3.5, '7']) {
      game.restoreClocks({ gameTick: 100, worldTick: invalid });
      assert.equal(game.getWorldTick(), 100);
    }
    game.restoreClocks({ gameTick: NaN, worldTick: 722 });
    assert.deepEqual([game.getWorldTick(), game.getGameTick()], [722, 0]);
  }
});

test('manual and storm strikes both use world time during redstone pause', () => {
  const { game, world } = simulation(0);
  const copper = new CopperSystem(world);
  const seen = [];
  copper.handleLightningStrike = (x, y, z, tick) => {
    seen.push(tick);
    return { cleansedCount: 0, hitRod: false };
  };
  const weather = new WeatherSystem({ copperSystem: copper, lightningAttractionRadius: 0 });
  game.weatherSystem = weather;
  game.stepSimulationSlot();
  game.triggerLightning([8, 40, 8]);
  weather.setWeather('thunderstorm', true);
  weather.ticksUntilNextLightning = 1;
  game.stepSimulationSlot();
  assert.deepEqual(seen, [1, 2]);
});

test('a successful bucket release consumes one survival bucket and ignores a stale repeat', () => {
  const { game } = simulation();
  const inventory = game.getInventory();
  let released = 0;
  game.spawnAxolotl = () => { released++; return { morph: 'gold' }; };
  const use = () => game.playerWorldAccess.onUseItemOnBlock(1, 39, 2, BlockId.AXOLOTL_BUCKET, BlockId.STONE);
  inventory.setSlot(0, BlockId.AXOLOTL_BUCKET, 1);
  assert.equal(use(), true);
  assert.equal(inventory.getSlot(0).blockId, BlockId.AXOLOTL_BUCKET);
  game.gameMode = 'survival';
  assert.equal(use(), true);
  assert.deepEqual(inventory.getSlot(0), { blockId: BlockId.BUCKET, count: 1 });
  assert.equal(use(), false);
  assert.equal(released, 2);
});
