/**
 * 3-Pass SubChunk Greedy Mesher + Phase 2 Redstone & Custom Geometry Builder for WebCraft.
 *
 * Operates on a single 16×16×16 `SubChunk` (emitting vertices in SubChunk-local
 * coordinates `0..16` for tight frustum culling and float precision), returning
 * a Transferable-ready `SubChunkMeshPayload` with 3 passes:
 *
 * 1. **Opaque Pass (`opaque`) — 6-Face Greedy Meshing**:
 *    - Pre-caches an 18×18×18 padded neighborhood (`blocks18`, `light18`) so every
 *      face-cull, AO corner, and smooth-light lookup hits L1 cache with zero Map lookups.
 *    - Supports both static opaque cubes and directional meta-driven opaque cubes
 *      (`OBSERVER` 6-dir front eye / pulsing back emitter, `CHEST` 4-dir front panel).
 *    - Computes 4-corner voxel Ambient Occlusion (`0..3` -> `0.42, 0.65, 0.84, 1.0`),
 *      4-corner averaged smooth sky & block lighting (`0..15`), maximal `W × H` greedy
 *      quad merging with tiled UVs `(0..W, 0..H)`, and **AO diagonal quad flip**.
 *
 * 2. **Custom Pass (`custom`) — Cutout, Non-Cube & Redstone Component Geometry**:
 *    - Phase 1: `TORCH` (upright & wall-tilted), `OAK_LEAVES`, `GLASS`.
 *    - Phase 2 Redstone: `REDSTONE_DUST` (signal-tinted 0..15 via `aColor` + N/E/S/W
 *      side/up climbing traces), `REDSTONE_TORCH` (lit/unlit floor & wall), `LEVER`
 *      (6-mount base + ON/OFF angled handle), `STONE_BUTTON`/`OAK_BUTTON` (6-mount
 *      pressed/unpressed), `PRESSURE_PLATE` (up/pressed), `REPEATER` (4-dir base,
 *      4-delay movable pin, lit/unlit, side-lock crossbar), `COMPARATOR` (4-dir base,
 *      compare/subtract pins), `PISTON`/`STICKY_PISTON` (6-dir retracted cube & extended
 *      0.75 recessed base), `PISTON_HEAD` (6-dir T-plate + shaft rod), `IRON_DOOR` /
 *      `OAK_DOOR` (4-dir hinged upper/lower leaves, open/closed), `IRON_TRAPDOOR`
 *      (bottom/top hatch, open/closed), `HOPPER` (hollow rim basin + middle funnel +
 *      5-dir output spout).
 *    - Phase 3 Copper: `slab` (bottom/top/double Cut Copper Slabs), `stair` (8-mode
 *      disjoint Cut Copper Stairs), `rod` (6-dir Twin-Coil Brass Lightning Rod).
 *    - Phase 4 Caves & Cliffs: `crystal` (6-dir multi-spire 3D hexagonal Amethyst Buds &
 *      Clusters), `vine` (double-sided crossed hanging Cave Vines with golden Glow Berries),
 *      `dripstone` (up/down tapered hexagonal stalactite/stalagmite columns across all 5
 *      thickness modes), `candle` (1–4 non-overlapping artisanal wax cylinders + glowing flames).
 *
 * 3. **Translucent Pass (`translucent`) — Water & Slime Block**:
 *    - `WATER`: lowered `0.875` top surface when non-water is above, culled against
 *      adjacent water/opaque cubes, greedy-merged flat top surfaces.
 *    - `SLIME_BLOCK`: translucent outer emerald shell (culled against adjacent slime
 *      & opaque cubes) + suspended inner gel core.
 *
 * Vertex attribute contract (matching `src/renderer/VoxelMaterial.ts`):
 * - `positions`: Float32Array (3 floats/vert: x, y, z)
 * - `normals`:   Float32Array (3 floats/vert: nx, ny, nz)
 * - `uvs`:       Float32Array (2 floats/vert: u in 0..W, v in 0..H; v=0 bottom, v=H top)
 * - `texLayers`: Float32Array (1 float/vert: TextureId -> attribute `aTexLayer`)
 * - `lights`:    Float32Array (2 floats/vert: [sky/15, block/15] -> attribute `aLight`)
 * - `aos`:       Float32Array (1 float/vert: 0.42..1.0 -> attribute `aAo`)
 * - `colors`:    Float32Array (3 floats/vert: RGB tint [1,1,1] default -> attribute `aColor`)
 * - `indices`:   Uint32Array  (CCW outward-facing triangles)
 */

import type { MeshBufferData, SubChunkMeshPayload } from '../core/types';
import {
  BLOCK_DEFS,
  BlockDef,
  BlockId,
  getBlockDef,
  getBlockFaceTexture,
  getBlockLightEmission,
  isOpaque,
  TextureId,
} from './BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SubChunk,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  subIndex,
} from './Chunk';
import { registerExtraBlockShapes } from './ExtraBlockShapes';

/** Ambient Occlusion brightness curve mapped from discrete occlusion level 0..3. */
export const AO_CURVE: readonly [number, number, number, number] = [0.42, 0.65, 0.84, 1.0];

/**
 * 6-direction index convention shared across WebCraft:
 * `0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X), 4=Up(+Y), 5=Down(-Y)`.
 */
export const OPPOSITE_DIR = [2, 3, 0, 1, 5, 4] as const;

/** Maps our `FACES[f]` index (`0=+X, 1=-X, 2=+Y, 3=-Y, 4=+Z, 5=-Z`) to 6-dir code `0..5`. */
export const FACE_TO_DIR6 = [1, 3, 4, 5, 2, 0] as const;

/**
 * World neighborhood accessor used when sampling the 1-voxel outer skirt around
 * a SubChunk (crossing both horizontal chunk borders and vertical SubChunk borders).
 */
export interface WorldMeshAccessor {
  getBlock(wx: number, wy: number, wz: number): number;
  getMeta(wx: number, wy: number, wz: number): number;
  /** Returns packed byte `(skyLight << 4) | blockLight`. */
  getLightByte(wx: number, wy: number, wz: number): number;
}

/**
 * Growable typed-array geometry builder for a single render pass.
 * Produces tightly-sliced Transferable typed arrays (including RGB `colors`) on `build()`.
 */
export class MeshBuilder {
  private pos: Float32Array;
  private norm: Float32Array;
  private uv: Float32Array;
  private tex: Float32Array;
  private light: Float32Array;
  private ao: Float32Array;
  private col: Float32Array;
  private idx: Uint32Array;

  private vertCount = 0;
  private vertCap: number;
  private idxCount = 0;
  private idxCap: number;

  constructor(initialQuads = 128) {
    this.vertCap = initialQuads * 4;
    this.idxCap = initialQuads * 6;
    this.pos = new Float32Array(this.vertCap * 3);
    this.norm = new Float32Array(this.vertCap * 3);
    this.uv = new Float32Array(this.vertCap * 2);
    this.tex = new Float32Array(this.vertCap);
    this.light = new Float32Array(this.vertCap * 2);
    this.ao = new Float32Array(this.vertCap);
    this.col = new Float32Array(this.vertCap * 3);
    this.idx = new Uint32Array(this.idxCap);
  }

  public get vertexCount(): number {
    return this.vertCount;
  }

  private ensureVerts(extra: number): void {
    const needed = this.vertCount + extra;
    if (needed <= this.vertCap) return;
    let nextCap = this.vertCap * 2;
    while (nextCap < needed) nextCap *= 2;

    const nextPos = new Float32Array(nextCap * 3);
    nextPos.set(this.pos.subarray(0, this.vertCount * 3));
    this.pos = nextPos;

    const nextNorm = new Float32Array(nextCap * 3);
    nextNorm.set(this.norm.subarray(0, this.vertCount * 3));
    this.norm = nextNorm;

    const nextUv = new Float32Array(nextCap * 2);
    nextUv.set(this.uv.subarray(0, this.vertCount * 2));
    this.uv = nextUv;

    const nextTex = new Float32Array(nextCap);
    nextTex.set(this.tex.subarray(0, this.vertCount));
    this.tex = nextTex;

    const nextLight = new Float32Array(nextCap * 2);
    nextLight.set(this.light.subarray(0, this.vertCount * 2));
    this.light = nextLight;

    const nextAo = new Float32Array(nextCap);
    nextAo.set(this.ao.subarray(0, this.vertCount));
    this.ao = nextAo;

    const nextCol = new Float32Array(nextCap * 3);
    nextCol.set(this.col.subarray(0, this.vertCount * 3));
    this.col = nextCol;

    this.vertCap = nextCap;
  }

  private ensureIndices(extra: number): void {
    const needed = this.idxCount + extra;
    if (needed <= this.idxCap) return;
    let nextCap = this.idxCap * 2;
    while (nextCap < needed) nextCap *= 2;

    const nextIdx = new Uint32Array(nextCap);
    nextIdx.set(this.idx.subarray(0, this.idxCount));
    this.idx = nextIdx;
    this.idxCap = nextCap;
  }

  /** Appends a single vertex (with optional RGB tint defaulting to white `[1,1,1]`) and returns its index. */
  public pushVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    texLayer: number,
    skyNorm: number,
    blockNorm: number,
    aoVal: number,
    r = 1,
    g = 1,
    b = 1,
  ): number {
    this.ensureVerts(1);
    const vi = this.vertCount++;
    const p3 = vi * 3;
    const p2 = vi * 2;

    this.pos[p3] = x;
    this.pos[p3 + 1] = y;
    this.pos[p3 + 2] = z;

    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;

    this.uv[p2] = u;
    this.uv[p2 + 1] = v;

    this.tex[vi] = texLayer;

    this.light[p2] = skyNorm;
    this.light[p2 + 1] = blockNorm;

    this.ao[vi] = aoVal;

    this.col[p3] = r;
    this.col[p3 + 1] = g;
    this.col[p3 + 2] = b;

    return vi;
  }

  /**
   * Emits a CCW quad using the last 4 pushed vertices (`base..base+3`).
   * Pass `flipDiag = true` to split along diagonal (1-3) instead of (0-2) for AO consistency.
   */
  public pushQuadIndices(base: number, flipDiag: boolean): void {
    this.ensureIndices(6);
    const i = this.idxCount;
    if (flipDiag) {
      this.idx[i] = base + 1;
      this.idx[i + 1] = base + 2;
      this.idx[i + 2] = base + 3;
      this.idx[i + 3] = base + 1;
      this.idx[i + 4] = base + 3;
      this.idx[i + 5] = base;
    } else {
      this.idx[i] = base;
      this.idx[i + 1] = base + 1;
      this.idx[i + 2] = base + 2;
      this.idx[i + 3] = base;
      this.idx[i + 4] = base + 2;
      this.idx[i + 5] = base + 3;
    }
    this.idxCount = i + 6;
  }

  /** Emits a single CCW triangle from vertex indices `(i0, i1, i2)`. */
  public pushTriIndices(i0: number, i1: number, i2: number): void {
    this.ensureIndices(3);
    const i = this.idxCount;
    this.idx[i] = i0;
    this.idx[i + 1] = i1;
    this.idx[i + 2] = i2;
    this.idxCount = i + 3;
  }

  /**
   * Emits an axis-aligned box `[x0..x1] × [y0..y1] × [z0..z1]` with explicit per-face
   * textures (`texPX, texNX, texPY, texNY, texPZ, texNZ`), UV window, optional shear
   * tilt (preserving exact +1 Jacobian determinant / CCW winding), and RGB color tint.
   */
  public emitBoxFaces(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    texPX: number,
    texNX: number,
    texPY: number,
    texNY: number,
    texPZ: number,
    texNZ: number,
    skyNorm: number,
    blockNorm: number,
    aoVal: number,
    u0 = 0,
    v0 = 0,
    u1 = 1,
    v1 = 1,
    tiltX = 0,
    tiltZ = 0,
    pivotY = y0,
    r = 1,
    g = 1,
    bCol = 1,
    shearYByX = 0,
    pivotX = x0,
    shearYByZ = 0,
    pivotZ = z0,
    topUvRot = -1,
    skipFaceMask = 0,
  ): void {
    const px = (x: number, y: number): number => x + (y - pivotY) * tiltX;
    const py = (x: number, y: number, z: number): number =>
      y + (x - pivotX) * shearYByX + (z - pivotZ) * shearYByZ;
    const pz = (z: number, y: number): number => z + (y - pivotY) * tiltZ;

    // +X face (CCW viewed from +X)
    if ((skipFaceMask & 1) === 0) {
      const b = this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 1, 0, 0, u1, v0, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 1, 0, 0, u1, v1, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 1, 0, 0, u0, v1, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 1, 0, 0, u0, v0, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    // -X face (CCW viewed from -X)
    if ((skipFaceMask & 2) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), -1, 0, 0, u0, v0, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), -1, 0, 0, u1, v0, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), -1, 0, 0, u1, v1, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), -1, 0, 0, u0, v1, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    // Top/bottom corner UVs for NW=(x0,z0), SW=(x0,z1), SE=(x1,z1), NE=(x1,z0).
    // When topUvRot is 0..3 (N/E/S/W), UV v=v1 points along that cardinal facing direction.
    let nwU = u0, nwV = v0;
    let swU = u0, swV = v1;
    let seU = u1, seV = v1;
    let neU = u1, neV = v0;
    if (topUvRot === 0) {
      // North (-Z): v=v1 at z0
      nwU = u0; nwV = v1; swU = u0; swV = v0; seU = u1; seV = v0; neU = u1; neV = v1;
    } else if (topUvRot === 1) {
      // East (+X): v=v1 at x1
      nwU = u0; nwV = v0; swU = u1; swV = v0; seU = u1; seV = v1; neU = u0; neV = v1;
    } else if (topUvRot === 2) {
      // South (+Z): v=v1 at z1
      nwU = u1; nwV = v0; swU = u1; swV = v1; seU = u0; seV = v1; neU = u0; neV = v0;
    } else if (topUvRot === 3) {
      // West (-X): v=v1 at x0
      nwU = u1; nwV = v1; swU = u0; swV = v1; seU = u0; seV = v0; neU = u1; neV = v0;
    }

    // +Y face (CCW viewed from +Y: NW -> SW -> SE -> NE)
    if ((skipFaceMask & 4) === 0) {
      const b = this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), 0, 1, 0, nwU, nwV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), 0, 1, 0, swU, swV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 0, 1, 0, seU, seV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 0, 1, 0, neU, neV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    // -Y face (CCW viewed from -Y: NW -> NE -> SE -> SW)
    if ((skipFaceMask & 8) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), 0, -1, 0, nwU, nwV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 0, -1, 0, neU, neV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 0, -1, 0, seU, seV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), 0, -1, 0, swU, swV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    // +Z face (CCW viewed from +Z)
    if ((skipFaceMask & 16) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), 0, 0, 1, u0, v0, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 0, 0, 1, u1, v0, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 0, 0, 1, u1, v1, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), 0, 0, 1, u0, v1, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    // -Z face (CCW viewed from -Z)
    if ((skipFaceMask & 32) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), 0, 0, -1, u1, v0, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), 0, 0, -1, u1, v1, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 0, 0, -1, u0, v1, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 0, 0, -1, u0, v0, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }
  }

  /**
   * Convenience helper emitting a complete axis-aligned box `[x0..x1] × [y0..y1] × [z0..z1]`
   * with top/bottom/side textures and uniform lighting/AO/color.
   */
  public emitBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    texTop: number,
    texBottom: number,
    texSide: number,
    skyNorm: number,
    blockNorm: number,
    aoVal: number,
    u0 = 0,
    v0 = 0,
    u1 = 1,
    v1 = 1,
    tiltX = 0,
    tiltZ = 0,
    pivotY = y0,
    r = 1,
    g = 1,
    b = 1,
    topUvRot = -1,
    skipFaceMask = 0,
  ): void {
    this.emitBoxFaces(
      x0, y0, z0, x1, y1, z1,
      texSide, texSide, texTop, texBottom, texSide, texSide,
      skyNorm, blockNorm, aoVal,
      u0, v0, u1, v1,
      tiltX, tiltZ, pivotY,
      r, g, b,
      0, x0, 0, z0,
      topUvRot,
      skipFaceMask,
    );
  }

  /** Returns tightly-packed Transferable typed arrays for this render pass. */
  public build(): MeshBufferData {
    if (this.vertCount === 0 || this.idxCount === 0) {
      return createEmptyMeshBufferData();
    }
    return {
      positions: this.pos.slice(0, this.vertCount * 3),
      normals: this.norm.slice(0, this.vertCount * 3),
      uvs: this.uv.slice(0, this.vertCount * 2),
      texLayers: this.tex.slice(0, this.vertCount),
      lights: this.light.slice(0, this.vertCount * 2),
      aos: this.ao.slice(0, this.vertCount),
      colors: this.col.slice(0, this.vertCount * 3),
      indices: this.idx.slice(0, this.idxCount),
    };
  }
}

