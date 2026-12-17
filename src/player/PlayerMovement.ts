/**
 * Player movement simulation: environment/hazard sampling, sprint detection,
 * per-medium velocity integration (flight, water, lava, cobweb, honey, powder
 * snow, ladders/vines, normal gravity), fall-distance tracking and landing
 * callbacks. Delegates swept AABB collision to PlayerCollision.
 */

import type { GameMode, Vec3 } from '../core/types';
import { BlockId, getBlockDef, isClimbableBlock } from '../voxel/BlockRegistry';
import {
  BASE_JUMP_HEIGHT,
  CLIMB_DESCEND_SPEED,
  CLIMB_MOVE_MULT,
  CLIMB_SPEED,
  COBWEB_MAX_FALL_SPEED,
  COBWEB_SPEED_MULT,
  DOUBLE_TAP_SPRINT_WINDOW,
  FLY_SPEED,
  FLY_VERTICAL_SPEED,
  GRAVITY,
  HARD_VOID_FLOOR_Y,
  HONEY_JUMP_MULT,
  HONEY_SPEED_MULT,
  HONEY_WALL_SLIDE_SPEED,
  JUMP_VELOCITY,
  LAVA_GRAVITY,
  LAVA_MAX_SINK_SPEED,
  LAVA_MOVE_SPEED,
  LAVA_SWIM_UP_SPEED,
  PLAYER_EYE_HEIGHT_SNEAK,
  PLAYER_EYE_HEIGHT_STAND,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
  POWDER_SNOW_BOOTS_CLIMB_SPEED,
  POWDER_SNOW_FREEZE_DURATION,
  POWDER_SNOW_GRAVITY_MULT,
  POWDER_SNOW_MAX_SINK_SPEED,
  POWDER_SNOW_SPEED_MULT,
  POWDER_SNOW_THAW_DURATION,
  POWDER_SNOW_WADE_JUMP_VELOCITY,
  SLOW_FALLING_GRAVITY_MULT,
  SLOW_FALLING_MAX_FALL_SPEED,
  SNEAK_SPEED,
  SPRINT_SPEED_MULT,
  TERMINAL_FALL_SPEED,
  USING_ITEM_SPEED_MULT,
  WALK_SPEED,
  WATER_GRAVITY,
  WATER_MAX_SINK_SPEED,
  WATER_MAX_UP_SPEED,
  WATER_MOVE_SPEED,
  WATER_SURFACE_HOP_SPEED,
  WATER_SWIM_UP_ACCEL,
} from './PlayerConstants';
import {
  isColumnLoaded,
  moveAndCollide,
  type AABBBox,
  type CollisionWorldAccess,
} from './PlayerCollision';
import type { PlayerModifiers } from './PlayerController';

export interface MovementWorldAccess extends CollisionWorldAccess {
  onLanded?: (
    fallDistance: number,
    landedBlockId: BlockId,
    landedMeta: number,
  ) => { bounceVelY?: number } | void;
}

/** Movement-related state owned by PlayerController. */
export interface PlayerMovementState {
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  pitch: number;
  velX: number;
  velY: number;
  velZ: number;
  gameMode: GameMode;
  grounded: boolean;
  isSneaking: boolean;
  isSprinting: boolean;
  isFlying: boolean;
  inWater: boolean;
  eyesInWater: boolean;
  eyesInLava: boolean;
  eyesInOpaqueBlock: boolean;
  eyesInPowderSnow: boolean;
  inPowderSnow: boolean;
  freezeProgress: number;
  onCaveVine: boolean;
  onClimbable: boolean;
  inLava: boolean;
  inFire: boolean;
  onCampfire: boolean;
  onMagmaBlock: boolean;
  touchingCactus: boolean;
  inCobweb: boolean;
  onHoneyBlock: boolean;
  slidingOnHoney: boolean;
  standingOnBlockId: BlockId;
  standingOnBlockMeta: number;
  standingOnBlockPos: Vec3 | null;
  fallDistance: number;
  horizSpeed: number;
  lastMovedHorizDist: number;
  jumpedThisTick: boolean;
  currentEyeHeight: number;
  wearingSnowBoots: boolean;
  onLanded?: (
    fallDistance: number,
    landedBlockId: BlockId,
    landedMeta: number,
  ) => { bounceVelY?: number } | void;
  getModifiers(): Readonly<PlayerModifiers>;
  boxScratch: AABBBox[];
}

