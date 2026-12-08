/**
 * Block, Item, and Texture Registry for WebCraft.
 * Defines all texture layers (0..83), block IDs (0..95), item-only IDs (100..110),
 * geometry shapes, physical/optical attributes, Redstone rules, Phase 3 Copper
 * 4-stage oxidation + waxing variant graphs, and Phase 4 1.17 Caves & Cliffs
 * Amethyst, Glow Berries, Dripstone, Powder Snow, and Candles.
 */

export enum TextureId {
  // Phase 1 Core Terrain & Building (0..19)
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

  // Phase 2 Full Redstone System (20..55)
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

  // Phase 3 Full 1.17 Copper System (56..68)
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

  // Phase 4 1.17 Caves & Cliffs Ecosystem (69..83)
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
}

/** Total number of procedural 32×32 texture layers in Phase 4. */
export const TEXTURE_COUNT = 84;

export enum BlockId {
  // Phase 1 Core Blocks (0..18)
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

  // Phase 2 Full Redstone System (19..43)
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

  // Phase 3 Full 1.17 Copper System — Ores & 32 Copper Variants + Lightning Rod (44..78)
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

  // Phase 4 1.17 Caves & Cliffs Blocks (79..95)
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

  // Phase 3 Copper Items & Tools (100..105, isItemOnly: true)
  RAW_COPPER = 100,
  COPPER_INGOT = 101,
  HONEYCOMB = 102,
  COPPER_AXE = 103,
  COPPER_PICKAXE = 104,
  SPYGLASS = 105,

  // Phase 4 Caves & Cliffs Items & Gear (106..110, isItemOnly: true)
  AMETHYST_SHARD = 106,
  GLOW_BERRIES = 107,
  FLINT_AND_STEEL = 108,
  LEATHER_BOOTS = 109,
  AXOLOTL_BUCKET = 110,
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
  | 'vine';

export type BlockCategory = 'building' | 'redstone' | 'copper' | 'caves' | 'nature';
export type PreferredTool = 'pickaxe' | 'axe';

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
  /** If true, this ID represents a non-placeable inventory item/tool (100..105). */
  isItemOnly?: boolean;
  /** Max stack size in inventory slots (default 64; tools & spyglass = 1). */
  maxStack?: number;
  /** Preferred Copper tool for 2.5x Survival mining speedup. */
  preferredTool?: PreferredTool;
  /** Whether entities collide with this block's default bounding volume. */
  solid: boolean;
  /** Whether this block completely occludes adjacent faces and blocks skylight. */
  opaque: boolean;
  /** Whether this block renders in the alpha-blended translucent pass (e.g. water, slime). */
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
      solid: true,
      opaque: cfg.opaque,
      translucent: false,
      selectable: true,
      lightEmission: 0,
      lightFilter: cfg.lightFilter,
      hardness: cfg.hardness,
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
      solid: true,
      opaque: cfg.opaque,
      translucent: false,
      selectable: true,
      lightEmission: 0,
      lightFilter: cfg.lightFilter,
      hardness: cfg.hardness,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.65,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.55,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.4,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.2,
    dropId: BlockId.DEEPSLATE,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 1,
    hardness: 0.25,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.55,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.65,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
    dropId: BlockId.COAL_ORE,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.0,
    dropId: BlockId.IRON_ORE,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.6,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.2,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.8,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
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
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.35,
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
    displayName: '压力板',
    shape: 'plate',
    category: 'redstone',
    preferredTool: 'pickaxe',
    solid: false,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0.4,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.8,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 5.0,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 2.0,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 2.0,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.8,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.0,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 2.8,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.8,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.0,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 1.5,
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
    solid: true,
    opaque: false,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 1.2,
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
    solid: true,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.4,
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
    solid: false,
    opaque: true,
    translucent: false,
    selectable: true,
    lightEmission: 0,
    lightFilter: 15,
    hardness: 0.35,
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
];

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
    def.id !== BlockId.WATER,
);

const CATALOG_ENTRIES: BlockDef[] = DEF_LIST.filter(
  (def) =>
    !def.hiddenFromCatalog &&
    def.id !== BlockId.AIR &&
    def.id !== BlockId.BEDROCK &&
    def.id !== BlockId.WATER,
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
 * State-aware collision check: open doors (`IRON_DOOR`, `OAK_DOOR`) and open
 * `IRON_TRAPDOOR` (`(meta & 0x04) !== 0`) are non-solid so entities pass through freely.
 */
export function isBlockSolidAt(id: BlockId | number, meta: number): boolean {
  if (
    id === BlockId.IRON_DOOR ||
    id === BlockId.OAK_DOOR ||
    id === BlockId.IRON_TRAPDOOR
  ) {
    return (meta & 0x04) === 0;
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
  BlockId.NOTE_BLOCK,
  BlockId.CHEST,
  BlockId.HOPPER,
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
 * - Static emitters (including Amethyst buds/cluster `1/2/4/5`) fall back to `def.lightEmission`.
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
  return (_defsById[id] ?? AIR_DEF).lightEmission;
}

/** Returns true if the given ID is a non-placeable inventory item or tool (100..110). */
export function isItemOnly(id: BlockId | number): boolean {
  return (_defsById[id] ?? AIR_DEF).isItemOnly === true;
}

/** Returns the maximum stack count for a block/item ID (default 64; tools/spyglass/gear = 1). */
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
// Phase 4 1.17 Caves & Cliffs Block Helpers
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
