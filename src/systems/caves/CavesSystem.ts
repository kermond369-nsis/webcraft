/**
 * Minecraft 1.17 Living Cave Systems for WebCraft (Phase 4).
 *
 * Implements four interactive subterranean mechanics wired cleanly into the
 * 20 TPS simulation clock, dynamic voxel lighting, particle/audio cues, and
 * Redstone Observer change notifications (`onBlockStateChanged`):
 *
 * 1. **Amethyst Geode Bud Growth (`tryGrowAmethystAt` & random ticks)**:
 *    - Samples random coordinates in loaded SubChunks around the player at a rate
 *      synced with Copper `oxidationSpeed` (`1 | 10 | 60 | 300`).
 *    - When a tick hits `BUDDING_AMETHYST`, chooses 1 of 6 adjacent faces (`dir6`):
 *      - `AIR` -> sprouts `SMALL_AMETHYST_BUD` facing outward (`meta = dir6`).
 *      - Matching outward bud (`SMALL -> MEDIUM -> LARGE -> AMETHYST_CLUSTER`) ->
 *        advances 1 growth stage while preserving outward facing, emitting sparkle
 *        particles, crystalline chime audio, and a Redstone Observer block update.
 *
 * 2. **Cave Vines & Glow Berries (`tryPlantGlowBerry`, `tryHarvestGlowBerry`, `tryGrowCaveVineAt`)**:
 *    - Metadata bit layout: bit 0 (`0x01`) = glowing berries present (light `14` vs `0`);
 *      bit 1 (`0x02`) = active growing tip segment.
 *    - Planting hangs a new `CAVE_VINES` tip beneath a solid ceiling or existing vine
 *      (~30% chance of immediate glowing berries).
 *    - Harvesting clears bit 0 (`14 -> 0` dynamic lighting), triggers spore particles,
 *      berry-pluck SFX, and Observer pulse so caller can grant `1 GLOW_BERRIES`.
 *    - Random ticks extend tips downward up to 12 blocks (~25% berry chance), promoting
 *      the old tip into a body segment. Breaking ceiling support collapses unsupported vines.
 *
 * 3. **Pointed Dripstone (`syncDripstoneColumn` & support collapse)**:
 *    - Metadata bit layout: bit 0 (`0x01`) = direction (`0` stalactite pointing down,
 *      `1` stalagmite pointing up); bits 1..3 (`(meta >> 1) & 7`) = thickness
 *      (`0=tip, 1=frustum, 2=middle, 3=base, 4=tip_merge`).
 *    - Recalculates exact contiguous column thicknesses and opposing `tip_merge` junctions.
 *    - Breaking ceiling support above a hanging stalactite or floor support below a
 *      standing stalagmite collapses the entire unsupported column cleanly, notifying
 *      Observers and emitting karst stone-shatter SFX.
 *
 * 4. **Candles (`tryAddCandle`, `tryIgniteCandle`, `tryExtinguishCandle`)**:
 *    - Metadata bit layout: bits 0..1 (`meta & 3`) = `count - 1` (`0..3` -> `1..4` candles);
 *      bit 2 (`meta & 4`) = lit state (`0` -> light `0`, `1` -> light `3 * count`: `3/6/9/12`).
 *    - Supports 1–4 matching-color stacking, lighting via Flint & Steel / Torch,
 *      extinguishing by hand, live lighting recalculation, and Redstone Observer updates.
 */

import type { OxidationSpeed, Vec3 } from '../../core/types';
import {
  BlockId,
  getBlockDef,
  isAmethystBudOrCluster,
  isCandleBlock,
  isSolid,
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
// Bit Conventions & Constants
// =========================================================================

/** Cave Vine metadata bit 0: `1` when glowing berries are present (emits light 14). */
export const CAVE_VINE_BERRY_BIT = 0x01;
/** Cave Vine metadata bit 1: `1` when this block is the active downward-growing tip. */
export const CAVE_VINE_TIP_BIT = 0x02;
/** Maximum natural downward hanging chain length for random-tick Cave Vine growth. */
export const CAVE_VINE_MAX_LENGTH = 12;
/** Probability that a freshly planted Glow Berry vine immediately bears berries. */
export const CAVE_VINE_PLANT_BERRY_CHANCE = 0.30;
/** Probability that a newly grown Cave Vine tip segment bears glowing berries. */
export const CAVE_VINE_GROW_BERRY_CHANCE = 0.25;

/** Pointed Dripstone metadata bit 0: `0` = stalactite (pointing down), `1` = stalagmite (pointing up). */
export const DRIPSTONE_UP_BIT = 0x01;

/** Pointed Dripstone thickness tiers stored in bits 1..3 (`(meta >> 1) & 0x07`). */
export enum DripstoneThickness {
  TIP = 0,
  FRUSTUM = 1,
  MIDDLE = 2,
  BASE = 3,
  TIP_MERGE = 4,
}

/** Candle metadata bits 0..1: `count - 1` (`0..3` representing `1..4` candles). */
export const CANDLE_COUNT_MASK = 0x03;
/** Candle metadata bit 2: `1` when candle cluster is lit (emits `3 * count` light). */
export const CANDLE_LIT_BIT = 0x04;

/** Horizontal chunk radius around the player sampled each tick for living cave growth. */
export const CAVE_SAMPLE_CHUNK_RADIUS = 4;

/**
 * Base 1x random-tick sampling parameters per non-empty 16×16×16 SubChunk per game tick.
 * Mirrors `CopperSystem` so `growthSpeed` (`1 | 10 | 60 | 300`) scales smoothly from
 * natural subterranean growth up to instant showcase/QA speed.
 */
const BASE_SAMPLES_PER_SUBCHUNK = 3;
const BASE_PRE_GROWTH_CHANCE = 0.2;

/**
 * 6-direction vector table matching `RedstoneBits.Dir6`, `CopperSystem`, `GreedyMesher`,
 * and `PlayerController`:
 * `0 = North (-Z), 1 = East (+X), 2 = South (+Z), 3 = West (-X), 4 = Up (+Y), 5 = Down (-Y)`.
 */
const DIR6_DX = new Int8Array([0, 1, 0, -1, 0, 0]);
const DIR6_DY = new Int8Array([0, 0, 0, 0, 1, -1]);
const DIR6_DZ = new Int8Array([-1, 0, 1, 0, 0, 0]);

/** Supported random-tick speed presets synced with Copper `OxidationSpeed`. */
const VALID_GROWTH_SPEEDS: readonly OxidationSpeed[] = [1, 10, 60, 300];

/** Localized Chinese labels for Pointed Dripstone thickness tiers (F3 DebugOverlay). */
const DRIPSTONE_THICKNESS_LABELS: readonly string[] = [
  '尖端',
  '锥段',
  '中段',
  '基座',
  '合尖',
];

// =========================================================================
// Public Contracts & Interfaces
// =========================================================================

/** Specific Cave state mutation reasons forwarded to Redstone Observers & telemetry. */
export type CaveBlockChangeReason =
  | 'amethyst_grow'
  | 'amethyst_pop'
  | 'vine_plant'
  | 'vine_grow'
  | 'berry_harvest'
  | 'vine_collapse'
  | 'dripstone_sync'
  | 'dripstone_collapse'
  | 'cauldron_fill'
  | 'candle_stack'
  | 'candle_ignite'
  | 'candle_extinguish';

/**
 * Minimal voxel world interface required by `CavesSystem`.
 * Structurally satisfied by `ChunkManager` in gameplay and trivially mockable in tests.
 */
export interface CavesWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta(x: number, y: number, z: number): number;
  setBlock(x: number, y: number, z: number, blockId: BlockId | number, meta?: number): boolean;
  setMeta(x: number, y: number, z: number, meta: number): boolean;
  /** Optional loaded-chunk query implemented by `ChunkManager`. */
  isChunkLoaded?(cx: number, cz: number): boolean;
  /** Optional direct chunk lookup for zero-allocation SubChunk random-tick sampling. */
  getChunk?(cx: number, cz: number): Chunk | undefined;
  /** Optional enumeration of all loaded chunks. */
  getAllLoadedChunks?(): Chunk[];
}

