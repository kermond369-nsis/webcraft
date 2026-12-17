import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { TickScheduler } = await vite.ssrLoadModule('/src/core/TickScheduler.ts');
const { RedstoneEngine } = await vite.ssrLoadModule(
  '/src/systems/redstone/RedstoneEngine.ts',
);
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const {
  Dir6,
  DirH,
  getSignalPower,
  packComparatorMeta,
  packRepeaterMeta,
  packSolidPower,
} = await vite.ssrLoadModule('/src/systems/redstone/RedstoneBits.ts');

function key(x, y, z) {
  return `${x},${y},${z}`;
}

class TestWorld {
  constructor() {
    this.blocks = new Map();
    this.flushCount = 0;
    this.blockBatchCount = 0;
    this.metaBatchCount = 0;
    this.powerBatchCount = 0;
  }

  getBlock(x, y, z) {
    return this.blocks.get(key(x, y, z))?.blockId ?? BlockId.AIR;
  }

  getMeta(x, y, z) {
    return this.blocks.get(key(x, y, z))?.meta ?? 0;
  }

  getPower(x, y, z) {
    return this.blocks.get(key(x, y, z))?.power ?? 0;
  }

  getBlockEntity(x, y, z) {
    return this.blocks.get(key(x, y, z))?.entity;
  }

  setBlockEntity(x, y, z, entity) {
    const position = key(x, y, z);
    const current = this.blocks.get(position);
    if (!current) {
      if (entity !== null) {
        this.blocks.set(position, {
          blockId: BlockId.AIR,
          meta: 0,
          power: 0,
          entity,
        });
      }
      return;
    }
    if (entity === null) {
      delete current.entity;
    } else {
      current.entity = entity;
    }
  }

  setBlock(x, y, z, blockId, meta = 0) {
    const position = key(x, y, z);
    const previous = this.blocks.get(position);
    const entity =
      previous && previous.blockId === blockId ? previous.entity : undefined;
    this.blocks.set(position, {
      blockId,
      meta: meta & 0xff,
      power: previous?.power ?? 0,
      ...(entity !== undefined ? { entity } : {}),
    });
    return true;
  }

  setMeta(x, y, z, meta) {
    const position = key(x, y, z);
    const current = this.blocks.get(position);
    if (!current) {
      this.blocks.set(position, {
        blockId: BlockId.AIR,
        meta: meta & 0xff,
        power: 0,
      });
    } else {
      current.meta = meta & 0xff;
    }
    return true;
  }

  setPower(x, y, z, value) {
    const position = key(x, y, z);
    const current = this.blocks.get(position);
    if (!current) {
      this.blocks.set(position, {
        blockId: BlockId.AIR,
        meta: 0,
        power: value & 0xff,
      });
    } else {
      current.power = value & 0xff;
    }
  }

  setBlockBatched(x, y, z, blockId, meta = 0) {
    this.blockBatchCount++;
    return this.setBlock(x, y, z, blockId, meta);
  }

  setMetaBatched(x, y, z, meta) {
    this.metaBatchCount++;
    return this.setMeta(x, y, z, meta);
  }

  setPowerBatched(x, y, z, value) {
    this.powerBatchCount++;
    this.setPower(x, y, z, value);
  }

  flushDirtySubChunks() {
    this.flushCount++;
  }

  isLoaded() {
    return true;
  }
}

function createEngine() {
  const world = new TestWorld();
  const scheduler = new TickScheduler();
  const engine = new RedstoneEngine(world, scheduler);
  return { world, scheduler, engine };
}

function place(world, engine, x, y, z, blockId, meta = 0) {
  world.setBlock(x, y, z, blockId, meta);
  world.setPower(x, y, z, 0);
  engine.onBlockPlaced(x, y, z, blockId, meta);
}

function setSlots(world, engine, x, y, z, slots) {
  engine.setContainerSlots(x, y, z, slots);
}

function items(count) {
  return [{ blockId: BlockId.STONE, count }];
}

