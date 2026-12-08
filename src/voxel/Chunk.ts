import type { BlockEntityData } from '../core/types';
import { BlockId } from './BlockRegistry';

/** Horizontal width and depth of a Chunk in blocks. */
export const CHUNK_SIZE = 16;
/** Vertical height of a Chunk in blocks (MIN_Y..MAX_Y inclusive = 128). */
export const CHUNK_HEIGHT = 128;
/** Lowest valid world Y coordinate (Bedrock layer). */
export const MIN_Y = -64;
/** Highest valid world Y coordinate. */
export const MAX_Y = 63;
/** Cubic side length of a single SubChunk (16×16×16 = 4096 voxels). */
export const SUBCHUNK_SIZE = 16;
/** Number of vertically stacked SubChunks per Chunk (128 / 16 = 8). */
export const SUBCHUNK_COUNT = 8;
/** Water surface Y level. */
export const SEA_LEVEL = 16;
/** Number of voxels per SubChunk (16 * 16 * 16). */
export const SUBCHUNK_VOLUME = SUBCHUNK_SIZE * SUBCHUNK_SIZE * SUBCHUNK_SIZE;

/** Binary format header for Chunk raw serialization (magic "WCK" + version 1). */
const SERIALIZE_MAGIC_0 = 0x57; // 'W'
const SERIALIZE_MAGIC_1 = 0x43; // 'C'
const SERIALIZE_MAGIC_2 = 0x4b; // 'K'
const SERIALIZE_VERSION = 1;

/**
 * Computes flat index inside a 16×16×16 SubChunk in Y-Z-X order:
 *   index = (ly << 8) | (lz << 4) | lx
 * All inputs must be in 0..15.
 */
export function subIndex(lx: number, ly: number, lz: number): number {
  return (ly << 8) | (lz << 4) | lx;
}

/** Canonical string map key for chunk coordinates (cx, cz). */
export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

/** Converts a world X or Z coordinate into its containing Chunk coordinate. */
export function worldToChunkCoord(w: number): number {
  return Math.floor(w / CHUNK_SIZE);
}

/** Converts a world X or Z coordinate into local 0..15 chunk offset. */
export function worldToLocalCoord(w: number): number {
  return ((w % CHUNK_SIZE) + CHUNK_SIZE) & 15;
}

/** Converts world Y (-64..63) into SubChunk index (0..7). */
export function worldYToSubChunkIndex(wy: number): number {
  return (wy - MIN_Y) >> 4;
}

/** Converts world Y (-64..63) into SubChunk-local Y (0..15). */
export function worldYToLocalY(wy: number): number {
  return (wy - MIN_Y) & 15;
}

/**
 * A 16×16×16 voxel section within a Chunk.
 *
 * Storage layout per voxel (indexed by `subIndex(lx, ly, lz)`):
 * - `blocks`: Uint16Array(4096) — BlockId (supports up to 65535 block types)
 * - `meta`:   Uint8Array(4096)  — orientation, water level, diode delay, oxidation, etc.
 * - `light`:  Uint8Array(4096)  — high 4 bits = sky light (0..15), low 4 bits = block light (0..15)
 * - `power`:  Uint8Array(4096) | null — lazily allocated Redstone signal strength (0..15)
 * - `blockEntities`: sparse map of extra structured block state
 */
export class SubChunk {
  /** Vertical SubChunk index (0..SUBCHUNK_COUNT-1). World base Y = MIN_Y + sy * 16. */
  public readonly sy: number;
  public readonly blocks: Uint16Array;
  public readonly meta: Uint8Array;
  /** Packed lighting byte: `(skyLight << 4) | blockLight`. */
  public readonly light: Uint8Array;
  /** Lazily allocated Redstone power buffer (only allocated when non-zero power is set). */
  public power: Uint8Array | null = null;
  /** Sparse map from `subIndex(lx, ly, lz)` to structured BlockEntityData. */
  public readonly blockEntities: Map<number, BlockEntityData> = new Map();
  /** Marks whether this SubChunk's 3-pass render meshes need regeneration. */
  public dirtyMesh: boolean = true;
  /** Count of non-AIR voxels in this SubChunk (fast empty-section skip). */
  public nonEmptyCount: number = 0;