/** Event callbacks emitted by `CavesSystem` for Redstone Observers, Particles & Audio. */
export interface CavesEventCallbacks {
  /**
   * Fired whenever an Amethyst bud grows/pops, a Cave Vine plants/grows/harvests/collapses,
   * Pointed Dripstone syncs/collapses/fills a cauldron, or a Candle stacks/ignites/extinguishes.
   * Wire to `RedstoneEngine.notifyBlockChanged(x, y, z, reason)` so adjacent Observers pulse!
   */
  onBlockStateChanged?: (
    x: number,
    y: number,
    z: number,
    reason: CaveBlockChangeReason,
  ) => void;
  /** Fired when `BUDDING_AMETHYST` sprouts or advances a bud/cluster stage (sparkle + chime). */
  onAmethystGrown?: (pos: Vec3, newBlockId: BlockId) => void;
  /** Fired when Glow Berries are harvested from `CAVE_VINES` (spore particles + pluck SFX). */
  onBerryHarvested?: (pos: Vec3) => void;
  /** Fired when a `CAVE_VINES` tip extends downward by 1 block. */
  onVineGrown?: (pos: Vec3, hasBerries: boolean) => void;
  /** Fired when an unsupported Pointed Dripstone column collapses (stone-shatter SFX). */
  onDripstoneCollapsed?: (pos: Vec3, collapsedCount: number) => void;
  /** Fired when a Candle cluster is stacked (`count` 2..4), ignited, or extinguished. */
  onCandleChanged?: (
    pos: Vec3,
    action: 'stack' | 'ignite' | 'extinguish',
    count: number,
    lit: boolean,
  ) => void;
  /** Optional lightweight ambient callback for flickering lit candle flames near the player. */
  onAmbientCandleFlame?: (pos: Vec3) => void;
  /** Optional lightweight ambient callback for water droplets dripping from stalactite tips. */
  onAmbientDripDroplet?: (pos: Vec3) => void;
  /**
   * Emitted when collapsed cave blocks (berried vines, stalagmites, mature Amethyst Clusters,
   * or stalactites when `onSpawnFallingStalactite` is absent) should spawn 3D `ItemEntity` drops.
   */
  onSpawnDrop?: (x: number, y: number, z: number, blockId: BlockId, count: number) => void;
  /**
   * Emitted when an unsupported hanging `POINTED_DRIPSTONE` stalactite loses its ceiling anchor
   * so the world can spawn a falling hazard stalactite entity.
   */
  onSpawnFallingStalactite?: (x: number, y: number, z: number, meta: number) => void;
  /** Fired when a dripping stalactite adds water or lava to a `CAULDRON` below. */
  onCauldronFilled?: (pos: Vec3, fluid: 'water' | 'lava', newMeta: number) => void;
}

/** Configuration options for `CavesSystem`. */
export interface CavesSystemOptions {
  /** Growth speed multiplier synced with Copper `oxidationSpeed` (`1 | 10 | 60 | 300`, default `1`). */
  growthSpeed?: OxidationSpeed;
  /** Event callbacks for Redstone Observer bridging, particle FX, and Web Audio SFX. */
  callbacks?: CavesEventCallbacks;
}

// =========================================================================
// Pure Metadata & Inspection Helpers
// =========================================================================

/** Encodes Pointed Dripstone orientation (`pointingUp`) and `thickness` (`0..4`) into 8-bit meta. */
export function encodeDripstoneMeta(
  pointingUp: boolean,
  thickness: DripstoneThickness,
): number {
  return (pointingUp ? DRIPSTONE_UP_BIT : 0) | ((thickness & 0x07) << 1);
}

/** Returns `true` if the Pointed Dripstone `meta` denotes a floor-standing stalagmite (pointing up). */
export function isDripstonePointingUp(meta: number): boolean {
  return (meta & DRIPSTONE_UP_BIT) !== 0;
}

/** Extracts the `DripstoneThickness` tier (`0..4`) from Pointed Dripstone `meta`. */
export function getDripstoneThickness(meta: number): DripstoneThickness {
  const raw = (meta >> 1) & 0x07;
  return raw <= DripstoneThickness.TIP_MERGE
    ? (raw as DripstoneThickness)
    : DripstoneThickness.TIP;
}

/** Returns the number of stacked candles (`1..4`) encoded in Candle `meta`. */
export function getCandleCount(meta: number): number {
  return (meta & CANDLE_COUNT_MASK) + 1;
}

/** Returns `true` if the Candle cluster encoded in `meta` is currently lit. */
export function isCandleLit(meta: number): boolean {
  return (meta & CANDLE_LIT_BIT) !== 0;
}

/** Returns `true` if a `CAVE_VINES` block currently bears glowing berries (`meta & 1`). */
export function isCaveVineBerried(meta: number): boolean {
  return (meta & CAVE_VINE_BERRY_BIT) !== 0;
}

/** Returns `true` if a `CAVE_VINES` block is an active downward-growing tip (`meta & 2`). */
export function isCaveVineTip(meta: number): boolean {
  return (meta & CAVE_VINE_TIP_BIT) !== 0;
}

/** Returns the next Amethyst bud/cluster growth stage, or `null` if already mature / not a bud. */
export function getNextAmethystStage(blockId: BlockId | number): BlockId | null {
  switch (blockId) {
    case BlockId.SMALL_AMETHYST_BUD:
      return BlockId.MEDIUM_AMETHYST_BUD;
    case BlockId.MEDIUM_AMETHYST_BUD:
      return BlockId.LARGE_AMETHYST_BUD;
    case BlockId.LARGE_AMETHYST_BUD:
      return BlockId.AMETHYST_CLUSTER;
    default:
      return null;
  }
}