function countContainerItems(entity) {
  const slots = entity?.data?.slots;
  if (!Array.isArray(slots)) return 0;
  return slots.reduce(
    (total, slot) =>
      total +
      (slot && slot.blockId !== BlockId.AIR ? Math.max(0, slot.count) : 0),
    0,
  );
}

function filledStoneSlots(count, perSlot = 64) {
  return Array.from({ length: count }, () => ({
    blockId: BlockId.STONE,
    count: perSlot,
  }));
}

test('an unloaded button keeps its absolute release event across save and return', () => {
  const world = new TestWorld();
  const scheduler = new TickScheduler(100);
  const engine = new RedstoneEngine(world, scheduler);
  world.setBlock(-1, 10, 0, BlockId.STONE_BUTTON, 0);
  engine.onBlockInteracted(-1, 10, 0);
  const [event] = scheduler.serialize();
  assert.equal(event.targetTick, 120);
  const pressed = world.getMeta(-1, 10, 0);
  world.isChunkLoaded = cx => cx !== -1;
  for (let i = 0; i < 20; i++) engine.stepGameTick();
  assert.deepEqual(scheduler.serialize(), [event]);
  assert.equal(world.getMeta(-1, 10, 0), pressed);
  scheduler.deserialize(scheduler.serialize(), 120);
  engine.stepGameTick();
  world.isChunkLoaded = () => true;
  engine.scanChunk({ cx: -1, cz: 0, subChunks: [] });
  engine.stepGameTick();
  assert.equal(scheduler.size, 0);
  assert.equal(world.getMeta(-1, 10, 0), 0);
});

test('same-tick scheduled events follow target, priority, then insertion order', () => {
  const scheduler = new TickScheduler(20);
  scheduler.schedule(1, 10, 0, 2, 1, 1);
  scheduler.schedule(2, 10, 0, 2, 1, -1);
  scheduler.schedule(3, 10, 0, 2, 1, 0);
  scheduler.schedule(4, 10, 0, 2, 1, -3);
  scheduler.schedule(5, 10, 0, 2, 1, -1);
  scheduler.schedule(6, 10, 0, 1, 1, 99);

  scheduler.advanceTick();
  assert.deepEqual(
    scheduler.popDue().map((entry) => entry.x),
    [6],
  );
  scheduler.advanceTick();
  const ordered = scheduler.popDue();
  assert.deepEqual(
    ordered.map((entry) => [entry.x, entry.priority, entry.targetTick]),
    [
      [4, -3, 22],
      [2, -1, 22],
      [5, -1, 22],
      [3, 0, 22],
      [1, 1, 22],
    ],
  );
});

test('runInBatch routes solver writes through batched hooks and flushes each entry point', () => {
  const { world, engine } = createEngine();
  const beforePlace = world.flushCount;
  place(world, engine, 0, 10, 0, BlockId.REDSTONE_BLOCK);
  assert.equal(world.flushCount, beforePlace + 1);
  place(world, engine, 1, 10, 0, BlockId.REDSTONE_DUST);
  place(world, engine, 2, 10, 0, BlockId.REDSTONE_DUST);
  assert.ok(world.metaBatchCount > 0);
  assert.ok(world.powerBatchCount > 0);

  const beforeTick = world.flushCount;
  engine.stepGameTick();
  assert.equal(world.flushCount, beforeTick + 1);
});

test('comparator reads full and blocked container fullness with two-tick delay', () => {
  const { world, engine } = createEngine();
  place(world, engine, -1, 10, 0, BlockId.CHEST);
  setSlots(world, engine, -1, 10, 0, filledStoneSlots(27, 64));
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.EAST, false, false),
  );

  engine.stepGameTick();
  assert.equal(world.getPower(0, 10, 0), 0);
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 15);
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0x10);

  setSlots(world, engine, -1, 10, 0, []);
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 0);
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0);
});

test('comparator reads a container through one solid block', () => {
  const { world, engine } = createEngine();
  place(world, engine, -2, 10, 0, BlockId.CHEST);
  setSlots(world, engine, -2, 10, 0, filledStoneSlots(27, 64));
  place(world, engine, -1, 10, 0, BlockId.STONE);
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.EAST, false, false),
  );
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 15);
});

