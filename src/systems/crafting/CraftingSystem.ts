/**
 * Complete Copper, Smelting, Tools, Redstone & 1.17 Caves Crafting System for WebCraft (Phases 3–4).
 *
 * Includes:
 * - **Smelting** (`category: 'smelting'`): Raw Copper, Copper Ore, Deepslate Copper Ore ->
 *   Copper Ingot; Cobblestone -> Stone; Sand -> Glass.
 * - **Copper Synthesis & Decomposition** (`category: 'copper'`):
 *   - `9 COPPER_INGOT <-> 1 COPPER_BLOCK` (both synthesis and explicit decomposition!)
 *   - `3 COPPER_INGOT -> 1 LIGHTNING_ROD`
 *   - Cut Copper (`4 block -> 4 cut`), Slabs (`3 cut -> 6 slab`), and Stairs (`6 cut -> 4 stairs`)
 *     across ALL 4 oxidation stages AND all 4 waxed stages!
 *   - Beeswax coating recipes for ALL 16 unwaxed Copper blocks (`1 block + 1 HONEYCOMB -> 1 waxed`).
 * - **Tools & Survival Gear** (`category: 'tools'`):
 *   - `2 COPPER_INGOT + 1 GLASS -> 1 SPYGLASS` & `2 COPPER_INGOT + 1 AMETHYST_SHARD -> 1 SPYGLASS`
 *   - `3 COPPER_INGOT + 2 OAK_PLANKS -> 1 COPPER_AXE` / `1 COPPER_PICKAXE`
 *   - `1 COBBLESTONE + 1 COPPER_INGOT -> 1 FLINT_AND_STEEL`
 *   - `4 SNOW_BLOCK + 2 OAK_PLANKS -> 1 LEATHER_BOOTS` (Snow Boots)
 * - **1.17 Cave Craft** (`category: 'caves'`):
 *   - `4 AMETHYST_SHARD -> 1 AMETHYST_BLOCK`
 *   - `1 HONEYCOMB + 1 OAK_PLANKS -> 2 CANDLE` + Amethyst / Verdigris / Crimson dyed Candles
 *   - `3 COPPER_INGOT + 1 GLOW_BERRIES -> 1 AXOLOTL_BUCKET`
 * - **Redstone Components** (`category: 'redstone'`):
 *   - Redstone Block synthesis & decomposition, Redstone Torch, Repeater, Comparator, Lever, Lamp.
 *
 * Pure inventory helpers (`canCraft`, `maxCraftable`, `craftRecipe`) respect per-item stack
 * limits (`getMaxStackSize`: 1 for tools/spyglass/boots/bucket, 64 for materials/blocks) and never
 * lose ingredients when the inventory lacks space for crafted output.
 */

import type {
  CraftingCategory,
  CraftingIngredient,
  CraftingRecipe,
  InventorySlot,
} from '../../core/types';
import {
  BlockId,
  getBlockDef,
  getMaxStackSize,
} from '../../voxel/BlockRegistry';

// =========================================================================
// Inventory Adapter Interface
// =========================================================================

/**
 * Minimal inventory interface required by `craftRecipe`.
 * Directly satisfied by `Inventory` (`src/player/Inventory.ts`) and easily mockable in tests.
 */
export interface CraftingInventoryAccess {
  getSlots(): readonly InventorySlot[];
  setSlot(index: number, blockId: BlockId, count: number): void;
  addItem(blockId: BlockId, count?: number): number;
  /** Optional atomic ingredient deduction helper (when provided by `Inventory`). */
  consumeIngredients?(ingredients: readonly CraftingIngredient[]): boolean;
}

// =========================================================================
// Recipe Registry Builder
// =========================================================================

interface CopperStageSet {
  key: string;
  block: BlockId;
  cut: BlockId;
  slab: BlockId;
  stairs: BlockId;
}

