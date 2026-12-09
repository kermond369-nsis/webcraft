import type { InputManager } from '../core/InputManager';
import type { CameraMode, GameMode, Vec3 } from '../core/types';
import {
  BlockId,
  getBlockDef,
  getToolProps,
  isAmethystBudOrCluster,
  isBlockSolidAt,
  isCandleBlock,
  isClimbableBlock,
  isCopperBlock,
  isInteractiveBlock,
  isItemOnly,
  isRailBlock,
  isSlabBlock,
  isStairBlock,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y, worldToChunkCoord } from '../voxel/Chunk';
import { raycastVoxel, type RaycastHit } from '../voxel/Raycaster';
import type { Inventory } from './Inventory';
import {
  getMiningSpeedMultiplier as computeLootMiningSpeed,
  resolveBlockDrops,
  type ItemDrop,
} from './LootTable';

// Player physical AABB dimensions
export const PLAYER_WIDTH = 0.6;
export const PLAYER_HALF_WIDTH = PLAYER_WIDTH / 2; // 0.3
export const PLAYER_HEIGHT = 1.8;
export const PLAYER_EYE_HEIGHT_STAND = 1.62;
export const PLAYER_EYE_HEIGHT_SNEAK = 1.32;
export const PLAYER_REACH = 6.0;
export const AUTO_STEP_HEIGHT = 0.55;

// Physics constants
const WALK_SPEED = 4.6;
const SPRINT_SPEED_MULT = 1.3;
const SNEAK_SPEED = 1.5;
const WATER_MOVE_SPEED = 2.6;
const LAVA_MOVE_SPEED = 1.85;
const FLY_SPEED = 10.5;
const FLY_VERTICAL_SPEED = 8.2;

const GRAVITY = -28.0;
const JUMP_VELOCITY = 8.95; // Clears >1.35 blocks cleanly
const BASE_JUMP_HEIGHT = (JUMP_VELOCITY * JUMP_VELOCITY) / (2 * -GRAVITY);
const TERMINAL_FALL_SPEED = -48.0;
const HARD_VOID_FLOOR_Y = MIN_Y - 80; // -144 clamp so posY never diverges to -Infinity

const WATER_GRAVITY = -6.5;
const WATER_SWIM_UP_ACCEL = 22.0;
const WATER_MAX_UP_SPEED = 4.2;
const WATER_MAX_SINK_SPEED = -3.8;
const WATER_SURFACE_HOP_SPEED = 6.6;

const LAVA_GRAVITY = -5.0;
const LAVA_MAX_SINK_SPEED = -2.2;
const LAVA_SWIM_UP_SPEED = 2.6;

const SLOW_FALLING_GRAVITY_MULT = 0.16;
const SLOW_FALLING_MAX_FALL_SPEED = -2.0;

const COBWEB_SPEED_MULT = 0.25;
const COBWEB_MAX_FALL_SPEED = -1.1;
const HONEY_SPEED_MULT = 0.4;
const HONEY_JUMP_MULT = 0.5;
const HONEY_WALL_SLIDE_SPEED = -1.8;
const USING_ITEM_SPEED_MULT = 0.3;

// Phase 4: Powder Snow sinking/freezing & Cave Vine / Ladder climbing constants
const POWDER_SNOW_GRAVITY_MULT = 0.25;
const POWDER_SNOW_MAX_SINK_SPEED = -1.2;
const POWDER_SNOW_SPEED_MULT = 0.38;
const POWDER_SNOW_WADE_JUMP_VELOCITY = 4.6;
const POWDER_SNOW_BOOTS_CLIMB_SPEED = 4.6;
const POWDER_SNOW_FREEZE_DURATION = 7.0; // aligned to 140t (7s) MC 1.17 SurvivalVitals ramp
const POWDER_SNOW_THAW_DURATION = 3.5;

const CLIMB_SPEED = 3.2;
const CLIMB_DESCEND_SPEED = -1.5;
const CLIMB_MOVE_MULT = 0.78;

const MOUSE_SENSITIVITY = 0.0022;
const SPYGLASS_SENSITIVITY_MULT = 0.28;
const MAX_PITCH = (89 * Math.PI) / 180;
const DOUBLE_TAP_SPACE_WINDOW = 0.3; // seconds
const DOUBLE_TAP_SPRINT_WINDOW = 0.3; // seconds

// Third-person camera orbit & anti-clip constants
const THIRD_PERSON_MAX_DIST = 4.0;
const THIRD_PERSON_CLIP_MARGIN = 0.22; // > camera near plane (0.1) prevents wall-clip X-ray
const THIRD_PERSON_MIN_DIST = 0.25;
const THIRD_PERSON_RAY_SPREAD = 0.16;

const COLLISION_EPS = 1e-4;
const MAX_SUBSTEP_DIST = 0.22;
const MAX_PHYSICS_DT = 0.05;
const CREATIVE_BREAK_COOLDOWN = 0.2;
const SURVIVAL_REBREAK_COOLDOWN = 0.1;
const PLACE_REPEAT_COOLDOWN = 0.22;

interface AABBBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** Optional return payload from `onLanded` enabling Slime Block / Bed bounce impulses. */
export interface LandingCallbackResult {
  bounceVelY?: number;
}

/**
 * Dynamic gameplay modifiers fed into `PlayerController` by `StatusEffects`,
 * `SurvivalVitals`, and `Inventory` (via `setModifiers`).
 */
export interface PlayerModifiers {
  /** Horizontal movement speed multiplier (Speed / Slowness; default `1.0`). */
  speedMult: number;
  /** Additional jump height in blocks from Jump Boost (`0` = normal). */
  jumpBonusBlocks: number;
  /** Mining speed multiplier from Haste / Conduit Power / Mining Fatigue (default `1.0`). */
  miningSpeedMult: number;
  /** Slow Falling buff: `0.16×` gravity, max `-2 m/s` descent, zero fall damage. */
  slowFalling: boolean;
  /** Dolphin's Grace buff: `2.4×` swim speed in water. */
  dolphinsGrace: boolean;
  /** True while actively eating food, drinking a potion, or drawing a bow (`0.3×` move speed, blocks sprint). */
  usingItem: boolean;
  /** False when hunger `<= 6` or Blindness is active (blocks sprinting). */
  canSprint: boolean;
  /** Freezes movement, mining, and world interaction while the player is dead. */
  isDead: boolean;
  /** Camera Z-roll tilt in radians triggered when taking damage. */
  hurtTilt: number;
  /** True when wearing any leather armor piece (prevents Powder Snow freezing). */
  preventsFreeze: boolean;
}

const DEFAULT_PLAYER_MODIFIERS: Readonly<PlayerModifiers> = {
  speedMult: 1.0,
  jumpBonusBlocks: 0,
  miningSpeedMult: 1.0,
  slowFalling: false,
  dolphinsGrace: false,
  usingItem: false,
  canSprint: true,
  isDead: false,
  hurtTilt: 0,
  preventsFreeze: false,
};

export interface PlayerWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  /** Optional metadata sampler used for state-aware collisions (doors, trapdoors, slabs, stairs, candles, dripstone, dripleaf). */
  getMeta?: (x: number, y: number, z: number) => number;
  /** Optional chunk-loaded query preventing the player from falling or walking into unloaded chunks (Bug #1). */
  isChunkLoaded?: (cx: number, cz: number) => boolean;
  onBreakBlock?: (x: number, y: number, z: number, prevBlockId: BlockId) => void;
  /**
   * Optional Survival drop handler invoked with `LootTable.resolveBlockDrops(...)` results
   * to spawn 3D `ItemEntity` drops (Bug #3). Falls back to `inventory.addItem` when omitted.
   */
  onBlockDrops?: (bx: number, by: number, bz: number, drops: ItemDrop[]) => void;
  onPlaceBlock?: (
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    meta: number,
    hit?: RaycastHit,
    lookDir?: Vec3,
  ) => boolean | void;
  /** Called on right-click of an interactive block when player is NOT sneaking. */
  onInteractBlock?: (x: number, y: number, z: number, blockId: BlockId) => boolean | void;
  /**
   * Called on right-click when using a contextual tool/item on a block:
   * - `HONEYCOMB` / `COPPER_AXE` targeting Copper `(bx, by, bz)`
   * - `FLINT_AND_STEEL` / `TORCH` targeting a Candle, `TNT`, `CAMPFIRE`, or solid surface
   * - Matching `CANDLE*` targeting an existing Candle (`count < 4`) at `(bx, by, bz)` to stack +1
   * - `GLOW_BERRIES` targeting solid ceiling underside (`ny < 0`) at `placePos (px, py, pz)` to plant `CAVE_VINES`
   * - `AXOLOTL_BUCKET` targeting a block at `placePos (px, py, pz)` to spawn an Axolotl
   * - General MC 1.17 `isItemOnly` items (`BONE_MEAL`, buckets, hoes, seeds, string, etc.) targeting `(bx, by, bz)`
   * Return `true` when handled.
   */
  onUseItemOnBlock?: (
    x: number,
    y: number,
    z: number,
    itemId: BlockId,
    targetBlockId: BlockId,
    hit?: RaycastHit,
  ) => boolean | void;
  /**
   * Optional general right-click / hold item handler for air/self actions
   * (eating foods, drinking potions/milk, throwing snowballs, drawing bow).
   */
  onUseItem?: (itemId: BlockId, rightClicked: boolean, rightDown: boolean) => boolean | void;
  /** Called whenever Spyglass telephoto zoom toggles on or off. */
  onSpyglassChange?: (active: boolean) => void;
  /** Called on block punch, break, place, interact, or item use to drive Viewmodel & Avatar swing (Bug #5). */
  onHandSwing?: () => void;
  /**
   * Called when landing from a fall (`fallDistance > 0.25`) with the supporting block ID & meta.
   * May return `{ bounceVelY }` (e.g. Slime Block or Bed bounce).
   */
  onLanded?: (
    fallDistance: number,
    landedBlockId: BlockId,
    landedMeta: number,
  ) => LandingCallbackResult | void;
}

export interface CameraLike {
  position: { set(x: number, y: number, z: number): unknown };
  rotation: { order: string; x: number; y: number; z: number };
}

export interface PlayerControllerOptions {
  position?: Vec3;
  yaw?: number;
  pitch?: number;
  gameMode?: GameMode;
  wearingSnowBoots?: boolean;
  cameraMode?: CameraMode;
}

/**
 * Resolves horizontal cardinal facing `0..3` from a look direction vector:
 * `0 = North (-Z), 1 = East (+X), 2 = South (+Z), 3 = West (-X)`.
 */
function horizontalFacingFromLook(lookDir: Vec3): number {
  const [lx, , lz] = lookDir;
  if (Math.abs(lx) > Math.abs(lz)) {
    return lx > 0 ? 1 : 3;
  }
  return lz > 0 ? 2 : 0;
}

/**
 * Resolves 6-direction facing `0..5` from a look direction vector:
 * `0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X), 4=Up(+Y), 5=Down(-Y)`.
 */
function facing6FromLook(lookDir: Vec3): number {
  const [, ly] = lookDir;
  if (Math.abs(ly) >= 0.7071) {
    return ly > 0 ? 4 : 5;
  }
  return horizontalFacingFromLook(lookDir);
}

function oppositeFacing6(dir: number): number {
  switch (dir) {
    case 0:
      return 2;
    case 1:
      return 3;
    case 2:
      return 0;
    case 3:
      return 1;
    case 4:
      return 5;
    case 5:
      return 4;
    default:
      return 0;
  }
}

/**
 * Maps a clicked block face normal to wall/floor/ceiling mount bits `0..5`:
 * `0=floor, 1=wall +X (attached -X), 2=wall -X (attached +X), 3=wall +Z (attached -Z), 4=wall -Z (attached +Z), 5=ceiling`.
 */
