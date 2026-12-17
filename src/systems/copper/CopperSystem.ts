/**
 * Full Minecraft 1.17 Copper Oxidation, Waxing, Scraping & Lightning System for WebCraft.
 *
 * Core Mechanics Implemented:
 * 1. **Natural 4-Stage Oxidation (`tickRandomOxidation` & `tryOxidizeAt`)**:
 *    - Driven at 20 TPS with configurable `oxidationSpeed` (`1x | 10x | 60x | 300x`).
 *    - Samples random coordinates across loaded SubChunks within 4 chunks of the player.
 *    - Uses the authentic 1.17 4-block Manhattan-distance neighborhood rule:
 *      - Any unwaxed oxidizable copper neighbor with a strictly LOWER oxidation stage
 *        aborts oxidation immediately (blocks cannot outrun less-oxidized neighbors).
 *      - Otherwise `c = (higherCount + 1) / (higherCount + sameCount + 1)` and
 *        `chance = (stage === 0 ? 0.75 : 1.0) * c * c`.
 *      - Isolated blocks (`>= 4` Manhattan blocks apart) oxidize dramatically faster than
 *        tightly clustered copper walls/roofs, matching vanilla 1.17 aging curves.
 *      - Waxed copper blocks are completely ignored by both random oxidation and neighbor scans.
 *      - Exact block `meta` (slab top/bottom/double, stair facing/upside-down) is always preserved.
 *
 * 2. **Beeswax Coating (`tryApplyWax`) & Copper Axe Scraping (`tryScrape`)**:
 *    - Applying Honeycomb locks any unwaxed copper block into its waxed counterpart (preserving `meta`).
 *    - Scraping with a Copper Axe strips wax FIRST (keeping oxidation stage intact), or steps an
 *      unwaxed oxidized copper block back 1 stage (`3 -> 2 -> 1 -> 0`), preserving `meta`.
 *
 * 3. **Lightning Strike Energizing & Stochastic De-Oxidation (`handleLightningStrike`)**:
 *    - Striking a `LIGHTNING_ROD` sets its energized bit (`meta | 0x08`, emitting light 12 and
 *      strong Redstone power 15 into its attached block) for exactly 16 game ticks (8 Redstone ticks),
 *      automatically de-energizing via `CopperSystem.tick(currentTick)`.
 *    - Completely cleanses an unwaxed oxidized copper block directly at the rod's attachment base
 *      (or directly struck) back to stage 0 (`getBaseOxidationId`).
 *    - Performs 3–5 authentic 1.17 stochastic cleansing random walks (1–6 steps each) within
 *      horizontal radius `±3`, vertical `[-2, +2]`, stepping back hit unwaxed copper blocks by
 *      1–3 stages (strongest nearest the strike) while leaving Waxed blocks 100% immune.
 *
 * 4. **Redstone Observer Integration**:
 *    - Every oxidation step, wax application, wax/oxidation scrape, lightning cleanse, and
 *      lightning rod state transition invokes `onBlockStateChanged(x, y, z, reason)` (wired to
 *      `RedstoneEngine.notifyBlockChanged`) so adjacent Observers fire exact 1-RT pulses!
 */

import type { OxidationSpeed, Vec3 } from '../../core/types';
import {
  BlockId,
  getBaseOxidationId,
  getBlockDef,
  getToolProps,
  isCopperBlock,
  isOxidizableCopper,
  isWaxedCopper,
} from '../../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  SUBCHUNK_VOLUME,
  worldToChunkCoord,
  type Chunk,
} from '../../voxel/Chunk';

// =========================================================================
// Constants & Bit Conventions
// =========================================================================

/** Localized Chinese display names for the 4 Copper oxidation stages (0..3). */
export const COPPER_STAGE_NAMES = ['未氧化', '斑驳', '锈蚀', '氧化'] as const;

/** Duration a struck Lightning Rod remains energized in game ticks (16 gt = 8 Redstone ticks = 0.8s). */
export const LIGHTNING_ROD_ENERGIZE_TICKS = 16;

/** Metadata bit flag indicating a `LIGHTNING_ROD` is currently energized by a lightning strike. */
export const LIGHTNING_ROD_ENERGIZED_BIT = 0x08;

/** Authentic 1.17 Manhattan distance radius scanned for Copper oxidation neighbor calculations. */
export const OXIDATION_NEIGHBOR_RADIUS = 4;

/** Horizontal chunk radius around the player sampled each tick for natural Copper oxidation. */
export const OXIDATION_SAMPLE_CHUNK_RADIUS = 4;

/**
 * Base 1x random-tick sampling parameters per non-empty 16×16×16 SubChunk per game tick.
 * Effective expected oxidation attempt factor per SubChunk = `BASE_SAMPLES * BASE_PRE_CHANCE = 0.60`.
 * Scaling `oxidationSpeed` (`1x | 10x | 60x | 300x`) scales this rate strictly linearly:
 * - `1x`:   3 samples × 0.20 pre-chance -> ~0.60 effective (isolated stage ~5–7 min, natural feel)
 * - `10x`:  6 samples × 1.00 pre-chance -> 6.0 effective (~30–45s)
 * - `60x`:  36 samples × 1.00 pre-chance -> 36.0 effective (~5–8s)
 * - `300x`: 180 samples × 1.00 pre-chance -> 180.0 effective (~1–2s, snappy showcase/QA)
 */
