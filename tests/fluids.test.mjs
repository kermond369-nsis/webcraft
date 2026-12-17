import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const {
  FluidAndWorkstationSystem,
  FLUID_FALLING_BIT,
  DRIPLEAF_TILT_UNSTABLE,
  DRIPLEAF_TILT_PARTIAL,
  DRIPLEAF_TILT_FULL,
  DRIPLEAF_TILT_NONE,
} = await vite.ssrLoadModule('/src/systems/fluids/FluidAndWorkstationSystem.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const { Chunk, CHUNK_SIZE, MIN_Y, MAX_Y } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');

const key = (x, y, z) => `${x},${y},${z}`;
const chunkKey = (cx, cz) => `${cx},${cz}`;
const local = (value) => ((value % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;

function createChunkWorld() {
  const chunks = new Map();
  const loaded = new Set();

  const getStoredChunk = (cx, cz) => {
    const id = chunkKey(cx, cz);
    let chunk = chunks.get(id);
    if (!chunk) {
      chunk = new Chunk(cx, cz);
      chunks.set(id, chunk);
    }
    return chunk;
  };

  const world = {
    getBlock(x, y, z) {
      if (y < MIN_Y || y > MAX_Y) return BlockId.AIR;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      if (!chunk) return BlockId.AIR;
      return chunk.getBlock(local(x), y, local(z));
    },
    getMeta(x, y, z) {
      if (y < MIN_Y || y > MAX_Y) return 0;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      if (!chunk) return 0;
      return chunk.getMeta(local(x), y, local(z));
    },
    setBlock(x, y, z, id, meta = 0) {
      if (y < MIN_Y || y > MAX_Y) return false;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      if (!chunk) return false;
      chunk.setBlock(local(x), y, local(z), id, meta, true);
      return true;
    },
    setMeta(x, y, z, meta) {
      if (y < MIN_Y || y > MAX_Y) return false;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      if (!chunk) return false;
      chunk.setMeta(local(x), y, local(z), meta, true);
      return true;
    },
    getBlockEntity(x, y, z) {
      if (y < MIN_Y || y > MAX_Y) return undefined;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      return chunk?.getBlockEntity(local(x), y, local(z));
    },
    setBlockEntity(x, y, z, entity) {
      if (y < MIN_Y || y > MAX_Y) return;
      const chunk = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      if (!chunk) return;
      chunk.setBlockEntity(local(x), y, local(z), entity, true);
    },
    getSkyLight() {
      return 15;
    },
    getBlockLight() {
      return 0;
    },
    isChunkLoaded(cx, cz) {
      return loaded.has(chunkKey(cx, cz));
    },
    getChunk(cx, cz) {
      const id = chunkKey(cx, cz);
      return loaded.has(id) ? chunks.get(id) : undefined;
    },
    getAllLoadedChunks() {
      return Array.from(loaded, (id) => chunks.get(id));
    },
  };

  return {
    world,
    loadChunk(cx, cz) {
      const chunk = getStoredChunk(cx, cz);
      loaded.add(chunkKey(cx, cz));
      return chunk;
    },
    loadRaw(cx, cz, raw) {
      const chunk = Chunk.fromRaw(cx, cz, raw);
      chunks.set(chunkKey(cx, cz), chunk);
      loaded.add(chunkKey(cx, cz));
      return chunk;
    },
    unloadChunk(cx, cz) {
      loaded.delete(chunkKey(cx, cz));
      return chunks.get(chunkKey(cx, cz));
    },
    storedChunk(cx, cz) {
      return getStoredChunk(cx, cz);
    },
  };
}

function place(chunk, lx, y, lz, id, meta = 0) {
  chunk.setBlock(lx, y, lz, id, meta, false);
}

function placeEntity(chunk, lx, y, lz, entity) {
  chunk.setBlockEntity(lx, y, lz, entity, false);
}

function furnaceEntity(inputId, inputCount, fuelId, fuelCount, outputId = BlockId.AIR, outputCount = 0) {
  return {
    type: 'furnace',
    data: {
      slots: [
        { blockId: inputId, count: inputCount },
        { blockId: fuelId, count: fuelCount },
        { blockId: outputId, count: outputCount },
      ],
      burnTicks: 0,
      burnMaxTicks: 0,
      cookTicks: 0,
      cookMaxTicks: 200,
    },
  };
}

test('water and lava use absolute world-tick delays of 5 and 30', () => {
  const { world, loadChunk } = createChunkWorld();
  loadChunk(0, 0);
  world.setBlock(0, 40, 0, BlockId.WATER, 0);
  const water = new FluidAndWorkstationSystem(world);
  water.tick(0);
  water.scheduleFluidUpdate(0, 40, 0);
  for (let tick = 1; tick < 5; tick++) water.tick(tick);
  assert.equal(world.getBlock(0, 39, 0), BlockId.AIR);
  water.tick(5);
  assert.equal(world.getBlock(0, 39, 0), BlockId.WATER);
  assert.equal(world.getMeta(0, 39, 0), FLUID_FALLING_BIT);

  world.setBlock(8, 40, 8, BlockId.LAVA, 0);
  const lava = new FluidAndWorkstationSystem(world);
  lava.tick(100);
  lava.scheduleFluidUpdate(8, 40, 8);
  assert.equal(lava.serializeTimers().fluidUpdates[0].targetTick, 130);
  for (let tick = 101; tick < 130; tick++) lava.tick(tick);
  assert.equal(world.getBlock(8, 39, 8), BlockId.AIR);
  lava.tick(130);
  assert.equal(world.getBlock(8, 39, 8), BlockId.LAVA);
  assert.equal(world.getMeta(8, 39, 8), FLUID_FALLING_BIT);
});

test('first scan uses the restored world clock and rescans never extend composter ripening', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 5, 10, 6, BlockId.COMPOSTER, 7);
  const fluids = new FluidAndWorkstationSystem(world);

  fluids.restoreTimers(1000);
  fluids.scanChunk(chunk);
  assert.equal(fluids.serializeTimers().composters[0].readyTick, 1020);

  fluids.tick(1010);
  fluids.scanChunk(chunk);
  assert.equal(fluids.serializeTimers().composters[0].readyTick, 1020);
  fluids.tick(1019);
  assert.equal(world.getMeta(5, 10, 6), 7);
  fluids.tick(1020);
  assert.equal(world.getMeta(5, 10, 6), 8);
  assert.equal(fluids.serializeTimers().composters.length, 0);
});

