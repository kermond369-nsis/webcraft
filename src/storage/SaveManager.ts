import type {
  InventorySlot,
  RespawnPos,
  SavedAxolotl,
  SavedItemEntity,
  SavedPlayerVitals,
  SavedStatusEffect,
  Vec3,
  WorldSaveMeta,
} from '../core/types';
import { isValidStatusEffectId } from '../player/StatusEffects';
import { BlockId, getMaxStackSize } from '../voxel/BlockRegistry';
import { Chunk } from '../voxel/Chunk';

export const DB_NAME = 'webcraft_db';
export const DB_VERSION = 1;
export const WORLDS_STORE = 'worlds';
export const CHUNKS_STORE = 'chunks';

const SAVED_INVENTORY_SIZE = 36;
const SAVED_ARMOR_SIZE = 4;
const MAX_SAVED_DROPPED_ITEMS = 512;

export type ChunkCompressionEncoding = 'gzip' | 'raw';

interface StoredChunkRecord {
  key: string;
  worldId: string;
  cx: number;
  cz: number;
  encoding: ChunkCompressionEncoding;
  payload: Uint8Array;
  updatedAt: number;
}

function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length >= 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function cloneVec3(v: Vec3): Vec3 {
  return [Number(v[0]), Number(v[1]), Number(v[2])];
}

function sanitizeSlot(slot: Partial<InventorySlot> | null | undefined): InventorySlot {
  if (!slot) return { blockId: BlockId.AIR, count: 0 };
  const id = Math.floor(Number(slot.blockId));
  const rawCount = Math.floor(Number(slot.count));
  if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(rawCount) || rawCount <= 0) {
    return { blockId: BlockId.AIR, count: 0 };
  }
  const maxStack = getMaxStackSize(id);
  return {
    blockId: id,
    count: Math.max(1, Math.min(maxStack, rawCount)),
  };
}

function sanitizeVitals(raw: Partial<SavedPlayerVitals> | null | undefined): SavedPlayerVitals | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const maxHealth =
    Number.isFinite(raw.maxHealth) && (raw.maxHealth as number) > 0
      ? Math.min(40, Number(raw.maxHealth))
      : 20;
  const health = Number.isFinite(raw.health)
    ? Math.max(0, Math.min(maxHealth, Number(raw.health)))
    : maxHealth;
  const foodLevel = Number.isFinite(raw.foodLevel)
    ? Math.max(0, Math.min(20, Math.floor(Number(raw.foodLevel))))
    : 20;
  const saturation = Number.isFinite(raw.saturation)
    ? Math.max(0, Math.min(foodLevel, Number(raw.saturation)))
    : Math.min(foodLevel, 5);
  const exhaustion = Number.isFinite(raw.exhaustion)
    ? Math.max(0, Math.min(40, Number(raw.exhaustion)))
    : 0;
  const air = Number.isFinite(raw.air)
    ? Math.max(0, Math.min(300, Math.floor(Number(raw.air))))
    : 300;
  const fireTicks = Number.isFinite(raw.fireTicks)
    ? Math.max(0, Math.floor(Number(raw.fireTicks)))
    : 0;
  const freezeTicks = Number.isFinite(raw.freezeTicks)
    ? Math.max(0, Math.min(140, Math.floor(Number(raw.freezeTicks))))
    : 0;
  const absorption = Number.isFinite(raw.absorption)
    ? Math.max(0, Math.min(16, Number(raw.absorption)))
    : 0;

  return {
    health,
    maxHealth,
    absorption,
    foodLevel,
    saturation,
    exhaustion,
    air,
    fireTicks,
    freezeTicks,
  };
}

function sanitizeStatusEffects(
  raw: readonly (Partial<SavedStatusEffect> & { remainingTicks?: number })[] | null | undefined,
): SavedStatusEffect[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SavedStatusEffect[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || !isValidStatusEffectId(entry.id)) continue;
    const rawTicks = entry.durationTicks ?? entry.remainingTicks;
    const durationTicks = Math.floor(Number(rawTicks));
    if (!Number.isFinite(durationTicks) || durationTicks <= 0) continue;
    const amplifier = Number.isFinite(entry.amplifier)
      ? Math.max(0, Math.min(255, Math.floor(Number(entry.amplifier))))
      : 0;
    out.push({ id: entry.id, durationTicks, amplifier });
  }
  return out;
}

