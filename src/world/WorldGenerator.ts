/**
 * Deterministic procedural terrain, stratified geology, 1.17 Caves & Cliffs
 * subterranean biomes/structures, ore veins, and neighbor-safe oak tree generator
 * for WebCraft.
 *
 * World vertical bounds: Y in [-64, 63] (128 blocks tall), SEA_LEVEL = 16.
 * Every terrain, cave, aquifer, amethyst geode, dripstone, cave-vine, snow-drift,
 * ore, and tree feature is a pure function of `(seed, wx, wy, wz)`, guaranteeing
 * identical cross-chunk output across Web Workers regardless of chunk load order.
 */

import type { Vec3 } from '../core/types';
import { BlockId } from '../voxel/BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SEA_LEVEL,
} from '../voxel/Chunk';
import {
  clamp,
  hash2D,
  hash2DInt,
  hash3D,
  hash3DInt,
  lerp,
  normalizeSeed,
  SimplexNoise,
  smoothstep,
} from './Noise';

/** Tree cell grid size (blocks). One candidate oak tree per cell guarantees natural spacing. */
const TREE_CELL_SIZE = 7;

/**
 * Amethyst Geode macro-cell span in blocks (`3 × 3` chunks = `48 × 48` blocks).
 * Each macro-cell hosts at most 1 candidate geode (~45% spawn chance), kept safely
 * separated so neighboring geodes never overlap while still straddling chunk borders cleanly.
 */
const GEODE_CELL_CHUNKS = 3;
const GEODE_CELL_SIZE = GEODE_CELL_CHUNKS * CHUNK_SIZE; // 48 blocks
const GEODE_MIN_RADIUS = 5.3;
const GEODE_MAX_RADIUS = 6.5;
const GEODE_CELL_MARGIN = 7; // Keeps center distance >= 14 > 2 * 6.5
const GEODE_MIN_CENTER_Y = -44;
const GEODE_MAX_CENTER_Y = -2;
const GEODE_SEARCH_PAD = 8; // Covers max radius 6.5 + 1-voxel worker skirt

/** Subterranean aquifer flood ceiling: deep cavern pockets at Y <= -34 fill with WATER. */
const AQUIFER_WATER_Y = -34;

/** Deep subterranean lava lake ceiling: non-water caves at Y <= -54 flood with LAVA (always above bedrock floor Y=-64..-61). */
const LAVA_LAKE_Y = -54;

/** Alpine snowline elevation: peaks at surfaceY >= 30 receive SNOW_BLOCK & POWDER_SNOW drifts. */
const SNOW_PEAK_MIN_Y = 30;

/**
 * 6-direction outward vector convention shared across WebCraft:
 * `0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X), 4=Up(+Y), 5=Down(-Y)`.
 */
const DIR6_X = [0, 1, 0, -1, 0, 0] as const;
const DIR6_Y = [0, 0, 0, 0, 1, -1] as const;
const DIR6_Z = [-1, 0, 1, 0, 0, 0] as const;

type TreeSpecies = 'oak' | 'birch' | 'spruce';

interface TreeSpec {
  tx: number;
  tz: number;
  baseY: number;
  trunkHeight: number;
  canopySeed: number;
  species: TreeSpecies;
}

/** Deterministic specification for a single hollow subterranean Amethyst Geode. */
export interface GeodeSpec {
  /** World integer center X, Y, Z. */
  cx: number;
  cy: number;
  cz: number;
  /** Outer Smooth Basalt shell radius (`5.0..6.5`). */
  radius: number;
  /** True when a narrow cracked side breach exposes the glowing amethyst cavity. */
  hasCrack: boolean;
  crackDirX: number;
  crackDirY: number;
  crackDirZ: number;
  /** Deterministic per-geode seed for Budding Amethyst & crystal distribution. */
  seedHash: number;
}

/** Returns true for natural subterranean host rock eligible for karst/lush cave decoration. */
function isNaturalCaveRock(id: BlockId): boolean {
  return (
    id === BlockId.STONE ||
    id === BlockId.DEEPSLATE ||
    id === BlockId.TUFF ||
    id === BlockId.GRANITE ||
    id === BlockId.DIORITE ||
    id === BlockId.ANDESITE ||
    id === BlockId.DIRT ||
    id === BlockId.GRAVEL ||
    id === BlockId.DRIPSTONE_BLOCK
  );
}

/**
 * Computes 1.17 Pointed Dripstone segment thickness (`0..4`) for a vertical column:
 * - `0`: tip (pointed end)
 * - `1`: frustum (immediately behind tip)
 * - `2`: middle (interior shaft segments)
 * - `3`: base (anchor segment touching ceiling/floor when length >= 3)
 * - `4`: tip_merge (pinched hourglass junction where opposing stalactite & stalagmite meet)
 */
function computeDripstoneThickness(
  indexFromAnchor: number,
  length: number,
  isMergedTip: boolean,
): number {
  const distFromTip = length - 1 - indexFromAnchor;
  if (distFromTip === 0) return isMergedTip ? 4 : 0;
  if (distFromTip === 1) return 1;
  if (indexFromAnchor === 0) return 3;
  return 2;
}

/**
 * Deterministic world generator producing Minecraft 1.17 landscapes:
 * rolling meadows, birch groves, spruce taigas, alpine snowy peaks with Powder Snow &
 * frozen Ice ponds, coastal beaches & cactus/sugar-cane edges, stratified stone/deepslate
 * with Tuff/Granite/Diorite/Andesite blobs, full 1.17 ore strata (Coal/Copper/Iron/Gold/
 * Lapis/Redstone/Diamond/Emerald + Deepslate variants), multi-layer Cheese + Spaghetti
 * cave networks with deep Water Aquifers & Lava Lakes, cross-chunk Hollow Amethyst Geodes,
 * Karst Dripstone Caves, and full 1.17 Lush Caves (Moss, Azalea, Dripleaf, Spore Blossom,
 * Glow Lichen, Rooted Dirt & Cave Vines).
 */
export class WorldGenerator {
  public readonly seed: number;
  private readonly seedInt: number;

  // Dedicated independent noise channels to avoid visual correlation between layers
  private readonly continentalNoise: SimplexNoise;
  private readonly detailNoise: SimplexNoise;
  private readonly ridgeNoise: SimplexNoise;
  private readonly biomeNoise: SimplexNoise;
  private readonly tempNoise: SimplexNoise;
  private readonly caveTunnelA: SimplexNoise;
  private readonly caveTunnelB: SimplexNoise;
  private readonly caveCheese: SimplexNoise;
  private readonly cavePillarNoise: SimplexNoise;
  private readonly caveBiomeNoise: SimplexNoise;
  private readonly aquiferNoise: SimplexNoise;
  private readonly snowDriftNoise: SimplexNoise;
  private readonly oreCoalNoise: SimplexNoise;
  private readonly oreIronNoise: SimplexNoise;
  private readonly oreRedstoneNoise: SimplexNoise;
  private readonly oreCopperNoise: SimplexNoise;
  private readonly oreGoldNoise: SimplexNoise;
  private readonly oreDiamondNoise: SimplexNoise;
  private readonly oreLapisNoise: SimplexNoise;
  private readonly oreEmeraldNoise: SimplexNoise;
  private readonly stoneBlobNoise: SimplexNoise;
  private readonly gravelNoise: SimplexNoise;
  private readonly strataNoise: SimplexNoise;

  constructor(seed: number | string) {
    this.seed = typeof seed === 'number' && Number.isFinite(seed) ? (seed | 0) : normalizeSeed(seed);
    this.seedInt = normalizeSeed(this.seed);

    this.continentalNoise = new SimplexNoise(this.seedInt ^ 0x1b873593);
    this.detailNoise      = new SimplexNoise(this.seedInt ^ 0x85ebca6b);
    this.ridgeNoise       = new SimplexNoise(this.seedInt ^ 0xc2b2ae35);
    this.biomeNoise       = new SimplexNoise(this.seedInt ^ 0x27d4eb2d);
    this.tempNoise        = new SimplexNoise(this.seedInt ^ 0x4f1bbcdc);
    this.caveTunnelA      = new SimplexNoise(this.seedInt ^ 0x165667b1);
    this.caveTunnelB      = new SimplexNoise(this.seedInt ^ 0x9e3779b9);
    this.caveCheese       = new SimplexNoise(this.seedInt ^ 0x7f4a7c15);
    this.cavePillarNoise  = new SimplexNoise(this.seedInt ^ 0x4cf5ad43);
    this.caveBiomeNoise   = new SimplexNoise(this.seedInt ^ 0x94d049bb);
    this.aquiferNoise     = new SimplexNoise(this.seedInt ^ 0x2545f491);
    this.snowDriftNoise   = new SimplexNoise(this.seedInt ^ 0x632be59b);
    this.oreCoalNoise     = new SimplexNoise(this.seedInt ^ 0x517cc1b7);
    this.oreIronNoise     = new SimplexNoise(this.seedInt ^ 0x3c6ef372);
    this.oreRedstoneNoise = new SimplexNoise(this.seedInt ^ 0xb504f333);
    this.oreCopperNoise   = new SimplexNoise(this.seedInt ^ 0xe7037ed1);
    this.oreGoldNoise     = new SimplexNoise(this.seedInt ^ 0x91e10da5);
    this.oreDiamondNoise  = new SimplexNoise(this.seedInt ^ 0x2f6e2b1d);
    this.oreLapisNoise    = new SimplexNoise(this.seedInt ^ 0x71374491);
    this.oreEmeraldNoise  = new SimplexNoise(this.seedInt ^ 0x3956c25b);
    this.stoneBlobNoise   = new SimplexNoise(this.seedInt ^ 0x59f111f1);
    this.gravelNoise      = new SimplexNoise(this.seedInt ^ 0xa54ff53a);
    this.strataNoise      = new SimplexNoise(this.seedInt ^ 0x6a09e667);
  }

