import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  assertTotalsEqual,
  createTestWorld,
  loadGameModules,
  mergeTotals,
  snapshotInventory,
  totalsFromEntries,
  totalsFromSlots,
} from './player-helpers.mjs';

const { vite, modules } = await loadGameModules({
  Inventory: '/src/player/Inventory.ts',
  Crafting: '/src/systems/crafting/CraftingSystem.ts',
  ItemEntityManager: '/src/entities/ItemEntityManager.ts',
  Blocks: '/src/voxel/BlockRegistry.ts',
});
after(() => vite.close());

const { Inventory, INVENTORY_SIZE, HOTBAR_SIZE, BACKPACK_SIZE, ARMOR_SIZE } = modules.Inventory;
const {
  CRAFTING_RECIPES,
  craftRecipe,
  getRecipeById,
  maxCraftable,
  canCraft,
  consumeIngredients,
  getAcceptedBlockIds,
} = modules.Crafting;
const { ItemEntityManager } = modules.ItemEntityManager;
const { BlockId, getMaxStackSize } = modules.Blocks;

function inventoryTotals(inventory) {
  return mergeTotals(
    totalsFromSlots(inventory.getSlots()),
    totalsFromSlots(inventory.getArmorSlots()),
  );
}

function fillFullInventory(inventory, fillerId = BlockId.COBBLESTONE) {
  for (let i = 0; i < INVENTORY_SIZE; i++) {
    inventory.setSlot(i, fillerId, getMaxStackSize(fillerId));
  }
}

function groundTotals(manager) {
  const totals = new Map();
  for (const entity of manager.getAll()) {
    totals.set(entity.itemId, (totals.get(entity.itemId) ?? 0) + entity.count);
  }
  return totals;
}

test('inventory layout constants preserve 36 slots and 4 armor slots', () => {
  assert.equal(HOTBAR_SIZE, 9);
  assert.equal(BACKPACK_SIZE, 27);
  assert.equal(INVENTORY_SIZE, 36);
  assert.equal(ARMOR_SIZE, 4);
  const inventory = new Inventory();
  assert.equal(inventory.size, 36);
  assert.equal(inventory.getSlots().length, 36);
  assert.equal(inventory.getArmorSlots().length, 4);
});

test('a new world starts with an empty inventory and clear empties a used one', () => {
  const inventory = new Inventory();
  assert.equal(inventoryTotals(inventory).size, 0);
  inventory.setSlot(0, BlockId.TORCH, 16);
  inventory.setSlot(20, BlockId.BREAD, 4);
  inventory.selectHotbar(3);
  inventory.clear();
  assert.equal(inventoryTotals(inventory).size, 0);
  assert.equal(inventory.selectedHotbarIndex, 0);
});

test('full inventory rejects addItem without clobbering existing stacks', () => {
  const inventory = new Inventory();
  fillFullInventory(inventory, BlockId.COBBLESTONE);
  const before = snapshotInventory(inventory);
  const beforeTotals = inventoryTotals(inventory);

  assert.equal(inventory.canAccept(BlockId.COBBLESTONE, 1), false);
  assert.equal(inventory.canAccept(BlockId.DIRT, 1), false);
  assert.equal(inventory.addItem(BlockId.COBBLESTONE, 5), 0);
  assert.equal(inventory.addItem(BlockId.DIRT, 1), 0);
  assert.deepEqual(snapshotInventory(inventory), before);
  assertTotalsEqual(inventoryTotals(inventory), beforeTotals);
});

test('partial addItem reports exactly what fit; canAccept mirrors remaining capacity', () => {
  const inventory = new Inventory();
  fillFullInventory(inventory, BlockId.DIRT);
  inventory.setSlot(17, BlockId.COBBLESTONE, 60);
  const before = inventoryTotals(inventory);

  assert.equal(inventory.canAccept(BlockId.COBBLESTONE, 4), true);
  assert.equal(inventory.canAccept(BlockId.COBBLESTONE, 5), false);
  assert.equal(inventory.canAccept(BlockId.STONE, 1), false);

  const added = inventory.addItem(BlockId.COBBLESTONE, 10);
  assert.equal(added, 4);
  assert.equal(inventory.getSlot(17).count, 64);
  const after = inventoryTotals(inventory);
  const expected = new Map(before);
  expected.set(BlockId.COBBLESTONE, before.get(BlockId.COBBLESTONE) + added);
  assertTotalsEqual(after, expected);

  inventory.setSlot(0, BlockId.AIR, 0);
  assert.equal(inventory.canAccept(BlockId.STONE, 1), true);
  assert.equal(inventory.canAccept(BlockId.STONE, 64), true);
  assert.equal(inventory.addItem(BlockId.STONE, 70), 64);
  assert.equal(inventory.canAccept(BlockId.STONE, 1), false);
});