function sanitizeDroppedItems(
  raw: readonly Partial<SavedItemEntity>[] | null | undefined,
): SavedItemEntity[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SavedItemEntity[] = [];
  const limit = Math.min(raw.length, MAX_SAVED_DROPPED_ITEMS);
  for (let i = 0; i < limit; i++) {
    const entry = raw[i];
    if (!entry || !isFiniteVec3(entry.pos)) continue;
    const itemId = Math.floor(Number(entry.itemId));
    const count = Math.floor(Number(entry.count));
    if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(count) || count <= 0) {
      continue;
    }
    const maxStack = getMaxStackSize(itemId);
    const id =
      typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : `it_save_${i + 1}`;
    const ageTicks = Number.isFinite(entry.ageTicks)
      ? Math.max(0, Math.floor(Number(entry.ageTicks)))
      : 0;
    const item: SavedItemEntity = {
      id,
      itemId,
      count: Math.max(1, Math.min(maxStack, count)),
      pos: cloneVec3(entry.pos),
      ageTicks,
    };
    if (isFiniteVec3(entry.vel)) {
      item.vel = cloneVec3(entry.vel);
    }
    if (Number.isFinite(entry.pickupDelayTicks)) {
      item.pickupDelayTicks = Math.max(0, Math.floor(Number(entry.pickupDelayTicks)));
    }
    out.push(item);
  }
  return out;
}

function sanitizeRespawnPos(raw: RespawnPos | Vec3 | null | undefined): RespawnPos | undefined {
  if (!raw) return undefined;
  if (isFiniteVec3(raw)) {
    return { pos: cloneVec3(raw) };
  }
  if (typeof raw === 'object' && isFiniteVec3(raw.pos)) {
    const out: RespawnPos = { pos: cloneVec3(raw.pos) };
    if (isFiniteVec3(raw.bedPos)) {
      out.bedPos = cloneVec3(raw.bedPos);
    }
    return out;
  }
  return undefined;
}

function sanitizeEntities(
  raw: readonly SavedAxolotl[] | null | undefined,
): SavedAxolotl[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SavedAxolotl[] = [];
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i];
    if (!e || !isFiniteVec3(e.pos)) continue;
    out.push({
      id: typeof e.id === 'string' && e.id.length > 0 ? e.id : `ax_save_${i + 1}`,
      pos: cloneVec3(e.pos),
      yaw: Number.isFinite(e.yaw) ? Number(e.yaw) : 0,
      morph: e.morph,
      inWater: e.inWater === true,
    });
  }
  return out;
}

/**
 * Sanitizes and deep-clones `WorldSaveMeta` for both IndexedDB writes and backward-compatible
 * v1 reads:
 * - Strictly preserves 36-slot `inventory`
 * - Normalizes 4-slot `armor` and auto-migrates legacy `wearingSnowBoots === true` into slot 3
 * - Keeps `wearingSnowBoots` synced with `armor[3]`
 * - Safely normalizes optional `vitals`, `statusEffects`, `droppedItems`, `respawnPos`, `entities`
 */