const BASE_SAMPLES_PER_SUBCHUNK = 3;
const BASE_PRE_OXIDATION_CHANCE = 0.2;

/**
 * 6-direction vector table matching `RedstoneBits.Dir6`:
 * `0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X), 4=Up(+Y), 5=Down(-Y)`.
 */
const DIR6_DX = new Int8Array([0, 1, 0, -1, 0, 0]);
const DIR6_DY = new Int8Array([0, 0, 0, 0, 1, -1]);
const DIR6_DZ = new Int8Array([-1, 0, 1, 0, 0, 0]);

/**
 * Precomputed flat `(dx, dy, dz)` triple table of all 128 integer offsets satisfying
 * `1 <= |dx| + |dy| + |dz| <= 4`. Eliminates nested branch/allocation overhead in
 * `computeOxidationChance`.
 */
const OXIDATION_NEIGHBOR_OFFSETS: Int8Array = (() => {
  const coords: number[] = [];
  const r = OXIDATION_NEIGHBOR_RADIUS;
  for (let dy = -r; dy <= r; dy++) {
    const ay = Math.abs(dy);
    const remY = r - ay;
    for (let dz = -remY; dz <= remY; dz++) {
      const az = Math.abs(dz);
      const remZ = remY - az;
      for (let dx = -remZ; dx <= remZ; dx++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        coords.push(dx, dy, dz);
      }
    }
  }
  return new Int8Array(coords);
})();

/**
 * Fast O(1) lookup table indexed by `BlockId` (`0..255`):
 * `1` if the block is an unwaxed oxidizable copper block that can advance to a higher stage
 * (`oxidationStage in 0..2` and `nextOxidationId !== undefined`).
 */
const CAN_ADVANCE_OXIDATION_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(256);
  for (let id = 0; id < 256; id++) {
    const def = getBlockDef(id);
    if (
      def.id === id &&
      def.oxidationStage !== undefined &&
      !def.waxed &&
      def.nextOxidationId !== undefined
    ) {
      lut[id] = 1;
    }
  }
  return lut;
})();

/** Supported oxidation speed presets. */
const VALID_OXIDATION_SPEEDS: readonly OxidationSpeed[] = [1, 10, 60, 300];

// =========================================================================
// Public Contracts & Interfaces
// =========================================================================

/** Specific Copper state mutation reason forwarded to Redstone Observers & telemetry. */
export type CopperBlockChangeReason =
  | 'oxidize'
  | 'wax'
  | 'scrape_wax'
  | 'scrape_oxidation'
  | 'lightning_cleanse'
  | 'lightning_rod_energize'
  | 'lightning_rod_deenergize';

/**
 * Minimal voxel world interface required by `CopperSystem`.
 * Satisfied directly by `ChunkManager` in browser gameplay and trivially mockable
 * in headless unit tests.
 */
export interface CopperWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta(x: number, y: number, z: number): number;
  setBlock(x: number, y: number, z: number, blockId: BlockId | number, meta?: number): boolean;
  setMeta(x: number, y: number, z: number, meta: number): boolean;
  /** Optional loaded-chunk check implemented by `ChunkManager`. */
  isChunkLoaded?(cx: number, cz: number): boolean;
  /** Optional direct chunk lookup for zero-allocation random-tick SubChunk sampling. */
  getChunk?(cx: number, cz: number): Chunk | undefined;
  /** Optional enumeration of all loaded chunks. */
  getAllLoadedChunks?(): Chunk[];
}

/** Event callbacks emitted by `CopperSystem` for Redstone, Particle, and Audio wiring. */
export interface CopperEventCallbacks {
  /**
   * Fired whenever a Copper block oxidizes, gets waxed, gets scraped, gets cleansed by
   * lightning, or a Lightning Rod changes energized state.
   * Wire to `RedstoneEngine.notifyBlockChanged(x, y, z, reason)` for Observer detection.
   */
  onBlockStateChanged?: (
    x: number,
    y: number,
    z: number,
    reason: CopperBlockChangeReason,
  ) => void;
  /** Fired when Honeycomb beeswax is applied to an unwaxed Copper block. */
  onWaxApplied?: (pos: Vec3) => void;
  /** Fired when a Copper Axe strips wax (`wasWax = true`) or scrapes oxidation (`wasWax = false`). */
  onScraped?: (pos: Vec3, wasWax: boolean) => void;
  /** Fired when an unwaxed Copper block naturally advances to `newStage` (`1..3`). */
  onOxidized?: (pos: Vec3, newStage: number) => void;
  /** Fired when a lightning strike reduces oxidation on an unwaxed Copper block. */
  onLightningCleansed?: (pos: Vec3) => void;
  /**
   * Fired when a struck `LIGHTNING_ROD` turns ON (`active = true`) or automatically
   * de-energizes after 16 game ticks (`active = false`).
   * Wire to `RedstoneEngine.notifyLightningRodState(pos[0], pos[1], pos[2])` and electric sparks.
   */
  onLightningRodEnergized?: (pos: Vec3, active: boolean) => void;
}

