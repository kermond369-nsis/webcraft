import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  createTestInput,
  createTestWorld,
  fillGround,
  loadGameModules,
  snapshotInventory,
  stepPlayer,
} from './player-helpers.mjs';

const { vite, modules } = await loadGameModules({
  PlayerController: '/src/player/PlayerController.ts',
  Inventory: '/src/player/Inventory.ts',
  ItemEntityManager: '/src/entities/ItemEntityManager.ts',
  Blocks: '/src/voxel/BlockRegistry.ts',
});
after(() => vite.close());

const { PlayerController } = modules.PlayerController;
const { Inventory } = modules.Inventory;
const { ItemEntityManager } = modules.ItemEntityManager;
const { BlockId } = modules.Blocks;

function setupAimedAtWall(blockId, meta = 0, overrides = {}) {
  const world = createTestWorld(BlockId, overrides);
  fillGround(world, BlockId, 55, -2, 2, -4, 2);
  world.setBlock(0, 57, -3, blockId, meta);
  const player = new PlayerController({ position: [0.5, 56, 0.5], yaw: 0, pitch: 0 });
  const inventory = new Inventory(false);
  const input = createTestInput();
  return { world, player, inventory, input };
}

test('survival mining a block calls onBlockDrops once and spawns no duplicate drops', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, -2, 2, -4, 2);
  world.setBlock(0, 65, -3, BlockId.DIRT, 0);
  const manager = new ItemEntityManager(null, undefined, { buildMeshes: false });
  world.onBlockDrops = (x, y, z, drops) => {
    for (const drop of drops) manager.spawnBlockDrop(drop.blockId, drop.count, [x, y, z], () => 0.5);
  };
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });
  const inventory = new Inventory(false);
  const input = createTestInput();

  input.leftDown = true;
  let swings = 0;
  world.onHandSwing = () => {
    swings += 1;
  };

  for (let i = 0; i < 40; i++) {
    player.update(0.05, input, inventory, world);
  }
  assert.equal(world.brokenBlocks.length, 1, 'dirt should break exactly once');
  assert.equal(world.getBlock(0, 65, -3), BlockId.AIR);
  assert.equal(manager.getCount(), 1);
  const dropEntity = manager.getAll()[0];
  assert.equal(dropEntity.itemId, BlockId.DIRT);
  assert.equal(dropEntity.count, 1);
  assert.equal(inventory.countItem(BlockId.DIRT), 0, 'drops should go to world entities, not directly into inventory');
  assert.ok(swings >= 1);

  dropEntity.x = 0.5;
  dropEntity.y = 64.4;
  dropEntity.z = 0.5;
  dropEntity.vx = 0;
  dropEntity.vy = 0;
  dropEntity.vz = 0;
  dropEntity.pickupDelayTicks = 0;
  manager.tick(0.05, world, { pos: [0.5, 64, 0.5], isDead: false, inventory });
  assert.equal(manager.getCount(), 0);
  assert.equal(inventory.countItem(BlockId.DIRT), 1);
});

test('survival mining without a drop callback adds drops directly when there is room', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.DIRT);
  world.onBlockDrops = undefined;
  input.leftDown = true;
  stepPlayer(player, input, world, inventory, 2.0);

  assert.equal(world.brokenBlocks.length, 1);
  assert.equal(world.getBlock(0, 57, -3), BlockId.AIR);
  assert.equal(inventory.countItem(BlockId.DIRT), 1);
});

test('survival mining fallback keeps a block intact when a full inventory cannot hold its drops', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.DIRT);
  world.onBlockDrops = undefined;
  for (let i = 0; i < inventory.size; i++) {
    inventory.setSlot(i, BlockId.COBBLESTONE, 64);
  }
  const before = snapshotInventory(inventory);
  input.leftDown = true;
  stepPlayer(player, input, world, inventory, 2.0);

  assert.equal(world.brokenBlocks.length, 0, 'block must not break and lose its drops');
  assert.equal(world.getBlock(0, 57, -3), BlockId.DIRT);
  assert.deepEqual(snapshotInventory(inventory), before);

  // Once a slot is free, the next mining step completes the break and adds the drop.
  inventory.setSlot(0, BlockId.AIR, 0);
  stepPlayer(player, input, world, inventory, 2.0);
  assert.equal(world.brokenBlocks.length, 1);
  assert.equal(world.getBlock(0, 57, -3), BlockId.AIR);
  assert.equal(inventory.countItem(BlockId.DIRT), 1);
});

test('creative mining breaks instantly and never produces survival drops', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.DIRT);
  player.setGameMode('creative');
  input.clickLeft();
  input.leftDown = true;
  player.update(0.05, input, inventory, world);
  assert.equal(world.brokenBlocks.length, 1);
  assert.equal(world.spawnedDrops.length, 0);
  assert.equal(world.getBlock(0, 57, -3), BlockId.AIR);
});

test('one successful survival placement consumes exactly one item and sets the block', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.STONE);
  world.spawnedDrops = [];
  inventory.setSlot(0, BlockId.COBBLESTONE, 3);
  inventory.selectHotbar(0);
  let swings = 0;
  world.onHandSwing = () => {
    swings += 1;
  };

  input.clickRight();
  player.update(0.05, input, inventory, world);

  assert.equal(world.placedBlocks.length, 1);
  assert.equal(world.getBlock(0, 57, -2), BlockId.COBBLESTONE);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 2);
  assert.equal(swings, 1);

  // A second discrete click places the next block farther from the wall: one item per block.
  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.placedBlocks.length, 2);
  assert.equal(world.getBlock(0, 57, -1), BlockId.COBBLESTONE);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 1);

  // A third click would place inside the player's own AABB, so nothing is consumed.
  const snapshot = snapshotInventory(inventory);
  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.deepEqual(snapshotInventory(inventory), snapshot);
  assert.equal(world.placedBlocks.length, 2);
});