test('comparator subtracts side analog signal in subtract mode', () => {
  const { world, engine } = createEngine();

  place(world, engine, -1, 10, 0, BlockId.CHEST);
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.EAST, true, false),
  );

  place(world, engine, 0, 10, 2, BlockId.CHEST);
  place(
    world,
    engine,
    0,
    10,
    1,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.NORTH, false, false),
  );

  setSlots(world, engine, -1, 10, 0, filledStoneSlots(20, 64));
  setSlots(world, engine, 0, 10, 2, filledStoneSlots(4, 64));

  for (let tick = 0; tick < 4; tick++) engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 1)), 3);
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 8);
});

test('comparator reads lectern pages without being overridden by the page-turn pulse', () => {
  const { world, engine } = createEngine();
  place(world, engine, -1, 10, 0, BlockId.LECTERN);
  world.setBlockEntity(-1, 10, 0, {
    type: 'lectern',
    data: { hasBook: true, page: 2 },
  });
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.EAST, false, false),
  );
  engine.notifyContainerChanged(-1, 10, 0);
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 3);

  engine.pulseLectern(-1, 10, 0);
  assert.equal(world.getMeta(-1, 10, 0) & 0x08, 0x08);
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 3);
  engine.stepGameTick();
  assert.equal(world.getMeta(-1, 10, 0) & 0x08, 0);
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 3);
});

test('comparator ignores sub-15 power in a solid block but honors a full-strength signal', () => {
  const { world, engine } = createEngine();
  place(world, engine, -2, 10, 0, BlockId.CHEST);
  place(world, engine, -1, 10, 0, BlockId.STONE);
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.COMPARATOR,
    packComparatorMeta(DirH.EAST, false, false),
  );
  setSlots(world, engine, -2, 10, 0, filledStoneSlots(4, 64));
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 3);

  world.setPower(-1, 10, 0, packSolidPower(5, 0));
  engine.notifyContainerChanged(-2, 10, 0);
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 3);

  world.setPower(-1, 10, 0, packSolidPower(15, 0));
  engine.notifyContainerChanged(-2, 10, 0);
  engine.stepGameTick();
  engine.stepGameTick();
  assert.equal(getSignalPower(world.getPower(0, 10, 0)), 15);
});

test('hopper chain preserves every item across eight-tick transfers', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.CHEST);
  place(world, engine, 0, 11, 0, BlockId.HOPPER, Dir6.DOWN);
  place(world, engine, 0, 12, 0, BlockId.CHEST);
  setSlots(world, engine, 0, 12, 0, items(5));

  const total = () =>
    countContainerItems(world.getBlockEntity(0, 12, 0)) +
    countContainerItems(world.getBlockEntity(0, 11, 0)) +
    countContainerItems(world.getBlockEntity(0, 10, 0));

  assert.equal(total(), 5);
  for (let tick = 1; tick <= 41; tick++) {
    engine.stepGameTick();
    assert.equal(total(), 5, `item conservation failed at tick ${tick}`);
  }
  assert.equal(countContainerItems(world.getBlockEntity(0, 12, 0)), 0);
  assert.equal(countContainerItems(world.getBlockEntity(0, 11, 0)), 0);
  assert.equal(countContainerItems(world.getBlockEntity(0, 10, 0)), 5);
});

test('hopper pushes horizontally only toward its configured output', () => {
  const { world, engine } = createEngine();
  place(world, engine, 1, 10, 0, BlockId.CHEST);
  place(world, engine, -1, 10, 0, BlockId.CHEST);
  place(world, engine, 0, 10, 0, BlockId.HOPPER, Dir6.EAST);
  setSlots(world, engine, 0, 10, 0, items(1));

  engine.stepGameTick();
  assert.equal(countContainerItems(world.getBlockEntity(1, 10, 0)), 1);
  assert.equal(countContainerItems(world.getBlockEntity(-1, 10, 0)), 0);
  assert.equal(countContainerItems(world.getBlockEntity(0, 10, 0)), 0);
});