const COPPER_STAGE_SETS: readonly CopperStageSet[] = [
  // Unwaxed stages 0..3
  {
    key: 'copper_0',
    block: BlockId.COPPER_BLOCK,
    cut: BlockId.CUT_COPPER,
    slab: BlockId.CUT_COPPER_SLAB,
    stairs: BlockId.CUT_COPPER_STAIRS,
  },
  {
    key: 'copper_1',
    block: BlockId.EXPOSED_COPPER,
    cut: BlockId.EXPOSED_CUT_COPPER,
    slab: BlockId.EXPOSED_CUT_COPPER_SLAB,
    stairs: BlockId.EXPOSED_CUT_COPPER_STAIRS,
  },
  {
    key: 'copper_2',
    block: BlockId.WEATHERED_COPPER,
    cut: BlockId.WEATHERED_CUT_COPPER,
    slab: BlockId.WEATHERED_CUT_COPPER_SLAB,
    stairs: BlockId.WEATHERED_CUT_COPPER_STAIRS,
  },
  {
    key: 'copper_3',
    block: BlockId.OXIDIZED_COPPER,
    cut: BlockId.OXIDIZED_CUT_COPPER,
    slab: BlockId.OXIDIZED_CUT_COPPER_SLAB,
    stairs: BlockId.OXIDIZED_CUT_COPPER_STAIRS,
  },
  // Waxed stages 0..3
  {
    key: 'waxed_copper_0',
    block: BlockId.WAXED_COPPER_BLOCK,
    cut: BlockId.WAXED_CUT_COPPER,
    slab: BlockId.WAXED_CUT_COPPER_SLAB,
    stairs: BlockId.WAXED_CUT_COPPER_STAIRS,
  },
  {
    key: 'waxed_copper_1',
    block: BlockId.WAXED_EXPOSED_COPPER,
    cut: BlockId.WAXED_EXPOSED_CUT_COPPER,
    slab: BlockId.WAXED_EXPOSED_CUT_COPPER_SLAB,
    stairs: BlockId.WAXED_EXPOSED_CUT_COPPER_STAIRS,
  },
  {
    key: 'waxed_copper_2',
    block: BlockId.WAXED_WEATHERED_COPPER,
    cut: BlockId.WAXED_WEATHERED_CUT_COPPER,
    slab: BlockId.WAXED_WEATHERED_CUT_COPPER_SLAB,
    stairs: BlockId.WAXED_WEATHERED_CUT_COPPER_STAIRS,
  },
  {
    key: 'waxed_copper_3',
    block: BlockId.WAXED_OXIDIZED_COPPER,
    cut: BlockId.WAXED_OXIDIZED_CUT_COPPER,
    slab: BlockId.WAXED_OXIDIZED_CUT_COPPER_SLAB,
    stairs: BlockId.WAXED_OXIDIZED_CUT_COPPER_STAIRS,
  },
];

/** All 16 unwaxed architectural Copper blocks eligible for Honeycomb waxing recipes. */
const ALL_UNWAXED_COPPER_BLOCKS: readonly BlockId[] = [
  BlockId.COPPER_BLOCK,
  BlockId.EXPOSED_COPPER,
  BlockId.WEATHERED_COPPER,
  BlockId.OXIDIZED_COPPER,
  BlockId.CUT_COPPER,
  BlockId.EXPOSED_CUT_COPPER,
  BlockId.WEATHERED_CUT_COPPER,
  BlockId.OXIDIZED_CUT_COPPER,
  BlockId.CUT_COPPER_SLAB,
  BlockId.EXPOSED_CUT_COPPER_SLAB,
  BlockId.WEATHERED_CUT_COPPER_SLAB,
  BlockId.OXIDIZED_CUT_COPPER_SLAB,
  BlockId.CUT_COPPER_STAIRS,
  BlockId.EXPOSED_CUT_COPPER_STAIRS,
  BlockId.WEATHERED_CUT_COPPER_STAIRS,
  BlockId.OXIDIZED_CUT_COPPER_STAIRS,
];