/**
 * Returns a concise localized Chinese inspection detail string for Phase 4 cave blocks
 * displayed in the F3 `DebugOverlay` (`TargetBlockInfo.caveDetail`), or `undefined`
 * for non-cave blocks.
 *
 * Examples:
 * - `'蜂蜡蜡烛 ×3 · 已点燃'`
 * - `'洞穴藤蔓 · 结发光浆果'`
 * - `'钟乳石 (尖端)'`
 * - `'紫水晶母岩 · 自动孕晶'`
 * - `'粉雪'`
 */
export function getCaveTargetDetail(
  blockId: BlockId | number,
  meta: number,
): string | undefined {
  if (isCandleBlock(blockId)) {
    const def = getBlockDef(blockId);
    const count = getCandleCount(meta);
    const litText = isCandleLit(meta) ? '已点燃' : '未点燃';
    return `${def.displayName} ×${count} · ${litText}`;
  }

  switch (blockId) {
    case BlockId.CAVE_VINES:
      return isCaveVineBerried(meta)
        ? '洞穴藤蔓 · 结发光浆果'
        : isCaveVineTip(meta)
          ? '洞穴藤蔓 · 生长尖端'
          : '洞穴藤蔓 · 未结果';

    case BlockId.POINTED_DRIPSTONE: {
      const kind = isDripstonePointingUp(meta) ? '石笋' : '钟乳石';
      const thickness = getDripstoneThickness(meta);
      const tierLabel = DRIPSTONE_THICKNESS_LABELS[thickness] ?? '尖端';
      return `${kind} (${tierLabel})`;
    }

    case BlockId.BUDDING_AMETHYST:
      return '紫水晶母岩 · 自动孕晶';

    case BlockId.AMETHYST_BLOCK:
      return '紫水晶块 · 紫晶共鸣';

    case BlockId.SMALL_AMETHYST_BUD:
      return '小型紫晶芽 (1/4)';

    case BlockId.MEDIUM_AMETHYST_BUD:
      return '中型紫晶芽 (2/4)';

    case BlockId.LARGE_AMETHYST_BUD:
      return '大型紫晶芽 (3/4)';

    case BlockId.AMETHYST_CLUSTER:
      return '紫水晶簇 (成熟 · 4/4)';

    case BlockId.POWDER_SNOW:
      return '粉雪';

    case BlockId.SNOW_BLOCK:
      return '雪块';

    case BlockId.DRIPSTONE_BLOCK:
      return '滴水石块';

    case BlockId.CALCITE:
      return '方解石';

    case BlockId.SMOOTH_BASALT:
      return '平滑玄武岩';

    default:
      return undefined;
  }
}

/**
 * Returns a localized crosshair interaction prompt when aiming at an interactive Phase 4
 * cave block or holding a Phase 4 interactive item (`GLOW_BERRIES`, `FLINT_AND_STEEL`,
 * matching `CANDLE*`, `AXOLOTL_BUCKET`), or `undefined` if no special hint applies.
 */
export function getCaveInteractionHint(
  targetBlockId: BlockId | number,
  targetMeta: number,
  heldItemId: BlockId | number,
  faceNormalY: number = 0,
): string | undefined {
  if (targetBlockId === BlockId.CAVE_VINES && isCaveVineBerried(targetMeta)) {
    return '右键 采摘发光浆果';
  }

  if (isCandleBlock(targetBlockId)) {
    if (heldItemId === targetBlockId && getCandleCount(targetMeta) < 4) {
      return `右键 叠加蜡烛 (${getCandleCount(targetMeta)}/4)`;
    }
    if (
      !isCandleLit(targetMeta) &&
      (heldItemId === BlockId.FLINT_AND_STEEL || heldItemId === BlockId.TORCH)
    ) {
      return '右键 点燃蜡烛';
    }
    if (isCandleLit(targetMeta)) {
      return '右键 熄灭蜡烛';
    }
  }

  if (
    heldItemId === BlockId.GLOW_BERRIES &&
    faceNormalY < 0 &&
    (isSolid(targetBlockId) || targetBlockId === BlockId.CAVE_VINES)
  ) {
    return '右键 倒挂种植发光浆果';
  }

  if (heldItemId === BlockId.AXOLOTL_BUCKET) {
    return '右键 放出美西螈';
  }

  return undefined;
}

function normalizeGrowthSpeed(speed: number): OxidationSpeed {
  for (let i = 0; i < VALID_GROWTH_SPEEDS.length; i++) {
    if (VALID_GROWTH_SPEEDS[i] === speed) {
      return VALID_GROWTH_SPEEDS[i];
    }
  }
  return 1;
}

function canSupportCaveVineAbove(blockId: BlockId | number): boolean {
  return blockId === BlockId.CAVE_VINES || isSolid(blockId);
}

// =========================================================================
// CavesSystem Class
// =========================================================================

/**
 * Manages Phase 4 1.17 living cave mechanics:
 * - Random-tick Amethyst bud growth & Cave Vine downward growth
 * - Glow Berry planting & harvesting with dynamic light toggling
 * - Pointed Dripstone column thickness synchronization & support-break collapse
 * - Multi-candle 1–4 stacking, ignition, and extinguishing with Observer updates
 */
export class CavesSystem {
  private readonly world: CavesWorldAccess;
  private callbacks: CavesEventCallbacks;
  private growthSpeed: OxidationSpeed;

  constructor(world: CavesWorldAccess, options: CavesSystemOptions = {}) {
    this.world = world;
    this.growthSpeed = normalizeGrowthSpeed(options.growthSpeed ?? 1);
    this.callbacks = options.callbacks ?? {};
  }