test('reset accepts an explicit world tick and clears all absolute timers', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 2, 10, 2, BlockId.COMPOSTER, 7);
  world.setBlock(3, 40, 3, BlockId.WATER, 0);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.scheduleFluidUpdate(3, 40, 3);
  fluids.restoreTimers(50, {
    version: 1,
    fluidUpdates: [{ x: 3, y: 40, z: 3, targetTick: 60 }],
    composters: [{ x: 2, y: 10, z: 2, readyTick: 70 }],
    dripleaves: [],
  });
  assert.equal(fluids.serializeTimers().fluidUpdates.length, 1);

  fluids.reset(500);
  fluids.scanChunk(chunk);
  assert.equal(fluids.serializeTimers().composters[0].readyTick, 520);
  assert.equal(fluids.getPendingFluidCount(), 0);

  fluids.reset();
  fluids.scanChunk(chunk);
  assert.equal(fluids.serializeTimers().composters[0].readyTick, 20);
});

test('filling a level-6 composter schedules ripening for 20 world ticks later', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 3, 10, 3, BlockId.COMPOSTER, 6);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.restoreTimers(700);
  fluids.scanChunk(chunk);
  const result = fluids.interactComposter(3, 10, 3, BlockId.WHEAT_SEEDS, () => 0);
  assert.equal(result.handled, true);
  assert.equal(world.getMeta(3, 10, 3), 7);
  assert.deepEqual(fluids.serializeTimers().composters, [
    { x: 3, y: 10, z: 3, readyTick: 720 },
  ]);
  fluids.tick(719);
  assert.equal(world.getMeta(3, 10, 3), 7);
  fluids.tick(720);
  assert.equal(world.getMeta(3, 10, 3), 8);
});