function buildCraftingRecipes(): CraftingRecipe[] {
  const recipes: CraftingRecipe[] = [
    // =========================================================================
    // Smelting Recipes
    // =========================================================================
    {
      id: 'smelt_raw_copper',
      name: '熔炼铜锭（粗铜）',
      category: 'smelting',
      ingredients: [{ blockId: BlockId.RAW_COPPER, count: 1 }],
      output: { blockId: BlockId.COPPER_INGOT, count: 1 },
    },
    {
      id: 'smelt_copper_ore',
      name: '熔炼铜锭（铜矿石）',
      category: 'smelting',
      ingredients: [{ blockId: BlockId.COPPER_ORE, count: 1 }],
      output: { blockId: BlockId.COPPER_INGOT, count: 1 },
    },
    {
      id: 'smelt_deepslate_copper_ore',
      name: '熔炼铜锭（深层铜矿石）',
      category: 'smelting',
      ingredients: [{ blockId: BlockId.DEEPSLATE_COPPER_ORE, count: 1 }],
      output: { blockId: BlockId.COPPER_INGOT, count: 1 },
    },
    {
      id: 'smelt_stone',
      name: '烧制岩层石',
      category: 'smelting',
      ingredients: [{ blockId: BlockId.COBBLESTONE, count: 1 }],
      output: { blockId: BlockId.STONE, count: 1 },
    },
    {
      id: 'smelt_glass',
      name: '烧制晶透玻璃',
      category: 'smelting',
      ingredients: [{ blockId: BlockId.SAND, count: 1 }],
      output: { blockId: BlockId.GLASS, count: 1 },
    },

    // =========================================================================
    // Copper Ingot Synthesis, Decomposition & Lightning Rod
    // =========================================================================
    {
      id: 'craft_copper_block',
      name: '铜块',
      category: 'copper',
      ingredients: [{ blockId: BlockId.COPPER_INGOT, count: 9 }],
      output: { blockId: BlockId.COPPER_BLOCK, count: 1 },
    },
    {
      id: 'decompose_copper_block',
      name: '分解铜块 → 铜锭',
      category: 'copper',
      ingredients: [{ blockId: BlockId.COPPER_BLOCK, count: 1 }],
      output: { blockId: BlockId.COPPER_INGOT, count: 9 },
    },
    {
      id: 'craft_lightning_rod',
      name: '避雷针',
      category: 'copper',
      ingredients: [{ blockId: BlockId.COPPER_INGOT, count: 3 }],
      output: { blockId: BlockId.LIGHTNING_ROD, count: 1 },
    },

    // =========================================================================
    // Copper Tools & Spyglass
    // =========================================================================
    {
      id: 'craft_spyglass',
      name: '望远镜',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.COPPER_INGOT, count: 2 },
        { blockId: BlockId.GLASS, count: 1 },
      ],
      output: { blockId: BlockId.SPYGLASS, count: 1 },
    },
    {
      id: 'craft_copper_axe',
      name: '铜斧',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.COPPER_INGOT, count: 3 },
        { blockId: BlockId.OAK_PLANKS, count: 2 },
      ],
      output: { blockId: BlockId.COPPER_AXE, count: 1 },
    },
    {
      id: 'craft_copper_pickaxe',
      name: '铜镐',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.COPPER_INGOT, count: 3 },
        { blockId: BlockId.OAK_PLANKS, count: 2 },
      ],
      output: { blockId: BlockId.COPPER_PICKAXE, count: 1 },
    },
  ];

  // =========================================================================
  // Cut Copper, Cut Copper Slabs & Cut Copper Stairs (all 4 unwaxed + 4 waxed)
  // =========================================================================
  for (const set of COPPER_STAGE_SETS) {
    const cutDef = getBlockDef(set.cut);
    const slabDef = getBlockDef(set.slab);
    const stairsDef = getBlockDef(set.stairs);

    recipes.push(
      {
        id: `craft_cut_${set.key}`,
        name: cutDef.displayName,
        category: 'copper',
        ingredients: [{ blockId: set.block, count: 4 }],
        output: { blockId: set.cut, count: 4 },
      },
      {
        id: `craft_slab_${set.key}`,
        name: slabDef.displayName,
        category: 'copper',
        ingredients: [{ blockId: set.cut, count: 3 }],
        output: { blockId: set.slab, count: 6 },
      },
      {
        id: `craft_stairs_${set.key}`,
        name: stairsDef.displayName,
        category: 'copper',
        ingredients: [{ blockId: set.cut, count: 6 }],
        output: { blockId: set.stairs, count: 4 },
      },
    );
  }

  // =========================================================================
  // Beeswax Coating Recipes (all 16 unwaxed Copper blocks + 1 Honeycomb)
  // =========================================================================
  for (const unwaxedId of ALL_UNWAXED_COPPER_BLOCKS) {
    const unwaxedDef = getBlockDef(unwaxedId);
    const waxedId = unwaxedDef.waxedVariantId;
    if (waxedId === undefined) continue;
    const waxedDef = getBlockDef(waxedId);

    recipes.push({
      id: `wax_${unwaxedDef.name}`,
      name: waxedDef.displayName,
      category: 'copper',
      ingredients: [
        { blockId: unwaxedId, count: 1 },
        { blockId: BlockId.HONEYCOMB, count: 1 },
      ],
      output: { blockId: waxedId, count: 1 },
    });
  }

  // =========================================================================
  // Helpful Redstone Component Recipes
  // =========================================================================
  recipes.push(
    {
      id: 'craft_redstone_block',
      name: '红石块',
      category: 'redstone',
      ingredients: [{ blockId: BlockId.REDSTONE_DUST, count: 9 }],
      output: { blockId: BlockId.REDSTONE_BLOCK, count: 1 },
    },
    {
      id: 'decompose_redstone_block',
      name: '分解红石块 → 红石粉',
      category: 'redstone',
      ingredients: [{ blockId: BlockId.REDSTONE_BLOCK, count: 1 }],
      output: { blockId: BlockId.REDSTONE_DUST, count: 9 },
    },
    {
      id: 'craft_redstone_torch',
      name: '红石火把',
      category: 'redstone',
      ingredients: [
        { blockId: BlockId.REDSTONE_DUST, count: 1 },
        { blockId: BlockId.OAK_PLANKS, count: 1 },
      ],
      output: { blockId: BlockId.REDSTONE_TORCH, count: 1 },
    },
    {
      id: 'craft_repeater',
      name: '红石中继器',
      category: 'redstone',
      ingredients: [
        { blockId: BlockId.REDSTONE_TORCH, count: 2 },
        { blockId: BlockId.REDSTONE_DUST, count: 1 },
        { blockId: BlockId.STONE, count: 3 },
      ],
      output: { blockId: BlockId.REPEATER, count: 1 },
    },
    {
      id: 'craft_comparator',
      name: '红石比较器',
      category: 'redstone',
      ingredients: [
        { blockId: BlockId.REDSTONE_TORCH, count: 3 },
        { blockId: BlockId.GLASS, count: 1 },
        { blockId: BlockId.STONE, count: 3 },
      ],
      output: { blockId: BlockId.COMPARATOR, count: 1 },
    },
    {
      id: 'craft_lever',
      name: '拉杆',
      category: 'redstone',
      ingredients: [
        { blockId: BlockId.COBBLESTONE, count: 1 },
        { blockId: BlockId.OAK_PLANKS, count: 1 },
      ],
      output: { blockId: BlockId.LEVER, count: 1 },
    },
    {
      id: 'craft_redstone_lamp',
      name: '红石灯',
      category: 'redstone',
      ingredients: [
        { blockId: BlockId.GLOW_LANTERN, count: 1 },
        { blockId: BlockId.REDSTONE_DUST, count: 4 },
      ],
      output: { blockId: BlockId.REDSTONE_LAMP, count: 1 },
    },
  );

  // =========================================================================
  // Phase 4: 1.17 Caves & Cliffs Recipes (Amethyst, Candles & Survival Gear)
  // =========================================================================
  recipes.push(
    {
      id: 'craft_amethyst_block',
      name: '紫水晶块',
      category: 'caves',
      ingredients: [{ blockId: BlockId.AMETHYST_SHARD, count: 4 }],
      output: { blockId: BlockId.AMETHYST_BLOCK, count: 1 },
    },
    {
      id: 'craft_spyglass_amethyst',
      name: '望远镜（紫晶工艺）',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.COPPER_INGOT, count: 2 },
        { blockId: BlockId.AMETHYST_SHARD, count: 1 },
      ],
      output: { blockId: BlockId.SPYGLASS, count: 1 },
    },
    {
      id: 'craft_candle',
      name: '蜂蜡蜡烛',
      category: 'caves',
      ingredients: [
        { blockId: BlockId.HONEYCOMB, count: 1 },
        { blockId: BlockId.OAK_PLANKS, count: 1 },
      ],
      output: { blockId: BlockId.CANDLE, count: 2 },
    },
    {
      id: 'craft_amethyst_candle',
      name: '紫晶蜡烛',
      category: 'caves',
      ingredients: [
        { blockId: BlockId.CANDLE, count: 1 },
        { blockId: BlockId.AMETHYST_SHARD, count: 1 },
      ],
      output: { blockId: BlockId.AMETHYST_CANDLE, count: 1 },
    },
    {
      id: 'craft_verdigris_candle',
      name: '铜绿蜡烛',
      category: 'caves',
      ingredients: [
        { blockId: BlockId.CANDLE, count: 1 },
        { blockId: BlockId.COPPER_INGOT, count: 1 },
      ],
      output: { blockId: BlockId.VERDIGRIS_CANDLE, count: 1 },
    },
    {
      id: 'craft_crimson_candle',
      name: '赤红蜡烛',
      category: 'caves',
      ingredients: [
        { blockId: BlockId.CANDLE, count: 1 },
        { blockId: BlockId.REDSTONE_DUST, count: 1 },
      ],
      output: { blockId: BlockId.CRIMSON_CANDLE, count: 1 },
    },
    {
      id: 'craft_flint_and_steel',
      name: '打火石',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.COBBLESTONE, count: 1 },
        { blockId: BlockId.COPPER_INGOT, count: 1 },
      ],
      output: { blockId: BlockId.FLINT_AND_STEEL, count: 1 },
    },
    {
      id: 'craft_leather_boots',
      name: '防陷雪靴',
      category: 'tools',
      ingredients: [
        { blockId: BlockId.SNOW_BLOCK, count: 4 },
        { blockId: BlockId.OAK_PLANKS, count: 2 },
      ],
      output: { blockId: BlockId.LEATHER_BOOTS, count: 1 },
    },
    {
      id: 'craft_axolotl_bucket',
      name: '美西螈水桶',
      category: 'caves',
      ingredients: [
        { blockId: BlockId.COPPER_INGOT, count: 3 },
        { blockId: BlockId.GLOW_BERRIES, count: 1 },
      ],
      output: { blockId: BlockId.AXOLOTL_BUCKET, count: 1 },
    },
  );

  return recipes;
}