  /**
   * Computes deterministic terrain surface height (integer Y) at world (wx, wz).
   * Produces plains (~17..24), rolling hills (~26..42), snow-capped mountain ridges (~30..53),
   * coastal beaches (~15..18), and shallow lake basins (~6..15).
   */
  public getSurfaceHeight(wx: number, wz: number): number {
    // Macro landform: decides lakes, plains, and highland plateaus
    const cont = this.continentalNoise.fbm2D(wx * 0.0042, wz * 0.0042, 4, 2.05, 0.5);
    // Medium hills and surface undulations
    const detail = this.detailNoise.fbm2D(wx * 0.017, wz * 0.017, 3, 2.0, 0.48);
    // Ridged factor for scenic hills & cliffs
    const ridge = this.ridgeNoise.ridged2D(wx * 0.0068 + 41.3, wz * 0.0068 - 19.7, 3, 2.0, 0.5);

    // Smooth blend from basins (cont < -0.15) to rolling hills & alpine ridges (cont > 0.15)
    let height: number;
    if (cont < -0.15) {
      // Lake / basin floor (Y ~ 6..16)
      const basinT = smoothstep(-0.7, -0.15, cont);
      height = lerp(6.5, SEA_LEVEL + 0.5, basinT) + detail * 2.4;
    } else {
      // Plains to hills and snowy peaks (Y ~ 16.5..53)
      const highlandT = smoothstep(-0.15, 0.58, cont);
      const baseLand = lerp(SEA_LEVEL + 0.8, 30.0, highlandT);
      const hillBoost = Math.pow(ridge, 1.7) * lerp(4.0, 21.0, highlandT);
      height = baseLand + hillBoost + detail * lerp(2.2, 5.5, highlandT);
    }

    return Math.round(clamp(height, MIN_Y + 8, MAX_Y - 10));
  }

  /**
   * Samples the regional subterranean aquifer field at `(wx, wz)`.
   * Values `> 0` indicate deep underground aquifer basins where caves at `Y <= -34` flood with `WATER`.
   */
  private getAquiferValue(wx: number, wz: number): number {
    return this.aquiferNoise.noise2D(wx * 0.011, wz * 0.011);
  }

  /**
   * Evaluates whether a solid underground/hillside voxel at `(wx, wy, wz)` is carved out
   * by WebCraft's enhanced Phase 4 multi-layer 3D cave network:
   * 1. **Winding Spaghetti Tunnels**: dual-zero-crossing continuous tubes reaching surface openings.
   * 2. **Vaulted Cheese Caves (`Y = -50..-4`)**: broad interconnected subterranean chambers
   *    punctuated by natural vertical stone/deepslate pillars (`cavePillarNoise`) so caverns
   *    feel dramatic and structurally grounded.
   */
  public isCaveAt(
    wx: number,
    wy: number,
    wz: number,
    surfaceY: number,
    precomputedAquifer?: number,
  ): boolean {
    // Preserve bedrock floor and keep ceiling intact above surface
    if (wy <= MIN_Y + 3 || wy > surfaceY) return false;

    // Never drain lakes or carve directly beneath shallow lake beds
    if (surfaceY <= SEA_LEVEL + 1 && wy >= surfaceY - 3) {
      return false;
    }

    // Taper tunnels near the bottom bedrock floor (Y = -60..-54)
    const bottomFade = smoothstep(MIN_Y + 3, MIN_Y + 10, wy);

    // 1. Winding 3D Spaghetti / Noodle Tunnels:
    // Where BOTH independent 3D noise fields cross near zero simultaneously
    // (|n1| < t && |n2| < t), a continuous branching tube is carved through space.
    // Slightly stretched vertically (yScale = 0.036 vs xzScale = 0.024) for walkable passages.
    const tThreshold = lerp(0.118, 0.158, bottomFade);
    const n1 = this.caveTunnelA.fbm3D(wx * 0.024, wy * 0.036, wz * 0.024, 2, 2.0, 0.45);
    if (Math.abs(n1) < tThreshold) {
      const n2 = this.caveTunnelB.fbm3D(
        wx * 0.024 + 137.4,
        wy * 0.036 - 59.2,
        wz * 0.024 + 83.7,
        2,
        2.0,
        0.45,
      );
      if (Math.abs(n2) < tThreshold) {
        // Circular cross-section check gives organic rounded cave arches
        const r2 = n1 * n1 + n2 * n2;
        // Slightly widen tunnels on hillsides so surface cave entrances feel inviting
        const nearSurfaceHill = surfaceY >= SEA_LEVEL + 4 && wy >= surfaceY - 8;
        const effectiveT = nearSurfaceHill ? tThreshold * 1.14 : tThreshold;
        if (r2 < effectiveT * effectiveT) {
          return true;
        }
      }
    }

    // 2. Enhanced Vaulted Cheese Caves (dominant in Y = -50..-4, tapering up to dry hills):
    // Broad vaulted chambers with natural vertical stone/deepslate support pillars.
    if (wy >= -58 && wy <= surfaceY) {
      const cheese = this.caveCheese.fbm3D(wx * 0.0175, wy * 0.027, wz * 0.0175, 2, 2.0, 0.5);

      let cheeseThreshold: number;
      if (wy >= -50 && wy <= -4) {
        // Prime vaulted chamber band: lower threshold opens grand caverns
        const bandCenter = 1.0 - Math.abs((wy + 27) / 23); // peaks near Y = -27
        cheeseThreshold = lerp(0.43, 0.35, clamp(bandCenter, 0, 1));
      } else if (wy < -50) {
        // Taper smoothly toward bedrock floor
        cheeseThreshold = lerp(0.55, 0.43, smoothstep(-58, -50, wy));
      } else if (wy < 6) {
        // Transition from deep chambers to shallow upper caves
        cheeseThreshold = lerp(0.43, 0.46, smoothstep(-4, 6, wy));
      } else {
        // Near surface: only carve dramatic cavern mouths on dry hills (never flat beaches)
        const surfaceT = smoothstep(6, Math.max(14, surfaceY), wy);
        cheeseThreshold = lerp(0.46, 0.58, surfaceT);
      }

      // Gently pinch deep caverns right along the aquifer boundary (|aquifer| < 0.065)
      // so flooded deep cave pools nestle cleanly inside natural stone basins without vertical water walls
      if (wy <= AQUIFER_WATER_Y + 2) {
        const aq = precomputedAquifer ?? this.getAquiferValue(wx, wz);
        const absAq = Math.abs(aq);
        if (absAq < 0.065) {
          cheeseThreshold += (1.0 - absAq / 0.065) * 0.11;
        }
      }

      if (cheese > cheeseThreshold) {
        // Inside vaulted Cheese Caves (Y = -50..-4), carve out vertical rock pillars so
        // grand chambers have dramatic natural stone/deepslate columns supporting the ceiling.
        if (wy >= -50 && wy <= -4) {
          const pillar = this.cavePillarNoise.noise3D(wx * 0.072, wy * 0.014, wz * 0.072);
          // Slightly thinner in the dead-center of massive voids, wider near vault edges
          const pillarCutoff = cheese > cheeseThreshold + 0.22 ? 0.72 : 0.64;
          if (pillar > pillarCutoff) {
            return false;
          }
        }
        return true;
      }
    }

    return false;
  }

  // =========================================================================
  // Deterministic Cross-Chunk Hollow Amethyst Geodes (3×3 Chunk Macro-Cells)
  // =========================================================================

  /**
   * Returns the deterministic `GeodeSpec` for macro-cell `(mgx, mgz)` (each cell is
   * `48 × 48` blocks = `3 × 3` chunks), or `null` (~55% empty, ~45% geode spawn chance).
   *
   * Because every geode's center, radius, crack orientation, and shell pattern depend
   * solely on `(seed, mgx, mgz)`, chunks touching the same geode compute byte-identical
   * concentric shells and inward-facing buds across every chunk boundary.
   */
  public getGeodeForMacroCell(mgx: number, mgz: number): GeodeSpec | null {
    // ~48% spawn chance per 3×3 chunk macro-cell
    if (hash2D(this.seedInt ^ 0x7a2b4c5d, mgx, mgz) >= 0.48) {
      return null;
    }

    const span = GEODE_CELL_SIZE - GEODE_CELL_MARGIN * 2; // 34 blocks (offsets 7..40)
    const hX = hash2DInt(this.seedInt ^ 0x31415926, mgx, mgz);
    const hZ = hash2DInt(this.seedInt ^ 0x27182818, mgx, mgz);
    const hY = hash2DInt(this.seedInt ^ 0x16180339, mgx, mgz);
    const hR = hash2D(this.seedInt ^ 0x57721566, mgx, mgz);

    // Offsets in [7..40] freely straddle internal chunk borders (16 and 32) while keeping
    // neighboring macro-cells' geodes at least 14 blocks apart (> 2 * 6.5).
    const cx = mgx * GEODE_CELL_SIZE + GEODE_CELL_MARGIN + (hX % span);
    const cz = mgz * GEODE_CELL_SIZE + GEODE_CELL_MARGIN + (hZ % span);
    const radius = lerp(GEODE_MIN_RADIUS, GEODE_MAX_RADIUS, hR);

    // Keep the entire outer shell strictly underground below lakes & surface terrain
    const surfaceY = this.getSurfaceHeight(cx, cz);
    const maxAllowedY = Math.min(GEODE_MAX_CENTER_Y, Math.floor(surfaceY - radius - 3));
    const clampedMaxY = Math.max(GEODE_MIN_CENTER_Y, maxAllowedY);
    const ySpan = clampedMaxY - GEODE_MIN_CENTER_Y + 1;
    const cy = GEODE_MIN_CENTER_Y + (hY % ySpan);

    // Optional cracked side window (~72% of geodes) letting cave explorers glimpse glowing crystals
    const hasCrack = hash2D(this.seedInt ^ 0x89abcdef, mgx, mgz) < 0.72;
    const crackAngle = hash2D(this.seedInt ^ 0x13579bdf, mgx, mgz) * Math.PI * 2;
    // Slightly upward-tilted side crack avoids breaching bedrock or collecting aquifer water below
    const rawDy = 0.14 + hash2D(this.seedInt ^ 0x2468ace0, mgx, mgz) * 0.28;
    const rawDx = Math.cos(crackAngle);
    const rawDz = Math.sin(crackAngle);
    const invLen = 1.0 / Math.hypot(rawDx, rawDy, rawDz);

    return {
      cx,
      cy,
      cz,
      radius,
      hasCrack,
      crackDirX: rawDx * invLen,
      crackDirY: rawDy * invLen,
      crackDirZ: rawDz * invLen,
      seedHash: hash2DInt(this.seedInt ^ 0xdeadc0de, mgx, mgz),
    };
  }

