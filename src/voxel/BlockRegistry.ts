/**
 * Block, Item, and Texture Registry for WebCraft (Minecraft 1.17 Caves & Cliffs: Part I).
 * Defines all texture layers (0..240, <= 256 GPU array limit), block IDs (0..95 locked,
 * 111..252 expanded), item-only IDs (100..110 locked, 256..435 expanded), geometry shapes,
 * physical/optical attributes, Redstone rules, Phase 3 Copper 4-stage oxidation + waxing
 * variant graphs, Phase 4 1.17 Caves & Cliffs, and Phase 5 full MC 1.17 content slices.
 */

import type { BlockCategory, StatusEffectId } from '../core/types';
import { buildRedstoneBlockDefs } from './blocks/RedstoneBlocks';
import { buildCoreBlockDefs } from './blocks/CoreBlocks';
import { buildCaves117BlockDefs } from './blocks/Caves117Blocks';
import { buildWorldBlockDefs } from './blocks/WorldBlocks';
import { buildItemCatalogDefs } from './blocks/ItemCatalog';
import { assertValidBlockCatalog } from './blocks/CatalogValidation';

export type { BlockCategory };

export enum TextureId {
  // Phase 1 Core Terrain & Building (0..19) — LOCKED
  GRASS_TOP = 0,
  GRASS_SIDE = 1,
  DIRT = 2,
  STONE = 3,
  COBBLESTONE = 4,
  DEEPSLATE = 5,
  BEDROCK = 6,
  OAK_LOG_TOP = 7,
  OAK_LOG_SIDE = 8,
  OAK_PLANKS = 9,
  OAK_LEAVES = 10,
  SAND = 11,
  WATER = 12,
  TORCH = 13,
  GLOW_LANTERN = 14,
  GLASS = 15,
  GRAVEL = 16,
  COAL_ORE = 17,
  IRON_ORE = 18,
  BRICKS = 19,

  // Phase 2 Full Redstone System (20..55) — LOCKED
  REDSTONE_ORE = 20,
  DEEPSLATE_REDSTONE_ORE = 21,
  REDSTONE_BLOCK = 22,
  REDSTONE_DUST = 23,
  REDSTONE_TORCH_ON = 24,
  REDSTONE_TORCH_OFF = 25,
  LEVER_BASE = 26,
  LEVER_HANDLE = 27,
  DIODE_BASE = 28,
  DIODE_LOCK = 29,
  OBSERVER_FRONT = 30,
  OBSERVER_BACK_OFF = 31,
  OBSERVER_BACK_ON = 32,
  OBSERVER_TOP = 33,
  OBSERVER_SIDE = 34,
  PISTON_SIDE = 35,
  PISTON_BOTTOM = 36,
  PISTON_TOP = 37,
  PISTON_TOP_STICKY = 38,
  PISTON_INNER = 39,
  SLIME_BLOCK = 40,
  OBSIDIAN = 41,
  REDSTONE_LAMP_OFF = 42,
  REDSTONE_LAMP_ON = 43,
  IRON_DOOR_TOP = 44,
  IRON_DOOR_BOTTOM = 45,
  OAK_DOOR_TOP = 46,
  OAK_DOOR_BOTTOM = 47,
  IRON_TRAPDOOR = 48,
  NOTE_BLOCK = 49,
  CHEST_FRONT = 50,
  CHEST_SIDE = 51,
  CHEST_TOP = 52,
  HOPPER_TOP = 53,
  HOPPER_SIDE = 54,
  HOPPER_INSIDE = 55,

  // Phase 3 Full 1.17 Copper System (56..68) — LOCKED
  COPPER_ORE = 56,
  DEEPSLATE_COPPER_ORE = 57,
  COPPER_BLOCK_0 = 58,
  COPPER_BLOCK_1 = 59,
  COPPER_BLOCK_2 = 60,
  COPPER_BLOCK_3 = 61,
  CUT_COPPER_0 = 62,
  CUT_COPPER_1 = 63,
  CUT_COPPER_2 = 64,
  CUT_COPPER_3 = 65,
  LIGHTNING_ROD_IDLE = 66,
  LIGHTNING_ROD_ACTIVE = 67,
  WAX_OVERLAY = 68,

  // Phase 4 1.17 Caves & Cliffs Ecosystem (69..83) — LOCKED
  SMOOTH_BASALT = 69,
  CALCITE = 70,
  AMETHYST_BLOCK = 71,
  BUDDING_AMETHYST = 72,
  AMETHYST_CRYSTAL = 73,
  CAVE_VINES = 74,
  CAVE_VINES_LIT = 75,
  DRIPSTONE_BLOCK = 76,
  POINTED_DRIPSTONE = 77,
  SNOW_BLOCK = 78,
  POWDER_SNOW = 79,
  CANDLE_WAX = 80,
  CANDLE_AMETHYST = 81,
  CANDLE_VERDIGRIS = 82,
  CANDLE_CRIMSON = 83,

  // Wave 1 Redstone Expansion (84..115)
  TNT_SIDE = 84,
  TNT_TOP = 85,
  TNT_BOTTOM = 86,
  DISPENSER_FRONT = 87,
  DROPPER_FRONT = 88,
  DAYLIGHT_TOP = 89,
  DAYLIGHT_INVERTED_TOP = 90,
  DAYLIGHT_SIDE = 91,
  TARGET_SIDE = 92,
  TARGET_TOP = 93,
  HONEY_BLOCK = 94,
  TRAPPED_CHEST_FRONT = 95,
  OAK_TRAPDOOR = 96,
  TRIPWIRE_HOOK = 97,
  TRIPWIRE = 98,
  LECTERN_TOP = 99,
  LECTERN_SIDE = 100,
  COMPOSTER_SIDE = 101,
  COMPOSTER_INSIDE = 102,
  BARREL_TOP = 103,
  BARREL_SIDE = 104,
  BARREL_BOTTOM = 105,
  JUKEBOX_TOP = 106,
  RAIL = 107,
  POWERED_RAIL_OFF = 108,
  POWERED_RAIL_ON = 109,
  DETECTOR_RAIL = 110,
  ACTIVATOR_RAIL = 111,
  CAULDRON_SIDE = 112,
  CAULDRON_TOP = 113,
  SCULK_SENSOR_TOP = 114,
  SCULK_SENSOR_SIDE = 115,

  // Wave 1 Workstations, Fluids, Hazards, Ores & Metal Storage (116..155)
  CRAFTING_TABLE_TOP = 116,
  CRAFTING_TABLE_FRONT = 117,
  CRAFTING_TABLE_SIDE = 118,
  FURNACE_FRONT_OFF = 119,
  FURNACE_FRONT_ON = 120,
  FURNACE_SIDE = 121,
  FURNACE_TOP = 122,
  BLAST_FURNACE_FRONT = 123,
  SMOKER_FRONT = 124,
  RED_BED_TOP = 125,
  RED_BED_HEAD = 126,
  ANVIL = 127,
  BREWING_STAND = 128,
  STONECUTTER_TOP = 129,
  STONECUTTER_SIDE = 130,
  ENCHANTING_TOP = 131,
  ENCHANTING_SIDE = 132,
  BOOKSHELF = 133,
  LAVA = 134,
  FIRE = 135,
  MAGMA_BLOCK = 136,
  CACTUS_SIDE = 137,
  CACTUS_TOP = 138,
  COBWEB = 139,
  GOLD_ORE = 140,
  DEEPSLATE_GOLD_ORE = 141,
  DIAMOND_ORE = 142,
  DEEPSLATE_DIAMOND_ORE = 143,
  LAPIS_ORE = 144,
  DEEPSLATE_LAPIS_ORE = 145,
  EMERALD_ORE = 146,
  DEEPSLATE_EMERALD_ORE = 147,
  DEEPSLATE_COAL_ORE = 148,
  DEEPSLATE_IRON_ORE = 149,
  IRON_BLOCK = 150,
  GOLD_BLOCK = 151,
  DIAMOND_BLOCK = 152,
  EMERALD_BLOCK = 153,
  LAPIS_BLOCK = 154,
  COAL_BLOCK = 155,

  // Wave 1 1.17 Caves, Deepslate, Lush Caves & Ice (156..182; 183..185 spare)
  RAW_IRON_BLOCK = 156,
  RAW_GOLD_BLOCK = 157,
  RAW_COPPER_BLOCK = 158,
  TUFF = 159,
  COBBLED_DEEPSLATE = 160,
  POLISHED_DEEPSLATE = 161,
  DEEPSLATE_BRICKS = 162,
  DEEPSLATE_TILES = 163,
  TINTED_GLASS = 164,
  MOSS_BLOCK = 165,
  AZALEA_TOP = 166,
  AZALEA_SIDE = 167,
  FLOWERING_AZALEA_TOP = 168,
  FLOWERING_AZALEA_SIDE = 169,
  AZALEA_LEAVES = 170,
  FLOWERING_AZALEA_LEAVES = 171,
  BIG_DRIPLEAF_TOP = 172,
  BIG_DRIPLEAF_STEM = 173,
  SMALL_DRIPLEAF = 174,
  SPORE_BLOSSOM = 175,
  GLOW_LICHEN = 176,
  ROOTED_DIRT = 177,
  HANGING_ROOTS = 178,
  SPONGE = 179,
  WET_SPONGE = 180,
  ICE = 181,
  PACKED_ICE = 182,

  // Wave 1 Wood, Building, Wool, Shapes, Nature & Farming (186..240; 241..255 spare)
  BIRCH_LOG_TOP = 186,
  BIRCH_LOG_SIDE = 187,
  BIRCH_PLANKS = 188,
  BIRCH_LEAVES = 189,
  SPRUCE_LOG_TOP = 190,
  SPRUCE_LOG_SIDE = 191,
  SPRUCE_PLANKS = 192,
  SPRUCE_LEAVES = 193,
  STONE_BRICKS = 194,
  SMOOTH_STONE = 195,
  SANDSTONE_TOP = 196,
  SANDSTONE_SIDE = 197,
  GRANITE = 198,
  DIORITE = 199,
  ANDESITE = 200,
  CLAY = 201,
  TERRACOTTA = 202,
  NETHERRACK = 203,
  SOUL_SAND = 204,
  GLOWSTONE = 205,
  QUARTZ_BLOCK = 206,
  WHITE_WOOL = 207,
  RED_WOOL = 208,
  BLUE_WOOL = 209,
  GREEN_WOOL = 210,
  YELLOW_WOOL = 211,
  BLACK_WOOL = 212,
  IRON_BARS = 213,
  LADDER = 214,
  LANTERN = 215,
  SOUL_LANTERN = 216,
  SOUL_TORCH = 217,
  CAMPFIRE_LOG = 218,
  CAMPFIRE_FIRE = 219,
  FARMLAND_DRY = 220,
  FARMLAND_WET = 221,
  WHEAT_STAGE_0 = 222,
  WHEAT_STAGE_1 = 223,
  WHEAT_STAGE_2 = 224,
  WHEAT_STAGE_3 = 225,
  SUGAR_CANE = 226,
  OAK_SAPLING = 227,
  BIRCH_SAPLING = 228,
  SPRUCE_SAPLING = 229,
  TALL_GRASS = 230,
  POPPY = 231,
  DANDELION = 232,
  HAY_BALE_TOP = 233,
  HAY_BALE_SIDE = 234,
  PUMPKIN_TOP = 235,
  PUMPKIN_SIDE = 236,
  PUMPKIN_FACE = 237,
  JACK_O_LANTERN_FACE = 238,
  MELON_TOP = 239,
  MELON_SIDE = 240,
}