test('slot moves, merges, swaps, quick moves and consuming preserve item counts', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.COBBLESTONE, 50);
  inventory.setSlot(1, BlockId.COBBLESTONE, 20);
  inventory.setSlot(9, BlockId.COBBLESTONE, 60);
  inventory.setSlot(2, BlockId.DIRT, 60);
  inventory.setSlot(10, BlockId.DIRT, 10);
  const before = inventoryTotals(inventory);

  inventory.moveOrMergeSlots(0, 1);
  assert.equal(inventory.getSlot(0).count, 6);
  assert.equal(inventory.getSlot(1).count, 64);
  assertTotalsEqual(inventoryTotals(inventory), before);

  inventory.moveOrMergeSlots(2, 10);
  assert.equal(inventory.getSlot(2).blockId, BlockId.DIRT);
  assert.equal(inventory.getSlot(2).count, 6);
  assert.equal(inventory.getSlot(10).blockId, BlockId.DIRT);
  assert.equal(inventory.getSlot(10).count, 64);
  assertTotalsEqual(inventoryTotals(inventory), before);

  inventory.swapSlots(1, 5);
  assert.equal(inventory.getSlot(5).count, 64);
  assertTotalsEqual(inventoryTotals(inventory), before);

  // Shift-click merges 4 from hotbar slot 0 into backpack slot 9 (60 -> 64) and moves 2 into slot 11.
  assert.equal(inventory.quickMoveSlot(0), true);
  assert.equal(inventory.getSlot(0).blockId, BlockId.AIR);
  assert.equal(inventory.getSlot(9).count, 64);
  assert.equal(inventory.getSlot(11).blockId, BlockId.COBBLESTONE);
  assert.equal(inventory.getSlot(11).count, 2);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 2 + 64 + 64);
  assertTotalsEqual(inventoryTotals(inventory), before);

  inventory.selectHotbar(2);
  const removed = inventory.consumeFromSelected(3);
  assert.deepEqual(removed, { blockId: BlockId.DIRT, count: 3 });
  assert.equal(inventory.getSlot(2).count, 3);
  assert.equal(inventory.consumeSelected(2), true);
  assert.equal(inventory.getSlot(2).count, 1);
  assert.equal(inventory.consumeSelected(4), false);
  assert.equal(inventory.getSlot(2).count, 1);
  assert.equal(inventory.consumeSelected(0), true);
  assert.equal(inventory.getSlot(2).count, 1);

  const expected = new Map(before);
  expected.set(BlockId.DIRT, before.get(BlockId.DIRT) - 5);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('quickMoveSlot does not delete items when the destination is full', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.DIRT, 10);
  for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) {
    inventory.setSlot(i, BlockId.COBBLESTONE, 64);
  }
  const before = snapshotInventory(inventory);
  assert.equal(inventory.quickMoveSlot(0), false);
  assert.deepEqual(snapshotInventory(inventory), before);
});

test('armor equip, swap, unequip and full-bag unequip preserve totals', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.IRON_CHESTPLATE, 1);
  inventory.setSlot(1, BlockId.DIAMOND_CHESTPLATE, 1);
  let before = inventoryTotals(inventory);

  assert.equal(inventory.tryEquipArmorFromSlot(0), true);
  assert.equal(inventory.getArmorSlot(1).blockId, BlockId.IRON_CHESTPLATE);
  assert.equal(inventory.getSlot(0).blockId, BlockId.AIR);
  assertTotalsEqual(inventoryTotals(inventory), before);

  assert.equal(inventory.swapArmorWithSlot(1, 1), true);
  assert.equal(inventory.getArmorSlot(1).blockId, BlockId.DIAMOND_CHESTPLATE);
  assert.equal(inventory.getSlot(1).blockId, BlockId.IRON_CHESTPLATE);
  assertTotalsEqual(inventoryTotals(inventory), before);

  assert.equal(inventory.swapArmorWithSlot(1, 5), true);
  assert.equal(inventory.getArmorSlot(1).blockId, BlockId.AIR);
  assert.equal(inventory.getSlot(5).blockId, BlockId.DIAMOND_CHESTPLATE);
  assertTotalsEqual(inventoryTotals(inventory), before);
});