/** Configuration options for `CopperSystem`. */
export interface CopperSystemOptions {
  /** Initial oxidation speed multiplier (`1 | 10 | 60 | 300`, default `1`). */
  oxidationSpeed?: OxidationSpeed;
  /** Optional Redstone, particle, and audio event callbacks. */
  callbacks?: CopperEventCallbacks;
}

/** Result returned by `CopperSystem.tryScrape`. */
export interface CopperScrapeResult {
  scraped: boolean;
  kind?: 'wax' | 'oxidation';
  newBlockId?: BlockId;
}

/** Detailed outcome returned by `CopperSystem.handleLightningStrike`. */
export interface CopperLightningResult {
  hitRod: boolean;
  cleansedCount: number;
  cleansedPositions: Vec3[];
  rodBasePos?: Vec3;
}

/** Inspection telemetry for F3 DebugOverlay and TargetBlockInfo. */
export interface CopperDebugInfo {
  stage: number;
  stageName: string;
  waxed: boolean;
}

interface EnergizedRodEntry {
  pos: Vec3;
  expireTick: number;
}

// =========================================================================
// Pure Copper Math & Inspection Helpers
// =========================================================================

/**
 * Computes the authentic Minecraft 1.17 oxidation advancement probability for the
 * block at `(x, y, z)` based on all unwaxed oxidizable copper neighbors within
 * Manhattan distance `1 <= |dx| + |dy| + |dz| <= 4`.
 *
 * Rules:
 * - Returns `0` if `(x, y, z)` is not an unwaxed Copper block at stage `0`, `1`, or `2`.
 * - Scans all 128 Manhattan neighbors (`1 <= d <= 4`):
 *   - Waxed copper blocks and non-copper blocks are ignored.
 *   - If ANY unwaxed copper neighbor has a strictly LOWER oxidation stage, returns `0`
 *     immediately (no block can outrun less-oxidized neighbors in its neighborhood).
 *   - Counts `higherCount` (neighbors with strictly higher stage, including stage 3)
 *     and `sameCount` (neighbors at the exact same stage).
 * - Computes:
 *     `c = (higherCount + 1) / (higherCount + sameCount + 1)`
 *     `chance = (stage === 0 ? 0.75 : 1.0) * c * c`
 */
export function computeOxidationChance(
  world: Pick<CopperWorldAccess, 'getBlock'>,
  x: number,
  y: number,
  z: number,
): number {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  if (by < MIN_Y || by > MAX_Y) return 0;

  const blockId = world.getBlock(bx, by, bz);
  const def = getBlockDef(blockId);
  if (def.oxidationStage === undefined || def.waxed === true || def.nextOxidationId === undefined) {
    return 0;
  }

  const stage = def.oxidationStage;
  let higherCount = 0;
  let sameCount = 0;

  const offsets = OXIDATION_NEIGHBOR_OFFSETS;
  for (let i = 0; i < offsets.length; i += 3) {
    const ny = by + offsets[i + 1];
    if (ny < MIN_Y || ny > MAX_Y) continue;

    const neighborId = world.getBlock(bx + offsets[i], ny, bz + offsets[i + 2]);
    if (neighborId === BlockId.AIR) continue;

    const nDef = getBlockDef(neighborId);
    // Only unwaxed oxidizable copper blocks (stages 0..3) participate in neighbor math.
    if (nDef.oxidationStage === undefined || nDef.waxed === true) continue;

    const nStage = nDef.oxidationStage;
    if (nStage < stage) {
      // Blocked: a less-oxidized unwaxed copper block is within Manhattan distance 4.
      return 0;
    }
    if (nStage > stage) {
      higherCount++;
    } else {
      sameCount++;
    }
  }

  const c = (higherCount + 1) / (higherCount + sameCount + 1);
  const stageModifier = stage === 0 ? 0.75 : 1.0;
  return stageModifier * c * c;
}

/**
 * Computes the world coordinate of the supporting block behind/below a mounted
 * `LIGHTNING_ROD` using its 6-directional facing (`meta & 7`):
 * - `0 = North (-Z)` -> attached to `(x, y, z + 1)`
 * - `1 = East  (+X)` -> attached to `(x - 1, y, z)`
 * - `2 = South (+Z)` -> attached to `(x, y, z - 1)`
 * - `3 = West  (-X)` -> attached to `(x + 1, y, z)`
 * - `4 = Up    (+Y)` -> attached to `(x, y - 1, z)` (standard floor-standing rod)
 * - `5 = Down  (-Y)` -> attached to `(x, y + 1, z)` (ceiling-hanging rod)
 */
export function getLightningRodAttachedPos(
  x: number,
  y: number,
  z: number,
  meta: number,
): Vec3 {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  const rawFacing = meta & 0x07;
  const facing = rawFacing <= 5 ? rawFacing : 4; // Fallback to Up (+Y) if invalid
  return [
    bx - DIR6_DX[facing],
    by - DIR6_DY[facing],
    bz - DIR6_DZ[facing],
  ];
}

/**
 * Returns structured Copper oxidation & wax metadata for F3 DebugOverlay / HUD inspection,
 * or `null` when `blockId` is not one of the 32 architectural Copper blocks.
 */