/** Complete immutable registry of all Phase 3 & Phase 4 Crafting & Smelting recipes. */
export const CRAFTING_RECIPES: readonly CraftingRecipe[] = buildCraftingRecipes();

const RECIPES_BY_ID = new Map<string, CraftingRecipe>();
for (const recipe of CRAFTING_RECIPES) {
  RECIPES_BY_ID.set(recipe.id, recipe);
}

/** Looks up a recipe by its stable ID. */
export function getRecipeById(recipeId: string): CraftingRecipe | undefined {
  return RECIPES_BY_ID.get(recipeId);
}

/** Filters recipes by `CraftingCategory`, or returns all recipes when `'all'` / omitted. */
export function getRecipesByCategory(
  category?: CraftingCategory | 'all',
): readonly CraftingRecipe[] {
  if (!category || category === 'all') {
    return CRAFTING_RECIPES;
  }
  return CRAFTING_RECIPES.filter((r) => r.category === category);
}

// =========================================================================
// Pure Inventory Helpers & Crafting Execution
// =========================================================================

/** Sums the total quantity of `blockId` across all slots. */
export function countItemInSlots(
  slots: readonly InventorySlot[],
  blockId: number,
): number {
  if (blockId === BlockId.AIR) return 0;
  let total = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot && slot.blockId === blockId && slot.count > 0) {
      total += Math.floor(slot.count);
    }
  }
  return total;
}