test('drainAllSlotsAndArmor returns every item exactly once and clears inventory', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.COBBLESTONE, 64);
  inventory.setSlot(8, BlockId.IRON_PICKAXE, 1);
  inventory.setSlot(17, BlockId.OAK_PLANKS, 63);
  inventory.setSlot(35, BlockId.DIAMOND, 7);
  assert.equal(inventory.setArmorSlot(0, { blockId: BlockId.IRON_HELMET, count: 1 }), true);
  assert.equal(inventory.setArmorSlot(3, { blockId: BlockId.LEATHER_BOOTS, count: 1 }), true);
  const before = inventoryTotals(inventory);

  const drained = inventory.drainAllSlotsAndArmor();

  assertTotalsEqual(totalsFromEntries(drained), before);
  assert.equal(inventory.getSlots().every((slot) => slot.blockId === BlockId.AIR && slot.count === 0), true);
  assert.equal(inventory.getArmorSlots().every((slot) => slot.blockId === BlockId.AIR && slot.count === 0), true);
  assert.deepEqual(inventory.drainAllSlotsAndArmor(), []);
});

test('block drops at zero pickup delay are picked up without loss', () => {
  const inventory = new Inventory();
  const manager = new ItemEntityManager(null, undefined, { buildMeshes: false });
  const world = createTestWorld(BlockId);
  manager.spawnItem(BlockId.COBBLESTONE, 10, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  let picked = 0;
  manager.tick(0.05, world, {
    pos: [0.5, 64, 0.5],
    isDead: false,
    inventory,
    onPickup: (_id, count) => {
      picked += count;
    },
  });
  assert.equal(picked, 10);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 10);
  assert.equal(manager.getCount(), 0);
});

test('pickup into a nearly full inventory adds only what fits and leaves the rest on the ground', () => {
  const inventory = new Inventory();
  for (let i = 0; i < INVENTORY_SIZE; i++) {
    inventory.setSlot(i, BlockId.DIRT, 64);
  }
  // Free cobblestone capacity of exactly 4 inside the last slot.
  inventory.setSlot(35, BlockId.COBBLESTONE, 60);
  const manager = new ItemEntityManager(null, undefined, { buildMeshes: false });
  const world = createTestWorld(BlockId);
  manager.spawnItem(BlockId.COBBLESTONE, 10, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  const pickups = [];
  const ctx = {
    pos: [0.5, 64, 0.5],
    isDead: false,
    inventory,
    onPickup: (_id, count) => pickups.push(count),
  };
  const startingTotal = 10 + inventory.countItem(BlockId.COBBLESTONE);

  manager.tick(0.05, world, ctx);
  assert.deepEqual(pickups, [4]);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 64);
  assert.equal(groundTotals(manager).get(BlockId.COBBLESTONE), 6);
  const entities = manager.getAll();
  assert.equal(entities.length, 1);
  assert.equal(entities[0].count, 6);

  // Still full: the remaining 6 stay untouched on the ground.
  entities[0].x = 0.5;
  entities[0].y = 64.5;
  entities[0].z = 0.5;
  manager.tick(0.05, world, ctx);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 64);
  assert.equal(groundTotals(manager).get(BlockId.COBBLESTONE), 6);
  assert.equal(startingTotal, inventory.countItem(BlockId.COBBLESTONE) + groundTotals(manager).get(BlockId.COBBLESTONE));

  // Freeing one slot lets the remainder be collected, completing conservation.
  inventory.setSlot(0, BlockId.AIR, 0);
  entities[0].x = 0.5;
  entities[0].y = 64.5;
  entities[0].z = 0.5;
  manager.tick(0.05, world, ctx);
  assert.deepEqual(pickups, [4, 6]);
  assert.equal(inventory.countItem(BlockId.COBBLESTONE), 70);
  assert.equal(manager.getCount(), 0);
  assert.equal(startingTotal, inventory.countItem(BlockId.COBBLESTONE));
});