export function sanitizeWorldSaveMeta(meta: WorldSaveMeta): WorldSaveMeta {
  const inventory: InventorySlot[] = Array.from({ length: SAVED_INVENTORY_SIZE }, (_, i) =>
    sanitizeSlot(Array.isArray(meta.inventory) ? meta.inventory[i] : undefined),
  );

  let armor: InventorySlot[] | undefined;
  if (Array.isArray(meta.armor)) {
    armor = Array.from({ length: SAVED_ARMOR_SIZE }, (_, i) => sanitizeSlot(meta.armor?.[i]));
  } else if (meta.wearingSnowBoots === true) {
    // Seamless legacy Phase 4 save migration -> armor slot 3 (boots)
    armor = [
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.LEATHER_BOOTS, count: 1 },
    ];
  }

  const wearingSnowBoots = armor
    ? armor[3].blockId === BlockId.LEATHER_BOOTS && armor[3].count > 0
    : meta.wearingSnowBoots === true;

  const vitals = sanitizeVitals(meta.vitals);
  const statusEffects = sanitizeStatusEffects(meta.statusEffects);
  const droppedItems = sanitizeDroppedItems(meta.droppedItems);
  const respawnPos = sanitizeRespawnPos(meta.respawnPos);
  const entities = sanitizeEntities(meta.entities);

  const scheduledTicks = Array.isArray(meta.scheduledTicks)
    ? meta.scheduledTicks.map((tick) => ({
        ...tick,
        payload: tick.payload ? { ...tick.payload } : undefined,
      }))
    : [];

  const sanitized: WorldSaveMeta = {
    ...meta,
    playerPos: isFiniteVec3(meta.playerPos) ? cloneVec3(meta.playerPos) : [0, 20, 0],
    inventory,
    scheduledTicks,
    wearingSnowBoots,
  };

  if (armor !== undefined) {
    sanitized.armor = armor;
  } else {
    delete sanitized.armor;
  }
  if (vitals !== undefined) {
    sanitized.vitals = vitals;
  } else {
    delete sanitized.vitals;
  }
  if (statusEffects !== undefined) {
    sanitized.statusEffects = statusEffects;
  } else {
    delete sanitized.statusEffects;
  }
  if (droppedItems !== undefined) {
    sanitized.droppedItems = droppedItems;
  } else {
    delete sanitized.droppedItems;
  }
  if (respawnPos !== undefined) {
    sanitized.respawnPos = respawnPos;
  } else {
    delete sanitized.respawnPos;
  }
  if (entities !== undefined) {
    sanitized.entities = entities;
  } else {
    delete sanitized.entities;
  }

  return sanitized;
}

/** Formats the composite IndexedDB key for a chunk record. */
export function formatSavedChunkKey(worldId: string, cx: number, cz: number): string {
  return `${worldId}:${cx}:${cz}`;
}

/**
 * Compresses raw bytes using browser-native CompressionStream('gzip'),
 * gracefully falling back to uncompressed raw storage if unavailable.
 */
export async function compressBytes(
  raw: Uint8Array,
): Promise<{ encoding: ChunkCompressionEncoding; payload: Uint8Array }> {
  if (typeof CompressionStream === 'undefined' || typeof Response === 'undefined') {
    return { encoding: 'raw', payload: raw.slice() };
  }

  try {
    // Copy to ensure a standard ArrayBuffer backing store (avoids SharedArrayBuffer issues)
    const copy = raw.slice();
    const stream = new Response(copy).body?.pipeThrough(new CompressionStream('gzip'));
    if (!stream) {
      return { encoding: 'raw', payload: copy };
    }
    const compressedBuf = await new Response(stream).arrayBuffer();
    return { encoding: 'gzip', payload: new Uint8Array(compressedBuf) };
  } catch {
    return { encoding: 'raw', payload: raw.slice() };
  }
}

/**
 * Decompresses stored chunk bytes according to their recorded encoding.
 */
export async function decompressBytes(
  payload: Uint8Array,
  encoding: ChunkCompressionEncoding,
): Promise<Uint8Array> {
  if (encoding === 'raw') {
    return payload.slice();
  }
  if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
    throw new Error('DecompressionStream("gzip") is unavailable in this environment.');
  }

  const copy = payload.slice();
  const stream = new Response(copy).body?.pipeThrough(new DecompressionStream('gzip'));
  if (!stream) {
    throw new Error('Failed to create gzip decompression stream.');
  }
  const decompressedBuf = await new Response(stream).arrayBuffer();
  return new Uint8Array(decompressedBuf);
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * IndexedDB persistence layer for WebCraft (`webcraft_db` v1).
 *
 * Object stores:
 * - `worlds` (keyPath: `'id'`): stores `WorldSaveMeta` including `scheduledTicks`,
 *   optional `vitals`, 4-slot `armor`, `statusEffects`, `droppedItems`, and `respawnPos`
 * - `chunks` (keyPath: `'key'`, format `${worldId}:${cx}:${cz}`): stores gzip-compressed
 *   binary `Chunk.serializeRaw()` payloads (`blocks`, `meta`, optional `power`, `blockEntities`).
 */
export class SaveManager {
  private db: IDBDatabase | null = null;
  private initPromise: Promise<void> | null = null;
  private writeTail: Promise<void> = Promise.resolve();
  private readonly pendingChunks = new Map<string, StoredChunkRecord>();

  public isInitialized(): boolean {
    return this.db !== null;
  }