test('unloaded composter timers suspend, serialize, and process overdue on reload', () => {
  const setup = createChunkWorld();
  const chunk = setup.loadChunk(1, -1);
  place(chunk, 1, 10, 15, BlockId.COMPOSTER, 7);
  const fluids = new FluidAndWorkstationSystem(setup.world);
  fluids.restoreTimers(100);
  fluids.scanChunk(chunk);
  fluids.tick(110);
  assert.equal(fluids.serializeTimers().composters[0].readyTick, 120);

  setup.world.setBlock(1 + 16, 10, -1, BlockId.COMPOSTER, 7);
  setup.unloadChunk(1, -1);
  fluids.unregisterChunk(1, -1);
  fluids.tick(125);
  assert.equal(chunk.getMeta(1, 10, 15), 7);
  const saved = fluids.serializeTimers();
  assert.deepEqual(saved.composters, [{ x: 17, y: 10, z: -1, readyTick: 120 }]);

  const reloaded = createChunkWorld();
  const raw = chunk.serializeRaw();
  const loadedChunk = reloaded.loadRaw(1, -1, raw);
  const restarted = new FluidAndWorkstationSystem(reloaded.world);
  restarted.restoreTimers(130, saved);
  restarted.scanChunk(loadedChunk);
  assert.equal(restarted.serializeTimers().composters[0].readyTick, 120);
  restarted.tick(130);
  assert.equal(reloaded.world.getMeta(17, 10, -1), 8);
});