/** Total number of procedural 32×32 GPU DataArrayTexture layers (strictly <= 256). */
export const TEXTURE_COUNT = 241;

export enum BlockId {
  // Phase 1 Core Blocks (0..18) — LOCKED
  AIR = 0,
  GRASS = 1,
  DIRT = 2,
  STONE = 3,
  COBBLESTONE = 4,
  DEEPSLATE = 5,
  BEDROCK = 6,
  OAK_LOG = 7,
  OAK_PLANKS = 8,
  OAK_LEAVES = 9,
  SAND = 10,
  WATER = 11,
  TORCH = 12,
  GLOW_LANTERN = 13,
  GLASS = 14,
  GRAVEL = 15,
  COAL_ORE = 16,
  IRON_ORE = 17,
  BRICKS = 18,

  // Phase 2 Full Redstone System (19..43) — LOCKED
  REDSTONE_ORE = 19,
  DEEPSLATE_REDSTONE_ORE = 20,
  REDSTONE_BLOCK = 21,
  REDSTONE_DUST = 22,
  REDSTONE_TORCH = 23,
  LEVER = 24,
  STONE_BUTTON = 25,
  OAK_BUTTON = 26,
  PRESSURE_PLATE = 27,
  REPEATER = 28,
  COMPARATOR = 29,
  OBSERVER = 30,
  PISTON = 31,
  STICKY_PISTON = 32,
  PISTON_HEAD = 33,
  SLIME_BLOCK = 34,
  OBSIDIAN = 35,
  REDSTONE_LAMP = 36,
  REDSTONE_LAMP_LIT = 37,
  IRON_DOOR = 38,
  OAK_DOOR = 39,
  IRON_TRAPDOOR = 40,
  NOTE_BLOCK = 41,
  CHEST = 42,
  HOPPER = 43,

  // Phase 3 Full 1.17 Copper System — Ores & 32 Copper Variants + Lightning Rod (44..78) — LOCKED
  COPPER_ORE = 44,
  DEEPSLATE_COPPER_ORE = 45,

  // Unwaxed Copper Blocks (stages 0..3)
  COPPER_BLOCK = 46,
  EXPOSED_COPPER = 47,
  WEATHERED_COPPER = 48,
  OXIDIZED_COPPER = 49,

  // Waxed Copper Blocks (stages 0..3)
  WAXED_COPPER_BLOCK = 50,
  WAXED_EXPOSED_COPPER = 51,
  WAXED_WEATHERED_COPPER = 52,
  WAXED_OXIDIZED_COPPER = 53,

  // Unwaxed Cut Copper (stages 0..3)
  CUT_COPPER = 54,
  EXPOSED_CUT_COPPER = 55,
  WEATHERED_CUT_COPPER = 56,
  OXIDIZED_CUT_COPPER = 57,

  // Waxed Cut Copper (stages 0..3)
  WAXED_CUT_COPPER = 58,
  WAXED_EXPOSED_CUT_COPPER = 59,
  WAXED_WEATHERED_CUT_COPPER = 60,
  WAXED_OXIDIZED_CUT_COPPER = 61,

  // Unwaxed Cut Copper Slabs (stages 0..3)
  CUT_COPPER_SLAB = 62,
  EXPOSED_CUT_COPPER_SLAB = 63,
  WEATHERED_CUT_COPPER_SLAB = 64,
  OXIDIZED_CUT_COPPER_SLAB = 65,

  // Waxed Cut Copper Slabs (stages 0..3)
  WAXED_CUT_COPPER_SLAB = 66,
  WAXED_EXPOSED_CUT_COPPER_SLAB = 67,
  WAXED_WEATHERED_CUT_COPPER_SLAB = 68,
  WAXED_OXIDIZED_CUT_COPPER_SLAB = 69,

  // Unwaxed Cut Copper Stairs (stages 0..3)
  CUT_COPPER_STAIRS = 70,
  EXPOSED_CUT_COPPER_STAIRS = 71,
  WEATHERED_CUT_COPPER_STAIRS = 72,
  OXIDIZED_CUT_COPPER_STAIRS = 73,

  // Waxed Cut Copper Stairs (stages 0..3)
  WAXED_CUT_COPPER_STAIRS = 74,
  WAXED_EXPOSED_CUT_COPPER_STAIRS = 75,
  WAXED_WEATHERED_CUT_COPPER_STAIRS = 76,
  WAXED_OXIDIZED_CUT_COPPER_STAIRS = 77,

  // Lightning Rod
  LIGHTNING_ROD = 78,

  // Phase 4 1.17 Caves & Cliffs Blocks (79..95) — LOCKED
  // Amethyst Geode & Crystal Buds (79..86)
  SMOOTH_BASALT = 79,
  CALCITE = 80,
  AMETHYST_BLOCK = 81,
  BUDDING_AMETHYST = 82,
  SMALL_AMETHYST_BUD = 83,
  MEDIUM_AMETHYST_BUD = 84,
  LARGE_AMETHYST_BUD = 85,
  AMETHYST_CLUSTER = 86,

  // Glow Berries / Cave Vines (87)
  CAVE_VINES = 87,

  // Dripstone Caves (88..89)
  DRIPSTONE_BLOCK = 88,
  POINTED_DRIPSTONE = 89,

  // Mountain Snow & Powder Snow (90..91)
  SNOW_BLOCK = 90,
  POWDER_SNOW = 91,

  // Candles (92..95)
  CANDLE = 92,
  AMETHYST_CANDLE = 93,
  VERDIGRIS_CANDLE = 94,
  CRIMSON_CANDLE = 95,

  // Phase 3 Copper Items & Tools (100..105, isItemOnly: true) — LOCKED (save compat)
  RAW_COPPER = 100,
  COPPER_INGOT = 101,
  HONEYCOMB = 102,
  COPPER_AXE = 103,
  COPPER_PICKAXE = 104,
  SPYGLASS = 105,

  // Phase 4 Caves & Cliffs Items & Gear (106..110, isItemOnly: true) — LOCKED (save compat)
  AMETHYST_SHARD = 106,
  GLOW_BERRIES = 107,
  FLINT_AND_STEEL = 108,
  LEATHER_BOOTS = 109,
  AXOLOTL_BUCKET = 110,

  // =========================================================================
  // Wave 1 Redstone Expansion Blocks (111..134; 135..139 spare)
  // =========================================================================
  TNT = 111,
  DISPENSER = 112,
  DROPPER = 113,
  DAYLIGHT_DETECTOR = 114,
  TARGET = 115,
  HONEY_BLOCK = 116,
  TRAPPED_CHEST = 117,
  OAK_PRESSURE_PLATE = 118,
  LIGHT_WEIGHTED_PRESSURE_PLATE = 119,
  HEAVY_WEIGHTED_PRESSURE_PLATE = 120,
  OAK_TRAPDOOR = 121,
  OAK_FENCE_GATE = 122,
  TRIPWIRE_HOOK = 123,
  TRIPWIRE = 124,
  LECTERN = 125,
  COMPOSTER = 126,
  BARREL = 127,
  JUKEBOX = 128,
  RAIL = 129,
  POWERED_RAIL = 130,
  DETECTOR_RAIL = 131,
  ACTIVATOR_RAIL = 132,
  CAULDRON = 133,
  SCULK_SENSOR = 134,

  // =========================================================================
  // Wave 1 Workstations, Fluids, Hazards, Ores & Metal Storage (140..169)
  // =========================================================================
  CRAFTING_TABLE = 140,
  FURNACE = 141,
  BLAST_FURNACE = 142,
  SMOKER = 143,
  RED_BED = 144,
  ANVIL = 145,
  BREWING_STAND = 146,
  STONECUTTER = 147,
  ENCHANTING_TABLE = 148,
  BOOKSHELF = 149,
  LAVA = 150,
  FIRE = 151,
  MAGMA_BLOCK = 152,
  CACTUS = 153,
  COBWEB = 154,
  GOLD_ORE = 155,
  DEEPSLATE_GOLD_ORE = 156,
  DIAMOND_ORE = 157,
  DEEPSLATE_DIAMOND_ORE = 158,
  LAPIS_ORE = 159,
  DEEPSLATE_LAPIS_ORE = 160,
  EMERALD_ORE = 161,
  DEEPSLATE_EMERALD_ORE = 162,
  DEEPSLATE_COAL_ORE = 163,
  DEEPSLATE_IRON_ORE = 164,
  IRON_BLOCK = 165,
  GOLD_BLOCK = 166,
  DIAMOND_BLOCK = 167,
  EMERALD_BLOCK = 168,
  LAPIS_BLOCK = 169,

  // =========================================================================
  // Wave 1 1.17 Caves, Deepslate, Lush Caves & Ice (170..195; 196..199 spare)
  // =========================================================================
  COAL_BLOCK = 170,
  RAW_IRON_BLOCK = 171,
  RAW_GOLD_BLOCK = 172,
  RAW_COPPER_BLOCK = 173,
  TUFF = 174,
  COBBLED_DEEPSLATE = 175,
  POLISHED_DEEPSLATE = 176,
  DEEPSLATE_BRICKS = 177,
  DEEPSLATE_TILES = 178,
  TINTED_GLASS = 179,
  MOSS_BLOCK = 180,
  MOSS_CARPET = 181,
  AZALEA = 182,
  FLOWERING_AZALEA = 183,
  AZALEA_LEAVES = 184,
  FLOWERING_AZALEA_LEAVES = 185,
  BIG_DRIPLEAF = 186,
  SMALL_DRIPLEAF = 187,
  SPORE_BLOSSOM = 188,
  GLOW_LICHEN = 189,
  ROOTED_DIRT = 190,
  HANGING_ROOTS = 191,
  SPONGE = 192,
  WET_SPONGE = 193,
  ICE = 194,
  PACKED_ICE = 195,

