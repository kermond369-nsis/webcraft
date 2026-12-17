/**
 * Chunk Streaming, Mesh Lifecycle, and Priority Local-Edit Coordinator for WebCraft.
 *
 * Responsibilities:
 * - Streams 16×128×16 chunks in concentric spiral order around the player up to
 *   `renderDistance` (6..14, default 10) via `WorkerPool` off the main thread.
 * - Unloads chunks beyond `renderDistance + 2`, invoking `onChunkUnload(chunk)`
 *   BEFORE disposing GPU geometries so `SaveManager` persists dirty chunks cleanly.
 * - Accepts saved raw chunk overrides from `SaveManager` before generating from seed.
 * - Provides a **zero-latency synchronous fast-path** for `setBlock(wx, wy, wz, id, meta)`:
 *   immediately updates the `Chunk`, runs cross-chunk incremental `LightingEngine`,
 *   and synchronously rebuilds only the affected SubChunks on the main thread (`< 1ms`)
 *   without waiting behind background terrain workers.
 * - Manages `THREE.Mesh` / `THREE.BufferGeometry` lifecycles across `opaque`, `custom`,
 *   and `translucent` passes with strict `.dispose()` cleanup to prevent GPU leaks.
 */

import * as THREE from 'three';
import type {
  BlockEntityData,
} from '../core/types';
import {
  BlockId,
  getBlockDef,
  getBlockLightEmission,
} from './BlockRegistry';
import {
  Chunk,
  CHUNK_SIZE,
  chunkKey,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  worldToChunkCoord,
  worldToLocalCoord,
  worldYToLocalY,
  worldYToSubChunkIndex,
} from './Chunk';
import {
  meshSubChunk,
  type WorldMeshAccessor,
} from './GreedyMesher';
import {
  propagateBorderLight,
  updateLightingAt,
  type DirtySubChunkCoord,
  type WorldLightAccessor,
} from './LightingEngine';
import type { ChunkWorkerResponse } from '../workers/chunk.worker';
import { ChunkMeshes } from './ChunkMeshes';
import { ChunkRequests } from './ChunkRequests';

/** Render materials provided by `@renderer`'s `VoxelMaterial` module. */
export interface ChunkMaterials {
  opaque: THREE.Material;
  custom: THREE.Material;
  translucent: THREE.Material;
}

/** Configuration options for `ChunkManager`. */
export interface ChunkManagerOptions {
  scene: THREE.Scene;
  seed: number;
  materials: ChunkMaterials;
  /** View radius in chunks (clamped to 6..14, default 10). */
  renderDistance?: number;
  /**
   * Optional hook to load persisted raw chunk bytes from `SaveManager` before
   * falling back to deterministic procedural generation.
   */
  loadSavedChunk?: (cx: number, cz: number) => Promise<Uint8Array | null> | Uint8Array | null;
  /**
   * Called right BEFORE an out-of-range chunk is unloaded & disposed so
   * `SaveManager` can persist dirty chunks cleanly.
   */
  onChunkUnload?: (chunk: Chunk) => void | Promise<void>;
  /** Optional explicit Web Worker pool size override. */
  workerCount?: number;
}

/** Snapshot of streaming & mesh telemetry for `DebugOverlay`. */
export interface ChunkManagerStats {
  loadedChunks: number;
  loadedSubChunks: number;
  pendingChunks: number;
  pendingUploads: number;
  pendingRemeshes: number;
  geometryUploads: number;
  rebuiltSections: number;
}

interface SpiralOffset {
  dx: number;
  dz: number;
  distSq: number;
}

const MIN_RENDER_DISTANCE = 6;
const MAX_RENDER_DISTANCE = 14;
const DEFAULT_RENDER_DISTANCE = 10;
/** Max concurrent chunks being fetched from IndexedDB + queued in workers. */
const MAX_IN_FLIGHT_CHUNKS = 24;
/** Amortized main-thread time budget (ms) per frame for background border-stitch re-meshes. */
const BORDER_REMESH_BUDGET_MS = 2.0;

/**
 * Manages all loaded chunks, Three.js SubChunk meshes, background terrain workers,
 * cross-chunk lighting, and zero-latency player block edits.
 */
