/**
 * Player movement collision: state-aware voxel AABB generation, swept per-axis
 * sub-block resolution, 0.55-block slab/stair auto step-up, grounded sneak edge
 * protection, and unloaded-chunk / hard void floor boundaries.
 *
 * The mutable physical state remains owned by PlayerController; this module
 * operates on the shared fields through `PlayerCollisionBody`.
 */

import { BlockId, isBlockSolidAt, isSlabBlock, isStairBlock } from '../voxel/BlockRegistry';
import { worldToChunkCoord } from '../voxel/Chunk';
import {
  AUTO_STEP_HEIGHT,
  COLLISION_EPS,
  HARD_VOID_FLOOR_Y,
  MAX_SUBSTEP_DIST,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
} from './PlayerConstants';

export interface AABBBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface CollisionWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta?: (x: number, y: number, z: number) => number;
  isChunkLoaded?: (cx: number, cz: number) => boolean;
}

export interface PlayerCollisionBody {
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  grounded: boolean;
  isFlying: boolean;
  wearingSnowBoots: boolean;
  boxScratch: AABBBox[];
}

/**
 * Returns the exact 0, 1, or 2 collision AABBs for voxel `(x, y, z)` given its `(id, meta)`.
 * Supports full cubes, open/closed doors/trapdoors/fence gates, bottom/top/double slabs,
 * 4-directional upright/upside-down stairs, low beds/daylight sensors/campfires/farmlands,
 * inset cacti, tiltable Big Dripleaf platforms, and conditional solid Powder Snow support
 * beneath the player's feet when wearing Snow Boots.
 */