/** Per-controller double-tap sprint memory. */
export interface SprintMemory {
  lastForwardPressTime: number;
  wasForwardDown: boolean;
}

export interface MovementStepParams {
  dt: number;
  elapsedTime: number;
  active: boolean;
  jump: boolean;
  sneak: boolean;
  moveForward: number;
  moveRight: number;
  ctrlHeld: boolean;
  forwardKeyDown: boolean;
  world: MovementWorldAccess;
}

export function computeJumpVelocity(modifiers: Readonly<PlayerModifiers>): number {
  const bonus = Math.max(0, modifiers.jumpBonusBlocks);
  if (bonus <= 0) return JUMP_VELOCITY;
  return Math.sqrt(2 * -GRAVITY * (BASE_JUMP_HEIGHT + bonus));
}

export function updateEnvironmentAndHazards(
  state: PlayerMovementState,
  dt: number,
  world: CollisionWorldAccess,
): void {
  const getBlock = world.getBlock;
  state.inWater = checkWaterOverlap(state, getBlock);

  const eyeBx = Math.floor(state.posX);
  const eyeBy = Math.floor(state.posY + state.currentEyeHeight);
  const eyeBz = Math.floor(state.posZ);
  const eyeBlock = getBlock(eyeBx, eyeBy, eyeBz);
  state.eyesInWater = eyeBlock === BlockId.WATER;
  state.eyesInLava = eyeBlock === BlockId.LAVA;
  state.eyesInPowderSnow = eyeBlock === BlockId.POWDER_SNOW;
  const eyeDef = getBlockDef(eyeBlock);
  state.eyesInOpaqueBlock = eyeDef.opaque && eyeDef.solid && eyeDef.shape === 'cube';

  state.inPowderSnow = checkBlockOverlap(state, getBlock, BlockId.POWDER_SNOW);
  state.onCaveVine = checkBlockOverlap(state, getBlock, BlockId.CAVE_VINES);
  state.onClimbable = state.onCaveVine || checkClimbableOverlap(state, getBlock);
  state.inLava = checkBlockOverlap(state, getBlock, BlockId.LAVA);
  state.inFire = checkBlockOverlap(state, getBlock, BlockId.FIRE);
  state.inCobweb = checkBlockOverlap(state, getBlock, BlockId.COBWEB);
  state.touchingCactus = checkExpandedOverlap(state, getBlock, BlockId.CACTUS, 0.06, -0.05);
  state.slidingOnHoney =
    !state.grounded && !state.isFlying && checkExpandedOverlap(state, getBlock, BlockId.HONEY_BLOCK, 0.06);

  // Check lit Campfire overlap or standing directly atop lit Campfire
  state.onCampfire = checkLitCampfireContact(state, world);

  // Powder Snow freezing progression: prevented by Snow Boots OR any leather armor (`modifiers.preventsFreeze`)
  const freezeProtected = state.wearingSnowBoots || state.getModifiers().preventsFreeze;
  if (state.inPowderSnow && !freezeProtected) {
    state.freezeProgress = Math.min(1, state.freezeProgress + dt / POWDER_SNOW_FREEZE_DURATION);
  } else if (state.freezeProgress > 0) {
    state.freezeProgress = Math.max(0, state.freezeProgress - dt / POWDER_SNOW_THAW_DURATION);
  }
}