export function getCopperDebugInfo(blockId: BlockId | number): CopperDebugInfo | null {
  const def = getBlockDef(blockId);
  if (def.oxidationStage === undefined) return null;
  const stage = def.oxidationStage;
  return {
    stage,
    stageName: COPPER_STAGE_NAMES[stage] ?? COPPER_STAGE_NAMES[0],
    waxed: def.waxed === true,
  };
}

/**
 * Returns a localized crosshair interaction hint when aiming at a Copper block while holding
 * Honeycomb (`HONEYCOMB`) or any Axe, or `undefined` if no action applies.
 */
export function getCopperInteractionHint(
  targetBlockId: BlockId | number,
  heldItemId: BlockId | number,
): string | undefined {
  if (!isCopperBlock(targetBlockId)) return undefined;
  const def = getBlockDef(targetBlockId);

  if (heldItemId === BlockId.HONEYCOMB && !def.waxed && def.waxedVariantId !== undefined) {
    return '右键 涂蜡防氧化';
  }
  if (getToolProps(heldItemId)?.kind === 'axe') {
    if (def.waxed && def.unwaxedVariantId !== undefined) {
      return '右键 刮除涂蜡';
    }
    if (!def.waxed && def.prevOxidationId !== undefined) {
      return '右键 刮除一层氧化';
    }
  }
  return undefined;
}

/** Steps an unwaxed Copper block backward by up to `steps` oxidation stages (clamped at stage 0). */
function stepBackOxidationId(blockId: BlockId, steps: number): BlockId {
  let current = blockId;
  for (let i = 0; i < steps; i++) {
    const def = getBlockDef(current);
    if (def.waxed || def.prevOxidationId === undefined) {
      break;
    }
    current = def.prevOxidationId;
  }
  return current;
}

function posKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function normalizeOxidationSpeed(speed: number): OxidationSpeed {
  for (let i = 0; i < VALID_OXIDATION_SPEEDS.length; i++) {
    if (VALID_OXIDATION_SPEEDS[i] === speed) {
      return VALID_OXIDATION_SPEEDS[i];
    }
  }
  return 1;
}

// =========================================================================
// CopperSystem Class
// =========================================================================

/**
 * Manages natural 4-stage Copper oxidation, Honeycomb waxing, Copper Axe scraping,
 * and Lightning Rod energizing & stochastic de-oxidation walks.
 */
export class CopperSystem {
  private readonly world: CopperWorldAccess;
  private callbacks: CopperEventCallbacks;
  private oxidationSpeed: OxidationSpeed;

  /** Tracks currently energized Lightning Rods keyed by `"x,y,z"` until their 16-tick expiry. */
  private readonly energizedRods = new Map<string, EnergizedRodEntry>();
  /** Most recent game tick observed in `tick()`, used as fallback when `currentTick` is omitted. */
  private lastTick = 0;

  constructor(world: CopperWorldAccess, options: CopperSystemOptions = {}) {
    this.world = world;
    this.oxidationSpeed = normalizeOxidationSpeed(options.oxidationSpeed ?? 1);
    this.callbacks = options.callbacks ?? {};
  }

  public setCallbacks(callbacks: CopperEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public getOxidationSpeed(): OxidationSpeed {
    return this.oxidationSpeed;
  }

  public setOxidationSpeed(speed: OxidationSpeed): void {
    this.oxidationSpeed = normalizeOxidationSpeed(speed);
  }

  /** Clears transient runtime timers (e.g. when creating or loading a different world). */
  public reset(): void {
    this.energizedRods.clear();
    this.lastTick = 0;
  }

  /** Instance convenience wrapper for `getCopperDebugInfo`. */
  public getCopperDebugInfo(blockId: BlockId | number): CopperDebugInfo | null {
    return getCopperDebugInfo(blockId);
  }

  /** Instance convenience wrapper for `computeOxidationChance`. */
  public computeOxidationChance(x: number, y: number, z: number): number {
    return computeOxidationChance(this.world, x, y, z);
  }

  public isRodEnergized(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (this.energizedRods.has(posKey(bx, by, bz))) return true;
    return (
      this.world.getBlock(bx, by, bz) === BlockId.LIGHTNING_ROD &&
      (this.world.getMeta(bx, by, bz) & LIGHTNING_ROD_ENERGIZED_BIT) !== 0
    );
  }

  public getEnergizedRodCount(): number {
    return this.energizedRods.size;
  }

  public serializeTimers(): EnergizedRodEntry[] {
    return Array.from(this.energizedRods.values(), ({ pos, expireTick }) => ({
      pos: [...pos], expireTick,
    }));
  }

  public restoreTimers(worldTick: number, timers?: EnergizedRodEntry[]): void {
    this.reset();
    this.lastTick = worldTick;
    if (!Array.isArray(timers)) return;
    for (const entry of timers) {
      if (!Array.isArray(entry?.pos) || entry.pos.length !== 3 ||
          !entry.pos.every(Number.isSafeInteger) || !Number.isSafeInteger(entry.expireTick)) continue;
      const [x, y, z] = entry.pos;
      if (y < MIN_Y || y > MAX_Y) continue;
      this.energizedRods.set(posKey(x, y, z), {
        pos: [x, y, z],
        expireTick: Math.min(entry.expireTick, worldTick + LIGHTNING_ROD_ENERGIZE_TICKS),
      });
    }
  }

  /** Reconcile persisted pulses before redstone sees the returning chunk. */
  public scanChunk(chunk: Chunk): void {
    for (const sub of chunk.subChunks) {
      if (!sub?.nonEmptyCount) continue;
      for (let i = sub.blocks.indexOf(BlockId.LIGHTNING_ROD); i >= 0;
           i = sub.blocks.indexOf(BlockId.LIGHTNING_ROD, i + 1)) {
        const x = chunk.cx * CHUNK_SIZE + (i & 15);
        const y = MIN_Y + sub.sy * SUBCHUNK_SIZE + (i >> 8);
        const z = chunk.cz * CHUNK_SIZE + ((i >> 4) & 15);
        const key = posKey(x, y, z);
        if (!(sub.meta[i] & LIGHTNING_ROD_ENERGIZED_BIT)) {
          this.energizedRods.delete(key);
        } else if (!this.energizedRods.has(key)) {
          // Legacy chunks have a powered bit but no way to recover the start time.
          this.energizedRods.set(key, {
            pos: [x, y, z], expireTick: this.lastTick + LIGHTNING_ROD_ENERGIZE_TICKS,
          });
        }
      }
    }
    this.tickEnergizedRods(this.lastTick);
  }

  /** Clears any active energize timer if a struck Lightning Rod is broken mid-pulse. */
  public onBlockBroken(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);
    if (this.energizedRods.delete(key)) {
      this.callbacks.onLightningRodEnergized?.([bx, by, bz], false);
    }
  }

