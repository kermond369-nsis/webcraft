import type { WorldSaveMeta } from '../core/types';
import { Chunk } from '../voxel/Chunk';

export const DB_NAME = 'webcraft_db';
export const DB_VERSION = 1;
export const WORLDS_STORE = 'worlds';
export const CHUNKS_STORE = 'chunks';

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
 * - `worlds` (keyPath: `'id'`): stores `WorldSaveMeta` including `scheduledTicks`
 * - `chunks` (keyPath: `'key'`, format `${worldId}:${cx}:${cz}`): stores gzip-compressed
 *   binary `Chunk.serializeRaw()` payloads (`blocks`, `meta`, optional `power`, `blockEntities`).
 */
export class SaveManager {
  private db: IDBDatabase | null = null;
  private initPromise: Promise<void> | null = null;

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

  public async loadWorldMeta(worldId: string): Promise<WorldSaveMeta | null> {
    const db = await this.ensureDb();
    const tx = db.transaction(WORLDS_STORE, 'readonly');
    const store = tx.objectStore(WORLDS_STORE);
    const result = await requestToPromise<WorldSaveMeta | undefined>(store.get(worldId));
    if (!result) return null;

    // Ensure scheduledTicks is always present for Phase 2 compatibility
    return {
      ...result,
      scheduledTicks: Array.isArray(result.scheduledTicks) ? result.scheduledTicks : [],
    };
  }

  public async saveWorldMeta(meta: WorldSaveMeta): Promise<void> {
    const db = await this.ensureDb();
    const record: WorldSaveMeta = {
      ...meta,
      updatedAt: Date.now(),
      playerPos: [meta.playerPos[0], meta.playerPos[1], meta.playerPos[2]],
      inventory: meta.inventory.map((slot) => ({
        blockId: slot.blockId,
        count: slot.count,
      })),
      scheduledTicks: (meta.scheduledTicks ?? []).map((tick) => ({
        ...tick,
        payload: tick.payload ? { ...tick.payload } : undefined,
      })),
    };

    const tx = db.transaction(WORLDS_STORE, 'readwrite');
    tx.objectStore(WORLDS_STORE).put(record);
    await transactionDone(tx);
  }

  public async listWorlds(): Promise<WorldSaveMeta[]> {
    const db = await this.ensureDb();
    const tx = db.transaction(WORLDS_STORE, 'readonly');
    const worlds = await requestToPromise<WorldSaveMeta[]>(
      tx.objectStore(WORLDS_STORE).getAll(),
    );
    return worlds
      .map((w) => ({
        ...w,
        scheduledTicks: Array.isArray(w.scheduledTicks) ? w.scheduledTicks : [],
      }))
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
    const db = await this.ensureDb();
    const key = formatSavedChunkKey(worldId, cx, cz);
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
    const db = await this.ensureDb();
    const raw = chunk.serializeRaw();
    const wasDirty = chunk.dirtySave;
    // Clear dirty flag before async I/O so any edit occurring during save re-marks it dirty
    chunk.dirtySave = false;

    try {
      const { encoding, payload } = await compressBytes(raw);
      const record: StoredChunkRecord = {
        key: formatSavedChunkKey(worldId, chunk.cx, chunk.cz),
        worldId,
        cx: chunk.cx,
        cz: chunk.cz,
        encoding,
        payload,
        updatedAt: Date.now(),
      };

      const tx = db.transaction(CHUNKS_STORE, 'readwrite');
      tx.objectStore(CHUNKS_STORE).put(record);
      await transactionDone(tx);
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
    const db = await this.ensureDb();
    const { encoding, payload } = await compressBytes(raw);
    const record: StoredChunkRecord = {
      key: formatSavedChunkKey(worldId, cx, cz),
      worldId,
      cx,
      cz,
      encoding,
      payload,
      updatedAt: Date.now(),
    };

    const tx = db.transaction(CHUNKS_STORE, 'readwrite');
    tx.objectStore(CHUNKS_STORE).put(record);
    await transactionDone(tx);
  }

  /**
   * Compresses and batch-saves all chunks in `chunks` that have `dirtySave === true`
   * inside a single IndexedDB write transaction.
   *
   * @returns Number of dirty chunks persisted.
   */
  public async saveDirtyChunks(
    worldId: string,
    chunks: Iterable<Chunk>,
  ): Promise<number> {
    const dirtyEntries: Array<{ chunk: Chunk; raw: Uint8Array }> = [];
    for (const chunk of chunks) {
      if (chunk.dirtySave) {
        dirtyEntries.push({ chunk, raw: chunk.serializeRaw() });
        chunk.dirtySave = false;
      }
    }

    if (dirtyEntries.length === 0) return 0;

    try {
      const db = await this.ensureDb();
      const now = Date.now();
      const compressedRecords: StoredChunkRecord[] = await Promise.all(
        dirtyEntries.map(async ({ chunk, raw }) => {
          const { encoding, payload } = await compressBytes(raw);
          return {
            key: formatSavedChunkKey(worldId, chunk.cx, chunk.cz),
            worldId,
            cx: chunk.cx,
            cz: chunk.cz,
            encoding,
            payload,
            updatedAt: now,
          };
        }),
      );

      const tx = db.transaction(CHUNKS_STORE, 'readwrite');
      const store = tx.objectStore(CHUNKS_STORE);
      for (const record of compressedRecords) {
        store.put(record);
      }
      await transactionDone(tx);
      return compressedRecords.length;
    } catch (err) {
      for (const { chunk } of dirtyEntries) {
        chunk.dirtySave = true;
      }
      throw err;
    }
  }

  /**
   * Deletes a world's metadata and all associated chunk records from IndexedDB.
   */
  public async deleteWorld(worldId: string): Promise<void> {
    const db = await this.ensureDb();
    const tx = db.transaction([WORLDS_STORE, CHUNKS_STORE], 'readwrite');
    tx.objectStore(WORLDS_STORE).delete(worldId);

    const chunkStore = tx.objectStore(CHUNKS_STORE);
    await new Promise<void>((resolve, reject) => {
      let cursorReq: IDBRequest<IDBCursorWithValue | null>;
      if (chunkStore.indexNames.contains('by_world')) {
        cursorReq = chunkStore.index('by_world').openCursor(IDBKeyRange.only(worldId));
      } else {
        cursorReq = chunkStore.openCursor(
          IDBKeyRange.bound(`${worldId}:`, `${worldId}:\uffff`),
        );
      }

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          resolve();
        }
      };
      cursorReq.onerror = () =>
        reject(cursorReq.error ?? new Error('Failed deleting world chunks'));
    });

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
