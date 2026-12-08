/**
 * Dual-channel voxel lighting engine for WebCraft.
 *
 * Lighting model:
 * - Each voxel stores 1 byte in `SubChunk.light`:
 *     - High 4 bits (`0..15`): Sky Light (sunlight/moonlight attenuated by time-of-day in shader)
 *     - Low 4 bits  (`0..15`): Block Light (Torches=14, Glow Lanterns=15, Berried Cave Vines=14,
 *       Lit Candles=3/6/9/12, Energized Lightning Rod=12, Amethyst Buds/Cluster=1/2/4/5)
 *
 * Algorithms implemented:
 * 1. `computeInitialChunkLight(chunk)`:
 *    Fast worker-friendly single-chunk lighting pass:
 *    - Top-down vertical sky-light column fill (15 above highest opaque block, filtering
 *      through non-opaque attenuators such as leaves/water).
 *    - Lateral integer-packed BFS decay so cave mouths and overhangs fade organically.
 *    - Block-light BFS flood fill from all emissive blocks in the chunk.
 * 2. `propagateBorderLight(world, cx, cz)`:
 *    Cross-chunk border light stitching run when a newly loaded chunk connects to existing
 *    neighbors so sunlight shafts and torches bleed seamlessly across chunk seams.
 * 3. `updateLightingAt(world, wx, wy, wz)`:
 *    Incremental cross-chunk two-pass BFS (Darkness Removal + Boundary Re-Flood) handling
 *    placing/removing opaque blocks, filtering blocks (leaves/water), and light emitters
 *    with zero stuck ghost lights or darkened pockets.
 */

import { getBlockDef, getBlockLightEmission } from './BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  worldToChunkCoord,
  worldToLocalCoord,
  worldYToSubChunkIndex,
} from './Chunk';

/** Cardinal 6-neighbor offsets [dx, dy, dz]. */
const DIR_X = [1, -1, 0, 0, 0, 0] as const;
const DIR_Y = [0, 0, 1, -1, 0, 0] as const;
const DIR_Z = [0, 0, 0, 0, 1, -1] as const;

/**
 * Abstract world accessor consumed by cross-chunk lighting routines.
 * Implemented by `ChunkManager` on the main thread (or lightweight wrappers in tests).
 */
export interface WorldLightAccessor {
  getBlock(wx: number, wy: number, wz: number): number;
  getMeta?(wx: number, wy: number, wz: number): number;
  getSkyLight(wx: number, wy: number, wz: number): number;
  setSkyLight(wx: number, wy: number, wz: number, value: number): void;
  getBlockLight(wx: number, wy: number, wz: number): number;
  setBlockLight(wx: number, wy: number, wz: number, value: number): void;
  isChunkLoaded?(cx: number, cz: number): boolean;
}

/** Identifies a single 16×16×16 SubChunk whose render mesh must be rebuilt after a light change. */
export interface DirtySubChunkCoord {
  cx: number;
  cz: number;
  sy: number;
}

/**
 * Fast dynamically growing integer FIFO queue to avoid object allocations during BFS.
 */
class IntQueue {
  private buf: Int32Array;
  private head = 0;
  private tail = 0;

  constructor(initialCapacity = 1024) {
    this.buf = new Int32Array(initialCapacity);
  }

  public get isEmpty(): boolean {
    return this.head === this.tail;
  }

  public push(v: number): void {
    if (this.tail >= this.buf.length) {
      const len = this.tail - this.head;
      if (this.head > 0 && len * 2 < this.buf.length) {
        this.buf.copyWithin(0, this.head, this.tail);
        this.head = 0;
        this.tail = len;
      } else {
        const next = new Int32Array(this.buf.length * 2);
        next.set(this.buf.subarray(this.head, this.tail), 0);
        this.buf = next;
        this.head = 0;
        this.tail = len;
      }
    }
    this.buf[this.tail++] = v;
  }

  public shift(): number {
    return this.buf[this.head++];
  }

  public reset(): void {
    this.head = 0;
    this.tail = 0;
  }
}

