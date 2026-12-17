import { BlockId, isOpaque } from '../BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
} from '../Chunk';
import type { WorldMeshAccessor } from './MeshContracts';
import type { WorldGenerator } from '../../world/WorldGenerator';

export interface WorkerMeshSamplingStats {
  blockReads: number;
  metaReads: number;
  lightReads: number;
  terrainQueries: number;
  sampleCacheHits: number;
  surfaceHeightQueries: number;
  surfaceHeightCacheHits: number;
}

export interface WorkerMeshAccessor extends WorldMeshAccessor {
  readonly stats: WorkerMeshSamplingStats;
}

export interface WorkerMeshAccessorOptions {
  cacheSamples?: boolean;
}

export function createWorkerMeshAccessor(
  chunk: Chunk,
  worldGen: WorldGenerator,
  options: WorkerMeshAccessorOptions = {},
): WorkerMeshAccessor {
  const cacheSamples = options.cacheSamples !== false;
  const baseX = chunk.cx * CHUNK_SIZE;
  const baseZ = chunk.cz * CHUNK_SIZE;

  const stats: WorkerMeshSamplingStats = {
    blockReads: 0,
    metaReads: 0,
    lightReads: 0,
    terrainQueries: 0,
    sampleCacheHits: 0,
    surfaceHeightQueries: 0,
    surfaceHeightCacheHits: 0,
  };

  // The generator's candidate set already includes the one-voxel border.
  const geodes = worldGen.getGeodesNearChunk(chunk.cx, chunk.cz);
  const skirtHeights = new Int16Array(18 * 18);
  skirtHeights.fill(-32768);

  const getSkirtHeight = (lx: number, lz: number): number => {
    const idx = (lz + 1) * 18 + (lx + 1);
    let h = skirtHeights[idx];
    if (h === -32768) {
      h = worldGen.getSurfaceHeight(baseX + lx, baseZ + lz);
      skirtHeights[idx] = h;
      stats.surfaceHeightQueries++;
    } else {
      stats.surfaceHeightCacheHits++;
    }
    return h;
  };

  const readTerrainBlock = (wx: number, wy: number, wz: number): number => {
    const lx = wx - baseX;
    const lz = wz - baseZ;
    stats.terrainQueries++;
    return worldGen.getTerrainBlockAt(
      wx, wy, wz, getSkirtHeight(lx, lz),
      undefined, undefined, undefined, undefined, geodes,
    );
  };

  const readBlockUncached = (wx: number, wy: number, wz: number): number => {
    if (wy < MIN_Y || wy > MAX_Y) return BlockId.AIR;
    const lx = wx - baseX;
    const lz = wz - baseZ;
    if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
      return chunk.getBlock(lx, wy, lz);
    }
    if (lx >= -1 && lx <= CHUNK_SIZE && lz >= -1 && lz <= CHUNK_SIZE) {
      return readTerrainBlock(wx, wy, wz);
    }
    return BlockId.AIR;
  };

  let lastX = NaN;
  let lastY = NaN;
  let lastZ = NaN;
  let lastBlock = BlockId.AIR;
  let lastMeta = 0;
  let lastLight = 0;
  let hasBlock = false;
  let hasMeta = false;
  let hasLight = false;

  const isSameSample = (wx: number, wy: number, wz: number): boolean =>
    wx === lastX && wy === lastY && wz === lastZ;

  const storeSampleKey = (wx: number, wy: number, wz: number): void => {
    lastX = wx;
    lastY = wy;
    lastZ = wz;
    hasBlock = false;
    hasMeta = false;
    hasLight = false;
  };

  const getBlock = (wx: number, wy: number, wz: number): number => {
    stats.blockReads++;
    if (cacheSamples && isSameSample(wx, wy, wz) && hasBlock) {
      stats.sampleCacheHits++;
      return lastBlock;
    }
    const block = readBlockUncached(wx, wy, wz);
    if (cacheSamples) {
      if (!isSameSample(wx, wy, wz)) storeSampleKey(wx, wy, wz);
      lastBlock = block;
      hasBlock = true;
    }
    return block;
  };

  return {
    stats,

    getBlock,

    getMeta(wx: number, wy: number, wz: number): number {
      stats.metaReads++;
      if (cacheSamples && isSameSample(wx, wy, wz) && hasMeta) {
        stats.sampleCacheHits++;
        return lastMeta;
      }
      const lx = wx - baseX;
      const lz = wz - baseZ;
      const meta =
        lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE
          ? chunk.getMeta(lx, wy, lz)
          : 0;
      if (cacheSamples) {
        if (!isSameSample(wx, wy, wz)) storeSampleKey(wx, wy, wz);
        lastMeta = meta;
        hasMeta = true;
      }
      return meta;
    },

    getLightByte(wx: number, wy: number, wz: number): number {
      stats.lightReads++;
      if (cacheSamples && isSameSample(wx, wy, wz) && hasLight) {
        stats.sampleCacheHits++;
        return lastLight;
      }

      let light: number;
      if (wy > MAX_Y) {
        light = 0xf0;
      } else if (wy < MIN_Y) {
        light = 0x00;
      } else {
        const lx = wx - baseX;
        const lz = wz - baseZ;
        if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
          light = chunk.getLightByte(lx, wy, lz);
        } else if (lx >= -1 && lx <= CHUNK_SIZE && lz >= -1 && lz <= CHUNK_SIZE) {
          const block = cacheSamples
            ? getBlock(wx, wy, wz)
            : readTerrainBlock(wx, wy, wz);
          if (isOpaque(block)) {
            light = 0x00;
          } else {
            const clx = lx < 0 ? 0 : lx >= CHUNK_SIZE ? CHUNK_SIZE - 1 : lx;
            const clz = lz < 0 ? 0 : lz >= CHUNK_SIZE ? CHUNK_SIZE - 1 : lz;
            light = chunk.getLightByte(clx, wy, clz);
          }
        } else {
          light = 0xf0;
        }
      }

      if (cacheSamples) {
        if (!isSameSample(wx, wy, wz)) storeSampleKey(wx, wy, wz);
        lastLight = light;
        hasLight = true;
      }
      return light;
    },
  };
}
