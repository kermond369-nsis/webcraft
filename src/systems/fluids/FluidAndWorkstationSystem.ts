/**
 * Minecraft 1.17 Fluids, Workstations, Farming, Bone Meal & Interactive Utility System for WebCraft.
 *
 * Self-contained 20 TPS simulation module cleanly decoupled from Three.js / DOM:
 * 1. **Water & Lava Fluids**:
 *    - Scheduled flow propagation (`WATER`: 5 gt/step, range 7, 2×2 infinite source formation;
 *      `LAVA`: 30 gt/step, range 3 via step-drop 2 -> visual levels `0/2/4/6`),
 *    - Falling columns (`meta |= 8`), upstream source-removal drainage,
 *    - Authentic Water + Lava mixing (`OBSIDIAN`, `COBBLESTONE`, `STONE` + fizz SFX + smoke),
 *    - Sponge water absorption (`SPONGE -> WET_SPONGE`).
 * 2. **Furnace, Blast Furnace & Smoker (`FURNACE=141`, `BLAST_FURNACE=142`, `SMOKER=143`)**:
 *    - Live 20 TPS `BlockEntity` smelting (`slots: [0=input, 1=fuel, 2=output]`),
 *    - `cookMaxTicks`: `200` (standard Furnace) / `100` (2× Blast Furnace & Smoker),
 *    - Fuel consumption via `getFuelTicks`, Lava Bucket -> Bucket & Wet Sponge -> Water Bucket,
 *    - Lit state bit (`meta |= 8`) driving dynamic block light `13` and glowing front face.
 * 3. **Brewing Stand (`BREWING_STAND=146`)**:
 *    - Live 20 TPS `BlockEntity` brewing matching `types.ts` & `HUD.ts`:
 *      `slots: [0=ingredient, 1..3=potion bottles, 4=blaze powder fuel]`,
 *    - 200-tick (10s) brew cycle (`brewTicks` counts `400 -> 0` by `2/t` so HUD 0..400 gauge animates 0%->100%),
 *    - Complete MC 1.17 recipe graph covering `AWKWARD_POTION` + all 14 drinkable potions (`422..435`).
 * 4. **Farming, Trees, Fire, Big Dripleaf Tilt, Bone Meal & 1.17 Utility Interactions**:
 *    - Random-tick Farmland hydration, Wheat crop growth, Sugar Cane growth, Sapling -> Tree growth,
 *    - Fire lifetime, rain extinguishing, and adjacent TNT ignition,
 *    - `BIG_DRIPLEAF` 4-stage tilt (`0 -> unstable -> partial -> full non-solid -> reset`) locked by Redstone,
 *    - `applyBoneMeal` (Wheat, Saplings, Azalea Tree, Moss Block spread, Glow Lichen, Cave Vines, Dripleaf, Grass),
 *    - `interactCauldron`, `interactComposter`, `interactJukebox`, `interactLectern`, `interactFarmlandTill`, `interactBucket`.
 */

import type {
  BlockEntityData,
  BrewingStandBlockEntityData,
  ContainerKind,
  ContainerState,
  FurnaceBlockEntityData,
  InventorySlot,
  JukeboxBlockEntityData,
  LecternBlockEntityData,
  Vec3,
} from '../../core/types';
import type { SoundEngine } from '../../audio/SoundEngine';
import {
  BlockId,
  getFuelTicks,
  getMaxStackSize,
  getToolProps,
  isFurnaceBlock,
  isMusicDisc,
  isOpaque,
  isSolid,
} from '../../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  SUBCHUNK_VOLUME,
  subIndex,
  worldToChunkCoord,
  type Chunk,
} from '../../voxel/Chunk';
import { getSmeltingResult, type FurnaceKind } from '../crafting/CraftingSystem';

// =========================================================================
// Constants & Bit Conventions (100% synced with BlockRegistry, ExtraBlockShapes, HUD)
// =========================================================================

export const WATER_FLOW_DELAY_TICKS = 5;
export const WATER_STEP_DROP = 1;
export const WATER_MAX_FLOW_LEVEL = 7;

export const LAVA_FLOW_DELAY_TICKS = 30;
export const LAVA_STEP_DROP = 2;
export const LAVA_MAX_FLOW_LEVEL = 6; // 3 horizontal steps: 0 -> 2 -> 4 -> 6

export const FLUID_FALLING_BIT = 0x08;
export const FLUID_LEVEL_MASK = 0x07;

export const FURNACE_SLOT_INPUT = 0;
export const FURNACE_SLOT_FUEL = 1;
export const FURNACE_SLOT_OUTPUT = 2;
export const FURNACE_COOK_TICKS = 200;
export const FAST_FURNACE_COOK_TICKS = 100;

/** Matches `types.ts` `BrewingStandBlockEntityData` & `HUD.ts` modal layout. */
export const BREWING_SLOT_INGREDIENT = 0;
export const BREWING_SLOT_BOTTLES = [1, 2, 3] as const;
export const BREWING_SLOT_FUEL = 4;
/** HUD progress bar reads `(400 - brewTicks) / 400`; decrementing by 2/t finishes in 200 ticks (10s). */
export const BREWING_DISPLAY_MAX_TICKS = 400;
export const BREWING_STEP_PER_TICK = 2;
export const BREWING_FUEL_PER_POWDER = 20;

/** Matches `ExtraBlockShapes.ts` & `BlockRegistry.getBlockLightEmission` for `CAULDRON`. */
export const CAULDRON_META_EMPTY = 0x00;
export const CAULDRON_META_WATER_FULL = 0x03;
export const CAULDRON_META_LAVA = 0x0b; // (meta & 0x0c) === 0x08 -> light 15, Comparator 3
export const CAULDRON_META_SNOW_FULL = 0x0f; // (meta & 0x0c) === 0x0c -> Powder Snow 3/3

/** Matches `BlockRegistry.isBlockSolidAt` & `ExtraBlockShapes.ts` for `BIG_DRIPLEAF`. */
export const DRIPLEAF_TILT_NONE = 0x00;
export const DRIPLEAF_TILT_UNSTABLE = 0x04;
export const DRIPLEAF_TILT_PARTIAL = 0x08;
export const DRIPLEAF_TILT_FULL = 0x0c; // Non-solid!

/** Campfire cooking constants (`meta & 4 === 0` lit, `meta & 4 !== 0` extinguished). */
export const CAMPFIRE_EXTINGUISHED_BIT = 0x04;
export const CAMPFIRE_MAX_SLOTS = 4;
export const CAMPFIRE_COOK_TICKS = 200;

/** Single cooking slot inside a Campfire's BlockEntity (`type: 'campfire'`). */
export interface CampfireCookingSlot {
  inputId: BlockId;
  outputId: BlockId;
  ticksLeft: number;
}

const CAMPFIRE_COOKING_TABLE: Readonly<Record<number, BlockId>> = {
  [BlockId.RAW_BEEF]: BlockId.COOKED_BEEF,
  [BlockId.RAW_PORKCHOP]: BlockId.COOKED_PORKCHOP,
  [BlockId.RAW_CHICKEN]: BlockId.COOKED_CHICKEN,
  [BlockId.POTATO]: BlockId.BAKED_POTATO,
};

/** Returns the cooked food `BlockId` for campfire-cookable raw food, or `null` if not cookable. */
export function getCampfireCookOutput(itemId: BlockId | number): BlockId | null {
  return CAMPFIRE_COOKING_TABLE[itemId] ?? null;
}

const MAX_FLUID_UPDATES_PER_TICK = 128;
const RANDOM_SAMPLE_CHUNK_RADIUS = 4;
const RANDOM_SAMPLES_PER_SUBCHUNK = 2;
const SPONGE_MAX_ABSORB = 65;
const SPONGE_MAX_RADIUS = 6;
const COMPOSTER_RIPEN_DELAY_TICKS = 20;

const DIR4_DX = new Int8Array([0, 1, 0, -1]);
const DIR4_DZ = new Int8Array([-1, 0, 1, 0]);
const DIR6_DX = new Int8Array([0, 1, 0, -1, 0, 0]);
const DIR6_DY = new Int8Array([0, 0, 0, 0, 1, -1]);
const DIR6_DZ = new Int8Array([-1, 0, 1, 0, 0, 0]);

/** Blocks washed away and popped as drops when water or lava flows into them. */
const FLUID_WASHABLE_BLOCKS = new Set<number>([
  BlockId.REDSTONE_DUST,
  BlockId.REDSTONE_TORCH,
  BlockId.TORCH,
  BlockId.SOUL_TORCH,
  BlockId.FIRE,
  BlockId.LEVER,
  BlockId.STONE_BUTTON,
  BlockId.OAK_BUTTON,
  BlockId.REPEATER,
  BlockId.COMPARATOR,
  BlockId.TRIPWIRE,
  BlockId.TRIPWIRE_HOOK,
  BlockId.RAIL,
  BlockId.POWERED_RAIL,
  BlockId.DETECTOR_RAIL,
  BlockId.ACTIVATOR_RAIL,
  BlockId.WHEAT_CROPS,
  BlockId.SUGAR_CANE,
  BlockId.OAK_SAPLING,
  BlockId.BIRCH_SAPLING,
  BlockId.SPRUCE_SAPLING,
  BlockId.TALL_GRASS,
  BlockId.POPPY,
  BlockId.DANDELION,
  BlockId.MOSS_CARPET,
  BlockId.AZALEA,
  BlockId.FLOWERING_AZALEA,
  BlockId.SMALL_DRIPLEAF,
  BlockId.SPORE_BLOSSOM,
  BlockId.HANGING_ROOTS,
  BlockId.COBWEB,
  BlockId.CAVE_VINES,
]);

/** Surface stone/earth blocks convertible into `MOSS_BLOCK` by Bone Meal in MC 1.17. */
const MOSS_REPLACEABLE = new Set<number>([
  BlockId.STONE,
  BlockId.DEEPSLATE,
  BlockId.TUFF,
  BlockId.GRANITE,
  BlockId.DIORITE,
  BlockId.ANDESITE,
  BlockId.DIRT,
  BlockId.GRASS,
  BlockId.ROOTED_DIRT,
]);

/** MC 1.17 Composter item fill probabilities (`0.3` to `1.0`). */
const COMPOST_CHANCES: Readonly<Record<number, number>> = {
  // 30%
  [BlockId.WHEAT_SEEDS]: 0.3,
  [BlockId.OAK_SAPLING]: 0.3,
  [BlockId.BIRCH_SAPLING]: 0.3,
  [BlockId.SPRUCE_SAPLING]: 0.3,
  [BlockId.OAK_LEAVES]: 0.3,
  [BlockId.BIRCH_LEAVES]: 0.3,
  [BlockId.SPRUCE_LEAVES]: 0.3,
  [BlockId.AZALEA_LEAVES]: 0.3,
  [BlockId.TALL_GRASS]: 0.3,
  [BlockId.MOSS_CARPET]: 0.3,
  [BlockId.SMALL_DRIPLEAF]: 0.3,
  [BlockId.HANGING_ROOTS]: 0.3,
  [BlockId.GLOW_BERRIES]: 0.3,
  [BlockId.SWEET_BERRIES]: 0.3,
  // 50%
  [BlockId.SUGAR_CANE]: 0.5,
  [BlockId.CACTUS]: 0.5,
  [BlockId.MELON_SLICE]: 0.5,
  [BlockId.GLOW_LICHEN]: 0.5,
  [BlockId.FLOWERING_AZALEA_LEAVES]: 0.5,
  // 65%
  [BlockId.APPLE]: 0.65,
  [BlockId.WHEAT]: 0.65,
  [BlockId.CARROT]: 0.65,
  [BlockId.POTATO]: 0.65,
  [BlockId.POPPY]: 0.65,
  [BlockId.DANDELION]: 0.65,
  [BlockId.MOSS_BLOCK]: 0.65,
  [BlockId.AZALEA]: 0.65,
  [BlockId.BIG_DRIPLEAF]: 0.65,
  [BlockId.SPORE_BLOSSOM]: 0.65,
  [BlockId.PUMPKIN]: 0.65,
  [BlockId.MELON]: 0.65,
  // 85%
  [BlockId.BREAD]: 0.85,
  [BlockId.BAKED_POTATO]: 0.85,
  [BlockId.COOKIE]: 0.85,
  [BlockId.HAY_BALE]: 0.85,
  [BlockId.FLOWERING_AZALEA]: 0.85,
  // 100%
  [BlockId.PUMPKIN_PIE]: 1.0,
};

// =========================================================================
// Public Contracts & Interfaces
// =========================================================================