export class ChunkManager implements WorldLightAccessor, WorldMeshAccessor {
  private readonly scene: THREE.Scene;
  private readonly worldGroup: THREE.Group;
  private readonly meshes: ChunkMeshes;
  private readonly requests: ChunkRequests;

  private seed: number;
  private renderDistance: number;
  private onChunkUnload?: (chunk: Chunk) => void | Promise<void>;

  /** Active loaded chunks keyed by `chunkKey(cx, cz)`. */
  private readonly chunks = new Map<string, Chunk>();
  private rebuiltSections = 0;
  /** Chunk keys that were hydrated from saved overrides (need neighbor border stitch). */
  private readonly savedChunkKeys = new Set<string>();

  /** Amortized border-stitch re-mesh queue (`"cx,cz,sy"` -> coord). */
  private readonly remeshQueue = new Map<string, DirtySubChunkCoord>();
  /** Deferred batch dirty SubChunks accumulated during a Redstone tick until `flushDirtySubChunks()`. */
  private readonly batchDirtySubChunks = new Map<number, DirtySubChunkCoord>();
  /** Deduplicated world coords needing `updateLightingAt` during `flushDirtySubChunks()`. */
  private readonly batchLightCoords = new Map<string, [number, number, number]>();

  private spiralOffsets: SpiralOffset[] = [];
  private lastPlayerCx = 0;
  private lastPlayerCz = 0;
  private hasPlayerAnchor = false;
  private epoch = 0;
  private disposed = false;

  // 1-entry hot chunk lookup cache to eliminate string allocations inside lighting/meshing loops
  private cachedCx = 0;
  private cachedCz = 0;
  private cachedChunk: Chunk | undefined = undefined;

  constructor(options: ChunkManagerOptions) {
    this.scene = options.scene;
    this.seed = options.seed;
    this.onChunkUnload = options.onChunkUnload;
    this.renderDistance = this.clampRenderDistance(
      options.renderDistance ?? DEFAULT_RENDER_DISTANCE,
    );

    this.worldGroup = new THREE.Group();
    this.worldGroup.name = 'WebCraftWorldChunks';
    this.scene.add(this.worldGroup);
    this.meshes = new ChunkMeshes(this.worldGroup, options.materials);

    this.requests = new ChunkRequests(options);
    this.rebuildSpiralOffsets();
  }

  // =========================================================================
  // Telemetry & Configuration
  // =========================================================================

  /** Total currently loaded 16×128×16 chunks. */
  public get loadedChunks(): number {
    return this.chunks.size;
  }

  /** Total active rendered 16×16×16 SubChunks containing at least one visible mesh pass. */
  public get loadedSubChunks(): number {
    return this.meshes.activeSections;
  }

  public getStats(): ChunkManagerStats {
    return {
      loadedChunks: this.chunks.size,
      loadedSubChunks: this.meshes.activeSections,
      pendingChunks: this.requests.size,
      pendingUploads: this.requests.readyCount + this.meshes.pendingCount,
      pendingRemeshes: this.remeshQueue.size,
      geometryUploads: this.meshes.uploads,
      rebuiltSections: this.rebuiltSections,
    };
  }

  public getSeed(): number {
    return this.seed;
  }

  public getRenderDistance(): number {
    return this.renderDistance;
  }

  public setRenderDistance(distance: number): void {
    const next = this.clampRenderDistance(distance);
    if (next === this.renderDistance) return;
    const shrinking = next < this.renderDistance;
    this.renderDistance = next;
    this.rebuildSpiralOffsets();
    if (shrinking && this.hasPlayerAnchor) {
      this.unloadDistantChunks(this.lastPlayerCx, this.lastPlayerCz);
    }
  }

  public setLoadSavedChunkHook(
    fn?: (cx: number, cz: number) => Promise<Uint8Array | null> | Uint8Array | null,
  ): void {
    this.requests.read = fn;
  }

  public setOnChunkUnloadHook(fn?: (chunk: Chunk) => void | Promise<void>): void {
    this.onChunkUnload = fn;
  }

  /** Registers an explicit raw chunk buffer override before chunk `(cx, cz)` loads. */
  public setSavedChunkOverride(cx: number, cz: number, raw: Uint8Array): void {
    this.requests.setOverride(chunkKey(cx, cz), raw);
  }

