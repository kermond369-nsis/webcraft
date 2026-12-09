/**
 * Complete Minecraft 1.17 Crafting & Smelting System for WebCraft.
 *
 * Covers ALL 9 `CraftingCategory` tabs (270+ authentic MC 1.17 recipes):
 * - `'smelting'`: Ores, Raw Metals (Iron/Gold/Copper), Stone/Smooth Stone/Deepslate, Glass, Bricks, Charcoal, Sponge & Cooked Foods (`isSmeltingOnly: true`)
 * - `'building'`: Wood Planks, Sticks, Workstations (Crafting Table, Furnace, Blast Furnace, Smoker, Bed, Anvil, Stonecutter, Enchanting Table, Bookshelf), Lighting, Slabs/Stairs/Fences/Panes/Bars, Storage Blocks & Unpacking
 * - `'tools'`: All 5 Tool/Weapon Tiers (Wood/Stone/Iron/Gold/Diamond × Pickaxe/Axe/Shovel/Sword/Hoe) + Copper Tools, Spyglass, Shears, Bow, Arrow, Bucket, Shield, Clock, Compass, Flint & Steel
 * - `'armor'`: Full Leather, Iron, Gold, and Diamond Armor sets (Helmet, Chestplate, Leggings, Boots)
 * - `'copper'`: Copper Block/Raw Copper Block synthesis & decomposition, Lightning Rod, all 8 Cut/Slab/Stair oxidation+waxed tiers, and all 16 Honeycomb waxing recipes
 * - `'caves'`: Amethyst Block, Tinted Glass, Polished/Bricks/Tiles Deepslate, Raw Iron/Gold Blocks, Moss Carpet, Candles, Axolotl Bucket
 * - `'redstone'`: Full MC 1.17 Redstone suite (Dust/Torch/Block/Repeater/Comparator/Observer/Pistons/Slime/Honey/TNT/Dispenser/Dropper/Daylight/Target/Plates/Doors/Trapdoors/FenceGate/Tripwire/Lectern/Composter/Barrel/Jukebox/Cauldron/Rails/SculkSensor)
 * - `'food'`: Bread, Cookie, Pumpkin Pie, Golden Apple, Enchanted Golden Apple, Golden Carrot, Sugar, Honey Bottle
 * - `'brewing'`: Brewing Stand, Glass/Water Bottles, Blaze Powder, Magma Cream, Glistering Melon, Fermented Spider Eye, Awkward Potion & all 14 MC 1.17 Drinkable Potions
 *
 * Supports:
 * - Multi-variant ingredients via `acceptAnyOf?: BlockId[]` (e.g. Oak/Birch/Spruce Planks or Logs, any Wool for Beds)
 * - Authentic MC 1.17 Survival gating via `requiresCraftingTable?: boolean` (2×2 pocket vs 3×3 table) and `isSmeltingOnly?: boolean`
 * - `getSmeltingResult(inputId, furnaceKind)` for live Furnace / Blast Furnace / Smoker ticking.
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

// Augment core CraftingIngredient & CraftingRecipe interfaces cleanly without modifying `src/core/types.ts`
declare module '../../core/types' {
  interface CraftingIngredient {
    /** Optional list of interchangeable BlockIds accepted for this ingredient (e.g. any wood planks/logs). */
    acceptAnyOf?: BlockId[];
    /** Optional localized display label shown in Crafting UI for multi-variant ingredients (e.g. '任意木板'). */
    label?: string;
  }

  interface CraftingRecipe {
    /** True if this 3×3 recipe requires a Crafting Table in Survival mode (`false` = 2×2 pocket craftable). */
    requiresCraftingTable?: boolean;
    /** True for Furnace / Blast Furnace / Smoker smelting-only recipes (view-only in Survival crafting tab). */
    isSmeltingOnly?: boolean;
  }
}

export type { CraftingCategory, CraftingIngredient, CraftingRecipe };

// =========================================================================
// Multi-Variant Ingredient Tag Groups
// =========================================================================

/** Interchangeable wood plank variants (Oak, Birch, Spruce). */
export const ANY_PLANKS: BlockId[] = [
  BlockId.OAK_PLANKS,
  BlockId.BIRCH_PLANKS,
  BlockId.SPRUCE_PLANKS,
];

/** Interchangeable wood log variants (Oak, Birch, Spruce). */
export const ANY_LOG: BlockId[] = [
  BlockId.OAK_LOG,
  BlockId.BIRCH_LOG,
  BlockId.SPRUCE_LOG,
];

/** Interchangeable wool colors for Bed crafting. */
export const ANY_WOOL: BlockId[] = [
  BlockId.RED_WOOL,
  BlockId.WHITE_WOOL,
  BlockId.BLUE_WOOL,
  BlockId.GREEN_WOOL,
  BlockId.YELLOW_WOOL,
  BlockId.BLACK_WOOL,
];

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
// Furnace / Blast Furnace / Smoker Smelting Table
// =========================================================================

export type FurnaceKind = 'furnace' | 'blast_furnace' | 'smoker';

export interface SmeltingEntry {
  outputId: BlockId;
  count: number;
  allowedFurnaces: readonly FurnaceKind[];
  xp: number;
}

const FURNACE_ONLY: readonly FurnaceKind[] = ['furnace'];
const ORE_FURNACES: readonly FurnaceKind[] = ['furnace', 'blast_furnace'];
const FOOD_FURNACES: readonly FurnaceKind[] = ['furnace', 'smoker'];

const SMELTING_TABLE: Readonly<Partial<Record<BlockId, SmeltingEntry>>> = {
  // Raw Ores & Metal/Mineral Ores (Furnace + Blast Furnace)
  [BlockId.RAW_COPPER]: { outputId: BlockId.COPPER_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.COPPER_ORE]: { outputId: BlockId.COPPER_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.DEEPSLATE_COPPER_ORE]: { outputId: BlockId.COPPER_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.RAW_IRON]: { outputId: BlockId.IRON_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.IRON_ORE]: { outputId: BlockId.IRON_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.DEEPSLATE_IRON_ORE]: { outputId: BlockId.IRON_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.RAW_GOLD]: { outputId: BlockId.GOLD_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.GOLD_ORE]: { outputId: BlockId.GOLD_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.DEEPSLATE_GOLD_ORE]: { outputId: BlockId.GOLD_INGOT, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.COAL_ORE]: { outputId: BlockId.COAL, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.1 },
  [BlockId.DEEPSLATE_COAL_ORE]: { outputId: BlockId.COAL, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.1 },
  [BlockId.REDSTONE_ORE]: { outputId: BlockId.REDSTONE_DUST, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.DEEPSLATE_REDSTONE_ORE]: { outputId: BlockId.REDSTONE_DUST, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.7 },
  [BlockId.DIAMOND_ORE]: { outputId: BlockId.DIAMOND, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.DEEPSLATE_DIAMOND_ORE]: { outputId: BlockId.DIAMOND, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.EMERALD_ORE]: { outputId: BlockId.EMERALD, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.DEEPSLATE_EMERALD_ORE]: { outputId: BlockId.EMERALD, count: 1, allowedFurnaces: ORE_FURNACES, xp: 1.0 },
  [BlockId.LAPIS_ORE]: { outputId: BlockId.LAPIS_LAZULI, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.2 },
  [BlockId.DEEPSLATE_LAPIS_ORE]: { outputId: BlockId.LAPIS_LAZULI, count: 1, allowedFurnaces: ORE_FURNACES, xp: 0.2 },

  // Foods (Furnace + Smoker)
  [BlockId.RAW_BEEF]: { outputId: BlockId.COOKED_BEEF, count: 1, allowedFurnaces: FOOD_FURNACES, xp: 0.35 },
  [BlockId.RAW_PORKCHOP]: { outputId: BlockId.COOKED_PORKCHOP, count: 1, allowedFurnaces: FOOD_FURNACES, xp: 0.35 },
  [BlockId.RAW_CHICKEN]: { outputId: BlockId.COOKED_CHICKEN, count: 1, allowedFurnaces: FOOD_FURNACES, xp: 0.35 },
  [BlockId.POTATO]: { outputId: BlockId.BAKED_POTATO, count: 1, allowedFurnaces: FOOD_FURNACES, xp: 0.35 },

  // General Blocks & Materials (Standard Furnace)
  [BlockId.COBBLESTONE]: { outputId: BlockId.STONE, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.1 },
  [BlockId.STONE]: { outputId: BlockId.SMOOTH_STONE, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.1 },
  [BlockId.COBBLED_DEEPSLATE]: { outputId: BlockId.DEEPSLATE, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.1 },
  [BlockId.SAND]: { outputId: BlockId.GLASS, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.1 },
  [BlockId.CLAY_BALL]: { outputId: BlockId.BRICK_ITEM, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.3 },
  [BlockId.CLAY]: { outputId: BlockId.TERRACOTTA, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.35 },
  [BlockId.OAK_LOG]: { outputId: BlockId.CHARCOAL, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.15 },
  [BlockId.BIRCH_LOG]: { outputId: BlockId.CHARCOAL, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.15 },
  [BlockId.SPRUCE_LOG]: { outputId: BlockId.CHARCOAL, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.15 },
  [BlockId.WET_SPONGE]: { outputId: BlockId.SPONGE, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.15 },
  [BlockId.NETHERRACK]: { outputId: BlockId.BRICK_ITEM, count: 1, allowedFurnaces: FURNACE_ONLY, xp: 0.1 },
};

