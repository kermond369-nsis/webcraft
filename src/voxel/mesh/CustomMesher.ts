import { getBlockDef } from '../BlockRegistry';
import { Chunk, SUBCHUNK_SIZE, subIndex } from '../Chunk';
import { MeshBuilder } from './MeshBuffer';
import { detailRows, padIdx, scratchBlocks18, scratchLight18 } from './Neighborhood';
import type {
  CustomBlockContext,
  CustomShapeBuilder,
  WorldMeshAccessor,
} from './MeshContracts';

export function buildCustomPass(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
  customBuilder: MeshBuilder,
  buildBlock: CustomShapeBuilder,
): void {
  const sub = chunk.subChunks[sy];
  if (sub === null) return;

  const sMeta = sub.meta;
  const sPower = sub.power;
  const getLocalBlock = (lx: number, ly: number, lz: number): number =>
    scratchBlocks18[padIdx(lx, ly, lz)];
  const getLocalLightByte = (lx: number, ly: number, lz: number): number =>
    scratchLight18[padIdx(lx, ly, lz)];

  const ctx: CustomBlockContext = {
    builder: customBuilder,
    chunk,
    sy,
    world,
    getLocalBlock,
    getLocalLightByte,
    getLocalPower: (lx, ly, lz) => (sPower !== null ? sPower[subIndex(lx, ly, lz)] : 0),
  };

  for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
    for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
      let candidates = detailRows[ly * SUBCHUNK_SIZE + lz];
      while (candidates) {
        const lx = 31 - Math.clz32(candidates & -candidates);
        candidates &= candidates - 1;
        const blockId = scratchBlocks18[padIdx(lx, ly, lz)];

        const def = getBlockDef(blockId);
        if ((def.opaque && def.shape === 'cube') || def.translucent) continue;

        const meta = sMeta[subIndex(lx, ly, lz)];
        buildBlock(ctx, lx, ly, lz, blockId, meta, def);
      }
    }
  }
}
