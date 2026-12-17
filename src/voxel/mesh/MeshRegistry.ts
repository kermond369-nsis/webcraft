import {
  BLOCK_DEFS,
  BlockId,
  getBlockDef,
  getBlockFaceTexture,
  isOpaque,
  TextureId,
} from '../BlockRegistry';
import { FACES } from './MeshBuffer';
import type {
  CustomShapeBuilder,
  DirectionalOpaqueFaceResolver,
  DirectionalOpaqueFaceResult,
  TranslucentBlockBuilder,
} from './MeshContracts';

export const OPPOSITE_DIR = [2, 3, 0, 1, 5, 4] as const;
export const FACE_TO_DIR6 = [1, 3, 4, 5, 2, 0] as const;
export const LUT_SIZE = 512;

export const lutOpaque = new Uint8Array(LUT_SIZE);
export const lutOpaqueCube = new Uint8Array(LUT_SIZE);
export const lutDynamicOpaque = new Uint8Array(LUT_SIZE);
export const lutEmit = new Uint8Array(LUT_SIZE);
export const lutFaceTex = new Uint16Array(LUT_SIZE * 6);

let lutInitialized = false;

const dynamicOpaqueResolvers = new Map<number, DirectionalOpaqueFaceResolver>();
const customShapeBuilders = new Map<string, CustomShapeBuilder>();
const customBlockBuilders = new Map<number, CustomShapeBuilder>();
const translucentBlockBuilders = new Map<number, TranslucentBlockBuilder>();

export function registerDirectionalOpaqueBlock(
  blockId: number,
  resolver: DirectionalOpaqueFaceResolver,
): void {
  dynamicOpaqueResolvers.set(blockId, resolver);
  if (blockId >= 0 && blockId < LUT_SIZE) {
    lutDynamicOpaque[blockId] = 1;
  }
}

export function registerCustomShape(shape: string, builder: CustomShapeBuilder): void {
  customShapeBuilders.set(shape, builder);
}

export function registerCustomBlockBuilder(blockId: number, builder: CustomShapeBuilder): void {
  customBlockBuilders.set(blockId, builder);
}

export function registerTranslucentBlock(blockId: number, builder: TranslucentBlockBuilder): void {
  translucentBlockBuilders.set(blockId, builder);
}

export function getCustomShapeBuilder(shape: string): CustomShapeBuilder | undefined {
  return customShapeBuilders.get(shape);
}

export function getCustomBlockBuilder(blockId: number): CustomShapeBuilder | undefined {
  return customBlockBuilders.get(blockId);
}

export function getTranslucentBlockBuilder(
  blockId: number,
): TranslucentBlockBuilder | undefined {
  return translucentBlockBuilders.get(blockId);
}

export function resetBlockLuts(): void {
  lutInitialized = false;
}

export function ensureBlockLuts(registerShapes?: () => void): void {
  if (lutInitialized) return;
  registerShapes?.();
  for (const key of Object.keys(BLOCK_DEFS)) {
    const id = Number(key);
    if (id < 0 || id >= LUT_SIZE) continue;
    const def = BLOCK_DEFS[id];
    lutOpaque[id] = def.opaque ? 1 : 0;
    lutOpaqueCube[id] = def.opaque && def.shape === 'cube' ? 1 : 0;
    lutDynamicOpaque[id] =
      id === BlockId.OBSERVER || id === BlockId.CHEST || dynamicOpaqueResolvers.has(id) ? 1 : 0;
    lutEmit[id] = def.lightEmission & 0x0f;
    for (let f = 0; f < 6; f++) {
      lutFaceTex[id * 6 + f] = getBlockFaceTexture(def, FACES[f].faceName);
    }
  }
  lutInitialized = true;
}

export function fastIsOpaque(id: number): number {
  return id < LUT_SIZE ? lutOpaque[id] : isOpaque(id) ? 1 : 0;
}

export function resolveDirectionalOpaqueFace(
  blockId: number,
  meta: number,
  faceIdx: number,
): DirectionalOpaqueFaceResult {
  const registered = dynamicOpaqueResolvers.get(blockId);
  if (registered) {
    const resolved = registered(blockId, meta, faceIdx);
    if (resolved) return resolved;
  }

  const faceDir6 = FACE_TO_DIR6[faceIdx];

  if (blockId === BlockId.OBSERVER) {
    const frontDir = (meta & 7) <= 5 ? (meta & 7) : 0;
    const backDir = OPPOSITE_DIR[frontDir];
    const pulsing = (meta & 0x08) !== 0;
    if (faceDir6 === frontDir) {
      return { tex: TextureId.OBSERVER_FRONT, emit: 0, uvRot: 0 };
    }
    if (faceDir6 === backDir) {
      return {
        tex: pulsing ? TextureId.OBSERVER_BACK_ON : TextureId.OBSERVER_BACK_OFF,
        emit: pulsing ? 12 : 0,
        uvRot: 0,
      };
    }
    if (frontDir < 4 && (faceDir6 === 4 || faceDir6 === 5)) {
      return { tex: TextureId.OBSERVER_TOP, emit: 0, uvRot: 1 + frontDir };
    }
    return { tex: TextureId.OBSERVER_SIDE, emit: 0, uvRot: 0 };
  }

  if (blockId === BlockId.CHEST) {
    const frontDir = meta & 3;
    if (faceDir6 === 4 || faceDir6 === 5) {
      return { tex: TextureId.CHEST_TOP, emit: 0, uvRot: 0 };
    }
    if (faceDir6 === frontDir) {
      return { tex: TextureId.CHEST_FRONT, emit: 0, uvRot: 0 };
    }
    return { tex: TextureId.CHEST_SIDE, emit: 0, uvRot: 0 };
  }

  const def = getBlockDef(blockId);
  return {
    tex: getBlockFaceTexture(def, FACES[faceIdx].faceName),
    emit: def.lightEmission,
    uvRot: 0,
  };
}