  /**
   * Collects all deterministic Amethyst Geodes whose outer shell (plus 1-voxel skirt)
   * can intersect chunk `(chunkCx, chunkCz)`. Checks at most `2 × 2 = 4` macro-cells.
   */
  public getGeodesNearChunk(chunkCx: number, chunkCz: number): GeodeSpec[] {
    const baseX = chunkCx * CHUNK_SIZE;
    const baseZ = chunkCz * CHUNK_SIZE;
    const minMgx = Math.floor((baseX - GEODE_SEARCH_PAD) / GEODE_CELL_SIZE);
    const maxMgx = Math.floor((baseX + CHUNK_SIZE - 1 + GEODE_SEARCH_PAD) / GEODE_CELL_SIZE);
    const minMgz = Math.floor((baseZ - GEODE_SEARCH_PAD) / GEODE_CELL_SIZE);
    const maxMgz = Math.floor((baseZ + CHUNK_SIZE - 1 + GEODE_SEARCH_PAD) / GEODE_CELL_SIZE);

    const geodes: GeodeSpec[] = [];
    for (let mgz = minMgz; mgz <= maxMgz; mgz++) {
      for (let mgx = minMgx; mgx <= maxMgx; mgx++) {
        const g = this.getGeodeForMacroCell(mgx, mgz);
        if (g === null) continue;
        // Tight AABB intersection test against chunk + 1-voxel border skirt
        const rPad = g.radius + 1.5;
        if (
          g.cx + rPad >= baseX - 1 &&
          g.cx - rPad <= baseX + CHUNK_SIZE &&
          g.cz + rPad >= baseZ - 1 &&
          g.cz - rPad <= baseZ + CHUNK_SIZE
        ) {
          geodes.push(g);
        }
      }
    }
    return geodes;
  }

  /**
   * Evaluates a single voxel `(wx, wy, wz)` against `geode`'s concentric shell equations:
   * - Outer shell (`r - 1.0 .. r`): `SMOOTH_BASALT`
   * - Middle shell (`r - 2.0 .. r - 1.0`): `CALCITE`
   * - Inner shell (`r - 3.0 .. r - 2.0`): `AMETHYST_BLOCK` (~85%) & `BUDDING_AMETHYST` (~15%)
   * - Hollow interior (`< r - 3.0`): `AIR`
   * - Optional cracked side opening breaches the shell to `AIR`.
   *
   * Returns `-1` when `(wx, wy, wz)` lies strictly outside `geode`.
   */
  private evaluateGeodeShell(geode: GeodeSpec, wx: number, wy: number, wz: number): BlockId | -1 {
    const dx = wx - geode.cx;
    const dy = wy - geode.cy;
    const dz = wz - geode.cz;
    const r = geode.radius;

    if (Math.abs(dx) > r || Math.abs(dy) > r || Math.abs(dz) > r) {
      return -1;
    }

    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > r * r) {
      return -1;
    }

    const dist = Math.sqrt(distSq);

    // Optional narrow cracked breach exposing the amethyst interior to caves
    if (geode.hasCrack && dist >= r - 3.0 && wy > MIN_Y + 3) {
      const dot = (dx * geode.crackDirX + dy * geode.crackDirY + dz * geode.crackDirZ) / Math.max(dist, 0.001);
      if (dot > 0.895) {
        return BlockId.AIR;
      }
    }