  // =========================================================================
  // Wave 1 Wood, Building, Shapes, Nature & Farming (200..252; 253..255 spare)
  // =========================================================================
  BIRCH_LOG = 200,
  BIRCH_PLANKS = 201,
  BIRCH_LEAVES = 202,
  SPRUCE_LOG = 203,
  SPRUCE_PLANKS = 204,
  SPRUCE_LEAVES = 205,
  STONE_BRICKS = 206,
  SMOOTH_STONE = 207,
  SANDSTONE = 208,
  GRANITE = 209,
  DIORITE = 210,
  ANDESITE = 211,
  CLAY = 212,
  TERRACOTTA = 213,
  NETHERRACK = 214,
  SOUL_SAND = 215,
  GLOWSTONE = 216,
  QUARTZ_BLOCK = 217,
  WHITE_WOOL = 218,
  RED_WOOL = 219,
  BLUE_WOOL = 220,
  GREEN_WOOL = 221,
  YELLOW_WOOL = 222,
  BLACK_WOOL = 223,
  OAK_SLAB = 224,
  COBBLESTONE_SLAB = 225,
  STONE_BRICK_SLAB = 226,
  DEEPSLATE_BRICK_SLAB = 227,
  OAK_STAIRS = 228,
  COBBLESTONE_STAIRS = 229,
  STONE_BRICK_STAIRS = 230,
  DEEPSLATE_BRICK_STAIRS = 231,
  OAK_FENCE = 232,
  GLASS_PANE = 233,
  IRON_BARS = 234,
  LADDER = 235,
  LANTERN = 236,
  SOUL_LANTERN = 237,
  SOUL_TORCH = 238,
  CAMPFIRE = 239,
  FARMLAND = 240,
  WHEAT_CROPS = 241,
  SUGAR_CANE = 242,
  OAK_SAPLING = 243,
  BIRCH_SAPLING = 244,
  SPRUCE_SAPLING = 245,
  TALL_GRASS = 246,
  POPPY = 247,
  DANDELION = 248,
  HAY_BALE = 249,
  PUMPKIN = 250,
  JACK_O_LANTERN = 251,
  MELON = 252,

  // =========================================================================
  // Wave 1 Item-Only Catalog (256..435, isItemOnly: true)
  // =========================================================================
  // Materials, Ores, Ingots, Gems & Brewing Ingredients (256..292)
  STICK = 256,
  COAL = 257,
  CHARCOAL = 258,
  RAW_IRON = 259,
  RAW_GOLD = 260,
  IRON_INGOT = 261,
  GOLD_INGOT = 262,
  DIAMOND = 263,
  EMERALD = 264,
  LAPIS_LAZULI = 265,
  QUARTZ = 266,
  FLINT = 267,
  STRING = 268,
  FEATHER = 269,
  LEATHER = 270,
  CLAY_BALL = 271,
  BRICK_ITEM = 272,
  PAPER = 273,
  BOOK = 274,
  SLIMEBALL = 275,
  BONE = 276,
  BONE_MEAL = 277,
  GUNPOWDER = 278,
  GLOWSTONE_DUST = 279,
  GLOW_INK_SAC = 280,
  SUGAR = 281,
  GLASS_BOTTLE = 282,
  NETHER_WART = 283,
  BLAZE_POWDER = 284,
  GHAST_TEAR = 285,
  MAGMA_CREAM = 286,
  GLISTERING_MELON = 287,
  FERMENTED_SPIDER_EYE = 288,
  PHANTOM_MEMBRANE = 289,
  PUFFERFISH = 290,
  WHEAT_SEEDS = 291,
  WHEAT = 292,

  // Tools & Weapons (300..324)
  WOODEN_PICKAXE = 300,
  WOODEN_AXE = 301,
  WOODEN_SHOVEL = 302,
  WOODEN_SWORD = 303,
  WOODEN_HOE = 304,
  STONE_PICKAXE = 305,
  STONE_AXE = 306,
  STONE_SHOVEL = 307,
  STONE_SWORD = 308,
  STONE_HOE = 309,
  IRON_PICKAXE = 310,
  IRON_AXE = 311,
  IRON_SHOVEL = 312,
  IRON_SWORD = 313,
  IRON_HOE = 314,
  GOLDEN_PICKAXE = 315,
  GOLDEN_AXE = 316,
  GOLDEN_SHOVEL = 317,
  GOLDEN_SWORD = 318,
  GOLDEN_HOE = 319,
  DIAMOND_PICKAXE = 320,
  DIAMOND_AXE = 321,
  DIAMOND_SHOVEL = 322,
  DIAMOND_SWORD = 323,
  DIAMOND_HOE = 324,

  // Utility, Ranged, Buckets & Music Discs (325..347)
  SHEARS = 325,
  BOW = 326,
  ARROW = 327,
  SNOWBALL = 328,
  CLOCK = 329,
  COMPASS = 330,
  SHIELD = 331,
  BUCKET = 335,
  WATER_BUCKET = 336,
  LAVA_BUCKET = 337,
  POWDER_SNOW_BUCKET = 338,
  MILK_BUCKET = 339,
  MUSIC_DISC_CAT = 345,
  MUSIC_DISC_BLOCKS = 346,
  MUSIC_DISC_PIGSTEP = 347,

  // Armor (350..364; LEATHER_BOOTS locked at 109)
  LEATHER_HELMET = 350,
  LEATHER_CHESTPLATE = 351,
  LEATHER_LEGGINGS = 352,
  IRON_HELMET = 353,
  IRON_CHESTPLATE = 354,
  IRON_LEGGINGS = 355,
  IRON_BOOTS = 356,
  GOLDEN_HELMET = 357,
  GOLDEN_CHESTPLATE = 358,
  GOLDEN_LEGGINGS = 359,
  GOLDEN_BOOTS = 360,
  DIAMOND_HELMET = 361,
  DIAMOND_CHESTPLATE = 362,
  DIAMOND_LEGGINGS = 363,
  DIAMOND_BOOTS = 364,

  // Foods (380..400; GLOW_BERRIES locked at 107)
  APPLE = 380,
  GOLDEN_APPLE = 381,
  ENCHANTED_GOLDEN_APPLE = 382,
  BREAD = 383,
  CARROT = 384,
  GOLDEN_CARROT = 385,
  POTATO = 386,
  BAKED_POTATO = 387,
  MELON_SLICE = 388,
  SWEET_BERRIES = 389,
  RAW_BEEF = 390,
  COOKED_BEEF = 391,
  RAW_PORKCHOP = 392,
  COOKED_PORKCHOP = 393,
  RAW_CHICKEN = 394,
  COOKED_CHICKEN = 395,
  COOKIE = 396,
  PUMPKIN_PIE = 397,
  HONEY_BOTTLE = 398,
  ROTTEN_FLESH = 399,
  SPIDER_EYE = 400,

  // Drinkable Potions (420..435)
  WATER_BOTTLE = 420,
  AWKWARD_POTION = 421,
  POTION_HEALING = 422,
  POTION_REGENERATION = 423,
  POTION_SWIFTNESS = 424,
  POTION_LEAPING = 425,
  POTION_STRENGTH = 426,
  POTION_FIRE_RESISTANCE = 427,
  POTION_WATER_BREATHING = 428,
  POTION_NIGHT_VISION = 429,
  POTION_SLOW_FALLING = 430,
  POTION_INVISIBILITY = 431,
  POTION_TURTLE_MASTER = 432,
  POTION_POISON = 433,
  POTION_WEAKNESS = 434,
  POTION_SLOWNESS = 435,
}

export type BlockShape =
  | 'cube'
  | 'cross'
  | 'torch'
  | 'liquid'
  | 'slab'
  | 'stair'
  | 'rod'
  | 'dust'
  | 'diode'
  | 'piston'
  | 'piston_head'
  | 'lever'
  | 'button'
  | 'plate'
  | 'door'
  | 'trapdoor'
  | 'hopper'
  | 'crystal'
  | 'dripstone'
  | 'candle'
  | 'vine'
  | 'fence'
  | 'fence_gate'
  | 'pane'
  | 'ladder'
  | 'rail'
  | 'lantern'
  | 'bed'
  | 'campfire'
  | 'cauldron'
  | 'lectern'
  | 'anvil'
  | 'dripleaf'
  | 'daylight'
  | 'brewing_stand'
  | 'farmland'
  | 'fire'
  | 'lichen'
  | 'azalea'
  | 'tripwire_hook'
  | 'tripwire'
  | 'composter'
  | 'sculk_sensor';

export type PreferredTool = 'pickaxe' | 'axe' | 'shovel' | 'hoe' | 'shears' | 'sword';

export interface ToolProps {
  kind: PreferredTool;
  /** Harvest tier: `1` = wood/gold/shears, `2` = stone/copper, `3` = iron, `4` = diamond. */
  tier: number;
  /** Mining speed multiplier on matching `preferredTool` blocks. */
  speedMult: number;
  /** Melee attack damage in half-hearts. */
  attackDamage: number;
}

export interface ArmorProps {
  /** Armor equipment slot index: `0` = helmet, `1` = chestplate, `2` = leggings, `3` = boots. */
  slot: 0 | 1 | 2 | 3;
  defense: number;
  toughness: number;
  material: 'leather' | 'iron' | 'gold' | 'diamond';
  /** True for Leather armor pieces (prevents Powder Snow freezing; boots prevent sinking). */
  preventsFreeze?: boolean;
}

export interface FoodEffectSpec {
  id: StatusEffectId;
  durationTicks: number;
  amplifier: number;
  /** Optional probability `0..1` (defaults to `1.0`). */
  chance?: number;
}

export interface FoodProps {
  /** Food points restored (`0..20`). */
  nutrition: number;
  /** Saturation modifier (`saturationAdded = nutrition * saturationMod * 2`). */
  saturationMod: number;
  /** True for Golden Apples, Potions, Milk Bucket, Honey Bottle (consumable at full hunger). */
  alwaysEdible?: boolean;
  /** True for Potions, Milk Bucket, Honey Bottle (drink SFX & animation). */
  isDrink?: boolean;
  /** Optional container item returned on consumption (e.g. `GLASS_BOTTLE` or `BUCKET`). */
  returnItem?: BlockId;
  /** Optional status effects applied on finish. */
  effects?: FoodEffectSpec[];
}

export interface BlockTextures {
  top: TextureId;
  bottom: TextureId;
  side: TextureId;
  north?: TextureId;
  south?: TextureId;
  east?: TextureId;
  west?: TextureId;
}