/** Aggregates required counts per `blockId` so recipes with repeated entries stay exact. */
function aggregateIngredients(
  ingredients: readonly CraftingIngredient[],
): Map<number, number> {
  const required = new Map<number, number>();
  for (let i = 0; i < ingredients.length; i++) {
    const ing = ingredients[i];
    if (ing.count <= 0) continue;
    required.set(ing.blockId, (required.get(ing.blockId) ?? 0) + ing.count);
  }
  return required;
}

/**
 * Returns `true` if `slots` contain enough ingredients to craft `recipe` at least once.
 */
export function canCraft(
  slots: readonly InventorySlot[],
  recipe: CraftingRecipe,
): boolean {
  return maxCraftable(slots, recipe) >= 1;
}

/**
 * Returns the maximum number of times `recipe` can be crafted from the ingredients
 * currently stored in `slots`.
 */
export function maxCraftable(
  slots: readonly InventorySlot[],
  recipe: CraftingRecipe,
): number {
  const required = aggregateIngredients(recipe.ingredients);
  if (required.size === 0) return 0;

  let maxTimes = Infinity;
  for (const [blockId, needed] of required) {
    const available = countItemInSlots(slots, blockId);
    const possible = Math.floor(available / needed);
    if (possible < maxTimes) {
      maxTimes = possible;
      if (maxTimes === 0) return 0;
    }
  }

  return Number.isFinite(maxTimes) ? maxTimes : 0;
}