    if (dist >= r - 1.0) {
      return BlockId.SMOOTH_BASALT;
    }
    if (dist >= r - 2.0) {
      return BlockId.CALCITE;
    }
    if (dist >= r - 3.0) {
      return hash3D(geode.seedHash ^ 0x3b719c2d, wx, wy, wz) < 0.15
        ? BlockId.BUDDING_AMETHYST
        : BlockId.AMETHYST_BLOCK;
    }
    return BlockId.AIR;
  }

  /**
   * Point query checking if `(wx, wy, wz)` lies inside any deterministic Amethyst Geode
   * shell or hollow cavity. Used by `getTerrainBlockAt` (including Web Worker 1-voxel skirts)
   * so cross-chunk geodes never produce culled walls or seams.
   */
  private sampleGeodeBlockAt(wx: number, wy: number, wz: number): BlockId | -1 {
    if (wy < GEODE_MIN_CENTER_Y - 7 || wy > GEODE_MAX_CENTER_Y + 7) {
      return -1;
    }
    const mgx = Math.floor(wx / GEODE_CELL_SIZE);
    const mgz = Math.floor(wz / GEODE_CELL_SIZE);
    const g = this.getGeodeForMacroCell(mgx, mgz);
    if (g === null) return -1;
    return this.evaluateGeodeShell(g, wx, wy, wz);
  }

  /**
   * Computes the base terrain/geology BlockId at `(wx, wy, wz)` BEFORE surface trees,
   * inward geode crystals, dripstone spikes, and hanging cave vines.
   *
   * Includes:
   * - Bedrock floor, lakes/beaches, High Peaks `SNOW_BLOCK` & `POWDER_SNOW` drifts (`surfaceY >= 30`),
   * - Multi-layer Cheese + Spaghetti caves with pillars,
   * - Deep Underground Aquifers (`WATER` at `Y <= -34` in aquifer regions),
   * - Cross-chunk Hollow Amethyst Geode shells & cavities,
   * - Stratified Stone/Deepslate and Coal/Copper/Iron/Redstone/Gravel veins.
   */
  public getTerrainBlockAt(
    wx: number,
    wy: number,
    wz: number,
    precomputedSurfaceY?: number,
    precomputedStrata?: number,
    precomputedRockyPeak?: boolean,
    precomputedAquifer?: number,
    precomputedSnowDrift?: number,
    chunkGeodes?: readonly GeodeSpec[],
    precomputedTemp?: number,
  ): BlockId {
    if (wy < MIN_Y || wy > MAX_Y) return BlockId.AIR;

    // Bedrock base layer: 100% solid at Y=-64 (NEVER carved), jagged at Y=-63..-62
    if (wy === MIN_Y) return BlockId.BEDROCK;
    if (wy === MIN_Y + 1 && hash3D(this.seedInt ^ 0x11, wx, wy, wz) < 0.68) return BlockId.BEDROCK;
    if (wy === MIN_Y + 2 && hash3D(this.seedInt ^ 0x22, wx, wy, wz) < 0.30) return BlockId.BEDROCK;

    // Check deterministic Amethyst Geode shell/cavity (takes priority over rock, caves & aquifers
    // so geodes remain crisp hollow basalt-calcite-amethyst spheres even across chunk borders!)
    if (wy >= GEODE_MIN_CENTER_Y - 7 && wy <= GEODE_MAX_CENTER_Y + 7) {
      if (chunkGeodes !== undefined) {
        for (let i = 0; i < chunkGeodes.length; i++) {
          const gb = this.evaluateGeodeShell(chunkGeodes[i], wx, wy, wz);
          if (gb !== -1) return gb;
        }
      } else {
        const gb = this.sampleGeodeBlockAt(wx, wy, wz);
        if (gb !== -1) return gb;
      }
    }

    const surfaceY = precomputedSurfaceY ?? this.getSurfaceHeight(wx, wz);

    // Above terrain surface: fill shallow basins with water up to SEA_LEVEL (freezing top layer to ICE in cold regions)
    if (wy > surfaceY) {
      if (wy <= SEA_LEVEL) {
        if (wy === SEA_LEVEL) {
          const temp = precomputedTemp ?? this.tempNoise.noise2D(wx * 0.0045, wz * 0.0045);
          if (temp < -0.22) {
            return BlockId.ICE;
          }
        }
        return BlockId.WATER;
      }
      return BlockId.AIR;
    }

    const aquiferVal = precomputedAquifer ?? this.getAquiferValue(wx, wz);

    // Carve interconnected 3D caves:
    // - Deep flooded aquifer regions (Y <= -34, aquiferVal > 0) fill with WATER
    // - Deep dry caverns (Y <= -54, wy >= MIN_Y + 4) fill with glowing LAVA lakes!
    if (this.isCaveAt(wx, wy, wz, surfaceY, aquiferVal)) {
      if (wy <= AQUIFER_WATER_Y && aquiferVal > 0.0) {
        return BlockId.WATER;
      }
      if (wy <= LAVA_LAKE_Y && wy > MIN_Y + 3) {
        return BlockId.LAVA;
      }
      return BlockId.AIR;
    }

    const depth = surfaceY - wy;

    // Surface & shallow sub-surface strata
    if (surfaceY <= SEA_LEVEL + 1) {
      // Coastal beach & shallow lake bed (with natural underwater CLAY & GRAVEL lenses)
      if (depth <= 2) {
        if (surfaceY <= SEA_LEVEL - 2 && depth === 0) {
          const clayVal = this.gravelNoise.noise2D(wx * 0.095 + 31.2, wz * 0.095 - 17.6);
          if (clayVal > 0.42) {
            return BlockId.CLAY;
          }
        }
        if (surfaceY <= SEA_LEVEL - 4 && this.gravelNoise.noise2D(wx * 0.08, wz * 0.08) > 0.25) {
          return BlockId.GRAVEL;
        }
        return BlockId.SAND;
      }
      if (depth === 3) {
        return BlockId.DIRT;
      }
    } else if (surfaceY >= SNOW_PEAK_MIN_Y) {
      // High Peaks Snow & Powder Snow drifts (surfaceY >= 30)
      const cragRock =
        precomputedRockyPeak ??
        (surfaceY >= 44 && this.strataNoise.noise2D(wx * 0.07, wz * 0.07) > 0.26);
      if (!cragRock) {
        const snowDrift =
          precomputedSnowDrift ?? this.snowDriftNoise.noise2D(wx * 0.085, wz * 0.085);
        // Natural pockets of Powder Snow (1..2 blocks deep) on alpine slopes & windblown drifts
        if (snowDrift > 0.34) {
          const powderDepth = snowDrift > 0.50 ? 2 : 1;
          if (depth < powderDepth) {
            return BlockId.POWDER_SNOW;
          }
          if (depth === powderDepth) {
            return BlockId.SNOW_BLOCK;
          }
        } else {
          // Crisp alpine Snow Block cap (1..2 blocks thick on higher summits)
          const snowCap = surfaceY >= 36 ? 2 : 1;
          if (depth < snowCap) {
            return BlockId.SNOW_BLOCK;
          }
        }
        if (depth <= 3) {
          return BlockId.DIRT;
        }
      }
    } else {
      // Temperate rolling hills & grassy meadows
      if (depth === 0) {
        return BlockId.GRASS;
      }
      if (depth <= 3) {
        return BlockId.DIRT;
      }
    }

    // Stratified deep geology: DEEPSLATE below Y=0 with noisy transition across Y=-4..4
    const strataBase =
      precomputedStrata ?? this.strataNoise.noise2D(wx * 0.085, wz * 0.085) * 2.8;
    const transitionY = strataBase + (hash3D(this.seedInt ^ 0x33, wx, wy, wz) - 0.5) * 3.0;
    const isDeepslate = wy < transitionY;

    // =========================================================================
    // Full Minecraft 1.17 Underground Ore Strata (Stone & Deepslate Variants)
    // =========================================================================

    // 1. Emerald Ore (rare gems in highland mountains: surfaceY >= 28, Y = -24..48)
    if (surfaceY >= 28 && wy >= -24 && wy <= 48 && wy <= surfaceY - 3) {
      const emerald = this.oreEmeraldNoise.noise3D(wx * 0.22 + 19.3, wy * 0.22 - 7.1, wz * 0.22 + 43.9);
      if (emerald > 0.915) {
        return isDeepslate ? BlockId.DEEPSLATE_EMERALD_ORE : BlockId.EMERALD_ORE;
      }
    }

    // 2. Diamond Ore (deepslate + rare lower-stone strata: Y = -60..15, peaking Y = -58..-36)
    if (wy >= -60 && wy <= 15 && wy <= surfaceY - 3) {
      const diamond = this.oreDiamondNoise.noise3D(wx * 0.18 - 83.1, wy * 0.18 + 29.7, wz * 0.18 - 41.3);
      const diamondThresh = wy <= -36 ? 0.905 : wy < 0 ? 0.93 : 0.945;
      if (diamond > diamondThresh) {
        return isDeepslate ? BlockId.DEEPSLATE_DIAMOND_ORE : BlockId.DIAMOND_ORE;
      }
    }

    // 3. Coal Ore (upper stone & hillside caves: Y = -16..surfaceY-3)
    if (wy >= -16 && wy <= surfaceY - 3) {
      const coal = this.oreCoalNoise.noise3D(wx * 0.135, wy * 0.135, wz * 0.135);
      if (coal > 0.69) {
        return isDeepslate ? BlockId.DEEPSLATE_COAL_ORE : BlockId.COAL_ORE;
      }
    }

    // 4. Copper Ore (1.17 abundant veins in upper stone Y=0..54 peaking Y=16..46, & deepslate Y=-48..-1)
    if (wy >= -48 && wy <= 54 && wy <= surfaceY - 2) {
      const copper = this.oreCopperNoise.noise3D(
        wx * 0.11 + 29.4,
        wy * 0.11 - 51.8,
        wz * 0.11 + 13.7,
      );
      const copperThreshold =
        wy >= 16 && wy <= 46 ? 0.635 : wy >= 0 ? 0.68 : 0.70;
      if (copper > copperThreshold) {
        return isDeepslate ? BlockId.DEEPSLATE_COPPER_ORE : BlockId.COPPER_ORE;
      }
    }

    // 5. Iron Ore (spans stone & deepslate cave strata: Y = -56..40)
    if (wy >= -56 && wy <= 40 && wy <= surfaceY - 3) {
      const iron = this.oreIronNoise.noise3D(wx * 0.155 + 71.2, wy * 0.155, wz * 0.155 - 39.8);
      if (iron > 0.72) {
        return isDeepslate ? BlockId.DEEPSLATE_IRON_ORE : BlockId.IRON_ORE;
      }
    }

    // 6. Gold Ore (deep stone & deepslate: Y = -58..12, peaking Y = -40..-10)
    if (wy >= -58 && wy <= 12) {
      const gold = this.oreGoldNoise.noise3D(wx * 0.165 + 47.6, wy * 0.165 - 63.2, wz * 0.165 + 11.4);
      const goldThresh = wy >= -40 && wy <= -10 ? 0.86 : 0.885;
      if (gold > goldThresh) {
        return isDeepslate ? BlockId.DEEPSLATE_GOLD_ORE : BlockId.GOLD_ORE;
      }
    }

    // 7. Lapis Lazuli Ore (mid-deep strata: Y = -48..12, peaking Y = -24..4)
    if (wy >= -48 && wy <= 12) {
      const lapis = this.oreLapisNoise.noise3D(wx * 0.16 - 21.8, wy * 0.16 + 44.5, wz * 0.16 - 79.2);
      const lapisThresh = wy >= -24 && wy <= 4 ? 0.865 : 0.89;
      if (lapis > lapisThresh) {
        return isDeepslate ? BlockId.DEEPSLATE_LAPIS_ORE : BlockId.LAPIS_ORE;
      }
    }

    // 8. Redstone Ore (deep stone Y=0..12 & deepslate Y=-58..-1)
    if (wy >= -58 && wy <= 12) {
      const redstone = this.oreRedstoneNoise.noise3D(
        wx * 0.165 - 43.7,
        wy * 0.165 + 17.3,
        wz * 0.165 + 61.9,
      );
      if (redstone > 0.74) {
        return isDeepslate ? BlockId.DEEPSLATE_REDSTONE_ORE : BlockId.REDSTONE_ORE;
      }
    }

    // 9. Gravel lenses (+ Andesite pockets on opposite lobe of the same noise channel for speed)
    if (wy >= -36 && wy <= surfaceY - 4) {
      const grav = this.gravelNoise.noise3D(wx * 0.095 - 19.4, wy * 0.12, wz * 0.095 + 53.1);
      if (grav > 0.73) {
        return BlockId.GRAVEL;
      }
      if (!isDeepslate && wy >= 0 && grav < -0.66) {
        return BlockId.ANDESITE;
      }
    }

    // 10. 1.17 Stone & Deepslate Geological Blobs (TUFF in Deepslate; GRANITE/DIORITE in Stone)
    if (isDeepslate) {
      if (wy >= -58 && wy <= 2) {
        const tuff = this.stoneBlobNoise.noise3D(wx * 0.075, wy * 0.09, wz * 0.075);
        if (tuff > 0.62) {
          return BlockId.TUFF;
        }
      }
      return BlockId.DEEPSLATE;
    }

    if (wy >= 0 && wy <= surfaceY - 3) {
      const blob = this.stoneBlobNoise.noise3D(wx * 0.068, wy * 0.085, wz * 0.068);
      if (blob > 0.64) {
        return BlockId.GRANITE;
      }
      if (blob < -0.64) {
        return BlockId.DIORITE;
      }
    }

    return BlockId.STONE;
  }

  /**
   * Determines whether jittered tree grid cell `(gx, gz)` hosts a deterministic
   * Oak, Birch, or Spruce tree, and returns its exact trunk/canopy specification if valid.
   *
   * Because tree placement depends ONLY on `(seed, gx, gz)` and deterministic terrain/cave
   * queries, adjacent chunks compute identical overlapping canopies with zero border seams.
   */
  private getTreeForCell(gx: number, gz: number): TreeSpec | null {
    const h0 = hash2DInt(this.seedInt ^ 0x5f3759df, gx, gz);
    const h1 = hash2DInt(this.seedInt ^ 0x243f6a88, gx, gz);

    // Keep trunks at least 1 block inside the 7×7 cell so adjacent canopies don't fuse into walls
    const tx = gx * TREE_CELL_SIZE + 1 + (h0 % (TREE_CELL_SIZE - 2));
    const tz = gz * TREE_CELL_SIZE + 1 + (h1 % (TREE_CELL_SIZE - 2));

    // Modulate forest density organically (mix of open meadows and wooded groves)
    const forestDensity = this.biomeNoise.noise2D(tx * 0.012, tz * 0.012);
    const spawnChance = lerp(0.12, 0.58, smoothstep(-0.35, 0.45, forestDensity));
    if (hash2D(this.seedInt ^ 0x99887766, tx, tz) > spawnChance) {
      return null;
    }

    const surfaceY = this.getSurfaceHeight(tx, tz);
    // Trees grow on dry grassy elevations below the alpine snowline (surfaceY < 30)
    if (surfaceY < SEA_LEVEL + 2 || surfaceY >= SNOW_PEAK_MIN_Y) {
      return null;
    }

    // Do not float a tree over a surface cave opening
    if (
      this.isCaveAt(tx, surfaceY, tz, surfaceY) ||
      this.isCaveAt(tx, surfaceY - 1, tz, surfaceY)
    ) {
      return null;
    }

    // Regional biome species selection: Spruce in cool taigas/highlands, Birch in bright groves, Oak elsewhere
    const temp = this.tempNoise.noise2D(tx * 0.0045, tz * 0.0045);
    const speciesRoll = hash2D(this.seedInt ^ 0x7c9d2e41, tx, tz);
    let species: TreeSpecies;
    if (temp < -0.16 || surfaceY >= 25) {
      species = speciesRoll < 0.82 ? 'spruce' : 'oak';
    } else if (temp > 0.18 && forestDensity > -0.05) {
      species = speciesRoll < 0.72 ? 'birch' : 'oak';
    } else {
      species = speciesRoll < 0.18 ? 'birch' : 'oak';
    }

    const hRand = hash2DInt(this.seedInt ^ 0x41c64e6d, tx, tz);
    const trunkHeight =
      species === 'spruce'
        ? 6 + (hRand % 3) // 6..8 tall alpine conifers
        : species === 'birch'
          ? 5 + (hRand % 3) // 5..7 slender birches
          : 4 + (hRand % 3); // 4..6 classic oaks

    if (surfaceY + trunkHeight + 3 > MAX_Y) {
      return null;
    }

    return {
      tx,
      tz,
      baseY: surfaceY + 1,
      trunkHeight,
      canopySeed: hash2DInt(this.seedInt ^ 0x1337beef, tx, tz),
      species,
    };
  }

  /**
   * Populates a Chunk (`16 × 128 × 16`) with deterministic Minecraft 1.17 terrain,
   * alpine snow/powder-snow & frozen ponds, deep Water Aquifers & Lava Lakes,
   * full 1.17 ores & stone strata, cross-chunk hollow Amethyst Geodes, Karst Dripstone Caves,
   * full Lush Caves, Oak/Birch/Spruce forests, and surface flora.
   *
   * Marks `chunk.generated = true` and leaves `chunk.dirtySave = false`.
   */
  public generateChunk(chunk: Chunk): void {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;

    // 1. Precompute 16×16 surface heightmap, temperature map, and intersecting Amethyst Geodes
    const heights = new Int16Array(CHUNK_SIZE * CHUNK_SIZE);
    const temps = new Float32Array(CHUNK_SIZE * CHUNK_SIZE);
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = (lz << 4) | lx;
        const wx = baseX + lx;
        heights[idx] = this.getSurfaceHeight(wx, wz);
        temps[idx] = this.tempNoise.noise2D(wx * 0.0045, wz * 0.0045);
      }
    }
    const chunkGeodes = this.getGeodesNearChunk(chunk.cx, chunk.cz);

    // 2. Fill terrain, snow peaks, geology, water/ice, caves, aquifers/lava & geode shells
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = (lz << 4) | lx;
        const wx = baseX + lx;
        const surfaceY = heights[idx];
        const temp = temps[idx];
        const topY = surfaceY > SEA_LEVEL ? surfaceY : SEA_LEVEL;
        const strataBase = this.strataNoise.noise2D(wx * 0.085, wz * 0.085) * 2.8;
        const rockyPeak = surfaceY >= 44 && this.strataNoise.noise2D(wx * 0.07, wz * 0.07) > 0.26;
        const aquiferVal = this.getAquiferValue(wx, wz);
        const snowDrift =
          surfaceY >= SNOW_PEAK_MIN_Y
            ? this.snowDriftNoise.noise2D(wx * 0.085, wz * 0.085)
            : -1;

        for (let wy = MIN_Y; wy <= topY; wy++) {
          const block = this.getTerrainBlockAt(
            wx,
            wy,
            wz,
            surfaceY,
            strataBase,
            rockyPeak,
            aquiferVal,
            snowDrift,
            chunkGeodes,
            temp,
          );
          if (block !== BlockId.AIR) {
            chunk.setBlock(lx, wy, lz, block, 0, false);
          }
        }
      }
    }

    // 2b. Seal any deep LAVA block orthogonally touching WATER into natural OBSIDIAN
    //     (including across chunk edges!) so zero unmixed lava/water contact walls spawn.
    this.sealLavaWaterContacts(chunk, baseX, baseZ, chunkGeodes);

    // 3. Place inward-facing Amethyst Buds & Clusters inside each hollow geode cavity
    for (let i = 0; i < chunkGeodes.length; i++) {
      this.stampGeodeCrystalsIntoChunk(chunk, baseX, baseZ, chunkGeodes[i]);
    }

    // 4. Decorate subterranean cave biomes (Karst Dripstone Caves, Full 1.17 Lush Caves & Glow Lichen)
    this.decorateSubterraneanBiomes(chunk, baseX, baseZ, heights);

    // 5. Stamp deterministic Oak/Birch/Spruce trees from all cells whose canopy (radius 2) can touch this chunk
    const minGx = Math.floor((baseX - 2) / TREE_CELL_SIZE);
    const maxGx = Math.floor((baseX + CHUNK_SIZE + 1) / TREE_CELL_SIZE);
    const minGz = Math.floor((baseZ - 2) / TREE_CELL_SIZE);
    const maxGz = Math.floor((baseZ + CHUNK_SIZE + 1) / TREE_CELL_SIZE);

    for (let gz = minGz; gz <= maxGz; gz++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const tree = this.getTreeForCell(gx, gz);
        if (tree === null) continue;
        this.stampTreeIntoChunk(chunk, baseX, baseZ, tree);
      }
    }

    // 6. Decorate surface flora (Tall Grass, Flowers, Sugar Cane, Cactus & Pumpkin patches)
    this.decorateSurfaceFlora(chunk, baseX, baseZ, heights, temps);

    chunk.generated = true;
    chunk.dirtySave = false;
  }

  /**
   * Scans deep lava strata (`MIN_Y + 4 .. LAVA_LAKE_Y`) and converts any `LAVA` cell
   * orthogonally adjacent to `WATER` (within this chunk or across chunk borders) into
   * `OBSIDIAN`, ensuring zero static unmixed water-touching-lava walls spawn.
   */
  private sealLavaWaterContacts(
    chunk: Chunk,
    baseX: number,
    baseZ: number,
    chunkGeodes: readonly GeodeSpec[],
  ): void {
    const minY = MIN_Y + 4;
    const maxY = LAVA_LAKE_Y;

    for (let wy = minY; wy <= maxY; wy++) {
      for (let lz = 0; lz < CHUNK_SIZE; lz++) {
        const wz = baseZ + lz;
        for (let lx = 0; lx < CHUNK_SIZE; lx++) {
          if (chunk.getBlock(lx, wy, lz) !== BlockId.LAVA) continue;
          const wx = baseX + lx;

          let touchesWater = false;
          for (let d = 0; d < 6; d++) {
            const nlx = lx + DIR6_X[d];
            const nwy = wy + DIR6_Y[d];
            const nlz = lz + DIR6_Z[d];
            if (nwy < MIN_Y || nwy > MAX_Y) continue;

            let neighborId: BlockId;
            if (nlx >= 0 && nlx < CHUNK_SIZE && nlz >= 0 && nlz < CHUNK_SIZE) {
              neighborId = chunk.getBlock(nlx, nwy, nlz);
            } else {
              neighborId = this.getTerrainBlockAt(
                wx + DIR6_X[d],
                nwy,
                wz + DIR6_Z[d],
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                chunkGeodes,
              );
            }
            if (neighborId === BlockId.WATER) {
              touchesWater = true;
              break;
            }
          }

          if (touchesWater) {
            chunk.setBlock(lx, wy, lz, BlockId.OBSIDIAN, 0, false);
          }
        }
      }
    }
  }

  /**
   * Populates inward-facing `SMALL/MEDIUM/LARGE_AMETHYST_BUD` and `AMETHYST_CLUSTER`
   * blocks on the inner cavity surfaces of `BUDDING_AMETHYST` (`meta = dir6`).
   *
   * Evaluates neighbor `BUDDING_AMETHYST` via the pure mathematical geode equation so
   * buds growing from a `BUDDING_AMETHYST` sitting in an adjacent chunk are placed cleanly.
   */
  private stampGeodeCrystalsIntoChunk(
    chunk: Chunk,
    baseX: number,
    baseZ: number,
    geode: GeodeSpec,
  ): void {
    const innerR = geode.radius - 3.0;
    if (innerR <= 0.5) return;

    const innerRSq = innerR * innerR;
    const minLx = Math.max(0, Math.floor(geode.cx - innerR) - baseX);
    const maxLx = Math.min(CHUNK_SIZE - 1, Math.ceil(geode.cx + innerR) - baseX);
    const minLz = Math.max(0, Math.floor(geode.cz - innerR) - baseZ);
    const maxLz = Math.min(CHUNK_SIZE - 1, Math.ceil(geode.cz + innerR) - baseZ);
    const minWy = Math.max(MIN_Y + 3, Math.floor(geode.cy - innerR));
    const maxWy = Math.min(MAX_Y - 1, Math.ceil(geode.cy + innerR));

    for (let wy = minWy; wy <= maxWy; wy++) {
      const dy = wy - geode.cy;
      for (let lz = minLz; lz <= maxLz; lz++) {
        const wz = baseZ + lz;
        const dz = wz - geode.cz;
        for (let lx = minLx; lx <= maxLx; lx++) {
          const wx = baseX + lx;
          const dx = wx - geode.cx;
          if (dx * dx + dy * dy + dz * dz >= innerRSq) continue;
          if (chunk.getBlock(lx, wy, lz) !== BlockId.AIR) continue;

          // Inspect 6 cardinal neighbors: if a neighbor at (wx - dirVec) is BUDDING_AMETHYST,
          // then a crystal here grows outward along `dir6` into the hollow interior!
          let bestDir = -1;
          let bestInwardScore = -Infinity;
          for (let d = 0; d < 6; d++) {
            const sx = wx - DIR6_X[d];
            const sy = wy - DIR6_Y[d];
            const sz = wz - DIR6_Z[d];
            if (this.evaluateGeodeShell(geode, sx, sy, sz) === BlockId.BUDDING_AMETHYST) {
              // Prefer the face pointing most directly toward the geode center
              const score = DIR6_X[d] * -dx + DIR6_Y[d] * -dy + DIR6_Z[d] * -dz;
              if (score > bestInwardScore) {
                bestInwardScore = score;
                bestDir = d;
              }
            }
          }

          if (bestDir < 0) continue;

          // ~82% of interior budding faces carry a natural bud/cluster, leaving room for live growth
          if (hash3D(geode.seedHash ^ 0x51a7e9b3, wx, wy, wz) >= 0.82) continue;

          const stageRoll = hash3D(geode.seedHash ^ 0x6c42d81f, wx, wy, wz);
          let crystalId: BlockId;
          if (stageRoll < 0.36) {
            crystalId = BlockId.AMETHYST_CLUSTER;
          } else if (stageRoll < 0.62) {
            crystalId = BlockId.LARGE_AMETHYST_BUD;
          } else if (stageRoll < 0.82) {
            crystalId = BlockId.MEDIUM_AMETHYST_BUD;
          } else {
            crystalId = BlockId.SMALL_AMETHYST_BUD;
          }

          chunk.setBlock(lx, wy, lz, crystalId, bestDir, false);
        }
      }
    }
  }

  /**
   * Decorates subterranean caves inside `chunk` based on regional `caveBiomeNoise`:
   * - **Karst Dripstone Caves (`caveBiome > 0.14`)**:
   *   Lines cave roofs & floors with `DRIPSTONE_BLOCK`, hangs multi-segment `POINTED_DRIPSTONE`
   *   stalactites and floor stalagmites (merging meeting tips into `tip_merge = 4`).
   * - **Full 1.17 Lush Caves (`caveBiome < -0.14`, `Y = -45..30`)**:
   *   Coats roofs with `MOSS_BLOCK` / `ROOTED_DIRT` + `HANGING_ROOTS`, hangs glowing `CAVE_VINES`
   *   and `SPORE_BLOSSOM`; coats floors with `MOSS_BLOCK` & `CLAY` pools, topped with `MOSS_CARPET`,
   *   `AZALEA`, `FLOWERING_AZALEA`, `SMALL_DRIPLEAF`, and multi-segment `BIG_DRIPLEAF` stems;
   *   sprinkles luminous `GLOW_LICHEN` on wet cave walls.
   * - **General Damp Caverns**: occasional `GLOW_LICHEN` patches & underwater `MAGMA_BLOCK` vents.
   */
  private decorateSubterraneanBiomes(
    chunk: Chunk,
    baseX: number,
    baseZ: number,
    heights: Int16Array,
  ): void {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = baseX + lx;
        const surfaceY = heights[(lz << 4) | lx];
        const maxCaveY = Math.min(surfaceY - 4, 36);
        if (maxCaveY <= MIN_Y + 5) continue;

        const caveBiome = this.caveBiomeNoise.fbm2D(wx * 0.015, wz * 0.015, 2, 2.0, 0.5);

        if (caveBiome > 0.14) {
          // -----------------------------------------------------------------
          // Karst Dripstone Cave Column
          // -----------------------------------------------------------------
          // Pass A (top-down): decorate ceilings with DRIPSTONE_BLOCK & hanging stalactites
          for (let wy = maxCaveY; wy >= MIN_Y + 5; wy--) {
            const cur = chunk.getBlock(lx, wy, lz);
            if (!isNaturalCaveRock(cur)) continue;
            if (chunk.getBlock(lx, wy - 1, lz) !== BlockId.AIR) continue;

            // Coat ceiling rock with earthy Dripstone Block (1..2 blocks thick)
            chunk.setBlock(lx, wy, lz, BlockId.DRIPSTONE_BLOCK, 0, false);
            if (wy + 1 <= maxCaveY && (chunk.getBlock(lx, wy + 1, lz) === BlockId.STONE || chunk.getBlock(lx, wy + 1, lz) === BlockId.DEEPSLATE)) {
              chunk.setBlock(lx, wy + 1, lz, BlockId.DRIPSTONE_BLOCK, 0, false);
            }

            // Measure contiguous air clearance downward (up to 10 blocks)
            let airSpan = 0;
            while (airSpan < 10 && wy - 1 - airSpan > MIN_Y + 3 && chunk.getBlock(lx, wy - 1 - airSpan, lz) === BlockId.AIR) {
              airSpan++;
            }

            if (airSpan >= 2 && hash3D(this.seedInt ^ 0x1a2b3c4d, wx, wy, wz) < 0.28) {
              const desiredLen = 1 + (hash3DInt(this.seedInt ^ 0x2b3c4d5e, wx, wy, wz) % 5); // 1..5
              const len = Math.min(desiredLen, Math.max(1, airSpan - 1));
              for (let i = 0; i < len; i++) {
                const thickness = computeDripstoneThickness(i, len, false);
                const meta = (thickness << 1) | 0; // bit 0 = 0 (stalactite pointing down)
                chunk.setBlock(lx, wy - 1 - i, lz, BlockId.POINTED_DRIPSTONE, meta, false);
              }
            }
          }

          // Pass B (bottom-up): decorate floors with DRIPSTONE_BLOCK & floor stalagmites
          // (automatically merging into `tip_merge = 4` if a stalagmite meets a stalactite tip!)
          for (let wy = MIN_Y + 4; wy <= maxCaveY - 2; wy++) {
            const cur = chunk.getBlock(lx, wy, lz);
            if (!isNaturalCaveRock(cur)) continue;
            if (chunk.getBlock(lx, wy + 1, lz) !== BlockId.AIR) continue;

            // Coat floor rock with Dripstone Block (1..2 blocks thick)
            chunk.setBlock(lx, wy, lz, BlockId.DRIPSTONE_BLOCK, 0, false);
            if (wy - 1 > MIN_Y + 3 && (chunk.getBlock(lx, wy - 1, lz) === BlockId.STONE || chunk.getBlock(lx, wy - 1, lz) === BlockId.DEEPSLATE)) {
              chunk.setBlock(lx, wy - 1, lz, BlockId.DRIPSTONE_BLOCK, 0, false);
            }

            // Measure contiguous air clearance upward (up to 8 blocks)
            let airSpanUp = 0;
            while (airSpanUp < 8 && wy + 1 + airSpanUp < maxCaveY && chunk.getBlock(lx, wy + 1 + airSpanUp, lz) === BlockId.AIR) {
              airSpanUp++;
            }

            if (airSpanUp >= 1 && hash3D(this.seedInt ^ 0x3c4d5e6f, wx, wy, wz) < 0.24) {
              const desiredLen = 1 + (hash3DInt(this.seedInt ^ 0x4d5e6f70, wx, wy, wz) % 4); // 1..4
              const capY = wy + 1 + airSpanUp;
              const capId = capY <= maxCaveY ? chunk.getBlock(lx, capY, lz) : BlockId.AIR;
              const capMeta = capId === BlockId.POINTED_DRIPSTONE ? chunk.getMeta(lx, capY, lz) : 0;
              const meetsStalactite =
                capId === BlockId.POINTED_DRIPSTONE &&
                (capMeta & 1) === 0 &&
                airSpanUp <= desiredLen;

              const len = meetsStalactite
                ? airSpanUp
                : Math.min(desiredLen, Math.max(1, airSpanUp - 1));

              if (!meetsStalactite && airSpanUp < 2) continue;

              for (let i = 0; i < len; i++) {
                const thickness = computeDripstoneThickness(i, len, meetsStalactite);
                const meta = (thickness << 1) | 1; // bit 0 = 1 (stalagmite pointing up)
                chunk.setBlock(lx, wy + 1 + i, lz, BlockId.POINTED_DRIPSTONE, meta, false);
              }

              // Update the meeting stalactite tip directly above to `tip_merge = 4` as well!
              if (meetsStalactite) {
                chunk.setMeta(lx, capY, lz, (4 << 1) | 0, false);
              }
            }
          }
        } else if (caveBiome < -0.14) {
          // -----------------------------------------------------------------
          // Full Minecraft 1.17 Lush Caves Column (Y = -45..30)
          // -----------------------------------------------------------------
          const lushMaxY = Math.min(maxCaveY, 30);
          const lushMinY = Math.max(MIN_Y + 5, -45);

          // Pass A (top-down): Moss/Rooted Dirt ceiling, Hanging Roots, Spore Blossoms & Cave Vines
          for (let wy = lushMaxY; wy >= lushMinY; wy--) {
            const cur = chunk.getBlock(lx, wy, lz);
            if (!isNaturalCaveRock(cur)) continue;
            if (chunk.getBlock(lx, wy - 1, lz) !== BlockId.AIR) continue;

            // Measure contiguous air clearance downward (up to 9 blocks)
            let airSpan = 0;
            while (airSpan < 9 && wy - 1 - airSpan > MIN_Y + 3 && chunk.getBlock(lx, wy - 1 - airSpan, lz) === BlockId.AIR) {
              airSpan++;
            }

            const ceilRoll = hash3D(this.seedInt ^ 0x55a1b2c3, wx, wy, wz);
            if (ceilRoll < 0.65) {
              chunk.setBlock(lx, wy, lz, BlockId.MOSS_BLOCK, 0, false);
            } else if (ceilRoll < 0.84) {
              chunk.setBlock(lx, wy, lz, BlockId.ROOTED_DIRT, 0, false);
              if (airSpan >= 2 && hash3D(this.seedInt ^ 0x4123b89a, wx, wy - 1, wz) < 0.45) {
                chunk.setBlock(lx, wy - 1, lz, BlockId.HANGING_ROOTS, 0, false);
                continue;
              }
            }

            const hangRoll = hash3D(this.seedInt ^ 0x5e6f7081, wx, wy, wz);
            if (airSpan >= 3 && hangRoll < 0.25) {
              const desiredLen = 2 + (hash3DInt(this.seedInt ^ 0x6f708192, wx, wy, wz) % 6); // 2..7
              const len = Math.min(desiredLen, airSpan - 1);
              for (let i = 0; i < len; i++) {
                const vy = wy - 1 - i;
                const isTip = i === len - 1;
                const berried = hash3D(this.seedInt ^ 0x708192a3, wx, vy, wz) < 0.30;
                const meta = (berried ? 1 : 0) | (isTip ? 2 : 0);
                chunk.setBlock(lx, vy, lz, BlockId.CAVE_VINES, meta, false);
              }
            } else if (airSpan >= 3 && hangRoll >= 0.25 && hangRoll < 0.295) {
              chunk.setBlock(lx, wy - 1, lz, BlockId.SPORE_BLOSSOM, 0, false);
            }
          }

          // Pass B (bottom-up): Moss Block & Clay pool floors, Moss Carpet, Azaleas & Dripleaves
          for (let wy = lushMinY; wy <= lushMaxY - 2; wy++) {
            const cur = chunk.getBlock(lx, wy, lz);
            if (!isNaturalCaveRock(cur)) continue;
            const above = chunk.getBlock(lx, wy + 1, lz);
            if (above !== BlockId.AIR && above !== BlockId.WATER) continue;

            const poolVal = this.gravelNoise.noise2D(wx * 0.14 + 17.4, wz * 0.14 - 23.8);
            const isClayPatch = above === BlockId.WATER || poolVal > 0.36;

            if (isClayPatch) {
              chunk.setBlock(lx, wy, lz, BlockId.CLAY, 0, false);
            } else {
              chunk.setBlock(lx, wy, lz, BlockId.MOSS_BLOCK, 0, false);
            }

            if (above !== BlockId.AIR) continue;

            const floorRoll = hash3D(this.seedInt ^ 0x8192a3b4, wx, wy, wz);
            if (isClayPatch && floorRoll < 0.14) {
              // Tall Big Dripleaf (1..3 blocks tall) near clay/moss pools
              let clearance = 0;
              while (clearance < 3 && wy + 1 + clearance < lushMaxY && chunk.getBlock(lx, wy + 1 + clearance, lz) === BlockId.AIR) {
                clearance++;
              }
              if (clearance >= 1) {
                const stemLen = 1 + (hash3DInt(this.seedInt ^ 0x92a3b4c5, wx, wy, wz) % clearance);
                const facing = hash3DInt(this.seedInt ^ 0xa3b4c5d6, wx, wy, wz) & 3;
                for (let s = 0; s < stemLen; s++) {
                  chunk.setBlock(lx, wy + 1 + s, lz, BlockId.BIG_DRIPLEAF, facing, false);
                }
              }
            } else if (isClayPatch && floorRoll < 0.22) {
              chunk.setBlock(lx, wy + 1, lz, BlockId.SMALL_DRIPLEAF, 0, false);
            } else if (!isClayPatch && floorRoll < 0.28) {
              chunk.setBlock(lx, wy + 1, lz, BlockId.MOSS_CARPET, 0, false);
            } else if (!isClayPatch && floorRoll < 0.35) {
              chunk.setBlock(lx, wy + 1, lz, BlockId.AZALEA, 0, false);
            } else if (!isClayPatch && floorRoll < 0.39) {
              chunk.setBlock(lx, wy + 1, lz, BlockId.FLOWERING_AZALEA, 0, false);
            }
          }
        }

        // General wet cave features: scattered Glow Lichen on cave floors/walls & underwater Magma vents
        const lichenMaxY = Math.min(maxCaveY - 1, 14);
        for (let wy = MIN_Y + 5; wy <= lichenMaxY; wy++) {
          const id = chunk.getBlock(lx, wy, lz);
          if (id === BlockId.AIR && wy <= 12) {
            if (hash3D(this.seedInt ^ 0xb4c5d6e7, wx, wy, wz) < 0.012) {
              const belowId = chunk.getBlock(lx, wy - 1, lz);
              if (belowId === BlockId.STONE || belowId === BlockId.DEEPSLATE || belowId === BlockId.TUFF || belowId === BlockId.MOSS_BLOCK) {
                chunk.setBlock(lx, wy, lz, BlockId.GLOW_LICHEN, 5, false); // Attached to floor (down face)
              }
            }
          } else if (id === BlockId.WATER && wy <= AQUIFER_WATER_Y - 4) {
            const belowId = chunk.getBlock(lx, wy - 1, lz);
            if ((belowId === BlockId.DEEPSLATE || belowId === BlockId.TUFF) && hash3D(this.seedInt ^ 0xc5d6e7f8, wx, wy, wz) < 0.04) {
              chunk.setBlock(lx, wy - 1, lz, BlockId.MAGMA_BLOCK, 0, false);
            }
          }
        }
      }
    }
  }

  /**
   * Stamps a single Oak, Birch, or Spruce tree's trunk and species-appropriate leaf canopy
   * into `chunk`, clipping cleanly to the chunk's `[0..15]` X/Z bounds with zero seams.
   */
  private stampTreeIntoChunk(
    chunk: Chunk,
    baseX: number,
    baseZ: number,
    tree: TreeSpec,
  ): void {
    const { tx, tz, baseY, trunkHeight, canopySeed, species } = tree;
    const topTrunkY = baseY + trunkHeight - 1;

    const logId =
      species === 'birch'
        ? BlockId.BIRCH_LOG
        : species === 'spruce'
          ? BlockId.SPRUCE_LOG
          : BlockId.OAK_LOG;
    const leavesId =
      species === 'birch'
        ? BlockId.BIRCH_LEAVES
        : species === 'spruce'
          ? BlockId.SPRUCE_LEAVES
          : BlockId.OAK_LEAVES;

    // Place dirt directly under trunk if trunk is inside this chunk
    const trunkLx = tx - baseX;
    const trunkLz = tz - baseZ;
    if (trunkLx >= 0 && trunkLx < CHUNK_SIZE && trunkLz >= 0 && trunkLz < CHUNK_SIZE) {
      if (baseY - 1 >= MIN_Y) {
        chunk.setBlock(trunkLx, baseY - 1, trunkLz, BlockId.DIRT, 0, false);
      }
      for (let i = 0; i < trunkHeight; i++) {
        const wy = baseY + i;
        if (wy <= MAX_Y) {
          chunk.setBlock(trunkLx, wy, trunkLz, logId, 0, false);
        }
      }
    }

    if (species === 'spruce') {
      // Iconic tiered conical alpine Spruce silhouette (radius 2 -> 1 -> 2 -> 1 -> 0 spire)
      const layers: ReadonlyArray<readonly [number, number]> = [
        [-3, 2],
        [-2, 1],
        [-1, 2],
        [0, 1],
        [1, 1],
        [2, 0],
      ];
      for (let li = 0; li < layers.length; li++) {
        const dy = layers[li][0];
        const radius = layers[li][1];
        const wy = topTrunkY + dy;
        if (wy < MIN_Y || wy > MAX_Y) continue;

        for (let dz = -radius; dz <= radius; dz++) {
          const lz = tz + dz - baseZ;
          if (lz < 0 || lz >= CHUNK_SIZE) continue;
          for (let dx = -radius; dx <= radius; dx++) {
            const lx = tx + dx - baseX;
            if (lx < 0 || lx >= CHUNK_SIZE) continue;
            if (dx === 0 && dz === 0 && dy <= 0) continue;
            if (radius > 0 && Math.abs(dx) === radius && Math.abs(dz) === radius) continue;
            if (chunk.getBlock(lx, wy, lz) === BlockId.AIR) {
              chunk.setBlock(lx, wy, lz, leavesId, 0, false);
            }
          }
        }
      }
      return;
    }

    // Layered rounded Oak / Birch canopy:
    // dy = -2, -1 relative to crown (topTrunkY): 5×5 with randomly trimmed corners
    // dy =  0: 3×3
    // dy = +1: 3×3 plus-shape crown
    for (let dy = -2; dy <= 1; dy++) {
      const wy = topTrunkY + dy;
      if (wy < MIN_Y || wy > MAX_Y) continue;
      const radius = dy <= -1 ? 2 : 1;

      for (let dz = -radius; dz <= radius; dz++) {
        const lz = tz + dz - baseZ;
        if (lz < 0 || lz >= CHUNK_SIZE) continue;

        for (let dx = -radius; dx <= radius; dx++) {
          const lx = tx + dx - baseX;
          if (lx < 0 || lx >= CHUNK_SIZE) continue;

          // Keep the vertical center column open for the log trunk
          if (dx === 0 && dz === 0 && dy <= 0) continue;

          const isCorner = Math.abs(dx) === radius && Math.abs(dz) === radius;
          if (dy === 1 && isCorner) continue; // Plus-shaped crown top
          if (dy <= -1 && isCorner) {
            // Trim outer corners deterministically for organic silhouette
            if (hash3D(canopySeed, dx + 8, dy + 8, dz + 8) < 0.55) continue;
          }

          // Only fill air so leaves never overwrite solid terrain or trunks
          if (chunk.getBlock(lx, wy, lz) === BlockId.AIR) {
            chunk.setBlock(lx, wy, lz, leavesId, 0, false);
          }
        }
      }
    }
  }

  /**
   * Decorates overworld surfaces with deterministic Minecraft 1.17 flora:
   * - Meadow `TALL_GRASS`, `POPPY`, `DANDELION`, and occasional `PUMPKIN` patches on `GRASS`
   * - Waterfront `SUGAR_CANE` (1–3 tall) on `SAND`/`GRASS` directly adjacent to `WATER`
   * - Coastal warm-sand `CACTUS` (1–3 tall) spaced cleanly away from neighbors & chunk edges
   */
  private decorateSurfaceFlora(
    chunk: Chunk,
    baseX: number,
    baseZ: number,
    heights: Int16Array,
    temps: Float32Array,
  ): void {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = (lz << 4) | lx;
        const wx = baseX + lx;
        const surfaceY = heights[idx];
        const wy = surfaceY + 1;
        if (wy < SEA_LEVEL + 1 || wy >= MAX_Y - 3) continue;

        const groundId = chunk.getBlock(lx, surfaceY, lz);
        if (chunk.getBlock(lx, wy, lz) !== BlockId.AIR) continue;

        if (groundId === BlockId.GRASS) {
          const roll = hash2D(this.seedInt ^ 0x31415926, wx, wz);
          if (roll < 0.13) {
            chunk.setBlock(lx, wy, lz, BlockId.TALL_GRASS, 0, false);
          } else if (roll < 0.152) {
            chunk.setBlock(lx, wy, lz, BlockId.DANDELION, 0, false);
          } else if (roll < 0.168) {
            chunk.setBlock(lx, wy, lz, BlockId.POPPY, 0, false);
          } else if (roll < 0.171) {
            const facing = hash2DInt(this.seedInt ^ 0x27182818, wx, wz) & 3;
            chunk.setBlock(lx, wy, lz, BlockId.PUMPKIN, facing, false);
          }
        } else if (groundId === BlockId.SAND && surfaceY === SEA_LEVEL) {
          // Waterfront Sugar Cane (1..3 tall) when horizontally adjacent to Water inside chunk
          let nearWater = false;
          if (lx > 0 && chunk.getBlock(lx - 1, surfaceY, lz) === BlockId.WATER) nearWater = true;
          else if (lx < CHUNK_SIZE - 1 && chunk.getBlock(lx + 1, surfaceY, lz) === BlockId.WATER) nearWater = true;
          else if (lz > 0 && chunk.getBlock(lx, surfaceY, lz - 1) === BlockId.WATER) nearWater = true;
          else if (lz < CHUNK_SIZE - 1 && chunk.getBlock(lx, surfaceY, lz + 1) === BlockId.WATER) nearWater = true;

          if (nearWater && hash2D(this.seedInt ^ 0x16180339, wx, wz) < 0.12) {
            const h = 1 + (hash2DInt(this.seedInt ^ 0x05772156, wx, wz) % 3);
            for (let i = 0; i < h && wy + i <= MAX_Y; i++) {
              if (chunk.getBlock(lx, wy + i, lz) !== BlockId.AIR) break;
              chunk.setBlock(lx, wy + i, lz, BlockId.SUGAR_CANE, 0, false);
            }
          }
        } else if (
          groundId === BlockId.SAND &&
          surfaceY === SEA_LEVEL + 1 &&
          temps[idx] > 0.22 &&
          lx > 0 &&
          lx < CHUNK_SIZE - 1 &&
          lz > 0 &&
          lz < CHUNK_SIZE - 1 &&
          ((wx & 1) === 0) &&
          ((wz & 1) === 0)
        ) {
          // Spaced warm-beach Cactus (checkerboard parity guarantees cacti never touch adjacently)
          if (
            hash2D(this.seedInt ^ 0x14142135, wx, wz) < 0.045 &&
            chunk.getBlock(lx - 1, wy, lz) === BlockId.AIR &&
            chunk.getBlock(lx + 1, wy, lz) === BlockId.AIR &&
            chunk.getBlock(lx, wy, lz - 1) === BlockId.AIR &&
            chunk.getBlock(lx, wy, lz + 1) === BlockId.AIR
          ) {
            const h = 1 + (hash2DInt(this.seedInt ^ 0x17320508, wx, wz) % 3);
            for (let i = 0; i < h && wy + i <= MAX_Y; i++) {
              if (chunk.getBlock(lx, wy + i, lz) !== BlockId.AIR) break;
              chunk.setBlock(lx, wy + i, lz, BlockId.CACTUS, 0, false);
            }
          }
        }
      }
    }
  }

  /**
   * Returns a safe dry grassy spawn position `[x, y, z]` (player feet position)
   * near `(0, 0)`, preferring vantage points below the snowline within sight of
   * snowy hills and natural surface cave entrances.
   */
  public getSpawnPoint(): Vec3 {
    let bestScore = -Infinity;
    let bestPos: Vec3 = [0.5, SEA_LEVEL + 4, 0.5];

    // Scan outward around origin up to radius 96 in 2-block increments
    const maxRadius = 96;
    for (let r = 0; r <= maxRadius; r += 2) {
      const steps = r === 0 ? 1 : r * 4;
      for (let i = 0; i < steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        const wx = Math.round(Math.cos(angle) * r);
        const wz = Math.round(Math.sin(angle) * r);
        const surfaceY = this.getSurfaceHeight(wx, wz);

        // Require dry grassy land comfortably above sea level & below snow/powder-snow zone
        if (surfaceY < SEA_LEVEL + 2 || surfaceY >= SNOW_PEAK_MIN_Y) continue;

        // Ensure 3×3 footing is completely solid (never spawning on a cave lip, snow drift, or tree trunk)
        let safeFooting = true;
        for (let oz = -1; oz <= 1 && safeFooting; oz++) {
          for (let ox = -1; ox <= 1; ox++) {
            const sy = this.getSurfaceHeight(wx + ox, wz + oz);
            if (
              sy <= SEA_LEVEL + 1 ||
              sy >= SNOW_PEAK_MIN_Y ||
              Math.abs(sy - surfaceY) > 2 ||
              this.isCaveAt(wx + ox, sy, wz + oz, sy) ||
              this.isCaveAt(wx + ox, sy - 1, wz + oz, sy)
            ) {
              safeFooting = false;
              break;
            }
          }
        }
        if (!safeFooting) continue;

        // Avoid spawning inside an oak tree trunk
        const gx = Math.floor(wx / TREE_CELL_SIZE);
        const gz = Math.floor(wz / TREE_CELL_SIZE);
        const tree = this.getTreeForCell(gx, gz);
        if (tree && Math.abs(tree.tx - wx) <= 1 && Math.abs(tree.tz - wz) <= 1) {
          continue;
        }

        // Score candidate: close to origin, scenic relief nearby, and nearby cave opening!
        let score = -r * 0.35;
        let nearbyHillDelta = 0;
        let foundSurfaceCave = false;

        for (let dir = 0; dir < 8; dir++) {
          const da = (dir * Math.PI) / 4;
          const dx = Math.cos(da);
          const dz = Math.sin(da);
          for (let dist = 10; dist <= 34; dist += 6) {
            const sx = Math.round(wx + dx * dist);
            const sz = Math.round(wz + dz * dist);
            const h = this.getSurfaceHeight(sx, sz);
            const delta = h - surfaceY;
            if (delta > nearbyHillDelta) nearbyHillDelta = delta;

            if (
              !foundSurfaceCave &&
              h >= SEA_LEVEL + 3 &&
              (this.isCaveAt(sx, h, sz, h) || this.isCaveAt(sx, h - 1, sz, h))
            ) {
              foundSurfaceCave = true;
            }
          }
        }

        if (foundSurfaceCave) score += 26;
        score += Math.min(nearbyHillDelta, 18) * 0.7;

        if (score > bestScore) {
          bestScore = score;
          // Player feet sit cleanly on top of surfaceY (+0.05 avoids float edge jitter)
          bestPos = [wx + 0.5, surfaceY + 1.05, wz + 0.5];
        }
      }

      // Early exit once we find an excellent scenic spawn within 48 blocks of origin
      if (r >= 48 && bestScore > 12) {
        break;
      }
    }

    return bestPos;
  }
}

/**
 * Convenience function returning a deterministic safe spawn position `[x, y, z]`
 * for a given world seed.
 */
export function getSpawnPoint(seed: number | string): Vec3 {
  const gen = new WorldGenerator(seed);
  return gen.getSpawnPoint();
}