export interface BlockDef {
  id: BlockId;
  /** Stable ASCII identifier (e.g. 'grass', 'repeater', 'cut_copper_slab'). */
  name: string;
  /** Localized Chinese display name for HUD, Crafting, and DebugOverlay. */
  displayName: string;
  shape: BlockShape;
  /** Creative catalog grouping category. */
  category?: BlockCategory;
  /** If true, excluded from Creative catalog & placeable list (e.g. PISTON_HEAD, REDSTONE_LAMP_LIT). */
  hiddenFromCatalog?: boolean;
  /** If true, this ID represents a non-placeable inventory item/tool/armor/food/potion. */
  isItemOnly?: boolean;
  /** Max stack size in inventory slots (default 64; tools/armor/potions/spyglass = 1; buckets/snowball/honey = 16). */
  maxStack?: number;
  /** Preferred tool kind for Survival mining speedup & harvest checks. */
  preferredTool?: PreferredTool;
  /** Minimum tool harvest tier required to drop loot (`0` = hand, `1` = wood, `2` = stone/copper, `3` = iron, `4` = diamond). */
  minHarvestTier?: 0 | 1 | 2 | 3 | 4;
  /** Blast resistance against TNT explosions (Bedrock=3600000, Obsidian=1200, Water/Lava=100, Stone=6). */
  blastResistance?: number;
  /** Tool & weapon stats (defined for pickaxes, axes, shovels, swords, hoes, shears). */
  toolProps?: ToolProps;
  /** Armor stats (defined for helmets, chestplates, leggings, boots). */
  armorProps?: ArmorProps;
  /** Edible / drinkable item stats (defined for foods, potions, milk bucket). */
  foodProps?: FoodProps;
  /** Furnace fuel burn duration in game ticks (`200` ticks = 1 item smelted). */
  fuelTicks?: number;
  /** Whether entities collide with this block's default bounding volume. */
  solid: boolean;
  /** Whether this block completely occludes adjacent faces and blocks skylight. */
  opaque: boolean;
  /** Whether this block renders in the alpha-blended translucent pass (e.g. water, slime, honey, ice, tinted glass). */
  translucent: boolean;
  /** Whether the player's crosshair raycaster can target this block. */
  selectable: boolean;
  /** Base block light emitted by this block (0..15). See `getBlockLightEmission(id, meta)` for stateful blocks. */
  lightEmission: number;
  /** Light attenuation when skylight/blocklight passes through (0..15). */
  lightFilter: number;
  /** Base survival mining time in seconds (-1 = unbreakable, 0 = instant). */
  hardness: number;
  /** BlockId dropped into inventory when mined in Survival mode (AIR = drops nothing). */
  dropId: BlockId;
  /** Texture layers mapped to each cube face. */
  textures: BlockTextures;
  /** Phase 2 Redstone: whether a full block conducts strong/weak redstone power. */
  conductive: boolean;
  /** Phase 2 Redstone: whether pistons can push/pull this block (see `isMovableByPiston` for extended pistons). */
  movableByPiston: boolean;
  /** Phase 3 Copper: oxidation stage 0..3 (0=Unaffected, 1=Exposed, 2=Weathered, 3=Oxidized). */
  oxidationStage?: number;
  /** Phase 3 Copper: true when coated in beeswax (immune to oxidation & lightning cleansing). */
  waxed?: boolean;
  /** Phase 3 Copper: next oxidation stage BlockId (defined for unwaxed stages 0..2). */
  nextOxidationId?: BlockId;
  /** Phase 3 Copper: previous oxidation stage BlockId for scraping/cleansing (defined for unwaxed stages 1..3). */
  prevOxidationId?: BlockId;
  /** Phase 3 Copper: corresponding waxed BlockId (defined for unwaxed stages 0..3). */
  waxedVariantId?: BlockId;
  /** Phase 3 Copper: corresponding unwaxed BlockId for Copper Axe wax stripping (defined for waxed stages 0..3). */
  unwaxedVariantId?: BlockId;
}

function uniformTex(tex: TextureId): BlockTextures {
  return { top: tex, bottom: tex, side: tex };
}

interface CopperFamilyConfig {
  unwaxedIds: readonly [BlockId, BlockId, BlockId, BlockId];
  waxedIds: readonly [BlockId, BlockId, BlockId, BlockId];
  unwaxedNames: readonly [string, string, string, string];
  waxedNames: readonly [string, string, string, string];
  unwaxedDisplayNames: readonly [string, string, string, string];
  waxedDisplayNames: readonly [string, string, string, string];
  textures: readonly [TextureId, TextureId, TextureId, TextureId];
  shape: 'cube' | 'slab' | 'stair';
  opaque: boolean;
  conductive: boolean;
  lightFilter: number;
  hardness: number;
}

/**
 * Generates all 8 BlockDefs (4 unwaxed + 4 waxed) for a Copper architectural family
 * with complete bidirectional `nextOxidationId`, `prevOxidationId`, `waxedVariantId`,
 * and `unwaxedVariantId` wiring.
 */
function buildCopperFamilyDefs(cfg: CopperFamilyConfig): BlockDef[] {
  const defs: BlockDef[] = [];

  for (let stage = 0; stage < 4; stage++) {
    const id = cfg.unwaxedIds[stage];
    defs.push({
      id,
      name: cfg.unwaxedNames[stage],
      displayName: cfg.unwaxedDisplayNames[stage],
      shape: cfg.shape,
      category: 'copper',
      preferredTool: 'pickaxe',
      minHarvestTier: 2,
      solid: true,
      opaque: cfg.opaque,
      translucent: false,
      selectable: true,
      lightEmission: 0,
      lightFilter: cfg.lightFilter,
      hardness: cfg.hardness,
      blastResistance: 6.0,
      dropId: id,
      textures: uniformTex(cfg.textures[stage]),
      conductive: cfg.conductive,
      movableByPiston: true,
      oxidationStage: stage,
      waxed: false,
      nextOxidationId: stage < 3 ? cfg.unwaxedIds[stage + 1] : undefined,
      prevOxidationId: stage > 0 ? cfg.unwaxedIds[stage - 1] : undefined,
      waxedVariantId: cfg.waxedIds[stage],
    });
  }

  for (let stage = 0; stage < 4; stage++) {
    const id = cfg.waxedIds[stage];
    defs.push({
      id,
      name: cfg.waxedNames[stage],
      displayName: cfg.waxedDisplayNames[stage],
      shape: cfg.shape,
      category: 'copper',
      preferredTool: 'pickaxe',
      minHarvestTier: 2,
      solid: true,
      opaque: cfg.opaque,
      translucent: false,
      selectable: true,
      lightEmission: 0,
      lightFilter: cfg.lightFilter,
      hardness: cfg.hardness,
      blastResistance: 6.0,
      dropId: id,
      textures: uniformTex(cfg.textures[stage]),
      conductive: cfg.conductive,
      movableByPiston: true,
      oxidationStage: stage,
      waxed: true,
      unwaxedVariantId: cfg.unwaxedIds[stage],
    });
  }

  return defs;
}

const COPPER_FAMILY_DEFS: BlockDef[] = [
  ...buildCopperFamilyDefs({
    unwaxedIds: [
      BlockId.COPPER_BLOCK,
      BlockId.EXPOSED_COPPER,
      BlockId.WEATHERED_COPPER,
      BlockId.OXIDIZED_COPPER,
    ],
    waxedIds: [
      BlockId.WAXED_COPPER_BLOCK,
      BlockId.WAXED_EXPOSED_COPPER,
      BlockId.WAXED_WEATHERED_COPPER,
      BlockId.WAXED_OXIDIZED_COPPER,
    ],
    unwaxedNames: ['copper_block', 'exposed_copper', 'weathered_copper', 'oxidized_copper'],
    waxedNames: [
      'waxed_copper_block',
      'waxed_exposed_copper',
      'waxed_weathered_copper',
      'waxed_oxidized_copper',
    ],
    unwaxedDisplayNames: ['铜块', '斑驳铜块', '锈蚀铜块', '氧化铜块'],
    waxedDisplayNames: ['涂蜡铜块', '涂蜡斑驳铜块', '涂蜡锈蚀铜块', '涂蜡氧化铜块'],
    textures: [
      TextureId.COPPER_BLOCK_0,
      TextureId.COPPER_BLOCK_1,
      TextureId.COPPER_BLOCK_2,
      TextureId.COPPER_BLOCK_3,
    ],
    shape: 'cube',
    opaque: true,
    conductive: true,
    lightFilter: 15,
    hardness: 2.2,
  }),
  ...buildCopperFamilyDefs({
    unwaxedIds: [
      BlockId.CUT_COPPER,
      BlockId.EXPOSED_CUT_COPPER,
      BlockId.WEATHERED_CUT_COPPER,
      BlockId.OXIDIZED_CUT_COPPER,
    ],
    waxedIds: [
      BlockId.WAXED_CUT_COPPER,
      BlockId.WAXED_EXPOSED_CUT_COPPER,
      BlockId.WAXED_WEATHERED_CUT_COPPER,
      BlockId.WAXED_OXIDIZED_CUT_COPPER,
    ],
    unwaxedNames: [
      'cut_copper',
      'exposed_cut_copper',
      'weathered_cut_copper',
      'oxidized_cut_copper',
    ],
    waxedNames: [
      'waxed_cut_copper',
      'waxed_exposed_cut_copper',
      'waxed_weathered_cut_copper',
      'waxed_oxidized_cut_copper',
    ],
    unwaxedDisplayNames: ['切制铜块', '斑驳切制铜块', '锈蚀切制铜块', '氧化切制铜块'],
    waxedDisplayNames: [
      '涂蜡切制铜块',
      '涂蜡斑驳切制铜块',
      '涂蜡锈蚀切制铜块',
      '涂蜡氧化切制铜块',
    ],
    textures: [
      TextureId.CUT_COPPER_0,
      TextureId.CUT_COPPER_1,
      TextureId.CUT_COPPER_2,
      TextureId.CUT_COPPER_3,
    ],
    shape: 'cube',
    opaque: true,
    conductive: true,
    lightFilter: 15,
    hardness: 2.2,
  }),
  ...buildCopperFamilyDefs({
    unwaxedIds: [
      BlockId.CUT_COPPER_SLAB,
      BlockId.EXPOSED_CUT_COPPER_SLAB,
      BlockId.WEATHERED_CUT_COPPER_SLAB,
      BlockId.OXIDIZED_CUT_COPPER_SLAB,
    ],
    waxedIds: [
      BlockId.WAXED_CUT_COPPER_SLAB,
      BlockId.WAXED_EXPOSED_CUT_COPPER_SLAB,
      BlockId.WAXED_WEATHERED_CUT_COPPER_SLAB,
      BlockId.WAXED_OXIDIZED_CUT_COPPER_SLAB,
    ],
    unwaxedNames: [
      'cut_copper_slab',
      'exposed_cut_copper_slab',
      'weathered_cut_copper_slab',
      'oxidized_cut_copper_slab',
    ],
    waxedNames: [
      'waxed_cut_copper_slab',
      'waxed_exposed_cut_copper_slab',
      'waxed_weathered_cut_copper_slab',
      'waxed_oxidized_cut_copper_slab',
    ],
    unwaxedDisplayNames: ['切制铜台阶', '斑驳切制铜台阶', '锈蚀切制铜台阶', '氧化切制铜台阶'],
    waxedDisplayNames: [
      '涂蜡切制铜台阶',
      '涂蜡斑驳切制铜台阶',
      '涂蜡锈蚀切制铜台阶',
      '涂蜡氧化切制铜台阶',
    ],
    textures: [
      TextureId.CUT_COPPER_0,
      TextureId.CUT_COPPER_1,
      TextureId.CUT_COPPER_2,
      TextureId.CUT_COPPER_3,
    ],
    shape: 'slab',
    opaque: false,
    conductive: false,
    lightFilter: 1,
    hardness: 2.0,
  }),
  ...buildCopperFamilyDefs({
    unwaxedIds: [
      BlockId.CUT_COPPER_STAIRS,
      BlockId.EXPOSED_CUT_COPPER_STAIRS,
      BlockId.WEATHERED_CUT_COPPER_STAIRS,
      BlockId.OXIDIZED_CUT_COPPER_STAIRS,
    ],
    waxedIds: [
      BlockId.WAXED_CUT_COPPER_STAIRS,
      BlockId.WAXED_EXPOSED_CUT_COPPER_STAIRS,
      BlockId.WAXED_WEATHERED_CUT_COPPER_STAIRS,
      BlockId.WAXED_OXIDIZED_CUT_COPPER_STAIRS,
    ],
    unwaxedNames: [
      'cut_copper_stairs',
      'exposed_cut_copper_stairs',
      'weathered_cut_copper_stairs',
      'oxidized_cut_copper_stairs',
    ],
    waxedNames: [
      'waxed_cut_copper_stairs',
      'waxed_exposed_cut_copper_stairs',
      'waxed_weathered_cut_copper_stairs',
      'waxed_oxidized_cut_copper_stairs',
    ],
    unwaxedDisplayNames: ['切制铜楼梯', '斑驳切制铜楼梯', '锈蚀切制铜楼梯', '氧化切制铜楼梯'],
    waxedDisplayNames: [
      '涂蜡切制铜楼梯',
      '涂蜡斑驳切制铜楼梯',
      '涂蜡锈蚀切制铜楼梯',
      '涂蜡氧化切制铜楼梯',
    ],
    textures: [
      TextureId.CUT_COPPER_0,
      TextureId.CUT_COPPER_1,
      TextureId.CUT_COPPER_2,
      TextureId.CUT_COPPER_3,
    ],
    shape: 'stair',
    opaque: false,
    conductive: false,
    lightFilter: 1,
    hardness: 2.0,
  }),
];

