import type { SoundEngine } from '../../audio/SoundEngine';
import type {
  BlockEntityData,
  ContainerState,
  Vec3,
} from '../../core/types';
import type { BlockId } from '../../voxel/BlockRegistry';
import type { Chunk } from '../../voxel/Chunk';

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

export interface ScheduledFluidEntry {
  x: number;
  y: number;
  z: number;
  targetTick: number;
}

export interface DripleafTiltState {
  stage: 1 | 2 | 3;
  nextTick: number;
}

export interface SavedFluidUpdate {
  x: number;
  y: number;
  z: number;
  targetTick: number;
}

export interface SavedComposterTimer {
  x: number;
  y: number;
  z: number;
  readyTick: number;
}

export interface SavedDripleafTimer {
  x: number;
  y: number;
  z: number;
  stage: 1 | 2 | 3;
  nextTick: number;
}

/**
 * Minimal persistent state for absolute world-tick timers.
 * Workstation progress stays in chunk BlockEntities; Fire is rebuilt from block state.
 */
export interface SavedFluidTimers {
  version: 1;
  fluidUpdates: SavedFluidUpdate[];
  composters: SavedComposterTimer[];
  dripleaves: SavedDripleafTimer[];
}

export interface FluidRuntimeContext {
  readonly world: FluidWorldAccess;
  readonly sound?: SoundEngine;
  callbacks: FluidAndWorkstationCallbacks;
  growthSpeed: number;
}