/** Minimal voxel world interface structurally satisfied by `ChunkManager` and mockable in tests. */
export interface FluidWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta(x: number, y: number, z: number): number;
  setBlock(x: number, y: number, z: number, blockId: BlockId | number, meta?: number): boolean;
  setMeta(x: number, y: number, z: number, meta: number): boolean;
  getBlockEntity(x: number, y: number, z: number): BlockEntityData | undefined;
  setBlockEntity(x: number, y: number, z: number, entity: BlockEntityData | null): void;
  getSkyLight?(x: number, y: number, z: number): number;
  getBlockLight?(x: number, y: number, z: number): number;
  isChunkLoaded?(cx: number, cz: number): boolean;
  getChunk?(cx: number, cz: number): Chunk | undefined;
  getAllLoadedChunks?(): Chunk[];
}

export interface FluidAndWorkstationCallbacks {
  /** Wire to `redstoneEngine.notifyBlockChanged(x, y, z, reason)` so Observers & Comparators react. */
  onBlockStateChanged?: (x: number, y: number, z: number, reason: string) => void;
  /** Wire to `redstoneEngine.notifyContainerChanged(x, y, z)` for Comparator fullness updates. */
  onContainerChanged?: (x: number, y: number, z: number) => void;
  /** Wire to `hud.updateContainer(state)` so open Furnace / Brewing Stand modals animate live. */
  onContainerUpdated?: (state: ContainerState) => void;
  /** Wire to `itemEntityManager.spawnBlockDrop(blockId, count, [x, y, z])` for washed/harvested items. */
  onSpawnDrop?: (x: number, y: number, z: number, blockId: BlockId, count: number) => void;
  /** Wire to `projectileManager.spawnPrimedTnt(x, y, z)` when Fire ignites adjacent TNT. */
  onIgniteTnt?: (x: number, y: number, z: number) => void;
  /** Wire to `redstoneEngine.pulseLectern(x, y, z)` when a Lectern page turns. */
  onLecternPulse?: (x: number, y: number, z: number) => void;
  /** Wire to `redstoneEngine.isBlockPowered(x, y, z)` to lock `BIG_DRIPLEAF` tilt when powered. */
  isBlockPowered?: (x: number, y: number, z: number) => boolean;
  /** Optional smoke particle emitter (lava/water fizz, lit furnace, extinguished fire). */
  onSpawnSmoke?: (pos: Vec3, count?: number) => void;
  /** Optional rich particle emitter for Bone Meal, Brewing, Cauldron splashes & Composting. */
  onSpawnParticles?: (
    pos: Vec3,
    kind: 'bonemeal' | 'brew' | 'splash' | 'fizz' | 'compost',
  ) => void;
}

export interface FluidAndWorkstationOptions {
  sound?: SoundEngine;
  callbacks?: FluidAndWorkstationCallbacks;
  /** Optional random-tick growth speed multiplier (`1..300`, synced with Copper/Caves speed). */
  growthSpeed?: number;
}

export interface FluidTickContext {
  /** True during thunderstorms / rain (extinguishes sky-exposed Fire). */
  isRaining?: boolean;
  /** Optional deterministic RNG for unit testing. */
  rng?: () => number;
}

export interface BoneMealResult {
  applied: boolean;
  message?: string;
}

export interface WorkstationInteractionResult {
  handled: boolean;
  /** Replace the player's currently held single item (e.g. `WATER_BUCKET -> BUCKET`). */
  replaceHeldItem?: BlockId;
  /** Decrement the player's held stack by this count (default `0`). */
  consumeHeldCount?: number;
  /** Additional item to add to player inventory (or drop if full). */
  giveItem?: { blockId: BlockId; count: number };
  /** Localized Chinese status toast. */
  toast?: string;
}

interface ScheduledFluidEntry {
  x: number;
  y: number;
  z: number;
  targetTick: number;
}

interface DripleafTiltState {
  stage: 1 | 2 | 3;
  nextTick: number;
}

// =========================================================================
// Pure Brewing & Composting Lookup Helpers
// =========================================================================

/**
 * Resolves the Minecraft 1.17 Brewing Stand output potion for `(basePotionId, ingredientId)`.
 * Covers `WATER_BOTTLE -> AWKWARD_POTION` and ALL 14 drinkable potions (`422..435`).
 */
export function getBrewingOutput(
  basePotionId: BlockId | number,
  ingredientId: BlockId | number,
): BlockId | null {
  if (basePotionId === BlockId.WATER_BOTTLE) {
    if (ingredientId === BlockId.NETHER_WART) return BlockId.AWKWARD_POTION;
    if (ingredientId === BlockId.FERMENTED_SPIDER_EYE) return BlockId.POTION_WEAKNESS;
    return null;
  }

  if (basePotionId === BlockId.AWKWARD_POTION) {
    switch (ingredientId) {
      case BlockId.GLISTERING_MELON:
        return BlockId.POTION_HEALING;
      case BlockId.GHAST_TEAR:
        return BlockId.POTION_REGENERATION;
      case BlockId.SUGAR:
        return BlockId.POTION_SWIFTNESS;
      case BlockId.SLIMEBALL:
      case BlockId.FEATHER:
        return BlockId.POTION_LEAPING;
      case BlockId.BLAZE_POWDER:
        return BlockId.POTION_STRENGTH;
      case BlockId.MAGMA_CREAM:
        return BlockId.POTION_FIRE_RESISTANCE;
      case BlockId.PUFFERFISH:
        return BlockId.POTION_WATER_BREATHING;
      case BlockId.GOLDEN_CARROT:
        return BlockId.POTION_NIGHT_VISION;
      case BlockId.PHANTOM_MEMBRANE:
        return BlockId.POTION_SLOW_FALLING;
      case BlockId.SPIDER_EYE:
        return BlockId.POTION_POISON;
      case BlockId.SHIELD:
      case BlockId.IRON_INGOT:
        return BlockId.POTION_TURTLE_MASTER;
      default:
        return null;
    }
  }

  // Authentic MC 1.17 Fermented Spider Eye corruption recipes (among registered potions)
  if (ingredientId === BlockId.FERMENTED_SPIDER_EYE) {
    if (basePotionId === BlockId.POTION_NIGHT_VISION) return BlockId.POTION_INVISIBILITY;
    if (basePotionId === BlockId.POTION_SWIFTNESS || basePotionId === BlockId.POTION_LEAPING) {
      return BlockId.POTION_SLOWNESS;
    }
  }

  return null;
}

/** Returns the MC 1.17 Composter fill chance (`0` if item is not compostable). */
export function getCompostChance(itemId: BlockId | number): number {
  return COMPOST_CHANCES[itemId] ?? 0;
}

function posKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function parsePosKey(key: string): Vec3 {
  const i1 = key.indexOf(',');
  const i2 = key.indexOf(',', i1 + 1);
  return [
    Number(key.slice(0, i1)),
    Number(key.slice(i1 + 1, i2)),
    Number(key.slice(i2 + 1)),
  ];
}

function makeEmptySlots(count: number): InventorySlot[] {
  const arr: InventorySlot[] = new Array(count);
  for (let i = 0; i < count; i++) {
    arr[i] = { blockId: BlockId.AIR, count: 0 };
  }
  return arr;
}

function furnaceBlockToKind(blockId: BlockId): FurnaceKind {
  if (blockId === BlockId.BLAST_FURNACE) return 'blast_furnace';
  if (blockId === BlockId.SMOKER) return 'smoker';
  return 'furnace';
}

function furnaceBlockToTitle(blockId: BlockId): string {
  if (blockId === BlockId.BLAST_FURNACE) return '高炉';
  if (blockId === BlockId.SMOKER) return '烟熏炉';
  return '熔炉';
}

// =========================================================================
// FluidAndWorkstationSystem Class
// =========================================================================

export class FluidAndWorkstationSystem {
  private readonly world: FluidWorldAccess;
  private readonly sound?: SoundEngine;
  private callbacks: FluidAndWorkstationCallbacks;
  private growthSpeed: number;

  private lastTick = 0;

  /** Deduplicated scheduled fluid updates keyed by `posKey(x, y, z)`. */
  private readonly fluidQueue = new Map<string, ScheduledFluidEntry>();
  /** Loaded active Furnace / Blast Furnace / Smoker coordinates. */
  private readonly activeFurnaces = new Set<string>();
  /** Loaded active Brewing Stand coordinates. */
  private readonly activeBrewingStands = new Set<string>();
  /** Loaded placed Fire coordinates for lifetime, rain extinguish & TNT ignition. */
  private readonly activeFires = new Set<string>();
  /** Active `BIG_DRIPLEAF` tilt state machine keyed by `posKey(x, y, z)`. */
  private readonly tiltingDripleaves = new Map<string, DripleafTiltState>();
  /** Composters at level 7 ripening to level 8 (`posKey -> readyTick`). */
  private readonly ripeningComposters = new Map<string, number>();
  /** Loaded active Campfires currently cooking food items (`posKey`). */
  private readonly activeCampfires = new Set<string>();

  constructor(world: FluidWorldAccess, options: FluidAndWorkstationOptions = {}) {
    this.world = world;
    this.sound = options.sound;
    this.callbacks = options.callbacks ?? {};
    this.growthSpeed = Math.max(1, options.growthSpeed ?? 1);
  }

  public setCallbacks(callbacks: FluidAndWorkstationCallbacks): void {
    this.callbacks = callbacks;
  }

  public setGrowthSpeed(speed: number): void {
    this.growthSpeed = Math.max(1, Math.min(300, speed));
  }

  public getPendingFluidCount(): number {
    return this.fluidQueue.size;
  }

  /** Clears all runtime queues and tracked workstation sets on world reload/reset. */
  public reset(currentTick = 0): void {
    this.lastTick = currentTick;
    this.fluidQueue.clear();
    this.activeFurnaces.clear();
    this.activeBrewingStands.clear();
    this.activeFires.clear();
    this.tiltingDripleaves.clear();
    this.ripeningComposters.clear();
    this.activeCampfires.clear();
  }

  // =========================================================================
  // Chunk & Block Lifecycle Hooks
  // =========================================================================

