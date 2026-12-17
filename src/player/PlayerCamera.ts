/**
 * Player view logic: look-direction math, first/third-person camera placement,
 * F5 perspective cycling, and third-person solid-only anti-clip sweeps.
 * State (`yaw`, `pitch`, `cameraMode`, ...) remains owned by PlayerController.
 */

import type { CameraMode, Vec3 } from '../core/types';
import { BlockId, getBlockDef, isBlockSolidAt } from '../voxel/BlockRegistry';
import { raycastVoxel } from '../voxel/Raycaster';

export const MOUSE_SENSITIVITY = 0.0022;
export const SPYGLASS_SENSITIVITY_MULT = 0.28;
export const MAX_PITCH = (89 * Math.PI) / 180;

// Third-person camera orbit & anti-clip constants
const THIRD_PERSON_MAX_DIST = 4.0;
const THIRD_PERSON_CLIP_MARGIN = 0.22; // > camera near plane (0.1) prevents wall-clip X-ray
const THIRD_PERSON_MIN_DIST = 0.25;
const THIRD_PERSON_RAY_SPREAD = 0.16;

export interface CameraLike {
  position: { set(x: number, y: number, z: number): unknown };
  rotation: { order: string; x: number; y: number; z: number };
}

export interface CameraWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta?: (x: number, y: number, z: number) => number;
}

/** Mutable view state owned by PlayerController and read/written by camera helpers. */
export interface PlayerCameraHost {
  posX: number;
  posY: number;
  posZ: number;
  currentEyeHeight: number;
  yaw: number;
  pitch: number;
  cameraMode: CameraMode;
  eyesInWater: boolean;
  eyesInOpaqueBlock: boolean;
  cameraInWater: boolean;
  cameraInOpaqueBlock: boolean;
  lastCameraPos: Vec3;
  getModifiers(): Readonly<{ hurtTilt: number }>;
}

/** Unit look direction vector matching Three.js Euler(pitch, yaw, 0, 'YXZ'). */
export function getLookDirectionFromAngles(yaw: number, pitch: number): Vec3 {
  const cosPitch = Math.cos(pitch);
  return [
    -Math.sin(yaw) * cosPitch,
    Math.sin(pitch),
    -Math.cos(yaw) * cosPitch,
  ];
}

/** Cycles perspective `'first' -> 'third_back' -> 'third_front' -> 'first'` (F5). */
export function cycleCameraModeValue(mode: CameraMode): CameraMode {
  if (mode === 'first') return 'third_back';
  if (mode === 'third_back') return 'third_front';
  return 'first';
}

/**
 * Synchronizes a Three.js PerspectiveCamera (or compatible object) with the active
 * `cameraMode` (`'first'`, `'third_back'`, `'third_front'`), including `hurtTilt` roll
 * and 5-ray solid-only wall-clip collision in third-person modes.
 */
export function applyPlayerCamera(
  host: PlayerCameraHost,
  camera: CameraLike,
  world: CameraWorldAccess | null,
): void {
  const eyeX = host.posX;
  const eyeY = host.posY + host.currentEyeHeight;
  const eyeZ = host.posZ;
  const tilt = host.getModifiers().hurtTilt;

  let camX = eyeX;
  let camY = eyeY;
  let camZ = eyeZ;

  camera.rotation.order = 'YXZ';

  if (host.cameraMode === 'first') {
    camera.position.set(eyeX, eyeY, eyeZ);
    camera.rotation.y = host.yaw;
    camera.rotation.x = host.pitch;
    camera.rotation.z = tilt;
  } else {
    const [lx, ly, lz] = getLookDirectionFromAngles(host.yaw, host.pitch);
    const sign = host.cameraMode === 'third_back' ? -1 : 1;
    const dx = lx * sign;
    const dy = ly * sign;
    const dz = lz * sign;

    let dist = THIRD_PERSON_MAX_DIST;
    if (world) {
      // Right & Up basis vectors perpendicular to look direction for 5-ray frustum anti-clip sweep
      const rx = Math.cos(host.yaw);
      const rz = -Math.sin(host.yaw);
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

    if (host.cameraMode === 'third_back') {
      camera.rotation.y = host.yaw;
      camera.rotation.x = host.pitch;
      camera.rotation.z = tilt;
    } else {
      // 'third_front': look back toward the player's face
      camera.rotation.y = host.yaw + Math.PI;
      camera.rotation.x = -host.pitch;
      camera.rotation.z = -tilt;
    }
  }

  host.lastCameraPos = [camX, camY, camZ];
  if (world) {
    const camBlock = world.getBlock(Math.floor(camX), Math.floor(camY), Math.floor(camZ));
    host.cameraInWater = camBlock === BlockId.WATER;
    const camDef = getBlockDef(camBlock);
    host.cameraInOpaqueBlock = camDef.opaque && camDef.solid && camDef.shape === 'cube';
  } else {
    host.cameraInWater = host.eyesInWater;
    host.cameraInOpaqueBlock = host.eyesInOpaqueBlock;
  }
}
