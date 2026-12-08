import type { InputManager } from '../core/InputManager';
import type { GameMode, Vec3 } from '../core/types';
import {
  BlockId,
  getBlockDef,
  isAmethystBudOrCluster,
  isBlockSolidAt,
  isCandleBlock,
  isCopperBlock,
  isInteractiveBlock,
  isItemOnly,
  isSlabBlock,
  isStairBlock,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import { raycastVoxel, type RaycastHit } from '../voxel/Raycaster';
import type { Inventory } from './Inventory';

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
const SNEAK_SPEED = 1.5;
const WATER_MOVE_SPEED = 2.6;
const FLY_SPEED = 10.5;
const FLY_VERTICAL_SPEED = 8.2;

const GRAVITY = -28.0;
const JUMP_VELOCITY = 8.95; // Clears >1.35 blocks cleanly
const TERMINAL_FALL_SPEED = -48.0;

const WATER_GRAVITY = -6.5;
const WATER_SWIM_UP_ACCEL = 22.0;
const WATER_MAX_UP_SPEED = 4.2;
const WATER_MAX_SINK_SPEED = -3.8;
const WATER_SURFACE_HOP_SPEED = 6.6;

// Phase 4: Powder Snow sinking/freezing & Cave Vine climbing constants
const POWDER_SNOW_GRAVITY_MULT = 0.25;
const POWDER_SNOW_MAX_SINK_SPEED = -1.2;
const POWDER_SNOW_SPEED_MULT = 0.38;
const POWDER_SNOW_WADE_JUMP_VELOCITY = 4.6;
const POWDER_SNOW_BOOTS_CLIMB_SPEED = 4.6;
const POWDER_SNOW_FREEZE_DURATION = 6.0; // seconds from 0 -> 1 while immersed without boots
const POWDER_SNOW_THAW_DURATION = 3.0; // seconds from 1 -> 0 once outside or wearing boots

const CAVE_VINE_CLIMB_SPEED = 3.2;
const CAVE_VINE_DESCEND_SPEED = -1.5;
const CAVE_VINE_MOVE_MULT = 0.78;

const MOUSE_SENSITIVITY = 0.0022;
const SPYGLASS_SENSITIVITY_MULT = 0.28;
const MAX_PITCH = (89 * Math.PI) / 180;
const DOUBLE_TAP_SPACE_WINDOW = 0.3; // seconds

const COLLISION_EPS = 1e-4;
const MAX_SUBSTEP_DIST = 0.22;
const MAX_PHYSICS_DT = 0.05;
const CREATIVE_BREAK_COOLDOWN = 0.2;
const SURVIVAL_REBREAK_COOLDOWN = 0.1;
const PLACE_REPEAT_COOLDOWN = 0.22;
const TOOL_SPEED_MULTIPLIER = 2.5;

interface AABBBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface PlayerWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  /** Optional metadata sampler used for state-aware collisions (doors, trapdoors, slabs, stairs, candles, dripstone). */
  getMeta?: (x: number, y: number, z: number) => number;
  onBreakBlock?: (x: number, y: number, z: number, prevBlockId: BlockId) => void;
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
   * - `FLINT_AND_STEEL` / `TORCH` targeting a Candle `(bx, by, bz)` to ignite
   * - Matching `CANDLE*` targeting an existing Candle (`count < 4`) at `(bx, by, bz)` to stack +1
   * - `GLOW_BERRIES` targeting solid ceiling underside (`ny < 0`) at `placePos (px, py, pz)` to plant `CAVE_VINES`
   * - `AXOLOTL_BUCKET` targeting a block at `placePos (px, py, pz)` to spawn an Axolotl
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
  /** Called whenever Spyglass telephoto zoom toggles on or off. */
  onSpyglassChange?: (active: boolean) => void;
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
 * slabs, stairs, 6-direction Lightning Rods, Amethyst buds/clusters, Pointed Dripstone,
 * and Candles.
 * Returns `null` when placement on the targeted surface is disallowed (e.g. ceiling torch).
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
    case BlockId.TORCH: {
      if (ny < 0) return null; // Torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REDSTONE_TORCH: {
      if (ny < 0) return null; // Redstone torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal) | 0x08; // Starts LIT
    }
    case BlockId.LEVER:
    case BlockId.STONE_BUTTON:
    case BlockId.OAK_BUTTON: {
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REPEATER:
    case BlockId.COMPARATOR:
    case BlockId.IRON_DOOR:
    case BlockId.OAK_DOOR: {
      return horizontalFacingFromLook(lookDir);
    }
    case BlockId.CHEST: {
      return (horizontalFacingFromLook(lookDir) + 2) & 3;
    }
    case BlockId.OBSERVER: {
      return facing6FromLook(lookDir);
    }
    case BlockId.PISTON:
    case BlockId.STICKY_PISTON: {
      return oppositeFacing6(facing6FromLook(lookDir));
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
    case BlockId.IRON_TRAPDOOR: {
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
 * Supports full cubes, open/closed doors & trapdoors, bottom/top/double slabs,
 * 4-directional upright/upside-down stairs, and conditional solid Powder Snow support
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

  out.push({ minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 });
}

/**
 * First-person voxel player controller with:
 * - 0.6×1.8 AABB, eye height 1.62 (smoothly lowers to 1.32 when sneaking)
 * - Swept/stepped per-axis sub-block collision (open doors/trapdoors, half/double slabs, stairs)
 * - Automatic 0.55-block smooth step-up onto bottom slabs and upright stairs
 * - Grounded sneak edge-fall prevention (safe Minecraft-style bridging)
 * - Water buoyancy & swimming upward with Space
 * - Powder Snow slow sinking, fall-impact damping, 0→1 freezing/thawing & Snow Boots support
 * - Cave Vine gravity-neutralized climbing (Space / Forward climbs, Shift holds position)
 * - Creative flight toggle via double-tap Space or F key
 * - Seamless desktop PointerLock & Mobile Virtual Touch controls via InputManager
 * - Tool-accelerated mining (Copper Pickaxe / Copper Axe 2.5×), Spyglass telephoto zoom,
 *   Honeycomb waxing / Copper Axe scraping, Glow Berries planting, Candle stacking/igniting,
 *   Axolotl Bucket spawning, Slab double-stacking, and piston nudge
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

  public grounded = false;
  public isSneaking = false;
  public isFlying = false;
  public inWater = false;
  public eyesInWater = false;
  /** True while holding right-click with `BlockId.SPYGLASS` selected. */
  public isSpyglassActive = false;

  // Phase 4: Powder Snow, Snow Boots & Cave Vine climbing state
  /** When true, `POWDER_SNOW` behaves as a solid surface beneath feet and prevents freezing. */
  public wearingSnowBoots = false;
  /** True while player's collision volume intersects `BlockId.POWDER_SNOW`. */
  public inPowderSnow = false;
  /** Freezing progression in `0..1` (ramps over ~6s inside Powder Snow without boots; thaws over ~3s). */
  public freezeProgress = 0;
  /** True while player's collision volume overlaps `BlockId.CAVE_VINES`. */
  public onCaveVine = false;

  /** Current interpolated eye height above feet (1.32..1.62). */
  public currentEyeHeight = PLAYER_EYE_HEIGHT_STAND;

  /** Current voxel under crosshair within reach, or null. */
  public targetHit: RaycastHit | null = null;
  /** Progressive mining ratio in 0..1 (consumed by EffectsRenderer & HUD). */
  public miningProgress = 0;
  /** World coordinates of the block currently being mined, or null. */
  public miningTarget: Vec3 | null = null;

  private miningElapsed = 0;
  private mineCooldown = 0;
  private placeCooldown = 0;

  private elapsedTime = 0;
  private lastSpacePressTime = -10;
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
  }

  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
  }

  public getPosition(): Vec3 {
    return [this.posX, this.posY, this.posZ];
  }

  public setPosition(pos: Vec3): void {
    this.posX = pos[0];
    this.posY = pos[1];
    this.posZ = pos[2];
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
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
      this.posY += dy;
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

  /** Synchronizes a Three.js PerspectiveCamera (or compatible object) with player eyes. */
  public applyToCamera(camera: CameraLike): void {
    camera.position.set(this.posX, this.posY + this.currentEyeHeight, this.posZ);
    camera.rotation.order = 'YXZ';
    camera.rotation.y = this.yaw;
    camera.rotation.x = this.pitch;
    camera.rotation.z = 0;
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
   * Spyglass zoom, slab/stair step-up collision, water, Powder Snow sinking/freezing + Snow Boots,
   * Cave Vine climbing, creative flight, raycasting, tool-accelerated mining, item use,
   * interaction, and placement.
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
        const sens = this.isSpyglassActive
          ? MOUSE_SENSITIVITY * SPYGLASS_SENSITIVITY_MULT
          : MOUSE_SENSITIVITY;
        this.yaw -= dx * sens;
        if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
        if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
        this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch - dy * sens));
      }

      if (this.gameMode === 'creative') {
        if (input.consumeKeyPress('KeyF')) {
          this.isFlying = !this.isFlying;
          this.velY = 0;
        }
        if (input.consumeKeyPress('Space')) {
          if (this.elapsedTime - this.lastSpacePressTime <= DOUBLE_TAP_SPACE_WINDOW) {
            this.isFlying = !this.isFlying;
            this.velY = 0;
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
      this.resetMining();
    }

    // 3. Medium immersion & climbing checks (Water, Powder Snow, Cave Vines)
    this.inWater = this.checkWaterOverlap(world.getBlock);
    this.eyesInWater =
      world.getBlock(
        Math.floor(this.posX),
        Math.floor(this.posY + this.currentEyeHeight),
        Math.floor(this.posZ),
      ) === BlockId.WATER;
    this.inPowderSnow = this.checkBlockOverlap(world.getBlock, BlockId.POWDER_SNOW);
    this.onCaveVine = this.checkBlockOverlap(world.getBlock, BlockId.CAVE_VINES);

    // Powder Snow freezing progression: rises 0 -> 1 over ~6s while immersed without boots,
    // thaws 1 -> 0 over ~3s once outside or wearing Snow Boots
    if (this.inPowderSnow && !this.wearingSnowBoots) {
      this.freezeProgress = Math.min(1, this.freezeProgress + dt / POWDER_SNOW_FREEZE_DURATION);
    } else if (this.freezeProgress > 0) {
      this.freezeProgress = Math.max(0, this.freezeProgress - dt / POWDER_SNOW_THAW_DURATION);
    }

    // 4. Movement & Sneak state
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

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const wishX = fwdX * moveForward + rightX * moveRight;
    const wishZ = fwdZ * moveForward + rightZ * moveRight;

    // 5. Velocity integration
    if (this.isFlying && this.gameMode === 'creative') {
      const targetVx = wishX * FLY_SPEED;
      const targetVz = wishZ * FLY_SPEED;
      let targetVy = 0;
      if (active) {
        if (input.jump) targetVy += FLY_VERTICAL_SPEED;
        if (input.sneak) targetVy -= FLY_VERTICAL_SPEED;
      }

      const flyBlend = 1 - Math.exp(-14 * dt);
      this.velX += (targetVx - this.velX) * flyBlend;
      this.velY += (targetVy - this.velY) * flyBlend;
      this.velZ += (targetVz - this.velZ) * flyBlend;
    } else if (this.inWater) {
      const targetVx = wishX * WATER_MOVE_SPEED;
      const targetVz = wishZ * WATER_MOVE_SPEED;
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
    } else if (this.onCaveVine) {
      // Cave Vine climbing: gravity neutralized; Space or moving forward climbs (+3.2 m/s);
      // holding Shift holds vertical position cleanly on the vine!
      const maxSpeed = sneaking ? SNEAK_SPEED : WALK_SPEED * CAVE_VINE_MOVE_MULT;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const vineBlend = 1 - Math.exp(-12 * dt);
      this.velX += (targetVx - this.velX) * vineBlend;
      this.velZ += (targetVz - this.velZ) * vineBlend;

      if (sneaking) {
        this.velY = 0;
      } else if (active && (input.jump || moveForward > 0.15)) {
        const climbBlend = 1 - Math.exp(-18 * dt);
        this.velY += (CAVE_VINE_CLIMB_SPEED - this.velY) * climbBlend;
        this.grounded = false;
      } else {
        const targetVy = this.grounded ? 0 : CAVE_VINE_DESCEND_SPEED;
        const descendBlend = 1 - Math.exp(-14 * dt);
        this.velY += (targetVy - this.velY) * descendBlend;
      }
    } else if (this.inPowderSnow && !this.wearingSnowBoots) {
      // Powder Snow without Snow Boots: slow sinking (25% gravity, max -1.2 m/s),
      // horizontal movement slowed to 0.38x, fall impact damped cleanly, soft wading jump
      const maxSpeed = (sneaking ? SNEAK_SPEED : WALK_SPEED) * POWDER_SNOW_SPEED_MULT;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const snowBlend = 1 - Math.exp(-12 * dt);
      this.velX += (targetVx - this.velX) * snowBlend;
      this.velZ += (targetVz - this.velZ) * snowBlend;

      // Damp high incoming fall velocities cleanly when plunging into powder snow
      if (this.velY < POWDER_SNOW_MAX_SINK_SPEED) {
        this.velY = POWDER_SNOW_MAX_SINK_SPEED;
      }

      if (active && input.jump) {
        if (this.grounded) {
          this.velY = POWDER_SNOW_WADE_JUMP_VELOCITY;
          this.grounded = false;
        } else {
          this.velY = Math.min(2.6, this.velY + 14.0 * dt);
        }
      } else {
        this.velY += GRAVITY * POWDER_SNOW_GRAVITY_MULT * dt;
        if (this.velY < POWDER_SNOW_MAX_SINK_SPEED) {
          this.velY = POWDER_SNOW_MAX_SINK_SPEED;
        }
      }
    } else if (this.inPowderSnow && this.wearingSnowBoots) {
      // Inside Powder Snow while wearing Snow Boots: normal movement & hold Space to climb right out
      const maxSpeed = sneaking ? SNEAK_SPEED : WALK_SPEED;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const blend = 1 - Math.exp(-14 * dt);
      this.velX += (targetVx - this.velX) * blend;
      this.velZ += (targetVz - this.velZ) * blend;

      if (active && input.jump) {
        this.velY = Math.max(this.velY, POWDER_SNOW_BOOTS_CLIMB_SPEED);
        this.grounded = false;
      } else {
        this.velY += GRAVITY * 0.5 * dt;
        if (this.velY < -6.0) {
          this.velY = -6.0;
        }
      }
    } else {
      const maxSpeed = sneaking ? SNEAK_SPEED : WALK_SPEED;
      const targetVx = wishX * maxSpeed;
      const targetVz = wishZ * maxSpeed;
      const accelRate = this.grounded ? 18 : 7.5;
      const blend = 1 - Math.exp(-accelRate * dt);
      this.velX += (targetVx - this.velX) * blend;
      this.velZ += (targetVz - this.velZ) * blend;

      if (this.grounded && active && input.jump) {
        this.velY = JUMP_VELOCITY;
        this.grounded = false;
      }

      this.velY += GRAVITY * dt;
      if (this.velY < TERMINAL_FALL_SPEED) {
        this.velY = TERMINAL_FALL_SPEED;
      }
    }

    // 6. Stepped per-axis sub-block AABB collision + automatic 0.55-block slab/stair step-up
    this.moveAndCollide(
      this.velX * dt,
      this.velY * dt,
      this.velZ * dt,
      sneaking,
      world,
    );

    // 7. Voxel raycast from eyes
    this.targetHit = raycastVoxel(
      this.getEyePosition(),
      this.getLookDirection(),
      world.getBlock,
      PLAYER_REACH,
    );

    // 8. Block interaction (mining, Copper & Phase 4 tools, Redstone/Cave interact, slab merge, placement)
    if (active) {
      this.updateBlockInteraction(dt, input, inventory, world);
    }
  }

  private resetMining(): void {
    this.miningElapsed = 0;
    this.miningProgress = 0;
    this.miningTarget = null;
  }

  private getMiningSpeedMultiplier(heldId: number, targetBlockId: BlockId): number {
    const def = getBlockDef(targetBlockId);
    if (heldId === BlockId.COPPER_PICKAXE) {
      if (
        def.preferredTool === 'pickaxe' ||
        isCopperBlock(targetBlockId) ||
        targetBlockId === BlockId.LIGHTNING_ROD ||
        targetBlockId === BlockId.COPPER_ORE ||
        targetBlockId === BlockId.DEEPSLATE_COPPER_ORE ||
        targetBlockId === BlockId.OBSIDIAN ||
        targetBlockId === BlockId.AMETHYST_BLOCK ||
        targetBlockId === BlockId.BUDDING_AMETHYST ||
        isAmethystBudOrCluster(targetBlockId) ||
        targetBlockId === BlockId.CALCITE ||
        targetBlockId === BlockId.SMOOTH_BASALT ||
        targetBlockId === BlockId.DRIPSTONE_BLOCK ||
        targetBlockId === BlockId.POINTED_DRIPSTONE
      ) {
        return TOOL_SPEED_MULTIPLIER;
      }
    }
    if (heldId === BlockId.COPPER_AXE) {
      if (
        def.preferredTool === 'axe' ||
        targetBlockId === BlockId.OAK_LOG ||
        targetBlockId === BlockId.OAK_PLANKS ||
        targetBlockId === BlockId.OAK_DOOR ||
        targetBlockId === BlockId.CHEST ||
        targetBlockId === BlockId.NOTE_BLOCK
      ) {
        return TOOL_SPEED_MULTIPLIER;
      }
    }
    return 1.0;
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

    // --- Mining (Left-click / Left-hold) ---
    if ((input.leftDown || leftClicked) && this.targetHit) {
      const hit = this.targetHit;
      const [bx, by, bz] = hit.blockPos;
      const def = getBlockDef(hit.blockId);

      if (this.gameMode === 'creative') {
        this.resetMining();
        if (leftClicked || this.mineCooldown <= 0) {
          world.onBreakBlock?.(bx, by, bz, hit.blockId);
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
            this.grantSurvivalDrop(hit.blockId, prevMeta, def.dropId, inventory);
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

          const speedMult = this.getMiningSpeedMultiplier(selected.blockId, hit.blockId);
          this.miningElapsed += dt * speedMult;
          this.miningProgress = Math.min(1, this.miningElapsed / def.hardness);

          if (this.miningElapsed >= def.hardness) {
            const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
            world.onBreakBlock?.(bx, by, bz, hit.blockId);
            this.grantSurvivalDrop(hit.blockId, prevMeta, def.dropId, inventory);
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

    // --- Right-click: Spyglass, Copper/Phase 4 Tools, Interactive Blocks, Slab/Candle Merge, or Placement ---
    if (selected.blockId === BlockId.SPYGLASS) {
      // Spyglass zoom is handled continuously above; never place or trigger block interaction while zooming
      return;
    }

    if (this.targetHit) {
      const hit = this.targetHit;
      const [bx, by, bz] = hit.blockPos;
      const [px, py, pz] = hit.placePos;
      const [, ny] = hit.normal;
      const hasHeldItem =
        selected.blockId !== BlockId.AIR &&
        (this.gameMode === 'creative' || selected.count > 0);
      const targetMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;

      // 1. Honeycomb waxing / Copper Axe scraping on Copper blocks
      if (
        hasHeldItem &&
        (selected.blockId === BlockId.HONEYCOMB || selected.blockId === BlockId.COPPER_AXE) &&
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
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 2. Flint & Steel or Torch igniting a Candle
      if (
        hasHeldItem &&
        isCandleBlock(hit.blockId) &&
        (selected.blockId === BlockId.FLINT_AND_STEEL ||
          (selected.blockId === BlockId.TORCH && (targetMeta & 0x04) === 0)) &&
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
              this.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
      }

      // 4. Holding Glow Berries + right-clicking bottom of solid ceiling (ny < 0) -> plant Cave Vines at placePos
      if (
        hasHeldItem &&
        selected.blockId === BlockId.GLOW_BERRIES &&
        ny < 0 &&
        isBlockSolidAt(hit.blockId, targetMeta) &&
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

      // 5. Non-sneaking right-click on an interactive Redstone/container/Cave block (Cave Vines harvest, Candle extinguish)
      const targetInteractive = isInteractiveBlock(hit.blockId);
      if (targetInteractive && !this.isSneaking && world.onInteractBlock) {
        if (rightClicked) {
          const handled = world.onInteractBlock(bx, by, bz, hit.blockId);
          if (handled !== false) {
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
        if (!input.rightDown) {
          this.placeCooldown = 0;
        }
        return;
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
            this.placeCooldown = PLACE_REPEAT_COOLDOWN;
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
          const replaceable = existing === BlockId.AIR || existing === BlockId.WATER;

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
                  this.placeCooldown = PLACE_REPEAT_COOLDOWN;
                }
              }
            }
          }
        }
      } else if (!input.rightDown) {
        this.placeCooldown = 0;
      }
    } else if (!input.rightDown) {
      this.placeCooldown = 0;
    }
  }

  private grantSurvivalDrop(
    brokenBlockId: BlockId,
    brokenMeta: number,
    dropId: BlockId,
    inventory: Inventory,
  ): void {
    if (dropId === BlockId.AIR) return;
    let count = 1;
    if (
      brokenBlockId === BlockId.COPPER_ORE ||
      brokenBlockId === BlockId.DEEPSLATE_COPPER_ORE
    ) {
      count = 2 + Math.floor(Math.random() * 3); // 2..4 Raw Copper
    } else if (brokenBlockId === BlockId.AMETHYST_CLUSTER) {
      count = 2 + Math.floor(Math.random() * 3); // 2..4 Amethyst Shards
    } else if (
      brokenBlockId === BlockId.REDSTONE_ORE ||
      brokenBlockId === BlockId.DEEPSLATE_REDSTONE_ORE
    ) {
      count = 4;
    } else if (isSlabBlock(brokenBlockId) && (brokenMeta & 3) === 2) {
      count = 2; // Double slab drops 2 slabs
    } else if (isCandleBlock(brokenBlockId)) {
      count = (brokenMeta & 0x03) + 1; // 1..4 stacked candles drop all candles
    }
    inventory.addItem(dropId, count);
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

  /** Checks whether the player's collision AABB overlaps any voxel matching `targetId` (e.g. Powder Snow, Cave Vines). */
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
    const nextY = this.posY + dy;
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
      this.posY = clampedY;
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
      this.posY = clampedY;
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