/** Creates an empty zero-length MeshBufferData. */
export function createEmptyMeshBufferData(): MeshBufferData {
  return {
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    uvs: new Float32Array(0),
    texLayers: new Float32Array(0),
    lights: new Float32Array(0),
    aos: new Float32Array(0),
    colors: new Float32Array(0),
    indices: new Uint32Array(0),
  };
}

/**
 * Face descriptor defining the slice axis (`dAxis`), normal direction (`dir`),
 * 2D plane sweep axes (`uAxis`, `vAxis`), winding flip, UV horizontal flip,
 * and BlockRegistry face name.
 */
export interface FaceConfig {
  readonly faceName: 'east' | 'west' | 'top' | 'bottom' | 'south' | 'north';
  readonly dAxis: 0 | 1 | 2;
  readonly uAxis: 0 | 1 | 2;
  readonly vAxis: 0 | 1 | 2;
  readonly dir: 1 | -1;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** True when (u × v) points opposite to outward normal -> emit (C00, C01, C11, C10). */
  readonly flipWinding: boolean;
  /** True when U should run right-to-left along +uAxis so texture reads left-to-right from outside. */
  readonly flipU: boolean;
}

export const FACES: readonly FaceConfig[] = [
  // +X (East): u=Z, v=Y; (0,0,1)x(0,1,0)=(-1,0,0) => flipWinding=true
  { faceName: 'east',   dAxis: 0, uAxis: 2, vAxis: 1, dir:  1, nx:  1, ny:  0, nz:  0, flipWinding: true,  flipU: true  },
  // -X (West): u=Z, v=Y; (0,0,1)x(0,1,0)=(-1,0,0) => flipWinding=false
  { faceName: 'west',   dAxis: 0, uAxis: 2, vAxis: 1, dir: -1, nx: -1, ny:  0, nz:  0, flipWinding: false, flipU: false },
  // +Y (Top):  u=X, v=Z; (1,0,0)x(0,0,1)=(0,-1,0) => flipWinding=true
  { faceName: 'top',    dAxis: 1, uAxis: 0, vAxis: 2, dir:  1, nx:  0, ny:  1, nz:  0, flipWinding: true,  flipU: false },
  // -Y (Bot):  u=X, v=Z; (1,0,0)x(0,0,1)=(0,-1,0) => flipWinding=false
  { faceName: 'bottom', dAxis: 1, uAxis: 0, vAxis: 2, dir: -1, nx:  0, ny: -1, nz:  0, flipWinding: false, flipU: false },
  // +Z (South): u=X, v=Y; (1,0,0)x(0,1,0)=(0,0,1) => flipWinding=false
  { faceName: 'south',  dAxis: 2, uAxis: 0, vAxis: 1, dir:  1, nx:  0, ny:  0, nz:  1, flipWinding: false, flipU: false },
  // -Z (North): u=X, v=Y; (1,0,0)x(0,1,0)=(0,0,1) => flipWinding=true
  { faceName: 'north',  dAxis: 2, uAxis: 0, vAxis: 1, dir: -1, nx:  0, ny:  0, nz: -1, flipWinding: true,  flipU: true  },
];

// ---------------------------------------------------------------------------
// Module-level L1-friendly scratch buffers (single-threaded per worker / main thread)
// ---------------------------------------------------------------------------
const PAD_DIM = SUBCHUNK_SIZE + 2; // 18
const PAD_SLICE = PAD_DIM * PAD_DIM; // 324
const PAD_VOL = PAD_DIM * PAD_DIM * PAD_DIM; // 5832

const scratchBlocks18 = new Uint16Array(PAD_VOL);
const scratchLight18 = new Uint8Array(PAD_VOL);
/** Greedy slice mask A: bit 30 = occupied, bits 0..7 = texLayer, bits 8..15 = 4×2-bit AO levels. */
const scratchMaskA = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);
/** Greedy slice mask B: 4 corners packed as 4×8-bit `(sky4 << 4) | block4`. */
const scratchMaskB = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);
/** Water top-face greedy mask (packed light byte + 1, 0 = empty). */
const scratchWaterMask = new Int32Array(SUBCHUNK_SIZE * SUBCHUNK_SIZE);

// Fast L1-cached block property LUTs indexed by BlockId (0..511), with safe fallback
export const LUT_SIZE = 512;
const lutOpaque = new Uint8Array(LUT_SIZE);
const lutOpaqueCube = new Uint8Array(LUT_SIZE);
const lutDynamicOpaque = new Uint8Array(LUT_SIZE);
const lutEmit = new Uint8Array(LUT_SIZE);
const lutFaceTex = new Uint16Array(LUT_SIZE * 6);
let lutInitialized = false;

/** Resolved texture layer, emission, and optional top-UV rotation for directional opaque cubes. */
export interface DirectionalOpaqueFaceResult {
  tex: number;
  emit: number;
  uvRot: number;
}

/** External plugin resolver for meta-driven opaque cube blocks (e.g., Furnace, Dispenser, Barrel, Pumpkin). */
export type DirectionalOpaqueFaceResolver = (
  blockId: number,
  meta: number,
  faceIdx: number,
) => DirectionalOpaqueFaceResult | null;

/** External plugin geometry builder for custom non-cube / cutout shapes (registered in Wave 2 ExtraBlockShapes). */
export type CustomShapeBuilder = (
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
) => void;

/** Context passed into translucent block builders (Slime, Honey, Ice, Tinted Glass, Water). */
export interface TranslucentBlockContext {
  readonly builder: MeshBuilder;
  readonly chunk: Chunk;
  readonly sy: number;
  readonly world: WorldMeshAccessor;
  getLocalBlock(lx: number, ly: number, lz: number): number;
  getLocalLightByte(lx: number, ly: number, lz: number): number;
}

/** External plugin builder for Pass 3 translucent blocks; returns true when handled. */
export type TranslucentBlockBuilder = (
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
) => boolean;

const dynamicOpaqueResolvers = new Map<number, DirectionalOpaqueFaceResolver>();
const customShapeBuilders = new Map<string, CustomShapeBuilder>();
const customBlockBuilders = new Map<number, CustomShapeBuilder>();
const translucentBlockBuilders = new Map<number, TranslucentBlockBuilder>();

/** Registers a directional/stateful opaque cube face resolver (e.g., Furnace, Dispenser, Dropper, Barrel). */
export function registerDirectionalOpaqueBlock(
  blockId: number,
  resolver: DirectionalOpaqueFaceResolver,
): void {
  dynamicOpaqueResolvers.set(blockId, resolver);
  if (blockId >= 0 && blockId < LUT_SIZE) {
    lutDynamicOpaque[blockId] = 1;
  }
}

/** Registers a custom Pass 2 shape builder by `BlockShape` name (used by `ExtraBlockShapes.ts`). */
export function registerCustomShape(shape: string, builder: CustomShapeBuilder): void {
  customShapeBuilders.set(shape, builder);
}

/** Registers a custom Pass 2 block builder override for a specific `BlockId`. */
export function registerCustomBlockBuilder(blockId: number, builder: CustomShapeBuilder): void {
  customBlockBuilders.set(blockId, builder);
}

/** Registers a custom Pass 3 translucent block builder for a specific `BlockId` (e.g., Honey Block). */
export function registerTranslucentBlock(blockId: number, builder: TranslucentBlockBuilder): void {
  translucentBlockBuilders.set(blockId, builder);
}

/** Forces lazy LUT rebuild on next `meshSubChunk` call (if blocks are registered dynamically). */
export function resetBlockLuts(): void {
  lutInitialized = false;
}

function ensureBlockLuts(): void {
  if (lutInitialized) return;
  registerExtraBlockShapes();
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

/** Computes padded 18×18×18 index for local coords in [-1..16]. */
function padIdx(lx: number, ly: number, lz: number): number {
  return (ly + 1) * PAD_SLICE + (lz + 1) * PAD_DIM + (lx + 1);
}

/**
 * Resolves directional face texture (and optional self-emission for pulsing Observer back
 * or registered Wave 2 directional blocks) for meta-driven opaque cube blocks.
 */
function resolveDirectionalOpaqueFace(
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
    // Top/bottom faces show directional chevron plate pointing toward frontDir (0..3)
    if (frontDir < 4 && (faceDir6 === 4 || faceDir6 === 5)) {
      return { tex: TextureId.OBSERVER_TOP, emit: 0, uvRot: 1 + frontDir };
    }
    return { tex: TextureId.OBSERVER_SIDE, emit: 0, uvRot: 0 };
  }

  if (blockId === BlockId.CHEST) {
    const frontDir = meta & 3; // 0=N, 1=E, 2=S, 3=W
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

/**
 * Populates the 18×18×18 padded neighborhood cache for SubChunk `(cx, cz, sy)`.
 * Interior 16×16×16 voxels copy directly from `SubChunk` typed arrays; only the
 * 1-voxel outer skirt queries `chunk` / `world`.
 * Returns `true` if the SubChunk contains any non-opaque-cube block (custom or translucent).
 */
function fillNeighborhoodCache(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
): boolean {
  const sub = chunk.subChunks[sy];
  const baseX = chunk.cx * CHUNK_SIZE;
  const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
  const baseZ = chunk.cz * CHUNK_SIZE;

  // Fast interior copy + scan for non-opaque-cube blocks (so underground chunks skip Pass 2 & 3)
  let hasNonOpaqueCube = false;
  if (sub !== null) {
    const sBlocks = sub.blocks;
    const sLight = sub.light;
    for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
      const dstYOff = (ly + 1) * PAD_SLICE;
      const srcYOff = ly << 8;
      for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
        const dstOff = dstYOff + (lz + 1) * PAD_DIM + 1;
        const srcOff = srcYOff | (lz << 4);
        scratchBlocks18.set(sBlocks.subarray(srcOff, srcOff + SUBCHUNK_SIZE), dstOff);
        scratchLight18.set(sLight.subarray(srcOff, srcOff + SUBCHUNK_SIZE), dstOff);
      }
    }
    for (let i = 0; i < 4096; i++) {
      const b = sBlocks[i];
      if (b !== 0 && (b >= LUT_SIZE || lutOpaqueCube[b] === 0)) {
        hasNonOpaqueCube = true;
        break;
      }
    }
  } else {
    scratchBlocks18.fill(0);
    scratchLight18.fill(0xf0);
  }

  // Outer 1-voxel shell (6 faces + 12 edges + 8 corners)
  const sampleBorder = (lx: number, ly: number, lz: number): void => {
    const wy = baseY + ly;
    const dst = padIdx(lx, ly, lz);
    if (wy < MIN_Y) {
      // Treat void below MIN_Y as AIR (light 0x00) so bottom (-Y) faces at Y=MIN_Y
      // are emitted and greedily merged into a solid opaque floor, preventing cave X-ray!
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

  // Bottom (ly = -1) and Top (ly = 16) full 18×18 slabs
  for (let lz = -1; lz <= SUBCHUNK_SIZE; lz++) {
    for (let lx = -1; lx <= SUBCHUNK_SIZE; lx++) {
      sampleBorder(lx, -1, lz);
      sampleBorder(lx, SUBCHUNK_SIZE, lz);
    }
  }

  // Side walls (ly = 0..15)
  for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
    // North (lz = -1) and South (lz = 16) full 18-wide rows
    for (let lx = -1; lx <= SUBCHUNK_SIZE; lx++) {
      sampleBorder(lx, ly, -1);
      sampleBorder(lx, ly, SUBCHUNK_SIZE);
    }
    // West (lx = -1) and East (lx = 16) interior 16 columns
    for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
      sampleBorder(-1, ly, lz);
      sampleBorder(SUBCHUNK_SIZE, ly, lz);
    }
  }

  return hasNonOpaqueCube;
}