test('death scatter drains into ground entities and can be fully recovered after respawn', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.COBBLESTONE, 64);
  inventory.setSlot(1, BlockId.OAK_LOG, 23);
  inventory.setSlot(7, BlockId.IRON_PICKAXE, 1);
  inventory.setSlot(19, BlockId.REDSTONE_DUST, 45);
  assert.equal(inventory.setArmorSlot(1, { blockId: BlockId.IRON_CHESTPLATE, count: 1 }), true);
  assert.equal(inventory.setArmorSlot(3, { blockId: BlockId.LEATHER_BOOTS, count: 1 }), true);
  const before = inventoryTotals(inventory);

  const drained = inventory.drainAllSlotsAndArmor();
  const manager = new ItemEntityManager(null, undefined, { buildMeshes: false });
  let seed = 0.123456;
  const rng = () => {
    seed = (seed * 9301 + 0.49297) % 1;
    return seed;
  };
  manager.spawnDeathDrops(drained, [0.5, 64, 0.5], rng);
  const world = createTestWorld(BlockId);
  assertTotalsEqual(groundTotals(manager), before);

  // While dead, nearby drops are neither attracted nor collected.
  for (const entity of manager.getAll()) {
    entity.x = 0.5;
    entity.y = 64.72;
    entity.z = 0.5;
    entity.vx = 0;
    entity.vy = 0;
    entity.vz = 0;
    entity.pickupDelayTicks = 0;
  }
  const deadCtx = { pos: [0.5, 64, 0.5], isDead: true, inventory };
  manager.tick(0.05, world, deadCtx);
  assertTotalsEqual(inventoryTotals(inventory), new Map());
  assertTotalsEqual(groundTotals(manager), before);

  // After respawn, resetting drop positions to the respawn point recovers everything.
  for (const entity of manager.getAll()) {
    entity.x = 0.5;
    entity.y = 64.72;
    entity.z = 0.5;
    entity.vx = 0;
    entity.vy = 0;
    entity.vz = 0;
  }
  const aliveCtx = { pos: [0.5, 64, 0.5], isDead: false, inventory };
  manager.tick(0.05, world, aliveCtx);
  assert.equal(manager.getCount(), 0, 'all death drops should be collected');
  assertTotalsEqual(inventoryTotals(inventory), before);
});

test('crafting into a full inventory never consumes ingredients when the output cannot fit', () => {
  const inventory = new Inventory();
  fillFullInventory(inventory, BlockId.COBBLESTONE);
  inventory.setSlot(35, BlockId.OAK_LOG, 2);
  const before = snapshotInventory(inventory);

  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 1), 0);
  assert.deepEqual(snapshotInventory(inventory), before);

  // A single log frees its own slot, so crafting can proceed and stays conserved.
  inventory.setSlot(35, BlockId.OAK_LOG, 1);
  const beforeTotals = inventoryTotals(inventory);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 1), 1);
  assert.equal(inventory.countItem(BlockId.OAK_LOG), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 4);
  const expected = new Map(beforeTotals);
  expected.set(BlockId.OAK_LOG, beforeTotals.get(BlockId.OAK_LOG) - 1);
  expected.set(BlockId.OAK_PLANKS, 4);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('max-stack-1 tool crafting requires and reserves real empty slots', () => {
  const inventory = new Inventory();
  fillFullInventory(inventory, BlockId.COBBLESTONE);
  inventory.setSlot(34, BlockId.IRON_INGOT, 4);
  inventory.setSlot(35, BlockId.STICK, 3);
  const before = snapshotInventory(inventory);

  // Consumes 3 iron + 2 sticks but frees no slot; pickaxe has maxStack 1 and cannot fit.
  assert.equal(craftRecipe(inventory, 'craft_iron_pickaxe', 1), 0);
  assert.deepEqual(snapshotInventory(inventory), before);

  // Exactly 3 iron frees the iron slot; the pickaxe then occupies it.
  inventory.setSlot(34, BlockId.IRON_INGOT, 3);
  const beforeTotals = inventoryTotals(inventory);
  assert.equal(craftRecipe(inventory, 'craft_iron_pickaxe', 1), 1);
  assert.equal(inventory.countItem(BlockId.IRON_INGOT), 0);
  assert.equal(inventory.countItem(BlockId.STICK), 1);
  assert.equal(inventory.countItem(BlockId.IRON_PICKAXE), 1);
  const expected = new Map(beforeTotals);
  expected.set(BlockId.IRON_INGOT, 0);
  expected.set(BlockId.STICK, 1);
  expected.set(BlockId.IRON_PICKAXE, 1);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('batch crafting respects maxCraftable and conserves all inputs and outputs', () => {
  const inventory = new Inventory();
  inventory.addItem(BlockId.OAK_LOG, 10);
  assert.equal(maxCraftable(inventory.getSlots(), getRecipeById('craft_oak_planks')), 10);
  assert.equal(canCraft(inventory.getSlots(), getRecipeById('craft_oak_planks')), true);

  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 100), 10);
  assert.equal(inventory.countItem(BlockId.OAK_LOG), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 40);
  assert.equal(canCraft(inventory.getSlots(), getRecipeById('craft_oak_planks')), false);

  const after = snapshotInventory(inventory);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 1), 0);
  assert.deepEqual(snapshotInventory(inventory), after);
});

