import type { MeshBufferData } from '../../core/types';

export interface FaceConfig {
  readonly faceName: 'east' | 'west' | 'top' | 'bottom' | 'south' | 'north';
  readonly dAxis: 0 | 1 | 2;
  readonly uAxis: 0 | 1 | 2;
  readonly vAxis: 0 | 1 | 2;
  readonly dir: 1 | -1;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly flipWinding: boolean;
  readonly flipU: boolean;
}

export const AO_CURVE: readonly [number, number, number, number] = [0.42, 0.65, 0.84, 1.0];

export const FACES: readonly FaceConfig[] = [
  { faceName: 'east',   dAxis: 0, uAxis: 2, vAxis: 1, dir:  1, nx:  1, ny:  0, nz:  0, flipWinding: true,  flipU: true  },
  { faceName: 'west',   dAxis: 0, uAxis: 2, vAxis: 1, dir: -1, nx: -1, ny:  0, nz:  0, flipWinding: false, flipU: false },
  { faceName: 'top',    dAxis: 1, uAxis: 0, vAxis: 2, dir:  1, nx:  0, ny:  1, nz:  0, flipWinding: true,  flipU: false },
  { faceName: 'bottom', dAxis: 1, uAxis: 0, vAxis: 2, dir: -1, nx:  0, ny: -1, nz:  0, flipWinding: false, flipU: false },
  { faceName: 'south',  dAxis: 2, uAxis: 0, vAxis: 1, dir:  1, nx:  0, ny:  0, nz:  1, flipWinding: false, flipU: false },
  { faceName: 'north',  dAxis: 2, uAxis: 0, vAxis: 1, dir: -1, nx:  0, ny:  0, nz: -1, flipWinding: true,  flipU: true  },
];

export function packUnitByte(value: number): number {
  const unit = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return Math.round(unit * 255);
}

export function packLayerByte(value: number): number {
  const layer = Number.isFinite(value) ? Math.round(value) : 0;
  return Math.max(0, Math.min(255, layer));
}

export function packNormalByte(value: number): number {
  const clamped = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  return Math.round(clamped * 127);
}

export function packColorByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value * 100)));
}

/**
 * Growable typed-array geometry builder for a single render pass.
 * Builds compact, tightly-sliced buffers whose every array owns a dedicated ArrayBuffer.
 */
export class MeshBuilder {
  private pos: Float32Array;
  private uv: Float32Array;
  private norm: Int8Array;
  private surface: Uint8Array;
  private col: Uint8Array;
  private idx: Uint32Array;

  private vertCount = 0;
  private vertCap: number;
  private idxCount = 0;
  private idxCap: number;
  private maxIndex = -1;