const DEF_LIST: BlockDef[] = [
  // =========================================================================
  // Phase 1 Core Terrain & Building Blocks (0..18)
  // =========================================================================
  {
    id: BlockId.AIR,
    name: 'air',
    displayName: '空气',
    shape: 'cube',
    category: 'nature',
    hiddenFromCatalog: true,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.STONE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.GRASS,
    name: 'grass',
    displayName: '草方块',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'shovel',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.65,
    blastResistance: 0.6,
    dropId: BlockId.DIRT,
    textures: {
      top: TextureId.GRASS_TOP,
      bottom: TextureId.DIRT,
      side: TextureId.GRASS_SIDE,
    },
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.DIRT,
    name: 'dirt',
    displayName: '泥土',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'shovel',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.55,
    blastResistance: 0.5,
    dropId: BlockId.DIRT,
    textures: uniformTex(TextureId.DIRT),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.STONE,
    name: 'stone',
    displayName: '岩层石',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.4,
    blastResistance: 6.0,
    dropId: BlockId.COBBLESTONE,
    textures: uniformTex(TextureId.STONE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.COBBLESTONE,
    name: 'cobblestone',
    displayName: '圆石',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
    blastResistance: 6.0,
    dropId: BlockId.COBBLESTONE,
    textures: uniformTex(TextureId.COBBLESTONE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.DEEPSLATE,
    name: 'deepslate',
    displayName: '深板岩',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.2,
    blastResistance: 6.0,
    dropId: BlockId.COBBLED_DEEPSLATE,
    textures: uniformTex(TextureId.DEEPSLATE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.BEDROCK,
    name: 'bedrock',
    displayName: '基岩',
    shape: 'cube',
    category: 'nature',
    hiddenFromCatalog: true,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: -1,
    blastResistance: 3600000,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.BEDROCK),
    conductive: true,
    movableByPiston: false,
  },
  {
    id: BlockId.OAK_LOG,
    name: 'oak_log',
    displayName: '橡木原木',
    shape: 'cube',
    category: 'building',
    preferredTool: 'axe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.2,
    blastResistance: 2.0,
    fuelTicks: 300,
    dropId: BlockId.OAK_LOG,
    textures: {
      top: TextureId.OAK_LOG_TOP,
      bottom: TextureId.OAK_LOG_TOP,
      side: TextureId.OAK_LOG_SIDE,
    },
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.OAK_PLANKS,
    name: 'oak_planks',
    displayName: '橡木木板',
    shape: 'cube',
    category: 'building',
    preferredTool: 'axe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.1,
    blastResistance: 3.0,
    fuelTicks: 300,
    dropId: BlockId.OAK_PLANKS,
    textures: uniformTex(TextureId.OAK_PLANKS),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.OAK_LEAVES,
    name: 'oak_leaves',
    displayName: '橡树树叶',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'shears',
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 1,
    hardness: 0.25,
    blastResistance: 0.2,
    dropId: BlockId.OAK_LEAVES,
    textures: uniformTex(TextureId.OAK_LEAVES),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.SAND,
    name: 'sand',
    displayName: '细沙',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'shovel',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.55,
    blastResistance: 0.5,
    dropId: BlockId.SAND,
    textures: uniformTex(TextureId.SAND),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.WATER,
    name: 'water',
    displayName: '清水',
    shape: 'liquid',
    category: 'nature',
    hiddenFromCatalog: true,
    solid: false,
    opaque: false,
    translucent: true,
    selectable: false,
    lightEmission: 0,
    lightFilter: 2,
    hardness: -1,
    blastResistance: 100,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.WATER),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.TORCH,
    name: 'torch',
    displayName: '火把',
    shape: 'torch',
    category: 'building',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 14,
    lightFilter: 0,
    hardness: 0.08,
    blastResistance: 0,
    dropId: BlockId.TORCH,
    textures: uniformTex(TextureId.TORCH),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.GLOW_LANTERN,
    name: 'glow_lantern',
    displayName: '黄铜辉光灯',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 15,
    lightFilter: 15,
    hardness: 0.8,
    blastResistance: 3.5,
    dropId: BlockId.GLOW_LANTERN,
    textures: uniformTex(TextureId.GLOW_LANTERN),
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.GLASS,
    name: 'glass',
    displayName: '晶透玻璃',
    shape: 'cube',
    category: 'building',
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.35,
    blastResistance: 0.3,
    dropId: BlockId.GLASS,
    textures: uniformTex(TextureId.GLASS),
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.GRAVEL,
    name: 'gravel',
    displayName: '砂砾',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'shovel',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.65,
    blastResistance: 0.6,
    dropId: BlockId.GRAVEL,
    textures: uniformTex(TextureId.GRAVEL),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.COAL_ORE,
    name: 'coal_ore',
    displayName: '煤矿石',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 3.0,
    blastResistance: 3.0,
    dropId: BlockId.COAL,
    textures: uniformTex(TextureId.COAL_ORE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.IRON_ORE,
    name: 'iron_ore',
    displayName: '铁矿石',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'pickaxe',
    minHarvestTier: 2,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 3.0,
    blastResistance: 3.0,
    dropId: BlockId.RAW_IRON,
    textures: uniformTex(TextureId.IRON_ORE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.BRICKS,
    name: 'bricks',
    displayName: '陶土砖',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.6,
    blastResistance: 6.0,
    dropId: BlockId.BRICKS,
    textures: uniformTex(TextureId.BRICKS),
    conductive: true,
    movableByPiston: true,
  },

  // =========================================================================
  // Phase 2 Full Redstone System Blocks (19..43)
  // =========================================================================
  {
    id: BlockId.REDSTONE_ORE,
    name: 'redstone_ore',
    displayName: '红石矿石',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'pickaxe',
    minHarvestTier: 3,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 3.0,
    blastResistance: 3.0,
    dropId: BlockId.REDSTONE_DUST,
    textures: uniformTex(TextureId.REDSTONE_ORE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.DEEPSLATE_REDSTONE_ORE,
    name: 'deepslate_redstone_ore',
    displayName: '深层红石矿石',
    shape: 'cube',
    category: 'nature',
    preferredTool: 'pickaxe',
    minHarvestTier: 3,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 4.5,
    blastResistance: 3.0,
    dropId: BlockId.REDSTONE_DUST,
    textures: uniformTex(TextureId.DEEPSLATE_REDSTONE_ORE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.REDSTONE_BLOCK,
    name: 'redstone_block',
    displayName: '红石块',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
    blastResistance: 6.0,
    dropId: BlockId.REDSTONE_BLOCK,
    textures: uniformTex(TextureId.REDSTONE_BLOCK),
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.REDSTONE_DUST,
    name: 'redstone_dust',
    displayName: '红石粉',
    shape: 'dust',
    category: 'redstone',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.05,
    dropId: BlockId.REDSTONE_DUST,
    textures: uniformTex(TextureId.REDSTONE_DUST),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.REDSTONE_TORCH,
    name: 'redstone_torch',
    displayName: '红石火把',
    shape: 'torch',
    category: 'redstone',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 7,
    lightFilter: 0,
    hardness: 0.08,
    dropId: BlockId.REDSTONE_TORCH,
    textures: uniformTex(TextureId.REDSTONE_TORCH_ON),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.LEVER,
    name: 'lever',
    displayName: '拉杆',
    shape: 'lever',
    category: 'redstone',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.35,
    dropId: BlockId.LEVER,
    textures: {
      top: TextureId.LEVER_HANDLE,
      bottom: TextureId.LEVER_BASE,
      side: TextureId.LEVER_BASE,
    },
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.STONE_BUTTON,
    name: 'stone_button',
    displayName: '石质按钮',
    shape: 'button',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.35,
    blastResistance: 0.5,
    dropId: BlockId.STONE_BUTTON,
    textures: uniformTex(TextureId.STONE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.OAK_BUTTON,
    name: 'oak_button',
    displayName: '橡木按钮',
    shape: 'button',
    category: 'redstone',
    preferredTool: 'axe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.35,
    dropId: BlockId.OAK_BUTTON,
    textures: uniformTex(TextureId.OAK_PLANKS),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.PRESSURE_PLATE,
    name: 'pressure_plate',
    displayName: '石质压力板',
    shape: 'plate',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.4,
    blastResistance: 0.5,
    dropId: BlockId.PRESSURE_PLATE,
    textures: uniformTex(TextureId.STONE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.REPEATER,
    name: 'repeater',
    displayName: '红石中继器',
    shape: 'diode',
    category: 'redstone',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.2,
    dropId: BlockId.REPEATER,
    textures: uniformTex(TextureId.DIODE_BASE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.COMPARATOR,
    name: 'comparator',
    displayName: '红石比较器',
    shape: 'diode',
    category: 'redstone',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.2,
    dropId: BlockId.COMPARATOR,
    textures: uniformTex(TextureId.DIODE_BASE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.OBSERVER,
    name: 'observer',
    displayName: '侦测器',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
    blastResistance: 3.0,
    dropId: BlockId.OBSERVER,
    textures: {
      top: TextureId.OBSERVER_TOP,
      bottom: TextureId.OBSERVER_TOP,
      side: TextureId.OBSERVER_SIDE,
      north: TextureId.OBSERVER_FRONT,
      south: TextureId.OBSERVER_BACK_OFF,
    },
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.PISTON,
    name: 'piston',
    displayName: '活塞',
    shape: 'piston',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 1,
    hardness: 1.5,
    dropId: BlockId.PISTON,
    textures: {
      top: TextureId.PISTON_TOP,
      bottom: TextureId.PISTON_BOTTOM,
      side: TextureId.PISTON_SIDE,
    },
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.STICKY_PISTON,
    name: 'sticky_piston',
    displayName: '粘性活塞',
    shape: 'piston',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 1,
    hardness: 1.5,
    dropId: BlockId.STICKY_PISTON,
    textures: {
      top: TextureId.PISTON_TOP_STICKY,
      bottom: TextureId.PISTON_BOTTOM,
      side: TextureId.PISTON_SIDE,
    },
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.PISTON_HEAD,
    name: 'piston_head',
    displayName: '活塞头',
    shape: 'piston_head',
    category: 'redstone',
    hiddenFromCatalog: true,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.5,
    dropId: BlockId.AIR,
    textures: {
      top: TextureId.PISTON_TOP,
      bottom: TextureId.PISTON_INNER,
      side: TextureId.PISTON_SIDE,
    },
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.SLIME_BLOCK,
    name: 'slime_block',
    displayName: '粘液块',
    shape: 'cube',
    category: 'redstone',
    solid: true,
    opaque: false,
    translucent: true,
    selectable: true,
    lightEmission: 0,
    lightFilter: 1,
    hardness: 0.15,
    blastResistance: 0,
    dropId: BlockId.SLIME_BLOCK,
    textures: uniformTex(TextureId.SLIME_BLOCK),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.OBSIDIAN,
    name: 'obsidian',
    displayName: '黑曜石',
    shape: 'cube',
    category: 'building',
    preferredTool: 'pickaxe',
    minHarvestTier: 4,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 50.0,
    blastResistance: 1200,
    dropId: BlockId.OBSIDIAN,
    textures: uniformTex(TextureId.OBSIDIAN),
    conductive: true,
    movableByPiston: false,
  },
  {
    id: BlockId.REDSTONE_LAMP,
    name: 'redstone_lamp',
    displayName: '红石灯',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'pickaxe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.6,
    dropId: BlockId.REDSTONE_LAMP,
    textures: uniformTex(TextureId.REDSTONE_LAMP_OFF),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.REDSTONE_LAMP_LIT,
    name: 'redstone_lamp_lit',
    displayName: '红石灯（亮）',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'pickaxe',
    hiddenFromCatalog: true,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 15,
    lightFilter: 15,
    hardness: 0.6,
    dropId: BlockId.REDSTONE_LAMP,
    textures: uniformTex(TextureId.REDSTONE_LAMP_ON),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.IRON_DOOR,
    name: 'iron_door',
    displayName: '铁门',
    shape: 'door',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 2.0,
    blastResistance: 5.0,
    dropId: BlockId.IRON_DOOR,
    textures: {
      top: TextureId.IRON_DOOR_TOP,
      bottom: TextureId.IRON_DOOR_BOTTOM,
      side: TextureId.IRON_DOOR_TOP,
    },
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.OAK_DOOR,
    name: 'oak_door',
    displayName: '橡木门',
    shape: 'door',
    category: 'redstone',
    preferredTool: 'axe',
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.2,
    dropId: BlockId.OAK_DOOR,
    textures: {
      top: TextureId.OAK_DOOR_TOP,
      bottom: TextureId.OAK_DOOR_BOTTOM,
      side: TextureId.OAK_DOOR_TOP,
    },
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.IRON_TRAPDOOR,
    name: 'iron_trapdoor',
    displayName: '铁活板门',
    shape: 'trapdoor',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 2.0,
    blastResistance: 5.0,
    dropId: BlockId.IRON_TRAPDOOR,
    textures: uniformTex(TextureId.IRON_TRAPDOOR),
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.NOTE_BLOCK,
    name: 'note_block',
    displayName: '音符盒',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'axe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.8,
    dropId: BlockId.NOTE_BLOCK,
    textures: uniformTex(TextureId.NOTE_BLOCK),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.CHEST,
    name: 'chest',
    displayName: '储物箱',
    shape: 'cube',
    category: 'redstone',
    preferredTool: 'axe',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.2,
    dropId: BlockId.CHEST,
    textures: {
      top: TextureId.CHEST_TOP,
      bottom: TextureId.CHEST_TOP,
      side: TextureId.CHEST_SIDE,
      north: TextureId.CHEST_FRONT,
    },
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.HOPPER,
    name: 'hopper',
    displayName: '漏斗',
    shape: 'hopper',
    category: 'redstone',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.8,
    blastResistance: 4.8,
    dropId: BlockId.HOPPER,
    textures: {
      top: TextureId.HOPPER_TOP,
      bottom: TextureId.HOPPER_SIDE,
      side: TextureId.HOPPER_SIDE,
    },
    conductive: false,
    movableByPiston: false,
  },

  // =========================================================================
  // Phase 3 Full 1.17 Copper System — Ores, 32 Copper Variants, Lightning Rod, Items
  // =========================================================================
  {
    id: BlockId.COPPER_ORE,
    name: 'copper_ore',
    displayName: '铜矿石',
    shape: 'cube',
    category: 'copper',
    preferredTool: 'pickaxe',
    minHarvestTier: 2,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 3.0,
    blastResistance: 3.0,
    dropId: BlockId.RAW_COPPER,
    textures: uniformTex(TextureId.COPPER_ORE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.DEEPSLATE_COPPER_ORE,
    name: 'deepslate_copper_ore',
    displayName: '深层铜矿石',
    shape: 'cube',
    category: 'copper',
    preferredTool: 'pickaxe',
    minHarvestTier: 2,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 4.5,
    blastResistance: 3.0,
    dropId: BlockId.RAW_COPPER,
    textures: uniformTex(TextureId.DEEPSLATE_COPPER_ORE),
    conductive: true,
    movableByPiston: true,
  },
  ...COPPER_FAMILY_DEFS,
  {
    id: BlockId.LIGHTNING_ROD,
    name: 'lightning_rod',
    displayName: '避雷针',
    shape: 'rod',
    category: 'copper',
    preferredTool: 'pickaxe',
    minHarvestTier: 2,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.8,
    blastResistance: 6.0,
    dropId: BlockId.LIGHTNING_ROD,
    textures: uniformTex(TextureId.LIGHTNING_ROD_IDLE),
    conductive: false,
    movableByPiston: true,
  },

  // Phase 3 Copper Items & Tools (100..105, non-placeable)
  {
    id: BlockId.RAW_COPPER,
    name: 'raw_copper',
    displayName: '粗铜',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 64,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.COPPER_ORE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.COPPER_INGOT,
    name: 'copper_ingot',
    displayName: '铜锭',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 64,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.COPPER_BLOCK_0),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.HONEYCOMB,
    name: 'honeycomb',
    displayName: '蜜脾',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 64,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.WAX_OVERLAY),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.COPPER_AXE,
    name: 'copper_axe',
    displayName: '铜斧',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 1,
    toolProps: { kind: 'axe', tier: 2, speedMult: 5.0, attackDamage: 8 },
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.COPPER_BLOCK_0),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.COPPER_PICKAXE,
    name: 'copper_pickaxe',
    displayName: '铜镐',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 1,
    toolProps: { kind: 'pickaxe', tier: 2, speedMult: 5.0, attackDamage: 4 },
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.COPPER_BLOCK_0),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.SPYGLASS,
    name: 'spyglass',
    displayName: '望远镜',
    shape: 'cube',
    category: 'copper',
    isItemOnly: true,
    maxStack: 1,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.LIGHTNING_ROD_IDLE),
    conductive: false,
    movableByPiston: false,
  },

  // =========================================================================
  // Phase 4 1.17 Caves & Cliffs Ecosystem Blocks (79..95) & Items (106..110)
  // =========================================================================
  {
    id: BlockId.SMOOTH_BASALT,
    name: 'smooth_basalt',
    displayName: '平滑玄武岩',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
    blastResistance: 4.2,
    dropId: BlockId.SMOOTH_BASALT,
    textures: uniformTex(TextureId.SMOOTH_BASALT),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.CALCITE,
    name: 'calcite',
    displayName: '方解石',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.0,
    blastResistance: 0.75,
    dropId: BlockId.CALCITE,
    textures: uniformTex(TextureId.CALCITE),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.AMETHYST_BLOCK,
    name: 'amethyst_block',
    displayName: '紫水晶块',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
    blastResistance: 1.5,
    dropId: BlockId.AMETHYST_BLOCK,
    textures: uniformTex(TextureId.AMETHYST_BLOCK),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.BUDDING_AMETHYST,
    name: 'budding_amethyst',
    displayName: '紫水晶母岩',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.BUDDING_AMETHYST),
    conductive: true,
    movableByPiston: false,
  },
  {
    id: BlockId.SMALL_AMETHYST_BUD,
    name: 'small_amethyst_bud',
    displayName: '小型紫晶芽',
    shape: 'crystal',
    category: 'caves',
    preferredTool: 'pickaxe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 1,
    lightFilter: 0,
    hardness: 0.7,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.AMETHYST_CRYSTAL),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.MEDIUM_AMETHYST_BUD,
    name: 'medium_amethyst_bud',
    displayName: '中型紫晶芽',
    shape: 'crystal',
    category: 'caves',
    preferredTool: 'pickaxe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 2,
    lightFilter: 0,
    hardness: 0.9,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.AMETHYST_CRYSTAL),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.LARGE_AMETHYST_BUD,
    name: 'large_amethyst_bud',
    displayName: '大型紫晶芽',
    shape: 'crystal',
    category: 'caves',
    preferredTool: 'pickaxe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 4,
    lightFilter: 0,
    hardness: 1.1,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.AMETHYST_CRYSTAL),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.AMETHYST_CLUSTER,
    name: 'amethyst_cluster',
    displayName: '紫水晶簇',
    shape: 'crystal',
    category: 'caves',
    preferredTool: 'pickaxe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 5,
    lightFilter: 0,
    hardness: 1.4,
    dropId: BlockId.AMETHYST_SHARD,
    textures: uniformTex(TextureId.AMETHYST_CRYSTAL),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.CAVE_VINES,
    name: 'cave_vines',
    displayName: '洞穴藤蔓',
    shape: 'vine',
    category: 'caves',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.1,
    dropId: BlockId.GLOW_BERRIES,
    textures: uniformTex(TextureId.CAVE_VINES),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.DRIPSTONE_BLOCK,
    name: 'dripstone_block',
    displayName: '滴水石块',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
    blastResistance: 1.0,
    dropId: BlockId.DRIPSTONE_BLOCK,
    textures: uniformTex(TextureId.DRIPSTONE_BLOCK),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.POINTED_DRIPSTONE,
    name: 'pointed_dripstone',
    displayName: '滴水石锥',
    shape: 'dripstone',
    category: 'caves',
    preferredTool: 'pickaxe',
    minHarvestTier: 1,
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.2,
    blastResistance: 1.0,
    dropId: BlockId.POINTED_DRIPSTONE,
    textures: uniformTex(TextureId.POINTED_DRIPSTONE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.SNOW_BLOCK,
    name: 'snow_block',
    displayName: '雪块',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'shovel',
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.4,
    blastResistance: 0.2,
    dropId: BlockId.SNOW_BLOCK,
    textures: uniformTex(TextureId.SNOW_BLOCK),
    conductive: true,
    movableByPiston: true,
  },
  {
    id: BlockId.POWDER_SNOW,
    name: 'powder_snow',
    displayName: '粉雪',
    shape: 'cube',
    category: 'caves',
    preferredTool: 'shovel',
    solid: false,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.35,
    blastResistance: 0.25,
    dropId: BlockId.POWDER_SNOW,
    textures: uniformTex(TextureId.POWDER_SNOW),
    conductive: false,
    movableByPiston: true,
  },
  {
    id: BlockId.CANDLE,
    name: 'candle',
    displayName: '蜂蜡蜡烛',
    shape: 'candle',
    category: 'caves',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.15,
    dropId: BlockId.CANDLE,
    textures: uniformTex(TextureId.CANDLE_WAX),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.AMETHYST_CANDLE,
    name: 'amethyst_candle',
    displayName: '紫晶蜡烛',
    shape: 'candle',
    category: 'caves',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.15,
    dropId: BlockId.AMETHYST_CANDLE,
    textures: uniformTex(TextureId.CANDLE_AMETHYST),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.VERDIGRIS_CANDLE,
    name: 'verdigris_candle',
    displayName: '铜绿蜡烛',
    shape: 'candle',
    category: 'caves',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.15,
    dropId: BlockId.VERDIGRIS_CANDLE,
    textures: uniformTex(TextureId.CANDLE_VERDIGRIS),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.CRIMSON_CANDLE,
    name: 'crimson_candle',
    displayName: '赤红蜡烛',
    shape: 'candle',
    category: 'caves',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.15,
    dropId: BlockId.CRIMSON_CANDLE,
    textures: uniformTex(TextureId.CANDLE_CRIMSON),
    conductive: false,
    movableByPiston: false,
  },

  // Phase 4 Caves & Cliffs Items & Gear (106..110, non-placeable)
  {
    id: BlockId.AMETHYST_SHARD,
    name: 'amethyst_shard',
    displayName: '紫水晶碎片',
    shape: 'cube',
    category: 'caves',
    isItemOnly: true,
    maxStack: 64,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.AMETHYST_CRYSTAL),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.GLOW_BERRIES,
    name: 'glow_berries',
    displayName: '发光浆果',
    shape: 'cube',
    category: 'caves',
    isItemOnly: true,
    maxStack: 64,
    foodProps: { nutrition: 2, saturationMod: 0.2 },
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.CAVE_VINES_LIT),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.FLINT_AND_STEEL,
    name: 'flint_and_steel',
    displayName: '打火石',
    shape: 'cube',
    category: 'caves',
    isItemOnly: true,
    maxStack: 1,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.STONE),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.LEATHER_BOOTS,
    name: 'leather_boots',
    displayName: '防陷雪靴',
    shape: 'cube',
    category: 'caves',
    isItemOnly: true,
    maxStack: 1,
    armorProps: {
      slot: 3,
      defense: 1,
      toughness: 0,
      material: 'leather',
      preventsFreeze: true,
    },
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.SNOW_BLOCK),
    conductive: false,
    movableByPiston: false,
  },
  {
    id: BlockId.AXOLOTL_BUCKET,
    name: 'axolotl_bucket',
    displayName: '美西螈水桶',
    shape: 'cube',
    category: 'caves',
    isItemOnly: true,
    maxStack: 1,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: uniformTex(TextureId.WATER),
    conductive: false,
    movableByPiston: false,
  },

  // =========================================================================
  // Wave 1 Modular Minecraft 1.17 Expansion Slices (Blocks 111..252, Items 256..435)
  // =========================================================================
  ...buildRedstoneBlockDefs(),
  ...buildCoreBlockDefs(),
  ...buildCaves117BlockDefs(),
  ...buildWorldBlockDefs(),
  ...buildItemCatalogDefs(),
];

