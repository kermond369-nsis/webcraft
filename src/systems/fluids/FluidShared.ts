import { CHUNK_SIZE, MAX_Y, MIN_Y, type Chunk } from '../../voxel/Chunk';
import type { FluidRuntimeContext, SavedFluidTimers } from './FluidContracts';

export const DIR4_DX = new Int8Array([0, 1, 0, -1]);
export const DIR4_DZ = new Int8Array([-1, 0, 1, 0]);
export const DIR6_DX = new Int8Array([0, 1, 0, -1, 0, 0]);
export const DIR6_DY = new Int8Array([0, 0, 0, 0, 1, -1]);
export const DIR6_DZ = new Int8Array([-1, 0, 1, 0, 0, 0]);

export function posKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parsePosKey(key: string): [number, number, number] {
  const i1 = key.indexOf(',');
  const i2 = key.indexOf(',', i1 + 1);
  return [
    Number(key.slice(0, i1)),
    Number(key.slice(i1 + 1, i2)),
    Number(key.slice(i2 + 1)),
  ];
}

export function isChunkLoadedAt(runtime: FluidRuntimeContext, x: number, z: number): boolean {
  const isLoaded = runtime.world.isChunkLoaded;
  if (!isLoaded) return true;
  return isLoaded.call(runtime.world, Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
}

export function isCoordInChunk(x: number, z: number, cx: number, cz: number): boolean {
  const minX = cx * CHUNK_SIZE;
  const minZ = cz * CHUNK_SIZE;
  return x >= minX && x < minX + CHUNK_SIZE && z >= minZ && z < minZ + CHUNK_SIZE;
}

export function readChunkBlock(chunk: Chunk, wx: number, y: number, wz: number): number {
  const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  return chunk.getBlock(lx, y, lz);
}

export function readChunkMeta(chunk: Chunk, wx: number, y: number, wz: number): number {
  const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  return chunk.getMeta(lx, y, lz);
}

export function isValidWorldTick(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function normalizeWorldTick(value: unknown, fallback = 0): number {
  return isValidWorldTick(value) ? value : fallback;
}

export function isValidBlockPos(x: unknown, y: unknown, z: unknown): boolean {
  return (
    typeof x === 'number' &&
    Number.isSafeInteger(x) &&
    typeof y === 'number' &&
    Number.isSafeInteger(y) &&
    y >= MIN_Y &&
    y <= MAX_Y &&
    typeof z === 'number' &&
    Number.isSafeInteger(z)
  );
}

export function sanitizeSavedFluidTimers(value: unknown): SavedFluidTimers {
  const empty: SavedFluidTimers = {
    version: 1,
    fluidUpdates: [],
    composters: [],
    dripleaves: [],
  };
  if (!value || typeof value !== 'object') return empty;

  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return empty;

  const fluidUpdates: SavedFluidTimers['fluidUpdates'] = [];
  const fluidIndex = new Map<string, number>();
  if (Array.isArray(raw.fluidUpdates)) {
    for (const item of raw.fluidUpdates) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (
        !isValidBlockPos(entry.x, entry.y, entry.z) ||
        !isValidWorldTick(entry.targetTick)
      ) {
        continue;
      }
      const x = entry.x as number;
      const y = entry.y as number;
      const z = entry.z as number;
      const key = posKey(x, y, z);
      const existingIndex = fluidIndex.get(key);
      if (existingIndex === undefined) {
        fluidIndex.set(key, fluidUpdates.length);
        fluidUpdates.push({ x, y, z, targetTick: entry.targetTick });
      } else if (entry.targetTick < fluidUpdates[existingIndex].targetTick) {
        fluidUpdates[existingIndex] = { x, y, z, targetTick: entry.targetTick };
      }
    }
  }

  const composters: SavedFluidTimers['composters'] = [];
  const composterIndex = new Map<string, number>();
  if (Array.isArray(raw.composters)) {
    for (const item of raw.composters) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (
        !isValidBlockPos(entry.x, entry.y, entry.z) ||
        !isValidWorldTick(entry.readyTick)
      ) {
        continue;
      }
      const x = entry.x as number;
      const y = entry.y as number;
      const z = entry.z as number;
      const key = posKey(x, y, z);
      const existingIndex = composterIndex.get(key);
      if (existingIndex === undefined) {
        composterIndex.set(key, composters.length);
        composters.push({ x, y, z, readyTick: entry.readyTick });
      } else if (entry.readyTick < composters[existingIndex].readyTick) {
        composters[existingIndex] = { x, y, z, readyTick: entry.readyTick };
      }
    }
  }

  const dripleaves: SavedFluidTimers['dripleaves'] = [];
  const dripleafIndex = new Map<string, number>();
  if (Array.isArray(raw.dripleaves)) {
    for (const item of raw.dripleaves) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (
        !isValidBlockPos(entry.x, entry.y, entry.z) ||
        !isValidWorldTick(entry.nextTick) ||
        (entry.stage !== 1 && entry.stage !== 2 && entry.stage !== 3)
      ) {
        continue;
      }
      const x = entry.x as number;
      const y = entry.y as number;
      const z = entry.z as number;
      const key = posKey(x, y, z);
      const existingIndex = dripleafIndex.get(key);
      if (existingIndex === undefined) {
        dripleafIndex.set(key, dripleaves.length);
        dripleaves.push({
          x,
          y,
          z,
          stage: entry.stage,
          nextTick: entry.nextTick,
        });
      } else if (entry.nextTick < dripleaves[existingIndex].nextTick) {
        dripleaves[existingIndex] = {
          x,
          y,
          z,
          stage: entry.stage,
          nextTick: entry.nextTick,
        };
      }
    }
  }

  return { version: 1, fluidUpdates, composters, dripleaves };
}