/**
 * Computes discrete 4-level AO (`0..3`) and averaged smooth light byte `(sky4 << 4 | blk4)`
 * for one vertex corner of an exposed voxel face.
 *
 * Samples the 3 tangent-plane neighbors in front of the face (`side1`, `side2`, `corner`)
 * plus the face-front voxel `front` itself:
 * - Standard Minecraft/0fps AO formula: `ao = (s1 && s2) ? 0 : 3 - (s1 + s2 + c)`.
 * - Smooth lighting averages all non-opaque samples (excluding `corner` if both `side1`
 *   and `side2` are opaque to prevent diagonal light leaking through solid corners).
 */
function sampleCornerAoAndLight(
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

  // Emissive blocks (e.g., Glow Lantern, Lit Redstone Lamp) stay full bright without dark corner AO
  const aoLevel = selfEmission > 0 ? 3 : (s1Opaque && s2Opaque) ? 0 : 3 - (s1Opaque + s2Opaque + cOpaque);

  // Smooth sky & block light average across open neighbors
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

  // Return packed: bits 8..9 = aoLevel (0..3), bits 4..7 = skyAvg (0..15), bits 0..3 = blkAvg (0..15)
  return (aoLevel << 8) | (skyAvg << 4) | blkAvg;
}

// ===========================================================================
// Oriented Geometry Helpers for Redstone & Custom Blocks
// ===========================================================================

/**
 * Emits a box oriented along 6-dir `dir` (`0=N, 1=E, 2=S, 3=W, 4=U, 5=D`) where
 * `w ∈ [wStart..wEnd]` runs from back (0) to front (1) along `dir`, and
 * `(u, v)` span the perpendicular cross-section.
 */
