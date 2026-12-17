import { getBlockDef } from '../BlockRegistry';
import { SubChunk, SUBCHUNK_SIZE, subIndex } from '../Chunk';
import { AO_CURVE, FACES, MeshBuilder } from './MeshBuffer';
import {
  fastIsOpaque,
  LUT_SIZE,
  lutDynamicOpaque,
  lutEmit,
  lutFaceTex,
  lutOpaqueCube,
  resolveDirectionalOpaqueFace,
} from './MeshRegistry';
import {
  PAD_DIM,
  PAD_SLICE,
  padIdx,
  sampleCornerAoAndLight,
  scratchBlocks18,
} from './Neighborhood';

const scratchMaskA = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);
const scratchMaskB = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);
const occlusion = new Uint8Array(PAD_SLICE * PAD_DIM);
const faceRows = FACES.map(() => new Uint16Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE));

/** A row is indexed by (depth, v). Bit u marks a visible face in that row. */
function collectVisibleFaces(): void {
  const blocks = scratchBlocks18;
  const cubes = lutOpaqueCube;
  const size = SUBCHUNK_SIZE;
  const strideZ = PAD_DIM;
  const strideY = PAD_SLICE;
  const opaque = fastIsOpaque;
  for (let i = 0; i < blocks.length; i++) occlusion[i] = opaque(blocks[i]);
  for (const rows of faceRows) rows.fill(0);
  const [east, west, top, bottom, south, north] = faceRows;
  for (let y = 0; y < size; y++) {
    for (let z = 0; z < size; z++) {
      const start = padIdx(0, y, z);
      for (let x = 0; x < size; x++) {
        const i = start + x;
        if (!occlusion[i]) continue;
        const id = blocks[i];
        if (id < cubes.length ? !cubes[id] : getBlockDef(id).shape !== 'cube') continue;

        if (!occlusion[i + 1]) east[x * size + y] |= 1 << z;
        if (!occlusion[i - 1]) west[x * size + y] |= 1 << z;
        if (!occlusion[i + strideY]) top[y * size + z] |= 1 << x;
        if (!occlusion[i - strideY]) bottom[y * size + z] |= 1 << x;
        if (!occlusion[i + strideZ]) south[z * size + y] |= 1 << x;
        if (!occlusion[i - strideZ]) north[z * size + y] |= 1 << x;
      }
    }
  }
}