/** Pack chunk-local coordinates (lx: 0..15, wy: -64..63, lz: 0..15) into one 32-bit int. */
function packLocal(lx: number, wy: number, lz: number): number {
  return ((wy - MIN_Y) << 8) | (lz << 4) | lx;
}

/**
 * Computes full initial Sky Light and Block Light for an isolated Chunk.
 * Designed to execute inside Web Workers immediately after terrain generation or
 * saved-chunk deserialization.
 */
export function computeInitialChunkLight(chunk: Chunk): void {
  chunk.lit = false;

  // Find highest non-empty SubChunk and reset all allocated light buffers to 0
  let highestNonEmptySy = -1;
  for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
    const sub = chunk.subChunks[sy];
    if (sub !== null) {
      sub.light.fill(0);
      if (sub.nonEmptyCount > 0) {
        highestNonEmptySy = sy;
      }
    }
  }

  if (highestNonEmptySy < 0) {
    // Completely empty air chunk: implicit full skylight everywhere
    chunk.lit = true;
    return;
  }

  const maxScanY = Math.min(MAX_Y, MIN_Y + (highestNonEmptySy + 1) * SUBCHUNK_SIZE - 1);
  const skyQueue = new IntQueue(2048);
  const blockQueue = new IntQueue(512);

  // -------------------------------------------------------------------------
  // Pass 1: Top-down vertical sunlight propagation + emitter discovery
  // -------------------------------------------------------------------------
  // Track the highest Y in each column where skylight drops below 15 so we can
  // seed lateral sky BFS only where shadowed neighbors actually exist.
  const firstAttenuatedY = new Int16Array(CHUNK_SIZE * CHUNK_SIZE);
  firstAttenuatedY.fill(MIN_Y - 1);

  for (let lz = 0; lz < CHUNK_SIZE; lz++) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      let sky = 15;
      for (let wy = maxScanY; wy >= MIN_Y; wy--) {
        const blockId = chunk.getBlock(lx, wy, lz);
        const def = getBlockDef(blockId);

        const emission = getBlockLightEmission(blockId, chunk.getMeta(lx, wy, lz));
        if (emission > 0) {
          chunk.setBlockLight(lx, wy, lz, emission);
          blockQueue.push(packLocal(lx, wy, lz));
        }

        if (sky > 0) {
          if (def.lightFilter >= 15) {
            if (firstAttenuatedY[(lz << 4) | lx] < MIN_Y) {
              firstAttenuatedY[(lz << 4) | lx] = wy;
            }
            sky = 0;
          } else if (sky === 15 && def.lightFilter === 0) {
            // Direct unobstructed sunlight passes straight down without decay
            sky = 15;
          } else {
            // Once skylight is attenuated below 15 (or passes through any filter > 0),
            // decay by max(1, lightFilter) per block downwards to match BFS & removal.
            if (firstAttenuatedY[(lz << 4) | lx] < MIN_Y) {
              firstAttenuatedY[(lz << 4) | lx] = wy;
            }
            const step = def.lightFilter > 1 ? def.lightFilter : 1;
            sky = sky > step ? sky - step : 0;
          }
        }

        if (sky > 0) {
          chunk.setSkyLight(lx, wy, lz, sky);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pass 2: Seed lateral Sky Light BFS along shadowed/cave-mouth boundaries
  // -------------------------------------------------------------------------
  for (let lz = 0; lz < CHUNK_SIZE; lz++) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      // Only need to inspect down to the deepest shadow neighbor of this column
      const colTop = firstAttenuatedY[(lz << 4) | lx];
      const nTopX0 = lx > 0 ? firstAttenuatedY[(lz << 4) | (lx - 1)] : colTop;
      const nTopX1 = lx < 15 ? firstAttenuatedY[(lz << 4) | (lx + 1)] : colTop;
      const nTopZ0 = lz > 0 ? firstAttenuatedY[((lz - 1) << 4) | lx] : colTop;
      const nTopZ1 = lz < 15 ? firstAttenuatedY[((lz + 1) << 4) | lx] : colTop;
      const checkTop = Math.min(
        maxScanY,
        Math.max(colTop, nTopX0, nTopX1, nTopZ0, nTopZ1) + 1,
      );

      for (let wy = checkTop; wy >= MIN_Y; wy--) {
        const sky = chunk.getSkyLight(lx, wy, lz);
        if (sky <= 1) continue;

        // Enqueue if any neighbor inside the chunk is transparent and darker than (sky - 1)
        let shouldSeed = false;
        for (let d = 0; d < 6; d++) {
          const nx = lx + DIR_X[d];
          const ny = wy + DIR_Y[d];
          const nz = lz + DIR_Z[d];
          if (nx < 0 || nx >= CHUNK_SIZE || nz < 0 || nz >= CHUNK_SIZE || ny < MIN_Y || ny > maxScanY) {
            continue;
          }
          const nDef = getBlockDef(chunk.getBlock(nx, ny, nz));
          if (nDef.lightFilter >= 15) continue;
          const step = nDef.lightFilter > 1 ? nDef.lightFilter : 1;
          if (chunk.getSkyLight(nx, ny, nz) < sky - step) {
            shouldSeed = true;
            break;
          }
        }

        if (shouldSeed) {
          skyQueue.push(packLocal(lx, wy, lz));
        }
      }
    }
  }

  // Run intra-chunk Sky Light BFS so overhangs and cave mouths fade smoothly
  while (!skyQueue.isEmpty) {
    const packed = skyQueue.shift();
    const lx = packed & 15;
    const lz = (packed >> 4) & 15;
    const wy = (packed >> 8) + MIN_Y;
    const sky = chunk.getSkyLight(lx, wy, lz);
    if (sky <= 1) continue;

    for (let d = 0; d < 6; d++) {
      const nx = lx + DIR_X[d];
      const ny = wy + DIR_Y[d];
      const nz = lz + DIR_Z[d];
      if (nx < 0 || nx >= CHUNK_SIZE || nz < 0 || nz >= CHUNK_SIZE || ny < MIN_Y || ny > maxScanY) {
        continue;
      }

      const nDef = getBlockDef(chunk.getBlock(nx, ny, nz));
      if (nDef.lightFilter >= 15) continue;

      // Direct vertical sunlight propagates downward without decay through 0-filter air
      let nextSky: number;
      if (d === 3 && sky === 15 && nDef.lightFilter === 0) {
        nextSky = 15;
      } else {
        const step = nDef.lightFilter > 1 ? nDef.lightFilter : 1;
        nextSky = sky - step;
      }

      if (nextSky > chunk.getSkyLight(nx, ny, nz)) {
        chunk.setSkyLight(nx, ny, nz, nextSky);
        if (nextSky > 1) {
          skyQueue.push(packLocal(nx, ny, nz));
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pass 3: Intra-chunk Block Light BFS from all light-emitting blocks
  // -------------------------------------------------------------------------
  while (!blockQueue.isEmpty) {
    const packed = blockQueue.shift();
    const lx = packed & 15;
    const lz = (packed >> 4) & 15;
    const wy = (packed >> 8) + MIN_Y;
    const light = chunk.getBlockLight(lx, wy, lz);
    if (light <= 1) continue;

    for (let d = 0; d < 6; d++) {
      const nx = lx + DIR_X[d];
      const ny = wy + DIR_Y[d];
      const nz = lz + DIR_Z[d];
      if (nx < 0 || nx >= CHUNK_SIZE || nz < 0 || nz >= CHUNK_SIZE || ny < MIN_Y || ny > MAX_Y) {
        continue;
      }

      const nDef = getBlockDef(chunk.getBlock(nx, ny, nz));
      if (nDef.lightFilter >= 15) continue;

      const step = nDef.lightFilter > 1 ? nDef.lightFilter : 1;
      const nextLight = light - step;
      if (nextLight > chunk.getBlockLight(nx, ny, nz)) {
        chunk.setBlockLight(nx, ny, nz, nextLight);
        if (nextLight > 1) {
          blockQueue.push(packLocal(nx, ny, nz));
        }
      }
    }
  }

  chunk.lit = true;
}

/**
 * Helper to record a SubChunk (plus neighboring SubChunks when the voxel lies on a
 * 16×16×16 SubChunk face/edge, since GreedyMesher smooth lighting samples ±1 neighbors).
 */
function markAffectedSubChunks(
  dirtyMap: Map<number, DirtySubChunkCoord>,
  wx: number,
  wy: number,
  wz: number,
  world: WorldLightAccessor,
): void {
  if (wy < MIN_Y || wy > MAX_Y) return;
  const cx = worldToChunkCoord(wx);
  const cz = worldToChunkCoord(wz);
  const lx = worldToLocalCoord(wx);
  const lz = worldToLocalCoord(wz);
  const sy = worldYToSubChunkIndex(wy);
  const ly = (wy - MIN_Y) & 15;

  const add = (tcx: number, tcz: number, tsy: number): void => {
    if (tsy < 0 || tsy >= SUBCHUNK_COUNT) return;
    if (world.isChunkLoaded && !world.isChunkLoaded(tcx, tcz)) return;
    // Exact safe 53-bit numeric key avoids string allocation inside tight BFS loops
    const key = ((tcx + 0x100000) * 0x200000 + (tcz + 0x100000)) * 8 + tsy;
    if (!dirtyMap.has(key)) {
      dirtyMap.set(key, { cx: tcx, cz: tcz, sy: tsy });
    }
  };

  add(cx, cz, sy);

  // Neighboring SubChunks whose smooth corner lighting may sample (wx, wy, wz)
  const dx = lx === 0 ? -1 : lx === 15 ? 1 : 0;
  const dy = ly === 0 ? -1 : ly === 15 ? 1 : 0;
  const dz = lz === 0 ? -1 : lz === 15 ? 1 : 0;

  if (dx !== 0) add(cx + dx, cz, sy);
  if (dz !== 0) add(cx, cz + dz, sy);
  if (dy !== 0) add(cx, cz, sy + dy);
  if (dx !== 0 && dz !== 0) add(cx + dx, cz + dz, sy);
  if (dx !== 0 && dy !== 0) add(cx + dx, cz, sy + dy);
  if (dz !== 0 && dy !== 0) add(cx, cz + dz, sy + dy);
  if (dx !== 0 && dy !== 0 && dz !== 0) add(cx + dx, cz + dz, sy + dy);
}

/**
 * Cross-chunk BFS propagation of sky light from an arbitrary queue of world [x, y, z] triples.
 */
function runSkyAddBfs(
  world: WorldLightAccessor,
  queue: number[],
  dirtyMap: Map<number, DirtySubChunkCoord>,
): void {
  let head = 0;
  while (head < queue.length) {
    const x = queue[head++];
    const y = queue[head++];
    const z = queue[head++];
    const sky = world.getSkyLight(x, y, z);
    if (sky <= 1) continue;

    for (let d = 0; d < 6; d++) {
      const nx = x + DIR_X[d];
      const ny = y + DIR_Y[d];
      const nz = z + DIR_Z[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;

      const ncx = worldToChunkCoord(nx);
      const ncz = worldToChunkCoord(nz);
      if (world.isChunkLoaded && !world.isChunkLoaded(ncx, ncz)) continue;

      const nDef = getBlockDef(world.getBlock(nx, ny, nz));
      if (nDef.lightFilter >= 15) continue;

      let nextSky: number;
      if (d === 3 && sky === 15 && nDef.lightFilter === 0) {
        nextSky = 15;
      } else {
        const step = nDef.lightFilter > 1 ? nDef.lightFilter : 1;
        nextSky = sky - step;
      }

      if (nextSky > world.getSkyLight(nx, ny, nz)) {
        world.setSkyLight(nx, ny, nz, nextSky);
        markAffectedSubChunks(dirtyMap, nx, ny, nz, world);
        if (nextSky > 1) {
          queue.push(nx, ny, nz);
        }
      }
    }
  }
}

/**
 * Cross-chunk BFS propagation of block light from an arbitrary queue of world [x, y, z] triples.
 */
function runBlockAddBfs(
  world: WorldLightAccessor,
  queue: number[],
  dirtyMap: Map<number, DirtySubChunkCoord>,
): void {
  let head = 0;
  while (head < queue.length) {
    const x = queue[head++];
    const y = queue[head++];
    const z = queue[head++];
    const light = world.getBlockLight(x, y, z);
    if (light <= 1) continue;

    for (let d = 0; d < 6; d++) {
      const nx = x + DIR_X[d];
      const ny = y + DIR_Y[d];
      const nz = z + DIR_Z[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;

      const ncx = worldToChunkCoord(nx);
      const ncz = worldToChunkCoord(nz);
      if (world.isChunkLoaded && !world.isChunkLoaded(ncx, ncz)) continue;

      const nDef = getBlockDef(world.getBlock(nx, ny, nz));
      if (nDef.lightFilter >= 15) continue;

      const step = nDef.lightFilter > 1 ? nDef.lightFilter : 1;
      const nextLight = light - step;
      if (nextLight > world.getBlockLight(nx, ny, nz)) {
        world.setBlockLight(nx, ny, nz, nextLight);
        markAffectedSubChunks(dirtyMap, nx, ny, nz, world);
        if (nextLight > 1) {
          queue.push(nx, ny, nz);
        }
      }
    }
  }
}

/**
 * Stitches Sky Light and Block Light across the 4 vertical faces of chunk `(cx, cz)`
 * whenever it joins already-loaded neighbor chunks. Eliminates lighting seams at cave
 * entrances and torches near chunk boundaries.
 *
 * Returns all SubChunks whose light values changed and need re-meshing.
 */
export function propagateBorderLight(
  world: WorldLightAccessor,
  cx: number,
  cz: number,
): DirtySubChunkCoord[] {
  const dirtyMap = new Map<number, DirtySubChunkCoord>();
  const skyQueue: number[] = [];
  const blockQueue: number[] = [];

  const baseX = cx * CHUNK_SIZE;
  const baseZ = cz * CHUNK_SIZE;

  const checkPair = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
    const skyA = world.getSkyLight(ax, ay, az);
    const skyB = world.getSkyLight(bx, by, bz);
    if (skyA > skyB + 1) {
      skyQueue.push(ax, ay, az);
    } else if (skyB > skyA + 1) {
      skyQueue.push(bx, by, bz);
    }

    const blkA = world.getBlockLight(ax, ay, az);
    const blkB = world.getBlockLight(bx, by, bz);
    if (blkA > blkB + 1) {
      blockQueue.push(ax, ay, az);
    } else if (blkB > blkA + 1) {
      blockQueue.push(bx, by, bz);
    }
  };

  // West border (lx = 0 against cx - 1, lx = 15)
  if (!world.isChunkLoaded || world.isChunkLoaded(cx - 1, cz)) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let wy = MIN_Y; wy <= MAX_Y; wy++) {
        checkPair(baseX, wy, wz, baseX - 1, wy, wz);
      }
    }
  }

  // East border (lx = 15 against cx + 1, lx = 0)
  if (!world.isChunkLoaded || world.isChunkLoaded(cx + 1, cz)) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let wy = MIN_Y; wy <= MAX_Y; wy++) {
        checkPair(baseX + 15, wy, wz, baseX + 16, wy, wz);
      }
    }
  }

  // North border (lz = 0 against cz - 1, lz = 15)
  if (!world.isChunkLoaded || world.isChunkLoaded(cx, cz - 1)) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const wx = baseX + lx;
      for (let wy = MIN_Y; wy <= MAX_Y; wy++) {
        checkPair(wx, wy, baseZ, wx, wy, baseZ - 1);
      }
    }
  }

  // South border (lz = 15 against cz + 1, lz = 0)
  if (!world.isChunkLoaded || world.isChunkLoaded(cx, cz + 1)) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const wx = baseX + lx;
      for (let wy = MIN_Y; wy <= MAX_Y; wy++) {
        checkPair(wx, wy, baseZ + 15, wx, wy, baseZ + 16);
      }
    }
  }

  if (skyQueue.length > 0) runSkyAddBfs(world, skyQueue, dirtyMap);
  if (blockQueue.length > 0) runBlockAddBfs(world, blockQueue, dirtyMap);

  return Array.from(dirtyMap.values());
}