  /** Returns all currently loaded chunks marked `dirtySave = true` for autosave/manual save. */
  public getDirtyChunks(): Chunk[] {
    const dirty: Chunk[] = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.dirtySave) dirty.push(chunk);
    }
    return dirty;
  }

  /** Returns all currently loaded Chunk instances. */
  public getAllLoadedChunks(): Chunk[] {
    return Array.from(this.chunks.values());
  }

  public getChunk(cx: number, cz: number): Chunk | undefined {
    if (this.cachedChunk !== undefined && this.cachedCx === cx && this.cachedCz === cz) {
      return this.cachedChunk;
    }
    const chunk = this.chunks.get(chunkKey(cx, cz));
    if (chunk !== undefined) {
      this.cachedCx = cx;
      this.cachedCz = cz;
      this.cachedChunk = chunk;
    }
    return chunk;
  }

  public isChunkLoaded(cx: number, cz: number): boolean {
    if (this.cachedChunk !== undefined && this.cachedCx === cx && this.cachedCz === cz) {
      return true;
    }
    return this.chunks.has(chunkKey(cx, cz));
  }

  // =========================================================================
  // World Voxel Accessors (WorldLightAccessor & WorldMeshAccessor)
  // =========================================================================

  public getBlock(wx: number, wy: number, wz: number): BlockId {
    if (wy < MIN_Y || wy > MAX_Y) return BlockId.AIR;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return BlockId.AIR;
    return chunk.getBlock(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public getMeta(wx: number, wy: number, wz: number): number {
    if (wy < MIN_Y || wy > MAX_Y) return 0;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return 0;
    return chunk.getMeta(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public getSkyLight(wx: number, wy: number, wz: number): number {
    if (wy > MAX_Y) return 15;
    if (wy < MIN_Y) return 0;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return 15;
    return chunk.getSkyLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public setSkyLight(wx: number, wy: number, wz: number, value: number): void {
    if (wy < MIN_Y || wy > MAX_Y) return;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return;
    chunk.setSkyLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz), value);
  }

  public getBlockLight(wx: number, wy: number, wz: number): number {
    if (wy < MIN_Y || wy > MAX_Y) return 0;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return 0;
    return chunk.getBlockLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public setBlockLight(wx: number, wy: number, wz: number, value: number): void {
    if (wy < MIN_Y || wy > MAX_Y) return;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return;
    chunk.setBlockLight(worldToLocalCoord(wx), wy, worldToLocalCoord(wz), value);
  }

  public getLightByte(wx: number, wy: number, wz: number): number {
    if (wy > MAX_Y) return 0xf0;
    if (wy < MIN_Y) return 0x00;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return 0xf0;
    return chunk.getLightByte(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public getPower(wx: number, wy: number, wz: number): number {
    if (wy < MIN_Y || wy > MAX_Y) return 0;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return 0;
    return chunk.getPower(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public setPower(wx: number, wy: number, wz: number, value: number): void {
    this.setPowerBatched(wx, wy, wz, value, false);
  }

  public getBlockEntity(wx: number, wy: number, wz: number): BlockEntityData | undefined {
    if (wy < MIN_Y || wy > MAX_Y) return undefined;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return undefined;
    return chunk.getBlockEntity(worldToLocalCoord(wx), wy, worldToLocalCoord(wz));
  }

  public setBlockEntity(wx: number, wy: number, wz: number, entity: BlockEntityData | null): void {
    if (wy < MIN_Y || wy > MAX_Y) return;
    const chunk = this.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz));
    if (!chunk) return;
    chunk.setBlockEntity(worldToLocalCoord(wx), wy, worldToLocalCoord(wz), entity, true);
  }

  // =========================================================================
  // Priority Fast-Path for Local Edits & Batched Redstone Updates
  // =========================================================================

  private subChunkNumericKey(cx: number, cz: number, sy: number): number {
    return ((cx + 0x100000) * 0x200000 + (cz + 0x100000)) * 8 + sy;
  }

  private markSubChunkMap(
    target: Map<number, DirtySubChunkCoord>,
    cx: number,
    cz: number,
    sy: number,
  ): void {
    if (sy < 0 || sy >= SUBCHUNK_COUNT) return;
    if (!this.isChunkLoaded(cx, cz)) return;
    const k = this.subChunkNumericKey(cx, cz, sy);
    if (!target.has(k)) {
      target.set(k, { cx, cz, sy });
    }
  }

  private markVoxelBorderSubChunks(
    target: Map<number, DirtySubChunkCoord>,
    cx: number,
    cz: number,
    sy: number,
    lx: number,
    ly: number,
    lz: number,
  ): void {
    this.markSubChunkMap(target, cx, cz, sy);
    const dx = lx === 0 ? -1 : lx === 15 ? 1 : 0;
    const dy = ly === 0 ? -1 : ly === 15 ? 1 : 0;
    const dz = lz === 0 ? -1 : lz === 15 ? 1 : 0;

    if (dx !== 0) this.markSubChunkMap(target, cx + dx, cz, sy);
    if (dz !== 0) this.markSubChunkMap(target, cx, cz + dz, sy);
    if (dy !== 0) this.markSubChunkMap(target, cx, cz, sy + dy);
    if (dx !== 0 && dz !== 0) this.markSubChunkMap(target, cx + dx, cz + dz, sy);
    if (dx !== 0 && dy !== 0) this.markSubChunkMap(target, cx + dx, cz, sy + dy);
    if (dz !== 0 && dy !== 0) this.markSubChunkMap(target, cx, cz + dz, sy + dy);
    if (dx !== 0 && dy !== 0 && dz !== 0) this.markSubChunkMap(target, cx + dx, cz + dz, sy + dy);
  }

  /**
   * Immediately modifies the voxel at world `(wx, wy, wz)`, runs incremental
   * cross-chunk Sky + Block lighting, and synchronously rebuilds only the
   * affected 1–4 `16×16×16` SubChunks on the main thread (`< 1ms`).
   *
   * Never waits behind background terrain generation workers!
   */
  public setBlock(
    wx: number,
    wy: number,
    wz: number,
    blockId: BlockId | number,
    meta = 0,
  ): boolean {
    return this.setBlockBatched(wx, wy, wz, blockId, meta, false);
  }

  /**
   * Batched variant of `setBlock` for multi-block Redstone updates (e.g. Pistons pushing
   * up to 12 blocks or Redstone Lamp arrays).
   * When `deferRemesh = true`, queues lighting & SubChunk rebuilds until `flushDirtySubChunks()`
   * is called at the end of the Redstone tick so each SubChunk meshes at most once per tick.
   */
  public setBlockBatched(
    wx: number,
    wy: number,
    wz: number,
    blockId: BlockId | number,
    meta = 0,
    deferRemesh = false,
  ): boolean {
    if (wy < MIN_Y || wy > MAX_Y) return false;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return false;

    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const sy = worldYToSubChunkIndex(wy);
    const ly = worldYToLocalY(wy);

    const prevId = chunk.getBlock(lx, wy, lz);
    const prevMeta = chunk.getMeta(lx, wy, lz);
    const maskedMeta = meta & 0xff;
    if (prevId === blockId && prevMeta === maskedMeta) {
      return false;
    }

    // Safeguard: if placing a block into a high SubChunk while empty SubChunks exist
    // strictly below it, materialize those lower SubChunks with full skylight (15)
    // BEFORE `setBlock` flips `hasNonEmptyAbove` to true, so open sky beneath a newly
    // placed bridge/tower never collapses to 0!
    if (blockId !== BlockId.AIR && chunk.lit) {
      for (let belowSy = 0; belowSy < sy; belowSy++) {
        if (chunk.subChunks[belowSy] === null) {
          chunk.getOrCreateSubChunk(belowSy);
        }
      }
    }

    chunk.setBlock(lx, wy, lz, blockId, maskedMeta, true);

    const prevFilter = getBlockDef(prevId).lightFilter;
    const nextFilter = getBlockDef(blockId).lightFilter;
    const prevEmit = getBlockLightEmission(prevId, prevMeta);
    const nextEmit = getBlockLightEmission(blockId, maskedMeta);
    const opticalChanged = prevFilter !== nextFilter || prevEmit !== nextEmit;

    if (deferRemesh) {
      this.markVoxelBorderSubChunks(this.batchDirtySubChunks, cx, cz, sy, lx, ly, lz);
      if (opticalChanged) {
        this.batchLightCoords.set(`${wx},${wy},${wz}`, [wx, wy, wz]);
      }
      return true;
    }

    const dirtyMap = new Map<number, DirtySubChunkCoord>();
    this.markVoxelBorderSubChunks(dirtyMap, cx, cz, sy, lx, ly, lz);

    if (opticalChanged) {
      const lightDirty = updateLightingAt(this, wx, wy, wz);
      for (let i = 0; i < lightDirty.length; i++) {
        const c = lightDirty[i];
        this.markSubChunkMap(dirtyMap, c.cx, c.cz, c.sy);
      }
    }

    for (const coord of dirtyMap.values()) {
      this.remeshQueue.delete(`${coord.cx},${coord.cz},${coord.sy}`);
      this.rebuildSubChunkNow(coord.cx, coord.cz, coord.sy);
    }

    return true;
  }

  /**
   * Updates only block metadata at `(wx, wy, wz)` (and triggers dynamic lighting whenever
   * `getBlockLightEmission(id, meta)` changes — e.g. `REDSTONE_TORCH`, `LIGHTNING_ROD`,
   * berried `CAVE_VINES` 14↔0, or lit/stacked `CANDLE*` 0↔3/6/9/12), rebuilding synchronously.
   */
  public setMeta(wx: number, wy: number, wz: number, meta: number): boolean {
    return this.setMetaBatched(wx, wy, wz, meta, false);
  }

  /**
   * Batched variant of `setMeta` for Redstone component state transitions
   * (dust connections, repeaters, comparators, levers, torches, doors, pistons).
   */
  public setMetaBatched(
    wx: number,
    wy: number,
    wz: number,
    meta: number,
    deferRemesh = false,
  ): boolean {
    if (wy < MIN_Y || wy > MAX_Y) return false;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return false;

    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const maskedMeta = meta & 0xff;
    const prevMeta = chunk.getMeta(lx, wy, lz);
    if (prevMeta === maskedMeta) return false;

    const blockId = chunk.getBlock(lx, wy, lz);
    const sy = worldYToSubChunkIndex(wy);
    const ly = worldYToLocalY(wy);

    chunk.setMeta(lx, wy, lz, maskedMeta, true);

    const prevEmit = getBlockLightEmission(blockId, prevMeta);
    const nextEmit = getBlockLightEmission(blockId, maskedMeta);
    const lightChanged = prevEmit !== nextEmit;

    if (deferRemesh) {
      this.markVoxelBorderSubChunks(this.batchDirtySubChunks, cx, cz, sy, lx, ly, lz);
      if (lightChanged) {
        this.batchLightCoords.set(`${wx},${wy},${wz}`, [wx, wy, wz]);
      }
      return true;
    }

    const dirtyMap = new Map<number, DirtySubChunkCoord>();
    this.markVoxelBorderSubChunks(dirtyMap, cx, cz, sy, lx, ly, lz);

    if (lightChanged) {
      const lightDirty = updateLightingAt(this, wx, wy, wz);
      for (let i = 0; i < lightDirty.length; i++) {
        const c = lightDirty[i];
        this.markSubChunkMap(dirtyMap, c.cx, c.cz, c.sy);
      }
    }

    for (const coord of dirtyMap.values()) {
      this.remeshQueue.delete(`${coord.cx},${coord.cz},${coord.sy}`);
      this.rebuildSubChunkNow(coord.cx, coord.cz, coord.sy);
    }

    return true;
  }

  /**
   * Batched variant of `setPower` for Redstone network relaxation.
   * Only marks/rebuilds SubChunks when a visually signal-tinted block (`REDSTONE_DUST`)
   * changes power, avoiding unnecessary mesh rebuilds on hidden solid-block power bytes.
   */
  public setPowerBatched(
    wx: number,
    wy: number,
    wz: number,
    power: number,
    deferRemesh = false,
  ): boolean {
    if (wy < MIN_Y || wy > MAX_Y) return false;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return false;

    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const masked = power & 0xff;
    if (chunk.getPower(lx, wy, lz) === masked) return false;

    chunk.setPower(lx, wy, lz, masked, true);

    // Only blocks whose mesh geometry/tint depends on the `power` byte need a visual re-mesh
    const blockId = chunk.getBlock(lx, wy, lz);
    if (blockId !== BlockId.REDSTONE_DUST) {
      return true;
    }

    const sy = worldYToSubChunkIndex(wy);
    if (deferRemesh) {
      this.markSubChunkMap(this.batchDirtySubChunks, cx, cz, sy);
    } else {
      this.remeshQueue.delete(`${cx},${cz},${sy}`);
      this.rebuildSubChunkNow(cx, cz, sy);
    }
    return true;
  }

  /**
   * Flushes all deferred lighting updates and rebuilds every queued dirty SubChunk
   * ONCE synchronously at the end of a Redstone tick. Returns count of SubChunks rebuilt.
   */
  public flushDirtySubChunks(): number {
    if (this.batchLightCoords.size > 0) {
      const coords = Array.from(this.batchLightCoords.values());
      this.batchLightCoords.clear();
      for (let i = 0; i < coords.length; i++) {
        const [wx, wy, wz] = coords[i];
        const lightDirty = updateLightingAt(this, wx, wy, wz);
        for (let j = 0; j < lightDirty.length; j++) {
          const c = lightDirty[j];
          this.markSubChunkMap(this.batchDirtySubChunks, c.cx, c.cz, c.sy);
        }
      }
    }

    if (this.batchDirtySubChunks.size === 0) return 0;

    let rebuilt = 0;
    const toBuild = Array.from(this.batchDirtySubChunks.values());
    this.batchDirtySubChunks.clear();

    for (let i = 0; i < toBuild.length; i++) {
      const c = toBuild[i];
      this.remeshQueue.delete(`${c.cx},${c.cz},${c.sy}`);
      this.rebuildSubChunkNow(c.cx, c.cz, c.sy);
      rebuilt++;
    }
    return rebuilt;
  }

  /** Synchronously meshes and updates the Three.js meshes for one `16×16×16` SubChunk. */
  public rebuildSubChunkNow(cx: number, cz: number, sy: number): void {
    if (sy < 0 || sy >= SUBCHUNK_COUNT) return;
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return;
    const payload = meshSubChunk(chunk, sy, this);
    this.meshes.apply(payload);
    this.rebuiltSections++;
  }

  /** Schedules a SubChunk for amortized background main-thread re-meshing. */
  public queueSubChunkRemesh(cx: number, cz: number, sy: number): void {
    if (sy < 0 || sy >= SUBCHUNK_COUNT) return;
    if (!this.chunks.has(chunkKey(cx, cz))) return;
    const key = `${cx},${cz},${sy}`;
    if (!this.remeshQueue.has(key)) {
      this.remeshQueue.set(key, { cx, cz, sy });
    }
  }

  // =========================================================================
  // Spiral Streaming, Unloading & Startup Preload
  // =========================================================================

  /**
   * Per-frame streaming update called by `Game` with the player's world X/Z position.
   * Unloads distant chunks, schedules nearby chunks in spiral order, and runs
   * amortized border-stitch re-meshes within a strict frame budget.
   */
  public update(playerX: number, playerZ: number): void {
    if (this.disposed) return;

    const pcx = worldToChunkCoord(Math.floor(playerX));
    const pcz = worldToChunkCoord(Math.floor(playerZ));
    this.updatePlayerAnchor(pcx, pcz);
    this.requests.flushReady(2);
    this.scheduleSpiralLoads(pcx, pcz);
    const deadline = performance.now() + BORDER_REMESH_BUDGET_MS;
    this.processBorderRemeshBudget();
    this.meshes.compactUntil(deadline);
  }

  private updatePlayerAnchor(pcx: number, pcz: number): void {
    if (this.hasPlayerAnchor && pcx === this.lastPlayerCx && pcz === this.lastPlayerCz) return;
    this.lastPlayerCx = pcx;
    this.lastPlayerCz = pcz;
    this.hasPlayerAnchor = true;
    this.unloadDistantChunks(pcx, pcz);
    this.meshes.move(pcx, pcz);
  }

  /**
   * Pre-loads all chunks within `radius` chunks of `(worldX, worldZ)` (default radius 1,
   * i.e. 3×3 chunks around spawn) and resolves once they are mounted so the player
   * spawns onto solid terrain immediately.
   */
  public ensureSpawnChunksLoaded(worldX: number, worldZ: number, radius = 1): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const pcx = worldToChunkCoord(Math.floor(worldX));
    const pcz = worldToChunkCoord(Math.floor(worldZ));
    this.updatePlayerAnchor(pcx, pcz);
    const epoch = this.epoch;

    const waiters: Array<Promise<void>> = [];
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = chunkKey(cx, cz);
        if (this.chunks.has(key)) continue;

        waiters.push(this.requests.wait(cx, cz, () => {
          this.requestChunkLoad(cx, cz, dx * dx + dz * dz);
        }));
      }
    }

    if (waiters.length === 0) return Promise.resolve();
    return Promise.all(waiters).then(() => {
      if (epoch !== this.epoch) return;
      if (!this.isChunkLoaded(pcx, pcz)) {
        throw new Error(`出生区块 ${pcx},${pcz} 加载失败，请重试`);
      }
      // Flush any border-stitch re-meshes around spawn immediately
      this.processBorderRemeshBudget(16);
    });
  }

  /**
   * Resets the world to a brand-new seed (disposing all existing chunks & GPU meshes
   * and cancelling stale worker jobs).
   */
  public reset(
    newSeed: number,
    loadSavedChunk?: (cx: number, cz: number) => Promise<Uint8Array | null> | Uint8Array | null,
  ): void {
    this.epoch++;
    this.seed = newSeed;
    if (loadSavedChunk !== undefined) {
      this.requests.read = loadSavedChunk;
    }

    this.requests.clear();
    this.savedChunkKeys.clear();
    this.remeshQueue.clear();
    this.batchDirtySubChunks.clear();
    this.batchLightCoords.clear();

    this.meshes.clear();
    this.chunks.clear();
    this.cachedChunk = undefined;
    this.hasPlayerAnchor = false;
  }

  /** Permanently disposes all GPU geometries, scene meshes, and worker threads. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch++;
    this.requests.dispose();

    this.meshes.clear();
    this.chunks.clear();
    this.cachedChunk = undefined;
    this.remeshQueue.clear();
    this.batchDirtySubChunks.clear();
    this.batchLightCoords.clear();
    this.savedChunkKeys.clear();

    this.scene.remove(this.worldGroup);
  }

  // =========================================================================
  // Internal Streaming & GPU Mesh Management
  // =========================================================================

  private clampRenderDistance(d: number): number {
    return Math.max(MIN_RENDER_DISTANCE, Math.min(MAX_RENDER_DISTANCE, Math.round(d)));
  }

  private rebuildSpiralOffsets(): void {
    const r = this.renderDistance;
    const maxDistSq = (r + 0.5) * (r + 0.5);
    const list: SpiralOffset[] = [];

    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const distSq = dx * dx + dz * dz;
        if (distSq <= maxDistSq) {
          list.push({ dx, dz, distSq });
        }
      }
    }

    list.sort((a, b) => a.distSq - b.distSq || Math.abs(a.dx) + Math.abs(a.dz) - (Math.abs(b.dx) + Math.abs(b.dz)));
    this.spiralOffsets = list;
  }

  private unloadDistantChunks(pcx: number, pcz: number): void {
    const unloadRadius = this.renderDistance + 2;
    const unloadDistSq = unloadRadius * unloadRadius;

    for (const [key, chunk] of this.chunks.entries()) {
      const dx = chunk.cx - pcx;
      const dz = chunk.cz - pcz;
      if (dx * dx + dz * dz > unloadDistSq) {
        // Persist dirty chunk via SaveManager BEFORE removing/disposing
        if (this.onChunkUnload) {
          try {
            void this.onChunkUnload(chunk);
          } catch (err) {
            console.error(`[ChunkManager] onChunkUnload failed for ${key}:`, err);
          }
        }

        this.meshes.disposeColumn(key);
        this.chunks.delete(key);
        if (this.cachedChunk === chunk) {
          this.cachedChunk = undefined;
        }
        this.savedChunkKeys.delete(key);

        // Drop any queued border or batch re-meshes belonging to this unloaded chunk
        for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
          this.remeshQueue.delete(`${chunk.cx},${chunk.cz},${sy}`);
          this.batchDirtySubChunks.delete(this.subChunkNumericKey(chunk.cx, chunk.cz, sy));
        }
      }
    }

    this.requests.move(pcx, pcz, this.renderDistance + 1);
  }

  private scheduleSpiralLoads(pcx: number, pcz: number): void {
    if (this.requests.size >= MAX_IN_FLIGHT_CHUNKS) return;

    for (let i = 0; i < this.spiralOffsets.length; i++) {
      if (this.requests.size >= MAX_IN_FLIGHT_CHUNKS) break;
      const off = this.spiralOffsets[i];
      const cx = pcx + off.dx;
      const cz = pcz + off.dz;
      const key = chunkKey(cx, cz);

      if (this.chunks.has(key) || !this.requests.canStream(key)) continue;
      this.requestChunkLoad(cx, cz, off.distSq);
    }
  }

  private requestChunkLoad(cx: number, cz: number, priority: number): void {
    if (this.disposed || this.isChunkLoaded(cx, cz)) return;
    this.requests.request(cx, cz, this.seed, priority, (response, fromSave) => {
      this.handleWorkerComplete(response, fromSave);
    }, priority > 4);
  }

  private handleWorkerComplete(res: ChunkWorkerResponse, fromSave: boolean): void {
    const key = chunkKey(res.cx, res.cz);
    if (fromSave) this.savedChunkKeys.add(key);

    // Hydrate Chunk from worker's zero-copy transferred buffers
    const chunk = new Chunk(res.cx, res.cz);
    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const data = res.subChunks[sy];
      if (!data) continue;
      const sub = chunk.getOrCreateSubChunk(sy);
      sub.blocks.set(data.blocks);
      sub.meta.set(data.meta);
      sub.light.set(data.light);
      if (data.power !== null) {
        sub.ensurePower().set(data.power);
      }
      if (data.blockEntities.length > 0) {
        for (let i = 0; i < data.blockEntities.length; i++) {
          const [idx, be] = data.blockEntities[i];
          sub.blockEntities.set(idx, be);
        }
      }
      sub.nonEmptyCount = data.nonEmptyCount;
      sub.dirtyMesh = false;
    }
    chunk.generated = true;
    chunk.lit = true;
    chunk.dirtySave = false;

    this.chunks.set(key, chunk);

    // Mount worker-built SubChunk meshes immediately for instant terrain visibility
    for (let i = 0; i < res.meshes.length; i++) {
      this.meshes.apply(res.meshes[i]);
    }

    // Stitch Sky & Block lighting seamlessly across borders with already-loaded neighbors
    const lightDirty = propagateBorderLight(this, res.cx, res.cz);
    for (let i = 0; i < lightDirty.length; i++) {
      const c = lightDirty[i];
      this.queueSubChunkRemesh(c.cx, c.cz, c.sy);
    }

    // If this chunk OR any cardinal neighbor came from a saved edit (so its border blocks
    // may differ from the worker's procedural skirt), queue border-aware re-mesh!
    const neighbors: Array<[number, number]> = [
      [res.cx - 1, res.cz],
      [res.cx + 1, res.cz],
      [res.cx, res.cz - 1],
      [res.cx, res.cz + 1],
    ];
    let anySavedNeighbor = false;
    for (const [ncx, ncz] of neighbors) {
      const nKey = chunkKey(ncx, ncz);
      const nChunk = this.chunks.get(nKey);
      if (!nChunk) continue;
      if (fromSave || this.savedChunkKeys.has(nKey) || nChunk.dirtySave) {
        anySavedNeighbor = true;
        for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
          if (nChunk.subChunks[sy] !== null) {
            this.queueSubChunkRemesh(ncx, ncz, sy);
          }
        }
      }
    }
    if (fromSave || anySavedNeighbor) {
      for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
        if (chunk.subChunks[sy] !== null) {
          this.queueSubChunkRemesh(res.cx, res.cz, sy);
        }
      }
    }

  }

  private processBorderRemeshBudget(budgetMs = BORDER_REMESH_BUDGET_MS): void {
    if (this.remeshQueue.size === 0) return;
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();

    for (const [k, coord] of this.remeshQueue.entries()) {
      this.remeshQueue.delete(k);
      this.rebuildSubChunkNow(coord.cx, coord.cz, coord.sy);

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - start >= budgetMs) break;
    }
  }

  public prepareFrame(camera: THREE.PerspectiveCamera): void {
    this.meshes.prepareFrame(camera);
  }
}
