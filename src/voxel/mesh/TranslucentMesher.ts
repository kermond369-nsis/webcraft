import { BlockId, getBlockDef, TextureId, type BlockDef } from '../BlockRegistry';
import { Chunk, SUBCHUNK_SIZE, subIndex } from '../Chunk';
import { MeshBuilder } from './MeshBuffer';
import type { TranslucentBlockContext, WorldMeshAccessor } from './MeshContracts';
import { getTranslucentBlockBuilder, fastIsOpaque } from './MeshRegistry';
import { detailRows, PAD_SLICE, padIdx, scratchBlocks18, scratchLight18 } from './Neighborhood';

const scratchWaterMask = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);

export interface TranslucentPassRuntime {
  emitTranslucentCoreBlock(
    ctx: TranslucentBlockContext,
    lx: number,
    ly: number,
    lz: number,
    blockId: number,
    tex: number,
    coreR?: number,
    coreG?: number,
    coreB?: number,
    coreInset?: number,
  ): void;
  emitTranslucentCube(
    ctx: TranslucentBlockContext,
    lx: number,
    ly: number,
    lz: number,
    blockId: number,
    def: BlockDef,
    cullSame?: boolean,
  ): void;
  emitLiquidBlock(
    builder: MeshBuilder,
    getLocalBlock: (lx: number, ly: number, lz: number) => number,
    getLocalLightByte: (lx: number, ly: number, lz: number) => number,
    lx: number,
    ly: number,
    lz: number,
    blockId: number,
    meta: number,
    def: BlockDef,
    skipTopFace?: boolean,
  ): void;
}

export function buildTranslucentPass(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
  translucentBuilder: MeshBuilder,
  runtime: TranslucentPassRuntime,
): void {
  const sub = chunk.subChunks[sy];
  if (sub === null) return;

  const sMeta = sub.meta;
  const getLocalBlock = (lx: number, ly: number, lz: number): number =>
    scratchBlocks18[padIdx(lx, ly, lz)];
  const getLocalLightByte = (lx: number, ly: number, lz: number): number =>
    scratchLight18[padIdx(lx, ly, lz)];

  const translucentCtx: TranslucentBlockContext = {
    builder: translucentBuilder,
    chunk,
    sy,
    world,
    getLocalBlock,
    getLocalLightByte,
  };

  const waterTex = TextureId.WATER;
  const slimeTex = TextureId.SLIME_BLOCK;

  for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
    let hasWaterTop = false;
    scratchWaterMask.fill(0);

    for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
      let candidates = detailRows[ly * SUBCHUNK_SIZE + lz];
      while (candidates) {
        const lx = 31 - Math.clz32(candidates & -candidates);
        candidates &= candidates - 1;
        const cIdx = padIdx(lx, ly, lz);
        const blockId = scratchBlocks18[cIdx];

        const def = getBlockDef(blockId);
        if ((def.opaque && def.shape === 'cube') || !def.translucent) continue;

        const meta = sMeta[subIndex(lx, ly, lz)];
        const customTranslucent = getTranslucentBlockBuilder(blockId);
        if (customTranslucent && customTranslucent(translucentCtx, lx, ly, lz, blockId, meta, def)) {
          continue;
        }

        if (blockId === BlockId.SLIME_BLOCK) {
          runtime.emitTranslucentCoreBlock(
            translucentCtx,
            lx,
            ly,
            lz,
            blockId,
            slimeTex,
            0.86,
            1.0,
            0.86,
          );
          continue;
        }

        if (def.shape === 'liquid') {
          if (blockId === BlockId.WATER && meta === 0) {
            const aboveId = scratchBlocks18[cIdx + PAD_SLICE];
            const topIsWater = aboveId === blockId;
            if (!topIsWater && fastIsOpaque(aboveId) === 0) {
              const selfLight = scratchLight18[cIdx];
              const aboveLight = scratchLight18[cIdx + PAD_SLICE];
              const bestSky = Math.max((selfLight >> 4) & 0x0f, (aboveLight >> 4) & 0x0f);
              const bestBlk = Math.max(selfLight & 0x0f, aboveLight & 0x0f);
              scratchWaterMask[(lz << 4) | lx] = ((bestSky << 4) | bestBlk) + 1;
              hasWaterTop = true;
            }
            runtime.emitLiquidBlock(
              translucentBuilder,
              getLocalBlock,
              getLocalLightByte,
              lx,
              ly,
              lz,
              blockId,
              0,
              def,
              true,
            );
          } else {
            runtime.emitLiquidBlock(
              translucentBuilder,
              getLocalBlock,
              getLocalLightByte,
              lx,
              ly,
              lz,
              blockId,
              meta,
              def,
              false,
            );
          }
          continue;
        }

        runtime.emitTranslucentCube(translucentCtx, lx, ly, lz, blockId, def, true);
      }
    }

    if (hasWaterTop) {
      const ySurf = ly + 0.875;
      for (let z = 0; z < SUBCHUNK_SIZE; z++) {
        let x = 0;
        while (x < SUBCHUNK_SIZE) {
          const key = scratchWaterMask[(z << 4) | x];
          if (key === 0) {
            x++;
            continue;
          }

          let w = 1;
          while (x + w < SUBCHUNK_SIZE && scratchWaterMask[(z << 4) | (x + w)] === key) {
            w++;
          }

          let h = 1;
          outerW: while (z + h < SUBCHUNK_SIZE) {
            const row = (z + h) << 4;
            for (let k = 0; k < w; k++) {
              if (scratchWaterMask[row | (x + k)] !== key) break outerW;
            }
            h++;
          }

          for (let dz = 0; dz < h; dz++) {
            const row = (z + dz) << 4;
            for (let dx = 0; dx < w; dx++) {
              scratchWaterMask[row | (x + dx)] = 0;
            }
          }

          const packedLight = key - 1;
          const sky = ((packedLight >> 4) & 0x0f) / 15;
          const blk = (packedLight & 0x0f) / 15;

          const b = translucentBuilder.pushVertex(x, ySurf, z, 0, 1, 0, 0, 0, waterTex, sky, blk, 1.0);
          translucentBuilder.pushVertex(x, ySurf, z + h, 0, 1, 0, 0, h, waterTex, sky, blk, 1.0);
          translucentBuilder.pushVertex(x + w, ySurf, z + h, 0, 1, 0, w, h, waterTex, sky, blk, 1.0);
          translucentBuilder.pushVertex(x + w, ySurf, z, 0, 1, 0, w, 0, waterTex, sky, blk, 1.0);
          translucentBuilder.pushQuadIndices(b, false);

          x += w;
        }
      }
    }
  }
}