test('large batch is rejected atomically when the batch cannot fit, then succeeds once space exists', () => {
  const inventory = new Inventory();
  fillFullInventory(inventory, BlockId.COBBLESTONE);
  inventory.setSlot(0, BlockId.OAK_LOG, 64);
  const before = snapshotInventory(inventory);

  // 64 logs -> 256 planks needs 4 freed slots, but only the fully consumed log slot would free up.
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 64), 0);
  assert.deepEqual(snapshotInventory(inventory), before);

  // Free three more slots (counted as deliberate removal from the test system).
  for (const index of [1, 2, 3]) inventory.setSlot(index, BlockId.AIR, 0);
  const beforeTotals = inventoryTotals(inventory);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 64), 64);
  assert.equal(inventory.countItem(BlockId.OAK_LOG), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 256);
  const expected = new Map(beforeTotals);
  expected.set(BlockId.OAK_LOG, 0);
  expected.set(BlockId.OAK_PLANKS, 256);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('large batch selects the maximum fitting count when feasibility is non-monotone', () => {
  const inventory = new Inventory();
  for (let i = 0; i < INVENTORY_SIZE; i++) {
    inventory.setSlot(i, BlockId.COBBLESTONE, 64);
  }
  // Two free slots plus three full stacks of planks: 192 planks -> max 96 crafts by ingredients.
  inventory.setSlot(2, BlockId.AIR, 0);
  inventory.setSlot(3, BlockId.AIR, 0);
  inventory.setSlot(9, BlockId.OAK_PLANKS, 64);
  inventory.setSlot(10, BlockId.OAK_PLANKS, 64);
  inventory.setSlot(11, BlockId.OAK_PLANKS, 64);
  const before = inventoryTotals(inventory);

  // 64 crafts consume exactly two plank stacks (freeing 2 slots) and yield 256 sticks = 4 stacks,
  // which fits into the two empty slots + two freed slots. 63 crafts free only one slot and need four.
  const actual = craftRecipe(inventory, 'craft_sticks_oak', 96);
  assert.equal(actual, 64);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 64);
  assert.equal(inventory.countItem(BlockId.STICK), 256);
  const expected = new Map(before);
  expected.set(BlockId.OAK_PLANKS, 64);
  expected.set(BlockId.STICK, 256);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('mixed-variant ingredients deduct the right concrete items across hotbar and backpack', () => {
  const inventory = new Inventory();
  inventory.setSlot(0, BlockId.OAK_PLANKS, 3);
  inventory.setSlot(10, BlockId.BIRCH_PLANKS, 7);
  inventory.setSlot(20, BlockId.SPRUCE_PLANKS, 5);
  const beforeTotals = inventoryTotals(inventory);

  assert.equal(craftRecipe(inventory, 'craft_sticks_oak', 7), 7);
  assert.equal(inventory.countItem(BlockId.STICK), 28);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 1);
  assert.equal(inventory.countItem(BlockId.BIRCH_PLANKS), 0);
  assert.equal(inventory.countItem(BlockId.SPRUCE_PLANKS), 0);

  const expected = new Map(beforeTotals);
  expected.set(BlockId.OAK_PLANKS, 1);
  expected.set(BlockId.BIRCH_PLANKS, 0);
  expected.set(BlockId.SPRUCE_PLANKS, 0);
  expected.set(BlockId.STICK, 28);
  assertTotalsEqual(inventoryTotals(inventory), expected);

  const after = snapshotInventory(inventory);
  assert.equal(craftRecipe(inventory, 'craft_sticks_oak', 1), 0);
  assert.deepEqual(snapshotInventory(inventory), after);
});