test('a full hopper destination leaves the source stack intact', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.CHEST);
  place(world, engine, 0, 11, 0, BlockId.HOPPER, Dir6.DOWN);
  setSlots(world, engine, 0, 10, 0, filledStoneSlots(27, 64));
  setSlots(world, engine, 0, 11, 0, items(1));

  const total = () =>
    countContainerItems(world.getBlockEntity(0, 10, 0)) +
    countContainerItems(world.getBlockEntity(0, 11, 0));

  assert.equal(total(), 1729);
  engine.stepGameTick();
  assert.equal(total(), 1729);
  assert.equal(countContainerItems(world.getBlockEntity(0, 11, 0)), 1);
});

test('a redstone-locked hopper freezes its transfer cooldown without losing items', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.CHEST);
  place(world, engine, 0, 11, 0, BlockId.HOPPER, Dir6.DOWN);
  place(world, engine, 0, 12, 0, BlockId.CHEST);
  setSlots(world, engine, 0, 12, 0, items(4));

  const total = () =>
    countContainerItems(world.getBlockEntity(0, 12, 0)) +
    countContainerItems(world.getBlockEntity(0, 11, 0)) +
    countContainerItems(world.getBlockEntity(0, 10, 0));

  engine.stepGameTick();
  assert.equal(countContainerItems(world.getBlockEntity(0, 11, 0)), 1);
  assert.equal(world.getBlockEntity(0, 11, 0).data.cooldown, 8);

  place(world, engine, 1, 11, 0, BlockId.REDSTONE_BLOCK);
  assert.equal(world.getMeta(0, 11, 0) & 0x08, 0x08);
  for (let tick = 0; tick < 20; tick++) {
    engine.stepGameTick();
    assert.equal(total(), 4);
  }
  assert.equal(world.getBlockEntity(0, 11, 0).data.cooldown, 8);

  world.setBlock(1, 11, 0, BlockId.AIR, 0);
  world.setPower(1, 11, 0, 0);
  engine.onBlockBroken(1, 11, 0, BlockId.REDSTONE_BLOCK, 0);
  assert.equal(world.getMeta(0, 11, 0) & 0x08, 0);

  for (let tick = 1; tick <= 7; tick++) {
    engine.stepGameTick();
    assert.equal(total(), 4);
    assert.equal(countContainerItems(world.getBlockEntity(0, 10, 0)), 0);
  }
  engine.stepGameTick();
  assert.equal(countContainerItems(world.getBlockEntity(0, 10, 0)), 1);
  assert.equal(total(), 4);
});

test('side hopper routes empty glass bottles into a brewing stand bottle slot', () => {
  const { world, engine } = createEngine();
  place(world, engine, 1, 10, 0, BlockId.BREWING_STAND);
  place(world, engine, 0, 10, 0, BlockId.HOPPER, Dir6.EAST);
  setSlots(world, engine, 0, 10, 0, [{ blockId: BlockId.GLASS_BOTTLE, count: 1 }]);

  engine.stepGameTick();
  const brewing = world.getBlockEntity(1, 10, 0);
  assert.equal(brewing.data.slots[1].blockId, BlockId.GLASS_BOTTLE);
  assert.equal(brewing.data.slots[1].count, 1);
  assert.equal(countContainerItems(world.getBlockEntity(0, 10, 0)), 0);
});

test('repeater keeps exact two-tick delay and preserves a short input pulse', () => {
  const { world, scheduler, engine } = createEngine();
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.REPEATER,
    packRepeaterMeta(DirH.EAST, 0, false, false),
  );
  place(world, engine, -1, 10, 0, BlockId.REDSTONE_BLOCK);
  const scheduled = scheduler.serialize();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].priority, -1);
  assert.equal(scheduled[0].targetTick, 2);

  engine.stepGameTick();
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0);
  world.setBlock(-1, 10, 0, BlockId.AIR, 0);
  world.setPower(-1, 10, 0, 0);
  engine.onBlockBroken(-1, 10, 0, BlockId.REDSTONE_BLOCK, 0);
  engine.stepGameTick();
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0x10);
  assert.equal(world.getPower(0, 10, 0), 15);

  engine.stepGameTick();
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0x10);
  engine.stepGameTick();
  assert.equal(world.getMeta(0, 10, 0) & 0x10, 0);
  assert.equal(world.getPower(0, 10, 0), 0);
});

