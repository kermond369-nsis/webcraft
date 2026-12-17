/**
 * Web Worker entry point for off-main-thread chunk terrain generation,
 * initial Sky/Block lighting, and 3-pass SubChunk Greedy Meshing.
 *
 * Returns zero-copy `Transferable` ArrayBuffers for both voxel data and
 * SubChunk render meshes so main-thread frame times remain smooth at 60+ FPS.
 */

import type { BlockEntityData, SubChunkMeshPayload } from '../core/types';
import { Chunk, SUBCHUNK_COUNT } from '../voxel/Chunk';
import {
  collectMeshTransferables,
  meshChunk,
} from '../voxel/GreedyMesher';
import { createWorkerMeshAccessor } from '../voxel/mesh/WorkerMeshAccessor';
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