  constructor(sy: number, fillFullSkyLight: boolean = false) {
    this.sy = sy;
    this.blocks = new Uint16Array(SUBCHUNK_VOLUME);
    this.meta = new Uint8Array(SUBCHUNK_VOLUME);
    this.light = new Uint8Array(SUBCHUNK_VOLUME);
    if (fillFullSkyLight) {
      this.light.fill(0xf0);
    }
  }

  public isEmpty(): boolean {
    return this.nonEmptyCount === 0;
  }

  public ensurePower(): Uint8Array {
    if (this.power === null) {
      this.power = new Uint8Array(SUBCHUNK_VOLUME);
    }
    return this.power;
  }

  public recountNonEmpty(): number {
    let count = 0;
    const b = this.blocks;
    for (let i = 0; i < SUBCHUNK_VOLUME; i++) {
      if (b[i] !== BlockId.AIR) count++;
    }
    this.nonEmptyCount = count;
    return count;
  }
}

/**
 * A 16×128×16 vertical world column (Y = -64..63), composed of 8 lazily allocated
 * 16×16×16 SubChunks.
 *
 * IMPORTANT COORDINATE CONVENTION:
 * All Chunk voxel accessors accept:
 * - `lx`: chunk-local X in `0..15`
 * - `wy`: WORLD Y in `MIN_Y..MAX_Y` (`-64..63`)
 * - `lz`: chunk-local Z in `0..15`
 */
export class Chunk {
  public readonly cx: number;
  public readonly cz: number;
  public readonly key: string;
  public readonly subChunks: (SubChunk | null)[];
  /** True when player/simulation modified this chunk and IndexedDB needs a save. */
  public dirtySave: boolean = false;
  /** True after terrain generation (or deserialization from save) has finished. */
  public generated: boolean = false;
  /** True after initial skylight & blocklight pass has been computed. */
  public lit: boolean = false;

  constructor(cx: number, cz: number) {
    this.cx = cx;
    this.cz = cz;
    this.key = chunkKey(cx, cz);
    this.subChunks = new Array<SubChunk | null>(SUBCHUNK_COUNT).fill(null);
  }

  /** Returns true if any non-empty SubChunk exists strictly above `sy`. */
  private hasNonEmptyAbove(sy: number): boolean {
    for (let i = sy + 1; i < SUBCHUNK_COUNT; i++) {
      const s = this.subChunks[i];
      if (s !== null && s.nonEmptyCount > 0) return true;
    }
    return false;
  }

  /**
   * Returns the SubChunk at index `sy` (0..7), creating it if null.
   * When the chunk is already lit and no solid blocks exist above `sy`, newly allocated
   * empty SubChunks are pre-filled with full skylight (15) so placing a block or bleeding
   * torchlight into an open-sky section does not darken surrounding air voxels.
   */
  public getOrCreateSubChunk(sy: number): SubChunk {
    let sub = this.subChunks[sy];
    if (sub === null) {
      const fillSky = this.lit && !this.hasNonEmptyAbove(sy);
      sub = new SubChunk(sy, fillSky);
      this.subChunks[sy] = sub;
    }
    return sub;
  }