test('a repeater feeding another diode uses the diode-priority tier', () => {
  const { world, scheduler, engine } = createEngine();
  place(
    world,
    engine,
    0,
    10,
    0,
    BlockId.REPEATER,
    packRepeaterMeta(DirH.EAST, 0, false, false),
  );
  place(
    world,
    engine,
    1,
    10,
    0,
    BlockId.REPEATER,
    packRepeaterMeta(DirH.EAST, 0, false, false),
  );
  place(world, engine, -1, 10, 0, BlockId.REDSTONE_BLOCK);

  const scheduled = scheduler.serialize();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].priority, -3);
  assert.equal(scheduled[0].targetTick, 2);
});

test('removing a dust power source clears attenuation with no ghost signal', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.REDSTONE_BLOCK);
  place(world, engine, 1, 10, 0, BlockId.REDSTONE_DUST);
  place(world, engine, 2, 10, 0, BlockId.REDSTONE_DUST);
  assert.equal(getSignalPower(world.getPower(1, 10, 0)), 15);
  assert.equal(getSignalPower(world.getPower(2, 10, 0)), 14);

  world.setBlock(0, 10, 0, BlockId.AIR, 0);
  world.setPower(0, 10, 0, 0);
  engine.onBlockBroken(0, 10, 0, BlockId.REDSTONE_BLOCK, 0);
  assert.equal(getSignalPower(world.getPower(1, 10, 0)), 0);
  assert.equal(getSignalPower(world.getPower(2, 10, 0)), 0);
});

test('external strong power overrides participate in network solves and clear cleanly', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.STONE);
  engine.setExternalStrongPower(0, 10, 0, 7);
  assert.equal((world.getPower(0, 10, 0) >> 4) & 0x0f, 7);

  engine.setExternalStrongPower(0, 10, 0, 0);
  assert.equal(world.getPower(0, 10, 0), 0);
});

function buildPistonLine(world, engine, length) {
  place(world, engine, 0, 10, 0, BlockId.PISTON, Dir6.EAST);
  for (let x = 1; x <= length; x++) {
    place(world, engine, x, 10, 0, BlockId.STONE);
  }
}

test('piston moves exactly twelve blocks and rejects thirteen', () => {
  {
    const { world, engine } = createEngine();
    buildPistonLine(world, engine, 12);
    place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);

    assert.equal(world.getBlock(1, 10, 0), BlockId.PISTON_HEAD);
    for (let x = 2; x <= 13; x++) {
      assert.equal(world.getBlock(x, 10, 0), BlockId.STONE, `missing moved block ${x}`);
    }
    assert.equal(world.getMeta(0, 10, 0) & 0x08, 0x08);
  }

  {
    const { world, engine } = createEngine();
    buildPistonLine(world, engine, 13);
    place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);

    assert.equal(world.getBlock(1, 10, 0), BlockId.STONE);
    assert.equal(world.getMeta(0, 10, 0) & 0x08, 0);
    assert.equal(world.getBlock(14, 10, 0), BlockId.AIR);
  }
});