test('fluid updates suspend at chunk boundaries and resume with the original deadline', () => {
  const { world, loadChunk, unloadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  loadChunk(1, 0);
  world.setBlock(15, 40, 3, BlockId.WATER, 0);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.tick(200);
  fluids.scheduleFluidUpdate(15, 40, 3);
  assert.equal(fluids.serializeTimers().fluidUpdates[0].targetTick, 205);

  fluids.unregisterChunk(1, 0);
  fluids.tick(204);
  assert.equal(world.getBlock(15, 39, 3), BlockId.AIR);
  unloadChunk(0, 0);
  fluids.unregisterChunk(0, 0);
  fluids.tick(210);
  assert.equal(chunk.getBlock(15, 39, 3), BlockId.AIR);
  assert.equal(fluids.getPendingFluidCount(), 1);
  assert.equal(fluids.serializeTimers().fluidUpdates[0].targetTick, 205);

  loadChunk(0, 0);
  fluids.scanChunk(chunk);
  assert.equal(fluids.serializeTimers().fluidUpdates[0].targetTick, 205);
  fluids.tick(210);
  assert.equal(world.getBlock(15, 39, 3), BlockId.WATER);
});

test('negative chunk coordinates isolate suspension and world Y boundaries are respected', () => {
  const { world, loadChunk, unloadChunk } = createChunkWorld();
  const negativeChunk = loadChunk(-1, -2);
  world.setBlock(-1, 40, -17, BlockId.WATER, 0);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.tick(300);
  fluids.scheduleFluidUpdate(-1, 40, -17);
  fluids.unregisterChunk(-1, -1);
  fluids.tick(305);
  assert.equal(world.getBlock(-1, 39, -17), BlockId.WATER);

  unloadChunk(-1, -2);
  fluids.unregisterChunk(-1, -2);
  fluids.tick(400);
  assert.equal(negativeChunk.getBlock(15, 39, 15), BlockId.WATER);

  loadChunk(-1, -2);
  fluids.scanChunk(negativeChunk);

  const bounds = createChunkWorld();
  bounds.loadChunk(0, 0);
  const boundedFluids = new FluidAndWorkstationSystem(bounds.world);
  boundedFluids.restoreTimers(500);
  boundedFluids.scheduleFluidUpdate(0, MIN_Y - 1, 0);
  boundedFluids.scheduleFluidUpdate(0, MAX_Y + 1, 0);
  assert.equal(boundedFluids.serializeTimers().fluidUpdates.length, 0);

  bounds.world.setBlock(4, MIN_Y, 4, BlockId.WATER, 0);
  bounds.world.setBlock(8, MAX_Y, 8, BlockId.WATER, 0);
  boundedFluids.scheduleFluidUpdate(4, MIN_Y, 4);
  boundedFluids.scheduleFluidUpdate(8, MAX_Y, 8);
  boundedFluids.tick(505);
  assert.equal(bounds.world.getBlock(5, MIN_Y, 4), BlockId.WATER);
  assert.equal(bounds.world.getBlock(8, MAX_Y - 1, 8), BlockId.WATER);
  assert.equal(bounds.world.getBlock(9, MAX_Y, 8), BlockId.WATER);
});

test('water and lava mixing distinguishes obsidian, cobblestone, and stone', () => {
  const { world, loadChunk } = createChunkWorld();
  loadChunk(0, 0);

  world.setBlock(2, 40, 2, BlockId.LAVA, 0);
  world.setBlock(2, 41, 2, BlockId.WATER, 0);
  const waterAboveLava = new FluidAndWorkstationSystem(world);
  waterAboveLava.tick(0);
  waterAboveLava.scheduleFluidUpdate(2, 40, 2);
  waterAboveLava.tick(30);
  assert.equal(world.getBlock(2, 40, 2), BlockId.OBSIDIAN);

  world.setBlock(4, 40, 0, BlockId.LAVA, 2);
  world.setBlock(5, 40, 0, BlockId.WATER, 0);
  const flowingLava = new FluidAndWorkstationSystem(world);
  flowingLava.tick(100);
  flowingLava.scheduleFluidUpdate(4, 40, 0);
  flowingLava.tick(130);
  assert.equal(world.getBlock(4, 40, 0), BlockId.COBBLESTONE);
  assert.equal(world.getBlock(5, 40, 0), BlockId.WATER);

  world.setBlock(8, 40, 0, BlockId.WATER, 0);
  world.setBlock(9, 40, 0, BlockId.LAVA, 0);
  const waterBesideLava = new FluidAndWorkstationSystem(world);
  waterBesideLava.tick(200);
  waterBesideLava.scheduleFluidUpdate(8, 40, 0);
  waterBesideLava.tick(205);
  assert.equal(world.getBlock(9, 40, 0), BlockId.OBSIDIAN);

  world.setBlock(12, 41, 4, BlockId.LAVA, 0);
  world.setBlock(12, 40, 4, BlockId.WATER, 0);
  const lavaAboveWater = new FluidAndWorkstationSystem(world);
  lavaAboveWater.tick(300);
  lavaAboveWater.scheduleFluidUpdate(12, 41, 4);
  lavaAboveWater.tick(330);
  assert.equal(world.getBlock(12, 40, 4), BlockId.STONE);
  assert.equal(world.getBlock(12, 41, 4), BlockId.LAVA);
});

test('dripleaf tilt timers survive unload and keep their saved absolute deadline', () => {
  const setup = createChunkWorld();
  let chunk = setup.loadChunk(0, 0);
  place(chunk, 2, 20, 2, BlockId.BIG_DRIPLEAF, 0);
  const fluids = new FluidAndWorkstationSystem(setup.world);
  fluids.restoreTimers(10);
  fluids.scanChunk(chunk);
  fluids.tick(10, [2.5, 21, 2.5]);
  assert.equal(fluids.serializeTimers().dripleaves[0].nextTick, 30);
  assert.equal(setup.world.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_UNSTABLE);

  setup.unloadChunk(0, 0);
  fluids.unregisterChunk(0, 0);
  fluids.tick(100);
  assert.equal(chunk.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_UNSTABLE);
  const saved = fluids.serializeTimers();
  assert.deepEqual(saved.dripleaves, [{ x: 2, y: 20, z: 2, stage: 1, nextTick: 30 }]);

  const reloaded = createChunkWorld();
  chunk = reloaded.loadRaw(0, 0, chunk.serializeRaw());
  const restarted = new FluidAndWorkstationSystem(reloaded.world);
  restarted.restoreTimers(100, saved);
  restarted.scanChunk(chunk);
  assert.equal(restarted.serializeTimers().dripleaves[0].nextTick, 30);
  restarted.tick(100);
  assert.equal(reloaded.world.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_PARTIAL);
  assert.equal(restarted.serializeTimers().dripleaves[0].nextTick, 110);

  reloaded.unloadChunk(0, 0);
  restarted.unregisterChunk(0, 0);
  restarted.tick(500);
  chunk = reloaded.unloadChunk(0, 0);
  reloaded.loadChunk(0, 0);
  restarted.scanChunk(chunk);
  restarted.tick(500);
  assert.equal(reloaded.world.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_FULL);
  assert.equal(restarted.serializeTimers().dripleaves[0].nextTick, 600);
  restarted.tick(599);
  assert.equal(reloaded.world.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_FULL);
  restarted.tick(600);
  assert.equal(reloaded.world.getMeta(2, 20, 2) & 0x0c, DRIPLEAF_TILT_NONE);
});

test('fire is rebuilt from block state on chunk scan without serialized timers', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 6, 9, 5, BlockId.STONE, 0);
  place(chunk, 6, 10, 5, BlockId.FIRE, 15);
  const states = [];
  const fluids = new FluidAndWorkstationSystem(world, {
    callbacks: { onBlockStateChanged: (x, y, z, reason) => states.push([x, y, z, reason]) },
  });
  fluids.restoreTimers(5);
  fluids.scanChunk(chunk);
  assert.deepEqual(fluids.serializeTimers(), {
    version: 1,
    fluidUpdates: [],
    composters: [],
    dripleaves: [],
  });
  fluids.tick(5, undefined, { rng: () => 0 });
  assert.equal(world.getBlock(6, 10, 5), BlockId.AIR);
  assert.ok(states.some((entry) => entry[3] === 'fire_burnout'));
});