/**
 * Resolves the Furnace / Blast Furnace / Smoker smelting output for `inputId`.
 * - `'furnace'` smelts all ores, foods, and blocks.
 * - `'blast_furnace'` restricts smelting to ores and raw metals (2× speed).
 * - `'smoker'` restricts smelting to raw foods (2× speed).
 */
export function getSmeltingResult(
  inputId: BlockId | number,
  furnaceKind: FurnaceKind = 'furnace',
): { outputId: BlockId; count: number } | null {
  const entry = SMELTING_TABLE[inputId as BlockId];
  if (!entry) return null;
  if (!entry.allowedFurnaces.includes(furnaceKind)) return null;
  return { outputId: entry.outputId, count: entry.count };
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

type IngredientInput = [BlockId, number] | CraftingIngredient;

interface RecipeFlags {
  requiresCraftingTable?: boolean;
  isSmeltingOnly?: boolean;
}

function anyPlanks(count: number): CraftingIngredient {
  return {
    blockId: BlockId.OAK_PLANKS,
    count,
    acceptAnyOf: ANY_PLANKS,
    label: '任意木板',
  };
}

function anyLog(count: number): CraftingIngredient {
  return {
    blockId: BlockId.OAK_LOG,
    count,
    acceptAnyOf: ANY_LOG,
    label: '任意原木',
  };
}

function anyWool(count: number): CraftingIngredient {
  return {
    blockId: BlockId.RED_WOOL,
    count,
    acceptAnyOf: ANY_WOOL,
    label: '任意羊毛',
  };
}

function r(
  id: string,
  name: string,
  category: CraftingCategory,
  ingredients: IngredientInput[],
  outputId: BlockId,
  outputCount: number = 1,
  flags: RecipeFlags = {},
): CraftingRecipe {
  const isSmelting = flags.isSmeltingOnly ?? category === 'smelting';
  return {
    id,
    name,
    category,
    ingredients: ingredients.map((entry) =>
      Array.isArray(entry) ? { blockId: entry[0], count: entry[1] } : entry,
    ),
    output: { blockId: outputId, count: outputCount },
    requiresCraftingTable: flags.requiresCraftingTable ?? !isSmelting,
    isSmeltingOnly: isSmelting,
  };
}

const POCKET: RecipeFlags = { requiresCraftingTable: false };
const TABLE: RecipeFlags = { requiresCraftingTable: true };
const SMELT: RecipeFlags = { requiresCraftingTable: false, isSmeltingOnly: true };

function buildCraftingRecipes(): CraftingRecipe[] {
  const recipes: CraftingRecipe[] = [
    // =========================================================================
    // 1. Smelting & Cooking Recipes (`smelting`, isSmeltingOnly: true)
    // =========================================================================
    r('smelt_raw_copper', '熔炼铜锭（粗铜）', 'smelting', [[BlockId.RAW_COPPER, 1]], BlockId.COPPER_INGOT, 1, SMELT),
    r('smelt_copper_ore', '熔炼铜锭（铜矿石）', 'smelting', [[BlockId.COPPER_ORE, 1]], BlockId.COPPER_INGOT, 1, SMELT),
    r('smelt_deepslate_copper_ore', '熔炼铜锭（深层铜矿石）', 'smelting', [[BlockId.DEEPSLATE_COPPER_ORE, 1]], BlockId.COPPER_INGOT, 1, SMELT),
    r('smelt_raw_iron', '熔炼铁锭（粗铁）', 'smelting', [[BlockId.RAW_IRON, 1]], BlockId.IRON_INGOT, 1, SMELT),
    r('smelt_iron_ore', '熔炼铁锭（铁矿石）', 'smelting', [[BlockId.IRON_ORE, 1]], BlockId.IRON_INGOT, 1, SMELT),
    r('smelt_deepslate_iron_ore', '熔炼铁锭（深层铁矿石）', 'smelting', [[BlockId.DEEPSLATE_IRON_ORE, 1]], BlockId.IRON_INGOT, 1, SMELT),
    r('smelt_raw_gold', '熔炼金锭（粗金）', 'smelting', [[BlockId.RAW_GOLD, 1]], BlockId.GOLD_INGOT, 1, SMELT),
    r('smelt_gold_ore', '熔炼金锭（金矿石）', 'smelting', [[BlockId.GOLD_ORE, 1]], BlockId.GOLD_INGOT, 1, SMELT),
    r('smelt_deepslate_gold_ore', '熔炼金锭（深层金矿石）', 'smelting', [[BlockId.DEEPSLATE_GOLD_ORE, 1]], BlockId.GOLD_INGOT, 1, SMELT),
    r('smelt_stone', '烧制岩层石', 'smelting', [[BlockId.COBBLESTONE, 1]], BlockId.STONE, 1, SMELT),
    r('smelt_smooth_stone', '烧制平滑石头', 'smelting', [[BlockId.STONE, 1]], BlockId.SMOOTH_STONE, 1, SMELT),
    r('smelt_deepslate', '烧制深板岩', 'smelting', [[BlockId.COBBLED_DEEPSLATE, 1]], BlockId.DEEPSLATE, 1, SMELT),
    r('smelt_glass', '烧制晶透玻璃', 'smelting', [[BlockId.SAND, 1]], BlockId.GLASS, 1, SMELT),
    r('smelt_brick', '烧制红砖', 'smelting', [[BlockId.CLAY_BALL, 1]], BlockId.BRICK_ITEM, 1, SMELT),
    r('smelt_terracotta', '烧制陶瓦', 'smelting', [[BlockId.CLAY, 1]], BlockId.TERRACOTTA, 1, SMELT),
    r('smelt_charcoal_oak', '烧制木炭（任意原木）', 'smelting', [anyLog(1)], BlockId.CHARCOAL, 1, SMELT),
    r('smelt_wet_sponge', '烘干湿海绵', 'smelting', [[BlockId.WET_SPONGE, 1]], BlockId.SPONGE, 1, SMELT),
    r('smelt_cooked_beef', '烤熟牛排', 'smelting', [[BlockId.RAW_BEEF, 1]], BlockId.COOKED_BEEF, 1, SMELT),
    r('smelt_cooked_porkchop', '烤熟猪排', 'smelting', [[BlockId.RAW_PORKCHOP, 1]], BlockId.COOKED_PORKCHOP, 1, SMELT),
    r('smelt_cooked_chicken', '烤熟鸡肉', 'smelting', [[BlockId.RAW_CHICKEN, 1]], BlockId.COOKED_CHICKEN, 1, SMELT),
    r('smelt_baked_potato', '烤马铃薯', 'smelting', [[BlockId.POTATO, 1]], BlockId.BAKED_POTATO, 1, SMELT),

    // =========================================================================
    // 2. Copper Ingot Synthesis, Decomposition & Lightning Rod (`copper`)
    // =========================================================================
    r('craft_copper_block', '铜块', 'copper', [[BlockId.COPPER_INGOT, 9]], BlockId.COPPER_BLOCK, 1, TABLE),
    r('decompose_copper_block', '分解铜块 → 铜锭', 'copper', [[BlockId.COPPER_BLOCK, 1]], BlockId.COPPER_INGOT, 9, POCKET),
    r('craft_raw_copper_block', '粗铜块', 'copper', [[BlockId.RAW_COPPER, 9]], BlockId.RAW_COPPER_BLOCK, 1, TABLE),
    r('decompose_raw_copper_block', '分解粗铜块 → 粗铜', 'copper', [[BlockId.RAW_COPPER_BLOCK, 1]], BlockId.RAW_COPPER, 9, POCKET),
    r('craft_lightning_rod', '避雷针', 'copper', [[BlockId.COPPER_INGOT, 3]], BlockId.LIGHTNING_ROD, 1, TABLE),

    // =========================================================================
    // 3. Essentials, Workstations & Building Blocks (`building`)
    // =========================================================================
    // 2×2 Pocket Basics
    r('craft_oak_planks', '橡木木板', 'building', [[BlockId.OAK_LOG, 1]], BlockId.OAK_PLANKS, 4, POCKET),
    r('craft_birch_planks', '白桦木板', 'building', [[BlockId.BIRCH_LOG, 1]], BlockId.BIRCH_PLANKS, 4, POCKET),
    r('craft_spruce_planks', '云杉木板', 'building', [[BlockId.SPRUCE_LOG, 1]], BlockId.SPRUCE_PLANKS, 4, POCKET),
    r('craft_sticks_oak', '木棍', 'building', [anyPlanks(2)], BlockId.STICK, 4, POCKET),
    r('craft_crafting_table', '工作台', 'building', [anyPlanks(4)], BlockId.CRAFTING_TABLE, 1, POCKET),
    r('craft_torch_coal', '火把（煤炭）', 'building', [[BlockId.COAL, 1], [BlockId.STICK, 1]], BlockId.TORCH, 4, POCKET),
    r('craft_torch_charcoal', '火把（木炭）', 'building', [[BlockId.CHARCOAL, 1], [BlockId.STICK, 1]], BlockId.TORCH, 4, POCKET),
    r('craft_bricks', '陶土砖', 'building', [[BlockId.BRICK_ITEM, 4]], BlockId.BRICKS, 1, POCKET),
    r('craft_stone_bricks', '石砖', 'building', [[BlockId.STONE, 4]], BlockId.STONE_BRICKS, 4, POCKET),
    r('craft_sandstone', '砂岩', 'building', [[BlockId.SAND, 4]], BlockId.SANDSTONE, 1, POCKET),
    r('craft_quartz_block', '石英块', 'building', [[BlockId.QUARTZ, 4]], BlockId.QUARTZ_BLOCK, 1, POCKET),
    r('craft_glowstone', '荧石', 'building', [[BlockId.GLOWSTONE_DUST, 4]], BlockId.GLOWSTONE, 1, POCKET),
    r('craft_white_wool', '白色羊毛', 'building', [[BlockId.STRING, 4]], BlockId.WHITE_WOOL, 1, POCKET),
    r('craft_clay_block', '黏土块', 'building', [[BlockId.CLAY_BALL, 4]], BlockId.CLAY, 1, POCKET),
    r('craft_snow_block', '雪块', 'building', [[BlockId.SNOWBALL, 4]], BlockId.SNOW_BLOCK, 1, POCKET),
    r('craft_jack_o_lantern', '南瓜灯', 'building', [[BlockId.PUMPKIN, 1], [BlockId.TORCH, 1]], BlockId.JACK_O_LANTERN, 1, POCKET),
    r('craft_book', '书', 'building', [[BlockId.PAPER, 3], [BlockId.LEATHER, 1]], BlockId.BOOK, 1, POCKET),
    r('craft_bone_meal', '骨粉', 'building', [[BlockId.BONE, 1]], BlockId.BONE_MEAL, 3, POCKET),
    // 3×3 Crafting Table Workstations & Architecture
    r('craft_furnace', '熔炉', 'building', [[BlockId.COBBLESTONE, 8]], BlockId.FURNACE, 1, TABLE),
    r('craft_blast_furnace', '高炉', 'building', [[BlockId.IRON_INGOT, 5], [BlockId.FURNACE, 1], [BlockId.SMOOTH_STONE, 3]], BlockId.BLAST_FURNACE, 1, TABLE),
    r('craft_smoker', '烟熏炉', 'building', [anyLog(4), [BlockId.FURNACE, 1]], BlockId.SMOKER, 1, TABLE),
    r('craft_red_bed', '红色床', 'building', [anyWool(3), anyPlanks(3)], BlockId.RED_BED, 1, TABLE),
    r('craft_chest', '储物箱', 'building', [anyPlanks(8)], BlockId.CHEST, 1, TABLE),
    r('craft_anvil', '铁砧', 'building', [[BlockId.IRON_BLOCK, 3], [BlockId.IRON_INGOT, 4]], BlockId.ANVIL, 1, TABLE),
    r('craft_stonecutter', '切石机', 'building', [[BlockId.IRON_INGOT, 1], [BlockId.STONE, 3]], BlockId.STONECUTTER, 1, TABLE),
    r('craft_enchanting_table', '附魔台', 'building', [[BlockId.BOOK, 1], [BlockId.DIAMOND, 2], [BlockId.OBSIDIAN, 4]], BlockId.ENCHANTING_TABLE, 1, TABLE),
    r('craft_bookshelf', '书架', 'building', [anyPlanks(6), [BlockId.BOOK, 3]], BlockId.BOOKSHELF, 1, TABLE),
    r('craft_soul_torch', '灵魂火把', 'building', [[BlockId.COAL, 1], [BlockId.STICK, 1], [BlockId.SOUL_SAND, 1]], BlockId.SOUL_TORCH, 4, TABLE),
    r('craft_lantern', '灯笼', 'building', [[BlockId.TORCH, 1], [BlockId.IRON_INGOT, 2]], BlockId.LANTERN, 1, TABLE),
    r('craft_soul_lantern', '灵魂灯笼', 'building', [[BlockId.SOUL_TORCH, 1], [BlockId.IRON_INGOT, 2]], BlockId.SOUL_LANTERN, 1, TABLE),
    r('craft_glow_lantern', '黄铜辉光灯', 'building', [[BlockId.TORCH, 1], [BlockId.COPPER_INGOT, 4], [BlockId.GLASS, 4]], BlockId.GLOW_LANTERN, 1, TABLE),
    r('craft_campfire', '营火', 'building', [[BlockId.STICK, 3], [BlockId.COAL, 1], anyLog(3)], BlockId.CAMPFIRE, 1, TABLE),
    r('craft_ladder', '梯子', 'building', [[BlockId.STICK, 7]], BlockId.LADDER, 3, TABLE),
    r('craft_oak_fence', '橡木栅栏', 'building', [anyPlanks(4), [BlockId.STICK, 2]], BlockId.OAK_FENCE, 3, TABLE),
    r('craft_glass_pane', '玻璃板', 'building', [[BlockId.GLASS, 6]], BlockId.GLASS_PANE, 16, TABLE),
    r('craft_iron_bars', '铁栏杆', 'building', [[BlockId.IRON_INGOT, 6]], BlockId.IRON_BARS, 16, TABLE),
    r('craft_hay_bale', '干草块', 'building', [[BlockId.WHEAT, 9]], BlockId.HAY_BALE, 1, TABLE),
    r('decompose_hay_bale', '分解干草块 → 小麦', 'building', [[BlockId.HAY_BALE, 1]], BlockId.WHEAT, 9, POCKET),
    r('craft_paper', '纸', 'building', [[BlockId.SUGAR_CANE, 3]], BlockId.PAPER, 3, TABLE),
    r('craft_oak_slab', '橡木台阶', 'building', [anyPlanks(3)], BlockId.OAK_SLAB, 6, TABLE),
    r('craft_cobblestone_slab', '圆石台阶', 'building', [[BlockId.COBBLESTONE, 3]], BlockId.COBBLESTONE_SLAB, 6, TABLE),
    r('craft_stone_brick_slab', '石砖台阶', 'building', [[BlockId.STONE_BRICKS, 3]], BlockId.STONE_BRICK_SLAB, 6, TABLE),
    r('craft_oak_stairs', '橡木楼梯', 'building', [anyPlanks(6)], BlockId.OAK_STAIRS, 4, TABLE),
    r('craft_cobblestone_stairs', '圆石楼梯', 'building', [[BlockId.COBBLESTONE, 6]], BlockId.COBBLESTONE_STAIRS, 4, TABLE),
    r('craft_stone_brick_stairs', '石砖楼梯', 'building', [[BlockId.STONE_BRICKS, 6]], BlockId.STONE_BRICK_STAIRS, 4, TABLE),
    // Storage Blocks (3×3) & Unpacking (1×1 pocket)
    r('craft_iron_block', '铁块', 'building', [[BlockId.IRON_INGOT, 9]], BlockId.IRON_BLOCK, 1, TABLE),
    r('decompose_iron_block', '分解铁块 → 铁锭', 'building', [[BlockId.IRON_BLOCK, 1]], BlockId.IRON_INGOT, 9, POCKET),
    r('craft_gold_block', '金块', 'building', [[BlockId.GOLD_INGOT, 9]], BlockId.GOLD_BLOCK, 1, TABLE),
    r('decompose_gold_block', '分解金块 → 金锭', 'building', [[BlockId.GOLD_BLOCK, 1]], BlockId.GOLD_INGOT, 9, POCKET),
    r('craft_diamond_block', '钻石块', 'building', [[BlockId.DIAMOND, 9]], BlockId.DIAMOND_BLOCK, 1, TABLE),
    r('decompose_diamond_block', '分解钻石块 → 钻石', 'building', [[BlockId.DIAMOND_BLOCK, 1]], BlockId.DIAMOND, 9, POCKET),
    r('craft_emerald_block', '绿宝石块', 'building', [[BlockId.EMERALD, 9]], BlockId.EMERALD_BLOCK, 1, TABLE),
    r('decompose_emerald_block', '分解绿宝石块 → 绿宝石', 'building', [[BlockId.EMERALD_BLOCK, 1]], BlockId.EMERALD, 9, POCKET),
    r('craft_lapis_block', '青金石块', 'building', [[BlockId.LAPIS_LAZULI, 9]], BlockId.LAPIS_BLOCK, 1, TABLE),
    r('decompose_lapis_block', '分解青金石块 → 青金石', 'building', [[BlockId.LAPIS_BLOCK, 1]], BlockId.LAPIS_LAZULI, 9, POCKET),
    r('craft_coal_block', '煤炭块', 'building', [[BlockId.COAL, 9]], BlockId.COAL_BLOCK, 1, TABLE),
    r('decompose_coal_block', '分解煤炭块 → 煤炭', 'building', [[BlockId.COAL_BLOCK, 1]], BlockId.COAL, 9, POCKET),

    // =========================================================================
    // 4. Tools, Weapons & Utility Gear (`tools`)
    // =========================================================================
    // Existing Phase 3–4 Copper & Utility Tools (IDs preserved)
    r('craft_spyglass', '望远镜', 'tools', [[BlockId.COPPER_INGOT, 2], [BlockId.GLASS, 1]], BlockId.SPYGLASS, 1, TABLE),
    r('craft_spyglass_amethyst', '望远镜（紫晶工艺）', 'tools', [[BlockId.COPPER_INGOT, 2], [BlockId.AMETHYST_SHARD, 1]], BlockId.SPYGLASS, 1, TABLE),
    r('craft_copper_axe', '铜斧', 'tools', [[BlockId.COPPER_INGOT, 3], anyPlanks(2)], BlockId.COPPER_AXE, 1, TABLE),
    r('craft_copper_pickaxe', '铜镐', 'tools', [[BlockId.COPPER_INGOT, 3], anyPlanks(2)], BlockId.COPPER_PICKAXE, 1, TABLE),
    r('craft_flint_and_steel', '打火石', 'tools', [[BlockId.COBBLESTONE, 1], [BlockId.COPPER_INGOT, 1]], BlockId.FLINT_AND_STEEL, 1, POCKET),
    r('craft_flint_and_steel_iron', '打火石（精铁）', 'tools', [[BlockId.IRON_INGOT, 1], [BlockId.FLINT, 1]], BlockId.FLINT_AND_STEEL, 1, POCKET),
    r('craft_leather_boots', '防陷雪靴', 'tools', [[BlockId.SNOW_BLOCK, 4], anyPlanks(2)], BlockId.LEATHER_BOOTS, 1, TABLE),

    // Wooden Tools (accept ANY_PLANKS!)
    r('craft_wooden_pickaxe', '木镐', 'tools', [anyPlanks(3), [BlockId.STICK, 2]], BlockId.WOODEN_PICKAXE, 1, TABLE),
    r('craft_wooden_axe', '木斧', 'tools', [anyPlanks(3), [BlockId.STICK, 2]], BlockId.WOODEN_AXE, 1, TABLE),
    r('craft_wooden_shovel', '木锹', 'tools', [anyPlanks(1), [BlockId.STICK, 2]], BlockId.WOODEN_SHOVEL, 1, TABLE),
    r('craft_wooden_sword', '木剑', 'tools', [anyPlanks(2), [BlockId.STICK, 1]], BlockId.WOODEN_SWORD, 1, TABLE),
    r('craft_wooden_hoe', '木锄', 'tools', [anyPlanks(2), [BlockId.STICK, 2]], BlockId.WOODEN_HOE, 1, TABLE),

    // Stone Tools
    r('craft_stone_pickaxe', '石镐', 'tools', [[BlockId.COBBLESTONE, 3], [BlockId.STICK, 2]], BlockId.STONE_PICKAXE, 1, TABLE),
    r('craft_stone_axe', '石斧', 'tools', [[BlockId.COBBLESTONE, 3], [BlockId.STICK, 2]], BlockId.STONE_AXE, 1, TABLE),
    r('craft_stone_shovel', '石锹', 'tools', [[BlockId.COBBLESTONE, 1], [BlockId.STICK, 2]], BlockId.STONE_SHOVEL, 1, TABLE),
    r('craft_stone_sword', '石剑', 'tools', [[BlockId.COBBLESTONE, 2], [BlockId.STICK, 1]], BlockId.STONE_SWORD, 1, TABLE),
    r('craft_stone_hoe', '石锄', 'tools', [[BlockId.COBBLESTONE, 2], [BlockId.STICK, 2]], BlockId.STONE_HOE, 1, TABLE),

    // Iron Tools
    r('craft_iron_pickaxe', '铁镐', 'tools', [[BlockId.IRON_INGOT, 3], [BlockId.STICK, 2]], BlockId.IRON_PICKAXE, 1, TABLE),
    r('craft_iron_axe', '铁斧', 'tools', [[BlockId.IRON_INGOT, 3], [BlockId.STICK, 2]], BlockId.IRON_AXE, 1, TABLE),
    r('craft_iron_shovel', '铁锹', 'tools', [[BlockId.IRON_INGOT, 1], [BlockId.STICK, 2]], BlockId.IRON_SHOVEL, 1, TABLE),
    r('craft_iron_sword', '铁剑', 'tools', [[BlockId.IRON_INGOT, 2], [BlockId.STICK, 1]], BlockId.IRON_SWORD, 1, TABLE),
    r('craft_iron_hoe', '铁锄', 'tools', [[BlockId.IRON_INGOT, 2], [BlockId.STICK, 2]], BlockId.IRON_HOE, 1, TABLE),

    // Golden Tools
    r('craft_golden_pickaxe', '金镐', 'tools', [[BlockId.GOLD_INGOT, 3], [BlockId.STICK, 2]], BlockId.GOLDEN_PICKAXE, 1, TABLE),
    r('craft_golden_axe', '金斧', 'tools', [[BlockId.GOLD_INGOT, 3], [BlockId.STICK, 2]], BlockId.GOLDEN_AXE, 1, TABLE),
    r('craft_golden_shovel', '金锹', 'tools', [[BlockId.GOLD_INGOT, 1], [BlockId.STICK, 2]], BlockId.GOLDEN_SHOVEL, 1, TABLE),
    r('craft_golden_sword', '金剑', 'tools', [[BlockId.GOLD_INGOT, 2], [BlockId.STICK, 1]], BlockId.GOLDEN_SWORD, 1, TABLE),
    r('craft_golden_hoe', '金锄', 'tools', [[BlockId.GOLD_INGOT, 2], [BlockId.STICK, 2]], BlockId.GOLDEN_HOE, 1, TABLE),

    // Diamond Tools
    r('craft_diamond_pickaxe', '钻石镐', 'tools', [[BlockId.DIAMOND, 3], [BlockId.STICK, 2]], BlockId.DIAMOND_PICKAXE, 1, TABLE),
    r('craft_diamond_axe', '钻石斧', 'tools', [[BlockId.DIAMOND, 3], [BlockId.STICK, 2]], BlockId.DIAMOND_AXE, 1, TABLE),
    r('craft_diamond_shovel', '钻石锹', 'tools', [[BlockId.DIAMOND, 1], [BlockId.STICK, 2]], BlockId.DIAMOND_SHOVEL, 1, TABLE),
    r('craft_diamond_sword', '钻石剑', 'tools', [[BlockId.DIAMOND, 2], [BlockId.STICK, 1]], BlockId.DIAMOND_SWORD, 1, TABLE),
    r('craft_diamond_hoe', '钻石锄', 'tools', [[BlockId.DIAMOND, 2], [BlockId.STICK, 2]], BlockId.DIAMOND_HOE, 1, TABLE),

    // Special Tools, Ranged & Buckets
    r('craft_shears', '剪刀', 'tools', [[BlockId.IRON_INGOT, 2]], BlockId.SHEARS, 1, POCKET),
    r('craft_bow', '弓', 'tools', [[BlockId.STICK, 3], [BlockId.STRING, 3]], BlockId.BOW, 1, TABLE),
    r('craft_arrow', '箭', 'tools', [[BlockId.FLINT, 1], [BlockId.STICK, 1], [BlockId.FEATHER, 1]], BlockId.ARROW, 4, TABLE),
    r('craft_bucket', '铁桶', 'tools', [[BlockId.IRON_INGOT, 3]], BlockId.BUCKET, 1, TABLE),
    r('craft_shield', '盾牌', 'tools', [anyPlanks(6), [BlockId.IRON_INGOT, 1]], BlockId.SHIELD, 1, TABLE),
    r('craft_clock', '时钟', 'tools', [[BlockId.GOLD_INGOT, 4], [BlockId.REDSTONE_DUST, 1]], BlockId.CLOCK, 1, TABLE),
    r('craft_compass', '指南针', 'tools', [[BlockId.IRON_INGOT, 4], [BlockId.REDSTONE_DUST, 1]], BlockId.COMPASS, 1, TABLE),

    // =========================================================================
    // 5. Full Armor Tiers (`armor`, all 3×3 Crafting Table)
    // =========================================================================
    r('craft_leather_helmet', '皮革头盔', 'armor', [[BlockId.LEATHER, 5]], BlockId.LEATHER_HELMET, 1, TABLE),
    r('craft_leather_chestplate', '皮革胸甲', 'armor', [[BlockId.LEATHER, 8]], BlockId.LEATHER_CHESTPLATE, 1, TABLE),
    r('craft_leather_leggings', '皮革护腿', 'armor', [[BlockId.LEATHER, 7]], BlockId.LEATHER_LEGGINGS, 1, TABLE),
    r('craft_leather_boots_hide', '防陷雪靴（皮革）', 'armor', [[BlockId.LEATHER, 4]], BlockId.LEATHER_BOOTS, 1, TABLE),

    r('craft_iron_helmet', '铁头盔', 'armor', [[BlockId.IRON_INGOT, 5]], BlockId.IRON_HELMET, 1, TABLE),
    r('craft_iron_chestplate', '铁胸甲', 'armor', [[BlockId.IRON_INGOT, 8]], BlockId.IRON_CHESTPLATE, 1, TABLE),
    r('craft_iron_leggings', '铁护腿', 'armor', [[BlockId.IRON_INGOT, 7]], BlockId.IRON_LEGGINGS, 1, TABLE),
    r('craft_iron_boots', '铁靴子', 'armor', [[BlockId.IRON_INGOT, 4]], BlockId.IRON_BOOTS, 1, TABLE),

    r('craft_golden_helmet', '金头盔', 'armor', [[BlockId.GOLD_INGOT, 5]], BlockId.GOLDEN_HELMET, 1, TABLE),
    r('craft_golden_chestplate', '金胸甲', 'armor', [[BlockId.GOLD_INGOT, 8]], BlockId.GOLDEN_CHESTPLATE, 1, TABLE),
    r('craft_golden_leggings', '金护腿', 'armor', [[BlockId.GOLD_INGOT, 7]], BlockId.GOLDEN_LEGGINGS, 1, TABLE),
    r('craft_golden_boots', '金靴子', 'armor', [[BlockId.GOLD_INGOT, 4]], BlockId.GOLDEN_BOOTS, 1, TABLE),

    r('craft_diamond_helmet', '钻石头盔', 'armor', [[BlockId.DIAMOND, 5]], BlockId.DIAMOND_HELMET, 1, TABLE),
    r('craft_diamond_chestplate', '钻石胸甲', 'armor', [[BlockId.DIAMOND, 8]], BlockId.DIAMOND_CHESTPLATE, 1, TABLE),
    r('craft_diamond_leggings', '钻石护腿', 'armor', [[BlockId.DIAMOND, 7]], BlockId.DIAMOND_LEGGINGS, 1, TABLE),
    r('craft_diamond_boots', '钻石靴子', 'armor', [[BlockId.DIAMOND, 4]], BlockId.DIAMOND_BOOTS, 1, TABLE),

    // =========================================================================
    // 6. Food & Cooking Craft (`food`)
    // =========================================================================
    r('craft_bread', '面包', 'food', [[BlockId.WHEAT, 3]], BlockId.BREAD, 1, TABLE),
    r('craft_cookie', '曲奇', 'food', [[BlockId.WHEAT, 2], [BlockId.SUGAR, 1]], BlockId.COOKIE, 8, TABLE),
    r('craft_pumpkin_pie', '南瓜派', 'food', [[BlockId.PUMPKIN, 1], [BlockId.SUGAR, 1]], BlockId.PUMPKIN_PIE, 1, POCKET),
    r('craft_golden_apple', '金苹果', 'food', [[BlockId.APPLE, 1], [BlockId.GOLD_INGOT, 8]], BlockId.GOLDEN_APPLE, 1, TABLE),
    r('craft_enchanted_golden_apple', '附魔金苹果', 'food', [[BlockId.APPLE, 1], [BlockId.GOLD_BLOCK, 8]], BlockId.ENCHANTED_GOLDEN_APPLE, 1, TABLE),
    r('craft_golden_carrot', '金胡萝卜', 'food', [[BlockId.CARROT, 1], [BlockId.GOLD_INGOT, 1]], BlockId.GOLDEN_CARROT, 1, TABLE),
    r('craft_sugar', '糖', 'food', [[BlockId.SUGAR_CANE, 1]], BlockId.SUGAR, 1, POCKET),
    r('craft_honey_bottle', '蜂蜜瓶（分解蜂蜜块）', 'food', [[BlockId.HONEY_BLOCK, 1], [BlockId.GLASS_BOTTLE, 4]], BlockId.HONEY_BOTTLE, 4, POCKET),
    r('craft_honey_bottle_comb', '蜂蜜瓶（蜜脾提取）', 'food', [[BlockId.HONEYCOMB, 2], [BlockId.GLASS_BOTTLE, 1]], BlockId.HONEY_BOTTLE, 1, POCKET),

    // =========================================================================
    // 7. Brewing Stand, Ingredients & Potions (`brewing`)
    // =========================================================================
    r('craft_brewing_stand', '酿造台', 'brewing', [[BlockId.BLAZE_POWDER, 1], [BlockId.COBBLESTONE, 3]], BlockId.BREWING_STAND, 1, TABLE),
    r('craft_glass_bottle', '玻璃瓶', 'brewing', [[BlockId.GLASS, 3]], BlockId.GLASS_BOTTLE, 3, TABLE),
    r('craft_water_bottle', '装满水瓶', 'brewing', [[BlockId.GLASS_BOTTLE, 1]], BlockId.WATER_BOTTLE, 1, POCKET),
    r('craft_magma_cream', '岩浆膏', 'brewing', [[BlockId.BLAZE_POWDER, 1], [BlockId.SLIMEBALL, 1]], BlockId.MAGMA_CREAM, 1, POCKET),
    r('craft_glistering_melon', '闪烁的西瓜片', 'brewing', [[BlockId.MELON_SLICE, 1], [BlockId.GOLD_INGOT, 1]], BlockId.GLISTERING_MELON, 1, TABLE),
    r('craft_fermented_spider_eye', '发酵蛛眼', 'brewing', [[BlockId.SPIDER_EYE, 1], [BlockId.SUGAR, 1]], BlockId.FERMENTED_SPIDER_EYE, 1, POCKET),
    r('brew_awkward_potion', '酿造粗制药水', 'brewing', [[BlockId.WATER_BOTTLE, 1], [BlockId.NETHER_WART, 1]], BlockId.AWKWARD_POTION, 1, TABLE),
    r('brew_potion_healing', '酿造治疗药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.GLISTERING_MELON, 1]], BlockId.POTION_HEALING, 1, TABLE),
    r('brew_potion_regeneration', '酿造再生药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.GHAST_TEAR, 1]], BlockId.POTION_REGENERATION, 1, TABLE),
    r('brew_potion_swiftness', '酿造迅捷药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.SUGAR, 1]], BlockId.POTION_SWIFTNESS, 1, TABLE),
    r('brew_potion_leaping', '酿造跳跃药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.SLIMEBALL, 1]], BlockId.POTION_LEAPING, 1, TABLE),
    r('brew_potion_strength', '酿造力量药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.BLAZE_POWDER, 1]], BlockId.POTION_STRENGTH, 1, TABLE),
    r('brew_potion_fire_resistance', '酿造抗火药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.MAGMA_CREAM, 1]], BlockId.POTION_FIRE_RESISTANCE, 1, TABLE),
    r('brew_potion_water_breathing', '酿造水肺药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.PUFFERFISH, 1]], BlockId.POTION_WATER_BREATHING, 1, TABLE),
    r('brew_potion_night_vision', '酿造夜视药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.GOLDEN_CARROT, 1]], BlockId.POTION_NIGHT_VISION, 1, TABLE),
    r('brew_potion_slow_falling', '酿造缓降药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.PHANTOM_MEMBRANE, 1]], BlockId.POTION_SLOW_FALLING, 1, TABLE),
    r('brew_potion_invisibility', '酿造隐身药水', 'brewing', [[BlockId.POTION_NIGHT_VISION, 1], [BlockId.FERMENTED_SPIDER_EYE, 1]], BlockId.POTION_INVISIBILITY, 1, TABLE),
    r('brew_potion_turtle_master', '酿造神龟药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.IRON_HELMET, 1]], BlockId.POTION_TURTLE_MASTER, 1, TABLE),
    r('brew_potion_poison', '酿造剧毒药水', 'brewing', [[BlockId.AWKWARD_POTION, 1], [BlockId.SPIDER_EYE, 1]], BlockId.POTION_POISON, 1, TABLE),
    r('brew_potion_weakness', '酿造虚弱药水', 'brewing', [[BlockId.WATER_BOTTLE, 1], [BlockId.FERMENTED_SPIDER_EYE, 1]], BlockId.POTION_WEAKNESS, 1, TABLE),
    r('brew_potion_slowness', '酿造迟缓药水', 'brewing', [[BlockId.POTION_SWIFTNESS, 1], [BlockId.FERMENTED_SPIDER_EYE, 1]], BlockId.POTION_SLOWNESS, 1, TABLE),
  ];

  // =========================================================================
  // Cut Copper (2×2 pocket), Cut Copper Slabs & Stairs (3×3 table)
  // =========================================================================
  for (const set of COPPER_STAGE_SETS) {
    const cutDef = getBlockDef(set.cut);
    const slabDef = getBlockDef(set.slab);
    const stairsDef = getBlockDef(set.stairs);

    recipes.push(
      r(`craft_cut_${set.key}`, cutDef.displayName, 'copper', [[set.block, 4]], set.cut, 4, POCKET),
      r(`craft_slab_${set.key}`, slabDef.displayName, 'copper', [[set.cut, 3]], set.slab, 6, TABLE),
      r(`craft_stairs_${set.key}`, stairsDef.displayName, 'copper', [[set.cut, 6]], set.stairs, 4, TABLE),
    );
  }

  // =========================================================================
  // Beeswax Coating Recipes (2×1 pocket — all 16 unwaxed Copper + 1 Honeycomb)
  // =========================================================================
  for (const unwaxedId of ALL_UNWAXED_COPPER_BLOCKS) {
    const unwaxedDef = getBlockDef(unwaxedId);
    const waxedId = unwaxedDef.waxedVariantId;
    if (waxedId === undefined) continue;
    const waxedDef = getBlockDef(waxedId);

    recipes.push(
      r(`wax_${unwaxedDef.name}`, waxedDef.displayName, 'copper', [[unwaxedId, 1], [BlockId.HONEYCOMB, 1]], waxedId, 1, POCKET),
    );
  }

  // =========================================================================
  // 8. Full MC 1.17 Redstone Component Recipes (`redstone`)
  // =========================================================================
  recipes.push(
    r('craft_redstone_block', '红石块', 'redstone', [[BlockId.REDSTONE_DUST, 9]], BlockId.REDSTONE_BLOCK, 1, TABLE),
    r('decompose_redstone_block', '分解红石块 → 红石粉', 'redstone', [[BlockId.REDSTONE_BLOCK, 1]], BlockId.REDSTONE_DUST, 9, POCKET),
    r('craft_redstone_torch', '红石火把（木板）', 'redstone', [[BlockId.REDSTONE_DUST, 1], anyPlanks(1)], BlockId.REDSTONE_TORCH, 1, POCKET),
    r('craft_redstone_torch_stick', '红石火把', 'redstone', [[BlockId.REDSTONE_DUST, 1], [BlockId.STICK, 1]], BlockId.REDSTONE_TORCH, 1, POCKET),
    r('craft_repeater', '红石中继器', 'redstone', [[BlockId.REDSTONE_TORCH, 2], [BlockId.REDSTONE_DUST, 1], [BlockId.STONE, 3]], BlockId.REPEATER, 1, TABLE),
    r('craft_comparator', '红石比较器', 'redstone', [[BlockId.REDSTONE_TORCH, 3], [BlockId.GLASS, 1], [BlockId.STONE, 3]], BlockId.COMPARATOR, 1, TABLE),
    r('craft_comparator_quartz', '红石比较器（石英）', 'redstone', [[BlockId.REDSTONE_TORCH, 3], [BlockId.QUARTZ, 1], [BlockId.STONE, 3]], BlockId.COMPARATOR, 1, TABLE),
    r('craft_lever', '拉杆', 'redstone', [[BlockId.COBBLESTONE, 1], [BlockId.STICK, 1]], BlockId.LEVER, 1, POCKET),
    r('craft_redstone_lamp', '红石灯', 'redstone', [[BlockId.GLOW_LANTERN, 1], [BlockId.REDSTONE_DUST, 4]], BlockId.REDSTONE_LAMP, 1, TABLE),
    r('craft_redstone_lamp_glowstone', '红石灯（荧石）', 'redstone', [[BlockId.GLOWSTONE, 1], [BlockId.REDSTONE_DUST, 4]], BlockId.REDSTONE_LAMP, 1, TABLE),
    r('craft_stone_button', '石质按钮', 'redstone', [[BlockId.STONE, 1]], BlockId.STONE_BUTTON, 1, POCKET),
    r('craft_oak_button', '橡木按钮', 'redstone', [anyPlanks(1)], BlockId.OAK_BUTTON, 1, POCKET),
    r('craft_stone_pressure_plate', '石质压力板', 'redstone', [[BlockId.STONE, 2]], BlockId.PRESSURE_PLATE, 1, POCKET),
    r('craft_oak_pressure_plate', '橡木压力板', 'redstone', [anyPlanks(2)], BlockId.OAK_PRESSURE_PLATE, 1, POCKET),
    r('craft_light_weighted_plate', '轻质测重压力板', 'redstone', [[BlockId.GOLD_INGOT, 2]], BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE, 1, POCKET),
    r('craft_heavy_weighted_plate', '重质测重压力板', 'redstone', [[BlockId.IRON_INGOT, 2]], BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE, 1, POCKET),
    r('craft_oak_door', '橡木门', 'redstone', [anyPlanks(6)], BlockId.OAK_DOOR, 3, TABLE),
    r('craft_iron_door', '铁门', 'redstone', [[BlockId.IRON_INGOT, 6]], BlockId.IRON_DOOR, 3, TABLE),
    r('craft_oak_trapdoor', '橡木活板门', 'redstone', [anyPlanks(6)], BlockId.OAK_TRAPDOOR, 2, TABLE),
    r('craft_iron_trapdoor', '铁活板门', 'redstone', [[BlockId.IRON_INGOT, 4]], BlockId.IRON_TRAPDOOR, 1, POCKET),
    r('craft_oak_fence_gate', '橡木栅栏门', 'redstone', [[BlockId.STICK, 4], anyPlanks(2)], BlockId.OAK_FENCE_GATE, 1, TABLE),
    r('craft_note_block', '音符盒', 'redstone', [anyPlanks(8), [BlockId.REDSTONE_DUST, 1]], BlockId.NOTE_BLOCK, 1, TABLE),
    r('craft_piston', '活塞', 'redstone', [anyPlanks(3), [BlockId.COBBLESTONE, 4], [BlockId.IRON_INGOT, 1], [BlockId.REDSTONE_DUST, 1]], BlockId.PISTON, 1, TABLE),
    r('craft_sticky_piston', '粘性活塞', 'redstone', [[BlockId.PISTON, 1], [BlockId.SLIMEBALL, 1]], BlockId.STICKY_PISTON, 1, POCKET),
    r('craft_observer', '侦测器', 'redstone', [[BlockId.COBBLESTONE, 6], [BlockId.REDSTONE_DUST, 2], [BlockId.QUARTZ, 1]], BlockId.OBSERVER, 1, TABLE),
    r('craft_hopper', '漏斗', 'redstone', [[BlockId.IRON_INGOT, 5], [BlockId.CHEST, 1]], BlockId.HOPPER, 1, TABLE),
    r('craft_slime_block', '粘液块', 'redstone', [[BlockId.SLIMEBALL, 9]], BlockId.SLIME_BLOCK, 1, TABLE),
    r('decompose_slime_block', '分解粘液块 → 粘液球', 'redstone', [[BlockId.SLIME_BLOCK, 1]], BlockId.SLIMEBALL, 9, POCKET),
    r('craft_honey_block', '蜂蜜块', 'redstone', [[BlockId.HONEY_BOTTLE, 4]], BlockId.HONEY_BLOCK, 1, POCKET),
    r('craft_tnt', 'TNT 炸药', 'redstone', [[BlockId.GUNPOWDER, 5], [BlockId.SAND, 4]], BlockId.TNT, 1, TABLE),
    r('craft_dispenser', '发射器', 'redstone', [[BlockId.COBBLESTONE, 7], [BlockId.BOW, 1], [BlockId.REDSTONE_DUST, 1]], BlockId.DISPENSER, 1, TABLE),
    r('craft_dropper', '投掷器', 'redstone', [[BlockId.COBBLESTONE, 7], [BlockId.REDSTONE_DUST, 1]], BlockId.DROPPER, 1, TABLE),
    r('craft_daylight_detector', '阳光探测器', 'redstone', [[BlockId.GLASS, 3], [BlockId.QUARTZ, 3], [BlockId.OAK_SLAB, 3]], BlockId.DAYLIGHT_DETECTOR, 1, TABLE),
    r('craft_target', '标靶', 'redstone', [[BlockId.HAY_BALE, 1], [BlockId.REDSTONE_DUST, 4]], BlockId.TARGET, 1, TABLE),
    r('craft_tripwire_hook', '绊线钩', 'redstone', [[BlockId.IRON_INGOT, 1], [BlockId.STICK, 1], anyPlanks(1)], BlockId.TRIPWIRE_HOOK, 2, TABLE),
    r('craft_trapped_chest', '陷阱箱', 'redstone', [[BlockId.CHEST, 1], [BlockId.TRIPWIRE_HOOK, 1]], BlockId.TRAPPED_CHEST, 1, POCKET),
    r('craft_lectern', '讲台', 'redstone', [[BlockId.OAK_SLAB, 4], [BlockId.BOOKSHELF, 1]], BlockId.LECTERN, 1, TABLE),
    r('craft_composter', '堆肥桶', 'redstone', [[BlockId.OAK_SLAB, 7]], BlockId.COMPOSTER, 1, TABLE),
    r('craft_barrel', '木桶', 'redstone', [anyPlanks(6), [BlockId.OAK_SLAB, 2]], BlockId.BARREL, 1, TABLE),
    r('craft_jukebox', '唱片机', 'redstone', [anyPlanks(8), [BlockId.DIAMOND, 1]], BlockId.JUKEBOX, 1, TABLE),
    r('craft_cauldron', '炼药锅', 'redstone', [[BlockId.IRON_INGOT, 7]], BlockId.CAULDRON, 1, TABLE),
    r('craft_rail', '铁轨', 'redstone', [[BlockId.IRON_INGOT, 6], [BlockId.STICK, 1]], BlockId.RAIL, 16, TABLE),
    r('craft_powered_rail', '动力铁轨', 'redstone', [[BlockId.GOLD_INGOT, 6], [BlockId.STICK, 1], [BlockId.REDSTONE_DUST, 1]], BlockId.POWERED_RAIL, 6, TABLE),
    r('craft_detector_rail', '探测铁轨', 'redstone', [[BlockId.IRON_INGOT, 6], [BlockId.PRESSURE_PLATE, 1], [BlockId.REDSTONE_DUST, 1]], BlockId.DETECTOR_RAIL, 6, TABLE),
    r('craft_activator_rail', '激活铁轨', 'redstone', [[BlockId.IRON_INGOT, 6], [BlockId.STICK, 2], [BlockId.REDSTONE_TORCH, 1]], BlockId.ACTIVATOR_RAIL, 6, TABLE),
    r('craft_sculk_sensor', '幽匿感测体', 'redstone', [[BlockId.DEEPSLATE, 3], [BlockId.AMETHYST_SHARD, 2], [BlockId.REDSTONE_DUST, 2]], BlockId.SCULK_SENSOR, 1, TABLE),
  );

  // =========================================================================
  // 9. 1.17 Caves & Cliffs Ecosystem Recipes (`caves`)
  // =========================================================================
  recipes.push(
    r('craft_amethyst_block', '紫水晶块', 'caves', [[BlockId.AMETHYST_SHARD, 4]], BlockId.AMETHYST_BLOCK, 1, POCKET),
    r('craft_tinted_glass', '遮光玻璃', 'caves', [[BlockId.AMETHYST_SHARD, 4], [BlockId.GLASS, 1]], BlockId.TINTED_GLASS, 2, TABLE),
    r('craft_polished_deepslate', '磨制深板岩', 'caves', [[BlockId.COBBLED_DEEPSLATE, 4]], BlockId.POLISHED_DEEPSLATE, 4, POCKET),
    r('craft_deepslate_bricks', '深板岩砖', 'caves', [[BlockId.POLISHED_DEEPSLATE, 4]], BlockId.DEEPSLATE_BRICKS, 4, POCKET),
    r('craft_deepslate_tiles', '深板岩瓦', 'caves', [[BlockId.DEEPSLATE_BRICKS, 4]], BlockId.DEEPSLATE_TILES, 4, POCKET),
    r('craft_deepslate_brick_slab', '深板岩砖台阶', 'caves', [[BlockId.DEEPSLATE_BRICKS, 3]], BlockId.DEEPSLATE_BRICK_SLAB, 6, TABLE),
    r('craft_deepslate_brick_stairs', '深板岩砖楼梯', 'caves', [[BlockId.DEEPSLATE_BRICKS, 6]], BlockId.DEEPSLATE_BRICK_STAIRS, 4, TABLE),
    r('craft_raw_iron_block', '粗铁块', 'caves', [[BlockId.RAW_IRON, 9]], BlockId.RAW_IRON_BLOCK, 1, TABLE),
    r('decompose_raw_iron_block', '分解粗铁块 → 粗铁', 'caves', [[BlockId.RAW_IRON_BLOCK, 1]], BlockId.RAW_IRON, 9, POCKET),
    r('craft_raw_gold_block', '粗金块', 'caves', [[BlockId.RAW_GOLD, 9]], BlockId.RAW_GOLD_BLOCK, 1, TABLE),
    r('decompose_raw_gold_block', '分解粗金块 → 粗金', 'caves', [[BlockId.RAW_GOLD_BLOCK, 1]], BlockId.RAW_GOLD, 9, POCKET),
    r('craft_moss_carpet', '覆地苔藓', 'caves', [[BlockId.MOSS_BLOCK, 2]], BlockId.MOSS_CARPET, 3, POCKET),
    r('craft_dripstone_block', '滴水石块', 'caves', [[BlockId.POINTED_DRIPSTONE, 4]], BlockId.DRIPSTONE_BLOCK, 1, POCKET),
    r('craft_candle', '蜂蜡蜡烛', 'caves', [[BlockId.HONEYCOMB, 1], anyPlanks(1)], BlockId.CANDLE, 2, POCKET),
    r('craft_candle_string', '蜂蜡蜡烛（棉线）', 'caves', [[BlockId.HONEYCOMB, 1], [BlockId.STRING, 1]], BlockId.CANDLE, 1, POCKET),
    r('craft_amethyst_candle', '紫晶蜡烛', 'caves', [[BlockId.CANDLE, 1], [BlockId.AMETHYST_SHARD, 1]], BlockId.AMETHYST_CANDLE, 1, POCKET),
    r('craft_verdigris_candle', '铜绿蜡烛', 'caves', [[BlockId.CANDLE, 1], [BlockId.COPPER_INGOT, 1]], BlockId.VERDIGRIS_CANDLE, 1, POCKET),
    r('craft_crimson_candle', '赤红蜡烛', 'caves', [[BlockId.CANDLE, 1], [BlockId.REDSTONE_DUST, 1]], BlockId.CRIMSON_CANDLE, 1, POCKET),
    r('craft_axolotl_bucket', '美西螈水桶', 'caves', [[BlockId.COPPER_INGOT, 3], [BlockId.GLOW_BERRIES, 1]], BlockId.AXOLOTL_BUCKET, 1, TABLE),
  );

  return recipes;
}

/** Complete immutable registry of all Minecraft 1.17 Crafting & Smelting recipes. */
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
// Pure Inventory Helpers & Multi-Variant Ingredient Resolution
// =========================================================================

/** Returns the deduplicated list of BlockIds accepted by a `CraftingIngredient`. */
export function getAcceptedBlockIds(ingredient: CraftingIngredient): readonly number[] {
  if (!ingredient.acceptAnyOf || ingredient.acceptAnyOf.length === 0) {
    return [ingredient.blockId];
  }
  if (ingredient.acceptAnyOf.includes(ingredient.blockId as BlockId)) {
    return ingredient.acceptAnyOf;
  }
  return [ingredient.blockId, ...ingredient.acceptAnyOf];
}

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

/**
 * Sums the total quantity across all `BlockId`s accepted by `ingredient`
 * (supports multi-wood `acceptAnyOf` tags such as `ANY_PLANKS`, `ANY_LOG`, `ANY_WOOL`).
 */
export function countIngredientInSlots(
  slots: readonly InventorySlot[],
  ingredient: CraftingIngredient,
): number {
  const accepted = getAcceptedBlockIds(ingredient);
  if (accepted.length === 1) {
    return countItemInSlots(slots, accepted[0]);
  }
  let total = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot && slot.count > 0 && accepted.includes(slot.blockId)) {
      total += Math.floor(slot.count);
    }
  }
  return total;
}

interface AggregatedRequirement {
  acceptedIds: readonly number[];
  count: number;
}

/**
 * Aggregates required counts per unique ingredient match-set so recipes with
 * repeated entries stay exact while supporting `acceptAnyOf` tag groups.
 */
function aggregateRequirements(
  ingredients: readonly CraftingIngredient[],
): AggregatedRequirement[] {
  const byKey = new Map<string, AggregatedRequirement>();
  for (let i = 0; i < ingredients.length; i++) {
    const ing = ingredients[i];
    if (ing.count <= 0) continue;
    const accepted = getAcceptedBlockIds(ing);
    const key = accepted.length === 1 ? String(accepted[0]) : accepted.slice().sort((a, b) => a - b).join(',');
    const existing = byKey.get(key);
    if (existing) {
      existing.count += ing.count;
    } else {
      byKey.set(key, { acceptedIds: accepted, count: ing.count });
    }
  }
  return Array.from(byKey.values());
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
 * currently stored in `slots` (honoring multi-variant `acceptAnyOf` pools cleanly).
 */
export function maxCraftable(
  slots: readonly InventorySlot[],
  recipe: CraftingRecipe,
): number {
  const reqs = aggregateRequirements(recipe.ingredients);
  if (reqs.length === 0) return 0;

  let maxTimes = Infinity;
  for (let i = 0; i < reqs.length; i++) {
    const req = reqs[i];
    let available = 0;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      if (slot && slot.count > 0 && req.acceptedIds.includes(slot.blockId)) {
        available += Math.floor(slot.count);
      }
    }
    const possible = Math.floor(available / req.count);
    if (possible < maxTimes) {
      maxTimes = possible;
      if (maxTimes === 0) return 0;
    }
  }

  return Number.isFinite(maxTimes) ? maxTimes : 0;
}

/** Alias for `maxCraftable` for ergonomics across HUD and tests. */
export const countCraftable = maxCraftable;

/**
 * Resolves a concrete per-BlockId consumption plan against `sim` slots
 * (consuming backpack 9..N-1 first, then hotbar 0..8) and mutates `sim` in place.
 * Returns concrete `{ blockId, count }[]` deductions, or `null` if insufficient.
 */
function resolveAndDeductInSim(
  sim: InventorySlot[],
  requirements: readonly AggregatedRequirement[],
  times: number,
): CraftingIngredient[] | null {
  const hotbarEnd = sim.length > 9 ? 9 : 0;
  const deducted = new Map<number, number>();

  for (let rIdx = 0; rIdx < requirements.length; rIdx++) {
    const req = requirements[rIdx];
    let remaining = req.count * times;

    // Backpack first (9..N-1)
    for (let i = hotbarEnd; i < sim.length && remaining > 0; i++) {
      if (sim[i].count <= 0 || !req.acceptedIds.includes(sim[i].blockId)) continue;
      const take = Math.min(sim[i].count, remaining);
      const takenId = sim[i].blockId;
      sim[i].count -= take;
      remaining -= take;
      deducted.set(takenId, (deducted.get(takenId) ?? 0) + take);
      if (sim[i].count <= 0) {
        sim[i].blockId = BlockId.AIR;
        sim[i].count = 0;
      }
    }

    // Then hotbar (0..8)
    for (let i = 0; i < hotbarEnd && remaining > 0; i++) {
      if (sim[i].count <= 0 || !req.acceptedIds.includes(sim[i].blockId)) continue;
      const take = Math.min(sim[i].count, remaining);
      const takenId = sim[i].blockId;
      sim[i].count -= take;
      remaining -= take;
      deducted.set(takenId, (deducted.get(takenId) ?? 0) + take);
      if (sim[i].count <= 0) {
        sim[i].blockId = BlockId.AIR;
        sim[i].count = 0;
      }
    }

    if (remaining > 0) return null;
  }

  const concrete: CraftingIngredient[] = [];
  for (const [blockId, count] of deducted) {
    concrete.push({ blockId, count });
  }
  return concrete;
}

/**
 * Simulates deducting `times` batches of ingredients and inserting `times * output.count`
 * output items into a cloned slot array to guarantee zero item loss when inventory is tight
 * (including cases where consuming an ingredient frees a slot for the output).
 */
function canFitCraftBatch(
  slots: readonly InventorySlot[],
  requirements: readonly AggregatedRequirement[],
  output: CraftingIngredient,
  times: number,
): boolean {
  if (times <= 0) return true;

  const sim: InventorySlot[] = slots.map((s) => ({
    blockId: s.blockId,
    count: s.count,
  }));

  // 1. Simulate ingredient consumption (supporting mixed `acceptAnyOf` wood/wool stacks!)
  const plan = resolveAndDeductInSim(sim, requirements, times);
  if (!plan) return false;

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
 * Consumes `ingredients` (including `acceptAnyOf` multi-variant tags) atomically from `inventory`.
 * Returns `true` on success, `false` without mutating inventory if insufficient.
 */
export function consumeIngredients(
  inventory: CraftingInventoryAccess,
  ingredients: readonly CraftingIngredient[],
  times: number = 1,
): boolean {
  const reqs = aggregateRequirements(ingredients);
  if (reqs.length === 0 || times <= 0) return false;

  const slots = inventory.getSlots();
  const sim: InventorySlot[] = slots.map((s) => ({ blockId: s.blockId, count: s.count }));
  const concretePlan = resolveAndDeductInSim(sim, reqs, times);
  if (!concretePlan) return false;

  if (inventory.consumeIngredients) {
    return inventory.consumeIngredients(concretePlan);
  }

  for (let i = 0; i < sim.length; i++) {
    if (sim[i].blockId !== slots[i].blockId || sim[i].count !== slots[i].count) {
      inventory.setSlot(i, sim[i].blockId as BlockId, sim[i].count);
    }
  }
  return true;
}

/**
 * Executes `recipeId` up to `times` (default `1`) against `inventory`:
 * - Clamps `times` to both `maxCraftable` (ingredients) and available inventory space
 *   (accounting for slots freed by consumed ingredients and `getMaxStackSize`).
 * - Deducts consumed ingredients (supporting mixed `acceptAnyOf` variants atomically)
 *   and adds crafted output items.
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

  const requirements = aggregateRequirements(recipe.ingredients);

  // Clamp to the largest batch count that fits cleanly into `inventory`
  let actualTimes = 0;
  if (canFitCraftBatch(slots, requirements, recipe.output, affordable)) {
    actualTimes = affordable;
  } else if (affordable <= 64) {
    // Exact downward scan handles non-monotone slot-freeing edge cases (e.g. full inventory)
    for (let candidate = affordable - 1; candidate >= 1; candidate--) {
      if (canFitCraftBatch(slots, requirements, recipe.output, candidate)) {
        actualTimes = candidate;
        break;
      }
    }
  } else {
    let lo = 1;
    let hi = affordable - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (canFitCraftBatch(slots, requirements, recipe.output, mid)) {
        actualTimes = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }

  if (actualTimes <= 0) return 0;

  // 1. Deduct ingredients atomically (resolving multi-variant `acceptAnyOf` pools cleanly!)
  if (!consumeIngredients(inventory, recipe.ingredients, actualTimes)) {
    return 0;
  }

  // 2. Insert crafted output respecting `maxStack = 1` for tools, armor, potions & Spyglass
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