  public async init(): Promise<void> {
    if (this.db !== null) return;
    if (this.initPromise !== null) return this.initPromise;

    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB is not available in this browser environment.');
    }

    this.initPromise = new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(WORLDS_STORE)) {
          db.createObjectStore(WORLDS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const chunkStore = db.createObjectStore(CHUNKS_STORE, { keyPath: 'key' });
          chunkStore.createIndex('by_world', 'worldId', { unique: false });
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
          this.initPromise = null;
        };
        resolve();
      };

      request.onerror = () => {
        this.initPromise = null;
        reject(request.error ?? new Error('Failed to open webcraft_db'));
      };
    });

    return this.initPromise;
  }

  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) {
      await this.init();
    }
    if (!this.db) {
      throw new Error('SaveManager database is not open.');
    }
    return this.db;
  }

  // Reserve the write order before compression. A failed write must not block a retry.
  private queueWrite(write: () => Promise<void>): Promise<void> {
    const result = this.writeTail.then(write);
    this.writeTail = result.catch(() => {});
    return result;
  }

  public async loadWorldMeta(worldId: string): Promise<WorldSaveMeta | null> {
    const db = await this.ensureDb();
    const tx = db.transaction(WORLDS_STORE, 'readonly');
    const store = tx.objectStore(WORLDS_STORE);
    const result = await requestToPromise<WorldSaveMeta | undefined>(store.get(worldId));
    if (!result) return null;

    return sanitizeWorldSaveMeta(result);
  }

  public async saveWorldMeta(meta: WorldSaveMeta): Promise<void> {
    await this.saveDirtyChunks(meta.id, [], meta);
  }

  public async listWorlds(): Promise<WorldSaveMeta[]> {
    const db = await this.ensureDb();
    const tx = db.transaction(WORLDS_STORE, 'readonly');
    const worlds = await requestToPromise<WorldSaveMeta[]>(
      tx.objectStore(WORLDS_STORE).getAll(),
    );
    return worlds
      .map((w) => sanitizeWorldSaveMeta(w))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  /**
   * Loads and decompresses raw binary chunk data (`Chunk.serializeRaw()` format)
   * for `(worldId, cx, cz)`, or returns `null` if the chunk has not been saved.
   */
  public async loadChunkData(
    worldId: string,
    cx: number,
    cz: number,
  ): Promise<Uint8Array | null> {
    const key = formatSavedChunkKey(worldId, cx, cz);
    // The worker takes ownership of the returned buffer. Keep the queued snapshot intact.
    const pending = this.pendingChunks.get(key);
    if (pending) return pending.payload.slice();

    const db = await this.ensureDb();
    const tx = db.transaction(CHUNKS_STORE, 'readonly');
    const record = await requestToPromise<StoredChunkRecord | undefined>(
      tx.objectStore(CHUNKS_STORE).get(key),
    );
    if (!record || !record.payload) return null;

    const bytes =
      record.payload instanceof Uint8Array
        ? record.payload
        : new Uint8Array(record.payload as ArrayBuffer);
    return decompressBytes(bytes, record.encoding ?? 'gzip');
  }

  /**
   * Convenience helper that loads and hydrates a `Chunk` instance from IndexedDB.
   */
  public async loadChunk(worldId: string, cx: number, cz: number): Promise<Chunk | null> {
    const raw = await this.loadChunkData(worldId, cx, cz);
    if (!raw) return null;
    return Chunk.fromRaw(cx, cz, raw);
  }

  /**
   * Serializes, compresses (gzip), and persists a single `Chunk` to IndexedDB.
   * Clears `chunk.dirtySave` atomically against concurrent edits.
   */
  public async saveChunkData(worldId: string, chunk: Chunk): Promise<void> {
    const raw = chunk.serializeRaw();
    const wasDirty = chunk.dirtySave;
    // Clear dirty flag before async I/O so any edit occurring during save re-marks it dirty
    chunk.dirtySave = false;

    try {
      await this.writeSnapshot(worldId, [{ cx: chunk.cx, cz: chunk.cz, raw }]);
    } catch (err) {
      if (wasDirty) {
        chunk.dirtySave = true;
      }
      throw err;
    }
  }

  /**
   * Persists pre-serialized raw chunk bytes (`Chunk.serializeRaw()` output).
   */
  public async saveChunkRaw(
    worldId: string,
    cx: number,
    cz: number,
    raw: Uint8Array,
  ): Promise<void> {
    await this.writeSnapshot(worldId, [{ cx, cz, raw: raw.slice() }]);
  }

  /**
   * Compresses and batch-saves all chunks in `chunks` that have `dirtySave === true`
   * together with optional player/world metadata in a single IndexedDB transaction.
   *
   * @returns Number of dirty chunks persisted.
   */
  public async saveDirtyChunks(
    worldId: string,
    chunks: Iterable<Chunk>,
    meta?: WorldSaveMeta,
  ): Promise<number> {
    const dirty = Array.from(chunks).filter((chunk) => chunk.dirtySave);
    if (!dirty.length && !meta) return 0;
    const entries = dirty.map((chunk) => ({
      cx: chunk.cx,
      cz: chunk.cz,
      raw: chunk.serializeRaw(),
    }));
    for (const chunk of dirty) chunk.dirtySave = false;

    try {
      await this.writeSnapshot(worldId, entries, meta);
      return dirty.length;
    } catch (err) {
      for (const chunk of dirty) chunk.dirtySave = true;
      throw err;
    }
  }

  private writeSnapshot(
    worldId: string,
    entries: Array<{ cx: number; cz: number; raw: Uint8Array }>,
    meta?: WorldSaveMeta,
  ): Promise<void> {
    const updatedAt = Date.now();
    const world = meta && { ...sanitizeWorldSaveMeta(meta), updatedAt };
    // Capture older candidates before staging this snapshot. Retry only failures
    // still pending when this write reaches the front of the queue.
    const retries = world ? this.pendingForWorld(worldId) : [];
    const records: StoredChunkRecord[] = [];
    for (const { cx, cz, raw } of entries) {
      const key = formatSavedChunkKey(worldId, cx, cz);
      const record: StoredChunkRecord = {
        key, worldId, cx, cz, encoding: 'raw', payload: raw, updatedAt,
      };
      this.pendingChunks.set(key, record);
      records.push(record);
    }

    return this.queueWrite(async () => {
      const db = await this.ensureDb();
      for (const record of retries) {
        if (this.pendingChunks.get(record.key) === record) records.push(record);
      }
      const compressed = await Promise.all(
        records.map(async (record) => ({
          ...record,
          ...(await compressBytes(record.payload)),
        })),
      );
      const stores = world ? [WORLDS_STORE, CHUNKS_STORE] : [CHUNKS_STORE];
      const tx = db.transaction(stores, 'readwrite');
      try {
        if (world) tx.objectStore(WORLDS_STORE).put(world);
        const store = tx.objectStore(CHUNKS_STORE);
        for (const record of compressed) store.put(record);
      } catch (err) {
        tx.abort();
        throw err;
      }
      await transactionDone(tx);
      this.clearPending(records);
    });
  }

  private pendingForWorld(worldId: string): StoredChunkRecord[] {
    return Array.from(this.pendingChunks.values()).filter((record) => record.worldId === worldId);
  }

  private clearPending(records: StoredChunkRecord[]): void {
    for (const record of records) {
      if (this.pendingChunks.get(record.key) === record) {
        this.pendingChunks.delete(record.key);
      }
    }
  }

  /**
   * Deletes a world's metadata and all associated chunk records from IndexedDB.
   */
  public deleteWorld(worldId: string): Promise<void> {
    const pending = this.pendingForWorld(worldId);
    return this.queueWrite(async () => {
      await this.deleteWorldRecords(worldId);
      this.clearPending(pending);
    });
  }

  private async deleteWorldRecords(worldId: string): Promise<void> {
    const db = await this.ensureDb();
    const tx = db.transaction([WORLDS_STORE, CHUNKS_STORE], 'readwrite');
    tx.objectStore(WORLDS_STORE).delete(worldId);

    const chunkStore = tx.objectStore(CHUNKS_STORE);
    const cursorReq = chunkStore.indexNames.contains('by_world')
      ? chunkStore.index('by_world').openCursor(IDBKeyRange.only(worldId))
      : chunkStore.openCursor(IDBKeyRange.bound(`${worldId}:`, `${worldId}:\uffff`));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    await transactionDone(tx);
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.initPromise = null;
    }
  }
}
