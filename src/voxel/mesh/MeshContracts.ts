import type { BlockDef } from '../BlockRegistry';
import type { Chunk } from '../Chunk';
import type { MeshBuilder } from './MeshBuffer';

export interface WorldMeshAccessor {
  getBlock(wx: number, wy: number, wz: number): number;
  getMeta(wx: number, wy: number, wz: number): number;
  /** Returns packed byte `(skyLight << 4) | blockLight`. */
  getLightByte(wx: number, wy: number, wz: number): number;
}

export interface DirectionalOpaqueFaceResult {
  tex: number;
  emit: number;
  uvRot: number;
}

export type DirectionalOpaqueFaceResolver = (
  blockId: number,
  meta: number,
  faceIdx: number,
) => DirectionalOpaqueFaceResult | null;

export interface CustomBlockContext {
  readonly builder: MeshBuilder;
  readonly chunk: Chunk;
  readonly sy: number;
  readonly world: WorldMeshAccessor;
  /** Sample block ID relative to SubChunk local coords (safe for -1..16). */
  getLocalBlock(lx: number, ly: number, lz: number): number;
  /** Sample packed light byte `(sky<<4)|block` at SubChunk local coords (-1..16). */
  getLocalLightByte(lx: number, ly: number, lz: number): number;
  /** Sample Redstone power byte (0..255) at SubChunk local coords (0..15). */
  getLocalPower(lx: number, ly: number, lz: number): number;
}

export type CustomShapeBuilder = (
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
) => void;

export interface TranslucentBlockContext {
  readonly builder: MeshBuilder;
  readonly chunk: Chunk;
  readonly sy: number;
  readonly world: WorldMeshAccessor;
  getLocalBlock(lx: number, ly: number, lz: number): number;
  getLocalLightByte(lx: number, ly: number, lz: number): number;
}

export type TranslucentBlockBuilder = (
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
) => boolean;
