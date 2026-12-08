/**
 * Web Worker entry point for off-main-thread chunk terrain generation,
 * initial Sky/Block lighting, and 3-pass SubChunk Greedy Meshing.
 *
 * Returns zero-copy `Transferable` ArrayBuffers for both voxel data and
 * SubChunk render meshes so main-thread frame times remain smooth at 60+ FPS.
 */

import type { BlockEntityData, SubChunkMeshPayload } from '../core/types';
import { BlockId, isOpaque } from '../voxel/BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
} from '../voxel/Chunk';
import {
  collectMeshTransferables,
  meshChunk,
  type WorldMeshAccessor,
} from '../voxel/GreedyMesher';
import { computeInitialChunkLight } from '../voxel/LightingEngine';
import { WorldGenerator } from '../world/WorldGenerator';

/** Incoming task dispatched from `WorkerPool` to a chunk worker. */
export interface ChunkWorkerRequest {
  jobId: number;
  cx: number;
  cz: number;
  seed: number;
  /** Optional saved raw chunk bytes from IndexedDB overriding procedural generation. */
  rawChunkData?: Uint8Array;
}

/** Zero-copy transferred SubChunk voxel arrays returned to main thread. */
export interface TransferredSubChunkData {
  sy: number;
  blocks: Uint16Array;
  meta: Uint8Array;
  light: Uint8Array;
  power: Uint8Array | null;
  blockEntities: Array<[number, BlockEntityData]>;
  nonEmptyCount: number;
}

/** Outgoing response returned from a chunk worker to `WorkerPool`. */
export interface ChunkWorkerResponse {
  jobId: number;
  cx: number;
  cz: number;
  subChunks: Array<TransferredSubChunkData | null>;
  meshes: SubChunkMeshPayload[];
  error?: string;
}

interface WorkerGlobalLike {
  onmessage: ((ev: MessageEvent<ChunkWorkerRequest>) => void) | null;
  postMessage(message: ChunkWorkerResponse, transfer?: Transferable[]): void;
}

// Per-worker cached WorldGenerator to avoid rebuilding Simplex tables for every chunk.
let cachedSeed: number | null = null;
let cachedGenerator: WorldGenerator | null = null;

function getGenerator(seed: number): WorldGenerator {
  if (cachedGenerator === null || cachedSeed !== seed) {
    cachedSeed = seed;
    cachedGenerator = new WorldGenerator(seed);
  }
  return cachedGenerator;
}

/**
 * Creates a fast single-chunk + 1-voxel deterministic skirt `WorldMeshAccessor`
 * inside the worker. Sampling the 1-block procedural terrain skirt eliminates hidden
 * underground chunk-border walls and preserves cross-border terrain AO on the very
 * first rendered frame!
 */
function createWorkerMeshAccessor(chunk: Chunk, worldGen: WorldGenerator): WorldMeshAccessor {
  const baseX = chunk.cx * CHUNK_SIZE;
  const baseZ = chunk.cz * CHUNK_SIZE;

  // Cache surface height for the 18×18 grid covering [-1..16] × [-1..16]
  const skirtHeights = new Int16Array(18 * 18);
  skirtHeights.fill(-32768);

  const getSkirtHeight = (lx: number, lz: number): number => {
    const idx = (lz + 1) * 18 + (lx + 1);
    let h = skirtHeights[idx];
    if (h === -32768) {
      h = worldGen.getSurfaceHeight(baseX + lx, baseZ + lz);
      skirtHeights[idx] = h;
    }
    return h;
  };

  return {
    getBlock(wx: number, wy: number, wz: number): number {
      if (wy < MIN_Y) return BlockId.BEDROCK;
      if (wy > MAX_Y) return BlockId.AIR;
      const lx = wx - baseX;
      const lz = wz - baseZ;
      if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
        return chunk.getBlock(lx, wy, lz);
      }
      if (lx >= -1 && lx <= CHUNK_SIZE && lz >= -1 && lz <= CHUNK_SIZE) {
        return worldGen.getTerrainBlockAt(wx, wy, wz, getSkirtHeight(lx, lz));
      }
      return BlockId.AIR;
    },

    getMeta(wx: number, wy: number, wz: number): number {
      const lx = wx - baseX;
      const lz = wz - baseZ;
      if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
        return chunk.getMeta(lx, wy, lz);
      }
      return 0;
    },

    getLightByte(wx: number, wy: number, wz: number): number {
      if (wy > MAX_Y) return 0xf0;
      if (wy < MIN_Y) return 0x00;
      const lx = wx - baseX;
      const lz = wz - baseZ;
      if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
        return chunk.getLightByte(lx, wy, lz);
      }
      // For the 1-block procedural skirt, sample clamped border light if air/water
      // so there is no artificial dark seam before main-thread neighbor stitching.
      if (lx >= -1 && lx <= CHUNK_SIZE && lz >= -1 && lz <= CHUNK_SIZE) {
        const b = worldGen.getTerrainBlockAt(wx, wy, wz, getSkirtHeight(lx, lz));
        if (isOpaque(b)) return 0x00;
        const clx = lx < 0 ? 0 : lx >= CHUNK_SIZE ? CHUNK_SIZE - 1 : lx;
        const clz = lz < 0 ? 0 : lz >= CHUNK_SIZE ? CHUNK_SIZE - 1 : lz;
        return chunk.getLightByte(clx, wy, clz);
      }
      return 0xf0;
    },
  };
}

