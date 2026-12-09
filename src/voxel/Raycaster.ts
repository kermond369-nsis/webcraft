import type { Vec3 } from '../core/types';
import { BlockId, isSelectable } from './BlockRegistry';

export interface RaycastHit {
  hit: true;
  /** World integer coordinates of the targeted voxel. */
  blockPos: Vec3;
  /** World integer coordinates of the adjacent empty voxel where a new block would be placed. */
  placePos: Vec3;
  /** Outward face normal of the hit voxel face (each component in {-1, 0, 1}). */
  normal: Vec3;
  /** Exact fractional world coordinate where the ray intersected the voxel face. */
  hitPoint: Vec3;
  /** Block ID at blockPos. */
  blockId: BlockId;
  /** Ray travel distance in blocks from origin to the hit point. */
  distance: number;
}

export type BlockGetter = (x: number, y: number, z: number) => BlockId;

export interface RaycastOptions {
  /** When true, also hits `WATER` and `LAVA` fluid blocks (source blocks when `getMeta` is provided). */
  includeFluids?: boolean;
  /** Optional metadata getter used with `includeFluids` to match source blocks (`(meta & 0x0f) === 0`). */
  getMeta?: (x: number, y: number, z: number) => number;
}

/**
 * Exact Amanatides & Woo 3D DDA voxel raycaster.
 *
 * Traverses integer voxel boundaries along a ray from `origin` in `direction`
 * up to `maxDistance` blocks, skipping non-selectable blocks (e.g. Air, Water unless
 * `options.includeFluids` is enabled), and reporting the exact fractional `hitPoint`
 * for sub-block placement (slabs/stairs).
 *
 * @param origin Ray origin in world coordinates (typically player eye position).
 * @param direction Ray direction vector (normalized internally).
 * @param getBlock Sampler returning the BlockId at integer world coordinates.
 * @param maxDistance Maximum reach distance in blocks (default 6.0).
 * @param options Optional fluid-inclusion and metadata options.
 * @returns RaycastHit describing the first hit voxel, or null.
 */
export function raycastVoxel(
  origin: Vec3,
  direction: Vec3,
  getBlock: BlockGetter,
  maxDistance = 6.0,
  options?: RaycastOptions,
): RaycastHit | null {
  let [dx, dy, dz] = direction;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-8 || maxDistance <= 0) {
    return null;
  }
  dx /= len;
  dy /= len;
  dz /= len;

  const includeFluids = options?.includeFluids === true;
  const getMeta = options?.getMeta;

  const matchesTarget = (blockId: BlockId, x: number, y: number, z: number): boolean => {
    if (isSelectable(blockId)) return true;
    if (includeFluids && (blockId === BlockId.WATER || blockId === BlockId.LAVA)) {
      return !getMeta || (getMeta(x, y, z) & 0x0f) === 0;
    }
    return false;
  };

  const [ox, oy, oz] = origin;

  // Current integer voxel coordinates
  let vx = Math.floor(ox);
  let vy = Math.floor(oy);
  let vz = Math.floor(oz);

  // Check if the ray starts inside a target voxel (e.g. standing inside a torch or fluid source when scooping)
  const startBlock = getBlock(vx, vy, vz);
  if (matchesTarget(startBlock, vx, vy, vz)) {
    return {
      hit: true,
      blockPos: [vx, vy, vz],
      placePos: [vx, vy, vz],
      normal: [0, 0, 0],
      hitPoint: [ox, oy, oz],
      blockId: startBlock,
      distance: 0,
    };
  }

  // Step direction per axis (+1, -1, or 0)
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  // Parametric ray distance required to cross one full voxel along each axis
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;

  // Parametric ray distance to the first voxel boundary along each axis
  let tMaxX =
    dx > 0
      ? (vx + 1 - ox) * tDeltaX
      : dx < 0
        ? (ox - vx) * tDeltaX
        : Infinity;
  let tMaxY =
    dy > 0
      ? (vy + 1 - oy) * tDeltaY
      : dy < 0
        ? (oy - vy) * tDeltaY
        : Infinity;
  let tMaxZ =
    dz > 0
      ? (vz + 1 - oz) * tDeltaZ
      : dz < 0
        ? (oz - vz) * tDeltaZ
        : Infinity;

  // Safety upper bound on DDA steps (a ray of length D crosses at most 3*D + 3 faces)
  const maxSteps = Math.ceil(maxDistance * 4) + 16;

  let t = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (let step = 0; step < maxSteps; step++) {
    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        if (t > maxDistance) break;
        vx += stepX;
        tMaxX += tDeltaX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else {
        t = tMaxZ;
        if (t > maxDistance) break;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    } else {
      if (tMaxY < tMaxZ) {
        t = tMaxY;
        if (t > maxDistance) break;
        vy += stepY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        t = tMaxZ;
        if (t > maxDistance) break;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    }

    const blockId = getBlock(vx, vy, vz);
    if (matchesTarget(blockId, vx, vy, vz)) {
      return {
        hit: true,
        blockPos: [vx, vy, vz],
        placePos: [vx + nx, vy + ny, vz + nz],
        normal: [nx, ny, nz],
        hitPoint: [ox + dx * t, oy + dy * t, oz + dz * t],
        blockId,
        distance: t,
      };
    }
  }

  return null;
}

/**
 * Convenience class wrapper around `raycastVoxel` for callers preferring an instance API.
 */
export class Raycaster {
  public readonly maxDistance: number;

  constructor(maxDistance = 6.0) {
    this.maxDistance = maxDistance;
  }

  public cast(
    origin: Vec3,
    direction: Vec3,
    getBlock: BlockGetter,
    maxDistance = this.maxDistance,
    options?: RaycastOptions,
  ): RaycastHit | null {
    return raycastVoxel(origin, direction, getBlock, maxDistance, options);
  }
}
