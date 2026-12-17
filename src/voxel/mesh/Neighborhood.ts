import { BlockId } from '../BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_SIZE,
} from '../Chunk';
import type { WorldMeshAccessor } from './MeshContracts';
import { fastIsOpaque, lutOpaqueCube } from './MeshRegistry';

export const PAD_DIM = SUBCHUNK_SIZE + 2;
export const PAD_SLICE = PAD_DIM * PAD_DIM;
const PAD_VOL = PAD_DIM * PAD_DIM * PAD_DIM;

export const scratchBlocks18 = new Uint16Array(PAD_VOL);
export const scratchLight18 = new Uint8Array(PAD_VOL);
/** One bit per local X. Custom and translucent passes share these candidate rows. */
export const detailRows = new Uint16Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);

export function padIdx(lx: number, ly: number, lz: number): number {
  return (ly + 1) * PAD_SLICE + (lz + 1) * PAD_DIM + (lx + 1);
}

export function fillNeighborhoodCache(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
): boolean {
  const sub = chunk.subChunks[sy];
  const baseX = chunk.cx * CHUNK_SIZE;
  const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
  const baseZ = chunk.cz * CHUNK_SIZE;

  let hasNonOpaqueCube = false;
  detailRows.fill(0);
  if (sub !== null) {
    const sBlocks = sub.blocks;
    const sLight = sub.light;
    const cubes = lutOpaqueCube;
    const size = SUBCHUNK_SIZE;
    for (let ly = 0; ly < size; ly++) {
      const dstYOff = (ly + 1) * PAD_SLICE;
      const srcYOff = ly << 8;
      for (let lz = 0; lz < size; lz++) {
        const dstOff = dstYOff + (lz + 1) * PAD_DIM + 1;
        const srcOff = srcYOff | (lz << 4);
        let mask = 0;
        for (let lx = 0; lx < size; lx++) {
          const id = sBlocks[srcOff + lx];
          scratchBlocks18[dstOff + lx] = id;
          scratchLight18[dstOff + lx] = sLight[srcOff + lx];
          if (id !== 0 && !cubes[id]) mask |= 1 << lx;
        }
        detailRows[ly * size + lz] = mask;
        if (mask) hasNonOpaqueCube = true;
      }
    }
  } else {
    scratchBlocks18.fill(0);
    scratchLight18.fill(0xf0);
  }

  const sampleBorder = (lx: number, ly: number, lz: number): void => {
    const wy = baseY + ly;
    const dst = padIdx(lx, ly, lz);
    if (wy < MIN_Y) {
      scratchBlocks18[dst] = BlockId.AIR;
      scratchLight18[dst] = 0x00;
      return;
    }
    if (wy > MAX_Y) {
      scratchBlocks18[dst] = BlockId.AIR;
      scratchLight18[dst] = 0xf0;
      return;
    }
    if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
      scratchBlocks18[dst] = chunk.getBlock(lx, wy, lz);
      scratchLight18[dst] = chunk.getLightByte(lx, wy, lz);
    } else {
      const wx = baseX + lx;
      const wz = baseZ + lz;
      scratchBlocks18[dst] = world.getBlock(wx, wy, wz);
      scratchLight18[dst] = world.getLightByte(wx, wy, wz);
    }
  };

  for (let lz = -1; lz <= SUBCHUNK_SIZE; lz++) {
    for (let lx = -1; lx <= SUBCHUNK_SIZE; lx++) {
      sampleBorder(lx, -1, lz);
      sampleBorder(lx, SUBCHUNK_SIZE, lz);
    }
  }

  for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
    for (let lx = -1; lx <= SUBCHUNK_SIZE; lx++) {
      sampleBorder(lx, ly, -1);
      sampleBorder(lx, ly, SUBCHUNK_SIZE);
    }
    for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
      sampleBorder(-1, ly, lz);
      sampleBorder(SUBCHUNK_SIZE, ly, lz);
    }
  }

  return hasNonOpaqueCube;
}

export function sampleCornerAoAndLight(
  frontIdx: number,
  uStep: number,
  vStep: number,
  selfEmission: number,
): number {
  const s1Idx = frontIdx + uStep;
  const s2Idx = frontIdx + vStep;
  const cIdx = frontIdx + uStep + vStep;

  const s1Opaque = fastIsOpaque(scratchBlocks18[s1Idx]);
  const s2Opaque = fastIsOpaque(scratchBlocks18[s2Idx]);
  const cOpaque = fastIsOpaque(scratchBlocks18[cIdx]);

  const aoLevel = selfEmission > 0
    ? 3
    : s1Opaque && s2Opaque
      ? 0
      : 3 - (s1Opaque + s2Opaque + cOpaque);

  const fLight = scratchLight18[frontIdx];
  let skySum = (fLight >> 4) & 0x0f;
  let blkSum = fLight & 0x0f;
  let count = 1;

  if (!s1Opaque) {
    const l = scratchLight18[s1Idx];
    skySum += (l >> 4) & 0x0f;
    blkSum += l & 0x0f;
    count++;
  }
  if (!s2Opaque) {
    const l = scratchLight18[s2Idx];
    skySum += (l >> 4) & 0x0f;
    blkSum += l & 0x0f;
    count++;
  }
  if (!(s1Opaque && s2Opaque) && !cOpaque) {
    const l = scratchLight18[cIdx];
    skySum += (l >> 4) & 0x0f;
    blkSum += l & 0x0f;
    count++;
  }

  const skyAvg = Math.round(skySum / count);
  let blkAvg = Math.round(blkSum / count);
  if (selfEmission > blkAvg) {
    blkAvg = selfEmission;
  }

  return (aoLevel << 8) | (skyAvg << 4) | blkAvg;
}