  // =========================================================================
  // 20 TPS Tick Entry Point
  // =========================================================================

  /**
   * Advances Copper simulation by one game tick (20 TPS):
   * 1. Expires any struck `LIGHTNING_ROD` whose 16-tick pulse has elapsed.
   * 2. Runs random-tick natural Copper oxidation around `playerPos` (if supplied).
   */
  public tick(
    currentTick: number,
    playerPos?: Vec3,
    rng: () => number = Math.random,
  ): void {
    this.lastTick = currentTick;
    this.tickEnergizedRods(currentTick);
    if (playerPos) {
      this.tickRandomOxidation(playerPos, rng);
    }
  }

  /**
   * Checks all active struck Lightning Rods and de-energizes any whose
   * `expireTick <= currentTick`. Returns the number of rods deactivated.
   */
  public tickEnergizedRods(currentTick: number): number {
    this.lastTick = currentTick;
    if (this.energizedRods.size === 0) return 0;

    let deactivated = 0;
    for (const [key, entry] of this.energizedRods) {
      if (currentTick < entry.expireTick) continue;
      const [rx, ry, rz] = entry.pos;
      if (this.world.isChunkLoaded?.(worldToChunkCoord(rx), worldToChunkCoord(rz)) === false) {
        continue;
      }
      this.energizedRods.delete(key);
      const id = this.world.getBlock(rx, ry, rz);
      if (id === BlockId.LIGHTNING_ROD) {
        const meta = this.world.getMeta(rx, ry, rz);
        const clearedMeta = meta & ~LIGHTNING_ROD_ENERGIZED_BIT;
        this.world.setMeta(rx, ry, rz, clearedMeta);
        this.callbacks.onBlockStateChanged?.(rx, ry, rz, 'lightning_rod_deenergize');
      }
      // Always notify listeners even if the rod was broken mid-pulse so external power clears cleanly.
      this.callbacks.onLightningRodEnergized?.([rx, ry, rz], false);
      deactivated++;
    }
    return deactivated;
  }

  // =========================================================================
  // Natural 4-Stage Copper Oxidation
  // =========================================================================