/**
 * Simulates deducting `times` batches of ingredients and inserting `times * output.count`
 * output items into a cloned slot array to guarantee zero item loss when inventory is tight
 * (including cases where consuming an ingredient frees a slot for the output).
 */
function canFitCraftBatch(
  slots: readonly InventorySlot[],
  requiredPerCraft: ReadonlyMap<number, number>,
  output: CraftingIngredient,
  times: number,
): boolean {
  if (times <= 0) return true;

  const sim: InventorySlot[] = slots.map((s) => ({
    blockId: s.blockId,
    count: s.count,
  }));

  // 1. Simulate ingredient consumption (backpack 9..N-1 first, then hotbar 0..8, matching Inventory)
  const hotbarEnd = sim.length > 9 ? 9 : 0;
  for (const [blockId, perCraft] of requiredPerCraft) {
    let remaining = perCraft * times;
    for (let i = hotbarEnd; i < sim.length && remaining > 0; i++) {
      if (sim[i].blockId !== blockId || sim[i].count <= 0) continue;
      const take = Math.min(sim[i].count, remaining);
      sim[i].count -= take;
      remaining -= take;
      if (sim[i].count <= 0) {
        sim[i].blockId = BlockId.AIR;
        sim[i].count = 0;
      }
    }
    for (let i = 0; i < hotbarEnd && remaining > 0; i++) {
      if (sim[i].blockId !== blockId || sim[i].count <= 0) continue;
      const take = Math.min(sim[i].count, remaining);
      sim[i].count -= take;
      remaining -= take;
      if (sim[i].count <= 0) {
        sim[i].blockId = BlockId.AIR;
        sim[i].count = 0;
      }
    }
    if (remaining > 0) return false;
  }

  // 2. Simulate output insertion respecting per-item `getMaxStackSize`
  const maxStack = Math.max(1, getMaxStackSize(output.blockId));
  let toAdd = output.count * times;

  if (maxStack > 1) {
    for (let i = 0; i < sim.length && toAdd > 0; i++) {
      if (sim[i].blockId === output.blockId && sim[i].count > 0 && sim[i].count < maxStack) {
        const add = Math.min(maxStack - sim[i].count, toAdd);
        sim[i].count += add;
        toAdd -= add;
      }
    }
  }

  for (let i = 0; i < sim.length && toAdd > 0; i++) {
    if (sim[i].blockId === BlockId.AIR || sim[i].count <= 0) {
      const add = Math.min(maxStack, toAdd);
      sim[i].blockId = output.blockId;
      sim[i].count = add;
      toAdd -= add;
    }
  }

  return toAdd === 0;
}

