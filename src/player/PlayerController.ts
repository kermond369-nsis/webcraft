import type { InputManager } from '../core/InputManager';
import type { CameraMode, GameMode, Vec3 } from '../core/types';
import { BlockId } from '../voxel/BlockRegistry';
import { raycastVoxel, type RaycastHit } from '../voxel/Raycaster';
import type { Inventory } from './Inventory';
import {
  DOUBLE_TAP_SPACE_WINDOW,
  HARD_VOID_FLOOR_Y,
  MAX_PHYSICS_DT,
  PLAYER_EYE_HEIGHT_STAND,
  PLAYER_REACH,
} from './PlayerConstants';
import {
  doesBlockIntersectPlayerBody,
  moveAndCollide,
  type AABBBox,
} from './PlayerCollision';
import {
  applyPlayerCamera,
  cycleCameraModeValue,
  getLookDirectionFromAngles,
  MAX_PITCH,
  MOUSE_SENSITIVITY,
  SPYGLASS_SENSITIVITY_MULT,
  type CameraLike,
} from './PlayerCamera';
import {
  stepPlayerMovement,
  updateEnvironmentAndHazards,
  type SprintMemory,
} from './PlayerMovement';
import { updatePlayerItemUse } from './PlayerItemUse';
import { resetMiningState, updatePlayerMining } from './PlayerMining';

export {
  AUTO_STEP_HEIGHT,
  PLAYER_EYE_HEIGHT_SNEAK,
  PLAYER_EYE_HEIGHT_STAND,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
  PLAYER_REACH,
  PLAYER_WIDTH,
} from './PlayerConstants';
export { computePlacementMeta } from './PlayerItemUse';
export type { CameraLike } from './PlayerCamera';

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
  onBlockDrops?: (bx: number, by: number, bz: number, drops: Array<{ blockId: BlockId; count: number }>) => void;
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
   * May return `{ bounceVelY }` (e.g., Slime Block or Bed bounce).
   */
  onLanded?: (
    fallDistance: number,
    landedBlockId: BlockId,
    landedMeta: number,
  ) => LandingCallbackResult | void;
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
 *
 * Implementation is split across focused modules that share this controller's
 * public state: PlayerMovement/PlayerCollision (physics), PlayerCamera (view),
 * PlayerMining (left-click), PlayerItemUse (right-click/placement).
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

  /** Mining progress accumulator in tool-speed units (shared with PlayerMining). */
  public miningElapsed = 0;
  /** Shared break cooldown timer (seconds). */
  public mineCooldown = 0;
  /** Shared placement cooldown timer (seconds). */
  public placeCooldown = 0;
  /** Reusable AABB scratch buffer for collision queries. */
  public readonly boxScratch: AABBBox[] = [];

  private modifiers: PlayerModifiers = { ...DEFAULT_PLAYER_MODIFIERS };
  private elapsedTime = 0;
  private lastSpacePressTime = -10;
  private readonly sprintMemory: SprintMemory = {
    lastForwardPressTime: -10,
    wasForwardDown: false,
  };
  private lastWorldAccess: PlayerWorldAccess | null = null;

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
    this.cameraMode = cycleCameraModeValue(this.cameraMode);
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
   * Smoothly pushes the player by `(dx, dy, dz)` (e.g., when moved by an extending piston).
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
      moveAndCollide(this, dx, dy, dz, false, world);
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
    return getLookDirectionFromAngles(this.yaw, this.pitch);
  }

  /**
   * Synchronizes a Three.js PerspectiveCamera (or compatible object) with the active
   * `cameraMode`, including `hurtTilt` roll and third-person wall-clip prevention.
   */
  public applyToCamera(
    camera: CameraLike,
    world: PlayerWorldAccess | null = this.lastWorldAccess,
  ): void {
    applyPlayerCamera(this, camera, world);
  }

  /**
   * Returns true if the unit cube `[bx, bx+1] × [by, by+1] × [bz, bz+1]`
   * overlaps the player's collision AABB.
   */
  public doesBlockIntersectPlayer(bx: number, by: number, bz: number): boolean {
    return doesBlockIntersectPlayerBody(this, bx, by, bz);
  }

  /**
   * Per-frame player update: handles desktop PointerLock & virtual touch look/movement,
   * hotbar selection, flight toggles, Spyglass zoom, movement physics/collision,
   * voxel raycasting, mining, item use and block placement.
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
      updateEnvironmentAndHazards(this, dt, world);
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

    // Movement axes (desktop keys or mobile virtual stick)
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

    const forwardKeyDown = active && input.isKeyDown('KeyW');
    const ctrlHeld =
      active && (input.isKeyDown('ControlLeft') || input.isKeyDown('ControlRight'));

    // 3..6. Environment, sprint, medium physics, swept collision, fall tracking & landing
    stepPlayerMovement(this, this.sprintMemory, {
      dt,
      elapsedTime: this.elapsedTime,
      active,
      jump: input.jump,
      sneak: input.sneak,
      moveForward,
      moveRight,
      ctrlHeld,
      forwardKeyDown,
      world,
    });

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

    // 8. Left-click mining, then right-click item use / interaction / placement
    if (active) {
      const swing = (w: PlayerWorldAccess): void => {
        this.emitHandSwing(w);
      };
      updatePlayerMining(this, dt, input, inventory, world, swing);
      updatePlayerItemUse(this, dt, input, inventory, world, swing);
    }
  }

  private resetMining(): void {
    resetMiningState(this);
  }

  private emitHandSwing(world: PlayerWorldAccess): void {
    this.onHandSwing?.();
    world.onHandSwing?.();
  }
}