export function emitOriented6DirBox(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  dir: number,
  wStart: number,
  wEnd: number,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  frontTex: number,
  backTex: number,
  sideTex: number,
  skyNorm: number,
  blkNorm: number,
  aoVal: number,
  u0 = 0,
  v0 = 0,
  u1 = 1,
  v1 = 1,
  r = 1,
  g = 1,
  b = 1,
): void {
  switch (dir) {
    case 0: // North (-Z)
      builder.emitBoxFaces(
        lx + uMin, ly + vMin, lz + (1 - wEnd),
        lx + uMax, ly + vMax, lz + (1 - wStart),
        sideTex, sideTex, sideTex, sideTex, backTex, frontTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 1: // East (+X)
      builder.emitBoxFaces(
        lx + wStart, ly + vMin, lz + uMin,
        lx + wEnd, ly + vMax, lz + uMax,
        frontTex, backTex, sideTex, sideTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 2: // South (+Z)
      builder.emitBoxFaces(
        lx + uMin, ly + vMin, lz + wStart,
        lx + uMax, ly + vMax, lz + wEnd,
        sideTex, sideTex, sideTex, sideTex, frontTex, backTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 3: // West (-X)
      builder.emitBoxFaces(
        lx + (1 - wEnd), ly + vMin, lz + uMin,
        lx + (1 - wStart), ly + vMax, lz + uMax,
        backTex, frontTex, sideTex, sideTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 4: // Up (+Y)
      builder.emitBoxFaces(
        lx + uMin, ly + wStart, lz + vMin,
        lx + uMax, ly + wEnd, lz + vMax,
        sideTex, sideTex, frontTex, backTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + wStart, r, g, b,
      );
      return;
    case 5: // Down (-Y)
    default:
      builder.emitBoxFaces(
        lx + uMin, ly + (1 - wEnd), lz + vMin,
        lx + uMax, ly + (1 - wStart), lz + vMax,
        sideTex, sideTex, backTex, frontTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + (1 - wEnd), r, g, b,
      );
      return;
  }
}

/**
 * Emits a horizontally rotated box around the voxel center `(0.5, 0.5)`.
 * Canonical coordinates assume `facing = 0` (North = `-Z` front, `+Z` rear, `-X` west, `+X` east).
 */
export function emitHorizBox(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  facing: number,
  rx0: number,
  y0: number,
  rz0: number,
  rx1: number,
  y1: number,
  rz1: number,
  texTop: number,
  texBottom: number,
  texSide: number,
  skyNorm: number,
  blkNorm: number,
  aoVal: number,
  u0 = 0,
  v0 = 0,
  u1 = 1,
  v1 = 1,
  r = 1,
  g = 1,
  b = 1,
  skipFaceMask = 0,
): void {
  let x0: number, x1: number, z0: number, z1: number;
  switch (facing & 3) {
    case 0: // North (-Z)
      x0 = rx0; x1 = rx1; z0 = rz0; z1 = rz1;
      break;
    case 1: // East (+X)
      x0 = 1 - rz1; x1 = 1 - rz0; z0 = rx0; z1 = rx1;
      break;
    case 2: // South (+Z)
      x0 = 1 - rx1; x1 = 1 - rx0; z0 = 1 - rz1; z1 = 1 - rz0;
      break;
    case 3: // West (-X)
    default:
      x0 = rz0; x1 = rz1; z0 = 1 - rx1; z1 = 1 - rx0;
      break;
  }
  builder.emitBox(
    lx + x0, ly + y0, lz + z0,
    lx + x1, ly + y1, lz + z1,
    texTop, texBottom, texSide,
    skyNorm, blkNorm, aoVal,
    u0, v0, u1, v1,
    0, 0, ly + y0, r, g, b,
    facing & 3,
    skipFaceMask,
  );
}

/** Maps Lever/Button/Torch mount code `0..5` to outward protrusion 6-dir `0..5`. */
export const MOUNT_TO_OUT_DIR = [4, 1, 3, 2, 0, 5] as const;

// ===========================================================================
// Phase 4 1.17 Caves & Cliffs 3D Procedural Geometry Helpers
// ===========================================================================

export type Vec3Tuple = readonly [number, number, number];

/**
 * Right-handed orthonormal basis frame `(origin, U, W, V)` for 6-direction placement
 * (`0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X), 4=Up(+Y), 5=Down(-Y)`).
 *
 * Every frame satisfies `U × W === V` (`det = +1`, pure SO(3) rotation), guaranteeing
 * that any CCW outward-wound 3D mesh authored in canonical `+Y` space `(u, w, v)`
 * remains 100% CCW outward-wound along all 6 orientations with zero winding flips!
 */
export interface Dir6Frame {
  readonly ox: number; readonly oy: number; readonly oz: number;
  readonly ux: number; readonly uy: number; readonly uz: number;
  readonly wx: number; readonly wy: number; readonly wz: number;
  readonly vx: number; readonly vy: number; readonly vz: number;
}

export const DIR6_FRAMES: readonly Dir6Frame[] = [
  // 0: North (-Z) — U=(+1,0,0), W=(0,0,-1), V=(0,+1,0) => U×W = V
  { ox: 0.5, oy: 0.5, oz: 1.0, ux: 1, uy: 0, uz: 0, wx: 0, wy: 0, wz: -1, vx: 0, vy: 1, vz: 0 },
  // 1: East  (+X) — U=(0,0,+1), W=(+1,0,0), V=(0,+1,0) => U×W = V
  { ox: 0.0, oy: 0.5, oz: 0.5, ux: 0, uy: 0, uz: 1, wx: 1, wy: 0, wz: 0, vx: 0, vy: 1, vz: 0 },
  // 2: South (+Z) — U=(-1,0,0), W=(0,0,+1), V=(0,+1,0) => U×W = V
  { ox: 0.5, oy: 0.5, oz: 0.0, ux: -1, uy: 0, uz: 0, wx: 0, wy: 0, wz: 1, vx: 0, vy: 1, vz: 0 },
  // 3: West  (-X) — U=(0,0,-1), W=(-1,0,0), V=(0,+1,0) => U×W = V
  { ox: 1.0, oy: 0.5, oz: 0.5, ux: 0, uy: 0, uz: -1, wx: -1, wy: 0, wz: 0, vx: 0, vy: 1, vz: 0 },
  // 4: Up    (+Y) — U=(+1,0,0), W=(0,+1,0), V=(0,0,+1) => U×W = V
  { ox: 0.5, oy: 0.0, oz: 0.5, ux: 1, uy: 0, uz: 0, wx: 0, wy: 1, wz: 0, vx: 0, vy: 0, vz: 1 },
  // 5: Down  (-Y) — U=(+1,0,0), W=(0,-1,0), V=(0,0,-1) => U×W = V
  { ox: 0.5, oy: 1.0, oz: 0.5, ux: 1, uy: 0, uz: 0, wx: 0, wy: -1, wz: 0, vx: 0, vy: 0, vz: -1 },
];

/**
 * Emits a planar CCW facet quad `(p0, p1, p2, p3)` whose vertex normal is computed
 * directly from the geometric cross product `(p1 - p0) × (p2 - p0)`, guaranteeing
 * unit-length normals, zero NaNs, and exact CCW outward winding (`dot === +1.0`).
 */
export function emitFacetQuad(
  builder: MeshBuilder,
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  p3: Vec3Tuple,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-7) return;
  const nx = cx / len, ny = cy / len, nz = cz / len;

  const base = builder.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushQuadIndices(base, false);
}

/**
 * Emits a CCW facet triangle `(p0, p1, p2)` with exact unit geometric normal
 * `normalize((p1 - p0) × (p2 - p0))`, guaranteeing zero NaNs and exact outward winding.
 */
export function emitFacetTri(
  builder: MeshBuilder,
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-7) return;
  const nx = cx / len, ny = cy / len, nz = cz / len;

  const base = builder.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, u2, v2, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushTriIndices(base, base + 1, base + 2);
}

interface CrystalSpireSpec {
  /** Base offset on mounting face in canonical `(u, v)` coordinates. */
  readonly offU: number;
  readonly offV: number;
  /** Total spire height along outward normal `W`. */
  readonly height: number;
  /** Hexagonal prism base radius. */
  readonly radius: number;
  /** Outward lean slope `(du/dw, dv/dw)` creating organic crystalline splay. */
  readonly tiltU: number;
  readonly tiltV: number;
  /** Angular rotation offset (radians) around spire axis. */
  readonly rot: number;
}

/**
 * Emits one 3D faceted hexagonal Amethyst crystal prism (6-sided base + tapered shaft +
 * pointed 6-facet pyramidal quartz apex) transformed cleanly into any of the 6 block
 * orientations via `DIR6_FRAMES[dir6]`.
 */
function emitCrystalSpire(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  frame: Dir6Frame,
  spire: CrystalSpireSpec,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  tipBlkNorm: number,
  ao: number,
): void {
  const sides = 6;
  const { offU, offV, height, radius, tiltU, tiltV, rot } = spire;
  const hShoulder = height * 0.68;
  const rShoulder = radius * 0.86;

  const toLocal = (u: number, w: number, v: number): Vec3Tuple => [
    lx + frame.ox + u * frame.ux + w * frame.wx + v * frame.vx,
    ly + frame.oy + u * frame.uy + w * frame.wy + v * frame.vy,
    lz + frame.oz + u * frame.uz + w * frame.wz + v * frame.vz,
  ];

  const botPts: Vec3Tuple[] = new Array(sides);
  const midPts: Vec3Tuple[] = new Array(sides);
  for (let k = 0; k < sides; k++) {
    const theta = rot + (k / sides) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    botPts[k] = toLocal(offU + radius * cosT, 0, offV - radius * sinT);
    midPts[k] = toLocal(
      offU + tiltU * hShoulder + rShoulder * cosT,
      hShoulder,
      offV + tiltV * hShoulder - rShoulder * sinT,
    );
  }
  const baseCenter = toLocal(offU, 0, offV);
  const apex = toLocal(offU + tiltU * height, height, offV + tiltV * height);

  // Subtle bright lavender-white pop on prism shafts & crisp quartz glint on pyramidal tips
  const shaftR = 0.96, shaftG = 0.89, shaftB = 1.0;
  const tipR = 1.0, tipG = 0.96, tipB = 1.0;

  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const u0 = (k / sides) * 0.8 + 0.1;
    const u1 = ((k + 1) / sides) * 0.8 + 0.1;

    // 1. Hexagonal prism shaft facet (CCW outward)
    emitFacetQuad(
      builder,
      botPts[k], botPts[kn], midPts[kn], midPts[k],
      u0, 0.05, u1, 0.68,
      tex, skyNorm, blkNorm, ao,
      shaftR, shaftG, shaftB,
    );

    // 2. Pointed pyramidal crystal tip facet (CCW outward, radiant quartz-white highlight)
    emitFacetTri(
      builder,
      midPts[k], midPts[kn], apex,
      u0, 0.68, u1, 0.68, (u0 + u1) * 0.5, 0.98,
      tex, skyNorm, tipBlkNorm, 1.0,
      tipR, tipG, tipB,
    );

    // 3. Base closure cap facing -W (CCW outward when viewed from behind the mounting face)
    emitFacetTri(
      builder,
      baseCenter, botPts[kn], botPts[k],
      0.5, 0.5, 0.65, 0.5, 0.5, 0.65,
      tex, skyNorm, blkNorm, ao * 0.92,
      shaftR, shaftG, shaftB,
    );
  }
}

/**
 * Emits a vertical N-sided tapered prism / cone frustum centered at `(cx, cz)` from
 * `y0` (radius `r0`) to `y1` (radius `r1`), with strictly CCW outward winding on all
 * side quads, conical tips, and optional bottom/top caps.
 *
 * Shared by Phase 4 Karst Pointed Dripstone columns (`sides = 6`) and artisanal
 * Candles + glowing Flame Beads (`sides = 8` / `6`).
 */
export function emitTaperedPrism(
  builder: MeshBuilder,
  cx: number,
  cz: number,
  y0: number,
  r0: number,
  y1: number,
  r1: number,
  sides: number,
  angleOffset: number,
  tex: number,
  vBot: number,
  vTop: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  capBottom: boolean,
  capTop: boolean,
  r = 1,
  g = 1,
  b = 1,
): void {
  if (y1 <= y0 + 1e-6) return;
  const hasBot = r0 > 1e-5;
  const hasTop = r1 > 1e-5;
  if (!hasBot && !hasTop) return;

  const botPts: Vec3Tuple[] = hasBot ? new Array(sides) : [];
  const topPts: Vec3Tuple[] = hasTop ? new Array(sides) : [];
  for (let k = 0; k < sides; k++) {
    const theta = angleOffset + (k / sides) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    if (hasBot) botPts[k] = [cx + r0 * cosT, y0, cz - r0 * sinT];
    if (hasTop) topPts[k] = [cx + r1 * cosT, y1, cz - r1 * sinT];
  }

  const botCenter: Vec3Tuple = [cx, y0, cz];
  const topCenter: Vec3Tuple = [cx, y1, cz];

  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const u0 = k / sides;
    const u1 = (k + 1) / sides;

    if (hasBot && hasTop) {
      // Frustum side facet quad (CCW outward)
      emitFacetQuad(
        builder,
        botPts[k], botPts[kn], topPts[kn], topPts[k],
        u0, vBot, u1, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    } else if (hasBot) {
      // Upward-pointing cone apex at topCenter (CCW outward)
      emitFacetTri(
        builder,
        botPts[k], botPts[kn], topCenter,
        u0, vBot, u1, vBot, (u0 + u1) * 0.5, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    } else {
      // Downward-pointing cone apex at botCenter (CCW outward)
      emitFacetTri(
        builder,
        botCenter, topPts[kn], topPts[k],
        (u0 + u1) * 0.5, vBot, u1, vTop, u0, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    }

    if (capBottom && hasBot) {
      emitFacetTri(
        builder,
        botCenter, botPts[kn], botPts[k],
        0.5, 0.5, 0.72, 0.5, 0.5, 0.72,
        tex, skyNorm, blkNorm, ao * 0.94, r, g, b,
      );
    }
    if (capTop && hasTop) {
      emitFacetTri(
        builder,
        topCenter, topPts[k], topPts[kn],
        0.5, 0.5, 0.72, 0.5, 0.5, 0.72,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    }
  }
}

/**
 * Non-overlapping artisanal 1–4 Candle cluster layouts: `[cx, cz, height]`.
 * Each candle has radius `0.068` (diameter `0.136`), and minimum center spacing is `>= 0.26`.
 */
const CANDLE_CLUSTERS: readonly (readonly (readonly [number, number, number])[])[] = [
  // 1 candle
  [[0.50, 0.50, 0.38]],
  // 2 candles
  [[0.37, 0.52, 0.38], [0.63, 0.46, 0.30]],
  // 3 candles
  [[0.50, 0.34, 0.40], [0.35, 0.62, 0.32], [0.65, 0.60, 0.24]],
  // 4 candles
  [[0.36, 0.36, 0.42], [0.64, 0.38, 0.34], [0.38, 0.64, 0.29], [0.65, 0.63, 0.22]],
];

/**
 * Context passed into `buildCustomBlock(...)` so custom non-cube, Phase 2 Redstone,
 * Phase 3 Copper, and Phase 4 Caves & Cliffs blocks can inspect local voxels, lighting, and power.
 */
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

/**
 * Extensible custom-geometry builder for non-opaque / non-cube blocks in the `custom` pass.
 *
 * Handles:
 * - Phase 1: `torch`, cutout `cube` (`OAK_LEAVES`, `GLASS`)
 * - Phase 2 Redstone: `dust` (`REDSTONE_DUST`), `torch` (`REDSTONE_TORCH`), `lever`,
 *   `button` (`STONE_BUTTON`, `OAK_BUTTON`), `plate` (`PRESSURE_PLATE`), `diode`
 *   (`REPEATER`, `COMPARATOR`), `piston` (`PISTON`, `STICKY_PISTON`), `piston_head`,
 *   `door` (`IRON_DOOR`, `OAK_DOOR`), `trapdoor` (`IRON_TRAPDOOR`), `hopper`
 * - Phase 3 Copper: `slab`, `stair`, `rod`
 * - Phase 4 Caves & Cliffs: `crystal`, `vine`, `dripstone`, `candle`
 * - Extensible Wave 2 shapes via `registerCustomShape(...)` & `registerCustomBlockBuilder(...)`
 */
export function buildCustomBlock(
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
): void {
  const blockOverride = customBlockBuilders.get(blockId);
  if (blockOverride) {
    blockOverride(ctx, lx, ly, lz, blockId, meta, def);
    return;
  }

  const { builder } = ctx;
  const lightByte = ctx.getLocalLightByte(lx, ly, lz);
  const localSky = ((lightByte >> 4) & 0x0f) / 15;
  const localBlk = (lightByte & 0x0f) / 15;

  switch (def.shape) {
    // -----------------------------------------------------------------------
    // TORCH & REDSTONE_TORCH (upright floor & 4-wall tilted)
    // -----------------------------------------------------------------------
    case 'torch': {
      const isRedstone = blockId === BlockId.REDSTONE_TORCH;
      const lit = !isRedstone || (meta & 0x08) !== 0;
      const mount = meta & 7;

      const tex = isRedstone
        ? (lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF)
        : def.textures.side;
      const shaftBlk = isRedstone
        ? (lit ? Math.max(localBlk, 0.72) : localBlk)
        : Math.max(localBlk, def.lightEmission / 15);
      const capBlk = lit ? 1.0 : localBlk;
      const ao = lit ? 1.0 : 0.92;

      const halfW = 1 / 16; // 2/16 wide stick
      const h = 10 / 16;    // 10/16 tall

      // Mount: 0=floor, 1=wall +X (attached -X), 2=wall -X (attached +X),
      //        3=wall +Z (attached -Z), 4=wall -Z (attached +Z)
      let cx = lx + 0.5;
      let cy = ly;
      let cz = lz + 0.5;
      let tiltX = 0;
      let tiltZ = 0;

      if (mount === 1) {
        cx = lx + 2.2 / 16;
        cy = ly + 3 / 16;
        tiltX = 0.36;
      } else if (mount === 2) {
        cx = lx + 13.8 / 16;
        cy = ly + 3 / 16;
        tiltX = -0.36;
      } else if (mount === 3) {
        cz = lz + 2.2 / 16;
        cy = ly + 3 / 16;
        tiltZ = 0.36;
      } else if (mount === 4) {
        cz = lz + 13.8 / 16;
        cy = ly + 3 / 16;
        tiltZ = -0.36;
      }

      // Main torch shaft sampling center vertical strip (u: 7/16..9/16, v: 0..10/16)
      builder.emitBox(
        cx - halfW, cy, cz - halfW,
        cx + halfW, cy + h, cz + halfW,
        tex, tex, tex,
        localSky, shaftBlk, ao,
        7 / 16, 0, 9 / 16, 10 / 16,
        tiltX, tiltZ, cy,
      );

      // Glowing crystal / flame cap at top (u: 6/16..10/16, v: 10/16..14/16)
      const capW = 1.35 / 16;
      const capY0 = cy + h - 2.2 / 16;
      const capY1 = cy + h + 0.6 / 16;
      builder.emitBox(
        cx - capW, capY0, cz - capW,
        cx + capW, capY1, cz + capW,
        tex, tex, tex,
        localSky, capBlk, ao,
        6 / 16, 10 / 16, 10 / 16, 14 / 16,
        tiltX, tiltZ, cy,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // REDSTONE_DUST (signal-tinted 0..15 floor trace + N/E/S/W side/up arms)
    // -----------------------------------------------------------------------
    case 'dust': {
      const tex = TextureId.REDSTONE_DUST;
      const signal = ctx.getLocalPower(lx, ly, lz) & 0x0f;
      const t = signal / 15;

      // Smooth crimson-to-vermilion signal ramp via per-vertex aColor
      const r = 0.35 + 0.65 * t;
      const g = 0.04 + 0.14 * Math.pow(t, 1.5);
      const b = 0.04 + 0.01 * t;
      // Subtle glow boost so live signals stay luminous in caves
      const blk = Math.max(localBlk, t * 0.72);
      const ao = 0.96 + 0.04 * t;

      const y = ly + 0.02;
      const a0 = 0.38;
      const a1 = 0.62;

      const connN = meta & 3;
      const connE = (meta >> 2) & 3;
      const connS = (meta >> 4) & 3;
      const connW = (meta >> 6) & 3;

      const emitFloorQuad = (x0: number, z0: number, x1: number, z1: number): void => {
        const base = builder.pushVertex(lx + x0, y, lz + z0, 0, 1, 0, x0, z0, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x0, y, lz + z1, 0, 1, 0, x0, z1, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x1, y, lz + z1, 0, 1, 0, x1, z1, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x1, y, lz + z0, 0, 1, 0, x1, z0, tex, localSky, blk, ao, r, g, b);
        builder.pushQuadIndices(base, false);
      };

      // Center hub (slightly expanded when isolated dot for readability)
      const isolated = connN === 0 && connE === 0 && connS === 0 && connW === 0;
      if (isolated) {
        emitFloorQuad(0.32, 0.32, 0.68, 0.68);
      } else {
        emitFloorQuad(a0, a0, a1, a1);
      }

      // North (-Z) arm + optional vertical climb strip
      if (connN > 0) {
        emitFloorQuad(a0, 0.0, a1, a0);
        if (connN === 2) {
          const zW = lz + 0.02;
          const base = builder.pushVertex(lx + a0, y, zW, 0, 0, 1, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, y, zW, 0, 0, 1, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, ly + 1.02, zW, 0, 0, 1, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a0, ly + 1.02, zW, 0, 0, 1, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // East (+X) arm + optional vertical climb strip
      if (connE > 0) {
        emitFloorQuad(a1, a0, 1.0, a1);
        if (connE === 2) {
          const xW = lx + 0.98;
          const base = builder.pushVertex(xW, y, lz + a0, -1, 0, 0, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, y, lz + a1, -1, 0, 0, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a1, -1, 0, 0, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a0, -1, 0, 0, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // South (+Z) arm + optional vertical climb strip
      if (connS > 0) {
        emitFloorQuad(a0, a1, a1, 1.0);
        if (connS === 2) {
          const zW = lz + 0.98;
          const base = builder.pushVertex(lx + a0, y, zW, 0, 0, -1, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a0, ly + 1.02, zW, 0, 0, -1, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, ly + 1.02, zW, 0, 0, -1, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, y, zW, 0, 0, -1, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // West (-X) arm + optional vertical climb strip
      if (connW > 0) {
        emitFloorQuad(0.0, a0, a0, a1);
        if (connW === 2) {
          const xW = lx + 0.02;
          const base = builder.pushVertex(xW, y, lz + a0, 1, 0, 0, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a0, 1, 0, 0, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a1, 1, 0, 0, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, y, lz + a1, 1, 0, 0, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }
      return;
    }

    // -----------------------------------------------------------------------
    // LEVER (6-mount base plate + angled ON/OFF handle)
    // -----------------------------------------------------------------------
    case 'lever': {
      const mount = (meta & 7) <= 5 ? (meta & 7) : 0;
      const on = (meta & 0x08) !== 0;
      const outDir = MOUNT_TO_OUT_DIR[mount];
      const baseTex = TextureId.LEVER_BASE;
      const handleTex = TextureId.LEVER_HANDLE;
      const handleBlk = on ? Math.max(localBlk, 0.35) : localBlk;

      // Mount base plate
      emitOriented6DirBox(
        builder, lx, ly, lz, outDir,
        0, 3 / 16, 5 / 16, 11 / 16, 4 / 16, 12 / 16,
        baseTex, baseTex, baseTex,
        localSky, localBlk, 0.94,
      );

      // Angled lever handle (shears keep exact +1 Jacobian determinant / CCW winding)
      const hw = 1.1 / 16;
      const len = 8.5 / 16;
      if (mount === 0) {
        // Floor: pivots at y = ly + 2/16, tilts -Z (OFF) vs +Z (ON)
        const tiltZ = on ? 0.56 : -0.56;
        builder.emitBox(
          lx + 0.5 - hw, ly + 2 / 16, lz + 0.5 - hw,
          lx + 0.5 + hw, ly + 2 / 16 + len, lz + 0.5 + hw,
          handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, tiltZ, ly + 2 / 16,
        );
      } else if (mount === 5) {
        // Ceiling: hangs downward from y = ly + 14/16, tilts +Z vs -Z
        const tiltZ = on ? -0.56 : 0.56;
        builder.emitBox(
          lx + 0.5 - hw, ly + 14 / 16 - len, lz + 0.5 - hw,
          lx + 0.5 + hw, ly + 14 / 16, lz + 0.5 + hw,
          handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, tiltZ, ly + 14 / 16,
        );
      } else if (mount === 1) {
        // Wall +X (attached -X wall): protrudes +X, angled UP when OFF, DOWN when ON
        const slope = on ? -0.55 : 0.55;
        builder.emitBoxFaces(
          lx + 2 / 16, ly + 0.5 - hw, lz + 0.5 - hw,
          lx + 2 / 16 + len, ly + 0.5 + hw, lz + 0.5 + hw,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          slope, lx + 2 / 16, 0, lz + 0.5,
        );
      } else if (mount === 2) {
        // Wall -X (attached +X wall): protrudes -X
        const slope = on ? 0.55 : -0.55;
        builder.emitBoxFaces(
          lx + 14 / 16 - len, ly + 0.5 - hw, lz + 0.5 - hw,
          lx + 14 / 16, ly + 0.5 + hw, lz + 0.5 + hw,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          slope, lx + 14 / 16, 0, lz + 0.5,
        );
      } else if (mount === 3) {
        // Wall +Z (attached -Z wall): protrudes +Z
        const slope = on ? -0.55 : 0.55;
        builder.emitBoxFaces(
          lx + 0.5 - hw, ly + 0.5 - hw, lz + 2 / 16,
          lx + 0.5 + hw, ly + 0.5 + hw, lz + 2 / 16 + len,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          0, lx + 0.5, slope, lz + 2 / 16,
        );
      } else {
        // Wall -Z (attached +Z wall): protrudes -Z
        const slope = on ? 0.55 : -0.55;
        builder.emitBoxFaces(
          lx + 0.5 - hw, ly + 0.5 - hw, lz + 14 / 16 - len,
          lx + 0.5 + hw, ly + 0.5 + hw, lz + 14 / 16,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          0, lx + 0.5, slope, lz + 14 / 16,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // STONE_BUTTON & OAK_BUTTON (6-mount compact button, thinner when pressed)
    // -----------------------------------------------------------------------
    case 'button': {
      const mount = (meta & 7) <= 5 ? (meta & 7) : 0;
      const pressed = (meta & 0x08) !== 0;
      const outDir = MOUNT_TO_OUT_DIR[mount];
      const depth = pressed ? 1 / 16 : 2.3 / 16;
      const tex = def.textures.side;

      emitOriented6DirBox(
        builder, lx, ly, lz, outDir,
        0, depth, 5 / 16, 11 / 16, 6 / 16, 10 / 16,
        tex, tex, tex,
        localSky, localBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // PRESSURE_PLATE (flat floor plate: 0.06 up, 0.025 pressed)
    // -----------------------------------------------------------------------
    case 'plate': {
      const pressed = (meta & 0x01) !== 0;
      const h = pressed ? 0.025 : 0.06;
      const tex = def.textures.side;

      builder.emitBox(
        lx + 1 / 16, ly, lz + 1 / 16,
        lx + 15 / 16, ly + h, lz + 15 / 16,
        tex, tex, tex,
        localSky, localBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // REPEATER & COMPARATOR (low slab base + oriented indicator crystal pins)
    // -----------------------------------------------------------------------
    case 'diode': {
      const facing = meta & 3;
      const baseTex = TextureId.DIODE_BASE;

      // Circuit slab base (y = 0..0.125)
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, 0, 0, 1, 0.125, 1,
        baseTex, baseTex, baseTex,
        localSky, localBlk, 0.94,
      );

      if (blockId === BlockId.REPEATER) {
        const delay = (meta >> 2) & 3; // 0..3 -> 1..4 Redstone ticks
        const lit = (meta & 0x10) !== 0;
        const locked = (meta & 0x20) !== 0;
        const pinTex = lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const pinBlk = lit ? 1.0 : localBlk;
        const pinHalf = 1.1 / 16;

        // Fixed front crystal pin (towards output edge rz = 0)
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.5 - pinHalf, 0.125, 0.19 - pinHalf,
          0.5 + pinHalf, 0.44, 0.19 + pinHalf,
          pinTex, pinTex, pinTex,
          localSky, pinBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );

        // Movable delay pin positioned at one of 4 notches along the rail (rz = 0.375..0.825)
        const rearZ = 0.375 + delay * 0.15;
        if (locked) {
          // Forged dark-iron/obsidian locking crossbar across the slider rail
          emitHorizBox(
            builder, lx, ly, lz, facing,
            0.12, 0.125, rearZ - 0.06,
            0.88, 0.27, rearZ + 0.06,
            TextureId.DIODE_LOCK, TextureId.DIODE_LOCK, TextureId.DIODE_LOCK,
            localSky, localBlk, 0.9,
          );
        } else {
          emitHorizBox(
            builder, lx, ly, lz, facing,
            0.5 - pinHalf, 0.125, rearZ - pinHalf,
            0.5 + pinHalf, 0.44, rearZ + pinHalf,
            pinTex, pinTex, pinTex,
            localSky, pinBlk, lit ? 1.0 : 0.92,
            6 / 16, 8 / 16, 10 / 16, 14 / 16,
          );
        }
      } else {
        // COMPARATOR: two rear signal pins (lit when output active) + one front mode pin (lit in subtract mode)
        const subtract = (meta & 0x04) !== 0;
        const lit = (meta & 0x10) !== 0;
        const rearTex = lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const rearBlk = lit ? 1.0 : localBlk;
        const frontTex = subtract ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const frontBlk = subtract ? 1.0 : localBlk;
        const pinHalf = 1.1 / 16;

        // Rear-left & rear-right crystal pins
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.27 - pinHalf, 0.125, 0.73 - pinHalf,
          0.27 + pinHalf, 0.42, 0.73 + pinHalf,
          rearTex, rearTex, rearTex,
          localSky, rearBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.73 - pinHalf, 0.125, 0.73 - pinHalf,
          0.73 + pinHalf, 0.42, 0.73 + pinHalf,
          rearTex, rearTex, rearTex,
          localSky, rearBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );

        // Front compare/subtract mode pin (raises & glows bright crimson in subtract mode)
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.5 - pinHalf, 0.125, 0.21 - pinHalf,
          0.5 + pinHalf, subtract ? 0.47 : 0.34, 0.21 + pinHalf,
          frontTex, frontTex, frontTex,
          localSky, frontBlk, subtract ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // PISTON & STICKY_PISTON (6-dir retracted full block OR extended 0.75 base)
    // -----------------------------------------------------------------------
    case 'piston': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const extended = (meta & 0x08) !== 0;
      const isSticky = blockId === BlockId.STICKY_PISTON;

      const frontTex = extended
        ? TextureId.PISTON_INNER
        : isSticky
          ? TextureId.PISTON_TOP_STICKY
          : TextureId.PISTON_TOP;
      const depth = extended ? 0.75 : 1.0;

      // Sample brightest adjacent air light so piston faces don't look overly dark
      let bestSky = localSky;
      let bestBlk = localBlk;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0, depth, 0, 1, 0, 1,
        frontTex, TextureId.PISTON_BOTTOM, TextureId.PISTON_SIDE,
        bestSky, bestBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // PISTON_HEAD (6-dir 0.25 pusher plate + connecting center shaft rod)
    // -----------------------------------------------------------------------
    case 'piston_head': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const sticky = (meta & 0x08) !== 0;
      const frontTex = sticky ? TextureId.PISTON_TOP_STICKY : TextureId.PISTON_TOP;

      // Front pusher plate (0.25 thick at the far facing edge)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.75, 1.0, 0, 1, 0, 1,
        frontTex, TextureId.PISTON_TOP, TextureId.PISTON_SIDE,
        localSky, localBlk, 0.96,
      );

      // Center shaft rod extending -0.25 back into the recessed piston base (seamless joint)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        -0.25, 0.75, 6 / 16, 10 / 16, 6 / 16, 10 / 16,
        TextureId.PISTON_SIDE, TextureId.PISTON_SIDE, TextureId.PISTON_SIDE,
        localSky, localBlk, 0.92,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // IRON_DOOR & OAK_DOOR (thin hinged leaf, rotated 90° when open)
    // -----------------------------------------------------------------------
    case 'door': {
      const facing = meta & 3;
      const open = (meta & 0x04) !== 0;
      const isUpper = (meta & 0x08) !== 0;
      const tex = isUpper ? def.textures.top : def.textures.bottom;
      const effFacing = open ? (facing + 1) & 3 : facing;

      emitHorizBox(
        builder, lx, ly, lz, effFacing,
        0, 0, 13 / 16, 1, 1, 1,
        tex, tex, tex,
        localSky, localBlk, 0.96,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // IRON_TRAPDOOR (horizontal bottom/top hatch, flips vertical when open)
    // -----------------------------------------------------------------------
    case 'trapdoor': {
      const facing = meta & 3;
      const open = (meta & 0x04) !== 0;
      const isTop = (meta & 0x08) !== 0;
      const tex = TextureId.IRON_TRAPDOOR;

      if (!open) {
        const y0 = isTop ? 13 / 16 : 0;
        const y1 = isTop ? 1.0 : 3 / 16;
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          tex, tex, tex,
          localSky, localBlk, 0.95,
        );
      } else {
        // Flipped upright against the hinge wall
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0, 0, 13 / 16, 1, 1, 1,
          tex, tex, tex,
          localSky, localBlk, 0.95,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // HOPPER (hollow cast-iron funnel bowl + narrowed belly + directional spout)
    // -----------------------------------------------------------------------
    case 'hopper': {
      const outDir = meta & 7; // 5=Down, 0=N, 1=E, 2=S, 3=W
      const topTex = TextureId.HOPPER_TOP;
      const sideTex = TextureId.HOPPER_SIDE;
      const insideTex = TextureId.HOPPER_INSIDE;

      // 1. Hollow upper basin: 4 rim walls (y = 10/16..1.0, thickness 2/16) + recessed floor
      builder.emitBox(lx, ly + 10 / 16, lz, lx + 1, ly + 1, lz + 2 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx, ly + 10 / 16, lz + 14 / 16, lx + 1, ly + 1, lz + 1, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx, ly + 10 / 16, lz + 2 / 16, lx + 2 / 16, ly + 1, lz + 14 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx + 14 / 16, ly + 10 / 16, lz + 2 / 16, lx + 1, ly + 1, lz + 14 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      // Recessed interior basin floor
      builder.emitBox(
        lx + 2 / 16, ly + 10 / 16, lz + 2 / 16,
        lx + 14 / 16, ly + 11.5 / 16, lz + 14 / 16,
        insideTex, sideTex, sideTex,
        localSky, localBlk, 0.85,
      );

      // 2. Narrowed middle hopper chamber (y = 4/16..10/16)
      builder.emitBox(
        lx + 4 / 16, ly + 4 / 16, lz + 4 / 16,
        lx + 12 / 16, ly + 10 / 16, lz + 12 / 16,
        sideTex, sideTex, sideTex,
        localSky, localBlk, 0.9,
      );

      // 3. Directional output spout (5=Down, 0=N, 1=E, 2=S, 3=W)
      if (outDir === 0) {
        builder.emitBox(lx + 6 / 16, ly + 4 / 16, lz, lx + 10 / 16, ly + 8 / 16, lz + 4 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 1) {
        builder.emitBox(lx + 12 / 16, ly + 4 / 16, lz + 6 / 16, lx + 1, ly + 8 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 2) {
        builder.emitBox(lx + 6 / 16, ly + 4 / 16, lz + 12 / 16, lx + 10 / 16, ly + 8 / 16, lz + 1, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 3) {
        builder.emitBox(lx, ly + 4 / 16, lz + 6 / 16, lx + 4 / 16, ly + 8 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else {
        // Default: pointing Down (outDir === 5)
        builder.emitBox(lx + 6 / 16, ly, lz + 6 / 16, lx + 10 / 16, ly + 4 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Non-opaque cutout cubes: OAK_LEAVES & GLASS
    // -----------------------------------------------------------------------
    case 'cube': {
      const cullSame = blockId === BlockId.GLASS;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nlx = lx + face.nx;
        const nly = ly + face.ny;
        const nlz = lz + face.nz;
        const nBlock = ctx.getLocalBlock(nlx, nly, nlz);

        if (fastIsOpaque(nBlock) !== 0) continue;
        if (cullSame && nBlock === blockId) continue;

        const tex = getBlockFaceTexture(def, face.faceName);
        const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
        const skyNorm = Math.max(localSky, ((nLight >> 4) & 0x0f) / 15);
        const blkNorm = Math.max(localBlk, (nLight & 0x0f) / 15);
        const ao = blockId === BlockId.OAK_LEAVES ? (nBlock === BlockId.OAK_LEAVES ? 0.82 : 0.96) : 1.0;

        emitUnitFace(builder, lx, ly, lz, face, tex, skyNorm, blkNorm, ao);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Forward-compatible Phase 3 Copper & Caves shapes
    // -----------------------------------------------------------------------
    case 'cross': {
      const tex = def.textures.side;
      const blk = Math.max(localBlk, def.lightEmission / 15);
      const m = 0.15;
      let b = builder.pushVertex(lx + m, ly, lz + m, 0, 1, 0, 0, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly, lz + 1 - m, 0, 1, 0, 1, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly + 1, lz + 1 - m, 0, 1, 0, 1, 1, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly + 1, lz + m, 0, 1, 0, 0, 1, tex, localSky, blk, 0.95);
      builder.pushQuadIndices(b, false);

      b = builder.pushVertex(lx + 1 - m, ly, lz + m, 0, 1, 0, 0, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly, lz + 1 - m, 0, 1, 0, 1, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly + 1, lz + 1 - m, 0, 1, 0, 1, 1, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly + 1, lz + m, 0, 1, 0, 0, 1, tex, localSky, blk, 0.95);
      builder.pushQuadIndices(b, false);
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Cut Copper Slabs: meta & 3 -> 0=bottom, 1=top, 2=double
    // -----------------------------------------------------------------------
    case 'slab': {
      const slabType = meta & 3;
      const y0 = slabType === 1 ? 0.5 : 0.0;
      const y1 = slabType === 0 ? 0.5 : 1.0;

      // Sample brightest open neighbor light so lightFilter=1 slabs match adjacent full Cut Copper
      let bestSky = localSky;
      let bestBlk = Math.max(localBlk, def.lightEmission / 15);
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      // Cull faces flush against fully opaque neighbors to keep large copper roofs/stairs lean
      let skipMask = 0;
      if (fastIsOpaque(ctx.getLocalBlock(lx + 1, ly, lz)) !== 0) skipMask |= 1;
      if (fastIsOpaque(ctx.getLocalBlock(lx - 1, ly, lz)) !== 0) skipMask |= 2;
      if (y1 >= 1.0 && fastIsOpaque(ctx.getLocalBlock(lx, ly + 1, lz)) !== 0) skipMask |= 4;
      if (y0 <= 0.0 && fastIsOpaque(ctx.getLocalBlock(lx, ly - 1, lz)) !== 0) skipMask |= 8;
      if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz + 1)) !== 0) skipMask |= 16;
      if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz - 1)) !== 0) skipMask |= 32;

      if (slabType === 2) {
        // Double slab: complete full-height block with full 0..1 UVs on all faces
        builder.emitBox(
          lx, ly, lz,
          lx + 1, ly + 1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, 0, 1, 1,
          0, 0, ly, 1, 1, 1, -1, skipMask,
        );
      } else {
        // Half slab: emit 4 sides with matching half-height V range [y0..y1] (no vertical squash)
        // and emit top/bottom caps with full 0..1 × 0..1 Art Deco lozenge UVs.
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, y0, 1, y1,
          0, 0, ly + y0, 1, 1, 1, -1, skipMask | 4 | 8,
        );
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, 0, 1, 1,
          0, 0, ly + y0, 1, 1, 1, -1, skipMask | 1 | 2 | 16 | 32,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Cut Copper Stairs: facing = meta & 3 (ascend dir), upsideDown = meta & 4
    // Composed from 2 strictly disjoint halves (full-height ascending half +
    // half-height step omitting its interior seam face -> zero Z-fighting!).
    // -----------------------------------------------------------------------
    case 'stair': {
      const facing = meta & 3; // 0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X)
      const upsideDown = (meta & 0x04) !== 0;

      let bestSky = localSky;
      let bestBlk = Math.max(localBlk, def.lightEmission / 15);
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      // World face bit for the interior seam on Box B (canonical -Z face rotated by facing)
      // facing 0(N)->-Z(32), 1(E)->+X(1), 2(S)->+Z(16), 3(W)->-X(2)
      const seamSkipBit = facing === 0 ? 32 : facing === 1 ? 1 : facing === 2 ? 16 : 2;

      // Half A: full-height ascending back half (canonical rz in [0.0, 0.5], y in [0.0, 1.0])
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, 0, 0, 1, 1, 0.5,
        def.textures.top, def.textures.bottom, def.textures.side,
        bestSky, bestBlk, 0.96,
        0, 0, 1, 1,
        1, 1, 1, 0,
      );

      // Half B: lower step (upright: y in [0.0, 0.5]) or upper overhang (upsideDown: y in [0.5, 1.0])
      // Omits interior seam face touching Half A so DoubleSide customMaterial has zero Z-fighting!
      const stepY0 = upsideDown ? 0.5 : 0.0;
      const stepY1 = upsideDown ? 1.0 : 0.5;
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, stepY0, 0.5, 1, stepY1, 1,
        def.textures.top, def.textures.bottom, def.textures.side,
        bestSky, bestBlk, 0.95,
        0, stepY0, 1, stepY1,
        1, 1, 1, seamSkipBit,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Lightning Rod — Original 6-Dir Twin-Coil Brass Induction Spire
    // meta & 7 = 6-dir facing (4=Up floor default); meta & 0x08 = energized (light 12!)
    // -----------------------------------------------------------------------
    case 'rod': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const energized = (meta & 0x08) !== 0;
      const tex = energized ? TextureId.LIGHTNING_ROD_ACTIVE : TextureId.LIGHTNING_ROD_IDLE;
      const blk = energized ? 1.0 : Math.max(localBlk, def.lightEmission / 15);
      const ao = energized ? 1.0 : 0.96;
      const r = energized ? 0.85 : 1.0;
      const g = energized ? 0.98 : 1.0;
      const b = 1.0;

      // 1. Flanged mounting base (w: 0.00..0.14, width 0.42)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.0, 0.14, 0.29, 0.71, 0.29, 0.71,
        tex, tex, tex, localSky, blk, ao,
        0, 0, 1, 0.18, r, g, b,
      );

      // 2. Central tapered spire shaft (w: 0.13..0.79 embedded 0.01 into base/cap -> zero Z-fighting, width 0.18)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.13, 0.79, 0.41, 0.59, 0.41, 0.59,
        tex, tex, tex, localSky, blk, ao,
        0.35, 0.14, 0.65, 0.78, r, g, b,
      );

      // 3. Lower brass induction coil ring (w: 0.34..0.44, width 0.34)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.34, 0.44, 0.33, 0.67, 0.33, 0.67,
        tex, tex, tex, localSky, blk, ao,
        0.15, 0.34, 0.85, 0.46, r, g, b,
      );

      // 4. Upper brass induction coil ring (w: 0.56..0.66, width 0.34)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.56, 0.66, 0.33, 0.67, 0.33, 0.67,
        tex, tex, tex, localSky, blk, ao,
        0.15, 0.56, 0.85, 0.68, r, g, b,
      );

      // 5. Faceted discharge finial cap (w: 0.78..1.00, width 0.30)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.78, 1.0, 0.35, 0.65, 0.35, 0.65,
        tex, tex, tex, localSky, blk, ao,
        0.2, 0.78, 0.8, 1.0, r, g, b,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Amethyst Crystals — 6-Dir Multi-Spire 3D Hexagonal Clusters
    // meta & 7 = 6-dir outward growth normal (0=N, 1=E, 2=S, 3=W, 4=Up, 5=Down)
    // -----------------------------------------------------------------------
    case 'crystal': {
      const dir6 = (meta & 7) <= 5 ? (meta & 7) : 4;
      const frame = DIR6_FRAMES[dir6];
      const tex = TextureId.AMETHYST_CRYSTAL;
      const emit = getBlockLightEmission(blockId, meta);
      const blk = Math.max(localBlk, Math.min(0.84, emit / 15 + 0.34));
      const tipBlk = Math.max(localBlk, Math.min(0.96, emit / 15 + 0.52));

      // Proportional multi-spire 3D hexagonal crystal layout per growth stage
      let spires: readonly CrystalSpireSpec[];
      if (blockId === BlockId.SMALL_AMETHYST_BUD) {
        // Small bud (h = 0.26): central spire + 2 compact flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.26, radius: 0.105, tiltU: 0.04, tiltV: -0.02, rot: 0.20 },
          { offU: 0.11, offV: 0.06, height: 0.18, radius: 0.072, tiltU: 0.28, tiltV: 0.16, rot: 0.85 },
          { offU: -0.10, offV: -0.07, height: 0.16, radius: 0.068, tiltU: -0.26, tiltV: -0.20, rot: 1.40 },
        ];
      } else if (blockId === BlockId.MEDIUM_AMETHYST_BUD) {
        // Medium bud (h = 0.44): central spire + 3 angled flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.44, radius: 0.125, tiltU: 0.03, tiltV: -0.03, rot: 0.15 },
          { offU: 0.12, offV: 0.07, height: 0.31, radius: 0.088, tiltU: 0.28, tiltV: 0.15, rot: 0.65 },
          { offU: -0.12, offV: 0.08, height: 0.27, radius: 0.082, tiltU: -0.27, tiltV: 0.20, rot: 1.25 },
          { offU: 0.02, offV: -0.13, height: 0.24, radius: 0.078, tiltU: 0.06, tiltV: -0.30, rot: 0.95 },
        ];
      } else if (blockId === BlockId.LARGE_AMETHYST_BUD) {
        // Large bud (h = 0.64): central spire + 4 prominent flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.64, radius: 0.145, tiltU: 0.03, tiltV: -0.02, rot: 0.10 },
          { offU: 0.13, offV: 0.09, height: 0.45, radius: 0.098, tiltU: 0.26, tiltV: 0.18, rot: 0.55 },
          { offU: -0.13, offV: 0.09, height: 0.40, radius: 0.092, tiltU: -0.26, tiltV: 0.19, rot: 1.10 },
          { offU: -0.11, offV: -0.12, height: 0.36, radius: 0.088, tiltU: -0.24, tiltV: -0.25, rot: 0.40 },
          { offU: 0.12, offV: -0.11, height: 0.32, radius: 0.084, tiltU: 0.25, tiltV: -0.24, rot: 0.85 },
        ];
      } else {
        // Full Amethyst Cluster (h = 0.86): grand central hexagonal spire + 4 tall flanking shards + 2 basal spurs
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.86, radius: 0.165, tiltU: 0.03, tiltV: -0.02, rot: 0.12 },
          { offU: 0.13, offV: 0.10, height: 0.60, radius: 0.108, tiltU: 0.25, tiltV: 0.18, rot: 0.50 },
          { offU: -0.13, offV: 0.10, height: 0.54, radius: 0.102, tiltU: -0.25, tiltV: 0.19, rot: 1.05 },
          { offU: -0.12, offV: -0.12, height: 0.48, radius: 0.096, tiltU: -0.24, tiltV: -0.24, rot: 0.35 },
          { offU: 0.12, offV: -0.11, height: 0.42, radius: 0.092, tiltU: 0.24, tiltV: -0.23, rot: 0.80 },
          { offU: 0.00, offV: 0.17, height: 0.28, radius: 0.072, tiltU: 0.04, tiltV: 0.34, rot: 0.25 },
          { offU: -0.17, offV: -0.01, height: 0.24, radius: 0.068, tiltU: -0.34, tiltV: -0.05, rot: 0.70 },
        ];
      }

      for (let i = 0; i < spires.length; i++) {
        emitCrystalSpire(builder, lx, ly, lz, frame, spires[i], tex, localSky, blk, tipBlk, 0.96);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Cave Vines (Glow Berries) — Double-Sided Crossed Hanging Curtains
    // meta & 1 = berried (CAVE_VINES_LIT, light 14, warm golden highlight)
    // meta & 2 = tip segment
    // -----------------------------------------------------------------------
    case 'vine': {
      const berried = (meta & 1) !== 0;
      const tex = berried ? TextureId.CAVE_VINES_LIT : TextureId.CAVE_VINES;
      const emit = getBlockLightEmission(blockId, meta);
      const blk = Math.max(localBlk, emit / 15);
      const ao = berried ? 1.0 : 0.94;

      // Warm golden highlight when berried, fresh cave-moss tint when unberried
      const r = berried ? 1.0 : 0.92;
      const g = berried ? 0.94 : 0.98;
      const b = berried ? 0.78 : 0.90;

      const m = 0.14;
      const xA = lx + m;
      const xB = lx + 1 - m;
      const zA = lz + m;
      const zB = lz + 1 - m;
      const y0 = ly;
      const y1 = ly + 1;
      const eps = 0.002; // Tiny separation between front & back sheets avoids Z-fighting on DoubleSide

      // Diagonal curtain 1: (xA, zA) -> (xB, zB), normal (-1/√2, 0, +1/√2) and opposite
      emitFacetQuad(
        builder,
        [xA - eps, y0, zA + eps], [xB - eps, y0, zB + eps],
        [xB - eps, y1, zB + eps], [xA - eps, y1, zA + eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      emitFacetQuad(
        builder,
        [xB + eps, y0, zB - eps], [xA + eps, y0, zA - eps],
        [xA + eps, y1, zA - eps], [xB + eps, y1, zB - eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );

      // Diagonal curtain 2: (xB, zA) -> (xA, zB), normal (-1/√2, 0, -1/√2) and opposite
      emitFacetQuad(
        builder,
        [xB - eps, y0, zA - eps], [xA - eps, y0, zB - eps],
        [xA - eps, y1, zB - eps], [xB - eps, y1, zA - eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      emitFacetQuad(
        builder,
        [xA + eps, y0, zB + eps], [xB + eps, y0, zA + eps],
        [xB + eps, y1, zA + eps], [xA + eps, y1, zB + eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Pointed Dripstone — Tapered Multi-Tier 3D Stalactites & Stalagmites
    // meta & 1 = direction (0=hanging down stalactite, 1=rising up stalagmite)
    // (meta >> 1) & 7 = thickness (0=tip, 1=frustum, 2=middle, 3=base, 4=tip_merge)
    // -----------------------------------------------------------------------
    case 'dripstone': {
      const isUp = (meta & 1) !== 0;
      const thickness = (meta >> 1) & 7;
      const tex = TextureId.POINTED_DRIPSTONE;
      const cx = lx + 0.5;
      const cz = lz + 0.5;
      const sides = 6;
      const angleOff = Math.PI / 6;

      // Sample brightest adjacent light so karst spikes inside caves catch nearby glow naturally
      let bestSky = localSky;
      let bestBlk = localBlk;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      if (thickness === 4) {
        // 4 (tip_merge): pinched hourglass meeting tip (diameter 0.26 -> 0.14 -> 0.26)
        emitTaperedPrism(
          builder, cx, cz, ly + 0.0, 0.13, ly + 0.50, 0.07,
          sides, angleOff, tex, 0.0, 0.5, bestSky, bestBlk, 0.94,
          true, false, 0.98, 0.96, 0.92,
        );
        emitTaperedPrism(
          builder, cx, cz, ly + 0.50, 0.07, ly + 1.0, 0.13,
          sides, angleOff, tex, 0.5, 1.0, bestSky, bestBlk, 0.94,
          false, true, 0.98, 0.96, 0.92,
        );
      } else if (thickness === 0) {
        // 0 (tip): sharp slender 2-tier spire (diameter 0.22 -> 0.13 -> 0.08 + crisp point)
        if (isUp) {
          emitTaperedPrism(
            builder, cx, cz, ly + 0.0, 0.11, ly + 0.54, 0.065,
            sides, angleOff, tex, 0.0, 0.54, bestSky, bestBlk, 0.95,
            true, false, 0.98, 0.96, 0.92,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.54, 0.065, ly + 0.92, 0.04,
            sides, angleOff, tex, 0.54, 0.92, bestSky, bestBlk, 0.97,
            false, false, 1.0, 0.98, 0.95,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.92, 0.04, ly + 1.0, 0.0,
            sides, angleOff, tex, 0.92, 1.0, bestSky, bestBlk, 0.99,
            false, false, 1.0, 0.99, 0.96,
          );
        } else {
          // Hanging stalactite pointing down (anchor at ly + 1.0, sharp point at ly + 0.0)
          emitTaperedPrism(
            builder, cx, cz, ly + 0.46, 0.065, ly + 1.0, 0.11,
            sides, angleOff, tex, 0.46, 1.0, bestSky, bestBlk, 0.95,
            false, true, 0.98, 0.96, 0.92,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.08, 0.04, ly + 0.46, 0.065,
            sides, angleOff, tex, 0.08, 0.46, bestSky, bestBlk, 0.97,
            false, false, 1.0, 0.98, 0.95,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.0, 0.0, ly + 0.08, 0.04,
            sides, angleOff, tex, 0.0, 0.08, bestSky, bestBlk, 0.99,
            false, false, 1.0, 0.99, 0.96,
          );
        }
      } else {
        // Tapered column segments:
        // 1 (frustum): 0.42 -> 0.22 | 2 (middle): 0.60 -> 0.42 | 3 (base): 0.82 -> 0.60
        let rAnchor: number;
        let rFar: number;
        if (thickness === 1) {
          rAnchor = 0.21;
          rFar = 0.11;
        } else if (thickness === 2) {
          rAnchor = 0.30;
          rFar = 0.21;
        } else {
          rAnchor = 0.41;
          rFar = 0.30;
        }
        const rBot = isUp ? rAnchor : rFar;
        const rTop = isUp ? rFar : rAnchor;
        emitTaperedPrism(
          builder, cx, cz, ly + 0.0, rBot, ly + 1.0, rTop,
          sides, angleOff, tex, 0.0, 1.0, bestSky, bestBlk, 0.94,
          true, true, 0.98, 0.95, 0.91,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Candles — 1–4 Artisanal Wax Cylinders + Glowing Golden Flame Beads
    // meta & 3 = count - 1 (0..3 -> 1..4 candles)
    // meta & 4 = lit flag (emits 3/6/9/12 block light + bright golden flames!)
    // -----------------------------------------------------------------------
    case 'candle': {
      const countIdx = meta & 3;
      const lit = (meta & 4) !== 0;
      const emit = getBlockLightEmission(blockId, meta);
      const waxTex = def.textures.side;
      const waxBlk = lit ? Math.max(localBlk, Math.min(0.92, emit / 15 + 0.14)) : localBlk;
      const waxAo = lit ? 0.98 : 0.94;
      const layout = CANDLE_CLUSTERS[countIdx];

      for (let i = 0; i < layout.length; i++) {
        const [ox, oz, h] = layout[i];
        const cx = lx + ox;
        const cz = lz + oz;

        // 1. Slender 8-sided artisanal dipped wax cylinder (slight upward taper 0.068 -> 0.064)
        emitTaperedPrism(
          builder, cx, cz, ly, 0.068, ly + h, 0.064,
          8, Math.PI / 8, waxTex, 0.0, 0.92, localSky, waxBlk, waxAo,
          true, true, 1.0, 1.0, 1.0,
        );

        // 2. Woven charcoal candle wick rising from center top of wax cylinder
        const wickHalf = 0.011;
        builder.emitBox(
          cx - wickHalf, ly + h - 0.005, cz - wickHalf,
          cx + wickHalf, ly + h + 0.055, cz + wickHalf,
          waxTex, waxTex, waxTex,
          localSky, lit ? 0.85 : localBlk, 0.9,
          0.45, 0.85, 0.55, 0.98,
          0, 0, ly + h,
          0.18, 0.14, 0.12,
        );

        // 3. Glowing golden teardrop flame bead atop the wick when lit (full block light!)
        if (lit) {
          const flameBaseY = ly + h + 0.048;
          const flameMidY = ly + h + 0.080;
          const flameTipY = ly + h + 0.148;
          // Lower flame bulb (0.008 -> 0.032) + upper pointed flame tongue (0.032 -> 0)
          emitTaperedPrism(
            builder, cx, cz, flameBaseY, 0.008, flameMidY, 0.032,
            6, 0, TextureId.CANDLE_WAX, 0.2, 0.6, localSky, 1.0, 1.0,
            true, false, 1.0, 0.92, 0.55,
          );
          emitTaperedPrism(
            builder, cx, cz, flameMidY, 0.032, flameTipY, 0.0,
            6, 0, TextureId.CANDLE_WAX, 0.6, 0.95, localSky, 1.0, 1.0,
            false, false, 1.0, 0.92, 0.55,
          );
        }
      }
      return;
    }

    case 'liquid': {
      emitLiquidBlock(
        builder,
        ctx.getLocalBlock,
        ctx.getLocalLightByte,
        lx,
        ly,
        lz,
        blockId,
        meta,
        def,
        false,
      );
      return;
    }

    default: {
      const registeredShape = customShapeBuilders.get(def.shape);
      if (registeredShape) {
        registeredShape(ctx, lx, ly, lz, blockId, meta, def);
        return;
      }
      const blk = Math.max(localBlk, getBlockLightEmission(blockId, meta) / 15);
      builder.emitBox(
        lx, ly, lz,
        lx + 1, ly + 1, lz + 1,
        def.textures.top, def.textures.bottom, def.textures.side,
        localSky, blk, 0.95,
      );
      return;
    }
  }
}

/** Emits a single 1×1 unit cube face for custom cutout or translucent cubes (OAK_LEAVES, GLASS, SLIME_BLOCK, ICE, etc.). */
export function emitUnitFace(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  face: FaceConfig,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const d0 = face.dAxis === 0 ? lx : face.dAxis === 1 ? ly : lz;
  const u0 = face.uAxis === 0 ? lx : face.uAxis === 1 ? ly : lz;
  const v0 = face.vAxis === 0 ? lx : face.vAxis === 1 ? ly : lz;
  const planeD = d0 + (face.dir > 0 ? 1 : 0);

  const pos00 = [0, 0, 0];
  pos00[face.dAxis] = planeD; pos00[face.uAxis] = u0;     pos00[face.vAxis] = v0;
  const pos10 = [0, 0, 0];
  pos10[face.dAxis] = planeD; pos10[face.uAxis] = u0 + 1; pos10[face.vAxis] = v0;
  const pos11 = [0, 0, 0];
  pos11[face.dAxis] = planeD; pos11[face.uAxis] = u0 + 1; pos11[face.vAxis] = v0 + 1;
  const pos01 = [0, 0, 0];
  pos01[face.dAxis] = planeD; pos01[face.uAxis] = u0;     pos01[face.vAxis] = v0 + 1;

  const uA = face.flipU ? 1 : 0;
  const uB = face.flipU ? 0 : 1;

  let base: number;
  if (!face.flipWinding) {
    base = builder.pushVertex(pos00[0], pos00[1], pos00[2], face.nx, face.ny, face.nz, uA, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos10[0], pos10[1], pos10[2], face.nx, face.ny, face.nz, uB, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos11[0], pos11[1], pos11[2], face.nx, face.ny, face.nz, uB, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos01[0], pos01[1], pos01[2], face.nx, face.ny, face.nz, uA, 1, tex, skyNorm, blkNorm, ao, r, g, b);
  } else {
    base = builder.pushVertex(pos00[0], pos00[1], pos00[2], face.nx, face.ny, face.nz, uA, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos01[0], pos01[1], pos01[2], face.nx, face.ny, face.nz, uA, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos11[0], pos11[1], pos11[2], face.nx, face.ny, face.nz, uB, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos10[0], pos10[1], pos10[2], face.nx, face.ny, face.nz, uB, 0, tex, skyNorm, blkNorm, ao, r, g, b);
  }
  builder.pushQuadIndices(base, false);
}

/**
 * Emits a translucent cube with a suspended inner gel/amber core (used by `SLIME_BLOCK`
 * and reusable directly by Wave 2 `HONEY_BLOCK`).
 */
export function emitTranslucentCoreBlock(
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  tex: number,
  coreR = 0.86,
  coreG = 1.0,
  coreB = 0.86,
  coreInset = 0.2,
): void {
  const { builder } = ctx;
  const selfLight = ctx.getLocalLightByte(lx, ly, lz);
  const selfSky = ((selfLight >> 4) & 0x0f) / 15;
  const selfBlk = (selfLight & 0x0f) / 15;

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const nlx = lx + face.nx;
    const nly = ly + face.ny;
    const nlz = lz + face.nz;
    const nBlock = ctx.getLocalBlock(nlx, nly, nlz);
    if (nBlock === blockId || fastIsOpaque(nBlock) !== 0) continue;

    const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
    const sky = Math.max(selfSky, ((nLight >> 4) & 0x0f) / 15);
    const blk = Math.max(selfBlk, (nLight & 0x0f) / 15);
    emitUnitFace(builder, lx, ly, lz, face, tex, sky, blk, 0.98);
  }

  const maxC = 1 - coreInset;
  builder.emitBox(
    lx + coreInset, ly + coreInset, lz + coreInset,
    lx + maxC, ly + maxC, lz + maxC,
    tex, tex, tex,
    Math.max(selfSky, 0.45), Math.max(selfBlk, 0.15), 1.0,
    coreInset, coreInset, maxC, maxC,
    0, 0, ly + coreInset,
    coreR, coreG, coreB,
  );
}

/**
 * Emits a general translucent unit cube (e.g., `ICE`, `TINTED_GLASS`, stained glass),
 * culling internal faces shared with identical or opaque neighbors.
 */
export function emitTranslucentCube(
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  def: BlockDef,
  cullSame = true,
): void {
  const { builder } = ctx;
  const selfLight = ctx.getLocalLightByte(lx, ly, lz);
  const selfSky = ((selfLight >> 4) & 0x0f) / 15;
  const selfBlk = Math.max((selfLight & 0x0f) / 15, def.lightEmission / 15);

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const nlx = lx + face.nx;
    const nly = ly + face.ny;
    const nlz = lz + face.nz;
    const nBlock = ctx.getLocalBlock(nlx, nly, nlz);
    if (fastIsOpaque(nBlock) !== 0) continue;
    if (cullSame && nBlock === blockId) continue;

    const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
    const sky = Math.max(selfSky, ((nLight >> 4) & 0x0f) / 15);
    const blk = Math.max(selfBlk, (nLight & 0x0f) / 15);
    const tex = getBlockFaceTexture(def, face.faceName);
    emitUnitFace(builder, lx, ly, lz, face, tex, sky, blk, 0.96);
  }
}

/**
 * Emits a liquid voxel (`WATER` source/flowing/falling or opaque emissive `LAVA`).
 * - `meta === 0`: full source block (`0.875` top surface when uncovered, `1.0` when same liquid is above)
 * - `(meta & 8) !== 0`: falling fluid column (`1.0` full height)
 * - `level = meta & 7` in `1..7`: stepped flowing level (`(8 - level) / 9`)
 * Pass `skipTopFace = true` when the caller greedily merges flat source top surfaces separately.
 */
export function emitLiquidBlock(
  builder: MeshBuilder,
  getLocalBlock: (lx: number, ly: number, lz: number) => number,
  getLocalLightByte: (lx: number, ly: number, lz: number) => number,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
  skipTopFace = false,
): void {
  const topTex = def.textures.top;
  const sideTex = def.textures.side;
  const botTex = def.textures.bottom;

  const aboveId = getLocalBlock(lx, ly + 1, lz);
  const topIsSame = aboveId === blockId;
  const falling = (meta & 8) !== 0;
  const level = meta & 7;
  const fillHeight = topIsSame || falling ? 1.0 : level === 0 ? 0.875 : Math.max(0.125, (8 - level) / 9);
  const yTop = ly + fillHeight;

  const selfLight = getLocalLightByte(lx, ly, lz);
  const sky = ((selfLight >> 4) & 0x0f) / 15;
  const emitNorm = getBlockLightEmission(blockId, meta) / 15;
  const blk = Math.max((selfLight & 0x0f) / 15, emitNorm);

  // Top face (+Y): emitted here unless caller greedy-merges flat source water tops
  if (!skipTopFace && !topIsSame && (fillHeight < 0.999 || fastIsOpaque(aboveId) === 0)) {
    const aboveLight = getLocalLightByte(lx, ly + 1, lz);
    const bestSky = Math.max(sky, ((aboveLight >> 4) & 0x0f) / 15);
    const bestBlk = Math.max(blk, (aboveLight & 0x0f) / 15);
    const b = builder.pushVertex(lx, yTop, lz, 0, 1, 0, 0, 0, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx, yTop, lz + 1, 0, 1, 0, 0, 1, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx + 1, yTop, lz + 1, 0, 1, 0, 1, 1, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx + 1, yTop, lz, 0, 1, 0, 1, 0, topTex, bestSky, bestBlk, 1.0);
    builder.pushQuadIndices(b, false);
  }

  // Bottom face (-Y): cull against adjacent same liquid or opaque block
  const belowId = getLocalBlock(lx, ly - 1, lz);
  if (belowId !== blockId && fastIsOpaque(belowId) === 0) {
    const b = builder.pushVertex(lx, ly, lz, 0, -1, 0, 0, 0, botTex, sky, blk, 0.92);
    builder.pushVertex(lx + 1, ly, lz, 0, -1, 0, 1, 0, botTex, sky, blk, 0.92);
    builder.pushVertex(lx + 1, ly, lz + 1, 0, -1, 0, 1, 1, botTex, sky, blk, 0.92);
    builder.pushVertex(lx, ly, lz + 1, 0, -1, 0, 0, 1, botTex, sky, blk, 0.92);
    builder.pushQuadIndices(b, false);
  }

  // Side faces (+X, -X, +Z, -Z): culled against adjacent same liquid or opaque blocks
  const hUV = yTop - ly;

  const nPX = getLocalBlock(lx + 1, ly, lz);
  if (nPX !== blockId && fastIsOpaque(nPX) === 0) {
    const b = builder.pushVertex(lx + 1, ly, lz, 1, 0, 0, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz, 1, 0, 0, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz + 1, 1, 0, 0, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz + 1, 1, 0, 0, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nNX = getLocalBlock(lx - 1, ly, lz);
  if (nNX !== blockId && fastIsOpaque(nNX) === 0) {
    const b = builder.pushVertex(lx, ly, lz, -1, 0, 0, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, ly, lz + 1, -1, 0, 0, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz + 1, -1, 0, 0, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz, -1, 0, 0, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nPZ = getLocalBlock(lx, ly, lz + 1);
  if (nPZ !== blockId && fastIsOpaque(nPZ) === 0) {
    const b = builder.pushVertex(lx, ly, lz + 1, 0, 0, 1, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz + 1, 0, 0, 1, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz + 1, 0, 0, 1, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz + 1, 0, 0, 1, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nNZ = getLocalBlock(lx, ly, lz - 1);
  if (nNZ !== blockId && fastIsOpaque(nNZ) === 0) {
    const b = builder.pushVertex(lx, ly, lz, 0, 0, -1, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz, 0, 0, -1, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz, 0, 0, -1, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz, 0, 0, -1, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }
}

/**
 * Pass 1: 6-Face Greedy Mesher for all opaque cube blocks in the SubChunk.
 *
 * For each cardinal face direction and each slice `d in 0..15`:
 * 1. Build a 16×16 face mask storing `(texLayer, ao0..3)` in `scratchMaskA` and
 *    `(sky0..3, blk0..3)` in `scratchMaskB` for every visible exposed face.
 * 2. Sweep the mask greedily into maximal `W × H` rectangles where all cells share
 *    identical mask keys AND merging along an axis preserves exact linear vertex
 *    interpolation (no stretched corner gradients).
 * 3. Emit tiled UVs `(0..W, 0..H)`, white `aColor` `[1,1,1]`, and apply the AO diagonal flip rule!
 */
function buildOpaquePass(builder: MeshBuilder, sub: SubChunk): void {
  const axisStride = [1, PAD_SLICE, PAD_DIM] as const;
  const sMeta = sub.meta;

  const p00 = [0, 0, 0];
  const p10 = [0, 0, 0];
  const p11 = [0, 0, 0];
  const p01 = [0, 0, 0];
  const loc = [0, 0, 0];

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const dAxis = face.dAxis;
    const uAxis = face.uAxis;
    const vAxis = face.vAxis;
    const dStride = axisStride[dAxis];
    const uStride = axisStride[uAxis];
    const vStride = axisStride[vAxis];
    const frontOffset = face.dir * dStride;

    const basePadOrigin = PAD_SLICE + PAD_DIM + 1; // padIdx(0, 0, 0)

    for (let d = 0; d < SUBCHUNK_SIZE; d++) {
      const dBase = basePadOrigin + d * dStride;
      loc[dAxis] = d;
      let anyVisible = false;

      // 1. Populate 16×16 slice mask for this depth slice
      for (let v = 0; v < SUBCHUNK_SIZE; v++) {
        const vBase = dBase + v * vStride;
        loc[vAxis] = v;
        const rowOff = v << 4;
        for (let u = 0; u < SUBCHUNK_SIZE; u++) {
          const cellIdx = vBase + u * uStride;
          const blockId = scratchBlocks18[cellIdx];

          if (blockId === 0) {
            scratchMaskA[rowOff | u] = 0;
            continue;
          }

          let tex: number;
          let emit: number;
          let uvRot = 0;
          if (blockId < LUT_SIZE) {
            if (lutOpaqueCube[blockId] === 0) {
              scratchMaskA[rowOff | u] = 0;
              continue;
            }
            const frontIdx = cellIdx + frontOffset;
            if (fastIsOpaque(scratchBlocks18[frontIdx]) !== 0) {
              scratchMaskA[rowOff | u] = 0;
              continue;
            }
            if (lutDynamicOpaque[blockId] !== 0) {
              loc[uAxis] = u;
              const meta = sMeta[subIndex(loc[0], loc[1], loc[2])];
              const resolved = resolveDirectionalOpaqueFace(blockId, meta, f);
              tex = resolved.tex;
              emit = resolved.emit;
              uvRot = resolved.uvRot;
            } else {
              tex = lutFaceTex[blockId * 6 + f];
              emit = lutEmit[blockId];
            }
          } else {
            const def = getBlockDef(blockId);
            if (!def.opaque || def.shape !== 'cube') {
              scratchMaskA[rowOff | u] = 0;
              continue;
            }
            const frontIdx = cellIdx + frontOffset;
            if (fastIsOpaque(scratchBlocks18[frontIdx]) !== 0) {
              scratchMaskA[rowOff | u] = 0;
              continue;
            }
            if (dynamicOpaqueResolvers.has(blockId)) {
              loc[uAxis] = u;
              const meta = sMeta[subIndex(loc[0], loc[1], loc[2])];
              const resolved = resolveDirectionalOpaqueFace(blockId, meta, f);
              tex = resolved.tex;
              emit = resolved.emit;
              uvRot = resolved.uvRot;
            } else {
              tex = getBlockFaceTexture(def, face.faceName);
              emit = def.lightEmission;
            }
          }

          const frontIdx = cellIdx + frontOffset;

          // Compute 4 corners: C00 (-u,-v), C10 (+u,-v), C11 (+u,+v), C01 (-u,+v)
          const c00 = sampleCornerAoAndLight(frontIdx, -uStride, -vStride, emit);
          const c10 = sampleCornerAoAndLight(frontIdx,  uStride, -vStride, emit);
          const c11 = sampleCornerAoAndLight(frontIdx,  uStride,  vStride, emit);
          const c01 = sampleCornerAoAndLight(frontIdx, -uStride,  vStride, emit);

          const ao00 = (c00 >> 8) & 3;
          const ao10 = (c10 >> 8) & 3;
          const ao11 = (c11 >> 8) & 3;
          const ao01 = (c01 >> 8) & 3;

          // Bit 30 = occupied flag; bits 0..7 = texLayer; bits 8..15 = 4×2-bit AO; bits 16..18 = uvRot (0..4)
          scratchMaskA[rowOff | u] =
            0x40000000 |
            (tex & 0xff) |
            (ao00 << 8) |
            (ao10 << 10) |
            (ao11 << 12) |
            (ao01 << 14) |
            ((uvRot & 7) << 16);

          // 4 corners × 8-bit `(sky4 << 4 | blk4)` packed cleanly into 32 bits
          scratchMaskB[rowOff | u] =
            (c00 & 0xff) |
            ((c10 & 0xff) << 8) |
            ((c11 & 0xff) << 16) |
            ((c01 & 0xff) << 24);

          anyVisible = true;
        }
      }

      if (!anyVisible) continue;

      // 2. Greedy 2D rectangle merging on the 16×16 mask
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

          // Only merge along U/V if shading is invariant along that axis (no stretched gradients)
          const uniformAlongU = ao00 === ao10 && ao01 === ao11 && l00 === l10 && l01 === l11;
          const uniformAlongV = ao00 === ao01 && ao10 === ao11 && l00 === l01 && l10 === l11;

          // Expand width W along U
          let w = 1;
          if (uniformAlongU) {
            while (u + w < SUBCHUNK_SIZE) {
              const nextIdx = (v << 4) | (u + w);
              if (scratchMaskA[nextIdx] !== keyA || scratchMaskB[nextIdx] !== keyB) break;
              w++;
            }
          }

          // Expand height H along V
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

          // Clear merged rectangle from mask
          for (let dv = 0; dv < h; dv++) {
            const clearRow = (v + dv) << 4;
            for (let du = 0; du < w; du++) {
              scratchMaskA[clearRow | (u + du)] = 0;
            }
          }

          // 3. Emit greedy quad with tiled UVs (0..W, 0..H) and AO diagonal flip
          p00[dAxis] = planeD; p00[uAxis] = u;     p00[vAxis] = v;
          p10[dAxis] = planeD; p10[uAxis] = u + w; p10[vAxis] = v;
          p11[dAxis] = planeD; p11[uAxis] = u + w; p11[vAxis] = v + h;
          p01[dAxis] = planeD; p01[uAxis] = u;     p01[vAxis] = v + h;

          const uA = face.flipU ? w : 0;
          const uB = face.flipU ? 0 : w;

          // Per-corner UVs for p00=(u,v), p10=(u+w,v), p11=(u+w,v+h), p01=(u,v+h).
          // When uvRot is 1..4 (OBSERVER_TOP facing N/E/S/W), rotate tiled UVs so v increases toward facing.
          let uv00u = uA, uv00v = 0;
          let uv10u = uB, uv10v = 0;
          let uv11u = uB, uv11v = h;
          let uv01u = uA, uv01v = h;
          if (uvRot === 1) {
            // North (-Z): v increases toward -Z (p00/p10 = v=h, p01/p11 = v=0)
            uv00u = 0; uv00v = h; uv01u = 0; uv01v = 0; uv11u = w; uv11v = 0; uv10u = w; uv10v = h;
          } else if (uvRot === 2) {
            // East (+X): v increases toward +X (p10/p11 = v=w, p00/p01 = v=0)
            uv00u = 0; uv00v = 0; uv01u = h; uv01v = 0; uv11u = h; uv11v = w; uv10u = 0; uv10v = w;
          } else if (uvRot === 3) {
            // South (+Z): v increases toward +Z (p01/p11 = v=h, p00/p10 = v=0)
            uv00u = w; uv00v = 0; uv01u = w; uv01v = h; uv11u = 0; uv11v = h; uv10u = 0; uv10v = 0;
          } else if (uvRot === 4) {
            // West (-X): v increases toward -X (p00/p01 = v=w, p10/p11 = v=0)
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

          // AO diagonal quad flip: split along the brighter diagonal to prevent shading creases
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

/**
 * Pass 2 & Pass 3: Custom cutout/Redstone blocks and Translucent blocks
 * (`WATER` source & flowing levels, `SLIME_BLOCK`, registered translucent blocks such as
 * `HONEY_BLOCK`, and translucent cubes such as `ICE` / `TINTED_GLASS`).
 */
function buildCustomAndTranslucentPasses(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
  customBuilder: MeshBuilder,
  translucentBuilder: MeshBuilder,
): void {
  const sub = chunk.subChunks[sy];
  if (sub === null) return;

  const sMeta = sub.meta;
  const sPower = sub.power;

  const getLocalBlock = (lx: number, ly: number, lz: number): number =>
    scratchBlocks18[padIdx(lx, ly, lz)];
  const getLocalLightByte = (lx: number, ly: number, lz: number): number =>
    scratchLight18[padIdx(lx, ly, lz)];

  const customCtx: CustomBlockContext = {
    builder: customBuilder,
    chunk,
    sy,
    world,
    getLocalBlock,
    getLocalLightByte,
    getLocalPower: (lx, ly, lz) => (sPower !== null ? sPower[subIndex(lx, ly, lz)] : 0),
  };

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
      for (let lx = 0; lx < SUBCHUNK_SIZE; lx++) {
        const cIdx = padIdx(lx, ly, lz);
        const blockId = scratchBlocks18[cIdx];
        if (blockId === BlockId.AIR) continue;

        const def = getBlockDef(blockId);
        // Opaque cubes were already handled in Pass 1
        if (def.opaque && def.shape === 'cube') continue;

        const meta = sMeta[subIndex(lx, ly, lz)];

        if (def.translucent) {
          // -------------------------------------------------------------------
          // Pass 3: Translucent Blocks (registered overrides, SLIME, Liquids, Ice/Tinted Glass)
          // -------------------------------------------------------------------
          const customTranslucent = translucentBlockBuilders.get(blockId);
          if (customTranslucent && customTranslucent(translucentCtx, lx, ly, lz, blockId, meta, def)) {
            continue;
          }

          if (blockId === BlockId.SLIME_BLOCK) {
            emitTranslucentCoreBlock(translucentCtx, lx, ly, lz, blockId, slimeTex, 0.86, 1.0, 0.86);
            continue;
          }

          if (def.shape === 'liquid') {
            // Fast greedy top-face merging for still source WATER lakes (meta === 0)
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
              emitLiquidBlock(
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
              emitLiquidBlock(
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

          // General translucent cube fallback (ICE, TINTED_GLASS, stained glass, etc.)
          emitTranslucentCube(translucentCtx, lx, ly, lz, blockId, def, true);
        } else {
          // -------------------------------------------------------------------
          // Pass 2: Custom Cutout, Non-Cube, Opaque Liquid & Redstone Geometry
          // -------------------------------------------------------------------
          buildCustomBlock(customCtx, lx, ly, lz, blockId, meta, def);
        }
      }
    }

    // Greedy-merge exposed flat source water top surfaces (y = ly + 0.875) on this Y layer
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

/**
 * Meshes a single 16×16×16 SubChunk (`sy in 0..7`) into 3 render passes
 * (`opaque`, `custom`, `translucent`).
 */
export function meshSubChunk(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
): SubChunkMeshPayload {
  const sub = chunk.subChunks[sy];
  if (sub === null || sub.nonEmptyCount === 0) {
    return {
      cx: chunk.cx,
      cz: chunk.cz,
      sy,
      opaque: createEmptyMeshBufferData(),
      custom: createEmptyMeshBufferData(),
      translucent: createEmptyMeshBufferData(),
    };
  }

  ensureBlockLuts();
  const hasNonOpaqueCube = fillNeighborhoodCache(chunk, sy, world);

  const opaqueBuilder = new MeshBuilder(256);
  buildOpaquePass(opaqueBuilder, sub);

  let customData: MeshBufferData;
  let translucentData: MeshBufferData;
  if (hasNonOpaqueCube) {
    const customBuilder = new MeshBuilder(32);
    const translucentBuilder = new MeshBuilder(32);
    buildCustomAndTranslucentPasses(chunk, sy, world, customBuilder, translucentBuilder);
    customData = customBuilder.build();
    translucentData = translucentBuilder.build();
  } else {
    customData = createEmptyMeshBufferData();
    translucentData = createEmptyMeshBufferData();
  }

  sub.dirtyMesh = false;

  return {
    cx: chunk.cx,
    cz: chunk.cz,
    sy,
    opaque: opaqueBuilder.build(),
    custom: customData,
    translucent: translucentData,
  };
}

/**
 * Meshes all 8 SubChunks of `chunk`, returning an array of 8 `SubChunkMeshPayload`s.
 */
export function meshChunk(
  chunk: Chunk,
  world: WorldMeshAccessor,
): SubChunkMeshPayload[] {
  const payloads: SubChunkMeshPayload[] = new Array(SUBCHUNK_COUNT);
  for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
    payloads[sy] = meshSubChunk(chunk, sy, world);
  }
  return payloads;
}

/**
 * Collects every non-empty underlying ArrayBuffer from a `SubChunkMeshPayload`
 * (including `colors`) for zero-copy `postMessage(..., transfer)` out of Web Workers.
 */
export function collectMeshTransferables(payload: SubChunkMeshPayload, out: Transferable[]): void {
  const passes = [payload.opaque, payload.custom, payload.translucent];
  for (const p of passes) {
    if (p.positions.byteLength > 0) out.push(p.positions.buffer);
    if (p.normals.byteLength > 0) out.push(p.normals.buffer);
    if (p.uvs.byteLength > 0) out.push(p.uvs.buffer);
    if (p.texLayers.byteLength > 0) out.push(p.texLayers.buffer);
    if (p.lights.byteLength > 0) out.push(p.lights.buffer);
    if (p.aos.byteLength > 0) out.push(p.aos.buffer);
    if (p.colors.byteLength > 0) out.push(p.colors.buffer);
    if (p.indices.byteLength > 0) out.push(p.indices.buffer);
  }
}