export function appendBlockBoxes(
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

/** Returns true when world chunk `(cx, cz)` is loaded (or when the world has no streaming info). */
export function isColumnLoaded(
  wx: number,
  wz: number,
  world: Pick<CollisionWorldAccess, 'isChunkLoaded'>,
): boolean {
  if (!world.isChunkLoaded) return true;
  return world.isChunkLoaded(worldToChunkCoord(wx), worldToChunkCoord(wz));
}

/** Returns true if the unit cube `[bx, bx+1] × [by, by+1] × [bz, bz+1]` overlaps the player's collision AABB. */
export function doesBlockIntersectPlayerBody(
  body: Pick<PlayerCollisionBody, 'posX' | 'posY' | 'posZ'>,
  bx: number,
  by: number,
  bz: number,
): boolean {
  const margin = 1e-4;
  const pMinX = body.posX - PLAYER_HALF_WIDTH + margin;
  const pMaxX = body.posX + PLAYER_HALF_WIDTH - margin;
  const pMinY = body.posY + margin;
  const pMaxY = body.posY + PLAYER_HEIGHT - margin;
  const pMinZ = body.posZ - PLAYER_HALF_WIDTH + margin;
  const pMaxZ = body.posZ + PLAYER_HALF_WIDTH - margin;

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
export function doesPlacedShapeIntersectPlayerBody(
  body: Pick<PlayerCollisionBody, 'posX' | 'posY' | 'posZ' | 'boxScratch'>,
  bx: number,
  by: number,
  bz: number,
  blockId: BlockId,
  meta: number,
): boolean {
  const boxes = body.boxScratch;
  boxes.length = 0;
  appendBlockBoxes(boxes, bx, by, bz, blockId, meta);
  if (boxes.length === 0) return false;

  const margin = 1e-4;
  const pMinX = body.posX - PLAYER_HALF_WIDTH + margin;
  const pMaxX = body.posX + PLAYER_HALF_WIDTH - margin;
  const pMinY = body.posY + margin;
  const pMaxY = body.posY + PLAYER_HEIGHT - margin;
  const pMinZ = body.posZ - PLAYER_HALF_WIDTH + margin;
  const pMaxZ = body.posZ + PLAYER_HALF_WIDTH - margin;

  for (const b of boxes) {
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
 * Collects all solid sub-block collision AABBs intersecting the given world-space bounds.
 * When `includePowderSnow` is true (Snow Boots downward support), `POWDER_SNOW` acts as solid ground.
 */
function collectSolidBoxes(
  body: PlayerCollisionBody,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  world: CollisionWorldAccess,
  includePowderSnow = false,
): readonly AABBBox[] {
  const out = body.boxScratch;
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
function hasSolidSupportBelow(
  body: PlayerCollisionBody,
  px: number,
  py: number,
  pz: number,
  world: CollisionWorldAccess,
): boolean {
  const pMinX = px - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxX = px + PLAYER_HALF_WIDTH - COLLISION_EPS;
  const pMinZ = pz - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxZ = pz + PLAYER_HALF_WIDTH - COLLISION_EPS;

  const boxes = collectSolidBoxes(
    body,
    pMinX,
    pMaxX,
    py - 0.08,
    py + COLLISION_EPS,
    pMinZ,
    pMaxZ,
    world,
    body.wearingSnowBoots,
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
export function moveAndCollide(
  body: PlayerCollisionBody,
  dx: number,
  dy: number,
  dz: number,
  sneaking: boolean,
  world: CollisionWorldAccess,
): void {
  const maxDelta = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  const steps = Math.max(1, Math.ceil(maxDelta / MAX_SUBSTEP_DIST));
  const stepDx = dx / steps;
  const stepDy = dy / steps;
  const stepDz = dz / steps;

  for (let s = 0; s < steps; s++) {
    const wasGrounded = body.grounded;
    const guardEdges =
      sneaking &&
      wasGrounded &&
      !body.isFlying &&
      hasSolidSupportBelow(body, body.posX, body.posY, body.posZ, world);

    let allowedDx = stepDx;
    let allowedDz = stepDz;

    if (guardEdges) {
      if (allowedDx !== 0 && !hasSolidSupportBelow(body, body.posX + allowedDx, body.posY, body.posZ, world)) {
        allowedDx = clampSneakStepX(body, allowedDx, world);
        body.velX = 0;
      }
      if (allowedDz !== 0 && !hasSolidSupportBelow(body, body.posX + allowedDx, body.posY, body.posZ + allowedDz, world)) {
        allowedDz = clampSneakStepZ(body, allowedDz, body.posX + allowedDx, world);
        body.velZ = 0;
      }
    }

    const startX = body.posX;
    const startY = body.posY;
    const startZ = body.posZ;
    const savedVx = body.velX;
    const savedVz = body.velZ;

    const blockedX = allowedDx !== 0 ? resolveAxisX(body, allowedDx, world) : false;
    const blockedZ = allowedDz !== 0 ? resolveAxisZ(body, allowedDz, world) : false;

    // Smooth automatic 0.55-block step-up when grounded and blocked horizontally by a slab/stair step
    if ((blockedX || blockedZ) && wasGrounded && !body.isFlying && !guardEdges) {
      const normalX = body.posX;
      const normalZ = body.posZ;
      const normalVx = body.velX;
      const normalVz = body.velZ;
      const normalDistSq =
        (normalX - startX) * (normalX - startX) + (normalZ - startZ) * (normalZ - startZ);

      // Attempt stepped path: lift up by AUTO_STEP_HEIGHT, traverse horizontally, settle onto step
      body.posX = startX;
      body.posY = startY;
      body.posZ = startZ;
      body.velX = savedVx;
      body.velZ = savedVz;

      resolveAxisY(body, AUTO_STEP_HEIGHT, world);
      if (allowedDx !== 0) resolveAxisX(body, allowedDx, world);
      if (allowedDz !== 0) resolveAxisZ(body, allowedDz, world);
      resolveAxisY(body, -AUTO_STEP_HEIGHT - 0.02, world);

      const stepDistSq =
        (body.posX - startX) * (body.posX - startX) +
        (body.posZ - startZ) * (body.posZ - startZ);
      const stepGainY = body.posY - startY;

      if (
        stepDistSq > normalDistSq + 1e-6 &&
        stepGainY > 0.01 &&
        stepGainY <= AUTO_STEP_HEIGHT + 1e-3 &&
        body.grounded
      ) {
        // Keep stepped position and preserve horizontal momentum
        body.velX = savedVx;
        body.velZ = savedVz;
      } else {
        // Revert to standard wall-clamped horizontal position
        body.posX = normalX;
        body.posY = startY;
        body.posZ = normalZ;
        body.velX = normalVx;
        body.velZ = normalVz;
        body.grounded = wasGrounded;
      }
    }

    // --- Y Axis ---
    if (stepDy !== 0) {
      resolveAxisY(body, stepDy, world);
    } else {
      body.grounded = hasSolidSupportBelow(body, body.posX, body.posY, body.posZ, world);
    }
  }
}

function clampSneakStepX(body: PlayerCollisionBody, dx: number, world: CollisionWorldAccess): number {
  let lo = 0;
  let hi = dx;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) * 0.5;
    if (hasSolidSupportBelow(body, body.posX + mid, body.posY, body.posZ, world)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function clampSneakStepZ(
  body: PlayerCollisionBody,
  dz: number,
  testX: number,
  world: CollisionWorldAccess,
): number {
  let lo = 0;
  let hi = dz;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) * 0.5;
    if (hasSolidSupportBelow(body, testX, body.posY, body.posZ + mid, world)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function resolveAxisX(body: PlayerCollisionBody, dx: number, world: CollisionWorldAccess): boolean {
  const nextX = body.posX + dx;

  // Bug #1 safeguard: block entering an unloaded chunk horizontally from a loaded column
  if (
    world.isChunkLoaded &&
    isColumnLoaded(body.posX, body.posZ, world)
  ) {
    const probeX = dx > 0 ? nextX + PLAYER_HALF_WIDTH : nextX - PLAYER_HALF_WIDTH;
    if (!isColumnLoaded(probeX, body.posZ, world)) {
      body.velX = 0;
      return true;
    }
  }

  const pMinY = body.posY + COLLISION_EPS;
  const pMaxY = body.posY + PLAYER_HEIGHT - COLLISION_EPS;
  const pMinZ = body.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxZ = body.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;

  const queryMinX = Math.min(body.posX, nextX) - PLAYER_HALF_WIDTH;
  const queryMaxX = Math.max(body.posX, nextX) + PLAYER_HALF_WIDTH;
  const boxes = collectSolidBoxes(
    body,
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
    const curRight = body.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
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
    const curLeft = body.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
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

  body.posX = clampedX;
  if (hit) body.velX = 0;
  return hit;
}

function resolveAxisZ(body: PlayerCollisionBody, dz: number, world: CollisionWorldAccess): boolean {
  const nextZ = body.posZ + dz;

  // Bug #1 safeguard: block entering an unloaded chunk horizontally from a loaded column
  if (
    world.isChunkLoaded &&
    isColumnLoaded(body.posX, body.posZ, world)
  ) {
    const probeZ = dz > 0 ? nextZ + PLAYER_HALF_WIDTH : nextZ - PLAYER_HALF_WIDTH;
    if (!isColumnLoaded(body.posX, probeZ, world)) {
      body.velZ = 0;
      return true;
    }
  }

  const pMinX = body.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxX = body.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
  const pMinY = body.posY + COLLISION_EPS;
  const pMaxY = body.posY + PLAYER_HEIGHT - COLLISION_EPS;

  const queryMinZ = Math.min(body.posZ, nextZ) - PLAYER_HALF_WIDTH;
  const queryMaxZ = Math.max(body.posZ, nextZ) + PLAYER_HALF_WIDTH;
  const boxes = collectSolidBoxes(
    body,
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
    const curFront = body.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;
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
    const curBack = body.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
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

  body.posZ = clampedZ;
  if (hit) body.velZ = 0;
  return hit;
}

function resolveAxisY(body: PlayerCollisionBody, dy: number, world: CollisionWorldAccess): boolean {
  const nextY = Math.max(HARD_VOID_FLOOR_Y, body.posY + dy);
  const pMinX = body.posX - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxX = body.posX + PLAYER_HALF_WIDTH - COLLISION_EPS;
  const pMinZ = body.posZ - PLAYER_HALF_WIDTH + COLLISION_EPS;
  const pMaxZ = body.posZ + PLAYER_HALF_WIDTH - COLLISION_EPS;

  const queryMinY = Math.min(body.posY, nextY);
  const queryMaxY = Math.max(body.posY, nextY) + PLAYER_HEIGHT;
  const boxes = collectSolidBoxes(
    body,
    pMinX,
    pMaxX,
    queryMinY,
    queryMaxY,
    pMinZ,
    pMaxZ,
    world,
    dy < 0 && body.wearingSnowBoots,
  );

  let clampedY = nextY;
  let hit = false;

  if (dy > 0) {
    body.grounded = false;
    const curTop = body.posY + PLAYER_HEIGHT - COLLISION_EPS;
    for (const b of boxes) {
      if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
        continue;
      }
      if (b.minY >= curTop && clampedY + PLAYER_HEIGHT > b.minY) {
        clampedY = Math.min(clampedY, b.minY - PLAYER_HEIGHT);
        hit = true;
      }
    }
    body.posY = Math.max(HARD_VOID_FLOOR_Y, clampedY);
    if (hit) body.velY = 0;
    return hit;
  } else {
    const curBottom = body.posY + COLLISION_EPS;
    for (const b of boxes) {
      if (pMaxX <= b.minX || pMinX >= b.maxX || pMaxZ <= b.minZ || pMinZ >= b.maxZ) {
        continue;
      }
      if (b.maxY <= curBottom && clampedY < b.maxY) {
        clampedY = Math.max(clampedY, b.maxY);
        hit = true;
      }
    }
    body.posY = Math.max(HARD_VOID_FLOOR_Y, clampedY);
    // Hard void floor is terminal: stop downward velocity instead of leaving it at terminal speed.
    if (body.posY <= HARD_VOID_FLOOR_Y && body.velY < 0) {
      body.velY = 0;
    }
    if (hit) {
      body.velY = 0;
      body.grounded = true;
    } else {
      body.grounded = false;
    }
    return hit;
  }
}