test('failed placements never consume items; repeated clicks match successes one-to-one', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.STONE);
  const results = [true, false, true, true, false, true];
  let attempt = 0;
  world.onPlaceBlock = () => {
    const ok = results[attempt];
    attempt += 1;
    world.placedBlocks.push({ ok });
    return ok;
  };
  inventory.setSlot(0, BlockId.COBBLESTONE, 10);
  inventory.selectHotbar(0);

  for (let i = 0; i < results.length; i++) {
    input.clickRight();
    player.update(0.05, input, inventory, world);
  }
  const successes = results.filter(Boolean).length;
  assert.equal(attempt, results.length);
  assert.equal(world.placedBlocks.length, results.length);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 10 - successes);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE) + successes, 10);
});

test('creative placement does not consume hotbar items', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.STONE);
  player.setGameMode('creative');
  inventory.setSlot(0, BlockId.COBBLESTONE, 3);
  inventory.selectHotbar(0);
  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.getBlock(0, 57, -2), BlockId.COBBLESTONE);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 3);
});

test('slab inner-face merge upgrades the slab in place and consumes one slab', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, -2, 2, -4, 2);
  world.setBlock(0, 64, -3, BlockId.OAK_SLAB, 0);
  const player = new PlayerController({
    position: [0.5, 64, 0.5],
    yaw: 0,
    pitch: Math.atan2(-0.62, 3.0),
  });
  const inventory = new Inventory(false);
  inventory.setSlot(0, BlockId.OAK_SLAB, 5);
  inventory.selectHotbar(0);
  const input = createTestInput();

  input.clickRight();
  player.update(0.05, input, inventory, world);

  assert.equal(player.targetHit?.blockId, BlockId.OAK_SLAB);
  assert.deepEqual(player.targetHit?.blockPos, [0, 64, -3]);
  assert.equal(world.getBlock(0, 64, -3), BlockId.OAK_SLAB);
  assert.equal(world.getMeta(0, 64, -3), 2);
  assert.equal(world.placedBlocks.length, 1);
  assert.equal(world.placedBlocks[0].meta, 2);
  assert.equal(inventory.countItem(BlockId.OAK_SLAB), 4);
});

test('interactive blocks open on a normal right click and are bypassed while sneaking to place', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.CHEST);
  inventory.setSlot(0, BlockId.COBBLESTONE, 4);
  inventory.selectHotbar(0);

  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.interacted.length, 1);
  assert.equal(world.interacted[0].blockId, BlockId.CHEST);
  assert.equal(world.placedBlocks.length, 0);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 4);

  input.sneak = true;
  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.interacted.length, 1, 'sneaking must bypass block interaction');
  assert.equal(world.placedBlocks.length, 1);
  assert.equal(world.getBlock(0, 57, -2), BlockId.COBBLESTONE);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 3);
});

test('contextual item use on a block delegates once and preserves counts when the handler declines', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.COPPER_BLOCK);
  inventory.setSlot(0, BlockId.HONEYCOMB, 4);
  inventory.selectHotbar(0);
  world.onUseItemOnBlock = (x, y, z, itemId, targetBlockId, hit) => {
    world.usedOnBlock.push({ x, y, z, itemId, targetBlockId, hit });
    return false;
  };
  const before = snapshotInventory(inventory);

  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.usedOnBlock.length, 1);
  assert.equal(world.usedOnBlock[0].itemId, BlockId.HONEYCOMB);
  assert.equal(world.usedOnBlock[0].targetBlockId, BlockId.COPPER_BLOCK);
  assert.equal(world.placedBlocks.length, 0);
  assert.deepEqual(snapshotInventory(inventory), before);
});

test('using food in the air forwards onUseItem without consuming inside PlayerController', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, -2, 2, -2, 2);
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: Math.PI / 2 });
  const inventory = new Inventory(false);
  inventory.setSlot(0, BlockId.BREAD, 5);
  inventory.selectHotbar(0);
  const input = createTestInput();
  input.rightDown = true;
  input.clickRight();
  let swings = 0;
  world.onHandSwing = () => {
    swings += 1;
  };

  player.update(0.05, input, inventory, world);

  assert.equal(player.targetHit, null);
  assert.deepEqual(world.usedItems.at(-1), {
    itemId: BlockId.BREAD,
    rightClicked: true,
    rightDown: true,
  });
  assert.equal(inventory.countItem(BlockId.BREAD), 5);
  assert.equal(swings, 1);
});

test('spyglass right-click never triggers item-on-block or placement handlers', () => {
  const { world, player, inventory, input } = setupAimedAtWall(BlockId.CHEST);
  inventory.setSlot(0, BlockId.SPYGLASS, 1);
  inventory.selectHotbar(0);
  input.rightDown = true;
  input.clickRight();
  player.update(0.05, input, inventory, world);
  assert.equal(world.usedOnBlock.length, 0);
  assert.equal(world.usedItems.length, 0);
  assert.equal(world.interacted.length, 0);
  assert.equal(world.placedBlocks.length, 0);
  assert.equal(inventory.countItem(BlockId.SPYGLASS), 1);
});