test('restoreTimers validates legacy fields and preserves earliest duplicate deadlines', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 2, 10, 2, BlockId.COMPOSTER, 7);
  place(chunk, 4, 20, 4, BlockId.BIG_DRIPLEAF, DRIPLEAF_TILT_PARTIAL);
  world.setBlock(3, 40, 3, BlockId.WATER, 0);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.restoreTimers(100, {
    version: 1,
    fluidUpdates: [
      { x: 3, y: 40, z: 3, targetTick: 120 },
      { x: 3, y: 40, z: 3, targetTick: 105 },
      { x: 3, y: 40, z: 3, targetTick: 130 },
      { x: NaN, y: 40, z: 3, targetTick: 105 },
      { x: 1.5, y: 40, z: 3, targetTick: 105 },
      { x: 1, y: MAX_Y + 1, z: 3, targetTick: 105 },
      { x: 1, y: 40, z: 3, targetTick: -1 },
      { x: 1, y: 40, z: 3, targetTick: 2.5 },
      null,
    ],
    composters: [
      { x: 2, y: 10, z: 2, readyTick: 140 },
      { x: 2, y: 10, z: 2, readyTick: 1020 },
      { x: 2, y: 10, z: 2, readyTick: 120 },
      { x: 2, y: MIN_Y - 1, z: 2, readyTick: 120 },
    ],
    dripleaves: [
      { x: 4, y: 20, z: 4, stage: 2, nextTick: 120 },
      { x: 4, y: 20, z: 4, stage: 2, nextTick: 110 },
      { x: 5, y: 20, z: 5, stage: 7, nextTick: 110 },
      { x: 6, y: 20, z: 6, stage: 1, nextTick: Infinity },
    ],
  });
  fluids.scanChunk(chunk);
  assert.deepEqual(fluids.serializeTimers(), {
    version: 1,
    fluidUpdates: [{ x: 3, y: 40, z: 3, targetTick: 105 }],
    composters: [{ x: 2, y: 10, z: 2, readyTick: 120 }],
    dripleaves: [{ x: 4, y: 20, z: 4, stage: 2, nextTick: 110 }],
  });

  fluids.restoreTimers(100, { version: 2, fluidUpdates: [{}] });
  assert.equal(fluids.serializeTimers().fluidUpdates.length, 0);

  const fallbackWorld = createChunkWorld();
  fallbackWorld.loadChunk(0, 0);
  fallbackWorld.world.setBlock(0, 40, 0, BlockId.WATER, 0);
  const second = new FluidAndWorkstationSystem(fallbackWorld.world);
  second.restoreTimers(100);
  second.restoreTimers(NaN);
  second.scheduleFluidUpdate(0, 40, 0);
  assert.equal(second.serializeTimers().fluidUpdates[0].targetTick, 105);
});