  /** Scans a newly loaded chunk for Furnaces, Brewing Stands, Fire, Campfires, and ripening Composters. */
  public scanChunk(chunk: Chunk): void {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;
    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const sub = chunk.subChunks[sy];
      if (!sub || sub.nonEmptyCount === 0) continue;
      const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
      const blocks = sub.blocks;
      const metaArr = sub.meta;
      for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
        for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
          for (let lx = 0; lx < SUBCHUNK_SIZE; lx++) {
            const idx = subIndex(lx, ly, lz);
            const id = blocks[idx];
            if (isFurnaceBlock(id)) {
              this.activeFurnaces.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.BREWING_STAND) {
              this.activeBrewingStands.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.FIRE) {
              this.activeFires.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.CAMPFIRE) {
              const be = chunk.getBlockEntity(lx, baseY + ly, lz);
              if (be && Array.isArray(be.data.items) && be.data.items.length > 0) {
                this.activeCampfires.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
              }
            } else if (id === BlockId.COMPOSTER && (metaArr[idx] & 0x0f) === 7) {
              this.ripeningComposters.set(
                posKey(baseX + lx, baseY + ly, baseZ + lz),
                this.lastTick + COMPOSTER_RIPEN_DELAY_TICKS,
              );
            }
          }
        }
      }
    }
  }

  /** Unregisters tracked workstations and queues for an unloading chunk `(cx, cz)`. */
  public unregisterChunk(cx: number, cz: number): void {
    const minX = cx * CHUNK_SIZE;
    const maxX = minX + CHUNK_SIZE - 1;
    const minZ = cz * CHUNK_SIZE;
    const maxZ = minZ + CHUNK_SIZE - 1;

    const pruneSet = (set: Set<string>): void => {
      for (const key of set) {
        const [x, , z] = parsePosKey(key);
        if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
          set.delete(key);
        }
      }
    };
    const pruneMap = <T>(map: Map<string, T>): void => {
      for (const key of map.keys()) {
        const [x, , z] = parsePosKey(key);
        if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
          map.delete(key);
        }
      }
    };

    pruneSet(this.activeFurnaces);
    pruneSet(this.activeBrewingStands);
    pruneSet(this.activeFires);
    pruneSet(this.activeCampfires);
    pruneMap(this.fluidQueue);
    pruneMap(this.tiltingDripleaves);
    pruneMap(this.ripeningComposters);
  }

  /** Call whenever a player modifies slots inside an open Furnace or Brewing Stand modal. */
  public notifyWorkstationChanged(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    if (isFurnaceBlock(id)) {
      this.activeFurnaces.add(posKey(bx, by, bz));
    } else if (id === BlockId.BREWING_STAND) {
      this.activeBrewingStands.add(posKey(bx, by, bz));
    }
  }

  /** Call immediately after a block is placed at `(x, y, z)`. */
  public onBlockPlaced(x: number, y: number, z: number, blockId: BlockId, _meta: number = 0): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);

    if (isFurnaceBlock(blockId)) {
      this.activeFurnaces.add(key);
    } else if (blockId === BlockId.BREWING_STAND) {
      this.activeBrewingStands.add(key);
    } else if (blockId === BlockId.FIRE) {
      this.activeFires.add(key);
      this.igniteAdjacentTntFromFire(bx, by, bz);
    } else if (blockId === BlockId.SPONGE) {
      this.tryAbsorbWaterWithSponge(bx, by, bz);
    }

    this.scheduleFluidAround(bx, by, bz);
  }

  /** Call immediately after a block at `(x, y, z)` is broken (replaced with AIR). */
  public onBlockBroken(x: number, y: number, z: number, prevBlockId: BlockId): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);

    if (isFurnaceBlock(prevBlockId)) {
      this.activeFurnaces.delete(key);
    } else if (prevBlockId === BlockId.BREWING_STAND) {
      this.activeBrewingStands.delete(key);
    } else if (prevBlockId === BlockId.FIRE) {
      this.activeFires.delete(key);
    } else if (prevBlockId === BlockId.CAMPFIRE) {
      this.spillCampfireItems(bx, by, bz);
    } else if (prevBlockId === BlockId.BIG_DRIPLEAF) {
      this.tiltingDripleaves.delete(key);
    } else if (prevBlockId === BlockId.COMPOSTER) {
      this.ripeningComposters.delete(key);
    }

    // Break unsupported crops / sugar cane resting above broken soil
    if (by + 1 <= MAX_Y) {
      const aboveId = this.world.getBlock(bx, by + 1, bz);
      if (aboveId === BlockId.WHEAT_CROPS) {
        const age = this.world.getMeta(bx, by + 1, bz) & 0x07;
        this.world.setBlock(bx, by + 1, bz, BlockId.AIR, 0);
        this.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.WHEAT_SEEDS, 1);
        if (age >= 7) {
          this.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.WHEAT, 1);
        }
        this.callbacks.onBlockStateChanged?.(bx, by + 1, bz, 'crop_pop');
      } else if (aboveId === BlockId.SUGAR_CANE) {
        let cy = by + 1;
        while (cy <= MAX_Y && this.world.getBlock(bx, cy, bz) === BlockId.SUGAR_CANE) {
          this.world.setBlock(bx, cy, bz, BlockId.AIR, 0);
          this.callbacks.onSpawnDrop?.(bx, cy, bz, BlockId.SUGAR_CANE, 1);
          this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'sugar_cane_pop');
          cy++;
        }
      }
    }

    this.scheduleFluidAround(bx, by, bz);
  }

  /** Schedules a fluid update at `(x, y, z)` after `delayTicks` (auto-inferred from block ID if omitted). */
  public scheduleFluidUpdate(x: number, y: number, z: number, delayTicks?: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;

    const id = this.world.getBlock(bx, by, bz);
    if (id !== BlockId.WATER && id !== BlockId.LAVA) return;

    const delay =
      delayTicks !== undefined
        ? Math.max(0, Math.floor(delayTicks))
        : id === BlockId.WATER
          ? WATER_FLOW_DELAY_TICKS
          : LAVA_FLOW_DELAY_TICKS;
    const targetTick = this.lastTick + delay;
    const key = posKey(bx, by, bz);
    const existing = this.fluidQueue.get(key);
    if (existing && existing.targetTick <= targetTick) return;
    this.fluidQueue.set(key, { x: bx, y: by, z: bz, targetTick });
  }

  // =========================================================================
  // Master 20 TPS Simulation Tick
  // =========================================================================

  /**
   * Advances fluids, Furnaces/Blast Furnaces/Smokers, Brewing Stands, Campfires,
   * Big Dripleaf tilt, Composter ripening, Fire, and random-tick farming/trees by 1 game tick.
   */
  public tick(currentTick: number, playerPos?: Vec3, ctx: FluidTickContext = {}): void {
    this.lastTick = currentTick;
    const rng = ctx.rng ?? Math.random;
    const isRaining = ctx.isRaining === true;

    this.tickFluids(currentTick);
    this.tickFurnaces(currentTick);
    this.tickBrewingStands();
    this.tickCampfires(currentTick);
    this.tickComposters(currentTick);
    this.tickBigDripleaves(currentTick, playerPos);
    this.tickFires(currentTick, isRaining, rng);

    if (playerPos) {
      this.tickRandomFarming(playerPos, rng);
    }
  }

  // =========================================================================
  // 1. Water & Lava Fluid Physics + Water/Lava Mixing + Sponge
  // =========================================================================

  private scheduleFluidAround(x: number, y: number, z: number): void {
    this.scheduleFluidUpdate(x, y, z);
    for (let d = 0; d < 6; d++) {
      this.scheduleFluidUpdate(x + DIR6_DX[d], y + DIR6_DY[d], z + DIR6_DZ[d]);
    }
  }

  private tickFluids(currentTick: number): void {
    if (this.fluidQueue.size === 0) return;

    const due: ScheduledFluidEntry[] = [];
    for (const [key, entry] of this.fluidQueue) {
      if (entry.targetTick <= currentTick) {
        due.push(entry);
        this.fluidQueue.delete(key);
        if (due.length >= MAX_FLUID_UPDATES_PER_TICK) break;
      }
    }

    for (let i = 0; i < due.length; i++) {
      const e = due[i];
      this.processFluidBlock(e.x, e.y, e.z);
    }
  }

  private processFluidBlock(x: number, y: number, z: number): void {
    if (y < MIN_Y || y > MAX_Y) return;
    const fluidId = this.world.getBlock(x, y, z);
    if (fluidId !== BlockId.WATER && fluidId !== BlockId.LAVA) return;

    // 1. Check immediate Water + Lava mixing before spreading
    if (this.tryMixFluidsAt(x, y, z, fluidId)) {
      return;
    }

    const isWater = fluidId === BlockId.WATER;
    const stepDrop = isWater ? WATER_STEP_DROP : LAVA_STEP_DROP;
    const maxLevel = isWater ? WATER_MAX_FLOW_LEVEL : LAVA_MAX_FLOW_LEVEL;
    const delay = isWater ? WATER_FLOW_DELAY_TICKS : LAVA_FLOW_DELAY_TICKS;

    let meta = this.world.getMeta(x, y, z);

    // 2. Non-source fluid: verify upstream support (source formation, level decay, or drainage!)
    if (meta !== 0) {
      let adjacentSources = 0;
      let minHorizLevel = 99;

      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (this.world.getBlock(nx, y, nz) === fluidId) {
          const nMeta = this.world.getMeta(nx, y, nz);
          if (nMeta === 0) {
            adjacentSources++;
            minHorizLevel = 0;
          } else {
            const effLvl = (nMeta & FLUID_FALLING_BIT) !== 0 ? 0 : (nMeta & FLUID_LEVEL_MASK);
            if (effLvl < minHorizLevel) minHorizLevel = effLvl;
          }
        }
      }

      // 2×2 Infinite Water Source formation (2+ horizontal water sources + solid or water source underneath)
      if (isWater && adjacentSources >= 2) {
        const belowId = y - 1 >= MIN_Y ? this.world.getBlock(x, y - 1, z) : BlockId.BEDROCK;
        const belowMeta = y - 1 >= MIN_Y ? this.world.getMeta(x, y - 1, z) : 0;
        if (isSolid(belowId) || (belowId === BlockId.WATER && belowMeta === 0)) {
          this.world.setMeta(x, y, z, 0);
          meta = 0;
          this.callbacks.onBlockStateChanged?.(x, y, z, 'water_source_formed');
        }
      }

      if (meta !== 0) {
        const aboveSame = y + 1 <= MAX_Y && this.world.getBlock(x, y + 1, z) === fluidId;
        let desiredMeta = -1; // -1 = drain to AIR

        if (aboveSame) {
          desiredMeta = FLUID_FALLING_BIT;
        } else if (minHorizLevel + stepDrop <= maxLevel) {
          desiredMeta = minHorizLevel + stepDrop;
        }

        if (desiredMeta < 0) {
          // Upstream removed: drain this voxel cleanly and cascade drainage to neighbors
          this.world.setBlock(x, y, z, BlockId.AIR, 0);
          this.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_drain');
          this.scheduleFluidAround(x, y, z);
          return;
        }

        if (desiredMeta !== meta) {
          this.world.setMeta(x, y, z, desiredMeta);
          meta = desiredMeta;
          // Re-check neighbors because downstream levels may now drain or recede
          this.scheduleFluidAround(x, y, z);
          this.scheduleFluidUpdate(x, y, z, delay);
          return;
        }
      }
    }

    // 3. Downward flow into (x, y - 1, z)
    let flowedDown = false;
    if (y - 1 >= MIN_Y) {
      const belowId = this.world.getBlock(x, y - 1, z);
      const otherFluid = isWater ? BlockId.LAVA : BlockId.WATER;

      if (belowId === otherFluid) {
        this.mixVerticalFluidContact(x, y, z, fluidId, x, y - 1, z, belowId);
        return;
      }

      if (this.canFluidFlowInto(belowId)) {
        this.washBlockIfNeeded(x, y - 1, z, belowId);
        this.world.setBlock(x, y - 1, z, fluidId, FLUID_FALLING_BIT);
        this.scheduleFluidUpdate(x, y - 1, z, delay);
        flowedDown = true;
      } else if (belowId === fluidId) {
        flowedDown = true;
      }
    }

    // 4. Horizontal flow (source blocks always spread horizontally; flowing blocks spread when supported below)
    const canSpreadHoriz = meta === 0 || !flowedDown;
    if (!canSpreadHoriz) return;

    const curEffectiveLevel = (meta & FLUID_FALLING_BIT) !== 0 ? 0 : (meta & FLUID_LEVEL_MASK);
    const nextLevel = curEffectiveLevel + stepDrop;
    if (nextLevel > maxLevel) return;

    const otherFluid = isWater ? BlockId.LAVA : BlockId.WATER;
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const nId = this.world.getBlock(nx, y, nz);

      if (nId === otherFluid) {
        this.mixHorizontalFluidContact(x, y, z, fluidId, nx, y, nz, nId);
        continue;
      }

      if (this.canFluidFlowInto(nId)) {
        this.washBlockIfNeeded(nx, y, nz, nId);
        this.world.setBlock(nx, y, nz, fluidId, nextLevel);
        this.scheduleFluidUpdate(nx, y, nz, delay);
      } else if (nId === fluidId) {
        const nMeta = this.world.getMeta(nx, y, nz);
        if (nMeta !== 0 && (nMeta & FLUID_FALLING_BIT) === 0 && nMeta > nextLevel) {
          this.world.setMeta(nx, y, nz, nextLevel);
          this.scheduleFluidUpdate(nx, y, nz, delay);
        }
      }
    }
  }

  /**
   * Checks if fluid `(x, y, z)` is currently touching the opposing fluid and resolves mixing:
   * - Water touches Lava source (`meta === 0`) -> `OBSIDIAN`
   * - Flowing Lava (`meta !== 0`) touches Water horizontally -> `COBBLESTONE`
   * - Water falls onto Lava / Lava falls onto Water -> `STONE` (or `OBSIDIAN` if Water directly hits Lava source)
   */
  private tryMixFluidsAt(x: number, y: number, z: number, fluidId: BlockId): boolean {
    if (fluidId === BlockId.LAVA) {
      const lavaMeta = this.world.getMeta(x, y, z);
      // Water directly above this Lava
      if (y + 1 <= MAX_Y && this.world.getBlock(x, y + 1, z) === BlockId.WATER) {
        const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE;
        this.commitFluidMix(x, y, z, product);
        return true;
      }
      // Water touching horizontally
      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (this.world.getBlock(nx, y, nz) === BlockId.WATER) {
          const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE;
          this.commitFluidMix(x, y, z, product);
          return true;
        }
      }
      // Lava directly above Water -> turns Water below into Smooth Stone
      if (y - 1 >= MIN_Y && this.world.getBlock(x, y - 1, z) === BlockId.WATER) {
        this.commitFluidMix(x, y - 1, z, BlockId.STONE);
        return false;
      }
    } else if (fluidId === BlockId.WATER) {
      // Water directly above Lava
      if (y - 1 >= MIN_Y && this.world.getBlock(x, y - 1, z) === BlockId.LAVA) {
        const lavaMeta = this.world.getMeta(x, y - 1, z);
        const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE;
        this.commitFluidMix(x, y - 1, z, product);
        return false;
      }
      // Water touching Lava horizontally
      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (this.world.getBlock(nx, y, nz) === BlockId.LAVA) {
          const lavaMeta = this.world.getMeta(nx, y, nz);
          const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE;
          this.commitFluidMix(nx, y, nz, product);
        }
      }
    }
    return false;
  }

  private mixVerticalFluidContact(
    _upperX: number,
    _upperY: number,
    _upperZ: number,
    upperFluid: BlockId,
    lowerX: number,
    lowerY: number,
    lowerZ: number,
    lowerFluid: BlockId,
  ): void {
    if (upperFluid === BlockId.LAVA && lowerFluid === BlockId.WATER) {
      this.commitFluidMix(lowerX, lowerY, lowerZ, BlockId.STONE);
    } else if (upperFluid === BlockId.WATER && lowerFluid === BlockId.LAVA) {
      const lavaMeta = this.world.getMeta(lowerX, lowerY, lowerZ);
      this.commitFluidMix(lowerX, lowerY, lowerZ, lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE);
    }
  }

  private mixHorizontalFluidContact(
    srcX: number,
    srcY: number,
    srcZ: number,
    srcFluid: BlockId,
    dstX: number,
    dstY: number,
    dstZ: number,
    dstFluid: BlockId,
  ): void {
    if (srcFluid === BlockId.WATER && dstFluid === BlockId.LAVA) {
      const lavaMeta = this.world.getMeta(dstX, dstY, dstZ);
      this.commitFluidMix(dstX, dstY, dstZ, lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE);
    } else if (srcFluid === BlockId.LAVA && dstFluid === BlockId.WATER) {
      const lavaMeta = this.world.getMeta(srcX, srcY, srcZ);
      this.commitFluidMix(srcX, srcY, srcZ, lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE);
    }
  }

  private commitFluidMix(x: number, y: number, z: number, resultBlock: BlockId): void {
    this.world.setBlock(x, y, z, resultBlock, 0);
    this.sound?.playFizz();
    this.callbacks.onSpawnSmoke?.([x + 0.5, y + 1.05, z + 0.5], 6);
    this.callbacks.onSpawnParticles?.([x + 0.5, y + 1.05, z + 0.5], 'fizz');
    this.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_mix');
    this.scheduleFluidAround(x, y, z);
  }

  private canFluidFlowInto(blockId: BlockId): boolean {
    return blockId === BlockId.AIR || FLUID_WASHABLE_BLOCKS.has(blockId);
  }

  private washBlockIfNeeded(x: number, y: number, z: number, blockId: BlockId): void {
    if (blockId === BlockId.AIR || blockId === BlockId.WATER || blockId === BlockId.LAVA) return;
    if (blockId === BlockId.FIRE) {
      this.activeFires.delete(posKey(x, y, z));
      this.sound?.playFizz();
      return;
    }
    const dropId: BlockId =
      blockId === BlockId.TRIPWIRE
        ? BlockId.STRING
        : blockId === BlockId.WHEAT_CROPS
          ? BlockId.WHEAT_SEEDS
          : blockId;
    this.callbacks.onSpawnDrop?.(x, y, z, dropId, 1);
    this.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_wash');
  }

  private tryAbsorbWaterWithSponge(sx: number, sy: number, sz: number): void {
    let absorbed = 0;
    const visited = new Set<string>([posKey(sx, sy, sz)]);
    const queue: Array<[number, number, number, number]> = [[sx, sy, sz, 0]];
    let head = 0;

    while (head < queue.length && absorbed < SPONGE_MAX_ABSORB) {
      const [cx, cy, cz, dist] = queue[head++];
      if (dist >= SPONGE_MAX_RADIUS) continue;
      for (let d = 0; d < 6; d++) {
        const nx = cx + DIR6_DX[d];
        const ny = cy + DIR6_DY[d];
        const nz = cz + DIR6_DZ[d];
        if (ny < MIN_Y || ny > MAX_Y) continue;
        const k = posKey(nx, ny, nz);
        if (visited.has(k)) continue;
        visited.add(k);
        if (this.world.getBlock(nx, ny, nz) === BlockId.WATER) {
          this.world.setBlock(nx, ny, nz, BlockId.AIR, 0);
          absorbed++;
          queue.push([nx, ny, nz, dist + 1]);
          if (absorbed >= SPONGE_MAX_ABSORB) break;
        }
      }
    }

    if (absorbed > 0) {
      this.world.setBlock(sx, sy, sz, BlockId.WET_SPONGE, 0);
      this.sound?.playSplash(0.8);
      this.callbacks.onSpawnParticles?.([sx + 0.5, sy + 0.8, sz + 0.5], 'splash');
      this.callbacks.onBlockStateChanged?.(sx, sy, sz, 'sponge_absorb');
    }
  }

  // =========================================================================
  // 2. Furnace / Blast Furnace / Smoker Smelting Simulation
  // =========================================================================

  private tickFurnaces(currentTick: number): void {
    if (this.activeFurnaces.size === 0) return;

    for (const key of Array.from(this.activeFurnaces)) {
      const [x, y, z] = parsePosKey(key);
      if (this.world.isChunkLoaded && !this.world.isChunkLoaded(worldToChunkCoord(x), worldToChunkCoord(z))) {
        continue;
      }

      const id = this.world.getBlock(x, y, z);
      if (!isFurnaceBlock(id)) {
        this.activeFurnaces.delete(key);
        continue;
      }

      const kind = furnaceBlockToKind(id);
      const cookMax = id === BlockId.FURNACE ? FURNACE_COOK_TICKS : FAST_FURNACE_COOK_TICKS;
      const data = this.ensureFurnaceEntity(x, y, z, kind, cookMax);
      const input = data.slots[FURNACE_SLOT_INPUT];
      const fuel = data.slots[FURNACE_SLOT_FUEL];
      const output = data.slots[FURNACE_SLOT_OUTPUT];

      const prevBurn = data.burnTicks;
      const prevCook = data.cookTicks;
      let slotsChanged = false;

      if (data.burnTicks > 0) {
        data.burnTicks = Math.max(0, data.burnTicks - 1);
      }

      const recipe =
        input && input.blockId !== BlockId.AIR && input.count > 0
          ? getSmeltingResult(input.blockId as BlockId, kind)
          : null;

      const canAcceptOutput =
        recipe !== null &&
        (!output ||
          output.blockId === BlockId.AIR ||
          output.count <= 0 ||
          (output.blockId === recipe.outputId &&
            output.count + recipe.count <= Math.max(1, getMaxStackSize(recipe.outputId))));

      // Ignite fresh fuel when needed
      if (data.burnTicks <= 0 && canAcceptOutput && fuel && fuel.blockId !== BlockId.AIR && fuel.count > 0) {
        const rawFuelTicks = getFuelTicks(fuel.blockId);
        if (rawFuelTicks > 0) {
          // Blast Furnace & Smoker cook at 2× speed and consume fuel at 2× rate (same items per fuel)
          const effectiveFuel =
            id === BlockId.FURNACE ? rawFuelTicks : Math.max(1, Math.floor(rawFuelTicks / 2));
          data.burnTicks = effectiveFuel;
          data.burnMaxTicks = effectiveFuel;

          if (fuel.blockId === BlockId.LAVA_BUCKET) {
            fuel.blockId = BlockId.BUCKET;
            fuel.count = 1;
          } else {
            fuel.count -= 1;
            if (fuel.count <= 0) {
              fuel.blockId = BlockId.AIR;
              fuel.count = 0;
            }
          }
          slotsChanged = true;
        }
      }

      // Advance smelting progress
      if (data.burnTicks > 0 && canAcceptOutput && recipe) {
        data.cookMaxTicks = cookMax;
        data.cookTicks += 1;
        if (data.cookTicks >= cookMax) {
          data.cookTicks = 0;
          const smeltedWetSponge = input.blockId === BlockId.WET_SPONGE;

          input.count -= 1;
          if (input.count <= 0) {
            input.blockId = BlockId.AIR;
            input.count = 0;
          }

          if (!output || output.blockId === BlockId.AIR || output.count <= 0) {
            data.slots[FURNACE_SLOT_OUTPUT] = { blockId: recipe.outputId, count: recipe.count };
          } else {
            output.count += recipe.count;
          }

          // Authentic MC 1.17: drying Wet Sponge fills an empty Bucket in the fuel slot with Water!
          if (smeltedWetSponge && fuel && fuel.blockId === BlockId.BUCKET && fuel.count === 1) {
            fuel.blockId = BlockId.WATER_BUCKET;
          }

          slotsChanged = true;
        }
      } else if (!canAcceptOutput) {
        data.cookTicks = 0;
      } else if (data.cookTicks > 0) {
        // Fuel expired mid-cook: cool down gracefully at 2× rate
        data.cookTicks = Math.max(0, data.cookTicks - 2);
      }

      // Sync lit meta bit (bit 3 = 0x08 -> light emission 13 + glowing furnace front texture!)
      const meta = this.world.getMeta(x, y, z);
      const shouldBeLit = data.burnTicks > 0;
      const wasLit = (meta & 0x08) !== 0;
      if (shouldBeLit !== wasLit) {
        const nextMeta = shouldBeLit ? (meta | 0x08) : (meta & ~0x08);
        this.world.setMeta(x, y, z, nextMeta);
        this.callbacks.onBlockStateChanged?.(x, y, z, shouldBeLit ? 'furnace_lit' : 'furnace_unlit');
      }

      if (shouldBeLit && (currentTick + x * 7 + z * 13) % 24 === 0) {
        this.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.7, z + 0.5], 1);
      }

      const dirty = slotsChanged || data.burnTicks !== prevBurn || data.cookTicks !== prevCook;
      if (dirty) {
        this.world.setBlockEntity(x, y, z, {
          type: kind,
          data: data as unknown as Record<string, unknown>,
        });
        if (slotsChanged) {
          this.callbacks.onContainerChanged?.(x, y, z);
        }
        this.callbacks.onContainerUpdated?.({
          kind: kind as ContainerKind,
          pos: [x, y, z],
          title: furnaceBlockToTitle(id),
          slots: data.slots.map((s) => ({ blockId: s.blockId, count: s.count })),
          burnTicks: data.burnTicks,
          burnMaxTicks: data.burnMaxTicks,
          cookTicks: data.cookTicks,
          cookMaxTicks: data.cookMaxTicks,
        });
      }
    }
  }

  private ensureFurnaceEntity(
    x: number,
    y: number,
    z: number,
    kind: FurnaceKind,
    cookMaxTicks: number,
  ): FurnaceBlockEntityData {
    const existing = this.world.getBlockEntity(x, y, z);
    if (existing && Array.isArray(existing.data.slots)) {
      const slots = existing.data.slots as InventorySlot[];
      while (slots.length < 3) slots.push({ blockId: BlockId.AIR, count: 0 });
      return {
        slots,
        burnTicks: typeof existing.data.burnTicks === 'number' ? existing.data.burnTicks : 0,
        burnMaxTicks: typeof existing.data.burnMaxTicks === 'number' ? existing.data.burnMaxTicks : 0,
        cookTicks: typeof existing.data.cookTicks === 'number' ? existing.data.cookTicks : 0,
        cookMaxTicks:
          typeof existing.data.cookMaxTicks === 'number' ? existing.data.cookMaxTicks : cookMaxTicks,
      };
    }

    const fresh: FurnaceBlockEntityData = {
      slots: makeEmptySlots(3),
      burnTicks: 0,
      burnMaxTicks: 0,
      cookTicks: 0,
      cookMaxTicks,
    };
    this.world.setBlockEntity(x, y, z, {
      type: kind,
      data: fresh as unknown as Record<string, unknown>,
    });
    return fresh;
  }

  // =========================================================================
  // 3. Brewing Stand 20 TPS Simulation (All 14 MC 1.17 Potions)
  // =========================================================================

  private tickBrewingStands(): void {
    if (this.activeBrewingStands.size === 0) return;

    for (const key of Array.from(this.activeBrewingStands)) {
      const [x, y, z] = parsePosKey(key);
      if (this.world.isChunkLoaded && !this.world.isChunkLoaded(worldToChunkCoord(x), worldToChunkCoord(z))) {
        continue;
      }

      if (this.world.getBlock(x, y, z) !== BlockId.BREWING_STAND) {
        this.activeBrewingStands.delete(key);
        continue;
      }

      const data = this.ensureBrewingStandEntity(x, y, z);
      const prevBrew = data.brewTicks;
      const prevFuel = data.fuel;
      let slotsChanged = false;

      // Auto-refill Blaze Powder energy (1 Blaze Powder = 20 charges)
      const blazeSlot = data.slots[BREWING_SLOT_FUEL];
      if (
        data.fuel <= 0 &&
        blazeSlot &&
        blazeSlot.blockId === BlockId.BLAZE_POWDER &&
        blazeSlot.count > 0
      ) {
        data.fuel = BREWING_FUEL_PER_POWDER;
        blazeSlot.count -= 1;
        if (blazeSlot.count <= 0) {
          blazeSlot.blockId = BlockId.AIR;
          blazeSlot.count = 0;
        }
        slotsChanged = true;
      }

      const ingSlot = data.slots[BREWING_SLOT_INGREDIENT];
      const ingId = ingSlot && ingSlot.count > 0 ? (ingSlot.blockId as BlockId) : BlockId.AIR;

      let canBrew = false;
      if (ingId !== BlockId.AIR && data.fuel > 0) {
        for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
          const bSlot = data.slots[BREWING_SLOT_BOTTLES[i]];
          if (bSlot && bSlot.blockId !== BlockId.AIR && bSlot.count > 0) {
            if (getBrewingOutput(bSlot.blockId, ingId) !== null) {
              canBrew = true;
              break;
            }
          }
        }
      }

      if (canBrew) {
        if (data.brewTicks <= 0) {
          data.brewTicks = BREWING_DISPLAY_MAX_TICKS;
        } else {
          data.brewTicks = Math.max(0, data.brewTicks - BREWING_STEP_PER_TICK);
          if (data.brewTicks === 0) {
            // Complete brew batch!
            for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
              const bIdx = BREWING_SLOT_BOTTLES[i];
              const bSlot = data.slots[bIdx];
              if (!bSlot || bSlot.blockId === BlockId.AIR || bSlot.count <= 0) continue;
              const nextPotion = getBrewingOutput(bSlot.blockId, ingId);
              if (nextPotion !== null) {
                data.slots[bIdx] = { blockId: nextPotion, count: 1 };
              }
            }
            ingSlot.count -= 1;
            if (ingSlot.count <= 0) {
              ingSlot.blockId = BlockId.AIR;
              ingSlot.count = 0;
            }
            data.fuel = Math.max(0, data.fuel - 1);
            slotsChanged = true;

            this.sound?.playBrew();
            this.callbacks.onSpawnParticles?.([x + 0.5, y + 0.9, z + 0.5], 'brew');
            this.callbacks.onBlockStateChanged?.(x, y, z, 'brew_complete');
          }
        }
      } else {
        data.brewTicks = 0;
      }

      // Sync bottle-presence meta bits (bits 0..2)
      let bottleMask = 0;
      for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
        const s = data.slots[BREWING_SLOT_BOTTLES[i]];
        if (s && s.blockId !== BlockId.AIR && s.count > 0) {
          bottleMask |= 1 << i;
        }
      }
      if ((this.world.getMeta(x, y, z) & 0x07) !== bottleMask) {
        this.world.setMeta(x, y, z, bottleMask);
      }

      const dirty = slotsChanged || data.brewTicks !== prevBrew || data.fuel !== prevFuel;
      if (dirty) {
        this.world.setBlockEntity(x, y, z, {
          type: 'brewing_stand',
          data: data as unknown as Record<string, unknown>,
        });
        if (slotsChanged) {
          this.callbacks.onContainerChanged?.(x, y, z);
        }
        this.callbacks.onContainerUpdated?.({
          kind: 'brewing_stand',
          pos: [x, y, z],
          title: '酿造台',
          slots: data.slots.map((s) => ({ blockId: s.blockId, count: s.count })),
          brewTicks: data.brewTicks,
          fuel: data.fuel,
        });
      }
    }
  }

  private ensureBrewingStandEntity(x: number, y: number, z: number): BrewingStandBlockEntityData {
    const existing = this.world.getBlockEntity(x, y, z);
    if (existing && Array.isArray(existing.data.slots)) {
      const slots = existing.data.slots as InventorySlot[];
      while (slots.length < 5) slots.push({ blockId: BlockId.AIR, count: 0 });
      return {
        slots,
        brewTicks: typeof existing.data.brewTicks === 'number' ? existing.data.brewTicks : 0,
        fuel: typeof existing.data.fuel === 'number' ? existing.data.fuel : 0,
      };
    }

    const fresh: BrewingStandBlockEntityData = {
      slots: makeEmptySlots(5),
      brewTicks: 0,
      fuel: 0,
    };
    this.world.setBlockEntity(x, y, z, {
      type: 'brewing_stand',
      data: fresh as unknown as Record<string, unknown>,
    });
    return fresh;
  }

  // =========================================================================
  // 4. Big Dripleaf Tilt, Composter Ripening, Fire & Random-Tick Farming
  // =========================================================================

  private tickComposters(currentTick: number): void {
    if (this.ripeningComposters.size === 0) return;
    for (const [key, readyTick] of Array.from(this.ripeningComposters)) {
      if (currentTick < readyTick) continue;
      this.ripeningComposters.delete(key);
      const [x, y, z] = parsePosKey(key);
      if (this.world.getBlock(x, y, z) !== BlockId.COMPOSTER) continue;
      const meta = this.world.getMeta(x, y, z);
      if ((meta & 0x0f) === 7) {
        this.world.setMeta(x, y, z, 8);
        this.sound?.playClick(true);
        this.callbacks.onBlockStateChanged?.(x, y, z, 'composter_ready');
        this.callbacks.onContainerChanged?.(x, y, z);
      }
    }
  }

  private tickBigDripleaves(currentTick: number, playerPos?: Vec3): void {
    // 1. Check if player is currently standing on any BIG_DRIPLEAF
    if (playerPos) {
      const [px, py, pz] = playerPos;
      const checkYs = [Math.floor(py - 0.08), Math.floor(py)];
      const minX = Math.floor(px - 0.3);
      const maxX = Math.floor(px + 0.3);
      const minZ = Math.floor(pz - 0.3);
      const maxZ = Math.floor(pz + 0.3);

      for (let yi = 0; yi < checkYs.length; yi++) {
        const y = checkYs[yi];
        if (y < MIN_Y || y > MAX_Y) continue;
        for (let x = minX; x <= maxX; x++) {
          for (let z = minZ; z <= maxZ; z++) {
            if (this.world.getBlock(x, y, z) !== BlockId.BIG_DRIPLEAF) continue;
            const key = posKey(x, y, z);
            const powered = this.callbacks.isBlockPowered?.(x, y, z) === true;
            const meta = this.world.getMeta(x, y, z);

            if (powered) {
              // Redstone power locks BIG_DRIPLEAF flat!
              if ((meta & 0x0c) !== DRIPLEAF_TILT_NONE) {
                this.world.setMeta(x, y, z, (meta & 0x03) | DRIPLEAF_TILT_NONE);
                this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_lock');
              }
              this.tiltingDripleaves.delete(key);
            } else if (!this.tiltingDripleaves.has(key)) {
              // Step onto flat leaf -> unstable (stage 1), transitions to partial at +20t
              this.world.setMeta(x, y, z, (meta & 0x03) | DRIPLEAF_TILT_UNSTABLE);
              this.tiltingDripleaves.set(key, { stage: 1, nextTick: currentTick + 20 });
              this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_unstable');
            }
          }
        }
      }
    }

    // 2. Advance active tilt state machines
    if (this.tiltingDripleaves.size === 0) return;

    for (const [key, state] of Array.from(this.tiltingDripleaves)) {
      const [x, y, z] = parsePosKey(key);
      if (this.world.getBlock(x, y, z) !== BlockId.BIG_DRIPLEAF) {
        this.tiltingDripleaves.delete(key);
        continue;
      }

      const meta = this.world.getMeta(x, y, z);
      const facing = meta & 0x03;

      // Redstone power immediately cancels tilt & snaps leaf flat
      if (this.callbacks.isBlockPowered?.(x, y, z) === true) {
        if ((meta & 0x0c) !== DRIPLEAF_TILT_NONE) {
          this.world.setMeta(x, y, z, facing | DRIPLEAF_TILT_NONE);
          this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_lock');
        }
        this.tiltingDripleaves.delete(key);
        continue;
      }

      if (currentTick < state.nextTick) continue;

      if (state.stage === 1) {
        // 20t elapsed -> partial tilt (will fully collapse at 30t total = +10t)
        this.world.setMeta(x, y, z, facing | DRIPLEAF_TILT_PARTIAL);
        state.stage = 2;
        state.nextTick = currentTick + 10;
        this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_partial');
      } else if (state.stage === 2) {
        // 30t elapsed -> full tilt (non-solid! resets after 100t)
        this.world.setMeta(x, y, z, facing | DRIPLEAF_TILT_FULL);
        state.stage = 3;
        state.nextTick = currentTick + 100;
        this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_full');
      } else {
        // 100t recovery complete -> snap back flat
        this.world.setMeta(x, y, z, facing | DRIPLEAF_TILT_NONE);
        this.tiltingDripleaves.delete(key);
        this.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_reset');
      }
    }
  }

  private tickFires(currentTick: number, isRaining: boolean, rng: () => number): void {
    if (this.activeFires.size === 0) return;

    for (const key of Array.from(this.activeFires)) {
      const [x, y, z] = parsePosKey(key);
      if (this.world.isChunkLoaded && !this.world.isChunkLoaded(worldToChunkCoord(x), worldToChunkCoord(z))) {
        continue;
      }
      if (this.world.getBlock(x, y, z) !== BlockId.FIRE) {
        this.activeFires.delete(key);
        continue;
      }

      // Check every 10 ticks per fire block for low overhead
      if ((currentTick + x * 5 + z * 11) % 10 !== 0) continue;

      // Ignite any adjacent TNT
      this.igniteAdjacentTntFromFire(x, y, z);

      const belowId = y - 1 >= MIN_Y ? this.world.getBlock(x, y - 1, z) : BlockId.AIR;
      const eternal = belowId === BlockId.NETHERRACK || belowId === BlockId.MAGMA_BLOCK;

      // Rain extinguishes sky-exposed non-eternal fire
      if (isRaining && !eternal) {
        const sky = this.world.getSkyLight ? this.world.getSkyLight(x, y, z) : 15;
        if (sky >= 15 && rng() < 0.35) {
          this.world.setBlock(x, y, z, BlockId.AIR, 0);
          this.activeFires.delete(key);
          this.sound?.playFizz();
          this.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.3, z + 0.5], 3);
          this.callbacks.onBlockStateChanged?.(x, y, z, 'fire_extinguish');
          continue;
        }
      }

      // Remove floating fire with no support below
      if (!isSolid(belowId)) {
        this.world.setBlock(x, y, z, BlockId.AIR, 0);
        this.activeFires.delete(key);
        this.callbacks.onBlockStateChanged?.(x, y, z, 'fire_extinguish');
        continue;
      }

      // Age out normal fire naturally
      if (!eternal && rng() < 0.28) {
        const age = this.world.getMeta(x, y, z) & 0x0f;
        if (age >= 15) {
          this.world.setBlock(x, y, z, BlockId.AIR, 0);
          this.activeFires.delete(key);
          this.callbacks.onBlockStateChanged?.(x, y, z, 'fire_burnout');
        } else {
          this.world.setMeta(x, y, z, age + 1);
        }
      }
    }
  }

  private igniteAdjacentTntFromFire(fx: number, fy: number, fz: number): void {
    for (let d = 0; d < 6; d++) {
      const tx = fx + DIR6_DX[d];
      const ty = fy + DIR6_DY[d];
      const tz = fz + DIR6_DZ[d];
      if (ty < MIN_Y || ty > MAX_Y) continue;
      if (this.world.getBlock(tx, ty, tz) === BlockId.TNT) {
        this.world.setBlock(tx, ty, tz, BlockId.AIR, 0);
        this.callbacks.onBlockStateChanged?.(tx, ty, tz, 'tnt_fire_ignite');
        this.callbacks.onIgniteTnt?.(tx, ty, tz);
      }
    }
  }

  private tickRandomFarming(playerPos: Vec3, rng: () => number): void {
    if (!this.world.getChunk) return;

    const pcx = worldToChunkCoord(Math.floor(playerPos[0]));
    const pcz = worldToChunkCoord(Math.floor(playerPos[2]));
    const samplesPerSub = Math.min(24, Math.max(1, Math.round(RANDOM_SAMPLES_PER_SUBCHUNK * Math.sqrt(this.growthSpeed))));

    for (let dcz = -RANDOM_SAMPLE_CHUNK_RADIUS; dcz <= RANDOM_SAMPLE_CHUNK_RADIUS; dcz++) {
      for (let dcx = -RANDOM_SAMPLE_CHUNK_RADIUS; dcx <= RANDOM_SAMPLE_CHUNK_RADIUS; dcx++) {
        const cx = pcx + dcx;
        const cz = pcz + dcz;
        const chunk = this.world.getChunk(cx, cz);
        if (!chunk) continue;

        const baseX = cx * CHUNK_SIZE;
        const baseZ = cz * CHUNK_SIZE;

        for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
          const sub = chunk.subChunks[sy];
          if (!sub || sub.nonEmptyCount === 0) continue;
          const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
          const blocks = sub.blocks;

          for (let s = 0; s < samplesPerSub; s++) {
            const idx = (rng() * SUBCHUNK_VOLUME) | 0;
            const id = blocks[idx];
            if (
              id !== BlockId.FARMLAND &&
              id !== BlockId.WHEAT_CROPS &&
              id !== BlockId.SUGAR_CANE &&
              id !== BlockId.OAK_SAPLING &&
              id !== BlockId.BIRCH_SAPLING &&
              id !== BlockId.SPRUCE_SAPLING
            ) {
              continue;
            }

            const ly = idx >> 8;
            const lz = (idx >> 4) & 0x0f;
            const lx = idx & 0x0f;
            const wx = baseX + lx;
            const wy = baseY + ly;
            const wz = baseZ + lz;

            if (id === BlockId.FARMLAND) {
              this.randomTickFarmland(wx, wy, wz);
            } else if (id === BlockId.WHEAT_CROPS) {
              this.randomTickWheat(wx, wy, wz, rng);
            } else if (id === BlockId.SUGAR_CANE) {
              this.randomTickSugarCane(wx, wy, wz, rng);
            } else {
              if (rng() < 0.14) {
                this.tryGrowTree(wx, wy, wz, id as BlockId, rng);
              }
            }
          }
        }
      }
    }
  }

  private randomTickFarmland(x: number, y: number, z: number): void {
    const hydrated = this.hasWaterNear(x, y, z, 4);
    const moisture = this.world.getMeta(x, y, z) & 0x07;
    if (hydrated) {
      if (moisture < 7) {
        this.world.setMeta(x, y, z, 7);
      }
    } else if (moisture > 0) {
      this.world.setMeta(x, y, z, moisture - 1);
    } else if (y + 1 <= MAX_Y && this.world.getBlock(x, y + 1, z) !== BlockId.WHEAT_CROPS) {
      this.world.setBlock(x, y, z, BlockId.DIRT, 0);
    }
  }

  private randomTickWheat(x: number, y: number, z: number, rng: () => number): void {
    if (y - 1 < MIN_Y || this.world.getBlock(x, y - 1, z) !== BlockId.FARMLAND) {
      this.world.setBlock(x, y, z, BlockId.AIR, 0);
      this.callbacks.onSpawnDrop?.(x, y, z, BlockId.WHEAT_SEEDS, 1);
      return;
    }
    const age = this.world.getMeta(x, y, z) & 0x07;
    if (age >= 7) return;

    const sky = this.world.getSkyLight ? this.world.getSkyLight(x, y, z) : 15;
    const blk = this.world.getBlockLight ? this.world.getBlockLight(x, y, z) : 0;
    if (Math.max(sky, blk) < 9) return;

    const wet = (this.world.getMeta(x, y - 1, z) & 0x07) > 0;
    const chance = wet ? 0.35 : 0.15;
    if (rng() < chance) {
      this.world.setMeta(x, y, z, age + 1);
      this.callbacks.onBlockStateChanged?.(x, y, z, 'crop_grow');
    }
  }

  private randomTickSugarCane(x: number, y: number, z: number, rng: () => number): void {
    if (y + 1 > MAX_Y || this.world.getBlock(x, y + 1, z) !== BlockId.AIR) return;
    let height = 1;
    while (y - height >= MIN_Y && this.world.getBlock(x, y - height, z) === BlockId.SUGAR_CANE) {
      height++;
    }
    if (height >= 3) return;
    if (rng() < 0.12) {
      this.world.setBlock(x, y + 1, z, BlockId.SUGAR_CANE, 0);
      this.callbacks.onBlockStateChanged?.(x, y + 1, z, 'sugar_cane_grow');
    }
  }

  private hasWaterNear(x: number, y: number, z: number, radius: number): boolean {
    for (let dy = 0; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny > MAX_Y) continue;
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (this.world.getBlock(x + dx, ny, z + dz) === BlockId.WATER) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // =========================================================================
  // 5. Bone Meal & Tree Growth (Oak, Birch, Spruce & 1.17 Azalea Tree)
  // =========================================================================

  /**
   * Applies Bone Meal (`BlockId.BONE_MEAL`) at `(x, y, z)`:
   * - `WHEAT_CROPS`: advances age by `2..5` (up to `7`)
   * - `OAK_SAPLING` / `BIRCH_SAPLING` / `SPRUCE_SAPLING`: grows into tree
   * - `AZALEA` / `FLOWERING_AZALEA`: grows into 1.17 Azalea Tree (`OAK_LOG` + `AZALEA_LEAVES` + `ROOTED_DIRT`)
   * - `MOSS_BLOCK`: spreads moss onto nearby stone/deepslate/tuff/dirt and sprouts lush flora!
   * - `GLOW_LICHEN`: spreads 1 block onto an adjacent solid cave surface
   * - `CAVE_VINES`: immediately produces glowing berries (`meta |= 1`, light 14!)
   * - `SMALL_DRIPLEAF`: grows into 2-block `BIG_DRIPLEAF`
   * - `BIG_DRIPLEAF`: extends 1 block taller
   * - `GRASS`: sprouts `TALL_GRASS`, `POPPY`, and `DANDELION` on nearby grass blocks
   */
  public applyBoneMeal(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): BoneMealResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return { applied: false };

    const id = this.world.getBlock(bx, by, bz);
    const meta = this.world.getMeta(bx, by, bz);

    switch (id) {
      case BlockId.WHEAT_CROPS: {
        const age = meta & 0x07;
        if (age >= 7) return { applied: false };
        const nextAge = Math.min(7, age + 2 + Math.floor(rng() * 4));
        this.world.setMeta(bx, by, bz, nextAge);
        this.emitBoneMealFx(bx, by, bz, 'crop_bonemeal');
        return { applied: true, message: nextAge >= 7 ? '小麦已成熟！' : `小麦生长 (${nextAge}/7)` };
      }

      case BlockId.OAK_SAPLING:
      case BlockId.BIRCH_SAPLING:
      case BlockId.SPRUCE_SAPLING: {
        const grew = this.tryGrowTree(bx, by, bz, id, rng);
        if (!grew) return { applied: false, message: '上方空间不足以长成树木' };
        this.emitBoneMealFx(bx, by, bz, 'tree_grow');
        return { applied: true, message: '树苗已长成大树！' };
      }

      case BlockId.AZALEA:
      case BlockId.FLOWERING_AZALEA: {
        const grew = this.tryGrowAzaleaTree(bx, by, bz, rng);
        if (!grew) return { applied: false, message: '上方空间不足以长成杜鹃树' };
        this.emitBoneMealFx(bx, by, bz, 'azalea_tree_grow');
        return { applied: true, message: '杜鹃花丛已长成杜鹃树！' };
      }

      case BlockId.MOSS_BLOCK: {
        const spread = this.spreadMossFrom(bx, by, bz, rng);
        if (spread === 0) return { applied: false };
        this.emitBoneMealFx(bx, by, bz, 'moss_spread');
        return { applied: true, message: `苔藓蔓延覆盖了 ${spread} 处地形` };
      }

      case BlockId.GLOW_LICHEN: {
        const spreadPos = this.trySpreadGlowLichen(bx, by, bz, rng);
        if (!spreadPos) return { applied: false };
        this.emitBoneMealFx(spreadPos[0], spreadPos[1], spreadPos[2], 'lichen_spread');
        return { applied: true, message: '发光地衣已扩散' };
      }

      case BlockId.CAVE_VINES: {
        if ((meta & 0x01) !== 0) return { applied: false };
        this.world.setMeta(bx, by, bz, meta | 0x01);
        this.emitBoneMealFx(bx, by, bz, 'vine_bonemeal');
        return { applied: true, message: '洞穴藤蔓结出了发光浆果！' };
      }

      case BlockId.SMALL_DRIPLEAF: {
        if (by + 1 > MAX_Y || this.world.getBlock(bx, by + 1, bz) !== BlockId.AIR) {
          return { applied: false };
        }
        const facing = meta & 0x03;
        this.world.setBlock(bx, by, bz, BlockId.BIG_DRIPLEAF, facing);
        this.world.setBlock(bx, by + 1, bz, BlockId.BIG_DRIPLEAF, facing);
        this.emitBoneMealFx(bx, by + 1, bz, 'dripleaf_grow');
        return { applied: true, message: '小型垂滴叶长成了大型垂滴叶' };
      }

      case BlockId.BIG_DRIPLEAF: {
        let topY = by;
        while (topY + 1 <= MAX_Y && this.world.getBlock(bx, topY + 1, bz) === BlockId.BIG_DRIPLEAF) {
          topY++;
        }
        if (topY + 1 > MAX_Y || this.world.getBlock(bx, topY + 1, bz) !== BlockId.AIR) {
          return { applied: false };
        }
        this.world.setBlock(bx, topY + 1, bz, BlockId.BIG_DRIPLEAF, meta & 0x03);
        this.emitBoneMealFx(bx, topY + 1, bz, 'dripleaf_extend');
        return { applied: true };
      }

      case BlockId.GRASS: {
        let planted = 0;
        for (let dz = -2; dz <= 2; dz++) {
          for (let dx = -2; dx <= 2; dx++) {
            const gx = bx + dx;
            const gz = bz + dz;
            if (by + 1 > MAX_Y) continue;
            if (this.world.getBlock(gx, by, gz) !== BlockId.GRASS) continue;
            if (this.world.getBlock(gx, by + 1, gz) !== BlockId.AIR) continue;
            if (rng() > 0.5) continue;
            const roll = rng();
            const flora =
              roll < 0.7 ? BlockId.TALL_GRASS : roll < 0.85 ? BlockId.POPPY : BlockId.DANDELION;
            this.world.setBlock(gx, by + 1, gz, flora, 0);
            planted++;
          }
        }
        if (planted === 0) return { applied: false };
        this.emitBoneMealFx(bx, by + 1, bz, 'grass_bonemeal');
        return { applied: true };
      }

      default:
        return { applied: false };
    }
  }

  private emitBoneMealFx(x: number, y: number, z: number, reason: string): void {
    this.callbacks.onSpawnParticles?.([x + 0.5, y + 0.7, z + 0.5], 'bonemeal');
    this.callbacks.onBlockStateChanged?.(x, y, z, reason);
  }

  /** Grows an Oak, Birch, or Spruce tree at `(x, y, z)` if vertical headroom is clear. */
  public tryGrowTree(
    x: number,
    y: number,
    z: number,
    saplingId: BlockId,
    rng: () => number = Math.random,
  ): boolean {
    const isSpruce = saplingId === BlockId.SPRUCE_SAPLING;
    const isBirch = saplingId === BlockId.BIRCH_SAPLING;
    const logId = isSpruce ? BlockId.SPRUCE_LOG : isBirch ? BlockId.BIRCH_LOG : BlockId.OAK_LOG;
    const leafId = isSpruce ? BlockId.SPRUCE_LEAVES : isBirch ? BlockId.BIRCH_LEAVES : BlockId.OAK_LEAVES;
    const trunkH = isSpruce ? 6 + Math.floor(rng() * 2) : isBirch ? 5 + Math.floor(rng() * 2) : 4 + Math.floor(rng() * 2);

    if (y + trunkH + 2 > MAX_Y) return false;
    for (let dy = 1; dy <= trunkH + 1; dy++) {
      const b = this.world.getBlock(x, y + dy, z);
      if (b !== BlockId.AIR && b !== leafId) return false;
    }

    // Place trunk
    for (let dy = 0; dy < trunkH; dy++) {
      this.world.setBlock(x, y + dy, z, logId, 0);
    }

    const placeLeaf = (lx: number, ly: number, lz: number): void => {
      if (ly < MIN_Y || ly > MAX_Y) return;
      if (this.world.getBlock(lx, ly, lz) === BlockId.AIR) {
        this.world.setBlock(lx, ly, lz, leafId, 0);
      }
    };

    if (isSpruce) {
      // Conical taiga crown
      for (let dy = 2; dy <= trunkH + 1; dy++) {
        const distFromTop = trunkH + 1 - dy;
        const r = distFromTop === 0 ? 0 : distFromTop <= 2 ? 1 : 2;
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (dx === 0 && dz === 0 && dy < trunkH) continue;
            if (r === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
            placeLeaf(x + dx, y + dy, z + dz);
          }
        }
      }
    } else {
      // Rounded Oak / Birch canopy
      for (let dy = trunkH - 2; dy <= trunkH + 1; dy++) {
        const r = dy >= trunkH ? 1 : 2;
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (dx === 0 && dz === 0 && dy < trunkH) continue;
            if (Math.abs(dx) === r && Math.abs(dz) === r && (dy === trunkH + 1 || rng() < 0.45)) {
              continue;
            }
            placeLeaf(x + dx, y + dy, z + dz);
          }
        }
      }
    }

    return true;
  }

  private tryGrowAzaleaTree(x: number, y: number, z: number, rng: () => number): boolean {
    const trunkH = 5;
    if (y + trunkH + 2 > MAX_Y) return false;
    for (let dy = 1; dy <= trunkH + 1; dy++) {
      if (this.world.getBlock(x, y + dy, z) !== BlockId.AIR) return false;
    }

    // Authentic 1.17 Azalea Tree converts dirt directly beneath into Rooted Dirt!
    if (y - 1 >= MIN_Y) {
      const below = this.world.getBlock(x, y - 1, z);
      if (below === BlockId.DIRT || below === BlockId.GRASS || below === BlockId.MOSS_BLOCK) {
        this.world.setBlock(x, y - 1, z, BlockId.ROOTED_DIRT, 0);
      }
    }

    const bendDir = Math.floor(rng() * 4);
    const bdx = DIR4_DX[bendDir];
    const bdz = DIR4_DZ[bendDir];

    this.world.setBlock(x, y, z, BlockId.OAK_LOG, 0);
    this.world.setBlock(x, y + 1, z, BlockId.OAK_LOG, 0);
    this.world.setBlock(x, y + 2, z, BlockId.OAK_LOG, 0);
    this.world.setBlock(x + bdx, y + 3, z + bdz, BlockId.OAK_LOG, 0);
    this.world.setBlock(x + bdx, y + 4, z + bdz, BlockId.OAK_LOG, 0);

    const cx = x + bdx;
    const cz = z + bdz;
    for (let dy = 3; dy <= 5; dy++) {
      const r = dy === 5 ? 1 : 2;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx === 0 && dz === 0 && dy <= 4) continue;
          if (Math.abs(dx) === r && Math.abs(dz) === r && rng() < 0.5) continue;
          const lx = cx + dx;
          const ly = y + dy;
          const lz = cz + dz;
          if (ly <= MAX_Y && this.world.getBlock(lx, ly, lz) === BlockId.AIR) {
            const leaf = rng() < 0.35 ? BlockId.FLOWERING_AZALEA_LEAVES : BlockId.AZALEA_LEAVES;
            this.world.setBlock(lx, ly, lz, leaf, 0);
          }
        }
      }
    }
    return true;
  }

  private spreadMossFrom(bx: number, by: number, bz: number, rng: () => number): number {
    let changed = 0;
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const dist = Math.abs(dx) + Math.abs(dz);
        if (dist > 4) continue;
        const prob = dist <= 1 ? 0.95 : dist === 2 ? 0.7 : 0.4;
        if (rng() > prob) continue;

        for (let dy = 2; dy >= -2; dy--) {
          const tx = bx + dx;
          const ty = by + dy;
          const tz = bz + dz;
          if (ty < MIN_Y || ty + 1 > MAX_Y) continue;
          const cur = this.world.getBlock(tx, ty, tz);
          const above = this.world.getBlock(tx, ty + 1, tz);
          if (above !== BlockId.AIR) continue;

          if (MOSS_REPLACEABLE.has(cur)) {
            this.world.setBlock(tx, ty, tz, BlockId.MOSS_BLOCK, 0);
            changed++;
            const decoRoll = rng();
            if (decoRoll < 0.28) {
              this.world.setBlock(tx, ty + 1, tz, BlockId.MOSS_CARPET, 0);
            } else if (decoRoll < 0.42) {
              this.world.setBlock(tx, ty + 1, tz, BlockId.TALL_GRASS, 0);
            } else if (decoRoll < 0.48) {
              this.world.setBlock(tx, ty + 1, tz, BlockId.AZALEA, 0);
            } else if (decoRoll < 0.51) {
              this.world.setBlock(tx, ty + 1, tz, BlockId.FLOWERING_AZALEA, 0);
            }
            break;
          } else if (cur === BlockId.MOSS_BLOCK && rng() < 0.35) {
            const roll = rng();
            const flora =
              roll < 0.55
                ? BlockId.MOSS_CARPET
                : roll < 0.8
                  ? BlockId.TALL_GRASS
                  : roll < 0.93
                    ? BlockId.AZALEA
                    : BlockId.FLOWERING_AZALEA;
            this.world.setBlock(tx, ty + 1, tz, flora, 0);
            changed++;
            break;
          }
        }
      }
    }
    return changed;
  }

  private trySpreadGlowLichen(x: number, y: number, z: number, rng: () => number): Vec3 | null {
    const candidates: Vec3[] = [];
    for (let d = 0; d < 6; d++) {
      const nx = x + DIR6_DX[d];
      const ny = y + DIR6_DY[d];
      const nz = z + DIR6_DZ[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      if (this.world.getBlock(nx, ny, nz) !== BlockId.AIR) continue;
      // Must cling to at least one adjacent opaque surface
      for (let s = 0; s < 6; s++) {
        const sx = nx + DIR6_DX[s];
        const sy = ny + DIR6_DY[s];
        const sz = nz + DIR6_DZ[s];
        if (sy >= MIN_Y && sy <= MAX_Y && isOpaque(this.world.getBlock(sx, sy, sz))) {
          candidates.push([nx, ny, nz]);
          break;
        }
      }
    }
    if (candidates.length === 0) return null;
    const pick = candidates[Math.floor(rng() * candidates.length)];
    this.world.setBlock(pick[0], pick[1], pick[2], BlockId.GLOW_LICHEN, 0);
    return pick;
  }

  // =========================================================================
  // 6. MC 1.17 Block Utility Interactions (Cauldron, Composter, Jukebox, Lectern, Hoe, Bucket)
  // =========================================================================

  /**
   * Handles right-click interactions on a `CAULDRON` (`133`) with Buckets and Bottles.
   * Uses canonical `ExtraBlockShapes.ts` / `BlockRegistry.ts` meta layout:
   * - `0` = Empty | `1..3` = Water | `0x0b` (`11`) = Lava (light 15) | `0x0f` (`15`) = Powder Snow
   */
  public interactCauldron(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.world.getBlock(bx, by, bz) !== BlockId.CAULDRON) return { handled: false };

    const meta = this.world.getMeta(bx, by, bz);
    const isLava = (meta & 0x0c) === 0x08 || meta === 4;
    const isSnow = (meta & 0x0c) === 0x0c;
    const waterLvl = !isLava && !isSnow ? (meta & 0x03) : 0;

    if (heldItem === BlockId.WATER_BUCKET) {
      this.world.setMeta(bx, by, bz, CAULDRON_META_WATER_FULL);
      this.sound?.playSplash(0.75);
      this.callbacks.onSpawnParticles?.([bx + 0.5, by + 0.9, bz + 0.5], 'splash');
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_water');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return { handled: true, replaceHeldItem: BlockId.BUCKET, toast: '炼药锅已装满清水 (3/3)' };
    }

    if (heldItem === BlockId.LAVA_BUCKET) {
      this.world.setMeta(bx, by, bz, CAULDRON_META_LAVA);
      this.sound?.playSplash(0.8);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_lava');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return { handled: true, replaceHeldItem: BlockId.BUCKET, toast: '炼药锅已装满岩浆 (照明 15)' };
    }

    if (heldItem === BlockId.POWDER_SNOW_BUCKET) {
      this.world.setMeta(bx, by, bz, CAULDRON_META_SNOW_FULL);
      this.sound?.playSnowStep();
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_snow');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return { handled: true, replaceHeldItem: BlockId.BUCKET, toast: '炼药锅已装满细雪 (3/3)' };
    }

    if (heldItem === BlockId.BUCKET) {
      if (isLava) {
        this.world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.sound?.playSplash(0.7);
        this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.LAVA_BUCKET, count: 1 },
          toast: '已盛取岩浆桶',
        };
      }
      if (isSnow && ((meta & 0x03) === 3 || (meta & 0x03) === 0)) {
        this.world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.sound?.playSnowStep();
        this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.POWDER_SNOW_BUCKET, count: 1 },
          toast: '已盛取细雪桶',
        };
      }
      if (waterLvl === 3) {
        this.world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.sound?.playSplash(0.7);
        this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.WATER_BUCKET, count: 1 },
          toast: '已盛取水桶',
        };
      }
      return { handled: false };
    }

    if (heldItem === BlockId.GLASS_BOTTLE && waterLvl > 0) {
      this.world.setMeta(bx, by, bz, waterLvl - 1);
      this.sound?.playSplash(0.5);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_bottle');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        giveItem: { blockId: BlockId.WATER_BOTTLE, count: 1 },
        toast: `已装取水瓶 (剩 ${waterLvl - 1}/3)`,
      };
    }

    if (heldItem === BlockId.WATER_BOTTLE && !isLava && !isSnow && waterLvl < 3) {
      const nextLvl = waterLvl + 1;
      this.world.setMeta(bx, by, bz, nextLvl);
      this.sound?.playSplash(0.5);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_pour_bottle');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        replaceHeldItem: BlockId.GLASS_BOTTLE,
        toast: `炼药锅水量 ${nextLvl}/3`,
      };
    }

    return { handled: false };
  }

  /**
   * Handles right-click interactions on a `COMPOSTER` (`126`):
   * - At fill level `8`: harvests `1 × BONE_MEAL` and resets level to `0`
   * - At fill levels `0..6` with a compostable plant/food: consumes 1 item and probabilistically
   *   raises compost level (reaching `7` auto-ripens to `8` after 20 ticks!)
   */
  public interactComposter(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
    rng: () => number = Math.random,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.world.getBlock(bx, by, bz) !== BlockId.COMPOSTER) return { handled: false };

    const level = this.world.getMeta(bx, by, bz) & 0x0f;
    if (level >= 8) {
      this.world.setMeta(bx, by, bz, 0);
      this.ripeningComposters.delete(posKey(bx, by, bz));
      this.sound?.playItemPickup();
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'composter_harvest');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        giveItem: { blockId: BlockId.BONE_MEAL, count: 1 },
        toast: '从堆肥桶收获了 1 个骨粉！',
      };
    }

    if (level >= 7) {
      return { handled: true, toast: '堆肥桶发酵中，稍后即可收获骨粉…' };
    }

    const chance = getCompostChance(heldItem);
    if (chance <= 0) return { handled: false };

    const raised = rng() < chance;
    if (raised) {
      const nextLevel = level + 1;
      this.world.setMeta(bx, by, bz, nextLevel);
      if (nextLevel >= 7) {
        this.ripeningComposters.set(posKey(bx, by, bz), this.lastTick + COMPOSTER_RIPEN_DELAY_TICKS);
      }
      this.sound?.playClick(true);
      this.callbacks.onSpawnParticles?.([bx + 0.5, by + 0.9, bz + 0.5], 'compost');
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'composter_fill');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: nextLevel >= 7 ? '堆肥桶已满，正在生成骨粉…' : `堆肥层数 ${nextLevel}/7`,
      };
    }

    this.sound?.playClick(false);
    return { handled: true, consumeHeldCount: 1 };
  }

  /**
   * Handles right-click interactions on a lit `CAMPFIRE` (`239`):
   * - Holding any Shovel (`getToolProps(heldItem)?.kind === 'shovel'`) extinguishes the campfire
   *   (`meta |= 4`), updates dynamic lighting (`15 -> 0`), emits smoke + fizz SFX, and spills any
   *   unfinished raw cooking items.
   * - Holding campfire-cookable raw food (`RAW_BEEF`, `RAW_PORKCHOP`, `RAW_CHICKEN`, `POTATO`)
   *   places it into up to 4 cooking slots (`ticksLeft: 200`), popping finished cooked food via
   *   `callbacks.onSpawnDrop(x, y + 0.6, z, outputId, 1)` when done!
   */
  public interactCampfire(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.world.getBlock(bx, by, bz) !== BlockId.CAMPFIRE) return { handled: false };

    const meta = this.world.getMeta(bx, by, bz);
    const isLit = (meta & CAMPFIRE_EXTINGUISHED_BIT) === 0;
    if (!isLit) return { handled: false };

    // 1. Any Shovel extinguishes a lit campfire
    if (getToolProps(heldItem)?.kind === 'shovel') {
      this.world.setMeta(bx, by, bz, meta | CAMPFIRE_EXTINGUISHED_BIT);
      this.spillCampfireItems(bx, by, bz);
      this.sound?.playFizz();
      this.callbacks.onSpawnSmoke?.([bx + 0.5, by + 0.55, bz + 0.5], 8);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'campfire_extinguish');
      return {
        handled: true,
        toast: '熄灭了营火',
      };
    }

    // 2. Cookable raw food adds up to 4 cooking slots on a lit campfire
    const outputId = getCampfireCookOutput(heldItem);
    if (outputId !== null) {
      const items = this.readCampfireItems(bx, by, bz);
      if (items.length >= CAMPFIRE_MAX_SLOTS) {
        return {
          handled: true,
          toast: '营火烤架已满 (4/4)',
        };
      }

      items.push({
        inputId: heldItem,
        outputId,
        ticksLeft: CAMPFIRE_COOK_TICKS,
      });
      this.world.setBlockEntity(bx, by, bz, {
        type: 'campfire',
        data: { items },
      });
      this.activeCampfires.add(posKey(bx, by, bz));
      this.sound?.playClick(true);
      this.callbacks.onSpawnSmoke?.([bx + 0.5, by + 0.65, bz + 0.5], 2);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'campfire_add_food');
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: `已放上营火烤制 (${items.length}/${CAMPFIRE_MAX_SLOTS})`,
      };
    }

    return { handled: false };
  }

  private tickCampfires(currentTick: number): void {
    if (this.activeCampfires.size === 0) return;

    for (const key of Array.from(this.activeCampfires)) {
      const [x, y, z] = parsePosKey(key);
      if (
        this.world.isChunkLoaded &&
        !this.world.isChunkLoaded(worldToChunkCoord(x), worldToChunkCoord(z))
      ) {
        continue;
      }

      if (this.world.getBlock(x, y, z) !== BlockId.CAMPFIRE) {
        this.activeCampfires.delete(key);
        continue;
      }

      // If extinguished externally (e.g. water or metadata change), spill remaining raw food cleanly
      if ((this.world.getMeta(x, y, z) & CAMPFIRE_EXTINGUISHED_BIT) !== 0) {
        this.spillCampfireItems(x, y, z);
        continue;
      }

      const items = this.readCampfireItems(x, y, z);
      if (items.length === 0) {
        this.activeCampfires.delete(key);
        this.world.setBlockEntity(x, y, z, null);
        continue;
      }

      const remaining: CampfireCookingSlot[] = [];
      let finishedAny = false;
      for (let i = 0; i < items.length; i++) {
        const slot = items[i];
        slot.ticksLeft -= 1;
        if (slot.ticksLeft <= 0) {
          finishedAny = true;
          this.callbacks.onSpawnDrop?.(x, y + 0.6, z, slot.outputId, 1);
          this.sound?.playItemPickup();
          this.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.75, z + 0.5], 5);
          this.callbacks.onBlockStateChanged?.(x, y, z, 'campfire_cook_done');
        } else {
          remaining.push(slot);
        }
      }

      if (remaining.length === 0) {
        this.activeCampfires.delete(key);
        this.world.setBlockEntity(x, y, z, null);
      } else {
        this.world.setBlockEntity(x, y, z, {
          type: 'campfire',
          data: { items: remaining },
        });
        if (!finishedAny && (currentTick + x * 7 + z * 11) % 24 === 0) {
          this.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.7, z + 0.5], 1);
        }
      }
    }
  }

  private readCampfireItems(x: number, y: number, z: number): CampfireCookingSlot[] {
    const be = this.world.getBlockEntity(x, y, z);
    if (!be || !Array.isArray(be.data.items)) return [];
    const raw = be.data.items as Array<Partial<CampfireCookingSlot>>;
    const out: CampfireCookingSlot[] = [];
    for (let i = 0; i < raw.length && out.length < CAMPFIRE_MAX_SLOTS; i++) {
      const s = raw[i];
      if (
        s &&
        typeof s.outputId === 'number' &&
        s.outputId !== BlockId.AIR &&
        typeof s.ticksLeft === 'number'
      ) {
        const inputId =
          typeof s.inputId === 'number' && s.inputId !== BlockId.AIR
            ? (s.inputId as BlockId)
            : (s.outputId as BlockId);
        out.push({
          inputId,
          outputId: s.outputId as BlockId,
          ticksLeft: Math.max(1, Math.floor(s.ticksLeft)),
        });
      }
    }
    return out;
  }

  private spillCampfireItems(x: number, y: number, z: number): void {
    const key = posKey(x, y, z);
    this.activeCampfires.delete(key);
    const items = this.readCampfireItems(x, y, z);
    if (items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        this.callbacks.onSpawnDrop?.(x, y + 0.5, z, items[i].inputId, 1);
      }
      this.world.setBlockEntity(x, y, z, null);
    }
  }

  /**
   * Handles right-click interactions on a `JUKEBOX` (`128`):
   * - If holding a Music Disc: pops it as a floating `ItemEntity` above the Jukebox via
   *   `callbacks.onSpawnDrop(x, y + 1.0, z, disc, 1)` (falling back to `giveItem` if unset) and clears `BlockEntity`
   * - If empty and `heldItem` is a Music Disc: inserts disc, plays procedural melody, updates Comparator (`1..13`)
   */
  public interactJukebox(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.world.getBlock(bx, by, bz) !== BlockId.JUKEBOX) return { handled: false };

    const existing = this.world.getBlockEntity(bx, by, bz);
    const prevRecord =
      existing && typeof (existing.data as Partial<JukeboxBlockEntityData>).recordId === 'number'
        ? ((existing.data as Partial<JukeboxBlockEntityData>).recordId as number)
        : 0;

    if (prevRecord !== 0 && prevRecord !== BlockId.AIR) {
      this.world.setBlockEntity(bx, by, bz, null);
      this.sound?.playClick(false);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'jukebox_eject');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      if (this.callbacks.onSpawnDrop) {
        this.callbacks.onSpawnDrop(bx, by + 1.0, bz, prevRecord as BlockId, 1);
        return {
          handled: true,
          toast: '已弹出音乐唱片',
        };
      }
      return {
        handled: true,
        giveItem: { blockId: prevRecord as BlockId, count: 1 },
        toast: '已取出音乐唱片',
      };
    }

    if (!isMusicDisc(heldItem)) {
      return { handled: true, toast: '手持音乐唱片右键插入唱片机' };
    }

    const payload: JukeboxBlockEntityData = { recordId: heldItem };
    this.world.setBlockEntity(bx, by, bz, {
      type: 'jukebox',
      data: payload as unknown as Record<string, unknown>,
    });

    const discIndex =
      heldItem === BlockId.MUSIC_DISC_CAT
        ? 0
        : heldItem === BlockId.MUSIC_DISC_BLOCKS
          ? 1
          : 2;
    const discName =
      discIndex === 0 ? 'Cat' : discIndex === 1 ? 'Blocks' : 'Pigstep';
    this.sound?.playDiscMelody(discIndex);
    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'jukebox_insert');
    this.callbacks.onContainerChanged?.(bx, by, bz);

    return {
      handled: true,
      consumeHeldCount: 1,
      toast: `♪ 正在播放音乐唱片：${discName}`,
    };
  }

  /**
   * Handles right-click interactions on a `LECTERN` (`125`):
   * - If empty and holding `BlockId.BOOK`: places book (`page = 0`, `meta |= 4`, Comparator = `1`)
   * - If holding a book: advances page (`0..14`, Comparator `1..15`) and fires 1-RT `onLecternPulse`!
   */
  public interactLectern(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId = BlockId.AIR,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.world.getBlock(bx, by, bz) !== BlockId.LECTERN) return { handled: false };

    const meta = this.world.getMeta(bx, by, bz);
    const existing = this.world.getBlockEntity(bx, by, bz);
    const prevData = (existing?.data ?? {}) as Partial<LecternBlockEntityData>;
    const hasBook = prevData.hasBook === true;

    if (!hasBook) {
      if (heldItem !== BlockId.BOOK) {
        return { handled: true, toast: '手持书本右键放置到讲台' };
      }
      const next: LecternBlockEntityData = { hasBook: true, page: 0 };
      this.world.setBlockEntity(bx, by, bz, {
        type: 'lectern',
        data: next as unknown as Record<string, unknown>,
      });
      this.world.setMeta(bx, by, bz, meta | 0x04);
      this.sound?.playClick(true);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'lectern_place_book');
      this.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: '已放置书本（第 1/15 页 · 信号 1）',
      };
    }

    const nextPage = ((typeof prevData.page === 'number' ? Math.floor(prevData.page) : 0) + 1) % 15;
    const next: LecternBlockEntityData = { hasBook: true, page: nextPage };
    this.world.setBlockEntity(bx, by, bz, {
      type: 'lectern',
      data: next as unknown as Record<string, unknown>,
    });
    this.sound?.playClick(true);
    this.callbacks.onLecternPulse?.(bx, by, bz);
    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'lectern_turn_page');
    this.callbacks.onContainerChanged?.(bx, by, bz);

    return {
      handled: true,
      toast: `讲台翻页：第 ${nextPage + 1}/15 页（信号 ${nextPage + 1}）`,
    };
  }

  /**
   * Handles right-click Hoe tilling on `DIRT`, `GRASS`, or `ROOTED_DIRT` -> `FARMLAND`
   * (tilling `ROOTED_DIRT` converts to `DIRT` and drops `HANGING_ROOTS` per MC 1.17!).
   */
  public interactFarmlandTill(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by + 1 > MAX_Y) return false;

    const id = this.world.getBlock(bx, by, bz);
    if (id === BlockId.ROOTED_DIRT) {
      this.world.setBlock(bx, by, bz, BlockId.DIRT, 0);
      this.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.HANGING_ROOTS, 1);
      this.sound?.playClick(true);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'rooted_dirt_till');
      return true;
    }

    if ((id === BlockId.DIRT || id === BlockId.GRASS) && this.world.getBlock(bx, by + 1, bz) === BlockId.AIR) {
      const hydrated = this.hasWaterNear(bx, by, bz, 4);
      this.world.setBlock(bx, by, bz, BlockId.FARMLAND, hydrated ? 7 : 0);
      this.sound?.playClick(true);
      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'farmland_till');
      return true;
    }

    return false;
  }

  /**
   * Handles Bucket placement (`WATER_BUCKET`, `LAVA_BUCKET`, `POWDER_SNOW_BUCKET`) and
   * source fluid scooping (`BUCKET`) cleanly with scheduled fluid propagation.
   */
  public interactBucket(
    targetPos: Vec3,
    placePos: Vec3,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const [tx, ty, tz] = targetPos;
    const [px, py, pz] = placePos;

    if (heldItem === BlockId.BUCKET) {
      const checkCoords: readonly Vec3[] = [
        [tx, ty, tz],
        [px, py, pz],
      ];
      for (let i = 0; i < checkCoords.length; i++) {
        const [cx, cy, cz] = checkCoords[i];
        if (cy < MIN_Y || cy > MAX_Y) continue;
        const bid = this.world.getBlock(cx, cy, cz);
        const bmeta = this.world.getMeta(cx, cy, cz);
        if (bid === BlockId.WATER && bmeta === 0) {
          this.world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.scheduleFluidAround(cx, cy, cz);
          this.sound?.playSplash(0.7);
          this.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_water');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.WATER_BUCKET, count: 1 },
          };
        }
        if (bid === BlockId.LAVA && bmeta === 0) {
          this.world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.scheduleFluidAround(cx, cy, cz);
          this.sound?.playSplash(0.75);
          this.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_lava');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.LAVA_BUCKET, count: 1 },
          };
        }
        if (bid === BlockId.POWDER_SNOW) {
          this.world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.sound?.playSnowStep();
          this.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_snow');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.POWDER_SNOW_BUCKET, count: 1 },
          };
        }
      }
      return { handled: false };
    }

    if (py < MIN_Y || py > MAX_Y) return { handled: false };
    const existing = this.world.getBlock(px, py, pz);
    if (!this.canFluidFlowInto(existing) && existing !== BlockId.WATER && existing !== BlockId.LAVA) {
      return { handled: false };
    }

    if (heldItem === BlockId.WATER_BUCKET) {
      this.washBlockIfNeeded(px, py, pz, existing);
      this.world.setBlock(px, py, pz, BlockId.WATER, 0);
      this.scheduleFluidAround(px, py, pz);
      this.sound?.playSplash(0.8);
      this.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_water');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    if (heldItem === BlockId.LAVA_BUCKET) {
      this.washBlockIfNeeded(px, py, pz, existing);
      this.world.setBlock(px, py, pz, BlockId.LAVA, 0);
      this.scheduleFluidAround(px, py, pz);
      this.sound?.playSplash(0.85);
      this.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_lava');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    if (heldItem === BlockId.POWDER_SNOW_BUCKET && existing === BlockId.AIR) {
      this.world.setBlock(px, py, pz, BlockId.POWDER_SNOW, 0);
      this.sound?.playSnowStep();
      this.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_snow');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    return { handled: false };
  }
}