/**
 * Incrementally updates BOTH Sky Light and Block Light across chunk boundaries after
 * a block at world `(wx, wy, wz)` has been placed or broken.
 *
 * Uses two-pass BFS (Darkness Removal + Boundary Re-Propagation) for both channels:
 * - Breaking a Torch / Glow Lantern clears its light radius and seamlessly re-floods
 *   from any overlapping nearby light sources.
 * - Placing an opaque or filtering block casts shadows downward through sunlight columns
 *   and blocks lateral light without leaving dark or bright artifacts.
 * - Breaking an opaque block lets direct sunlight stream down vertical shafts and lets
 *   neighboring sky/block light flood into the newly opened cavity.
 *
 * Returns the deduplicated list of affected SubChunks that need immediate mesh rebuild.
 */
export function updateLightingAt(
  world: WorldLightAccessor,
  wx: number,
  wy: number,
  wz: number,
): DirtySubChunkCoord[] {
  const dirtyMap = new Map<number, DirtySubChunkCoord>();
  if (wy < MIN_Y || wy > MAX_Y) return [];

  const newBlockId = world.getBlock(wx, wy, wz);
  const newMeta = world.getMeta ? world.getMeta(wx, wy, wz) : 0;
  const newDef = getBlockDef(newBlockId);
  markAffectedSubChunks(dirtyMap, wx, wy, wz, world);

  // =========================================================================
  // 1. BLOCK LIGHT UPDATE (Emitters: Torches, Redstone Torches, Lamps, Lanterns)
  // =========================================================================
  const oldBlockLight = world.getBlockLight(wx, wy, wz);
  const newEmission = getBlockLightEmission(newBlockId, newMeta);
  const blockAddQueue: number[] = [];

  // Run Block Light Removal BFS if emission dropped OR an opaque non-emitter replaced a lit cell
  if (oldBlockLight > newEmission || (oldBlockLight > 0 && newDef.lightFilter >= 15 && newEmission === 0)) {
    const removalQueue: number[] = [wx, wy, wz, oldBlockLight];
    const emittersToRestore: number[] = [];

    world.setBlockLight(wx, wy, wz, 0);
    markAffectedSubChunks(dirtyMap, wx, wy, wz, world);

    let rHead = 0;
    while (rHead < removalQueue.length) {
      const x = removalQueue[rHead++];
      const y = removalQueue[rHead++];
      const z = removalQueue[rHead++];
      const prevVal = removalQueue[rHead++];

      for (let d = 0; d < 6; d++) {
        const nx = x + DIR_X[d];
        const ny = y + DIR_Y[d];
        const nz = z + DIR_Z[d];
        if (ny < MIN_Y || ny > MAX_Y) continue;

        const ncx = worldToChunkCoord(nx);
        const ncz = worldToChunkCoord(nz);
        if (world.isChunkLoaded && !world.isChunkLoaded(ncx, ncz)) continue;

        const nVal = world.getBlockLight(nx, ny, nz);
        if (nVal === 0) continue;

        if (nVal < prevVal) {
          // Neighbor may have been illuminated by (x, y, z) -> clear & continue removal
          world.setBlockLight(nx, ny, nz, 0);
          markAffectedSubChunks(dirtyMap, nx, ny, nz, world);
          removalQueue.push(nx, ny, nz, nVal);

          // If neighbor is itself a light emitter (e.g. a dimmer torch or lit redstone torch
          // inside a lantern's glow), restore its emission after the removal wave finishes!
          const nId = world.getBlock(nx, ny, nz);
          const nMeta = world.getMeta ? world.getMeta(nx, ny, nz) : 0;
          const nEmission = getBlockLightEmission(nId, nMeta);
          if (nEmission > 0) {
            emittersToRestore.push(nx, ny, nz, nEmission);
          }
        } else {
          // Equal or brighter boundary light source -> seed re-flood pass
          blockAddQueue.push(nx, ny, nz);
        }
      }
    }

    // Restore any emitters cleared during removal
    for (let i = 0; i < emittersToRestore.length; i += 4) {
      const ex = emittersToRestore[i];
      const ey = emittersToRestore[i + 1];
      const ez = emittersToRestore[i + 2];
      const em = emittersToRestore[i + 3];
      world.setBlockLight(ex, ey, ez, em);
      markAffectedSubChunks(dirtyMap, ex, ey, ez, world);
      blockAddQueue.push(ex, ey, ez);
    }
  }

  // Seed newly placed emitter at (wx, wy, wz)
  if (newEmission > 0) {
    world.setBlockLight(wx, wy, wz, newEmission);
    markAffectedSubChunks(dirtyMap, wx, wy, wz, world);
    blockAddQueue.push(wx, wy, wz);
  }

  // If (wx, wy, wz) can now transmit light, let brighter neighbors flood into it
  if (newDef.lightFilter < 15) {
    for (let d = 0; d < 6; d++) {
      const nx = wx + DIR_X[d];
      const ny = wy + DIR_Y[d];
      const nz = wz + DIR_Z[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      if (world.getBlockLight(nx, ny, nz) > 1) {
        blockAddQueue.push(nx, ny, nz);
      }
    }
  }

  if (blockAddQueue.length > 0) {
    runBlockAddBfs(world, blockAddQueue, dirtyMap);
  }

  // =========================================================================
  // 2. SKY LIGHT UPDATE (Vertical sunlight shafts + lateral cave falloff)
  // =========================================================================
  const oldSkyLight = world.getSkyLight(wx, wy, wz);
  const skyAddQueue: number[] = [];

  if (newDef.lightFilter > 0 && oldSkyLight > 0) {
    // An opaque or partially-filtering block was placed into a sunlit voxel:
    // clear dependent sky light (including straight-down 15 -> 15 shafts).
    const removalQueue: number[] = [wx, wy, wz, oldSkyLight];
    world.setSkyLight(wx, wy, wz, 0);
    markAffectedSubChunks(dirtyMap, wx, wy, wz, world);

    let rHead = 0;
    while (rHead < removalQueue.length) {
      const x = removalQueue[rHead++];
      const y = removalQueue[rHead++];
      const z = removalQueue[rHead++];
      const prevVal = removalQueue[rHead++];

      for (let d = 0; d < 6; d++) {
        const nx = x + DIR_X[d];
        const ny = y + DIR_Y[d];
        const nz = z + DIR_Z[d];
        if (ny < MIN_Y || ny > MAX_Y) continue;

        const ncx = worldToChunkCoord(nx);
        const ncz = worldToChunkCoord(nz);
        if (world.isChunkLoaded && !world.isChunkLoaded(ncx, ncz)) continue;

        const nVal = world.getSkyLight(nx, ny, nz);
        if (nVal === 0) continue;

        // Direct downward sunlight shaft (d === 3 is -Y) carries 15 -> 15 without decay,
        // so it must also be cleared when the voxel directly above is blocked!
        const isDirectShaftBelow = d === 3 && prevVal === 15 && nVal === 15;
        if (nVal < prevVal || isDirectShaftBelow) {
          world.setSkyLight(nx, ny, nz, 0);
          markAffectedSubChunks(dirtyMap, nx, ny, nz, world);
          removalQueue.push(nx, ny, nz, nVal);
        } else {
          // Independent sunlit boundary voxel -> seed re-flood pass
          skyAddQueue.push(nx, ny, nz);
        }
      }
    }
  }

  // Re-propagate sky light into (wx, wy, wz) if it is not completely opaque
  if (newDef.lightFilter < 15) {
    if (wy === MAX_Y) {
      // Top world layer receives direct zenith sunlight
      const topSky = Math.max(0, 15 - newDef.lightFilter);
      if (topSky > world.getSkyLight(wx, wy, wz)) {
        world.setSkyLight(wx, wy, wz, topSky);
        markAffectedSubChunks(dirtyMap, wx, wy, wz, world);
        skyAddQueue.push(wx, wy, wz);
      }
    }

    for (let d = 0; d < 6; d++) {
      const nx = wx + DIR_X[d];
      const ny = wy + DIR_Y[d];
      const nz = wz + DIR_Z[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      if (world.getSkyLight(nx, ny, nz) > 0) {
        skyAddQueue.push(nx, ny, nz);
      }
    }
  }

  if (skyAddQueue.length > 0) {
    runSkyAddBfs(world, skyAddQueue, dirtyMap);
  }

  return Array.from(dirtyMap.values());
}