  constructor(initialQuads = 128) {
    this.vertCap = initialQuads * 4;
    this.idxCap = initialQuads * 6;
    this.pos = new Float32Array(this.vertCap * 3);
    this.uv = new Float32Array(this.vertCap * 2);
    this.norm = new Int8Array(this.vertCap * 4);
    this.surface = new Uint8Array(this.vertCap * 4);
    this.col = new Uint8Array(this.vertCap * 4);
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

    const nextUv = new Float32Array(nextCap * 2);
    nextUv.set(this.uv.subarray(0, this.vertCount * 2));
    this.uv = nextUv;

    const nextNorm = new Int8Array(nextCap * 4);
    nextNorm.set(this.norm.subarray(0, this.vertCount * 4));
    this.norm = nextNorm;

    const nextSurface = new Uint8Array(nextCap * 4);
    nextSurface.set(this.surface.subarray(0, this.vertCount * 4));
    this.surface = nextSurface;

    const nextCol = new Uint8Array(nextCap * 4);
    nextCol.set(this.col.subarray(0, this.vertCount * 4));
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
    const p4 = vi * 4;

    this.pos[p3] = x;
    this.pos[p3 + 1] = y;
    this.pos[p3 + 2] = z;

    this.uv[p2] = u;
    this.uv[p2 + 1] = v;

    this.norm[p4] = packNormalByte(nx);
    this.norm[p4 + 1] = packNormalByte(ny);
    this.norm[p4 + 2] = packNormalByte(nz);
    this.norm[p4 + 3] = 0;

    this.surface[p4] = packLayerByte(texLayer);
    this.surface[p4 + 1] = packUnitByte(skyNorm);
    this.surface[p4 + 2] = packUnitByte(blockNorm);
    this.surface[p4 + 3] = packUnitByte(aoVal);

    this.col[p4] = packColorByte(r);
    this.col[p4 + 1] = packColorByte(g);
    this.col[p4 + 2] = packColorByte(b);
    this.col[p4 + 3] = 0;

    return vi;
  }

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
    this.maxIndex = Math.max(this.maxIndex, base + 3);
    this.idxCount = i + 6;
  }

  public pushTriIndices(i0: number, i1: number, i2: number): void {
    this.ensureIndices(3);
    const i = this.idxCount;
    this.idx[i] = i0;
    this.idx[i + 1] = i1;
    this.idx[i + 2] = i2;
    this.maxIndex = Math.max(this.maxIndex, i0, i1, i2);
    this.idxCount = i + 3;
  }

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

    if ((skipFaceMask & 1) === 0) {
      const b = this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 1, 0, 0, u1, v0, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 1, 0, 0, u1, v1, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 1, 0, 0, u0, v1, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 1, 0, 0, u0, v0, texPX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    if ((skipFaceMask & 2) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), -1, 0, 0, u0, v0, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), -1, 0, 0, u1, v0, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), -1, 0, 0, u1, v1, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), -1, 0, 0, u0, v1, texNX, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    let nwU = u0, nwV = v0;
    let swU = u0, swV = v1;
    let seU = u1, seV = v1;
    let neU = u1, neV = v0;
    if (topUvRot === 0) {
      nwU = u0; nwV = v1; swU = u0; swV = v0; seU = u1; seV = v0; neU = u1; neV = v1;
    } else if (topUvRot === 1) {
      nwU = u0; nwV = v0; swU = u1; swV = v0; seU = u1; seV = v1; neU = u0; neV = v1;
    } else if (topUvRot === 2) {
      nwU = u1; nwV = v0; swU = u1; swV = v1; seU = u0; seV = v1; neU = u0; neV = v0;
    } else if (topUvRot === 3) {
      nwU = u1; nwV = v1; swU = u0; swV = v1; seU = u0; seV = v0; neU = u1; neV = v0;
    }

    if ((skipFaceMask & 4) === 0) {
      const b = this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), 0, 1, 0, nwU, nwV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), 0, 1, 0, swU, swV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 0, 1, 0, seU, seV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 0, 1, 0, neU, neV, texPY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    if ((skipFaceMask & 8) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), 0, -1, 0, nwU, nwV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 0, -1, 0, neU, neV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 0, -1, 0, seU, seV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), 0, -1, 0, swU, swV, texNY, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    if ((skipFaceMask & 16) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z1), pz(z1, y0), 0, 0, 1, u0, v0, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z1), pz(z1, y0), 0, 0, 1, u1, v0, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z1), pz(z1, y1), 0, 0, 1, u1, v1, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z1), pz(z1, y1), 0, 0, 1, u0, v1, texPZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }

    if ((skipFaceMask & 32) === 0) {
      const b = this.pushVertex(px(x0, y0), py(x0, y0, z0), pz(z0, y0), 0, 0, -1, u1, v0, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x0, y1), py(x0, y1, z0), pz(z0, y1), 0, 0, -1, u1, v1, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y1), py(x1, y1, z0), pz(z0, y1), 0, 0, -1, u0, v1, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushVertex(px(x1, y0), py(x1, y0, z0), pz(z0, y0), 0, 0, -1, u0, v0, texNZ, skyNorm, blockNorm, aoVal, r, g, bCol);
      this.pushQuadIndices(b, false);
    }
  }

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

  public build(): MeshBufferData {
    if (this.vertCount === 0 || this.idxCount === 0) {
      return createEmptyMeshBufferData();
    }
    const indices: Uint16Array | Uint32Array = this.maxIndex < 65535
      ? Uint16Array.from(this.idx.subarray(0, this.idxCount))
      : this.idx.slice(0, this.idxCount);
    return {
      positions: this.pos.slice(0, this.vertCount * 3),
      uvs: this.uv.slice(0, this.vertCount * 2),
      normals: this.norm.slice(0, this.vertCount * 4),
      surface: this.surface.slice(0, this.vertCount * 4),
      colors: this.col.slice(0, this.vertCount * 4),
      indices,
    };
  }
}

export function createEmptyMeshBufferData(): MeshBufferData {
  return {
    positions: new Float32Array(0),
    uvs: new Float32Array(0),
    normals: new Int8Array(0),
    surface: new Uint8Array(0),
    colors: new Uint8Array(0),
    indices: new Uint16Array(0),
  };
}