function updateStandingBlock(state: PlayerMovementState, world: CollisionWorldAccess): void {
  if (!state.grounded) {
    state.standingOnBlockId = BlockId.AIR;
    state.standingOnBlockMeta = 0;
    state.standingOnBlockPos = null;
    state.onMagmaBlock = false;
    state.onHoneyBlock = false;
    return;
  }

  const bx = Math.floor(state.posX);
  const by = Math.floor(state.posY - 0.06);
  const bz = Math.floor(state.posZ);
  let blockId = world.getBlock(bx, by, bz);
  let tx = bx;
  let ty = by;
  let tz = bz;

  // If center footprint overhangs an edge, scan the 4 AABB foot corners for the actual supporting block
  if (blockId === BlockId.AIR) {
    const corners: ReadonlyArray<[number, number]> = [
      [state.posX - PLAYER_HALF_WIDTH + 0.02, state.posZ - PLAYER_HALF_WIDTH + 0.02],
      [state.posX + PLAYER_HALF_WIDTH - 0.02, state.posZ - PLAYER_HALF_WIDTH + 0.02],
      [state.posX - PLAYER_HALF_WIDTH + 0.02, state.posZ + PLAYER_HALF_WIDTH - 0.02],
      [state.posX + PLAYER_HALF_WIDTH - 0.02, state.posZ + PLAYER_HALF_WIDTH - 0.02],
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

  state.standingOnBlockId = blockId;
  state.standingOnBlockMeta = world.getMeta ? world.getMeta(tx, ty, tz) : 0;
  state.standingOnBlockPos = blockId !== BlockId.AIR ? [tx, ty, tz] : null;
  state.onMagmaBlock = blockId === BlockId.MAGMA_BLOCK;
  state.onHoneyBlock = blockId === BlockId.HONEY_BLOCK;
  if (blockId === BlockId.CACTUS) {
    state.touchingCactus = true;
  }
  if (blockId === BlockId.CAMPFIRE && (state.standingOnBlockMeta & 0x04) === 0) {
    state.onCampfire = true;
  }
}

function checkWaterOverlap(
  state: PlayerMovementState,
  getBlock: (x: number, y: number, z: number) => BlockId,
): boolean {
  const minX = Math.floor(state.posX - PLAYER_HALF_WIDTH + 0.05);
  const maxX = Math.floor(state.posX + PLAYER_HALF_WIDTH - 0.05);
  const minY = Math.floor(state.posY + 0.1);
  const maxY = Math.floor(state.posY + PLAYER_HEIGHT - 0.15);
  const minZ = Math.floor(state.posZ - PLAYER_HALF_WIDTH + 0.05);
  const maxZ = Math.floor(state.posZ + PLAYER_HALF_WIDTH - 0.05);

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
function checkBlockOverlap(
  state: PlayerMovementState,
  getBlock: (x: number, y: number, z: number) => BlockId,
  targetId: BlockId,
): boolean {
  const minX = Math.floor(state.posX - PLAYER_HALF_WIDTH + 0.04);
  const maxX = Math.floor(state.posX + PLAYER_HALF_WIDTH - 0.04);
  const minY = Math.floor(state.posY + 0.01);
  const maxY = Math.floor(state.posY + PLAYER_HEIGHT - 0.08);
  const minZ = Math.floor(state.posZ - PLAYER_HALF_WIDTH + 0.04);
  const maxZ = Math.floor(state.posZ + PLAYER_HALF_WIDTH - 0.04);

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
function checkClimbableOverlap(
  state: PlayerMovementState,
  getBlock: (x: number, y: number, z: number) => BlockId,
): boolean {
  const minX = Math.floor(state.posX - PLAYER_HALF_WIDTH + 0.04);
  const maxX = Math.floor(state.posX + PLAYER_HALF_WIDTH - 0.04);
  const minY = Math.floor(state.posY + 0.01);
  const maxY = Math.floor(state.posY + PLAYER_HEIGHT - 0.08);
  const minZ = Math.floor(state.posZ - PLAYER_HALF_WIDTH + 0.04);
  const maxZ = Math.floor(state.posZ + PLAYER_HALF_WIDTH - 0.04);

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
function checkExpandedOverlap(
  state: PlayerMovementState,
  getBlock: (x: number, y: number, z: number) => BlockId,
  targetId: BlockId,
  expand: number,
  yMinOff = 0.05,
): boolean {
  const minX = Math.floor(state.posX - PLAYER_HALF_WIDTH - expand);
  const maxX = Math.floor(state.posX + PLAYER_HALF_WIDTH + expand);
  const minY = Math.floor(state.posY + yMinOff);
  const maxY = Math.floor(state.posY + PLAYER_HEIGHT - 0.1);
  const minZ = Math.floor(state.posZ - PLAYER_HALF_WIDTH - expand);
  const maxZ = Math.floor(state.posZ + PLAYER_HALF_WIDTH + expand);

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

function checkLitCampfireContact(
  state: PlayerMovementState,
  world: CollisionWorldAccess,
): boolean {
  const minX = Math.floor(state.posX - PLAYER_HALF_WIDTH + 0.04);
  const maxX = Math.floor(state.posX + PLAYER_HALF_WIDTH - 0.04);
  const minY = Math.floor(state.posY - 0.05);
  const maxY = Math.floor(state.posY + 0.55);
  const minZ = Math.floor(state.posZ - PLAYER_HALF_WIDTH + 0.04);
  const maxZ = Math.floor(state.posZ + PLAYER_HALF_WIDTH - 0.04);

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
 * Advances one player simulation step: hazards, eye height, sprint state,
 * medium-specific velocity integration, swept collision, fall tracking and landing.
 */
export function stepPlayerMovement(
  state: PlayerMovementState,
  sprintMemory: SprintMemory,
  params: MovementStepParams,
): void {
  const { dt, elapsedTime, active, world } = params;

  // 3. Environment immersion, climbables, eye occlusion & hazard checks
  updateEnvironmentAndHazards(state, dt, world);

  // 4. Movement, Sneak & Sprint state
  const sneaking = active && params.sneak && !state.isFlying;
  state.isSneaking = sneaking;

  const targetEyeHeight = sneaking ? PLAYER_EYE_HEIGHT_SNEAK : PLAYER_EYE_HEIGHT_STAND;
  const eyeAlpha = 1 - Math.exp(-18 * dt);
  state.currentEyeHeight += (targetEyeHeight - state.currentEyeHeight) * eyeAlpha;

  const moveForward = params.moveForward;
  const moveRight = params.moveRight;

  // Sprint detection: Ctrl held OR double-tap KeyW while moving forward
  const forwardKeyDown = params.forwardKeyDown;
  if (forwardKeyDown && !sprintMemory.wasForwardDown) {
    if (elapsedTime - sprintMemory.lastForwardPressTime <= DOUBLE_TAP_SPRINT_WINDOW) {
      state.isSprinting = true;
      sprintMemory.lastForwardPressTime = -10;
    } else {
      sprintMemory.lastForwardPressTime = elapsedTime;
    }
  }
  sprintMemory.wasForwardDown = forwardKeyDown;

  const ctrlHeld = params.ctrlHeld;
  if (ctrlHeld && moveForward > 0.2) {
    state.isSprinting = true;
  }

  const modifiers = state.getModifiers();
  const canActuallySprint =
    active &&
    moveForward > 0.2 &&
    !sneaking &&
    !state.isFlying &&
    modifiers.canSprint &&
    !modifiers.usingItem &&
    !state.inCobweb &&
    !state.inLava &&
    !(state.inPowderSnow && !state.wearingSnowBoots) &&
    (!state.inWater || state.eyesInWater || modifiers.dolphinsGrace);

  if (!canActuallySprint) {
    state.isSprinting = false;
  }

  const yaw = state.yaw;
  const fwdDirX = -Math.sin(yaw);
  const fwdDirZ = -Math.cos(yaw);
  const rightDirX = Math.cos(yaw);
  const rightDirZ = -Math.sin(yaw);

  const wishX = fwdDirX * moveForward + rightDirX * moveRight;
  const wishZ = fwdDirZ * moveForward + rightDirZ * moveRight;

  // Effective speed and jump multipliers from status effects, item use & blocks
  const statusSpeedMult = Math.max(0, modifiers.speedMult);
  const itemUseMult = modifiers.usingItem ? USING_ITEM_SPEED_MULT : 1.0;
  const honeyMult = state.onHoneyBlock ? HONEY_SPEED_MULT : 1.0;
  const sprintMult = state.isSprinting ? SPRINT_SPEED_MULT : 1.0;
  const jumpVelocity = computeJumpVelocity(modifiers);

  const columnLoaded = isColumnLoaded(state.posX, state.posZ, world);

  // 5. Velocity integration
  if (state.isFlying && state.gameMode === 'creative') {
    const flySpeed = FLY_SPEED * (ctrlHeld ? 1.45 : 1.0);
    const targetVx = wishX * flySpeed;
    const targetVz = wishZ * flySpeed;
    let targetVy = 0;
    if (active) {
      if (params.jump) targetVy += FLY_VERTICAL_SPEED;
      if (params.sneak) targetVy -= FLY_VERTICAL_SPEED;
    }

    const flyBlend = 1 - Math.exp(-14 * dt);
    state.velX += (targetVx - state.velX) * flyBlend;
    state.velY += (targetVy - state.velY) * flyBlend;
    state.velZ += (targetVz - state.velZ) * flyBlend;
    state.fallDistance = 0;
  } else if (!columnLoaded) {
    // Bug #1 safeguard: freeze gravity & horizontal drift while player's chunk streams in
    state.velX *= Math.exp(-12 * dt);
    state.velZ *= Math.exp(-12 * dt);
    if (state.velY < 0) state.velY = 0;
    state.fallDistance = 0;
  } else if (state.inCobweb) {
    const maxSpeed = WALK_SPEED * COBWEB_SPEED_MULT * statusSpeedMult * itemUseMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const webBlend = 1 - Math.exp(-14 * dt);
    state.velX += (targetVx - state.velX) * webBlend;
    state.velZ += (targetVz - state.velZ) * webBlend;

    if (active && params.jump && state.grounded) {
      state.velY = jumpVelocity * 0.42;
      state.grounded = false;
      state.jumpedThisTick = true;
    } else {
      state.velY = Math.max(COBWEB_MAX_FALL_SPEED, state.velY + GRAVITY * 0.15 * dt);
    }
    state.fallDistance = 0;
  } else if (state.inLava) {
    const maxSpeed = LAVA_MOVE_SPEED * statusSpeedMult * itemUseMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const lavaBlend = 1 - Math.exp(-7 * dt);
    state.velX += (targetVx - state.velX) * lavaBlend;
    state.velZ += (targetVz - state.velZ) * lavaBlend;

    if (active && params.jump) {
      state.velY = Math.min(LAVA_SWIM_UP_SPEED, state.velY + 14.0 * dt);
    } else {
      state.velY = Math.max(LAVA_MAX_SINK_SPEED, state.velY + LAVA_GRAVITY * dt);
    }
    state.fallDistance = 0;
  } else if (state.inWater) {
    // Note: StatusEffects.getModifiers(inWater) already applies Dolphin's Grace 2.4x to statusSpeedMult!
    const swimMult = (state.isSprinting ? 1.25 : 1.0) * statusSpeedMult * itemUseMult;
    const targetVx = wishX * WATER_MOVE_SPEED * swimMult;
    const targetVz = wishZ * WATER_MOVE_SPEED * swimMult;
    const waterBlend = 1 - Math.exp(-8 * dt);
    state.velX += (targetVx - state.velX) * waterBlend;
    state.velZ += (targetVz - state.velZ) * waterBlend;

    if (active && params.jump) {
      const headAboveWater =
        world.getBlock(
          Math.floor(state.posX),
          Math.floor(state.posY + PLAYER_HEIGHT - 0.1),
          Math.floor(state.posZ),
        ) !== BlockId.WATER;
      if (headAboveWater && state.velY >= 0 && state.velY < WATER_SURFACE_HOP_SPEED) {
        state.velY = Math.min(WATER_SURFACE_HOP_SPEED, state.velY + WATER_SWIM_UP_ACCEL * dt);
      } else {
        state.velY = Math.min(WATER_MAX_UP_SPEED, state.velY + WATER_SWIM_UP_ACCEL * dt);
      }
    } else {
      state.velY += WATER_GRAVITY * dt;
      state.velY *= Math.exp(-3.5 * dt);
      if (state.velY < WATER_MAX_SINK_SPEED) {
        state.velY = WATER_MAX_SINK_SPEED;
      }
    }
    state.fallDistance = 0;
  } else if (state.onClimbable) {
    // Ladder & Cave Vine climbing: gravity neutralized; Space or Forward climbs (+3.2 m/s);
    // holding Shift holds vertical position cleanly!
    const maxSpeed =
      (sneaking ? SNEAK_SPEED : WALK_SPEED * CLIMB_MOVE_MULT) * statusSpeedMult * itemUseMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const climbHorizBlend = 1 - Math.exp(-12 * dt);
    state.velX += (targetVx - state.velX) * climbHorizBlend;
    state.velZ += (targetVz - state.velZ) * climbHorizBlend;

    if (sneaking) {
      state.velY = 0;
    } else if (active && (params.jump || moveForward > 0.15)) {
      const climbBlend = 1 - Math.exp(-18 * dt);
      state.velY += (CLIMB_SPEED - state.velY) * climbBlend;
      state.grounded = false;
    } else {
      const targetVy = state.grounded ? 0 : CLIMB_DESCEND_SPEED;
      const descendBlend = 1 - Math.exp(-14 * dt);
      state.velY += (targetVy - state.velY) * descendBlend;
    }
    state.fallDistance = 0;
  } else if (state.inPowderSnow && !state.wearingSnowBoots) {
    // Powder Snow without Snow Boots: slow sinking (25% gravity, max -1.2 m/s),
    // horizontal movement slowed to 0.38x, fall impact damped cleanly, soft wading jump
    const maxSpeed =
      (sneaking ? SNEAK_SPEED : WALK_SPEED) * POWDER_SNOW_SPEED_MULT * statusSpeedMult * itemUseMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const snowBlend = 1 - Math.exp(-12 * dt);
    state.velX += (targetVx - state.velX) * snowBlend;
    state.velZ += (targetVz - state.velZ) * snowBlend;

    if (state.velY < POWDER_SNOW_MAX_SINK_SPEED) {
      state.velY = POWDER_SNOW_MAX_SINK_SPEED;
    }

    if (active && params.jump) {
      if (state.grounded) {
        state.velY = POWDER_SNOW_WADE_JUMP_VELOCITY;
        state.grounded = false;
        state.jumpedThisTick = true;
      } else {
        state.velY = Math.min(2.6, state.velY + 14.0 * dt);
      }
    } else {
      state.velY += GRAVITY * POWDER_SNOW_GRAVITY_MULT * dt;
      if (state.velY < POWDER_SNOW_MAX_SINK_SPEED) {
        state.velY = POWDER_SNOW_MAX_SINK_SPEED;
      }
    }
    state.fallDistance = 0;
  } else if (state.inPowderSnow && state.wearingSnowBoots) {
    // Inside Powder Snow while wearing Snow Boots: normal movement & hold Space to climb right out
    const maxSpeed =
      (sneaking ? SNEAK_SPEED : WALK_SPEED * sprintMult) * statusSpeedMult * itemUseMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const blend = 1 - Math.exp(-14 * dt);
    state.velX += (targetVx - state.velX) * blend;
    state.velZ += (targetVz - state.velZ) * blend;

    if (active && params.jump) {
      state.velY = Math.max(state.velY, POWDER_SNOW_BOOTS_CLIMB_SPEED);
      state.grounded = false;
      state.jumpedThisTick = true;
    } else {
      state.velY += GRAVITY * 0.5 * dt;
      if (state.velY < -6.0) {
        state.velY = -6.0;
      }
    }
    state.fallDistance = 0;
  } else {
    const baseSpeed = sneaking ? SNEAK_SPEED : WALK_SPEED * sprintMult;
    const maxSpeed = baseSpeed * statusSpeedMult * itemUseMult * honeyMult;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const accelRate = state.grounded ? 18 : 7.5;
    const blend = 1 - Math.exp(-accelRate * dt);
    state.velX += (targetVx - state.velX) * blend;
    state.velZ += (targetVz - state.velZ) * blend;

    if (state.grounded && active && params.jump) {
      state.velY = jumpVelocity * (state.onHoneyBlock ? HONEY_JUMP_MULT : 1.0);
      state.grounded = false;
      state.jumpedThisTick = true;
    }

    if (modifiers.slowFalling) {
      state.velY += GRAVITY * SLOW_FALLING_GRAVITY_MULT * dt;
      if (state.velY < SLOW_FALLING_MAX_FALL_SPEED) {
        state.velY = SLOW_FALLING_MAX_FALL_SPEED;
      }
      state.fallDistance = 0;
    } else {
      state.velY += GRAVITY * dt;
      if (state.velY < TERMINAL_FALL_SPEED) {
        state.velY = TERMINAL_FALL_SPEED;
      }
    }

    // Authentic Honey Block wall-sliding slows descent and resets fall distance
    if (state.slidingOnHoney && state.velY < HONEY_WALL_SLIDE_SPEED) {
      state.velY = HONEY_WALL_SLIDE_SPEED;
      state.fallDistance = 0;
    }
  }

  // 6. Stepped per-axis sub-block AABB collision + automatic 0.55-block slab/stair step-up + fall tracking
  const prevX = state.posX;
  const prevY = state.posY;
  const prevZ = state.posZ;
  const wasGrounded = state.grounded;

  moveAndCollide(
    state,
    state.velX * dt,
    state.velY * dt,
    state.velZ * dt,
    sneaking,
    world,
  );

  // Clamp to hard void floor so posY can never diverge to -Infinity
  if (state.posY < HARD_VOID_FLOOR_Y) {
    state.posY = HARD_VOID_FLOOR_Y;
    if (state.velY < 0) state.velY = 0;
  }

  // Track horizontal displacement & speed
  const movedHoriz = Math.hypot(state.posX - prevX, state.posZ - prevZ);
  state.horizSpeed = dt > 1e-5 ? movedHoriz / dt : 0;
  if (!state.isFlying) {
    state.lastMovedHorizDist += movedHoriz;
  }

  // Update supporting block under feet & resolve landing fall distance
  updateStandingBlock(state, world);
  const actualDy = state.posY - prevY;
  const negatesFall =
    state.isFlying ||
    state.inWater ||
    state.inLava ||
    state.inPowderSnow ||
    state.inCobweb ||
    state.onClimbable ||
    state.slidingOnHoney ||
    modifiers.slowFalling;

  if (negatesFall) {
    state.fallDistance = 0;
  } else if (!state.grounded) {
    if (actualDy < 0) {
      state.fallDistance += -actualDy;
    } else if (actualDy > 0.05) {
      // Ascending resets downward accumulation cleanly
      state.fallDistance = 0;
    }
  } else if (!wasGrounded && state.grounded) {
    // Transitioned from airborne -> grounded: notify SurvivalVitals / bounce handler!
    const impactDist = state.fallDistance + (actualDy < 0 ? -actualDy : 0);
    state.fallDistance = 0;
    if (impactDist > 0.25) {
      const resA = state.onLanded?.(impactDist, state.standingOnBlockId, state.standingOnBlockMeta);
      const resB = world.onLanded?.(impactDist, state.standingOnBlockId, state.standingOnBlockMeta);
      const bounce = resA?.bounceVelY ?? resB?.bounceVelY;
      if (bounce !== undefined && bounce > 0 && !sneaking) {
        state.velY = bounce;
        state.grounded = false;
      }
    }
  } else if (state.grounded) {
    state.fallDistance = 0;
  }
}