/**
 * Pure chunk build pipeline executed inside the Web Worker (and usable directly
 * as a fallback in headless/Node environments without Web Workers).
 */
export function executeChunkBuildTask(
  req: ChunkWorkerRequest,
): { response: ChunkWorkerResponse; transferables: Transferable[] } {
  const worldGen = getGenerator(req.seed);
  const chunk = new Chunk(req.cx, req.cz);

  if (req.rawChunkData && req.rawChunkData.byteLength > 0) {
    chunk.deserializeRaw(req.rawChunkData);
  } else {
    worldGen.generateChunk(chunk);
  }

  computeInitialChunkLight(chunk);

  const meshAccessor = createWorkerMeshAccessor(chunk, worldGen);
  const meshes = meshChunk(chunk, meshAccessor);

  const subChunks: Array<TransferredSubChunkData | null> = new Array(SUBCHUNK_COUNT).fill(null);
  const bufferSet = new Set<ArrayBuffer>();

  for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
    const sub = chunk.subChunks[sy];
    if (sub === null) continue;
    subChunks[sy] = {
      sy: sub.sy,
      blocks: sub.blocks,
      meta: sub.meta,
      light: sub.light,
      power: sub.power,
      blockEntities: Array.from(sub.blockEntities.entries()),
      nonEmptyCount: sub.nonEmptyCount,
    };
    bufferSet.add(sub.blocks.buffer as ArrayBuffer);
    bufferSet.add(sub.meta.buffer as ArrayBuffer);
    bufferSet.add(sub.light.buffer as ArrayBuffer);
    if (sub.power !== null) {
      bufferSet.add(sub.power.buffer as ArrayBuffer);
    }
  }

  const meshTransferList: Transferable[] = [];
  for (let sy = 0; sy < meshes.length; sy++) {
    collectMeshTransferables(meshes[sy], meshTransferList);
  }
  for (const buf of meshTransferList) {
    bufferSet.add(buf as ArrayBuffer);
  }

  const response: ChunkWorkerResponse = {
    jobId: req.jobId,
    cx: req.cx,
    cz: req.cz,
    subChunks,
    meshes,
  };

  return {
    response,
    transferables: Array.from(bufferSet),
  };
}

// Register Web Worker message handler ONLY inside an actual DedicatedWorker environment.
if (typeof window === 'undefined' && typeof self !== 'undefined') {
  const workerScope = self as unknown as WorkerGlobalLike;
  workerScope.onmessage = (ev: MessageEvent<ChunkWorkerRequest>) => {
    const req = ev.data;
    try {
      const { response, transferables } = executeChunkBuildTask(req);
      workerScope.postMessage(response, transferables);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      workerScope.postMessage({
        jobId: req.jobId,
        cx: req.cx,
        cz: req.cz,
        subChunks: new Array(SUBCHUNK_COUNT).fill(null),
        meshes: [],
        error: message,
      });
    }
  };
}