export function buildOpaquePass(builder: MeshBuilder, sub: SubChunk): void {
  collectVisibleFaces();
  const axisStride = [1, PAD_SLICE, PAD_DIM] as const;
  const sMeta = sub.meta;

  const p00 = [0, 0, 0];
  const p10 = [0, 0, 0];
  const p11 = [0, 0, 0];
  const p01 = [0, 0, 0];
  const loc = [0, 0, 0];

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const rows = faceRows[f];
    const dAxis = face.dAxis;
    const uAxis = face.uAxis;
    const vAxis = face.vAxis;
    const dStride = axisStride[dAxis];
    const uStride = axisStride[uAxis];
    const vStride = axisStride[vAxis];
    const frontOffset = face.dir * dStride;
    const basePadOrigin = padIdx(0, 0, 0);

    for (let d = 0; d < SUBCHUNK_SIZE; d++) {
      const dBase = basePadOrigin + d * dStride;
      loc[dAxis] = d;
      let anyVisible = false;
      scratchMaskA.fill(0);

      for (let v = 0; v < SUBCHUNK_SIZE; v++) {
        const vBase = dBase + v * vStride;
        loc[vAxis] = v;
        const rowOff = v << 4;
        let visible = rows[d * SUBCHUNK_SIZE + v];
        while (visible) {
          // Visit set bits from low to high, preserving face and vertex order.
          const u = 31 - Math.clz32(visible & -visible);
          visible &= visible - 1;
          const cellIdx = vBase + u * uStride;
          const blockId = scratchBlocks18[cellIdx];

          let tex: number;
          let emit: number;
          let uvRot = 0;
          if (blockId < LUT_SIZE && !lutDynamicOpaque[blockId]) {
            tex = lutFaceTex[blockId * 6 + f];
            emit = lutEmit[blockId];
          } else {
            loc[uAxis] = u;
            const meta = sMeta[subIndex(loc[0], loc[1], loc[2])];
            const resolved = resolveDirectionalOpaqueFace(blockId, meta, f);
            tex = resolved.tex;
            emit = resolved.emit;
            uvRot = resolved.uvRot;
          }

          const frontIdx = cellIdx + frontOffset;
          const c00 = sampleCornerAoAndLight(frontIdx, -uStride, -vStride, emit);
          const c10 = sampleCornerAoAndLight(frontIdx, uStride, -vStride, emit);
          const c11 = sampleCornerAoAndLight(frontIdx, uStride, vStride, emit);
          const c01 = sampleCornerAoAndLight(frontIdx, -uStride, vStride, emit);

          const ao00 = (c00 >> 8) & 3;
          const ao10 = (c10 >> 8) & 3;
          const ao11 = (c11 >> 8) & 3;
          const ao01 = (c01 >> 8) & 3;

          scratchMaskA[rowOff | u] =
            0x40000000 |
            (tex & 0xff) |
            (ao00 << 8) |
            (ao10 << 10) |
            (ao11 << 12) |
            (ao01 << 14) |
            ((uvRot & 7) << 16);

          scratchMaskB[rowOff | u] =
            (c00 & 0xff) |
            ((c10 & 0xff) << 8) |
            ((c11 & 0xff) << 16) |
            ((c01 & 0xff) << 24);

          anyVisible = true;
        }
      }

      if (!anyVisible) continue;

      const planeD = d + (face.dir > 0 ? 1 : 0);

      for (let v = 0; v < SUBCHUNK_SIZE; v++) {
        let u = 0;
        while (u < SUBCHUNK_SIZE) {
          const idx0 = (v << 4) | u;
          const keyA = scratchMaskA[idx0];
          if (keyA === 0) {
            u++;
            continue;
          }
          const keyB = scratchMaskB[idx0];

          const tex = keyA & 0xff;
          const ao00 = (keyA >> 8) & 3;
          const ao10 = (keyA >> 10) & 3;
          const ao11 = (keyA >> 12) & 3;
          const ao01 = (keyA >> 14) & 3;
          const uvRot = (keyA >> 16) & 7;

          const l00 = keyB & 0xff;
          const l10 = (keyB >>> 8) & 0xff;
          const l11 = (keyB >>> 16) & 0xff;
          const l01 = (keyB >>> 24) & 0xff;

          const uniformAlongU = ao00 === ao10 && ao01 === ao11 && l00 === l10 && l01 === l11;
          const uniformAlongV = ao00 === ao01 && ao10 === ao11 && l00 === l01 && l10 === l11;

          let w = 1;
          if (uniformAlongU) {
            while (u + w < SUBCHUNK_SIZE) {
              const nextIdx = (v << 4) | (u + w);
              if (scratchMaskA[nextIdx] !== keyA || scratchMaskB[nextIdx] !== keyB) break;
              w++;
            }
          }

          let h = 1;
          if (uniformAlongV) {
            outerH: while (v + h < SUBCHUNK_SIZE) {
              const nextRow = (v + h) << 4;
              for (let k = 0; k < w; k++) {
                const cell = nextRow | (u + k);
                if (scratchMaskA[cell] !== keyA || scratchMaskB[cell] !== keyB) {
                  break outerH;
                }
              }
              h++;
            }
          }

          for (let dv = 0; dv < h; dv++) {
            const clearRow = (v + dv) << 4;
            for (let du = 0; du < w; du++) {
              scratchMaskA[clearRow | (u + du)] = 0;
            }
          }

          p00[dAxis] = planeD; p00[uAxis] = u;     p00[vAxis] = v;
          p10[dAxis] = planeD; p10[uAxis] = u + w; p10[vAxis] = v;
          p11[dAxis] = planeD; p11[uAxis] = u + w; p11[vAxis] = v + h;
          p01[dAxis] = planeD; p01[uAxis] = u;     p01[vAxis] = v + h;

          const uA = face.flipU ? w : 0;
          const uB = face.flipU ? 0 : w;

          let uv00u = uA, uv00v = 0;
          let uv10u = uB, uv10v = 0;
          let uv11u = uB, uv11v = h;
          let uv01u = uA, uv01v = h;
          if (uvRot === 1) {
            uv00u = 0; uv00v = h; uv01u = 0; uv01v = 0; uv11u = w; uv11v = 0; uv10u = w; uv10v = h;
          } else if (uvRot === 2) {
            uv00u = 0; uv00v = 0; uv01u = h; uv01v = 0; uv11u = h; uv11v = w; uv10u = 0; uv10v = w;
          } else if (uvRot === 3) {
            uv00u = w; uv00v = 0; uv01u = w; uv01v = h; uv11u = 0; uv11v = h; uv10u = 0; uv10v = 0;
          } else if (uvRot === 4) {
            uv00u = h; uv00v = w; uv01u = 0; uv01v = w; uv11u = 0; uv11v = 0; uv10u = h; uv10v = 0;
          }

          const sky00 = ((l00 >> 4) & 0x0f) / 15;
          const blk00 = (l00 & 0x0f) / 15;
          const sky10 = ((l10 >> 4) & 0x0f) / 15;
          const blk10 = (l10 & 0x0f) / 15;
          const sky11 = ((l11 >> 4) & 0x0f) / 15;
          const blk11 = (l11 & 0x0f) / 15;
          const sky01 = ((l01 >> 4) & 0x0f) / 15;
          const blk01 = (l01 & 0x0f) / 15;

          const a00 = AO_CURVE[ao00];
          const a10 = AO_CURVE[ao10];
          const a11 = AO_CURVE[ao11];
          const a01 = AO_CURVE[ao01];

          let base: number;
          if (!face.flipWinding) {
            base = builder.pushVertex(p00[0], p00[1], p00[2], face.nx, face.ny, face.nz, uv00u, uv00v, tex, sky00, blk00, a00);
            builder.pushVertex(p10[0], p10[1], p10[2], face.nx, face.ny, face.nz, uv10u, uv10v, tex, sky10, blk10, a10);
            builder.pushVertex(p11[0], p11[1], p11[2], face.nx, face.ny, face.nz, uv11u, uv11v, tex, sky11, blk11, a11);
            builder.pushVertex(p01[0], p01[1], p01[2], face.nx, face.ny, face.nz, uv01u, uv01v, tex, sky01, blk01, a01);
          } else {
            base = builder.pushVertex(p00[0], p00[1], p00[2], face.nx, face.ny, face.nz, uv00u, uv00v, tex, sky00, blk00, a00);
            builder.pushVertex(p01[0], p01[1], p01[2], face.nx, face.ny, face.nz, uv01u, uv01v, tex, sky01, blk01, a01);
            builder.pushVertex(p11[0], p11[1], p11[2], face.nx, face.ny, face.nz, uv11u, uv11v, tex, sky11, blk11, a11);
            builder.pushVertex(p10[0], p10[1], p10[2], face.nx, face.ny, face.nz, uv10u, uv10v, tex, sky10, blk10, a10);
          }

          const aoSum02 = ao00 + ao11;
          const aoSum13 = ao10 + ao01;
          let flipQuad: boolean;
          if (aoSum02 !== aoSum13) {
            flipQuad = aoSum02 < aoSum13;
          } else {
            const lum02 = (l00 >> 4) + (l00 & 0x0f) + (l11 >> 4) + (l11 & 0x0f);
            const lum13 = (l10 >> 4) + (l10 & 0x0f) + (l01 >> 4) + (l01 & 0x0f);
            flipQuad = lum02 < lum13;
          }
          builder.pushQuadIndices(base, flipQuad);

          u += w;
        }
      }
    }
  }
}