// Validate the raw combined list before any duplicate id can overwrite a lookup entry.
assertValidBlockCatalog({
  blockIdEnum: BlockId,
  textureIdEnum: TextureId,
  textureCount: TEXTURE_COUNT,
  defs: DEF_LIST,
});

const _defsById: Record<number, BlockDef> = {};
for (const def of DEF_LIST) {
  _defsById[def.id] = def;
}

/** Lookup dictionary mapping numeric BlockId -> BlockDef. */
export const BLOCK_DEFS: Readonly<Record<number, BlockDef>> = _defsById;

const AIR_DEF = _defsById[BlockId.AIR];

/** Returns the BlockDef for a numeric BlockId, safely falling back to AIR. */
export function getBlockDef(id: number): BlockDef {
  return _defsById[id] ?? AIR_DEF;
}

const PLACEABLE_BLOCKS: BlockDef[] = DEF_LIST.filter(
  (def) =>
    !def.hiddenFromCatalog &&
    !def.isItemOnly &&
    def.id !== BlockId.AIR &&
    def.id !== BlockId.BEDROCK &&
    def.id !== BlockId.WATER &&
    def.id !== BlockId.LAVA &&
    def.id !== BlockId.FIRE,
);

const CATALOG_ENTRIES: BlockDef[] = DEF_LIST.filter(
  (def) =>
    !def.hiddenFromCatalog &&
    def.id !== BlockId.AIR &&
    def.id !== BlockId.BEDROCK &&
    def.id !== BlockId.WATER &&
    def.id !== BlockId.LAVA &&
    def.id !== BlockId.FIRE,
);