test('furnace output full preserves inputs and fresh fuel, and active fuel burns safely', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 2, 10, 2, BlockId.FURNACE, 0);
  placeEntity(chunk, 2, 10, 2, furnaceEntity(BlockId.RAW_IRON, 1, BlockId.COAL, 1, BlockId.IRON_INGOT, 64));
  place(chunk, 4, 10, 2, BlockId.FURNACE, 0);
  const litEntity = furnaceEntity(BlockId.RAW_IRON, 1, BlockId.COAL, 1, BlockId.IRON_INGOT, 64);
  litEntity.data.burnTicks = 100;
  litEntity.data.burnMaxTicks = 1600;
  litEntity.data.cookTicks = 17;
  placeEntity(chunk, 4, 10, 2, litEntity);

  const fluids = new FluidAndWorkstationSystem(world);
  fluids.scanChunk(chunk);
  fluids.tick(0);

  const unlit = world.getBlockEntity(2, 10, 2).data;
  assert.deepEqual(unlit.slots[0], { blockId: BlockId.RAW_IRON, count: 1 });
  assert.deepEqual(unlit.slots[1], { blockId: BlockId.COAL, count: 1 });
  assert.deepEqual(unlit.slots[2], { blockId: BlockId.IRON_INGOT, count: 64 });
  assert.equal(unlit.burnTicks, 0);
  assert.equal(unlit.cookTicks, 0);
  assert.equal((world.getMeta(2, 10, 2) & 0x08) !== 0, false);

  const alreadyLit = world.getBlockEntity(4, 10, 2).data;
  assert.deepEqual(alreadyLit.slots[0], { blockId: BlockId.RAW_IRON, count: 1 });
  assert.deepEqual(alreadyLit.slots[1], { blockId: BlockId.COAL, count: 1 });
  assert.deepEqual(alreadyLit.slots[2], { blockId: BlockId.IRON_INGOT, count: 64 });
  assert.equal(alreadyLit.burnTicks, 99);
  assert.equal(alreadyLit.cookTicks, 0);
});

test('furnace fuel exhaustion cools progress without consuming input or emitting output', () => {
  const { world, loadChunk } = createChunkWorld();
  const chunk = loadChunk(0, 0);
  place(chunk, 2, 10, 2, BlockId.FURNACE, 0x08);
  const entity = furnaceEntity(BlockId.RAW_IRON, 2, BlockId.AIR, 0);
  entity.data.burnTicks = 5;
  entity.data.burnMaxTicks = 10;
  entity.data.cookTicks = 40;
  placeEntity(chunk, 2, 10, 2, entity);
  const fluids = new FluidAndWorkstationSystem(world);
  fluids.scanChunk(chunk);
  for (let tick = 0; tick < 4; tick++) fluids.tick(tick);
  let data = world.getBlockEntity(2, 10, 2).data;
  assert.equal(data.burnTicks, 1);
  assert.equal(data.cookTicks, 44);
  fluids.tick(4);
  data = world.getBlockEntity(2, 10, 2).data;
  assert.equal(data.burnTicks, 0);
  assert.equal(data.cookTicks, 42);
  assert.equal((world.getMeta(2, 10, 2) & 0x08) !== 0, false);
  for (let tick = 5; tick < 30; tick++) fluids.tick(tick);
  data = world.getBlockEntity(2, 10, 2).data;
  assert.deepEqual(data.slots[0], { blockId: BlockId.RAW_IRON, count: 2 });
  assert.deepEqual(data.slots[2], { blockId: BlockId.AIR, count: 0 });
  assert.equal(data.cookTicks, 0);
});