test('repeated crafting clicks conserve items and stop cleanly when ingredients run out', () => {
  const inventory = new Inventory();
  inventory.addItem(BlockId.OAK_LOG, 3);
  const beforeTotals = inventoryTotals(inventory);
  let crafted = 0;
  let successes = 0;
  for (let click = 0; click < 12; click++) {
    const actual = craftRecipe(inventory, 'craft_oak_planks', 1);
    if (actual > 0) {
      successes += 1;
      crafted += actual;
    } else {
      const snapshot = snapshotInventory(inventory);
      assert.equal(craftRecipe(inventory, 'craft_oak_planks', 1), 0);
      assert.deepEqual(snapshotInventory(inventory), snapshot);
    }
  }
  assert.equal(crafted, 3);
  assert.equal(successes, 3);
  assert.equal(inventory.countItem(BlockId.OAK_LOG), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 12);
  const expected = new Map(beforeTotals);
  expected.set(BlockId.OAK_LOG, 0);
  expected.set(BlockId.OAK_PLANKS, 12);
  assertTotalsEqual(inventoryTotals(inventory), expected);
});

test('crafting with max-stack-1 outputs is limited by free slots and never eats leftover materials', () => {
  const inventory = new Inventory();
  for (let i = 4; i < INVENTORY_SIZE; i++) inventory.setSlot(i, BlockId.COBBLESTONE, 64);
  inventory.setSlot(0, BlockId.IRON_INGOT, 30);
  inventory.setSlot(1, BlockId.STICK, 20);
  // Slots 2 and 3 are empty: two pickaxes fit without freeing any ingredient slot.
  const beforeTotals = inventoryTotals(inventory);

  const actual = craftRecipe(inventory, 'craft_iron_pickaxe', 10);
  assert.equal(actual, 2);
  assert.equal(inventory.countItem(BlockId.IRON_PICKAXE), 2);
  assert.equal(inventory.countItem(BlockId.IRON_INGOT), 24);
  assert.equal(inventory.countItem(BlockId.STICK), 16);
  const expected = new Map(beforeTotals);
  expected.set(BlockId.IRON_INGOT, 24);
  expected.set(BlockId.STICK, 16);
  expected.set(BlockId.IRON_PICKAXE, 2);
  assertTotalsEqual(inventoryTotals(inventory), expected);

  // Still full: a further request is rejected without consuming the remaining materials.
  const snapshot = snapshotInventory(inventory);
  assert.equal(craftRecipe(inventory, 'craft_iron_pickaxe', 1), 0);
  assert.deepEqual(snapshotInventory(inventory), snapshot);
});

test('every non-smelting recipe crafts deterministically with exact conservation', () => {
  let tested = 0;
  for (const recipe of CRAFTING_RECIPES) {
    if (recipe.isSmeltingOnly) continue;
    const inventory = new Inventory();
    const requiredByPrimary = new Map();
    for (const ingredient of recipe.ingredients) {
      const accepted = getAcceptedBlockIds(ingredient);
      const primary = ingredient.blockId;
      assert.ok(accepted.includes(primary), `${recipe.id}: primary id missing from accepted ids`);
      requiredByPrimary.set(primary, (requiredByPrimary.get(primary) ?? 0) + ingredient.count);
    }
    for (const [id, required] of requiredByPrimary) {
      const stocked = inventory.addItem(id, Math.max(required * 3 + 3, 8));
      assert.equal(stocked, Math.max(required * 3 + 3, 8), `${recipe.id}: unable to stock ingredient ${id}`);
    }
    const before = inventoryTotals(inventory);
    const actual = craftRecipe(inventory, recipe.id, 3);
    assert.equal(actual, 3, `${recipe.id}: expected 3 crafts, got ${actual}`);
    const expected = new Map(before);
    for (const [id, required] of requiredByPrimary) {
      expected.set(id, (expected.get(id) ?? 0) - required * actual);
    }
    expected.set(
      recipe.output.blockId,
      (expected.get(recipe.output.blockId) ?? 0) + recipe.output.count * actual,
    );
    for (const [id, count] of [...expected]) {
      if (count === 0) expected.delete(id);
    }
    assertTotalsEqual(inventoryTotals(inventory), expected, `${recipe.id}: conservation failed`);
    tested += 1;
  }
  assert.ok(tested >= 200, `expected full recipe registry coverage, tested ${tested}`);
});