/** Returns all world-placeable blocks (excludes hidden internal states & item-only tools/materials). */
export function getAllPlaceableBlocks(): readonly BlockDef[] {
  return PLACEABLE_BLOCKS;
}

/** Returns all entries shown in the Creative Catalog (placeable blocks + item-only materials/tools). */
export function getAllCatalogEntries(): readonly BlockDef[] {
  return CATALOG_ENTRIES;
}

export function isOpaque(id: number): boolean {
  return (_defsById[id] ?? AIR_DEF).opaque;
}

export function isSolid(id: number): boolean {
  return (_defsById[id] ?? AIR_DEF).solid;
}

/**
 * State-aware collision check:
 * - Open doors (`IRON_DOOR`, `OAK_DOOR`), open trapdoors (`IRON_TRAPDOOR`, `OAK_TRAPDOOR`),
 *   and open fence gates (`OAK_FENCE_GATE`) with `(meta & 0x04) !== 0` are non-solid.
 * - Fully tilted `BIG_DRIPLEAF` (`(meta & 0x0c) === 0x0c`) is non-solid so players drop through.
 */
export function isBlockSolidAt(id: BlockId | number, meta: number): boolean {
  if (
    id === BlockId.IRON_DOOR ||
    id === BlockId.OAK_DOOR ||
    id === BlockId.IRON_TRAPDOOR ||
    id === BlockId.OAK_TRAPDOOR ||
    id === BlockId.OAK_FENCE_GATE
  ) {
    return (meta & 0x04) === 0;
  }
  if (id === BlockId.BIG_DRIPLEAF && (meta & 0x0c) === 0x0c) {
    return false;
  }
  return (_defsById[id] ?? AIR_DEF).solid;
}

export function isTranslucent(id: number): boolean {
  return (_defsById[id] ?? AIR_DEF).translucent;
}

export function isSelectable(id: number): boolean {
  return (_defsById[id] ?? AIR_DEF).selectable;
}

/** Returns true if a block conducts Strong/Weak Redstone power. */
export function isRedstoneConductor(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).conductive;
}

const INTERACTIVE_BLOCK_IDS = new Set<number>([
  BlockId.LEVER,
  BlockId.STONE_BUTTON,
  BlockId.OAK_BUTTON,
  BlockId.REPEATER,
  BlockId.COMPARATOR,
  BlockId.OAK_DOOR,
  BlockId.OAK_TRAPDOOR,
  BlockId.OAK_FENCE_GATE,
  BlockId.NOTE_BLOCK,
  BlockId.CHEST,
  BlockId.TRAPPED_CHEST,
  BlockId.BARREL,
  BlockId.HOPPER,
  BlockId.DISPENSER,
  BlockId.DROPPER,
  BlockId.DAYLIGHT_DETECTOR,
  BlockId.LECTERN,
  BlockId.COMPOSTER,
  BlockId.JUKEBOX,
  BlockId.CAULDRON,
  BlockId.CRAFTING_TABLE,
  BlockId.FURNACE,
  BlockId.BLAST_FURNACE,
  BlockId.SMOKER,
  BlockId.RED_BED,
  BlockId.ANVIL,
  BlockId.BREWING_STAND,
  BlockId.STONECUTTER,
  BlockId.ENCHANTING_TABLE,
  BlockId.CAMPFIRE,
  BlockId.CAVE_VINES,
  BlockId.CANDLE,
  BlockId.AMETHYST_CANDLE,
  BlockId.VERDIGRIS_CANDLE,
  BlockId.CRIMSON_CANDLE,
]);

/** Returns true if right-clicking this block (while not sneaking) triggers an interactive action. */
export function isInteractiveBlock(id: BlockId | number): boolean {
  return INTERACTIVE_BLOCK_IDS.has(id);
}

/**
 * State-aware piston push/pull check.
 * Retracted `PISTON` / `STICKY_PISTON` are movable; extended ones (`(meta & 0x08) !== 0`) are immovable.
 */
export function isMovableByPiston(id: BlockId | number, meta: number): boolean {
  if ((id === BlockId.PISTON || id === BlockId.STICKY_PISTON) && (meta & 0x08) !== 0) {
    return false;
  }
  return (_defsById[id] ?? AIR_DEF).movableByPiston;
}

/**
 * State-aware block light emission helper (used by LightingEngine & DebugOverlay).
 * - `REDSTONE_TORCH`: emits light 7 only when LIT (`(meta & 0x08) !== 0`), else 0.
 * - `LIGHTNING_ROD`: emits light 12 when energized by lightning (`(meta & 0x08) !== 0`), else 0.
 * - `CAVE_VINES`: emits light 14 when bearing Glow Berries (`(meta & 0x01) !== 0`), else 0.
 * - `CANDLE` variants: emit light `3 * ((meta & 0x03) + 1)` (3/6/9/12) when lit (`(meta & 0x04) !== 0`), else 0.
 * - `FURNACE` / `BLAST_FURNACE` / `SMOKER`: emit light 13 when actively burning (`(meta & 0x08) !== 0`), else 0.
 * - `CAMPFIRE`: emits light 15 when lit (`(meta & 0x04) === 0`), else 0.
 * - `CAULDRON`: emits light 15 when filled with Lava (`(meta & 0x0c) === 0x08`), else 0.
 * - Static emitters (`LAVA=15`, `FIRE=15`, `LANTERN=15`, `GLOWSTONE=15`, `JACK_O_LANTERN=15`,
 *   `SOUL_TORCH=10`, `SOUL_LANTERN=10`, `GLOW_LICHEN=7`, `ENCHANTING_TABLE=7`, `MAGMA_BLOCK=3`,
 *   `BREWING_STAND=1`, `SCULK_SENSOR=1`, Amethyst buds/cluster `1/2/4/5`) fall back to `def.lightEmission`.
 */
export function getBlockLightEmission(id: BlockId | number, meta: number = 0): number {
  if (id === BlockId.REDSTONE_TORCH) {
    return (meta & 0x08) !== 0 ? 7 : 0;
  }
  if (id === BlockId.LIGHTNING_ROD) {
    return (meta & 0x08) !== 0 ? 12 : 0;
  }
  if (id === BlockId.CAVE_VINES) {
    return (meta & 0x01) !== 0 ? 14 : 0;
  }
  if (isCandleBlock(id)) {
    return (meta & 0x04) !== 0 ? 3 * ((meta & 0x03) + 1) : 0;
  }
  if (id === BlockId.FURNACE || id === BlockId.BLAST_FURNACE || id === BlockId.SMOKER) {
    return (meta & 0x08) !== 0 ? 13 : 0;
  }
  if (id === BlockId.CAMPFIRE) {
    return (meta & 0x04) === 0 ? 15 : 0;
  }
  if (id === BlockId.CAULDRON) {
    return (meta & 0x0c) === 0x08 ? 15 : 0;
  }
  return (_defsById[id] ?? AIR_DEF).lightEmission;
}