test('slime branches count toward the twelve-block piston limit', () => {
  const build = (withExtraBranch) => {
    const { world, engine } = createEngine();
    place(world, engine, 0, 10, 0, BlockId.STICKY_PISTON, Dir6.EAST);
    place(world, engine, 1, 10, 0, BlockId.SLIME_BLOCK);
    for (let x = 2; x <= 10; x++) {
      place(world, engine, x, 10, 0, BlockId.STONE);
    }
    place(world, engine, 1, 11, 0, BlockId.STONE);
    place(world, engine, 1, 9, 0, BlockId.STONE);
    if (withExtraBranch) {
      place(world, engine, 1, 10, -1, BlockId.STONE);
    }
    place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);
    return world;
  };

  const twelve = build(false);
  assert.equal(twelve.getBlock(1, 10, 0), BlockId.PISTON_HEAD);
  assert.equal(twelve.getBlock(2, 11, 0), BlockId.STONE);
  assert.equal(twelve.getBlock(2, 9, 0), BlockId.STONE);
  assert.equal(twelve.getBlock(11, 10, 0), BlockId.STONE);

  const thirteen = build(true);
  assert.equal(thirteen.getBlock(1, 10, 0), BlockId.SLIME_BLOCK);
  assert.equal(thirteen.getMeta(0, 10, 0) & 0x08, 0);
  assert.equal(thirteen.getBlock(1, 10, -1), BlockId.STONE);
});

test('sticky piston moves slime branches and honey branches separately', () => {
  {
    const { world, engine } = createEngine();
    place(world, engine, 0, 10, 0, BlockId.STICKY_PISTON, Dir6.EAST);
    place(world, engine, 1, 10, 0, BlockId.SLIME_BLOCK);
    place(world, engine, 2, 10, 0, BlockId.STONE);
    place(world, engine, 1, 11, 0, BlockId.HONEY_BLOCK);
    place(world, engine, 1, 12, 0, BlockId.STONE);

    place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);
    assert.equal(world.getBlock(1, 10, 0), BlockId.PISTON_HEAD);
    assert.equal(world.getBlock(2, 10, 0), BlockId.SLIME_BLOCK);
    assert.equal(world.getBlock(3, 10, 0), BlockId.STONE);
    assert.equal(world.getBlock(1, 11, 0), BlockId.HONEY_BLOCK);
    assert.equal(world.getBlock(1, 12, 0), BlockId.STONE);
  }

  {
    const { world, engine } = createEngine();
    place(world, engine, 0, 10, 0, BlockId.STICKY_PISTON, Dir6.EAST);
    place(world, engine, 1, 10, 0, BlockId.HONEY_BLOCK);
    place(world, engine, 2, 10, 0, BlockId.STONE);
    place(world, engine, 1, 11, 0, BlockId.STONE);
    place(world, engine, 1, 9, 0, BlockId.SLIME_BLOCK);

    place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);
    assert.equal(world.getBlock(2, 10, 0), BlockId.HONEY_BLOCK);
    assert.equal(world.getBlock(3, 10, 0), BlockId.STONE);
    assert.equal(world.getBlock(2, 11, 0), BlockId.STONE);
    assert.equal(world.getBlock(1, 9, 0), BlockId.SLIME_BLOCK);
  }
});

test('sticky piston retracts and pulls its attached slime structure back', () => {
  const { world, engine } = createEngine();
  place(world, engine, 0, 10, 0, BlockId.STICKY_PISTON, Dir6.EAST);
  place(world, engine, 1, 10, 0, BlockId.SLIME_BLOCK);
  place(world, engine, 2, 10, 0, BlockId.STONE);

  place(world, engine, 0, 9, 0, BlockId.REDSTONE_BLOCK);
  assert.equal(world.getBlock(2, 10, 0), BlockId.SLIME_BLOCK);
  assert.equal(world.getBlock(3, 10, 0), BlockId.STONE);
  engine.stepGameTick();
  engine.stepGameTick();
  engine.stepGameTick();

  world.setBlock(0, 9, 0, BlockId.AIR, 0);
  world.setPower(0, 9, 0, 0);
  engine.onBlockBroken(0, 9, 0, BlockId.REDSTONE_BLOCK, 0);
  engine.stepGameTick();
  engine.stepGameTick();

  assert.equal(world.getBlock(1, 10, 0), BlockId.SLIME_BLOCK);
  assert.equal(world.getBlock(2, 10, 0), BlockId.STONE);
  assert.equal(world.getBlock(3, 10, 0), BlockId.AIR);
  assert.equal(world.getMeta(0, 10, 0) & 0x08, 0);
});