test('crafting rejects invalid requests without touching the inventory', () => {
  const inventory = new Inventory();
  inventory.addItem(BlockId.OAK_LOG, 2);
  const before = snapshotInventory(inventory);
  assert.equal(craftRecipe(inventory, 'no_such_recipe', 1), 0);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 0), 0);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', -5), 0);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', Number.NaN), 0);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 0.9), 0);
  assert.deepEqual(snapshotInventory(inventory), before);
});

test('crafting works through an inventory adapter without consumeIngredients', () => {
  const slots = Array.from({ length: INVENTORY_SIZE }, () => ({ blockId: BlockId.AIR, count: 0 }));
  let changes = 0;
  const adapter = {
    getSlots: () => slots,
    setSlot(index, blockId, count) {
      const max = getMaxStackSize(blockId);
      const clamped = Math.max(0, Math.min(max, Math.floor(count)));
      if (blockId === BlockId.AIR || clamped <= 0) {
        slots[index].blockId = BlockId.AIR;
        slots[index].count = 0;
      } else {
        slots[index].blockId = blockId;
        slots[index].count = clamped;
      }
      changes += 1;
    },
    addItem(blockId, count = 1) {
      const max = getMaxStackSize(blockId);
      let remaining = Math.floor(count);
      const initial = remaining;
      for (const slot of slots) {
        if (remaining > 0 && slot.blockId === blockId && slot.count < max) {
          const add = Math.min(max - slot.count, remaining);
          slot.count += add;
          remaining -= add;
        }
      }
      for (const slot of slots) {
        if (remaining > 0 && (slot.blockId === BlockId.AIR || slot.count <= 0)) {
          const add = Math.min(max, remaining);
          slot.blockId = blockId;
          slot.count = add;
          remaining -= add;
        }
      }
      return initial - remaining;
    },
  };
  adapter.setSlot(0, BlockId.OAK_LOG, 2);
  const beforeChanges = changes;
  assert.equal(craftRecipe(adapter, 'craft_oak_planks', 2), 2);
  const totals = totalsFromSlots(slots);
  assert.equal(totals.get(BlockId.OAK_LOG), undefined);
  assert.equal(totals.get(BlockId.OAK_PLANKS), 8);
  assert.ok(changes > beforeChanges);
});

test('consumeIngredients helper is atomic when stock is insufficient', () => {
  const inventory = new Inventory();
  inventory.addItem(BlockId.COAL, 1);
  inventory.addItem(BlockId.STICK, 1);
  const before = snapshotInventory(inventory);
  const ingredients = [
    { blockId: BlockId.COAL, count: 1 },
    { blockId: BlockId.STICK, count: 2 },
  ];
  assert.equal(consumeIngredients(inventory, ingredients, 1), false);
  assert.deepEqual(snapshotInventory(inventory), before);
  assert.equal(consumeIngredients(inventory, [{ blockId: BlockId.COAL, count: 1 }], 0), false);
  assert.deepEqual(snapshotInventory(inventory), before);
});