  public getBlock(lx: number, wy: number, lz: number): BlockId {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return BlockId.AIR;
    }
    const sy = (wy - MIN_Y) >> 4;
    const sub = this.subChunks[sy];
    if (sub === null) return BlockId.AIR;
    return sub.blocks[subIndex(lx, (wy - MIN_Y) & 15, lz)] as BlockId;
  }

  /**
   * Sets block ID (and optional metadata) at chunk-local (lx, lz) and world wy (-64..63).
   * Pass `markSaveDirty = false` during deterministic world generation or load.
   */
  public setBlock(
    lx: number,
    wy: number,
    lz: number,
    blockId: number,
    meta: number = 0,
    markSaveDirty: boolean = true,
  ): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    if (sub === null) {
      if (blockId === BlockId.AIR && meta === 0) return;
      sub = this.getOrCreateSubChunk(sy);
    }

    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    const prev = sub.blocks[idx];
    const prevMeta = sub.meta[idx];
    if (prev === blockId && prevMeta === meta) return;

    if (prev === BlockId.AIR && blockId !== BlockId.AIR) {
      sub.nonEmptyCount++;
    } else if (prev !== BlockId.AIR && blockId === BlockId.AIR) {
      sub.nonEmptyCount = Math.max(0, sub.nonEmptyCount - 1);
    }

    sub.blocks[idx] = blockId;
    sub.meta[idx] = meta & 0xff;
    if (prev !== blockId && sub.blockEntities.has(idx)) {
      sub.blockEntities.delete(idx);
    }
    sub.dirtyMesh = true;
    if (markSaveDirty) {
      this.dirtySave = true;
    }
  }

  public getMeta(lx: number, wy: number, lz: number): number {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return 0;
    }
    const sub = this.subChunks[(wy - MIN_Y) >> 4];
    if (sub === null) return 0;
    return sub.meta[subIndex(lx, (wy - MIN_Y) & 15, lz)];
  }

  public setMeta(lx: number, wy: number, lz: number, value: number, markSaveDirty: boolean = true): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    if (sub === null) {
      if (value === 0) return;
      sub = this.getOrCreateSubChunk(sy);
    }
    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    const masked = value & 0xff;
    if (sub.meta[idx] === masked) return;
    sub.meta[idx] = masked;
    sub.dirtyMesh = true;
    if (markSaveDirty) {
      this.dirtySave = true;
    }
  }

  public getSkyLight(lx: number, wy: number, lz: number): number {
    if (wy > MAX_Y) return 15;
    if (wy < MIN_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return 0;
    }
    const sy = (wy - MIN_Y) >> 4;
    const sub = this.subChunks[sy];
    if (sub === null) {
      return this.hasNonEmptyAbove(sy) ? 0 : 15;
    }
    return (sub.light[subIndex(lx, (wy - MIN_Y) & 15, lz)] >> 4) & 0x0f;
  }

  public setSkyLight(lx: number, wy: number, lz: number, value: number): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const clamped = value < 0 ? 0 : value > 15 ? 15 : value | 0;
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    if (sub === null) {
      const defaultSky = this.hasNonEmptyAbove(sy) ? 0 : 15;
      if (clamped === defaultSky) return;
      sub = this.getOrCreateSubChunk(sy);
    }
    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    const prev = sub.light[idx];
    const next = (prev & 0x0f) | (clamped << 4);
    if (prev !== next) {
      sub.light[idx] = next;
      sub.dirtyMesh = true;
    }
  }

  public getBlockLight(lx: number, wy: number, lz: number): number {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return 0;
    }
    const sub = this.subChunks[(wy - MIN_Y) >> 4];
    if (sub === null) return 0;
    return sub.light[subIndex(lx, (wy - MIN_Y) & 15, lz)] & 0x0f;
  }

  public setBlockLight(lx: number, wy: number, lz: number, value: number): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const clamped = value < 0 ? 0 : value > 15 ? 15 : value | 0;
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    if (sub === null) {
      if (clamped === 0) return;
      sub = this.getOrCreateSubChunk(sy);
    }
    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    const prev = sub.light[idx];
    const next = (prev & 0xf0) | clamped;
    if (prev !== next) {
      sub.light[idx] = next;
      sub.dirtyMesh = true;
    }
  }

  /** Returns packed byte `(skyLight << 4) | blockLight`. */
  public getLightByte(lx: number, wy: number, lz: number): number {
    if (wy > MAX_Y) return 0xf0;
    if (wy < MIN_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return 0;
    }
    const sy = (wy - MIN_Y) >> 4;
    const sub = this.subChunks[sy];
    if (sub === null) {
      return this.hasNonEmptyAbove(sy) ? 0x00 : 0xf0;
    }
    return sub.light[subIndex(lx, (wy - MIN_Y) & 15, lz)];
  }

  public getPower(lx: number, wy: number, lz: number): number {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return 0;
    }
    const sub = this.subChunks[(wy - MIN_Y) >> 4];
    if (sub === null || sub.power === null) return 0;
    return sub.power[subIndex(lx, (wy - MIN_Y) & 15, lz)];
  }

  /**
   * Stores the full 8-bit Redstone power byte (0..255) for a voxel:
   * - Conductive solid blocks: low nibble = weak power (0..15), high nibble = strong power (0..15).
   * - Dust & active Redstone components: low nibble = signal strength (0..15).
   */
  public setPower(lx: number, wy: number, lz: number, value: number, markSaveDirty: boolean = true): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const clamped = value < 0 ? 0 : value > 255 ? 255 : value | 0;
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    if (sub === null) {
      if (clamped === 0) return;
      sub = this.getOrCreateSubChunk(sy);
    }
    if (sub.power === null && clamped === 0) return;
    const powerBuf = sub.ensurePower();
    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    if (powerBuf[idx] === clamped) return;
    powerBuf[idx] = clamped;
    sub.dirtyMesh = true;
    if (markSaveDirty) {
      this.dirtySave = true;
    }
  }

  public getBlockEntity(lx: number, wy: number, lz: number): BlockEntityData | undefined {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return undefined;
    }
    const sub = this.subChunks[(wy - MIN_Y) >> 4];
    if (sub === null) return undefined;
    return sub.blockEntities.get(subIndex(lx, (wy - MIN_Y) & 15, lz));
  }

  public setBlockEntity(
    lx: number,
    wy: number,
    lz: number,
    entity: BlockEntityData | null | undefined,
    markSaveDirty: boolean = true,
  ): void {
    if (wy < MIN_Y || wy > MAX_Y || lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) {
      return;
    }
    const sy = (wy - MIN_Y) >> 4;
    let sub = this.subChunks[sy];
    const idx = subIndex(lx, (wy - MIN_Y) & 15, lz);
    if (!entity) {
      if (sub !== null && sub.blockEntities.delete(idx)) {
        if (markSaveDirty) this.dirtySave = true;
      }
      return;
    }
    if (sub === null) {
      sub = this.getOrCreateSubChunk(sy);
    }
    sub.blockEntities.set(idx, entity);
    if (markSaveDirty) {
      this.dirtySave = true;
    }
  }

  /**
   * Serializes all persistent SubChunk data (blocks, meta, optional power, blockEntities)
   * into a compact versioned binary Uint8Array suitable for Gzip compression in IndexedDB
   * or Transferable worker transport.
   *
   * Binary layout (little-endian):
   * - Header (5 bytes): magic 'W','C','K', version (u8 = 1), subChunkMask (u8, bit sy = present)
   * - For each present sy (in ascending 0..7 order):
   *   - flags (u8): bit 0 = hasPower, bit 1 = hasBlockEntities
   *   - blocks: 4096 × u16 (8192 bytes, little-endian)
   *   - meta:   4096 × u8  (4096 bytes)
   *   - if hasPower: power: 4096 × u8 (4096 bytes)
   *   - if hasBlockEntities: byteLen (u32 LE) + UTF-8 JSON of Array<[subIndex, BlockEntityData]>
   */
  public serializeRaw(): Uint8Array {
    const encoder = new TextEncoder();
    let subMask = 0;
    const sections: Array<{
      sub: SubChunk;
      hasPower: boolean;
      beBytes: Uint8Array | null;
    }> = [];

    let totalBytes = 5;
    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const sub = this.subChunks[sy];
      if (sub === null) continue;
      if (sub.nonEmptyCount === 0 && sub.power === null && sub.blockEntities.size === 0) {
        continue;
      }

      subMask |= 1 << sy;
      let hasPower = false;
      if (sub.power !== null) {
        for (let i = 0; i < SUBCHUNK_VOLUME; i++) {
          if (sub.power[i] !== 0) {
            hasPower = true;
            break;
          }
        }
      }

      let beBytes: Uint8Array | null = null;
      if (sub.blockEntities.size > 0) {
        const entries = Array.from(sub.blockEntities.entries());
        beBytes = encoder.encode(JSON.stringify(entries));
      }

      totalBytes += 1 + SUBCHUNK_VOLUME * 2 + SUBCHUNK_VOLUME;
      if (hasPower) totalBytes += SUBCHUNK_VOLUME;
      if (beBytes !== null) totalBytes += 4 + beBytes.byteLength;
      sections.push({ sub, hasPower, beBytes });
    }

    const out = new Uint8Array(totalBytes);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    let offset = 0;
    out[offset++] = SERIALIZE_MAGIC_0;
    out[offset++] = SERIALIZE_MAGIC_1;
    out[offset++] = SERIALIZE_MAGIC_2;
    out[offset++] = SERIALIZE_VERSION;
    out[offset++] = subMask;

    for (const { sub, hasPower, beBytes } of sections) {
      let flags = 0;
      if (hasPower) flags |= 1;
      if (beBytes !== null) flags |= 2;
      out[offset++] = flags;

      // Write Uint16Array in explicit little-endian order (alignment-safe)
      const blocks = sub.blocks;
      for (let i = 0; i < SUBCHUNK_VOLUME; i++) {
        view.setUint16(offset, blocks[i], true);
        offset += 2;
      }

      out.set(sub.meta, offset);
      offset += SUBCHUNK_VOLUME;

      if (hasPower && sub.power !== null) {
        out.set(sub.power, offset);
        offset += SUBCHUNK_VOLUME;
      }

      if (beBytes !== null) {
        view.setUint32(offset, beBytes.byteLength, true);
        offset += 4;
        out.set(beBytes, offset);
        offset += beBytes.byteLength;
      }
    }

    return out;
  }

  /**
   * Restores SubChunk voxel arrays, optional Redstone power, and blockEntities
   * from a binary buffer created by `serializeRaw()`.
   */
  public deserializeRaw(raw: Uint8Array): void {
    if (
      raw.byteLength < 5 ||
      raw[0] !== SERIALIZE_MAGIC_0 ||
      raw[1] !== SERIALIZE_MAGIC_1 ||
      raw[2] !== SERIALIZE_MAGIC_2
    ) {
      throw new Error(`Invalid WebCraft chunk binary header for chunk ${this.key}`);
    }
    const version = raw[3];
    if (version !== SERIALIZE_VERSION) {
      throw new Error(`Unsupported WebCraft chunk binary version: ${version}`);
    }

    const decoder = new TextDecoder();
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const subMask = raw[4];
    let offset = 5;

    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      if ((subMask & (1 << sy)) === 0) {
        this.subChunks[sy] = null;
        continue;
      }

      const flags = raw[offset++];
      const hasPower = (flags & 1) !== 0;
      const hasBlockEntities = (flags & 2) !== 0;

      const sub = new SubChunk(sy, false);
      const blocks = sub.blocks;
      let nonEmpty = 0;
      for (let i = 0; i < SUBCHUNK_VOLUME; i++) {
        const id = view.getUint16(offset, true);
        blocks[i] = id;
        if (id !== BlockId.AIR) nonEmpty++;
        offset += 2;
      }
      sub.nonEmptyCount = nonEmpty;

      sub.meta.set(raw.subarray(offset, offset + SUBCHUNK_VOLUME));
      offset += SUBCHUNK_VOLUME;

      if (hasPower) {
        const power = sub.ensurePower();
        power.set(raw.subarray(offset, offset + SUBCHUNK_VOLUME));
        offset += SUBCHUNK_VOLUME;
      }

      if (hasBlockEntities) {
        const byteLen = view.getUint32(offset, true);
        offset += 4;
        const jsonStr = decoder.decode(raw.subarray(offset, offset + byteLen));
        offset += byteLen;
        const entries = JSON.parse(jsonStr) as Array<[number, BlockEntityData]>;
        for (const [idx, data] of entries) {
          sub.blockEntities.set(idx, data);
        }
      }

      sub.dirtyMesh = true;
      this.subChunks[sy] = sub;
    }

    this.generated = true;
    this.lit = false;
    this.dirtySave = false;
  }

  /** Convenience factory to create and hydrate a Chunk from serialized raw bytes. */
  public static fromRaw(cx: number, cz: number, raw: Uint8Array): Chunk {
    const chunk = new Chunk(cx, cz);
    chunk.deserializeRaw(raw);
    return chunk;
  }
}