/**
 * State-aware light attenuation helper (0..15).
 * Double slabs (`(meta & 3) === 2`) block all light (`15`), while `TINTED_GLASS`
 * statically defines `lightFilter: 15` even though `opaque: false`.
 */
export function getBlockLightFilter(id: BlockId | number, meta: number = 0): number {
  const def = _defsById[id] ?? AIR_DEF;
  if (def.shape === 'slab' && (meta & 0x03) === 2) {
    return 15;
  }
  return def.lightFilter;
}

/** Returns true if the given ID is a non-placeable inventory item, tool, armor, food, or potion. */
export function isItemOnly(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).isItemOnly === true;
}

/** Returns the maximum stack count for a block/item ID (default 64; tools/armor/potions = 1; buckets/snowball/honey = 16). */
export function getMaxStackSize(id: BlockId | number): number {
  return (_defsById[id] ?? AIR_DEF).maxStack ?? 64;
}

/** Returns true for all 32 architectural Copper blocks (unwaxed & waxed blocks, cut, slabs, stairs). */
export function isCopperBlock(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).oxidationStage !== undefined;
}

/**
 * Returns true for all 16 unwaxed Copper blocks participating in the oxidation system (stages 0..3).
 * Check `getBlockDef(id).nextOxidationId !== undefined` to test whether it can advance further.
 */
export function isOxidizableCopper(id: BlockId | number): boolean {
  const def = _defsById[id];
  return def !== undefined && def.oxidationStage !== undefined && def.waxed !== true;
}

/** Returns true for all 16 waxed Copper blocks (stages 0..3). */
export function isWaxedCopper(id: BlockId | number): boolean {
  const def = _defsById[id];
  return def !== undefined && def.oxidationStage !== undefined && def.waxed === true;
}

/** Returns true if the block uses half/double slab geometry (`shape === 'slab'`). */
export function isSlabBlock(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).shape === 'slab';
}

/** Returns true if the block uses directional stair geometry (`shape === 'stair'`). */
export function isStairBlock(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).shape === 'stair';
}

// =========================================================================
// Phase 4 & MC 1.17 Block / Item Category & Gameplay Helpers
// =========================================================================

/**
 * Returns true for any crystalline Amethyst block (`AMETHYST_BLOCK`, `BUDDING_AMETHYST`,
 * and all 4 Amethyst bud/cluster stages). Ideal for crystal chime SFX & Note Block resolution.
 */
export function isAmethystBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.AMETHYST_BLOCK ||
    id === BlockId.BUDDING_AMETHYST ||
    id === BlockId.SMALL_AMETHYST_BUD ||
    id === BlockId.MEDIUM_AMETHYST_BUD ||
    id === BlockId.LARGE_AMETHYST_BUD ||
    id === BlockId.AMETHYST_CLUSTER
  );
}

/** Returns true for the 4 directional Amethyst growth stages (`SMALL/MEDIUM/LARGE_AMETHYST_BUD`, `AMETHYST_CLUSTER`). */
export function isAmethystBudOrCluster(id: BlockId | number): boolean {
  return (
    id === BlockId.SMALL_AMETHYST_BUD ||
    id === BlockId.MEDIUM_AMETHYST_BUD ||
    id === BlockId.LARGE_AMETHYST_BUD ||
    id === BlockId.AMETHYST_CLUSTER
  );
}

/** Returns true for all 4 Candle block variants (`CANDLE`, `AMETHYST_CANDLE`, `VERDIGRIS_CANDLE`, `CRIMSON_CANDLE`). */
export function isCandleBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.CANDLE ||
    id === BlockId.AMETHYST_CANDLE ||
    id === BlockId.VERDIGRIS_CANDLE ||
    id === BlockId.CRIMSON_CANDLE
  );
}

/** Returns true for `BlockId.CAVE_VINES`. */
export function isCaveVine(id: BlockId | number): boolean {
  return id === BlockId.CAVE_VINES;
}

/** Returns true for `BlockId.DRIPSTONE_BLOCK` or `BlockId.POINTED_DRIPSTONE`. */
export function isDripstone(id: BlockId | number): boolean {
  return id === BlockId.DRIPSTONE_BLOCK || id === BlockId.POINTED_DRIPSTONE;
}

/** Returns true for `BlockId.POWDER_SNOW`. */
export function isPowderSnow(id: BlockId | number): boolean {
  return id === BlockId.POWDER_SNOW;
}

/** Returns true for equippable armor pieces (`LEATHER_BOOTS` + Leather/Iron/Gold/Diamond armor). */
export function isArmorItem(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).armorProps !== undefined;
}

/** Returns armor stats for `id`, or `undefined` if not an armor piece. */
export function getArmorProps(id: BlockId | number): ArmorProps | undefined {
  return (_defsById[id] ?? AIR_DEF).armorProps;
}

/** Returns true for tools/weapons with `toolProps` (pickaxes, axes, shovels, swords, hoes, shears). */
export function isToolItem(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).toolProps !== undefined;
}

/** Returns tool/weapon stats for `id`, or `undefined` if not a tool. */
export function getToolProps(id: BlockId | number): ToolProps | undefined {
  return (_defsById[id] ?? AIR_DEF).toolProps;
}

/** Returns true for any edible food or drinkable item (foods, potions, milk bucket, honey bottle, glow berries). */
export function isFoodOrDrink(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).foodProps !== undefined;
}

/** Returns food/drink stats for `id`, or `undefined` if not consumable. */
export function getFoodProps(id: BlockId | number): FoodProps | undefined {
  return (_defsById[id] ?? AIR_DEF).foodProps;
}

/** Returns true for doors and fence gates (`IRON_DOOR`, `OAK_DOOR`, `OAK_FENCE_GATE`). */
export function isDoorOrGate(id: BlockId | number): boolean {
  return (
    id === BlockId.IRON_DOOR ||
    id === BlockId.OAK_DOOR ||
    id === BlockId.OAK_FENCE_GATE
  );
}

/** Returns true for trapdoors (`IRON_TRAPDOOR`, `OAK_TRAPDOOR`). */
export function isTrapdoorBlock(id: BlockId | number): boolean {
  return id === BlockId.IRON_TRAPDOOR || id === BlockId.OAK_TRAPDOOR;
}

/** Returns true for all 4 pressure plates (Stone, Oak, Gold Light Weighted, Iron Heavy Weighted). */
export function isPressurePlateBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.PRESSURE_PLATE ||
    id === BlockId.OAK_PRESSURE_PLATE ||
    id === BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE ||
    id === BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE
  );
}

/** Returns true for all 4 rail blocks (`RAIL`, `POWERED_RAIL`, `DETECTOR_RAIL`, `ACTIVATOR_RAIL`). */
export function isRailBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.RAIL ||
    id === BlockId.POWERED_RAIL ||
    id === BlockId.DETECTOR_RAIL ||
    id === BlockId.ACTIVATOR_RAIL
  );
}

/** Returns true for Furnace variants (`FURNACE`, `BLAST_FURNACE`, `SMOKER`). */
export function isFurnaceBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.FURNACE ||
    id === BlockId.BLAST_FURNACE ||
    id === BlockId.SMOKER
  );
}

/** Returns true for container blocks backed by slot-based `BlockEntityData`. */
export function isContainerBlock(id: BlockId | number): boolean {
  return (
    id === BlockId.CHEST ||
    id === BlockId.TRAPPED_CHEST ||
    id === BlockId.BARREL ||
    id === BlockId.HOPPER ||
    id === BlockId.DISPENSER ||
    id === BlockId.DROPPER ||
    id === BlockId.FURNACE ||
    id === BlockId.BLAST_FURNACE ||
    id === BlockId.SMOKER ||
    id === BlockId.BREWING_STAND
  );
}

/** Returns true for fluid blocks (`WATER`, `LAVA`). */
export function isFluidBlock(id: BlockId | number): boolean {
  return id === BlockId.WATER || id === BlockId.LAVA;
}

/** Returns true for climbable blocks (`LADDER`, `CAVE_VINES`). */
export function isClimbableBlock(id: BlockId | number): boolean {
  return id === BlockId.LADDER || id === BlockId.CAVE_VINES;
}

/** Returns true for Jukebox music discs (`MUSIC_DISC_CAT`, `MUSIC_DISC_BLOCKS`, `MUSIC_DISC_PIGSTEP`). */
export function isMusicDisc(id: BlockId | number): boolean {
  return (
    id === BlockId.MUSIC_DISC_CAT ||
    id === BlockId.MUSIC_DISC_BLOCKS ||
    id === BlockId.MUSIC_DISC_PIGSTEP
  );
}

/** Returns true for potion bottles (`WATER_BOTTLE`, `AWKWARD_POTION`, `POTION_*`). */
export function isPotionItem(id: BlockId | number): boolean {
  return id >= BlockId.WATER_BOTTLE && id <= BlockId.POTION_SLOWNESS;
}

/** Returns blast resistance for explosion raycasting (falls back cleanly from hardness). */
export function getBlastResistance(id: BlockId | number): number {
  const def = _defsById[id] ?? AIR_DEF;
  if (def.blastResistance !== undefined) return def.blastResistance;
  if (def.hardness < 0) return 3600000;
  return Math.max(0, def.hardness * 2);
}

/** Returns Furnace fuel burn ticks (`0` if item is not valid furnace fuel). */
export function getFuelTicks(id: BlockId | number): number {
  return (_defsById[id] ?? AIR_DEF).fuelTicks ?? 0;
}

/** Returns minimum tool harvest tier required to drop loot (`0` = bare hand). */
export function getMinHarvestTier(id: BlockId | number): number {
  return (_defsById[id] ?? AIR_DEF).minHarvestTier ?? 0;
}

/**
 * Walks `prevOxidationId` back to oxidation stage 0 for any unwaxed Copper block
 * (used for direct lightning rod base full de-oxidation).
 * Waxed or non-copper blocks are returned unchanged.
 */
export function getBaseOxidationId(id: BlockId | number): BlockId {
  let cur = id as BlockId;
  for (let step = 0; step < 4; step++) {
    const def = _defsById[cur];
    if (!def || def.waxed || def.prevOxidationId === undefined) {
      return cur;
    }
    cur = def.prevOxidationId;
  }
  return cur;
}

/** Resolves the TextureId for a specific cardinal face of a block. */
export function getBlockFaceTexture(
  def: BlockDef,
  face: 'top' | 'bottom' | 'north' | 'south' | 'east' | 'west',
): TextureId {
  switch (face) {
    case 'top':
      return def.textures.top;
    case 'bottom':
      return def.textures.bottom;
    case 'north':
      return def.textures.north ?? def.textures.side;
    case 'south':
      return def.textures.south ?? def.textures.side;
    case 'east':
      return def.textures.east ?? def.textures.side;
    case 'west':
      return def.textures.west ?? def.textures.side;
  }
}