/**
 * Executes `recipeId` up to `times` (default `1`) against `inventory`:
 * - Clamps `times` to both `maxCraftable` (ingredients) and available inventory space
 *   (accounting for slots freed by consumed ingredients and `getMaxStackSize`).
 * - Deducts consumed ingredients and adds crafted output items.
 *
 * @returns Actual number of craft operations performed (`0` if invalid recipe, missing
 *          ingredients, or insufficient inventory space).
 */
export function craftRecipe(
  inventory: CraftingInventoryAccess,
  recipeId: string,
  times: number = 1,
): number {
  const recipe = RECIPES_BY_ID.get(recipeId);
  if (!recipe) return 0;

  const requested = Math.floor(times);
  if (requested <= 0) return 0;

  const slots = inventory.getSlots();
  const affordable = Math.min(requested, maxCraftable(slots, recipe));
  if (affordable <= 0) return 0;

  const requiredPerCraft = aggregateIngredients(recipe.ingredients);

  // Clamp to the largest batch count that fits cleanly into `inventory`
  let actualTimes = 0;
  if (canFitCraftBatch(slots, requiredPerCraft, recipe.output, affordable)) {
    actualTimes = affordable;
  } else if (affordable <= 64) {
    // Exact downward scan handles non-monotone slot-freeing edge cases (e.g. full inventory)
    for (let candidate = affordable - 1; candidate >= 1; candidate--) {
      if (canFitCraftBatch(slots, requiredPerCraft, recipe.output, candidate)) {
        actualTimes = candidate;
        break;
      }
    }
  } else {
    let lo = 1;
    let hi = affordable - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (canFitCraftBatch(slots, requiredPerCraft, recipe.output, mid)) {
        actualTimes = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }

  if (actualTimes <= 0) return 0;

  // 1. Deduct ingredients
  const scaledIngredients: CraftingIngredient[] = [];
  for (const [blockId, perCraft] of requiredPerCraft) {
    scaledIngredients.push({ blockId, count: perCraft * actualTimes });
  }

  if (inventory.consumeIngredients) {
    const ok = inventory.consumeIngredients(scaledIngredients);
    if (!ok) return 0;
  } else {
    for (const ing of scaledIngredients) {
      let remaining = ing.count;
      const curSlots = inventory.getSlots();
      for (let i = 0; i < curSlots.length && remaining > 0; i++) {
        const s = curSlots[i];
        if (s.blockId !== ing.blockId || s.count <= 0) continue;
        const take = Math.min(s.count, remaining);
        const nextCount = s.count - take;
        inventory.setSlot(i, nextCount > 0 ? (s.blockId as BlockId) : BlockId.AIR, nextCount);
        remaining -= take;
      }
    }
  }

  // 2. Insert crafted output respecting `maxStack = 1` for tools & Spyglass
  const outBlockId = recipe.output.blockId as BlockId;
  const totalOutput = recipe.output.count * actualTimes;
  const maxStack = Math.max(1, getMaxStackSize(outBlockId));

  if (maxStack === 1) {
    let remainingOut = totalOutput;
    const curSlots = inventory.getSlots();
    for (let i = 0; i < curSlots.length && remainingOut > 0; i++) {
      if (curSlots[i].blockId === BlockId.AIR || curSlots[i].count <= 0) {
        inventory.setSlot(i, outBlockId, 1);
        remainingOut--;
      }
    }
  } else {
    inventory.addItem(outBlockId, totalOutput);
  }

  return actualTimes;
}