  /**
   * Attempts a single authentic 1.17 oxidation transition at `(x, y, z)`.
   * Evaluates the 4-block Manhattan neighborhood rule via `computeOxidationChance`
   * and rolls against `rng()`. When successful, advances the block to `nextOxidationId`
   * while preserving its exact `meta` (slab/stair orientation), notifies Redstone Observers,
   * and emits `onOxidized`.
   */
  public tryOxidizeAt(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    const blockId = this.world.getBlock(bx, by, bz);
    const def = getBlockDef(blockId);
    if (
      def.oxidationStage === undefined ||
      def.waxed === true ||
      def.nextOxidationId === undefined
    ) {
      return false;
    }

    const chance = computeOxidationChance(this.world, bx, by, bz);
    if (chance <= 0 || rng() >= chance) {
      return false;
    }

    const meta = this.world.getMeta(bx, by, bz);
    const changed = this.world.setBlock(bx, by, bz, def.nextOxidationId, meta);
    if (!changed) return false;

    const newStage = def.oxidationStage + 1;
    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'oxidize');
    this.callbacks.onOxidized?.([bx, by, bz], newStage);
    return true;
  }

  /**
   * Samples random voxel coordinates inside loaded chunks within `OXIDATION_SAMPLE_CHUNK_RADIUS`
   * (~4 chunks) of `playerPos` on each 20 TPS game tick.
   *
   * Scaling formula:
   * - Effective attempt weight per non-empty SubChunk is `0.60 * oxidationSpeed`,
   *   split cleanly into integer sample count + pre-oxidation probability so:
   *   - `1x`:   3 samples × 0.20 pre-chance
   *   - `10x`:  6 samples × 1.00 pre-chance
   *   - `60x`:  36 samples × 1.00 pre-chance
   *   - `300x`: 180 samples × 1.00 pre-chance
   *
   * Returns the total number of Copper blocks that advanced an oxidation stage this tick.
   */
  public tickRandomOxidation(
    playerPos: Vec3,
    rng: () => number = Math.random,
  ): number {
    const effectiveWeight =
      BASE_SAMPLES_PER_SUBCHUNK * BASE_PRE_OXIDATION_CHANCE * this.oxidationSpeed;
    const samplesPerSubChunk = Math.max(
      BASE_SAMPLES_PER_SUBCHUNK,
      Math.round(effectiveWeight),
    );
    const preChance = Math.min(1.0, effectiveWeight / samplesPerSubChunk);

    let oxidizedCount = 0;

    // Fast path: direct SubChunk array sampling via `ChunkManager.getChunk`
    if (this.world.getChunk) {
      const pcx = worldToChunkCoord(Math.floor(playerPos[0]));
      const pcz = worldToChunkCoord(Math.floor(playerPos[2]));
      const radius = OXIDATION_SAMPLE_CHUNK_RADIUS;

      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const chunk = this.world.getChunk(pcx + dx, pcz + dz);
          if (chunk) {
            oxidizedCount += this.sampleChunkOxidation(
              chunk,
              samplesPerSubChunk,
              preChance,
              rng,
            );
          }
        }
      }

      return oxidizedCount;
    }

    // Fallback path for lightweight unit-test mocks without `getChunk`
    const px = Math.floor(playerPos[0]);
    const py = Math.floor(playerPos[1]);
    const pz = Math.floor(playerPos[2]);
    const spanXZ = 16;
    const minY = Math.max(MIN_Y, py - 8);
    const maxY = Math.min(MAX_Y, py + 8);
    const spanY = Math.max(1, maxY - minY + 1);
    const totalSamples = samplesPerSubChunk * 4;

    for (let s = 0; s < totalSamples; s++) {
      const wx = px + Math.floor(rng() * (spanXZ * 2 + 1)) - spanXZ;
      const wy = minY + Math.floor(rng() * spanY);
      const wz = pz + Math.floor(rng() * (spanXZ * 2 + 1)) - spanXZ;
      const blockId = this.world.getBlock(wx, wy, wz);
      if (blockId >= 256 || CAN_ADVANCE_OXIDATION_LUT[blockId] === 0) continue;
      if (preChance < 1.0 && rng() >= preChance) continue;
      if (this.tryOxidizeAt(wx, wy, wz, rng)) {
        oxidizedCount++;
      }
    }

    return oxidizedCount;
  }

  private sampleChunkOxidation(
    chunk: Chunk,
    samplesPerSubChunk: number,
    preChance: number,
    rng: () => number,
  ): number {
    let oxidizedCount = 0;
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;

    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const sub = chunk.subChunks[sy];
      if (sub === null || sub.nonEmptyCount === 0) continue;

      const blocks = sub.blocks;
      const baseY = MIN_Y + sy * SUBCHUNK_SIZE;

      for (let s = 0; s < samplesPerSubChunk; s++) {
        const idx = Math.floor(rng() * SUBCHUNK_VOLUME) & (SUBCHUNK_VOLUME - 1);
        const blockId = blocks[idx];
        if (blockId >= 256 || CAN_ADVANCE_OXIDATION_LUT[blockId] === 0) continue;

        if (preChance < 1.0 && rng() >= preChance) continue;

        // Unpack subIndex `(ly << 8) | (lz << 4) | lx`
        const lx = idx & 0x0f;
        const lz = (idx >> 4) & 0x0f;
        const ly = (idx >> 8) & 0x0f;
        if (this.tryOxidizeAt(baseX + lx, baseY + ly, baseZ + lz, rng)) {
          oxidizedCount++;
        }
      }
    }

    return oxidizedCount;
  }

  // =========================================================================
  // Beeswax Coating & Copper Axe Scraping
  // =========================================================================

  /**
   * Coats an unwaxed Copper block at `(x, y, z)` in beeswax (`waxedVariantId`),
   * preserving its exact `meta` (slab/stair placement), notifying Observers, and
   * emitting `onWaxApplied`.
   *
   * @returns `true` if wax was applied; `false` if already waxed or not a Copper block.
   */
  public tryApplyWax(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    const blockId = this.world.getBlock(bx, by, bz);
    const def = getBlockDef(blockId);
    if (def.waxed || def.waxedVariantId === undefined) {
      return false;
    }

    const meta = this.world.getMeta(bx, by, bz);
    const changed = this.world.setBlock(bx, by, bz, def.waxedVariantId, meta);
    if (!changed) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'wax');
    this.callbacks.onWaxApplied?.([bx, by, bz]);
    return true;
  }

  /**
   * Scrapes the Copper block at `(x, y, z)` with a Copper Axe:
   * - If the block is **waxed** (`unwaxedVariantId` defined): strips wax first without
   *   changing its oxidation stage (`kind: 'wax'`).
   * - Else if the block is **unwaxed and oxidized** (`prevOxidationId` defined, stage `1..3`):
   *   steps back 1 oxidation stage (`kind: 'oxidation'`).
   *
   * Always preserves exact `meta`, notifies Observers, and emits `onScraped`.
   */
  public tryScrape(x: number, y: number, z: number): CopperScrapeResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return { scraped: false };

    const blockId = this.world.getBlock(bx, by, bz);
    const def = getBlockDef(blockId);

    // Priority 1: strip beeswax before removing oxidation
    if (def.waxed && def.unwaxedVariantId !== undefined) {
      const meta = this.world.getMeta(bx, by, bz);
      const changed = this.world.setBlock(bx, by, bz, def.unwaxedVariantId, meta);
      if (!changed) return { scraped: false };

      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'scrape_wax');
      this.callbacks.onScraped?.([bx, by, bz], true);
      return { scraped: true, kind: 'wax', newBlockId: def.unwaxedVariantId };
    }

    // Priority 2: step back 1 oxidation stage on unwaxed oxidized copper (stages 1..3)
    if (!def.waxed && def.prevOxidationId !== undefined) {
      const meta = this.world.getMeta(bx, by, bz);
      const changed = this.world.setBlock(bx, by, bz, def.prevOxidationId, meta);
      if (!changed) return { scraped: false };

      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'scrape_oxidation');
      this.callbacks.onScraped?.([bx, by, bz], false);
      return { scraped: true, kind: 'oxidation', newBlockId: def.prevOxidationId };
    }

    return { scraped: false };
  }

  // =========================================================================
  // Lightning Strike Energizing & Stochastic De-Oxidation
  // =========================================================================

  /**
   * Resolves a lightning strike hitting `(x, y, z)`:
   *
   * 1. **Lightning Rod Energizing**:
   *    - If `(x, y, z)` is `BlockId.LIGHTNING_ROD`, sets `meta | 0x08` (emitting light 12),
   *      schedules automatic turn-off at `tick + 16` (8 Redstone ticks), notifies Observers,
   *      and fires `onLightningRodEnergized(pos, true)` so `RedstoneEngine` outputs signal 15
   *      into the rod's neighbors and attached solid block.
   *    - If the rod's attached base block (`rodBase`) is an unwaxed oxidized Copper block,
   *      cleanses it **completely to stage 0** (`getBaseOxidationId`), preserving `meta`.
   *
   * 2. **Direct Copper Strike**:
   *    - If lightning hits an unwaxed oxidized Copper block directly (without a rod),
   *      cleanses that block completely to stage 0.
   *
   * 3. **Authentic 1.17 Stochastic Cleansing Random Walks**:
   *    - Runs `3..5` random walks of `1..6` steps within horizontal radius `±3` and vertical
   *      `[-2, +2]` around the strike anchor.
   *    - Each hit unwaxed oxidized copper block is stepped back `1..3` stages (blocks closer
   *      to the strike lose more oxidation stages; Waxed copper blocks are 100% immune).
   *    - Every cleansed block preserves exact `meta`, triggers `onBlockStateChanged` for
   *      Redstone Observers, and emits `onLightningCleansed`.
   */
  public handleLightningStrike(
    x: number,
    y: number,
    z: number,
    currentTick: number = this.lastTick,
    rng: () => number = Math.random,
  ): CopperLightningResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (currentTick > this.lastTick) {
      this.lastTick = currentTick;
    }

    const cleansedPositions: Vec3[] = [];
    const cleansedSet = new Set<string>();

    const applyCleanse = (cx: number, cy: number, cz: number, targetId: BlockId): boolean => {
      if (cy < MIN_Y || cy > MAX_Y) return false;
      const curId = this.world.getBlock(cx, cy, cz);
      if (curId === targetId || !isOxidizableCopper(curId) || isWaxedCopper(curId)) {
        return false;
      }
      const meta = this.world.getMeta(cx, cy, cz);
      if (!this.world.setBlock(cx, cy, cz, targetId, meta)) {
        return false;
      }

      const key = posKey(cx, cy, cz);
      if (!cleansedSet.has(key)) {
        cleansedSet.add(key);
        cleansedPositions.push([cx, cy, cz]);
      }
      this.callbacks.onBlockStateChanged?.(cx, cy, cz, 'lightning_cleanse');
      this.callbacks.onLightningCleansed?.([cx, cy, cz]);
      return true;
    };

    const struckId = this.world.getBlock(bx, by, bz);
    const hitRod = struckId === BlockId.LIGHTNING_ROD;
    let walkOrigin: Vec3 = [bx, by, bz];
    let rodBasePos: Vec3 | undefined;

    if (hitRod) {
      const rodMeta = this.world.getMeta(bx, by, bz);
      const energizedMeta = rodMeta | LIGHTNING_ROD_ENERGIZED_BIT;
      this.world.setMeta(bx, by, bz, energizedMeta);

      // Track 16-tick (8 Redstone tick) energize timer; repeated strikes refresh expiry cleanly.
      this.energizedRods.set(posKey(bx, by, bz), {
        pos: [bx, by, bz],
        expireTick: currentTick + LIGHTNING_ROD_ENERGIZE_TICKS,
      });

      this.callbacks.onBlockStateChanged?.(bx, by, bz, 'lightning_rod_energize');
      this.callbacks.onLightningRodEnergized?.([bx, by, bz], true);

      // Cleanse the attached supporting block behind/below the rod completely to stage 0
      rodBasePos = getLightningRodAttachedPos(bx, by, bz, rodMeta);
      walkOrigin = rodBasePos;
      const baseId = this.world.getBlock(rodBasePos[0], rodBasePos[1], rodBasePos[2]);
      if (isOxidizableCopper(baseId)) {
        const cleanBaseId = getBaseOxidationId(baseId);
        if (cleanBaseId !== baseId) {
          applyCleanse(rodBasePos[0], rodBasePos[1], rodBasePos[2], cleanBaseId);
        }
      }
    } else if (isOxidizableCopper(struckId)) {
      // Direct strike on an unwaxed oxidized copper block cleanses it fully to stage 0
      const cleanId = getBaseOxidationId(struckId);
      if (cleanId !== struckId) {
        applyCleanse(bx, by, bz, cleanId);
      }
    }

    // Authentic 1.17 stochastic cleansing walks: 3–5 walks of 1–6 steps in ±3 XZ, [-2, +2] Y
    const minX = bx - 3;
    const maxX = bx + 3;
    const minY = Math.max(MIN_Y, by - 2);
    const maxY = Math.min(MAX_Y, by + 2);
    const minZ = bz - 3;
    const maxZ = bz + 3;

    const anchorX = walkOrigin[0];
    const anchorY = walkOrigin[1];
    const anchorZ = walkOrigin[2];

    const isOxidizedUnwaxedAt = (wx: number, wy: number, wz: number): boolean => {
      if (wx < minX || wx > maxX || wy < minY || wy > maxY || wz < minZ || wz > maxZ) {
        return false;
      }
      const id = this.world.getBlock(wx, wy, wz);
      const def = getBlockDef(id);
      return !def.waxed && def.prevOxidationId !== undefined;
    };

    const numWalks = 3 + Math.floor(rng() * 3); // 3..5 walks
    for (let walk = 0; walk < numWalks; walk++) {
      const steps = 1 + Math.floor(rng() * 6); // 1..6 steps
      let curX = anchorX;
      let curY = anchorY;
      let curZ = anchorZ;

      for (let step = 0; step < steps; step++) {
        // Gather unwaxed oxidized copper candidates in the local 3×3×3 neighborhood
        const localCandidates: Vec3[] = [];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = curY + dy;
          if (ny < minY || ny > maxY) continue;
          for (let dz = -1; dz <= 1; dz++) {
            const nz = curZ + dz;
            if (nz < minZ || nz > maxZ) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0 && dz === 0) continue;
              const nx = curX + dx;
              if (nx < minX || nx > maxX) continue;
              if (isOxidizedUnwaxedAt(nx, ny, nz)) {
                localCandidates.push([nx, ny, nz]);
              }
            }
          }
        }

        let chosen: Vec3 | null = null;
        if (localCandidates.length > 0) {
          chosen = localCandidates[Math.floor(rng() * localCandidates.length)];
        } else if (step === 0) {
          // If the rod sits on a non-copper block (e.g. stone) and copper sits 2–3 blocks away,
          // allow the electrical arc to jump to a nearby unwaxed oxidized copper block in the zone,
          // prioritizing the closest blocks.
          let bestDist = Infinity;
          const zoneCandidates: Vec3[] = [];
          for (let wy = minY; wy <= maxY; wy++) {
            for (let wz = minZ; wz <= maxZ; wz++) {
              for (let wx = minX; wx <= maxX; wx++) {
                if (!isOxidizedUnwaxedAt(wx, wy, wz)) continue;
                const d =
                  Math.abs(wx - anchorX) + Math.abs(wy - anchorY) + Math.abs(wz - anchorZ);
                if (d < bestDist) {
                  bestDist = d;
                  zoneCandidates.length = 0;
                  zoneCandidates.push([wx, wy, wz]);
                } else if (d <= bestDist + 1) {
                  zoneCandidates.push([wx, wy, wz]);
                }
              }
            }
          }
          if (zoneCandidates.length > 0) {
            chosen = zoneCandidates[Math.floor(rng() * zoneCandidates.length)];
          }
        }

        if (!chosen) {
          break;
        }

        const [tx, ty, tz] = chosen;
        const curId = this.world.getBlock(tx, ty, tz);
        const dist =
          Math.abs(tx - anchorX) + Math.abs(ty - anchorY) + Math.abs(tz - anchorZ);

        // Closer blocks lose more oxidation stages (1..3 stages total)
        let stagesToStrip: number;
        if (dist <= 1) {
          stagesToStrip = rng() < 0.65 ? 3 : 2;
        } else if (dist === 2) {
          stagesToStrip = rng() < 0.55 ? 2 : 1;
        } else {
          stagesToStrip = rng() < 0.25 ? 2 : 1;
        }

        const nextId = stepBackOxidationId(curId, stagesToStrip);
        if (nextId !== curId) {
          applyCleanse(tx, ty, tz, nextId);
        }

        curX = tx;
        curY = ty;
        curZ = tz;
      }
    }

    return {
      hitRod,
      cleansedCount: cleansedPositions.length,
      cleansedPositions,
      ...(rodBasePos ? { rodBasePos } : {}),
    };
  }
}