function mountFromFaceNormal(normal: Vec3): number {
  const [nx, ny, nz] = normal;
  if (ny > 0) return 0;
  if (nx > 0) return 1;
  if (nx < 0) return 2;
  if (nz > 0) return 3;
  if (nz < 0) return 4;
  if (ny < 0) return 5;
  return 0;
}

/**
 * Computes the initial placement `meta` byte for directional/mountable blocks,
 * slabs, stairs, 6-direction machines/rods, Amethyst buds/clusters, Pointed Dripstone,
 * Candles, Logs/Hay Bales, Furnaces, Lanterns, Ladders, Rails, Beds, and Gates.
 * Returns `null` when placement on the targeted surface is disallowed (e.g. ceiling torch, floor ladder).
 */
export function computePlacementMeta(
  blockId: BlockId,
  hit: RaycastHit,
  lookDir: Vec3,
  world?: Pick<PlayerWorldAccess, 'getBlock' | 'getMeta'>,
): number | null {
  const [nx, ny, nz] = hit.normal;
  // Fractional Y within the targeted voxel (immune to integer boundary floor wrap)
  const localHitY = hit.hitPoint ? hit.hitPoint[1] - hit.blockPos[1] : 0;

  if (isSlabBlock(blockId)) {
    // Top slab (1) when clicking underside of a block or upper half of a side face; else bottom slab (0)
    return ny < 0 || (ny === 0 && localHitY >= 0.5) ? 1 : 0;
  }

  if (isStairBlock(blockId)) {
    // Facing 0..3 = direction stairs ascend (away from player); bit 2 (0x04) = upside-down
    const facing = horizontalFacingFromLook(lookDir);
    const upsideDown = ny < 0 || (ny === 0 && localHitY >= 0.5) ? 0x04 : 0;
    return facing | upsideDown;
  }

  if (isAmethystBudOrCluster(blockId)) {
    // 6-dir facing outward along clicked face normal: 4=Up, 5=Down, 1=E, 3=W, 2=S, 0=N
    if (ny > 0) return 4;
    if (ny < 0) return 5;
    if (nx > 0) return 1;
    if (nx < 0) return 3;
    if (nz > 0) return 2;
    if (nz < 0) return 0;
    return 4;
  }

  if (isCandleBlock(blockId)) {
    // Initial meta = 0 (1 unlit candle)
    return 0;
  }

  if (isRailBlock(blockId)) {
    // 0 = N-S track, 1 = E-W track
    return horizontalFacingFromLook(lookDir) & 1;
  }

  switch (blockId) {
    case BlockId.POINTED_DRIPSTONE: {
      // 0 = stalactite tip (pointing down) if placed on ceiling underside or below another stalactite
      if (ny < 0) return 0;
      if (world) {
        const [px, py, pz] = hit.placePos;
        const aboveId = world.getBlock(px, py + 1, pz);
        if (
          ny === 0 &&
          aboveId === BlockId.POINTED_DRIPSTONE &&
          ((world.getMeta ? world.getMeta(px, py + 1, pz) : 0) & 1) === 0
        ) {
          return 0;
        }
      }
      // 1 = stalagmite tip (pointing up)
      return 1;
    }
    case BlockId.CAVE_VINES: {
      // Creative-placed cave vine starts as glowing berried tip (bit 0 = berried, bit 1 = tip)
      return 0x03;
    }
    case BlockId.LIGHTNING_ROD: {
      // 6-dir pointing outward along clicked face normal: 4=Up, 5=Down, 1=E, 3=W, 2=S, 0=N
      if (ny > 0) return 4;
      if (ny < 0) return 5;
      if (nx > 0) return 1;
      if (nx < 0) return 3;
      if (nz > 0) return 2;
      if (nz < 0) return 0;
      return 4;
    }
    case BlockId.TORCH:
    case BlockId.SOUL_TORCH: {
      if (ny < 0) return null; // Torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REDSTONE_TORCH: {
      if (ny < 0) return null; // Redstone torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal) | 0x08; // Starts LIT
    }
    case BlockId.LANTERN:
    case BlockId.SOUL_LANTERN: {
      // bit 0 = 1 when hung from a ceiling underside, 0 when standing on floor/side
      return ny < 0 ? 1 : 0;
    }
    case BlockId.LADDER:
    case BlockId.TRIPWIRE_HOOK: {
      if (ny !== 0) return null; // Wall-mounted only
      if (nz < 0) return 0; // Attached to +Z wall, facing North (-Z)
      if (nx > 0) return 1; // Attached to -X wall, facing East (+X)
      if (nz > 0) return 2; // Attached to -Z wall, facing South (+Z)
      if (nx < 0) return 3; // Attached to +X wall, facing West (-X)
      return null;
    }
    case BlockId.LEVER:
    case BlockId.STONE_BUTTON:
    case BlockId.OAK_BUTTON: {
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REPEATER:
    case BlockId.COMPARATOR:
    case BlockId.IRON_DOOR:
    case BlockId.OAK_DOOR:
    case BlockId.RED_BED:
    case BlockId.OAK_FENCE_GATE:
    case BlockId.BIG_DRIPLEAF: {
      return horizontalFacingFromLook(lookDir);
    }
    case BlockId.CHEST:
    case BlockId.TRAPPED_CHEST:
    case BlockId.FURNACE:
    case BlockId.BLAST_FURNACE:
    case BlockId.SMOKER:
    case BlockId.PUMPKIN:
    case BlockId.JACK_O_LANTERN:
    case BlockId.LECTERN:
    case BlockId.ANVIL: {
      return (horizontalFacingFromLook(lookDir) + 2) & 3;
    }
    case BlockId.OBSERVER: {
      return facing6FromLook(lookDir);
    }
    case BlockId.PISTON:
    case BlockId.STICKY_PISTON:
    case BlockId.DISPENSER:
    case BlockId.DROPPER:
    case BlockId.BARREL: {
      return oppositeFacing6(facing6FromLook(lookDir));
    }
    case BlockId.OAK_LOG:
    case BlockId.BIRCH_LOG:
    case BlockId.SPRUCE_LOG:
    case BlockId.HAY_BALE: {
      // Pillar axis: 0 = Y, 1 = X, 2 = Z
      if (Math.abs(nx) > 0) return 1;
      if (Math.abs(nz) > 0) return 2;
      return 0;
    }
    case BlockId.HOPPER: {
      if (ny === 0) {
        if (nx > 0) return 3;
        if (nx < 0) return 1;
        if (nz > 0) return 0;
        if (nz < 0) return 2;
      }
      return 5;
    }
    case BlockId.IRON_TRAPDOOR:
    case BlockId.OAK_TRAPDOOR: {
      const facing = (horizontalFacingFromLook(lookDir) + 2) & 3;
      const topBit = ny < 0 ? 0x08 : 0;
      return facing | topBit;
    }
    default:
      return 0;
  }
}

/**
 * Returns the exact 0, 1, or 2 collision AABBs for voxel `(x, y, z)` given its `(id, meta)`.
 * Supports full cubes, open/closed doors/trapdoors/fence gates, bottom/top/double slabs,
 * 4-directional upright/upside-down stairs, low beds/daylight sensors/campfires/farmlands,
 * inset cacti, tiltable Big Dripleaf platforms, and conditional solid Powder Snow support
 * beneath the player's feet when wearing Snow Boots.
 */
function appendBlockBoxes(
  out: AABBBox[],
  x: number,
  y: number,
  z: number,
  id: BlockId,
  meta: number,
  powderSnowSolid = false,
): void {
  if (id === BlockId.POWDER_SNOW) {
    if (powderSnowSolid) {
      out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
    }
    return;
  }

  if (!isBlockSolidAt(id, meta)) return;

  if (isSlabBlock(id)) {
    const slabType = meta & 3;
    if (slabType === 0) {
      out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 0.5, maxZ: z + 1 });
    } else if (slabType === 1) {
      out.push({ minX: x, minY: y + 0.5, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
    } else {
      out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
    }
    return;
  }

  if (isStairBlock(id)) {
    const facing = meta & 3;
    const upsideDown = (meta & 4) !== 0;

    // Full-width base half (bottom for upright stairs, top for upside-down stairs)
    if (upsideDown) {
      out.push({ minX: x, minY: y + 0.5, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
    } else {
      out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 0.5, maxZ: z + 1 });
    }

    // Half-depth ascending step aligned to `facing` (0=N -Z, 1=E +X, 2=S +Z, 3=W -X)
    const stepMinY = upsideDown ? y : y + 0.5;
    const stepMaxY = upsideDown ? y + 0.5 : y + 1;
    let sx0 = x;
    let sx1 = x + 1;
    let sz0 = z;
    let sz1 = z + 1;
    if (facing === 0) sz1 = z + 0.5;
    else if (facing === 1) sx0 = x + 0.5;
    else if (facing === 2) sz0 = z + 0.5;
    else if (facing === 3) sx1 = x + 0.5;

    out.push({ minX: sx0, minY: stepMinY, minZ: sz0, maxX: sx1, maxY: stepMaxY, maxZ: sz1 });
    return;
  }

  if (id === BlockId.IRON_TRAPDOOR || id === BlockId.OAK_TRAPDOOR) {
    // Closed trapdoor (isBlockSolidAt already verified (meta & 4) === 0):
    // 3/16-thick slab at bottom ((meta & 8) === 0) or top ((meta & 8) !== 0)
    const isTop = (meta & 0x08) !== 0;
    out.push({
      minX: x,
      minY: isTop ? y + 13 / 16 : y,
      minZ: z,
      maxX: x + 1,
      maxY: isTop ? y + 1 : y + 3 / 16,
      maxZ: z + 1,
    });
    return;
  }

  if (id === BlockId.RED_BED) {
    out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 9 / 16, maxZ: z + 1 });
    return;
  }
  if (id === BlockId.DAYLIGHT_DETECTOR) {
    out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 6 / 16, maxZ: z + 1 });
    return;
  }
  if (id === BlockId.CAMPFIRE) {
    out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 7 / 16, maxZ: z + 1 });
    return;
  }
  if (id === BlockId.SCULK_SENSOR) {
    out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 0.5, maxZ: z + 1 });
    return;
  }
  if (id === BlockId.FARMLAND) {
    out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 15 / 16, maxZ: z + 1 });
    return;
  }
  if (id === BlockId.CACTUS) {
    // 1/16 inset so player can brush against spines and trigger cactus contact hazard
    out.push({
      minX: x + 1 / 16,
      minY: y,
      minZ: z + 1 / 16,
      maxX: x + 15 / 16,
      maxY: y + 1,
      maxZ: z + 15 / 16,
    });
    return;
  }
  if (id === BlockId.BIG_DRIPLEAF) {
    out.push({ minX: x, minY: y + 0.84, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
    return;
  }

  out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
}

/**
 * First- and Third-Person voxel player controller with:
 * - 0.6×1.8 AABB, eye height 1.62 (smoothly lowers to 1.32 when sneaking)
 * - Unloaded-chunk freeze & void floor clamp (`MIN_Y - 80`) preventing void fall-through
 * - 3 camera modes (`'first'`, `'third_back'`, `'third_front'`) with 5-ray solid-only wall-clip prevention
 * - Sprinting (`Ctrl` or double-tap `W`), Speed/Slowness/JumpBoost/SlowFalling/DolphinsGrace modifiers
 * - Accurate `fallDistance` accumulation, landing callbacks (with Slime/Bed bounce), and hurt knockback
 * - Hazard overlap telemetry (`inLava`, `eyesInLava`, `inFire`, `onCampfire`, `onMagmaBlock`,
 *   `touchingCactus`, `eyesInOpaqueBlock`, `inPowderSnow`, `eyesInPowderSnow`, `inCobweb`, `onHoneyBlock`)
 * - Swept/stepped per-axis sub-block collision + 0.55-block smooth step-up + sneak edge protection
 * - Water buoyancy, Lava thick drag, Cobweb drag, Honey slowdown/wall-slide, Powder Snow & Snow Boots,
 *   Ladder + Cave Vine climbing, Creative flight, Spyglass zoom, LootTable mining & ItemEntity drops!
 */
export class PlayerController {
  public posX: number;
  public posY: number;
  public posZ: number;

  public velX = 0;
  public velY = 0;
  public velZ = 0;

  public yaw: number;
  public pitch: number;
  public gameMode: GameMode;
  public cameraMode: CameraMode = 'first';

  public grounded = false;
  public isSneaking = false;
  public isSprinting = false;
  public isFlying = false;
  public inWater = false;
  public eyesInWater = false;
  /** True when the actual rendered camera position is submerged in water (differs from `eyesInWater` in 3rd-person). */
  public cameraInWater = false;
  /** True when the player's eye voxel sits inside an opaque full cube (suffocation + X-ray fog guard). */
  public eyesInOpaqueBlock = false;
  /** True when the rendered camera sits inside an opaque full cube. */
  public cameraInOpaqueBlock = false;
  /** True when the player's eye voxel sits inside `BlockId.POWDER_SNOW` (dense icy-white snow fog). */
  public eyesInPowderSnow = false;
  /** Last resolved world-space camera position from `applyToCamera`. */
  public lastCameraPos: Vec3 = [0, 0, 0];

  /** True while holding right-click with `BlockId.SPYGLASS` selected. */
  public isSpyglassActive = false;

  // Phase 4 & MC 1.17 movement / hazard state
  /** When true, `POWDER_SNOW` behaves as a solid surface beneath feet and prevents freezing. */
  public wearingSnowBoots = false;
  /** True while player's collision volume intersects `BlockId.POWDER_SNOW`. */
  public inPowderSnow = false;
  /** Freezing progression in `0..1` (ramps over 7s inside Powder Snow without leather gear; thaws over 3.5s). */
  public freezeProgress = 0;
  /** True while player's collision volume overlaps `BlockId.CAVE_VINES`. */
  public onCaveVine = false;
  /** True while player overlaps any climbable block (`LADDER` or `CAVE_VINES`). */
  public onClimbable = false;
  /** True while player overlaps `BlockId.LAVA`. */
  public inLava = false;
  /** True while player's eye voxel is inside `BlockId.LAVA`. */
  public eyesInLava = false;
  /** True while player overlaps `BlockId.FIRE`. */
  public inFire = false;
  /** True while player overlaps or stands on a lit `BlockId.CAMPFIRE`. */
  public onCampfire = false;
  /** True while standing directly on `BlockId.MAGMA_BLOCK`. */
  public onMagmaBlock = false;
  /** True while player AABB brushes against `BlockId.CACTUS`. */
  public touchingCactus = false;
  /** True while player overlaps `BlockId.COBWEB`. */
  public inCobweb = false;
  /** True while standing on `BlockId.HONEY_BLOCK`. */
  public onHoneyBlock = false;
  /** True while airborne and sliding alongside a `BlockId.HONEY_BLOCK` wall. */
  public slidingOnHoney = false;

  /** Supporting block ID directly beneath feet when grounded (or `AIR`). */
  public standingOnBlockId: BlockId = BlockId.AIR;
  /** Supporting block meta directly beneath feet when grounded. */
  public standingOnBlockMeta = 0;
  /** World voxel coordinates of supporting block beneath feet when grounded, or null. */
  public standingOnBlockPos: Vec3 | null = null;

  /** Accumulated downward fall distance in blocks (consumed & reset on landing). */
  public fallDistance = 0;
  /** Horizontal speed magnitude in blocks/sec (for Viewmodel/Avatar animations). */
  public horizSpeed = 0;
  /** Horizontal distance traversed since last exhaustion read (`consumeMovedHorizDist`). */
  public lastMovedHorizDist = 0;
  /** Set true whenever the player executes a jump (`consumeJumped`). */
  public jumpedThisTick = false;
  /** Last frame's angular yaw/pitch deltas (radians) for Viewmodel look-lag inertia. */
  public lookDeltaX = 0;
  public lookDeltaY = 0;

  /** Current interpolated eye height above feet (1.32..1.62). */
  public currentEyeHeight = PLAYER_EYE_HEIGHT_STAND;

  /** Current voxel under crosshair within reach, or null. */
  public targetHit: RaycastHit | null = null;
  /** Progressive mining ratio in 0..1 (consumed by EffectsRenderer & HUD). */
  public miningProgress = 0;
  /** World coordinates of the block currently being mined, or null. */
  public miningTarget: Vec3 | null = null;

  /** Optional direct swing callback fired on punch, break, place, interact, or item use. */
  public onHandSwing?: () => void;
  /** Optional direct landing callback (in addition to `world.onLanded`). */
  public onLanded?: (
    fallDistance: number,
    landedBlockId: BlockId,
    landedMeta: number,
  ) => LandingCallbackResult | void;

  private modifiers: PlayerModifiers = { ...DEFAULT_PLAYER_MODIFIERS };
  private miningElapsed = 0;
  private mineCooldown = 0;
  private placeCooldown = 0;

  private elapsedTime = 0;
  private lastSpacePressTime = -10;
  private lastForwardPressTime = -10;
  private wasForwardDown = false;
  private lastWorldAccess: PlayerWorldAccess | null = null;
  private readonly boxScratch: AABBBox[] = [];

  constructor(options: PlayerControllerOptions = {}) {
    const startPos = options.position ?? [0.5, 24, 0.5];
    this.posX = startPos[0];
    this.posY = startPos[1];
    this.posZ = startPos[2];
    this.yaw = options.yaw ?? 0;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, options.pitch ?? 0));
    this.gameMode = options.gameMode ?? 'survival';
    this.wearingSnowBoots = options.wearingSnowBoots ?? false;
    this.cameraMode = options.cameraMode ?? 'first';
    this.lastCameraPos = [this.posX, this.posY + this.currentEyeHeight, this.posZ];
  }

  /** Alias for `isSprinting` for telemetry & Viewmodel callers. */
  public get sprinting(): boolean {
    return this.isSprinting;
  }

  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
  }

  /** Updates active movement, status-effect, death, and damage-tilt modifiers. */
  public setModifiers(mods: Partial<PlayerModifiers>): void {
    Object.assign(this.modifiers, mods);
    if (this.modifiers.isDead) {
      this.resetMining();
      this.isSprinting = false;
      this.velX = 0;
      this.velY = 0;
      this.velZ = 0;
      this.fallDistance = 0;
    }
  }

  public getModifiers(): Readonly<PlayerModifiers> {
    return this.modifiers;
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
  }

  /** Cycles perspective `'first' -> 'third_back' -> 'third_front' -> 'first'` (F5). */
  public cycleCameraMode(): CameraMode {
    if (this.cameraMode === 'first') {
      this.cameraMode = 'third_back';
    } else if (this.cameraMode === 'third_back') {
      this.cameraMode = 'third_front';
    } else {
      this.cameraMode = 'first';
    }
    return this.cameraMode;
  }

  /** Returns true when Spyglass optical zoom & reticle should engage (first-person only). */
  public isSpyglassZoomActive(): boolean {
    return this.isSpyglassActive && this.cameraMode === 'first';
  }

  /** Consumes and resets accumulated horizontal distance moved (for Survival exhaustion). */
  public consumeMovedHorizDist(): number {
    const d = this.lastMovedHorizDist;
    this.lastMovedHorizDist = 0;
    return d;
  }

  /** Consumes and resets the jump flag (for Survival jump exhaustion). */
  public consumeJumped(): boolean {
    const j = this.jumpedThisTick;
    this.jumpedThisTick = false;
    return j;
  }

  /** Consumes and resets per-frame angular look deltas `(dYaw, dPitch)` for Viewmodel sway inertia. */
  public consumeLookDelta(): { dYaw: number; dPitch: number } {
    const out = { dYaw: this.lookDeltaX, dPitch: this.lookDeltaY };
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    return out;
  }

  /** Applies an instantaneous velocity impulse (e.g., hurt or TNT explosion knockback). */
  public applyKnockback(vx: number, vy: number, vz: number): void {
    if (this.modifiers.isDead) return;
    this.velX += vx;
    this.velY += vy;
    this.velZ += vz;
    if (vy > 0.05) {
      this.grounded = false;
    }
  }

  public getPosition(): Vec3 {
    return [this.posX, this.posY, this.posZ];
  }

  public setPosition(pos: Vec3): void {
    this.posX = pos[0];
    this.posY = Math.max(HARD_VOID_FLOOR_Y, pos[1]);
    this.posZ = pos[2];
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.fallDistance = 0;
    this.grounded = false;
  }

  /** Integer voxel coordinates containing the player's feet (for pressure plates & redstone ore). */
  public getFootBlock(): Vec3 {
    return [
      Math.floor(this.posX),
      Math.floor(this.posY + 0.05),
      Math.floor(this.posZ),
    ];
  }

  /**
   * Smoothly pushes the player by `(dx, dy, dz)` (e.g. when moved by an extending piston).
   * Resolves solid world walls when world access is available so the player is not shoved into blocks.
   */
  public nudge(
    dx: number,
    dy: number,
    dz: number,
    world: PlayerWorldAccess | null = this.lastWorldAccess,
  ): void {
    if (dx === 0 && dy === 0 && dz === 0) return;
    if (dy > 0) {
      this.grounded = false;
      this.velY = Math.max(this.velY, 0);
    }
    if (world) {
      this.moveAndCollide(dx, dy, dz, false, world);
    } else {
      this.posX += dx;
      this.posY = Math.max(HARD_VOID_FLOOR_Y, this.posY + dy);
      this.posZ += dz;
    }
  }

  public getVelocity(): Vec3 {
    return [this.velX, this.velY, this.velZ];
  }

  public resetVelocity(): void {
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.fallDistance = 0;
  }

  public setRotation(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch));
  }

  public setGameMode(mode: GameMode): void {
    this.gameMode = mode;
    if (mode !== 'creative') {
      this.isFlying = false;
    }
  }

  public getEyePosition(): Vec3 {
    return [this.posX, this.posY + this.currentEyeHeight, this.posZ];
  }

  /** Unit look direction vector matching Three.js Euler(pitch, yaw, 0, 'YXZ'). */
  public getLookDirection(): Vec3 {
    const cosPitch = Math.cos(this.pitch);
    return [
      -Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * cosPitch,
    ];
  }

  /**
   * Synchronizes a Three.js PerspectiveCamera (or compatible object) with the active
   * `cameraMode` (`'first'`, `'third_back'`, `'third_front'`), including `hurtTilt` roll
   * and 5-ray solid-only wall-clip collision in third-person modes.
   */
  public applyToCamera(
    camera: CameraLike,
    world: PlayerWorldAccess | null = this.lastWorldAccess,
  ): void {
    const eyeX = this.posX;
    const eyeY = this.posY + this.currentEyeHeight;
    const eyeZ = this.posZ;
    const tilt = this.modifiers.hurtTilt;

    let camX = eyeX;
    let camY = eyeY;
    let camZ = eyeZ;

    camera.rotation.order = 'YXZ';

    if (this.cameraMode === 'first') {
      camera.position.set(eyeX, eyeY, eyeZ);
      camera.rotation.y = this.yaw;
      camera.rotation.x = this.pitch;
      camera.rotation.z = tilt;
    } else {
      const [lx, ly, lz] = this.getLookDirection();
      const sign = this.cameraMode === 'third_back' ? -1 : 1;
      const dx = lx * sign;
      const dy = ly * sign;
      const dz = lz * sign;

      let dist = THIRD_PERSON_MAX_DIST;
      if (world) {
        // Right & Up basis vectors perpendicular to look direction for 5-ray frustum anti-clip sweep
        const rx = Math.cos(this.yaw);
        const rz = -Math.sin(this.yaw);
        // U = R × L (exact unit vector when R=(rx,0,rz) and L=(lx,ly,lz) are orthonormal)
        const ux = -rz * ly;
        const uy = rz * lx - rx * lz;
        const uz = rx * ly;

        const solidOnlyGetBlock = (bx: number, by: number, bz: number): BlockId => {
          const id = world.getBlock(bx, by, bz);
          if (id === BlockId.AIR) return BlockId.AIR;
          const meta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
          return isBlockSolidAt(id, meta) ? id : BlockId.AIR;
        };

        const offsets: ReadonlyArray<[number, number]> = [
          [0, 0],
          [THIRD_PERSON_RAY_SPREAD, THIRD_PERSON_RAY_SPREAD],
          [-THIRD_PERSON_RAY_SPREAD, THIRD_PERSON_RAY_SPREAD],
          [THIRD_PERSON_RAY_SPREAD, -THIRD_PERSON_RAY_SPREAD],
          [-THIRD_PERSON_RAY_SPREAD, -THIRD_PERSON_RAY_SPREAD],
        ];
        const dirVec: Vec3 = [dx, dy, dz];

        for (let i = 0; i < offsets.length; i++) {
          const [or, ou] = offsets[i];
          const origin: Vec3 = [
            eyeX + rx * or + ux * ou,
            eyeY + uy * ou,
            eyeZ + rz * or + uz * ou,
          ];
          const hit = raycastVoxel(origin, dirVec, solidOnlyGetBlock, THIRD_PERSON_MAX_DIST);
          if (hit) {
            const safeDist = Math.max(THIRD_PERSON_MIN_DIST, hit.distance - THIRD_PERSON_CLIP_MARGIN);
            if (safeDist < dist) {
              dist = safeDist;
            }
          }
        }
      }

      camX = eyeX + dx * dist;
      camY = eyeY + dy * dist;
      camZ = eyeZ + dz * dist;
      camera.position.set(camX, camY, camZ);

      if (this.cameraMode === 'third_back') {
        camera.rotation.y = this.yaw;
        camera.rotation.x = this.pitch;
        camera.rotation.z = tilt;
      } else {
        // 'third_front': look back toward the player's face
        camera.rotation.y = this.yaw + Math.PI;
        camera.rotation.x = -this.pitch;
        camera.rotation.z = -tilt;
      }
    }

    this.lastCameraPos = [camX, camY, camZ];
    if (world) {
      const camBlock = world.getBlock(Math.floor(camX), Math.floor(camY), Math.floor(camZ));
      this.cameraInWater = camBlock === BlockId.WATER;
      const camDef = getBlockDef(camBlock);
      this.cameraInOpaqueBlock = camDef.opaque && camDef.solid && camDef.shape === 'cube';
    } else {
      this.cameraInWater = this.eyesInWater;
      this.cameraInOpaqueBlock = this.eyesInOpaqueBlock;
    }
  }

  /**
   * Returns true if the unit cube `[bx, bx+1] × [by, by+1] × [bz, bz+1]`
   * overlaps the player's collision AABB.
   */
  public doesBlockIntersectPlayer(bx: number, by: number, bz: number): boolean {
    const margin = 1e-4;
    const pMinX = this.posX - PLAYER_HALF_WIDTH + margin;
    const pMaxX = this.posX + PLAYER_HALF_WIDTH - margin;
    const pMinY = this.posY + margin;
    const pMaxY = this.posY + PLAYER_HEIGHT - margin;
    const pMinZ = this.posZ - PLAYER_HALF_WIDTH + margin;
    const pMaxZ = this.posZ + PLAYER_HALF_WIDTH - margin;

    return (
      pMaxX > bx &&
      pMinX < bx + 1 &&
      pMaxY > by &&
      pMinY < by + 1 &&
      pMaxZ > bz &&
      pMinZ < bz + 1
    );
  }

  /** Returns true if a placed block `(blockId, meta)` at `(bx, by, bz)` overlaps the player's AABB. */
  private doesPlacedShapeIntersectPlayer(
    bx: number,
    by: number,
    bz: number,
    blockId: BlockId,
    meta: number,
  ): boolean {
    this.boxScratch.length = 0;
    appendBlockBoxes(this.boxScratch, bx, by, bz, blockId, meta);
    if (this.boxScratch.length === 0) return false;

    const margin = 1e-4;
    const pMinX = this.posX - PLAYER_HALF_WIDTH + margin;
    const pMaxX = this.posX + PLAYER_HALF_WIDTH - margin;
    const pMinY = this.posY + margin;
    const pMaxY = this.posY + PLAYER_HEIGHT - margin;
    const pMinZ = this.posZ - PLAYER_HALF_WIDTH + margin;
    const pMaxZ = this.posZ + PLAYER_HALF_WIDTH - margin;

    for (const b of this.boxScratch) {
      if (
        pMaxX > b.minX &&
        pMinX < b.maxX &&
        pMaxY > b.minY &&
        pMinY < b.maxY &&
        pMaxZ > b.minZ &&
        pMinZ < b.maxZ
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Per-frame player update: handles desktop PointerLock & virtual touch look/movement,
   * unloaded-chunk safety, sprinting, status-effect modifiers, fall-distance & landing bounce,
   * Spyglass zoom, slab/stair step-up collision, water/lava/cobweb/honey/Powder Snow/ladder/vine
   * physics, hazard telemetry, creative flight, raycasting, LootTable mining, and interaction.
   */
  public update(
    rawDt: number,
    input: InputManager,
    inventory: Inventory,
    world: PlayerWorldAccess,
  ): void {
    this.lastWorldAccess = world;
    const dt = Math.max(0, Math.min(rawDt, MAX_PHYSICS_DT));
    this.elapsedTime += dt;

    // Freeze everything cleanly while dead
    if (this.modifiers.isDead) {
      this.resetMining();
      this.isSprinting = false;
      this.horizSpeed = 0;
      this.velX = 0;
      this.velY = 0;
      this.velZ = 0;
      this.lookDeltaX = 0;
      this.lookDeltaY = 0;
      if (this.isSpyglassActive) {
        this.isSpyglassActive = false;
        world.onSpyglassChange?.(false);
      }
      this.updateEnvironmentAndHazards(dt, world);
      return;
    }

    // Accept both desktop PointerLock and Mobile Touch virtual controls seamlessly
    const active =
      typeof input.isGameplayActive === 'function'
        ? input.isGameplayActive()
        : input.isPointerLocked();

    // 1. Hotbar selection & Spyglass zoom state
    if (active) {
      const wheelSteps = input.consumeWheelSteps();
      if (wheelSteps !== 0) {
        inventory.scrollHotbar(wheelSteps);
      }
      for (let slot = 0; slot < 9; slot++) {
        if (input.consumeKeyPress(`Digit${slot + 1}`)) {
          inventory.selectHotbar(slot);
        }
      }
    }

    const selectedNow = inventory.getSelectedSlot();
    const wantsSpyglass =
      active && selectedNow.blockId === BlockId.SPYGLASS && input.rightDown;
    if (wantsSpyglass !== this.isSpyglassActive) {
      this.isSpyglassActive = wantsSpyglass;
      world.onSpyglassChange?.(wantsSpyglass);
    }

    // 2. Mouse / Touch look & Creative flight toggle
    if (active) {
      const { dx, dy } = input.consumeMouseDelta();
      if (dx !== 0 || dy !== 0) {
        const sens =
          this.isSpyglassActive && this.cameraMode === 'first'
            ? MOUSE_SENSITIVITY * SPYGLASS_SENSITIVITY_MULT
            : MOUSE_SENSITIVITY;
        const dYaw = -dx * sens;
        const dPitch = -dy * sens;
        this.yaw += dYaw;
        if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
        if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
        this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch + dPitch));
        this.lookDeltaX = dYaw;
        this.lookDeltaY = dPitch;
      } else {
        this.lookDeltaX = 0;
        this.lookDeltaY = 0;
      }

      if (this.gameMode === 'creative') {
        if (input.consumeKeyPress('KeyF')) {
          this.isFlying = !this.isFlying;
          this.velY = 0;
          this.fallDistance = 0;
        }
        if (input.consumeKeyPress('Space')) {
          if (this.elapsedTime - this.lastSpacePressTime <= DOUBLE_TAP_SPACE_WINDOW) {
            this.isFlying = !this.isFlying;
            this.velY = 0;
            this.fallDistance = 0;
            this.lastSpacePressTime = -10;
          } else {
            this.lastSpacePressTime = this.elapsedTime;
          }
        }
      } else {
        input.consumeKeyPress('KeyF');
        input.consumeKeyPress('Space');
      }
    } else {
      this.lookDeltaX = 0;
      this.lookDeltaY = 0;
      this.resetMining();
    }

    // 3. Environment immersion, climbables, eye occlusion & hazard checks
    this.updateEnvironmentAndHazards(dt, world);

    // 4. Movement, Sneak & Sprint state
    const sneaking = active && input.sneak && !this.isFlying;
    this.isSneaking = sneaking;

    const targetEyeHeight = sneaking ? PLAYER_EYE_HEIGHT_SNEAK : PLAYER_EYE_HEIGHT_STAND;
    const eyeAlpha = 1 - Math.exp(-18 * dt);
    this.currentEyeHeight += (targetEyeHeight - this.currentEyeHeight) * eyeAlpha;

    let moveForward = 0;
    let moveRight = 0;
    if (active) {
      if (typeof input.getMoveAxes === 'function') {
        const axes = input.getMoveAxes();
        moveForward = axes.forward;
        moveRight = axes.right;
      } else {
        if (input.forward) moveForward += 1;
        if (input.backward) moveForward -= 1;
        if (input.right) moveRight += 1;
        if (input.left) moveRight -= 1;
        const inputLen = Math.hypot(moveForward, moveRight);
        if (inputLen > 1) {
          moveForward /= inputLen;
          moveRight /= inputLen;
        }
      }
    }

    // Sprint detection: Ctrl held OR double-tap KeyW while moving forward
    const forwardKeyDown = active && input.isKeyDown('KeyW');
    if (forwardKeyDown && !this.wasForwardDown) {
      if (this.elapsedTime - this.lastForwardPressTime <= DOUBLE_TAP_SPRINT_WINDOW) {
        this.isSprinting = true;
        this.lastForwardPressTime = -10;
      } else {
        this.lastForwardPressTime = this.elapsedTime;
      }
    }
    this.wasForwardDown = forwardKeyDown;

    const ctrlHeld =
      active && (input.isKeyDown('ControlLeft') || input.isKeyDown('ControlRight'));
    if (ctrlHeld && moveForward > 0.2) {
      this.isSprinting = true;
    }

    const canActuallySprint =
      active &&
      moveForward > 0.2 &&
      !sneaking &&
      !this.isFlying &&
      this.modifiers.canSprint &&
      !this.modifiers.usingItem &&
      !this.inCobweb &&
      !this.inLava &&
      !(this.inPowderSnow && !this.wearingSnowBoots) &&
      (!this.inWater || this.eyesInWater || this.modifiers.dolphinsGrace);

    if (!canActuallySprint) {
      this.isSprinting = false;
    }

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const wishX = fwdX * moveForward + rightX * moveRight;
    const wishZ = fwdZ * moveForward + rightZ * moveRight;

    // Effective speed and jump multipliers from status effects, item use & blocks
    const statusSpeedMult = Math.max(0, this.modifiers.speedMult);
    const itemUseMult = this.modifiers.usingItem ? USING_ITEM_SPEED_MULT : 1.0;
    const honeyMult = this.onHoneyBlock ? HONEY_SPEED_MULT : 1.0;
    const sprintMult = this.isSprinting ? SPRINT_SPEED_MULT : 1.0;
    const jumpVelocity = this.computeJumpVelocity();

    const columnLoaded = this.isColumnLoaded(this.posX, this.posZ, world);

    // 5. Velocity integration
    if (this.isFlying && this.gameMode === 'creative') {
      const flySpeed = FLY_SPEED * (ctrlHeld ? 1.45 : 1.0);
      const targetVx = wishX * flySpeed;
      const targetVz = wishZ * flySpeed;
      let targetVy = 0;
      if (active) {
        if (input.jump) targetVy += FLY_VERTICAL_SPEED;
        if (input.sneak) targetVy -= FLY_VERTICAL_SPEED;
      }

      const flyBlend = 1 - Math.exp(-14 * dt);
      this.velX += (targetVx - this.velX) * flyBlend;
      this.velY += (targetVy - this.velY) * flyBlend;
      this.velZ += (targetVz - this.velZ) * flyBlend;
      this.fallDistance = 0;
    } else if (!columnLoaded) {
      // Bug #1 safeguard: freeze gravity & horizontal drift while player's chunk streams in
      this.velX *= Math.exp(-12 * dt);
      this.velZ *= Math.exp(-12 * dt);
      if (this.velY < 0) this.velY = 0;
      this.fallDistance = 0;
    } else if (this.inCobweb) {
      const maxSpeed = WALK_SPEED * COBWEB_SPEED_MULT * statusSpeedMult * itemUseMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const webBlend = 1 - Math.exp(-14 * dt);
      this.velX += (targetVx - this.velX) * webBlend;
      this.velZ += (targetVz - this.velZ) * webBlend;

      if (active && input.jump && this.grounded) {
        this.velY = jumpVelocity * 0.42;
        this.grounded = false;
        this.jumpedThisTick = true;
      } else {
        this.velY = Math.max(COBWEB_MAX_FALL_SPEED, this.velY + GRAVITY * 0.15 * dt);
      }
      this.fallDistance = 0;
    } else if (this.inLava) {
      const maxSpeed = LAVA_MOVE_SPEED * statusSpeedMult * itemUseMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const lavaBlend = 1 - Math.exp(-7 * dt);
      this.velX += (targetVx - this.velX) * lavaBlend;
      this.velZ += (targetVz - this.velZ) * lavaBlend;

      if (active && input.jump) {
        this.velY = Math.min(LAVA_SWIM_UP_SPEED, this.velY + 14.0 * dt);
      } else {
        this.velY = Math.max(LAVA_MAX_SINK_SPEED, this.velY + LAVA_GRAVITY * dt);
      }
      this.fallDistance = 0;
    } else if (this.inWater) {
      // Note: StatusEffects.getModifiers(inWater) already applies Dolphin's Grace 2.4x to statusSpeedMult!
      const swimMult = (this.isSprinting ? 1.25 : 1.0) * statusSpeedMult * itemUseMult;
      const targetVx = wishX * WATER_MOVE_SPEED * swimMult;
      const targetVz = wishZ * WATER_MOVE_SPEED * swimMult;
      const waterBlend = 1 - Math.exp(-8 * dt);
      this.velX += (targetVx - this.velX) * waterBlend;
      this.velZ += (targetVz - this.velZ) * waterBlend;

      if (active && input.jump) {
        const headAboveWater =
          world.getBlock(
            Math.floor(this.posX),
            Math.floor(this.posY + PLAYER_HEIGHT - 0.1),
            Math.floor(this.posZ),
          ) !== BlockId.WATER;
        if (headAboveWater && this.velY >= 0 && this.velY < WATER_SURFACE_HOP_SPEED) {
          this.velY = Math.min(WATER_SURFACE_HOP_SPEED, this.velY + WATER_SWIM_UP_ACCEL * dt);
        } else {
          this.velY = Math.min(WATER_MAX_UP_SPEED, this.velY + WATER_SWIM_UP_ACCEL * dt);
        }
      } else {
        this.velY += WATER_GRAVITY * dt;
        this.velY *= Math.exp(-3.5 * dt);
        if (this.velY < WATER_MAX_SINK_SPEED) {
          this.velY = WATER_MAX_SINK_SPEED;
        }
      }
      this.fallDistance = 0;
    } else if (this.onClimbable) {
      // Ladder & Cave Vine climbing: gravity neutralized; Space or Forward climbs (+3.2 m/s);
      // holding Shift holds vertical position cleanly!
      const maxSpeed =
        (sneaking ? SNEAK_SPEED : WALK_SPEED * CLIMB_MOVE_MULT) * statusSpeedMult * itemUseMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const climbHorizBlend = 1 - Math.exp(-12 * dt);
      this.velX += (targetVx - this.velX) * climbHorizBlend;
      this.velZ += (targetVz - this.velZ) * climbHorizBlend;

      if (sneaking) {
        this.velY = 0;
      } else if (active && (input.jump || moveForward > 0.15)) {
        const climbBlend = 1 - Math.exp(-18 * dt);
        this.velY += (CLIMB_SPEED - this.velY) * climbBlend;
        this.grounded = false;
      } else {
        const targetVy = this.grounded ? 0 : CLIMB_DESCEND_SPEED;
        const descendBlend = 1 - Math.exp(-14 * dt);
        this.velY += (targetVy - this.velY) * descendBlend;
      }
      this.fallDistance = 0;
    } else if (this.inPowderSnow && !this.wearingSnowBoots) {
      // Powder Snow without Snow Boots: slow sinking (25% gravity, max -1.2 m/s),
      // horizontal movement slowed to 0.38x, fall impact damped cleanly, soft wading jump
      const maxSpeed =
        (sneaking ? SNEAK_SPEED : WALK_SPEED) * POWDER_SNOW_SPEED_MULT * statusSpeedMult * itemUseMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const snowBlend = 1 - Math.exp(-12 * dt);
      this.velX += (targetVx - this.velX) * snowBlend;
      this.velZ += (targetVz - this.velZ) * snowBlend;

      if (this.velY < POWDER_SNOW_MAX_SINK_SPEED) {
        this.velY = POWDER_SNOW_MAX_SINK_SPEED;
      }

      if (active && input.jump) {
        if (this.grounded) {
          this.velY = POWDER_SNOW_WADE_JUMP_VELOCITY;
          this.grounded = false;
          this.jumpedThisTick = true;
        } else {
          this.velY = Math.min(2.6, this.velY + 14.0 * dt);
        }
      } else {
        this.velY += GRAVITY * POWDER_SNOW_GRAVITY_MULT * dt;
        if (this.velY < POWDER_SNOW_MAX_SINK_SPEED) {
          this.velY = POWDER_SNOW_MAX_SINK_SPEED;
        }
      }
      this.fallDistance = 0;
    } else if (this.inPowderSnow && this.wearingSnowBoots) {
      // Inside Powder Snow while wearing Snow Boots: normal movement & hold Space to climb right out
      const maxSpeed =
        (sneaking ? SNEAK_SPEED : WALK_SPEED * sprintMult) * statusSpeedMult * itemUseMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const blend = 1 - Math.exp(-14 * dt);
      this.velX += (targetVx - this.velX) * blend;
      this.velZ += (targetVz - this.velZ) * blend;

      if (active && input.jump) {
        this.velY = Math.max(this.velY, POWDER_SNOW_BOOTS_CLIMB_SPEED);
        this.grounded = false;
        this.jumpedThisTick = true;
      } else {
        this.velY += GRAVITY * 0.5 * dt;
        if (this.velY < -6.0) {
          this.velY = -6.0;
        }
      }
      this.fallDistance = 0;
    } else {
      const baseSpeed = sneaking ? SNEAK_SPEED : WALK_SPEED * sprintMult;
      const maxSpeed = baseSpeed * statusSpeedMult * itemUseMult * honeyMult;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const accelRate = this.grounded ? 18 : 7.5;
      const blend = 1 - Math.exp(-accelRate * dt);
      this.velX += (targetVx - this.velX) * blend;
      this.velZ += (targetVz - this.velZ) * blend;

      if (this.grounded && active && input.jump) {
        this.velY = jumpVelocity * (this.onHoneyBlock ? HONEY_JUMP_MULT : 1.0);
        this.grounded = false;
        this.jumpedThisTick = true;
      }

      if (this.modifiers.slowFalling) {
        this.velY += GRAVITY * SLOW_FALLING_GRAVITY_MULT * dt;
        if (this.velY < SLOW_FALLING_MAX_FALL_SPEED) {
          this.velY = SLOW_FALLING_MAX_FALL_SPEED;
        }
        this.fallDistance = 0;
      } else {
        this.velY += GRAVITY * dt;
        if (this.velY < TERMINAL_FALL_SPEED) {
          this.velY = TERMINAL_FALL_SPEED;
        }
      }

      // Authentic Honey Block wall-sliding slows descent and resets fall distance
      if (this.slidingOnHoney && this.velY < HONEY_WALL_SLIDE_SPEED) {
        this.velY = HONEY_WALL_SLIDE_SPEED;
        this.fallDistance = 0;
      }
    }

    // 6. Stepped per-axis sub-block AABB collision + automatic 0.55-block slab/stair step-up + fall tracking
    const prevX = this.posX;
    const prevY = this.posY;
    const prevZ = this.posZ;
    const wasGrounded = this.grounded;

    this.moveAndCollide(
      this.velX * dt,
      this.velY * dt,
      this.velZ * dt,
      sneaking,
      world,
    );

    // Clamp to hard void floor so posY can never diverge to -Infinity
    if (this.posY < HARD_VOID_FLOOR_Y) {
      this.posY = HARD_VOID_FLOOR_Y;
      if (this.velY < 0) this.velY = 0;
    }

    // Track horizontal displacement & speed
    const movedHoriz = Math.hypot(this.posX - prevX, this.posZ - prevZ);
    this.horizSpeed = dt > 1e-5 ? movedHoriz / dt : 0;
    if (!this.isFlying) {
      this.lastMovedHorizDist += movedHoriz;
    }

    // Update supporting block under feet & resolve landing fall distance
    this.updateStandingBlock(world);
    const actualDy = this.posY - prevY;
    const negatesFall =
      this.isFlying ||
      this.inWater ||
      this.inLava ||
      this.inPowderSnow ||
      this.inCobweb ||
      this.onClimbable ||
      this.slidingOnHoney ||
      this.modifiers.slowFalling;

    if (negatesFall) {
      this.fallDistance = 0;
    } else if (!this.grounded) {
      if (actualDy < 0) {
        this.fallDistance += -actualDy;
      } else if (actualDy > 0.05) {
        // Ascending resets downward accumulation cleanly
        this.fallDistance = 0;
      }
    } else if (!wasGrounded && this.grounded) {
      // Transitioned from airborne -> grounded: notify SurvivalVitals / bounce handler!
      const impactDist = this.fallDistance + (actualDy < 0 ? -actualDy : 0);
      this.fallDistance = 0;
      if (impactDist > 0.25) {
        const resA = this.onLanded?.(impactDist, this.standingOnBlockId, this.standingOnBlockMeta);
        const resB = world.onLanded?.(impactDist, this.standingOnBlockId, this.standingOnBlockMeta);
        const bounce = resA?.bounceVelY ?? resB?.bounceVelY;
        if (bounce !== undefined && bounce > 0 && !sneaking) {
          this.velY = bounce;
          this.grounded = false;
        }
      }
    } else if (this.grounded) {
      this.fallDistance = 0;
    }

    // 7. Voxel raycast from eyes (always from player eyes, even in 3rd-person, matching MC!)
    // Use fluid-inclusive source raycast when holding an empty BUCKET so deep Water/Lava surfaces scoop accurately.
    const selectedForRay = inventory.getSelectedSlot();
    this.targetHit = raycastVoxel(
      this.getEyePosition(),
      this.getLookDirection(),
      world.getBlock,
      PLAYER_REACH,
      selectedForRay.blockId === BlockId.BUCKET
        ? { includeFluids: true, getMeta: world.getMeta }
        : undefined,
    );

    // 8. Block interaction (LootTable mining, tools, Redstone/Cave/MC1.17 interact, slab merge, placement)
    if (active) {
      this.updateBlockInteraction(dt, input, inventory, world);
    }
  }

  private computeJumpVelocity(): number {
    const bonus = Math.max(0, this.modifiers.jumpBonusBlocks);
    if (bonus <= 0) return JUMP_VELOCITY;
    return Math.sqrt(2 * -GRAVITY * (BASE_JUMP_HEIGHT + bonus));
  }

  private emitHandSwing(world: PlayerWorldAccess): void {
    this.onHandSwing?.();
    world.onHandSwing?.();
  }

  private isColumnLoaded(wx: number, wz: number, world: PlayerWorldAccess): boolean {
    if (!world.isChunkLoaded) return true;
    return world.isChunkLoaded(worldToChunkCoord(wx), worldToChunkCoord(wz));
  }

  private updateEnvironmentAndHazards(dt: number, world: PlayerWorldAccess): void {
    const getBlock = world.getBlock;
    this.inWater = this.checkWaterOverlap(getBlock);

    const eyeBx = Math.floor(this.posX);
    const eyeBy = Math.floor(this.posY + this.currentEyeHeight);
    const eyeBz = Math.floor(this.posZ);
    const eyeBlock = getBlock(eyeBx, eyeBy, eyeBz);
    this.eyesInWater = eyeBlock === BlockId.WATER;
    this.eyesInLava = eyeBlock === BlockId.LAVA;
    this.eyesInPowderSnow = eyeBlock === BlockId.POWDER_SNOW;
    const eyeDef = getBlockDef(eyeBlock);
    this.eyesInOpaqueBlock = eyeDef.opaque && eyeDef.solid && eyeDef.shape === 'cube';

    this.inPowderSnow = this.checkBlockOverlap(getBlock, BlockId.POWDER_SNOW);
    this.onCaveVine = this.checkBlockOverlap(getBlock, BlockId.CAVE_VINES);
    this.onClimbable = this.onCaveVine || this.checkClimbableOverlap(getBlock);
    this.inLava = this.checkBlockOverlap(getBlock, BlockId.LAVA);
    this.inFire = this.checkBlockOverlap(getBlock, BlockId.FIRE);
    this.inCobweb = this.checkBlockOverlap(getBlock, BlockId.COBWEB);
    this.touchingCactus = this.checkExpandedOverlap(getBlock, BlockId.CACTUS, 0.06, -0.05);
    this.slidingOnHoney =
      !this.grounded && !this.isFlying && this.checkExpandedOverlap(getBlock, BlockId.HONEY_BLOCK, 0.06);

    // Check lit Campfire overlap or standing directly atop lit Campfire
    this.onCampfire = this.checkLitCampfireContact(world);

    // Powder Snow freezing progression: prevented by Snow Boots OR any leather armor (`modifiers.preventsFreeze`)
    const freezeProtected = this.wearingSnowBoots || this.modifiers.preventsFreeze;
    if (this.inPowderSnow && !freezeProtected) {
      this.freezeProgress = Math.min(1, this.freezeProgress + dt / POWDER_SNOW_FREEZE_DURATION);
    } else if (this.freezeProgress > 0) {
      this.freezeProgress = Math.max(0, this.freezeProgress - dt / POWDER_SNOW_THAW_DURATION);
    }
  }

  private updateStandingBlock(world: PlayerWorldAccess): void {
    if (!this.grounded) {
      this.standingOnBlockId = BlockId.AIR;
      this.standingOnBlockMeta = 0;
      this.standingOnBlockPos = null;
      this.onMagmaBlock = false;
      this.onHoneyBlock = false;
      return;
    }

    const bx = Math.floor(this.posX);
    const by = Math.floor(this.posY - 0.06);
    const bz = Math.floor(this.posZ);
    let blockId = world.getBlock(bx, by, bz);
    let tx = bx;
    let ty = by;
    let tz = bz;

    // If center footprint overhangs an edge, scan the 4 AABB foot corners for the actual supporting block
    if (blockId === BlockId.AIR) {
      const corners: ReadonlyArray<[number, number]> = [
        [this.posX - PLAYER_HALF_WIDTH + 0.02, this.posZ - PLAYER_HALF_WIDTH + 0.02],
        [this.posX + PLAYER_HALF_WIDTH - 0.02, this.posZ - PLAYER_HALF_WIDTH + 0.02],
        [this.posX - PLAYER_HALF_WIDTH + 0.02, this.posZ + PLAYER_HALF_WIDTH - 0.02],
        [this.posX + PLAYER_HALF_WIDTH - 0.02, this.posZ + PLAYER_HALF_WIDTH - 0.02],
      ];
      for (let i = 0; i < corners.length; i++) {
        const cx = Math.floor(corners[i][0]);
        const cz = Math.floor(corners[i][1]);
        const cid = world.getBlock(cx, by, cz);
        if (cid !== BlockId.AIR) {
          blockId = cid;
          tx = cx;
          tz = cz;
          break;
        }
      }
    }

    this.standingOnBlockId = blockId;
    this.standingOnBlockMeta = world.getMeta ? world.getMeta(tx, ty, tz) : 0;
    this.standingOnBlockPos = blockId !== BlockId.AIR ? [tx, ty, tz] : null;
    this.onMagmaBlock = blockId === BlockId.MAGMA_BLOCK;
    this.onHoneyBlock = blockId === BlockId.HONEY_BLOCK;
    if (blockId === BlockId.CACTUS) {
      this.touchingCactus = true;
    }
    if (blockId === BlockId.CAMPFIRE && (this.standingOnBlockMeta & 0x04) === 0) {
      this.onCampfire = true;
    }
  }

  private resetMining(): void {
    this.miningElapsed = 0;
    this.miningProgress = 0;
    this.miningTarget = null;
  }

  private updateBlockInteraction(
    dt: number,
    input: InputManager,
    inventory: Inventory,
    world: PlayerWorldAccess,
  ): void {
    if (this.mineCooldown > 0) this.mineCooldown = Math.max(0, this.mineCooldown - dt);
    if (this.placeCooldown > 0) this.placeCooldown = Math.max(0, this.placeCooldown - dt);

    const leftClicked = input.consumeLeftClick();
    const rightClicked = input.consumeRightClick();
    const selected = inventory.getSelectedSlot();

    // Swing arm even on air punch
    if (leftClicked) {
      this.emitHandSwing(world);
    }

    // --- Mining (Left-click / Left-hold) ---
    if ((input.leftDown || leftClicked) && this.targetHit) {
      const hit = this.targetHit;
      const [bx, by, bz] = hit.blockPos;
      const def = getBlockDef(hit.blockId);

      if (this.gameMode === 'creative') {
        this.resetMining();
        if (leftClicked || this.mineCooldown <= 0) {
          world.onBreakBlock?.(bx, by, bz, hit.blockId);
          this.emitHandSwing(world);
          this.mineCooldown = CREATIVE_BREAK_COOLDOWN;
        }
      } else {
        if (def.hardness < 0) {
          this.resetMining();
        } else if (def.hardness === 0) {
          this.resetMining();
          if (leftClicked || this.mineCooldown <= 0) {
            const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
            world.onBreakBlock?.(bx, by, bz, hit.blockId);
            this.emitSurvivalDrops(bx, by, bz, hit.blockId, prevMeta, selected.blockId, inventory, world);
            this.emitHandSwing(world);
            this.mineCooldown = SURVIVAL_REBREAK_COOLDOWN;
          }
        } else if (this.mineCooldown <= 0) {
          const sameTarget =
            this.miningTarget !== null &&
            this.miningTarget[0] === bx &&
            this.miningTarget[1] === by &&
            this.miningTarget[2] === bz;

          if (!sameTarget) {
            this.miningTarget = [bx, by, bz];
            this.miningElapsed = 0;
            this.miningProgress = 0;
          }

          // Pass eyesInWater (NOT inWater) so ankle-deep water does not trigger 5x underwater slowdown
          const speedMult = computeLootMiningSpeed(
            hit.blockId,
            selected.blockId,
            this.modifiers.miningSpeedMult,
            this.eyesInWater,
            this.grounded,
          );
          // Authentic MC 1.17 mining duration formula: breakTime = (hardness * 1.5) / speedMult
          const breakDuration = def.hardness * 1.5;
          this.miningElapsed += dt * speedMult;
          this.miningProgress = Math.min(1, this.miningElapsed / breakDuration);

          if (this.miningElapsed >= breakDuration) {
            const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
            world.onBreakBlock?.(bx, by, bz, hit.blockId);
            this.emitSurvivalDrops(bx, by, bz, hit.blockId, prevMeta, selected.blockId, inventory, world);
            this.emitHandSwing(world);
            this.resetMining();
            this.mineCooldown = SURVIVAL_REBREAK_COOLDOWN;
          }
        }
      }
    } else {
      this.resetMining();
      if (!input.leftDown) {
        this.mineCooldown = 0;
      }
    }

    // --- Right-click: Spyglass, Tools, Interactive Blocks, Slab/Candle Merge, Placement, or Self-Use ---
    if (selected.blockId === BlockId.SPYGLASS) {
      // Spyglass zoom/pose is handled continuously above; never place or trigger block interaction while zooming
      return;
    }

    const hasHeldItem =
      selected.blockId !== BlockId.AIR &&
      (this.gameMode === 'creative' || selected.count > 0);

    if (this.targetHit) {
      const hit = this.targetHit;
      const [bx, by, bz] = hit.blockPos;
      const [px, py, pz] = hit.placePos;
      const [, ny] = hit.normal;
      const targetMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;

      // 1. Honeycomb waxing / ANY Axe scraping on Copper blocks
      if (
        hasHeldItem &&
        (selected.blockId === BlockId.HONEYCOMB ||
          getToolProps(selected.blockId)?.kind === 'axe') &&
        isCopperBlock(hit.blockId) &&
        world.onUseItemOnBlock
      ) {
        if (rightClicked) {
          const handled = world.onUseItemOnBlock(
            bx,
            by,
            bz,
            selected.blockId as BlockId,
            hit.blockId,
            hit,
          );
          if (handled !== false) {
            this.emitHandSwing(world);
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 2. Flint & Steel (Candle, TNT, Campfire) or Torch igniting an unlit Candle
      if (
        hasHeldItem &&
        ((selected.blockId === BlockId.FLINT_AND_STEEL &&
          (isCandleBlock(hit.blockId) ||
            hit.blockId === BlockId.TNT ||
            hit.blockId === BlockId.CAMPFIRE)) ||
          (selected.blockId === BlockId.TORCH &&
            isCandleBlock(hit.blockId) &&
            (targetMeta & 0x04) === 0)) &&
        world.onUseItemOnBlock
      ) {
        if (rightClicked) {
          const handled = world.onUseItemOnBlock(
            bx,
            by,
            bz,
            selected.blockId as BlockId,
            hit.blockId,
            hit,
          );
          if (handled !== false) {
            this.emitHandSwing(world);
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 3. Holding matching Candle + right-clicking existing matching Candle (count < 4) -> stack +1 in-place
      if (
        hasHeldItem &&
        isCandleBlock(selected.blockId) &&
        selected.blockId === hit.blockId &&
        (targetMeta & 0x03) < 3
      ) {
        if (rightClicked) {
          if (world.onUseItemOnBlock) {
            const handled = world.onUseItemOnBlock(
              bx,
              by,
              bz,
              selected.blockId as BlockId,
              hit.blockId,
              hit,
            );
            if (handled !== false) {
              this.emitHandSwing(world);
              this.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
          } else {
            const stacked = world.onPlaceBlock?.(
              bx,
              by,
              bz,
              selected.blockId as BlockId,
              targetMeta + 1,
              hit,
              this.getLookDirection(),
            );
            if (stacked !== false) {
              if (this.gameMode === 'survival') {
                inventory.consumeSelected(1);
              }
              this.emitHandSwing(world);
              this.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 4. Holding Glow Berries + right-clicking underside (ny < 0) of solid ceiling OR existing Cave Vines -> plant/extend downward
      if (
        hasHeldItem &&
        selected.blockId === BlockId.GLOW_BERRIES &&
        ny < 0 &&
        (isBlockSolidAt(hit.blockId, targetMeta) || hit.blockId === BlockId.CAVE_VINES) &&
        py >= MIN_Y &&
        py <= MAX_Y
      ) {
        const belowExisting = world.getBlock(px, py, pz);
        if (belowExisting === BlockId.AIR || belowExisting === BlockId.WATER) {
          if (rightClicked) {
            if (world.onUseItemOnBlock) {
              const handled = world.onUseItemOnBlock(
                px,
                py,
                pz,
                BlockId.GLOW_BERRIES,
                hit.blockId,
                hit,
              );
              if (handled !== false) {
                this.emitHandSwing(world);
                this.placeCooldown = PLACE_REPEAT_COOLDOWN;
              }
            } else {
              const planted = world.onPlaceBlock?.(
                px,
                py,
                pz,
                BlockId.CAVE_VINES,
                0x02,
                hit,
                this.getLookDirection(),
              );
              if (planted !== false) {
                if (this.gameMode === 'survival') {
                  inventory.consumeSelected(1);
                }
                this.emitHandSwing(world);
                this.placeCooldown = PLACE_REPEAT_COOLDOWN;
              }
            }
          }
          if (!input.rightDown) {
            this.placeCooldown = 0;
          }
          return;
        }
      }

      // 5. Non-sneaking right-click on an interactive block (Redstone, Containers, Workstations, Caves)
      // Only short-circuit if handled !== false so contextual items (e.g., BONE_MEAL on unberried CAVE_VINES) fall through!
      const targetInteractive = isInteractiveBlock(hit.blockId);
      if (targetInteractive && !this.isSneaking && world.onInteractBlock) {
        if (rightClicked) {
          const handled = world.onInteractBlock(bx, by, bz, hit.blockId);
          if (handled !== false) {
            this.emitHandSwing(world);
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
            return;
          }
        } else {
          if (!input.rightDown) {
            this.placeCooldown = 0;
          }
          return;
        }
      }

      // 6. Holding Axolotl Bucket + right-clicking a block -> spawn Axolotl at placePos
      if (hasHeldItem && selected.blockId === BlockId.AXOLOTL_BUCKET && world.onUseItemOnBlock) {
        const hasValidSpawnPos =
          (px !== bx || py !== by || pz !== bz) && py >= MIN_Y && py <= MAX_Y;
        if (hasValidSpawnPos && rightClicked) {
          const handled = world.onUseItemOnBlock(
            px,
            py,
            pz,
            BlockId.AXOLOTL_BUCKET,
            hit.blockId,
            hit,
          );
          if (handled !== false) {
            this.emitHandSwing(world);
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 6b. General MC 1.17 item-on-block actions (Buckets, Bone Meal, Flint & Steel fire, Hoes, Seeds, String)
      if (hasHeldItem && isItemOnly(selected.blockId)) {
        let handledOnBlock = false;
        if (rightClicked && world.onUseItemOnBlock) {
          const res = world.onUseItemOnBlock(
            bx,
            by,
            bz,
            selected.blockId as BlockId,
            hit.blockId,
            hit,
          );
          if (res === true) {
            handledOnBlock = true;
            this.emitHandSwing(world);
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!handledOnBlock && (rightClicked || input.rightDown) && world.onUseItem) {
          const used = world.onUseItem(selected.blockId as BlockId, rightClicked, input.rightDown);
          if (used === true && rightClicked) {
            this.emitHandSwing(world);
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 7. Block Placement (and Slab double-stack merge)
      if (rightClicked || (input.rightDown && this.placeCooldown <= 0)) {
        if (!hasHeldItem || isItemOnly(selected.blockId)) {
          return;
        }

        const placeId = selected.blockId as BlockId;
        const lookDir = this.getLookDirection();

        // 7a. Slab double-stacking: right-clicking inner face of a matching single slab merges to meta=2
        if (isSlabBlock(placeId) && hit.blockId === placeId) {
          const slabType = targetMeta & 3;
          const isInnerFaceMerge =
            (slabType === 0 && ny > 0) || (slabType === 1 && ny < 0);

          if (isInnerFaceMerge && !this.doesBlockIntersectPlayer(bx, by, bz)) {
            const merged = world.onPlaceBlock?.(bx, by, bz, placeId, 2, hit, lookDir);
            if (merged !== false) {
              if (this.gameMode === 'survival') {
                inventory.consumeSelected(1);
              }
              this.emitHandSwing(world);
              this.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
            return;
          }
        }

        // 7b. Standard placement at `placePos`
        const hasValidPlacePos =
          (px !== bx || py !== by || pz !== bz) && py >= MIN_Y && py <= MAX_Y;

        if (hasValidPlacePos) {
          const existing = world.getBlock(px, py, pz);
          const replaceable =
            existing === BlockId.AIR ||
            existing === BlockId.WATER ||
            existing === BlockId.LAVA ||
            existing === BlockId.TALL_GRASS ||
            existing === BlockId.FIRE;

          if (replaceable) {
            const placementMeta = computePlacementMeta(placeId, hit, lookDir, world);

            if (placementMeta !== null) {
              const isDoor = placeId === BlockId.IRON_DOOR || placeId === BlockId.OAK_DOOR;

              let upperClear = true;
              if (isDoor) {
                if (py + 1 > MAX_Y) {
                  upperClear = false;
                } else {
                  const above = world.getBlock(px, py + 1, pz);
                  upperClear =
                    (above === BlockId.AIR || above === BlockId.WATER) &&
                    !this.doesBlockIntersectPlayer(px, py + 1, pz);
                }
              }

              const blockedByPlayer = this.doesPlacedShapeIntersectPlayer(
                px,
                py,
                pz,
                placeId,
                placementMeta,
              );

              if (upperClear && !blockedByPlayer) {
                const placed = world.onPlaceBlock?.(
                  px,
                  py,
                  pz,
                  placeId,
                  placementMeta,
                  hit,
                  lookDir,
                );
                if (placed !== false) {
                  if (this.gameMode === 'survival') {
                    inventory.consumeSelected(1);
                  }
                  this.emitHandSwing(world);
                  this.placeCooldown = PLACE_REPEAT_COOLDOWN;
                }
              }
            }
          }
        }
      } else if (!input.rightDown) {
        this.placeCooldown = 0;
      }
    } else {
      // No block under crosshair -> forward air right-click / hold to item use (foods, potions, bow, snowballs)
      if (hasHeldItem && (rightClicked || input.rightDown) && world.onUseItem) {
        const used = world.onUseItem(selected.blockId as BlockId, rightClicked, input.rightDown);
        if (used === true && rightClicked) {
          this.emitHandSwing(world);
        }
      }
      if (!input.rightDown) {
        this.placeCooldown = 0;
      }
    }
  }

  private emitSurvivalDrops(
    bx: number,
    by: number,
    bz: number,
    brokenBlockId: BlockId,
    brokenMeta: number,
    heldToolId: number,
    inventory: Inventory,
    world: PlayerWorldAccess,
  ): void {
    const drops = resolveBlockDrops(brokenBlockId, brokenMeta, heldToolId);
    if (drops.length === 0) return;
    if (world.onBlockDrops) {
      world.onBlockDrops(bx, by, bz, drops);
      return;
    }
    for (let i = 0; i < drops.length; i++) {
      inventory.addItem(drops[i].blockId, drops[i].count);
    }
  }

  private checkWaterOverlap(getBlock: (x: number, y: number, z: number) => BlockId): boolean {
    const minX = Math.floor(this.posX - PLAYER_HALF_WIDTH + 0.05);
    const maxX = Math.floor(this.posX + PLAYER_HALF_WIDTH - 0.05);
    const minY = Math.floor(this.posY + 0.1);
    const maxY = Math.floor(this.posY + PLAYER_HEIGHT - 0.15);
    const minZ = Math.floor(this.posZ - PLAYER_HALF_WIDTH + 0.05);
    const maxZ = Math.floor(this.posZ + PLAYER_HALF_WIDTH - 0.05);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (getBlock(x, y, z) === BlockId.WATER) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Checks whether the player's collision AABB overlaps any voxel matching `targetId`. */
  private checkBlockOverlap(
    getBlock: (x: number, y: number, z: number) => BlockId,
    targetId: BlockId,
  ): boolean {
    const minX = Math.floor(this.posX - PLAYER_HALF_WIDTH + 0.04);
    const maxX = Math.floor(this.posX + PLAYER_HALF_WIDTH - 0.04);
    const minY = Math.floor(this.posY + 0.01);
    const maxY = Math.floor(this.posY + PLAYER_HEIGHT - 0.08);
    const minZ = Math.floor(this.posZ - PLAYER_HALF_WIDTH + 0.04);
    const maxZ = Math.floor(this.posZ + PLAYER_HALF_WIDTH - 0.04);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (getBlock(x, y, z) === targetId) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Checks whether the player's collision AABB overlaps any climbable block (`LADDER`, `CAVE_VINES`). */
  private checkClimbableOverlap(getBlock: (x: number, y: number, z: number) => BlockId): boolean {
    const minX = Math.floor(this.posX - PLAYER_HALF_WIDTH + 0.04);
    const maxX = Math.floor(this.posX + PLAYER_HALF_WIDTH - 0.04);
    const minY = Math.floor(this.posY + 0.01);
    const maxY = Math.floor(this.posY + PLAYER_HEIGHT - 0.08);
    const minZ = Math.floor(this.posZ - PLAYER_HALF_WIDTH + 0.04);
    const maxZ = Math.floor(this.posZ + PLAYER_HALF_WIDTH - 0.04);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (isClimbableBlock(getBlock(x, y, z))) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Checks whether a slightly expanded horizontal AABB brushes against `targetId` (Cactus, Honey wall-slide). */
  private checkExpandedOverlap(
    getBlock: (x: number, y: number, z: number) => BlockId,
    targetId: BlockId,
    expand: number,
    yMinOff = 0.05,
  ): boolean {
    const minX = Math.floor(this.posX - PLAYER_HALF_WIDTH - expand);
    const maxX = Math.floor(this.posX + PLAYER_HALF_WIDTH + expand);
    const minY = Math.floor(this.posY + yMinOff);
    const maxY = Math.floor(this.posY + PLAYER_HEIGHT - 0.1);
    const minZ = Math.floor(this.posZ - PLAYER_HALF_WIDTH - expand);
    const maxZ = Math.floor(this.posZ + PLAYER_HALF_WIDTH + expand);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (getBlock(x, y, z) === targetId) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private checkLitCampfireContact(world: PlayerWorldAccess): boolean {
    const minX = Math.floor(this.posX - PLAYER_HALF_WIDTH + 0.04);
    const maxX = Math.floor(this.posX + PLAYER_HALF_WIDTH - 0.04);
    const minY = Math.floor(this.posY - 0.05);
    const maxY = Math.floor(this.posY + 0.55);
    const minZ = Math.floor(this.posZ - PLAYER_HALF_WIDTH + 0.04);
    const maxZ = Math.floor(this.posZ + PLAYER_HALF_WIDTH - 0.04);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (world.getBlock(x, y, z) === BlockId.CAMPFIRE) {
            const meta = world.getMeta ? world.getMeta(x, y, z) : 0;
            if ((meta & 0x04) === 0) return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Collects all solid sub-block collision AABBs intersecting the given world-space bounds.
   * When `includePowderSnow` is true (Snow Boots downward support), `POWDER_SNOW` acts as solid ground.
   */
  private collectSolidBoxes(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    world: PlayerWorldAccess,
    includePowderSnow = false,
  ): readonly AABBBox[] {
    const out = this.boxScratch;
    out.length = 0;

    const ix0 = Math.floor(minX);
    const ix1 = Math.floor(maxX);
    const iy0 = Math.floor(minY);
    const iy1 = Math.floor(maxY);
    const iz0 = Math.floor(minZ);
    const iz1 = Math.floor(maxZ);

    for (let y = iy0; y <= iy1; y++) {
      for (let z = iz0; z <= iz1; z++) {
        for (let x = ix0; x <= ix1; x++) {
          const id = world.getBlock(x, y, z);
          if (id === BlockId.AIR) continue;
          // Stacked lower BIG_DRIPLEAF stem segments have no canopy and are non-solid
          if (id === BlockId.BIG_DRIPLEAF && world.getBlock(x, y + 1, z) === BlockId.BIG_DRIPLEAF) {
            continue;
          }
          const meta = world.getMeta ? world.getMeta(x, y, z) : 0;
          appendBlockBoxes(out, x, y, z, id, meta, includePowderSnow);
        }
      }
    }
    return out;
  }

  /**
   * Returns true if any solid voxel surface (including bottom/top slabs, stairs,
   * and Powder Snow when wearing Snow Boots) supports the player's footprint right beneath `py`.
   */
  private hasSolidSupportBelow(
    px: number,
    py: number,
    pz: number,
    world: PlayerWorldAccess,
  ): boolean {
    const pMinX = px - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxX = px + PLAYER_HALF_WIDTH - COLLISION_EPS;
    const pMinZ = pz - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxZ = pz + PLAYER_HALF_WIDTH - COLLISION_EPS;

    const boxes = this.collectSolidBoxes(
      pMinX,
      pMaxX,
      py - 0.08,
      py + COLLISION_EPS,
      pMinZ,
      pMaxZ,
      world,
      this.wearingSnowBoots,
    );

    for (const b of boxes) {
      if (
        pMaxX > b.minX &&
        pMinX < b.maxX &&
        pMaxZ > b.minZ &&
        pMinZ < b.maxZ &&
        b.maxY <= py + COLLISION_EPS &&
        b.maxY >= py - 0.08
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Moves the player by (dx, dy, dz) in small sub-steps to prevent tunneling,
   * resolving sub-block AABBs per axis with grounded sneak edge protection and
   * smooth 0.55-block automatic step-up for slabs & stairs.
   */
  private moveAndCollide(
    dx: number,
    dy: number,
    dz: number,
    sneaking: boolean,
    world: PlayerWorldAccess,
  ): void {
    const maxDelta = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    const steps = Math.max(1, Math.ceil(maxDelta / MAX_SUBSTEP_DIST));
    const stepDx = dx / steps;
    const stepDy = dy / steps;
    const stepDz = dz / steps;

    for (let s = 0; s < steps; s++) {
      const wasGrounded = this.grounded;
      const guardEdges =
        sneaking &&
        wasGrounded &&
        !this.isFlying &&
        this.hasSolidSupportBelow(this.posX, this.posY, this.posZ, world);

      let allowedDx = stepDx;
      let allowedDz = stepDz;

      if (guardEdges) {
        if (allowedDx !== 0 && !this.hasSolidSupportBelow(this.posX + allowedDx, this.posY, this.posZ, world)) {
          allowedDx = this.clampSneakStepX(allowedDx, world);
          this.velX = 0;
        }
        if (allowedDz !== 0 && !this.hasSolidSupportBelow(this.posX + allowedDx, this.posY, this.posZ + allowedDz, world)) {
          allowedDz = this.clampSneakStepZ(allowedDz, this.posX + allowedDx, world);
          this.velZ = 0;
        }
      }

      const startX = this.posX;
      const startY = this.posY;
      const startZ = this.posZ;
      const savedVx = this.velX;
      const savedVz = this.velZ;

      const blockedX = allowedDx !== 0 ? this.resolveAxisX(allowedDx, world) : false;
      const blockedZ = allowedDz !== 0 ? this.resolveAxisZ(allowedDz, world) : false;

      // Smooth automatic 0.55-block step-up when grounded and blocked horizontally by a slab/stair step
      if ((blockedX || blockedZ) && wasGrounded && !this.isFlying && !guardEdges) {
        const normalX = this.posX;
        const normalZ = this.posZ;
        const normalVx = this.velX;
        const normalVz = this.velZ;
        const normalDistSq =
          (normalX - startX) * (normalX - startX) + (normalZ - startZ) * (normalZ - startZ);

        // Attempt stepped path: lift up by AUTO_STEP_HEIGHT, traverse horizontally, settle onto step
        this.posX = startX;
        this.posY = startY;
        this.posZ = startZ;
        this.velX = savedVx;
        this.velZ = savedVz;

        this.resolveAxisY(AUTO_STEP_HEIGHT, world);
        if (allowedDx !== 0) this.resolveAxisX(allowedDx, world);
        if (allowedDz !== 0) this.resolveAxisZ(allowedDz, world);
        this.resolveAxisY(-AUTO_STEP_HEIGHT - 0.02, world);

        const stepDistSq =
          (this.posX - startX) * (this.posX - startX) +
          (this.posZ - startZ) * (this.posZ - startZ);
        const stepGainY = this.posY - startY;

        if (
          stepDistSq > normalDistSq + 1e-6 &&
          stepGainY > 0.01 &&
          stepGainY <= AUTO_STEP_HEIGHT + 1e-3 &&
          this.grounded
        ) {
          // Keep stepped position and preserve horizontal momentum
          this.velX = savedVx;
          this.velZ = savedVz;
        } else {
          // Revert to standard wall-clamped horizontal position
          this.posX = normalX;
          this.posY = startY;
          this.posZ = normalZ;
          this.velX = normalVx;
          this.velZ = normalVz;
          this.grounded = wasGrounded;
        }
      }

      // --- Y Axis ---
      if (stepDy !== 0) {
        this.resolveAxisY(stepDy, world);
      } else {
        this.grounded = this.hasSolidSupportBelow(this.posX, this.posY, this.posZ, world);
      }
    }
  }

  private clampSneakStepX(dx: number, world: PlayerWorldAccess): number {
    let lo = 0;
    let hi = dx;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      if (this.hasSolidSupportBelow(this.posX + mid, this.posY, this.posZ, world)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private clampSneakStepZ(dz: number, testX: number, world: PlayerWorldAccess): number {
    let lo = 0;
    let hi = dz;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      if (this.hasSolidSupportBelow(testX, this.posY, this.posZ + mid, world)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private resolveAxisX(dx: number, world: PlayerWorldAccess): boolean {
    const nextX = this.posX + dx;

    // Bug #1 safeguard: block entering an unloaded chunk horizontally from a loaded column
    if (
      world.isChunkLoaded &&
      this.isColumnLoaded(this.posX, this.posZ, world)
    ) {
      const probeX = dx > 0 ? nextX + PLAYER_HALF_WIDTH : nextX - PLAYER_HALF_WIDTH;
      if (!this.isColumnLoaded(probeX, this.posZ, world)) {
        this.velX = 0;
        return true;
      }
    }

    const pMinY = this.posY + COLLISION_EPS;
    const pMaxY = this.posY + PLAYER_HEIGHT - COLLISION_EPS;
    const pMinZ = this.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxZ = this.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;

    const queryMinX = Math.min(this.posX, nextX) - PLAYER_HALF_WIDTH;
    const queryMaxX = Math.max(this.posX, nextX) + PLAYER_HALF_WIDTH;
    const boxes = this.collectSolidBoxes(
      queryMinX,
      queryMaxX,
      pMinY,
      pMaxY,
      pMinZ,
      pMaxZ,
      world,
    );

    let clampedX = nextX;
    let hit = false;

    if (dx > 0) {
      const curRight = this.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxY <= b.minY || pMinY >= b.maxY || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
          continue;
        }
        if (b.minX >= curRight && clampedX + PLAYER_HALF_WIDTH > b.minX) {
          clampedX = Math.min(clampedX, b.minX - PLAYER_HALF_WIDTH);
          hit = true;
        }
      }
    } else {
      const curLeft = this.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxY <= b.minY || pMinY >= b.maxY || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
          continue;
        }
        if (b.maxX <= curLeft && clampedX - PLAYER_HALF_WIDTH < b.maxX) {
          clampedX = Math.max(clampedX, b.maxX + PLAYER_HALF_WIDTH);
          hit = true;
        }
      }
    }

    this.posX = clampedX;
    if (hit) this.velX = 0;
    return hit;
  }

  private resolveAxisZ(dz: number, world: PlayerWorldAccess): boolean {
    const nextZ = this.posZ + dz;

    // Bug #1 safeguard: block entering an unloaded chunk horizontally from a loaded column
    if (
      world.isChunkLoaded &&
      this.isColumnLoaded(this.posX, this.posZ, world)
    ) {
      const probeZ = dz > 0 ? nextZ + PLAYER_HALF_WIDTH : nextZ - PLAYER_HALF_WIDTH;
      if (!this.isColumnLoaded(this.posX, probeZ, world)) {
        this.velZ = 0;
        return true;
      }
    }

    const pMinX = this.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxX = this.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
    const pMinY = this.posY + COLLISION_EPS;
    const pMaxY = this.posY + PLAYER_HEIGHT - COLLISION_EPS;

    const queryMinZ = Math.min(this.posZ, nextZ) - PLAYER_HALF_WIDTH;
    const queryMaxZ = Math.max(this.posZ, nextZ) + PLAYER_HALF_WIDTH;
    const boxes = this.collectSolidBoxes(
      pMinX,
      pMaxX,
      pMinY,
      pMaxY,
      queryMinZ,
      queryMaxZ,
      world,
    );

    let clampedZ = nextZ;
    let hit = false;

    if (dz > 0) {
      const curFront = this.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxY <= b.minY || pMinY >= b.maxY) {
          continue;
        }
        if (b.minZ >= curFront && clampedZ + PLAYER_HALF_WIDTH > b.minZ) {
          clampedZ = Math.min(clampedZ, b.minZ - PLAYER_HALF_WIDTH);
          hit = true;
        }
      }
    } else {
      const curBack = this.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxY <= b.minY || pMinY >= b.maxY) {
          continue;
        }
        if (b.maxZ <= curBack && clampedZ - PLAYER_HALF_WIDTH < b.maxZ) {
          clampedZ = Math.max(clampedZ, b.maxZ + PLAYER_HALF_WIDTH);
          hit = true;
        }
      }
    }

    this.posZ = clampedZ;
    if (hit) this.velZ = 0;
    return hit;
  }

  private resolveAxisY(dy: number, world: PlayerWorldAccess): boolean {
    const nextY = Math.max(HARD_VOID_FLOOR_Y, this.posY + dy);
    const pMinX = this.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxX = this.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
    const pMinZ = this.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
    const pMaxZ = this.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;

    const queryMinY = Math.min(this.posY, nextY);
    const queryMaxY = Math.max(this.posY, nextY) + PLAYER_HEIGHT;
    const boxes = this.collectSolidBoxes(
      pMinX,
      pMaxX,
      queryMinY,
      queryMaxY,
      pMinZ,
      pMaxZ,
      world,
      dy < 0 && this.wearingSnowBoots,
    );

    let clampedY = nextY;
    let hit = false;

    if (dy > 0) {
      this.grounded = false;
      const curTop = this.posY + PLAYER_HEIGHT - COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
          continue;
        }
        if (b.minY >= curTop && clampedY + PLAYER_HEIGHT > b.minY) {
          clampedY = Math.min(clampedY, b.minY - PLAYER_HEIGHT);
          hit = true;
        }
      }
      this.posY = Math.max(HARD_VOID_FLOOR_Y, clampedY);
      if (hit) this.velY = 0;
      return hit;
    } else {
      const curBottom = this.posY + COLLISION_EPS;
      for (const b of boxes) {
        if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
          continue;
        }
        if (b.maxY <= curBottom && clampedY < b.maxY) {
          clampedY = Math.max(clampedY, b.maxY);
          hit = true;
        }
      }
      this.posY = Math.max(HARD_VOID_FLOOR_Y, clampedY);
      if (hit) {
        this.velY = 0;
        this.grounded = true;
      } else {
        this.grounded = false;
      }
      return hit;
    }
  }
}