  public setCallbacks(callbacks: CavesEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public getGrowthSpeed(): OxidationSpeed {
    return this.growthSpeed;
  }

  public setGrowthSpeed(speed: OxidationSpeed): void {
    this.growthSpeed = normalizeGrowthSpeed(speed);
  }

  /** Resets any transient runtime state (called on world creation/reload). */
  public reset(): void {
    // Stateless per-tick simulation; kept for consistent lifecycle with CopperSystem.
  }

  // =========================================================================
  // 20 TPS Tick Entry Point
  // =========================================================================

  /**
   * Advances living cave random ticks around `playerPos` (20 TPS).
   * Returns total number of growth transitions (amethyst + vine) applied this tick.
   */
  public tick(
    playerPos?: Vec3,
    rng: () => number = Math.random,
  ): number {
    if (!playerPos) return 0;
    return this.tickRandomCaves(playerPos, rng);
  }

  /**
   * Samples random voxel coordinates across loaded SubChunks within
   * `CAVE_SAMPLE_CHUNK_RADIUS` (~4 chunks) around `playerPos`, scaled linearly by
   * `growthSpeed` (`1 | 10 | 60 | 300`):
   * - `BUDDING_AMETHYST` -> attempts `tryGrowAmethystAt`
   * - `CAVE_VINES` tip -> attempts `tryGrowCaveVineAt`
   * - Lit `CANDLE*` / hanging `POINTED_DRIPSTONE` tip -> throttled ambient visual FX
   */
  public tickRandomCaves(
    playerPos: Vec3,
    rng: () => number = Math.random,
  ): number {
    const effectiveWeight =
      BASE_SAMPLES_PER_SUBCHUNK * BASE_PRE_GROWTH_CHANCE * this.growthSpeed;
    const samplesPerSubChunk = Math.max(
      BASE_SAMPLES_PER_SUBCHUNK,
      Math.round(effectiveWeight),
    );
    const preChance = Math.min(1.0, effectiveWeight / samplesPerSubChunk);

    let grownCount = 0;
    let ambientFlamesEmitted = 0;
    let ambientDripsEmitted = 0;

    // Fast path: direct SubChunk array sampling via `ChunkManager.getChunk`
    if (this.world.getChunk) {
      const pcx = worldToChunkCoord(Math.floor(playerPos[0]));
      const pcz = worldToChunkCoord(Math.floor(playerPos[2]));
      const radius = CAVE_SAMPLE_CHUNK_RADIUS;

      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const chunk = this.world.getChunk(pcx + dx, pcz + dz);
          if (!chunk) continue;

          const baseX = chunk.cx * CHUNK_SIZE;
          const baseZ = chunk.cz * CHUNK_SIZE;

          for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
            const sub = chunk.subChunks[sy];
            if (sub === null || sub.nonEmptyCount === 0) continue;

            const blocks = sub.blocks;
            const metas = sub.meta;
            const baseY = MIN_Y + sy * SUBCHUNK_SIZE;

            for (let s = 0; s < samplesPerSubChunk; s++) {
              const idx = Math.floor(rng() * SUBCHUNK_VOLUME) & (SUBCHUNK_VOLUME - 1);
              const blockId = blocks[idx];

              if (blockId === BlockId.BUDDING_AMETHYST) {
                if (preChance < 1.0 && rng() >= preChance) continue;
                // Authentic 1.17 ~20% per-random-tick crystal growth chance on Budding Amethyst
                if (rng() >= 0.20) continue;
                const lx = idx & 0x0f;
                const lz = (idx >> 4) & 0x0f;
                const ly = (idx >> 8) & 0x0f;
                if (this.tryGrowAmethystAt(baseX + lx, baseY + ly, baseZ + lz, rng)) {
                  grownCount++;
                }
              } else if (blockId === BlockId.CAVE_VINES) {
                if ((metas[idx] & CAVE_VINE_TIP_BIT) === 0) continue;
                if (preChance < 1.0 && rng() >= preChance) continue;
                // Authentic 1.17 ~11% per-random-tick vine tip growth chance
                if (rng() >= 0.11) continue;
                const lx = idx & 0x0f;
                const lz = (idx >> 4) & 0x0f;
                const ly = (idx >> 8) & 0x0f;
                if (this.tryGrowCaveVineAt(baseX + lx, baseY + ly, baseZ + lz, rng)) {
                  grownCount++;
                }
              } else if (
                ambientFlamesEmitted < 2 &&
                this.callbacks.onAmbientCandleFlame &&
                isCandleBlock(blockId) &&
                isCandleLit(metas[idx]) &&
                rng() < 0.08
              ) {
                const lx = idx & 0x0f;
                const lz = (idx >> 4) & 0x0f;
                const ly = (idx >> 8) & 0x0f;
                this.callbacks.onAmbientCandleFlame([baseX + lx, baseY + ly, baseZ + lz]);
                ambientFlamesEmitted++;
              } else if (
                blockId === BlockId.POINTED_DRIPSTONE &&
                !isDripstonePointingUp(metas[idx]) &&
                getDripstoneThickness(metas[idx]) === DripstoneThickness.TIP
              ) {
                const lx = idx & 0x0f;
                const lz = (idx >> 4) & 0x0f;
                const ly = (idx >> 8) & 0x0f;
                const wx = baseX + lx;
                const wy = baseY + ly;
                const wz = baseZ + lz;
                if (
                  ambientDripsEmitted < 2 &&
                  this.callbacks.onAmbientDripDroplet &&
                  rng() < 0.06
                ) {
                  this.callbacks.onAmbientDripDroplet([wx, wy, wz]);
                  ambientDripsEmitted++;
                }
                if (preChance >= 1.0 || rng() < preChance) {
                  // Authentic 1.17 ~17% water / ~6% lava drip chance on stalactite tip random tick
                  if (this.tryDripIntoCauldronAt(wx, wy, wz, rng)) {
                    grownCount++;
                  }
                }
              }
            }
          }
        }
      }