test('conservation ledger: spawned + produced - consumed - destroyed = inventory + armor + ground', () => {
  const inventory = new Inventory();
  const manager = new ItemEntityManager(null, undefined, { buildMeshes: false });
  const world = createTestWorld(BlockId);
  const spawned = new Map();
  const produced = new Map();
  const consumed = new Map();
  const destroyed = new Map();
  const spawn = (id, count) => {
    spawned.set(id, (spawned.get(id) ?? 0) + count);
  };
  const groundTotals = () => {
    const totals = new Map();
    for (const entity of manager.getAll()) {
      totals.set(entity.itemId, (totals.get(entity.itemId) ?? 0) + entity.count);
    }
    return totals;
  };
  const collectAllAtPlayer = () => {
    for (const entity of manager.getAll()) {
      entity.x = 0.5;
      entity.y = 64.5;
      entity.z = 0.5;
      entity.vx = 0;
      entity.vy = 0;
      entity.vz = 0;
      entity.pickupDelayTicks = 0;
    }
    manager.tick(0.05, world, { pos: [0.5, 64, 0.5], isDead: false, inventory });
  };

  // Active generation: 3 logs; craft all 3 into 12 planks (3 logs consumed, 12 planks produced).
  const logsAdded = inventory.addItem(BlockId.OAK_LOG, 3);
  assert.equal(logsAdded, 3);
  spawn(BlockId.OAK_LOG, logsAdded);
  assert.equal(craftRecipe(inventory, 'craft_oak_planks', 3), 3);
  consumed.set(BlockId.OAK_LOG, (consumed.get(BlockId.OAK_LOG) ?? 0) + 3);
  produced.set(BlockId.OAK_PLANKS, (produced.get(BlockId.OAK_PLANKS) ?? 0) + 12);

  // Fill the bag with 31 full cobblestone stacks plus a 64-plank stack.
  const extraPlanks = inventory.addItem(BlockId.OAK_PLANKS, 52);
  assert.equal(extraPlanks, 52);
  spawn(BlockId.OAK_PLANKS, extraPlanks);
  for (let slot = 5; slot < INVENTORY_SIZE; slot++) {
    inventory.setSlot(slot, BlockId.COBBLESTONE, 64);
  }
  spawn(BlockId.COBBLESTONE, 31 * 64);
  inventory.selectHotbar(0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 64);

  // Player throws 10 planks (leaving 54 in slot 0, 138 free planks capacity) and 128 more
  // generated planks land on the ground; all 138 fit and leave exactly three full plank stacks.
  const thrown = inventory.consumeFromSelected(10);
  assert.deepEqual(thrown, { blockId: BlockId.OAK_PLANKS, count: 10 });
  manager.spawnItem(thrown.blockId, thrown.count, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  manager.spawnItem(BlockId.OAK_PLANKS, 128, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  spawn(BlockId.OAK_PLANKS, 128);
  collectAllAtPlayer();
  assert.equal(manager.getCount(), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 192);

  // 74 more generated planks fill slots 3 (64) and 4 (10); then 54 more complete slot 4.
  manager.spawnItem(BlockId.OAK_PLANKS, 74, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  spawn(BlockId.OAK_PLANKS, 74);
  collectAllAtPlayer();
  assert.equal(manager.getCount(), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 266);
  manager.spawnItem(BlockId.OAK_PLANKS, 54, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  spawn(BlockId.OAK_PLANKS, 54);
  collectAllAtPlayer();
  assert.equal(manager.getCount(), 0);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 320);

  // Another 10 planks on the ground cannot be picked up by the now-full bag and stay there.
  manager.spawnItem(BlockId.OAK_PLANKS, 10, [0.5, 64.5, 0.5], [0, 0, 0], 0);
  spawn(BlockId.OAK_PLANKS, 10);
  collectAllAtPlayer();
  assert.equal(groundTotals().get(BlockId.OAK_PLANKS), 10);
  assert.equal(inventory.countItem(BlockId.OAK_PLANKS), 320);

  // Death drains all 36 stacks to the ground alongside the uncollected planks.
  const drained = inventory.drainAllSlotsAndArmor();
  manager.spawnDeathDrops(drained, [0.5, 64, 0.5], () => 0.25);
  const inventoryAfterDeath = inventoryTotals(inventory);
  assertTotalsEqual(inventoryAfterDeath, new Map());
  const expectedHeld = new Map([
    [BlockId.OAK_PLANKS, 330],
    [BlockId.COBBLESTONE, 31 * 64],
  ]);
  assertTotalsEqual(groundTotals(), expectedHeld);

  // Respawn with an empty 36-slot bag: 330 planks need 6 slots and 31 cobblestone stacks need 31,
  // so 37 stacks compete for 36 slots and one stack must remain on the ground.
  collectAllAtPlayer();
  assert.ok(manager.getCount() >= 1, 'overflow stack should remain on the ground');

  // Ledger check: 0 initial + spawned + produced - consumed - destroyed = held + armor + ground.
  const ledger = new Map();
  for (const map of [spawned, produced]) {
    for (const [id, count] of map) ledger.set(id, (ledger.get(id) ?? 0) + count);
  }
  for (const map of [consumed, destroyed]) {
    for (const [id, count] of map) ledger.set(id, (ledger.get(id) ?? 0) - count);
  }
  const actual = mergeTotals(inventoryTotals(inventory), groundTotals());
  assertTotalsEqual(actual, ledger, 'item ledger does not balance');
  assert.equal(ledger.get(BlockId.OAK_LOG) ?? 0, 0);
  assert.equal(actual.get(BlockId.OAK_PLANKS), 330);
  assert.equal(actual.get(BlockId.COBBLESTONE), 31 * 64);
});