test('furnace progress advances only on loaded steps and survives raw chunk reload', () => {
  const setup = createChunkWorld();
  let chunk = setup.loadChunk(0, 0);
  place(chunk, 2, 10, 2, BlockId.FURNACE, 0);
  placeEntity(chunk, 2, 10, 2, furnaceEntity(BlockId.RAW_IRON, 2, BlockId.COAL, 1));
  const fluids = new FluidAndWorkstationSystem(setup.world);
  fluids.restoreTimers(500);
  fluids.scanChunk(chunk);

  for (let tick = 500; tick < 699; tick++) fluids.tick(tick);
  let data = setup.world.getBlockEntity(2, 10, 2).data;
  assert.deepEqual(data.slots[0], { blockId: BlockId.RAW_IRON, count: 2 });
  assert.equal(data.slots[2].count, 0);
  assert.equal(data.cookTicks, 199);

  fluids.tick(699);
  data = setup.world.getBlockEntity(2, 10, 2).data;
  assert.deepEqual(data.slots[0], { blockId: BlockId.RAW_IRON, count: 1 });
  assert.deepEqual(data.slots[1], { blockId: BlockId.AIR, count: 0 });
  assert.deepEqual(data.slots[2], { blockId: BlockId.IRON_INGOT, count: 1 });
  assert.equal(data.cookTicks, 0);

  for (let tick = 700; tick <= 750; tick++) fluids.tick(tick);
  data = setup.world.getBlockEntity(2, 10, 2).data;
  const burnBeforeUnload = data.burnTicks;
  const cookBeforeUnload = data.cookTicks;
  assert.equal(cookBeforeUnload, 51);

  setup.unloadChunk(0, 0);
  fluids.unregisterChunk(0, 0);
  fluids.tick(2000);
  assert.equal(chunk.getBlockEntity(2, 10, 2).data.cookTicks, cookBeforeUnload);
  assert.equal(chunk.getBlockEntity(2, 10, 2).data.burnTicks, burnBeforeUnload);

  const raw = chunk.serializeRaw();
  const reloaded = createChunkWorld();
  chunk = reloaded.loadRaw(0, 0, raw);
  const restarted = new FluidAndWorkstationSystem(reloaded.world);
  restarted.restoreTimers(2000, fluids.serializeTimers());
  restarted.scanChunk(chunk);
  restarted.tick(2000);
  data = reloaded.world.getBlockEntity(2, 10, 2).data;
  assert.equal(data.cookTicks, cookBeforeUnload + 1);
  assert.equal(data.burnTicks, burnBeforeUnload - 1);
  assert.equal(data.slots[2].count, 1);

  const remainingLoadedSteps = 200 - cookBeforeUnload - 1;
  for (let i = 0; i < remainingLoadedSteps; i++) restarted.tick(2001 + i);
  data = reloaded.world.getBlockEntity(2, 10, 2).data;
  assert.deepEqual(data.slots[0], { blockId: BlockId.AIR, count: 0 });
  assert.deepEqual(data.slots[1], { blockId: BlockId.AIR, count: 0 });
  assert.deepEqual(data.slots[2], { blockId: BlockId.IRON_INGOT, count: 2 });
  assert.equal(data.cookTicks, 0);
});