      return grownCount;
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
      if (blockId === BlockId.BUDDING_AMETHYST) {
        if (preChance < 1.0 && rng() >= preChance) continue;
        if (this.tryGrowAmethystAt(wx, wy, wz, rng)) {
          grownCount++;
        }
      } else if (blockId === BlockId.CAVE_VINES) {
        if (preChance < 1.0 && rng() >= preChance) continue;
        if (this.tryGrowCaveVineAt(wx, wy, wz, rng)) {
          grownCount++;
        }
      } else if (blockId === BlockId.POINTED_DRIPSTONE) {
        if (preChance < 1.0 && rng() >= preChance) continue;
        if (this.tryDripIntoCauldronAt(wx, wy, wz, rng)) {
          grownCount++;
        }
      }
    }

    return grownCount;
  }

  // =========================================================================
  // 1. Amethyst Geode Bud Growth
  // =========================================================================

  /**
   * Attempts one Amethyst bud growth step from a `BUDDING_AMETHYST` block at `(x, y, z)`:
   * - Picks 1 of the 6 adjacent faces (`dir6` in `0..5`) via `rng()`.
   * - If the adjacent voxel is `AIR`, sprouts `SMALL_AMETHYST_BUD` facing outward (`meta = dir6`).
   * - If the adjacent voxel already holds an outward-facing bud attached to this face
   *   (`SMALL -> MEDIUM -> LARGE -> AMETHYST_CLUSTER`), advances it by 1 stage.
   * - Emits `onBlockStateChanged(nx, ny, nz, 'amethyst_grow')` for Redstone Observers
   *   and `onAmethystGrown([nx, ny, nz], nextId)` for sparkle particles & crystalline chime.
   *
   * @returns `true` if a bud sprouted or advanced a stage; `false` otherwise.
   */
  public tryGrowAmethystAt(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    if (this.world.getBlock(bx, by, bz) !== BlockId.BUDDING_AMETHYST) {
      return false;
    }

    // Choose 1 of 6 adjacent faces (0=N, 1=E, 2=S, 3=W, 4=Up, 5=Down)
    const dir = Math.max(0, Math.min(5, Math.floor(rng() * 6)));
    const nx = bx + DIR6_DX[dir];
    const ny = by + DIR6_DY[dir];
    const nz = bz + DIR6_DZ[dir];
    if (ny < MIN_Y || ny > MAX_Y) return false;

    const targetId = this.world.getBlock(nx, ny, nz);

    // Case A: open air face -> sprout a fresh Small Amethyst Bud facing outward
    if (targetId === BlockId.AIR) {
      const ok = this.world.setBlock(nx, ny, nz, BlockId.SMALL_AMETHYST_BUD, dir);
      if (!ok) return false;
      this.callbacks.onBlockStateChanged?.(nx, ny, nz, 'amethyst_grow');
      this.callbacks.onAmethystGrown?.([nx, ny, nz], BlockId.SMALL_AMETHYST_BUD);
      return true;
    }

    // Case B: existing bud attached to THIS face (`(meta & 7) === dir`) -> advance 1 stage
    const nextStage = getNextAmethystStage(targetId);
    if (nextStage === null) {
      return false;
    }

    const targetMeta = this.world.getMeta(nx, ny, nz);
    if ((targetMeta & 0x07) !== dir) {
      // Bud is attached to a different neighboring block; do not advance it from here.
      return false;
    }

    const ok = this.world.setBlock(nx, ny, nz, nextStage, dir);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(nx, ny, nz, 'amethyst_grow');
    this.callbacks.onAmethystGrown?.([nx, ny, nz], nextStage);
    return true;
  }

  // =========================================================================
  // 2. Cave Vines & Glow Berries
  // =========================================================================

  /**
   * Plants a hanging `CAVE_VINES` tip at `(x, y, z)` (typically when the player right-clicks
   * the underside of a solid ceiling or bottom of a vine while holding `GLOW_BERRIES`).
   * - Requires `(x, y, z)` to be `AIR` and `(x, y + 1, z)` to be solid or `CAVE_VINES`.
   * - Converts any vine directly above from tip to body segment.
   * - Grants ~30% chance of immediate glowing berries (`meta = 2 | 1` vs plain tip `meta = 2`).
   * - Notifies Redstone Observers via `onBlockStateChanged`.
   */
  public tryPlantGlowBerry(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by >= MAX_Y) return false;

    if (this.world.getBlock(bx, by, bz) !== BlockId.AIR) {
      return false;
    }

    const aboveId = this.world.getBlock(bx, by + 1, bz);
    if (!canSupportCaveVineAbove(aboveId)) {
      return false;
    }

    // Demote any existing vine tip directly above into a body segment
    if (aboveId === BlockId.CAVE_VINES) {
      const aboveMeta = this.world.getMeta(bx, by + 1, bz);
      if ((aboveMeta & CAVE_VINE_TIP_BIT) !== 0) {
        this.world.setMeta(bx, by + 1, bz, aboveMeta & ~CAVE_VINE_TIP_BIT);
      }
    }

    const hasBerries = rng() < CAVE_VINE_PLANT_BERRY_CHANCE;
    const meta = CAVE_VINE_TIP_BIT | (hasBerries ? CAVE_VINE_BERRY_BIT : 0);
    const ok = this.world.setBlock(bx, by, bz, BlockId.CAVE_VINES, meta);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'vine_plant');
    return true;
  }

  /**
   * Harvests glowing berries from a `CAVE_VINES` block at `(x, y, z)`:
   * - Clears berry bit (`meta &= ~1`), dynamically dimming light emission `14 -> 0`.
   * - Emits `onBlockStateChanged` (Observer pulse) and `onBerryHarvested` (spores + pluck SFX).
   * - Returns `true` when berries were harvested so the caller can award `1 GLOW_BERRIES`.
   */
  public tryHarvestGlowBerry(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    if (this.world.getBlock(bx, by, bz) !== BlockId.CAVE_VINES) {
      return false;
    }

    const meta = this.world.getMeta(bx, by, bz);
    if ((meta & CAVE_VINE_BERRY_BIT) === 0) {
      return false;
    }

    const nextMeta = meta & ~CAVE_VINE_BERRY_BIT;
    const ok = this.world.setMeta(bx, by, bz, nextMeta);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'berry_harvest');
    this.callbacks.onBerryHarvested?.([bx, by, bz]);
    return true;
  }

  /**
   * Attempts to grow a `CAVE_VINES` tip at `(x, y, z)` downward by 1 block:
   * - Requires `(x, y, z)` to be a `CAVE_VINES` tip (`(meta & 2) !== 0`).
   * - Requires `(x, y - 1, z)` to be `AIR` and total contiguous vine chain `< 12` blocks.
   * - Clears tip flag on the old tip and places the new tip below with ~25% berry chance.
   * - Notifies Redstone Observers on both the old tip and newly grown segment.
   */
  public tryGrowCaveVineAt(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by <= MIN_Y || by > MAX_Y) return false;

    if (this.world.getBlock(bx, by, bz) !== BlockId.CAVE_VINES) {
      return false;
    }

    const meta = this.world.getMeta(bx, by, bz);
    if ((meta & CAVE_VINE_TIP_BIT) === 0) {
      return false;
    }

    if (this.world.getBlock(bx, by - 1, bz) !== BlockId.AIR) {
      return false;
    }

    // Measure contiguous vine length upward to cap hanging vines at 12 blocks
    let chainLength = 1;
    let cy = by + 1;
    while (
      cy <= MAX_Y &&
      chainLength < CAVE_VINE_MAX_LENGTH &&
      this.world.getBlock(bx, cy, bz) === BlockId.CAVE_VINES
    ) {
      chainLength++;
      cy++;
    }
    if (chainLength >= CAVE_VINE_MAX_LENGTH) {
      return false;
    }

    const hasBerries = rng() < CAVE_VINE_GROW_BERRY_CHANCE;
    const newMeta = CAVE_VINE_TIP_BIT | (hasBerries ? CAVE_VINE_BERRY_BIT : 0);

    // Demote old tip to body segment (preserving its berry state) and extend tip downward
    this.world.setMeta(bx, by, bz, meta & ~CAVE_VINE_TIP_BIT);
    const ok = this.world.setBlock(bx, by - 1, bz, BlockId.CAVE_VINES, newMeta);
    if (!ok) {
      // Roll back tip flag if placement failed
      this.world.setMeta(bx, by, bz, meta);
      return false;
    }

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'vine_grow');
    this.callbacks.onBlockStateChanged?.(bx, by - 1, bz, 'vine_grow');
    this.callbacks.onVineGrown?.([bx, by - 1, bz], hasBerries);
    return true;
  }

  // =========================================================================
  // 3. Pointed Dripstone Column Sync & Support Collapse
  // =========================================================================

  /**
   * Recalculates exact Pointed Dripstone segment thickness (`tip / frustum / middle /
   * base / tip_merge`) along any contiguous vertical stalactite/stalagmite column
   * containing (or directly adjacent vertically to) `(x, y, z)`.
   *
   * Thickness assignment for a contiguous same-direction run of length `L`
   * (`d = 0` at tip end, `d = L - 1` at anchor end):
   * - `d === 0`: `TIP_MERGE (4)` if the tip directly touches an opposing-direction
   *   `POINTED_DRIPSTONE`, otherwise `TIP (0)`.
   * - `d === 1`: `FRUSTUM (1)`.
   * - `d === L - 1` (when `L >= 3`): `BASE (3)`.
   * - `2 <= d < L - 1`: `MIDDLE (2)`.
   *
   * @returns Number of dripstone blocks whose metadata changed.
   */
  public syncDripstoneColumn(x: number, y: number, z: number): number {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

    let updated = 0;

    if (by >= MIN_Y && by <= MAX_Y && this.world.getBlock(bx, by, bz) === BlockId.POINTED_DRIPSTONE) {
      updated += this.syncContiguousDripstoneSpan(bx, by, bz);
      return updated;
    }

    // If `(bx, by, bz)` is not dripstone (e.g. immediately after a break), re-sync
    // any dripstone spans directly above and/or below so tips un-merge cleanly.
    if (by + 1 <= MAX_Y && this.world.getBlock(bx, by + 1, bz) === BlockId.POINTED_DRIPSTONE) {
      updated += this.syncContiguousDripstoneSpan(bx, by + 1, bz);
    }
    if (by - 1 >= MIN_Y && this.world.getBlock(bx, by - 1, bz) === BlockId.POINTED_DRIPSTONE) {
      updated += this.syncContiguousDripstoneSpan(bx, by - 1, bz);
    }
    return updated;
  }

  /** Finds the full contiguous vertical `POINTED_DRIPSTONE` span containing `seedY` and updates each run. */
  private syncContiguousDripstoneSpan(bx: number, seedY: number, bz: number): number {
    let minY = seedY;
    while (minY > MIN_Y && this.world.getBlock(bx, minY - 1, bz) === BlockId.POINTED_DRIPSTONE) {
      minY--;
    }

    let maxY = seedY;
    while (maxY < MAX_Y && this.world.getBlock(bx, maxY + 1, bz) === BlockId.POINTED_DRIPSTONE) {
      maxY++;
    }

    let updated = 0;
    let cursor = minY;

    // Partition `[minY..maxY]` into maximal runs sharing the same direction bit (`pointingUp`)
    while (cursor <= maxY) {
      const pointingUp = isDripstonePointingUp(this.world.getMeta(bx, cursor, bz));
      const runMinY = cursor;
      while (
        cursor + 1 <= maxY &&
        isDripstonePointingUp(this.world.getMeta(bx, cursor + 1, bz)) === pointingUp
      ) {
        cursor++;
      }
      const runMaxY = cursor;
      const runLen = runMaxY - runMinY + 1;

      // Detect opposing tip contact (`tip_merge = 4`):
      // - Stalactite (down) tip at `runMinY` meets stalagmite (up) at `runMinY - 1`
      // - Stalagmite (up) tip at `runMaxY` meets stalactite (down) at `runMaxY + 1`
      let isMerged = false;
      if (!pointingUp && runMinY - 1 >= MIN_Y) {
        if (
          this.world.getBlock(bx, runMinY - 1, bz) === BlockId.POINTED_DRIPSTONE &&
          isDripstonePointingUp(this.world.getMeta(bx, runMinY - 1, bz))
        ) {
          isMerged = true;
        }
      } else if (pointingUp && runMaxY + 1 <= MAX_Y) {
        if (
          this.world.getBlock(bx, runMaxY + 1, bz) === BlockId.POINTED_DRIPSTONE &&
          !isDripstonePointingUp(this.world.getMeta(bx, runMaxY + 1, bz))
        ) {
          isMerged = true;
        }
      }

      for (let cy = runMinY; cy <= runMaxY; cy++) {
        const distFromTip = pointingUp ? runMaxY - cy : cy - runMinY;
        let thickness: DripstoneThickness;
        if (distFromTip === 0) {
          thickness = isMerged ? DripstoneThickness.TIP_MERGE : DripstoneThickness.TIP;
        } else if (distFromTip === 1) {
          thickness = DripstoneThickness.FRUSTUM;
        } else if (distFromTip === runLen - 1) {
          thickness = DripstoneThickness.BASE;
        } else {
          thickness = DripstoneThickness.MIDDLE;
        }

        const nextMeta = encodeDripstoneMeta(pointingUp, thickness);
        const prevMeta = this.world.getMeta(bx, cy, bz);
        if (nextMeta !== prevMeta) {
          this.world.setMeta(bx, cy, bz, nextMeta);
          this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'dripstone_sync');
          updated++;
        }
      }

      cursor = runMaxY + 1;
    }

    return updated;
  }

  // =========================================================================
  // 4. Candles (1–4 Stacking, Ignition & Extinguishing)
  // =========================================================================

  /**
   * Stacks +1 matching candle onto an existing candle block at `(x, y, z)` up to 4 candles.
   * Preserves lit state so dynamic lighting scales cleanly (`3 -> 6 -> 9 -> 12`) when lit,
   * and notifies Redstone Observers via `onBlockStateChanged`.
   */
  public tryAddCandle(
    x: number,
    y: number,
    z: number,
    candleBlockId: BlockId | number,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;
    if (!isCandleBlock(candleBlockId)) return false;

    if (this.world.getBlock(bx, by, bz) !== candleBlockId) {
      return false;
    }

    const meta = this.world.getMeta(bx, by, bz);
    const rawCountIdx = meta & CANDLE_COUNT_MASK;
    if (rawCountIdx >= 3) {
      return false; // Already at maximum 4 stacked candles
    }

    const nextMeta = (meta & ~CANDLE_COUNT_MASK) | (rawCountIdx + 1);
    const ok = this.world.setMeta(bx, by, bz, nextMeta);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'candle_stack');
    this.callbacks.onCandleChanged?.(
      [bx, by, bz],
      'stack',
      getCandleCount(nextMeta),
      isCandleLit(nextMeta),
    );
    return true;
  }

  /**
   * Lights an unlit Candle block at `(x, y, z)` (`meta | 4`), updating dynamic light
   * emission to `3 * count` (`3 / 6 / 9 / 12`) and notifying Redstone Observers.
   */
  public tryIgniteCandle(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    const blockId = this.world.getBlock(bx, by, bz);
    if (!isCandleBlock(blockId)) return false;

    const meta = this.world.getMeta(bx, by, bz);
    if ((meta & CANDLE_LIT_BIT) !== 0) {
      return false; // Already lit
    }

    const nextMeta = meta | CANDLE_LIT_BIT;
    const ok = this.world.setMeta(bx, by, bz, nextMeta);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'candle_ignite');
    this.callbacks.onCandleChanged?.(
      [bx, by, bz],
      'ignite',
      getCandleCount(nextMeta),
      true,
    );
    return true;
  }

  /**
   * Extinguishes a lit Candle block at `(x, y, z)` (`meta & ~4`), dimming dynamic light
   * back to `0` and notifying Redstone Observers.
   */
  public tryExtinguishCandle(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    const blockId = this.world.getBlock(bx, by, bz);
    if (!isCandleBlock(blockId)) return false;

    const meta = this.world.getMeta(bx, by, bz);
    if ((meta & CANDLE_LIT_BIT) === 0) {
      return false; // Already unlit
    }

    const nextMeta = meta & ~CANDLE_LIT_BIT;
    const ok = this.world.setMeta(bx, by, bz, nextMeta);
    if (!ok) return false;

    this.callbacks.onBlockStateChanged?.(bx, by, bz, 'candle_extinguish');
    this.callbacks.onCandleChanged?.(
      [bx, by, bz],
      'extinguish',
      getCandleCount(nextMeta),
      false,
    );
    return true;
  }

  // =========================================================================
  // Placement & Break Lifecycle Hooks
  // =========================================================================

  /**
   * Called after a block is placed at `(x, y, z)` to keep Pointed Dripstone columns
   * and hanging Cave Vine tip flags synchronized immediately.
   */
  public onBlockPlaced(
    x: number,
    y: number,
    z: number,
    blockId: BlockId | number,
    _meta: number = 0,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

    if (blockId === BlockId.POINTED_DRIPSTONE) {
      this.syncDripstoneColumn(bx, by, bz);
    } else if (blockId === BlockId.CAVE_VINES && by + 1 <= MAX_Y) {
      if (this.world.getBlock(bx, by + 1, bz) === BlockId.CAVE_VINES) {
        const aboveMeta = this.world.getMeta(bx, by + 1, bz);
        if ((aboveMeta & CAVE_VINE_TIP_BIT) !== 0) {
          this.world.setMeta(bx, by + 1, bz, aboveMeta & ~CAVE_VINE_TIP_BIT);
        }
      }
    }
  }

  /**
   * Authentic Minecraft 1.17 Dripstone Cauldron Filling:
   * - Requires `(x, y, z)` to be a hanging `POINTED_DRIPSTONE` stalactite tip (`meta === 0`).
   * - Traces upward along the contiguous hanging stalactite (max 11 blocks) to its ceiling root
   *   block, then inspects `rootY + 1` for `WATER` or `LAVA` (source block).
   * - Scans downward up to 10 air blocks for a `CAULDRON`:
   *   - Water source (~17.6% per random tick): increments empty/water cauldron `meta` `0 -> 1 -> 2 -> 3`.
   *   - Lava source (~5.9% per random tick): fills an empty cauldron (`meta === 0`) to Lava (`meta = 0x0b`,
   *     bits 2..3 = `2` [lava, light 15], bits 0..1 = `3` [full, Comparator signal 3]).
   * - Notifies Redstone Observers via `onBlockStateChanged(..., 'cauldron_fill')` and emits `onCauldronFilled`.
   */
  public tryDripIntoCauldronAt(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by <= MIN_Y || by >= MAX_Y - 1) return false;

    if (this.world.getBlock(bx, by, bz) !== BlockId.POINTED_DRIPSTONE) {
      return false;
    }
    const tipMeta = this.world.getMeta(bx, by, bz);
    if (isDripstonePointingUp(tipMeta)) return false;
    const thickness = getDripstoneThickness(tipMeta);
    if (thickness !== DripstoneThickness.TIP && thickness !== DripstoneThickness.FRUSTUM) {
      return false;
    }

    // Walk up the hanging stalactite column (up to 11 blocks) to locate its ceiling anchor block
    let rootY = by;
    let steps = 0;
    while (
      steps < 11 &&
      rootY + 1 <= MAX_Y &&
      this.world.getBlock(bx, rootY + 1, bz) === BlockId.POINTED_DRIPSTONE &&
      !isDripstonePointingUp(this.world.getMeta(bx, rootY + 1, bz))
    ) {
      rootY++;
      steps++;
    }

    const ceilingY = rootY + 1;
    const fluidY = ceilingY + 1;
    if (fluidY > MAX_Y) return false;

    // Anchor block must be solid (e.g. Dripstone Block / Stone / Deepslate)
    if (!isSolid(this.world.getBlock(bx, ceilingY, bz))) {
      return false;
    }

    const fluidId = this.world.getBlock(bx, fluidY, bz);
    const isWater = fluidId === BlockId.WATER;
    const isLava = fluidId === BlockId.LAVA && (this.world.getMeta(bx, fluidY, bz) & 0x0f) === 0;
    if (!isWater && !isLava) {
      return false;
    }

    // Authentic 1.17 per-random-tick drip probability: water ~45/256 (17.6%), lava ~15/256 (5.9%)
    const dripChance = isWater ? 45 / 256 : 15 / 256;
    if (rng() >= dripChance) {
      return false;
    }

    // Scan up to 10 blocks directly below the stalactite tip for an unobstructed Cauldron
    for (let dy = 1; dy <= 10; dy++) {
      const cy = by - dy;
      if (cy < MIN_Y) return false;
      const belowId = this.world.getBlock(bx, cy, bz);
      if (belowId === BlockId.AIR) continue;
      if (belowId !== BlockId.CAULDRON) return false;

      const cauldronMeta = this.world.getMeta(bx, cy, bz);
      if (isWater) {
        // Water cauldron uses bits 2..3 === 0 and level in bits 0..1 (0..3)
        if ((cauldronMeta & 0x0c) !== 0) return false;
        const level = cauldronMeta & 0x03;
        if (level >= 3) return false;
        const nextMeta = level + 1;
        if (!this.world.setMeta(bx, cy, bz, nextMeta)) return false;
        this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'cauldron_fill');
        this.callbacks.onCauldronFilled?.([bx, cy, bz], 'water', nextMeta);
        return true;
      }

      // Lava only fills an empty cauldron (`meta === 0`) -> full Lava (`0x08 | 3 = 0x0b`, emits light 15)
      if (cauldronMeta !== 0) return false;
      const lavaMeta = 0x0b;
      if (!this.world.setMeta(bx, cy, bz, lavaMeta)) return false;
      this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'cauldron_fill');
      this.callbacks.onCauldronFilled?.([bx, cy, bz], 'lava', lavaMeta);
      return true;
    }

    return false;
  }

  /**
   * Called immediately after a block at `(x, y, z)` has been broken (`prevBlockId`, `prevMeta`):
   * 1. **Unsupported Cave Vines**: collapses any hanging `CAVE_VINES` chain below `(x, y, z)`,
   *    emitting `GLOW_BERRIES` drops for berried segments, and promotes any remaining
   *    `CAVE_VINES` directly above back into a growing tip.
   * 2. **Unsupported Pointed Dripstone**:
   *    - If a hanging stalactite (`(meta & 1) === 0`) is directly below, collapses the entire
   *      unsupported stalactite column downward, invoking `onSpawnFallingStalactite` (or falling
   *      back to `onSpawnDrop(..., POINTED_DRIPSTONE, 1)`)!
   *    - If a standing stalagmite (`(meta & 1) === 1`) is directly above, collapses the entire
   *      unsupported stalagmite column upward and emits `POINTED_DRIPSTONE` drops!
   *    - Re-syncs any surviving dripstone columns above/below so tips/thicknesses stay exact.
   * 3. **Unsupported Amethyst Buds/Clusters**: pops off any adjacent bud/cluster whose
   *    attachment face pointed directly away from the broken block `(x, y, z)` (mature
   *    `AMETHYST_CLUSTER` emits 4 `AMETHYST_SHARD` drops).
   *
   * @returns Total number of dependent cave blocks collapsed.
   */
  public onBlockBroken(
    x: number,
    y: number,
    z: number,
    prevBlockId: BlockId | number,
    _prevMeta: number = 0,
  ): number {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

    let collapsedTotal = 0;

    // 1. Collapse unsupported hanging Cave Vines below the broken block
    if (by - 1 >= MIN_Y && this.world.getBlock(bx, by - 1, bz) === BlockId.CAVE_VINES) {
      let cy = by - 1;
      while (cy >= MIN_Y && this.world.getBlock(bx, cy, bz) === BlockId.CAVE_VINES) {
        const vineMeta = this.world.getMeta(bx, cy, bz);
        if (this.world.setBlock(bx, cy, bz, BlockId.AIR, 0)) {
          if (isCaveVineBerried(vineMeta)) {
            this.callbacks.onSpawnDrop?.(bx, cy, bz, BlockId.GLOW_BERRIES, 1);
          }
          this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'vine_collapse');
          collapsedTotal++;
        }
        cy--;
      }
    }

    // If a Cave Vine itself was broken, promote the surviving vine segment above into a tip
    if (
      prevBlockId === BlockId.CAVE_VINES &&
      by + 1 <= MAX_Y &&
      this.world.getBlock(bx, by + 1, bz) === BlockId.CAVE_VINES
    ) {
      const aboveMeta = this.world.getMeta(bx, by + 1, bz);
      if ((aboveMeta & CAVE_VINE_TIP_BIT) === 0) {
        this.world.setMeta(bx, by + 1, bz, aboveMeta | CAVE_VINE_TIP_BIT);
      }
    }

    // 2. Collapse unsupported Pointed Dripstone columns (stalactites below & stalagmites above)
    let collapsedDripstone = 0;

    // 2a. Hanging stalactite (`pointingUp === false`) directly below lost its ceiling anchor
    if (
      by - 1 >= MIN_Y &&
      this.world.getBlock(bx, by - 1, bz) === BlockId.POINTED_DRIPSTONE &&
      !isDripstonePointingUp(this.world.getMeta(bx, by - 1, bz))
    ) {
      let cy = by - 1;
      while (
        cy >= MIN_Y &&
        this.world.getBlock(bx, cy, bz) === BlockId.POINTED_DRIPSTONE &&
        !isDripstonePointingUp(this.world.getMeta(bx, cy, bz))
      ) {
        const dripMeta = this.world.getMeta(bx, cy, bz);
        if (this.world.setBlock(bx, cy, bz, BlockId.AIR, 0)) {
          if (this.callbacks.onSpawnFallingStalactite) {
            this.callbacks.onSpawnFallingStalactite(bx, cy, bz, dripMeta);
          } else {
            this.callbacks.onSpawnDrop?.(bx, cy, bz, BlockId.POINTED_DRIPSTONE, 1);
          }
          this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'dripstone_collapse');
          collapsedDripstone++;
          collapsedTotal++;
        }
        cy--;
      }
      // If a floor stalagmite met this collapsed stalactite (`tip_merge`), un-merge its tip cleanly
      if (cy >= MIN_Y && this.world.getBlock(bx, cy, bz) === BlockId.POINTED_DRIPSTONE) {
        this.syncDripstoneColumn(bx, cy, bz);
      }
    }

    // 2b. Standing stalagmite (`pointingUp === true`) directly above lost its floor anchor
    if (
      by + 1 <= MAX_Y &&
      this.world.getBlock(bx, by + 1, bz) === BlockId.POINTED_DRIPSTONE &&
      isDripstonePointingUp(this.world.getMeta(bx, by + 1, bz))
    ) {
      let cy = by + 1;
      while (
        cy <= MAX_Y &&
        this.world.getBlock(bx, cy, bz) === BlockId.POINTED_DRIPSTONE &&
        isDripstonePointingUp(this.world.getMeta(bx, cy, bz))
      ) {
        if (this.world.setBlock(bx, cy, bz, BlockId.AIR, 0)) {
          this.callbacks.onSpawnDrop?.(bx, cy, bz, BlockId.POINTED_DRIPSTONE, 1);
          this.callbacks.onBlockStateChanged?.(bx, cy, bz, 'dripstone_collapse');
          collapsedDripstone++;
          collapsedTotal++;
        }
        cy++;
      }
      // If a ceiling stalactite met this collapsed stalagmite (`tip_merge`), un-merge its tip cleanly
      if (cy <= MAX_Y && this.world.getBlock(bx, cy, bz) === BlockId.POINTED_DRIPSTONE) {
        this.syncDripstoneColumn(bx, cy, bz);
      }
    }

    // Re-sync any remaining anchored dripstone stub adjacent to the break
    this.syncDripstoneColumn(bx, by, bz);

    if (collapsedDripstone > 0) {
      this.callbacks.onDripstoneCollapsed?.([bx, by, bz], collapsedDripstone);
    }

    // 3. Pop off any adjacent Amethyst buds/clusters anchored specifically to `(bx, by, bz)`
    for (let dir = 0; dir < 6; dir++) {
      const nx = bx + DIR6_DX[dir];
      const ny = by + DIR6_DY[dir];
      const nz = bz + DIR6_DZ[dir];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const neighborId = this.world.getBlock(nx, ny, nz);
      if (!isAmethystBudOrCluster(neighborId)) continue;
      const neighborMeta = this.world.getMeta(nx, ny, nz);
      if ((neighborMeta & 0x07) === dir) {
        if (this.world.setBlock(nx, ny, nz, BlockId.AIR, 0)) {
          if (neighborId === BlockId.AMETHYST_CLUSTER) {
            this.callbacks.onSpawnDrop?.(nx, ny, nz, BlockId.AMETHYST_SHARD, 4);
          }
          this.callbacks.onBlockStateChanged?.(nx, ny, nz, 'amethyst_pop');
          collapsedTotal++;
        }
      }
    }

    return collapsedTotal;
  }
}