test('brewing pauses while unloaded, resumes from block-entity progress, and conserves fuel', () => {
  const setup = createChunkWorld();
  let chunk = setup.loadChunk(0, 0);
  place(chunk, 3, 12, 4, BlockId.BREWING_STAND, 0);
  placeEntity(chunk, 3, 12, 4, {
    type: 'brewing_stand',
    data: {
      slots: [
        { blockId: BlockId.NETHER_WART, count: 1 },
        { blockId: BlockId.WATER_BOTTLE, count: 1 },
        { blockId: BlockId.WATER_BOTTLE, count: 1 },
        { blockId: BlockId.AIR, count: 0 },
        { blockId: BlockId.BLAZE_POWDER, count: 1 },
      ],
      brewTicks: 0,
      fuel: 0,
    },
  });
  const fluids = new FluidAndWorkstationSystem(setup.world);
  fluids.restoreTimers(800);
  fluids.scanChunk(chunk);

  fluids.tick(800);
  let data = setup.world.getBlockEntity(3, 12, 4).data;
  assert.equal(data.brewTicks, 400);
  assert.equal(data.fuel, 20);
  assert.deepEqual(data.slots[4], { blockId: BlockId.AIR, count: 0 });
  for (let tick = 801; tick <= 830; tick++) fluids.tick(tick);
  data = setup.world.getBlockEntity(3, 12, 4).data;
  assert.equal(data.brewTicks, 340);
  assert.equal(data.slots[1].blockId, BlockId.WATER_BOTTLE);

  setup.unloadChunk(0, 0);
  fluids.unregisterChunk(0, 0);
  fluids.tick(5000);
  assert.equal(chunk.getBlockEntity(3, 12, 4).data.brewTicks, 340);

  const raw = chunk.serializeRaw();
  const reloaded = createChunkWorld();
  chunk = reloaded.loadRaw(0, 0, raw);
  const restarted = new FluidAndWorkstationSystem(reloaded.world);
  restarted.restoreTimers(5000, fluids.serializeTimers());
  restarted.scanChunk(chunk);
  restarted.tick(5000);
  data = reloaded.world.getBlockEntity(3, 12, 4).data;
  assert.equal(data.brewTicks, 338);
  assert.equal(data.slots[1].blockId, BlockId.WATER_BOTTLE);

  for (let tick = 5001; tick <= 5168; tick++) restarted.tick(tick);
  data = reloaded.world.getBlockEntity(3, 12, 4).data;
  assert.equal(data.brewTicks, 2);
  assert.equal(data.slots[1].blockId, BlockId.WATER_BOTTLE);
  restarted.tick(5169);
  data = reloaded.world.getBlockEntity(3, 12, 4).data;
  assert.equal(data.brewTicks, 0);
  assert.equal(data.fuel, 19);
  assert.deepEqual(data.slots[0], { blockId: BlockId.AIR, count: 0 });
  assert.deepEqual(data.slots[1], { blockId: BlockId.AWKWARD_POTION, count: 1 });
  assert.deepEqual(data.slots[2], { blockId: BlockId.AWKWARD_POTION, count: 1 });
  assert.deepEqual(data.slots[4], { blockId: BlockId.AIR, count: 0 });
});

test('campfires advance by loaded steps and resume from persisted block entities', () => {
  const setup = createChunkWorld();
  let chunk = setup.loadChunk(0, 0);
  place(chunk, 4, 10, 4, BlockId.CAMPFIRE, 0);
  placeEntity(chunk, 4, 10, 4, {
    type: 'campfire',
    data: {
      items: [
        {
          inputId: BlockId.RAW_BEEF,
          outputId: BlockId.COOKED_BEEF,
          ticksLeft: 3,
        },
      ],
    },
  });
  const drops = [];
  const fluids = new FluidAndWorkstationSystem(setup.world, {
    callbacks: {
      onSpawnDrop: (x, y, z, blockId, count) => drops.push({ x, y, z, blockId, count }),
    },
  });
  fluids.restoreTimers(100);
  fluids.scanChunk(chunk);
  fluids.tick(100);
  fluids.tick(101);
  assert.equal(setup.world.getBlockEntity(4, 10, 4).data.items[0].ticksLeft, 1);
  assert.equal(drops.length, 0);

  setup.unloadChunk(0, 0);
  fluids.unregisterChunk(0, 0);
  fluids.tick(500);
  assert.equal(chunk.getBlockEntity(4, 10, 4).data.items[0].ticksLeft, 1);

  const reloaded = createChunkWorld();
  chunk = reloaded.loadRaw(0, 0, chunk.serializeRaw());
  const restarted = new FluidAndWorkstationSystem(reloaded.world, {
    callbacks: {
      onSpawnDrop: (x, y, z, blockId, count) => drops.push({ x, y, z, blockId, count }),
    },
  });
  restarted.restoreTimers(500, fluids.serializeTimers());
  restarted.scanChunk(chunk);
  restarted.tick(500);
  assert.equal(drops.length, 1);
  assert.equal(drops[0].blockId, BlockId.COOKED_BEEF);
  assert.equal(reloaded.world.getBlockEntity(4, 10, 4), undefined);
});
