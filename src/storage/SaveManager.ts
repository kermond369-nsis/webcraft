import type {
  InventorySlot,
  RespawnPos,
  SavedAxolotl,
  SavedItemEntity,
  SavedPlayerVitals,
  SavedStatusEffect,
  ScheduledTickData,
  Vec3,
  WorldSaveMeta,
} from '../core/types';
import { isValidStatusEffectId } from '../player/StatusEffects';
import { BlockId, getMaxStackSize } from '../voxel/BlockRegistry';
import { Chunk, ChunkFormatError, validateChunkRaw } from '../voxel/Chunk';

export const DB_NAME = 'webcraft_db';
export const DB_VERSION = 1;
export const WORLDS_STORE = 'worlds';
export const CHUNKS_STORE = 'chunks';

const SAVED_INVENTORY_SIZE = 36;
const SAVED_ARMOR_SIZE = 4;
const MAX_SAVED_DROPPED_ITEMS = 512;

export type ChunkCompressionEncoding = 'gzip' | 'raw';

export type SaveManagerErrorCode =
  | 'not-available'
  | 'open-failed'
  | 'permission-denied'
  | 'read-failed'
  | 'write-failed'
  | 'delete-failed'
  | 'corrupt-world'
  | 'corrupt-chunk'
  | 'unsupported-chunk-version';

/** Typed persistence failure so callers can distinguish missing data from denied or corrupt data. */
export class SaveManagerError extends Error {
  public readonly code: SaveManagerErrorCode;
  public readonly cause?: unknown;

  constructor(code: SaveManagerErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'SaveManagerError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

interface StoredChunkRecord {
  key: string;
  worldId: string;
  cx: number;
  cz: number;
  encoding: ChunkCompressionEncoding;
  payload: Uint8Array;
  updatedAt: number;
}

interface PendingChunkEntry {
  record: StoredChunkRecord;
  failed: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Recursively copies save data so later caller edits cannot alter queued snapshots. */
function clonePlainValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainValue(item)) as T;
  }
  if (value instanceof Uint8Array) {
    return value.slice() as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    Object.defineProperty(out, key, {
      value: clonePlainValue((value as Record<string, unknown>)[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out as T;
}

function errorName(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'name' in error) {
    return String((error as { name?: unknown }).name ?? '');
  }
  return '';
}

function normalizeSaveError(
  error: unknown,
  fallback: SaveManagerErrorCode,
  message: string,
): SaveManagerError {
  if (error instanceof SaveManagerError) return error;
  const name = errorName(error);
  const code: SaveManagerErrorCode =
    name === 'NotAllowedError' || name === 'SecurityError' ? 'permission-denied' : fallback;
  const detail = error instanceof Error && error.message ? `: ${error.message}` : '';
  return new SaveManagerError(code, `${message}${detail}`, error);
}

function wrapChunkFormatError(error: unknown, context: string): SaveManagerError {
  if (error instanceof SaveManagerError) return error;
  if (error instanceof ChunkFormatError) {
    const code: SaveManagerErrorCode =
      error.reason === 'unsupported-version' ? 'unsupported-chunk-version' : 'corrupt-chunk';
    return new SaveManagerError(code, `${context}: ${error.message}`, error);
  }
  return new SaveManagerError('corrupt-chunk', context, error);
}

function corruptWorld(message: string): SaveManagerError {
  return new SaveManagerError('corrupt-world', `Corrupt saved world metadata: ${message}`);
}

function validateScheduledTicks(raw: unknown): void {
  if (!Array.isArray(raw)) throw corruptWorld('scheduledTicks must be an array');
  for (let i = 0; i < raw.length; i++) {
    const tick = raw[i];
    if (!isPlainRecord(tick)) throw corruptWorld(`scheduledTicks[${i}] must be an object`);
    for (const field of ['x', 'y', 'z', 'targetTick', 'priority', 'seqId', 'blockId'] as const) {
      if (typeof tick[field] !== 'number' || !Number.isFinite(tick[field])) {
        throw corruptWorld(`scheduledTicks[${i}].${field} must be finite`);
      }
    }
    if (tick.payload !== undefined && !isPlainRecord(tick.payload)) {
      throw corruptWorld(`scheduledTicks[${i}].payload must be an object`);
    }
  }
}

/**
 * Rejects records that cannot represent a saved world without risking a silent
 * overwrite. Optional legacy and future fields (for example `worldTick`) pass through.
 */
function validateStoredWorld(value: unknown, expectedId: string): asserts value is WorldSaveMeta {
  if (!isPlainRecord(value)) throw corruptWorld('record must be an object');
  if (typeof value.id !== 'string' || value.id.length === 0) {
    throw corruptWorld('id must be a non-empty string');
  }
  if (value.id !== expectedId) throw corruptWorld('record id does not match the request');
  if (typeof value.seed !== 'number' || !Number.isFinite(value.seed)) {
    throw corruptWorld('seed must be finite');
  }
  if (value.name !== undefined && typeof value.name !== 'string') {
    throw corruptWorld('name must be a string');
  }
  if (value.gameMode !== undefined && typeof value.gameMode !== 'string') {
    throw corruptWorld('gameMode must be a string');
  }
  if (value.wearingSnowBoots !== undefined && typeof value.wearingSnowBoots !== 'boolean') {
    throw corruptWorld('wearingSnowBoots must be a boolean');
  }
  for (const field of [
    'createdAt',
    'updatedAt',
    'playerYaw',
    'playerPitch',
    'renderDistance',
    'worldTime',
    'hotbarIndex',
  ] as const) {
    if (value[field] !== undefined && (typeof value[field] !== 'number' || !Number.isFinite(value[field]))) {
      throw corruptWorld(`${field} must be finite`);
    }
  }
  if (value.playerPos !== undefined && !isFiniteVec3(value.playerPos)) {
    throw corruptWorld('playerPos must be a finite vector');
  }
  if (value.inventory !== undefined && !Array.isArray(value.inventory)) {
    throw corruptWorld('inventory must be an array');
  }
  if (value.armor !== undefined && !Array.isArray(value.armor)) {
    throw corruptWorld('armor must be an array');
  }
  if (value.scheduledTicks !== undefined) {
    validateScheduledTicks(value.scheduledTicks);
  }
  for (const field of ['statusEffects', 'droppedItems', 'entities'] as const) {
    if (value[field] !== undefined && !Array.isArray(value[field])) {
      throw corruptWorld(`${field} must be an array`);
    }
  }
  if (value.vitals !== undefined && !isPlainRecord(value.vitals)) {
    throw corruptWorld('vitals must be an object');
  }
  if (value.respawnPos !== undefined) {
    const raw = value.respawnPos;
    const valid =
      isFiniteVec3(raw) ||
      (isPlainRecord(raw) && isFiniteVec3((raw as { pos?: unknown }).pos));
    if (!valid) throw corruptWorld('respawnPos must contain a finite position');
  }
}

/**
 * Validates a stored chunk record and returns its still-encoded payload.
 * The record is never deleted or rewritten here, so a rejected read preserves the original.
 */
function decodeStoredChunkRecord(
  value: unknown,
  expected: { key: string; worldId: string; cx: number; cz: number },
): { encoding: ChunkCompressionEncoding; payload: Uint8Array } {
  const fail = (message: string): never => {
    throw new SaveManagerError('corrupt-chunk', `Corrupt saved chunk ${expected.key}: ${message}`);
  };
  if (!isPlainRecord(value)) return fail('record must be an object');
  if (value.key !== expected.key || value.worldId !== expected.worldId) {
    return fail('record key or worldId does not match the request');
  }
  if (value.cx !== expected.cx || value.cz !== expected.cz) {
    return fail('record coordinates do not match the request');
  }
  const encoding = value.encoding === undefined ? 'gzip' : value.encoding;
  if (encoding !== 'gzip' && encoding !== 'raw') {
    return fail(`unsupported encoding ${String(encoding)}`);
  }
  const rawPayload = value.payload;
  let payload: Uint8Array;
  if (rawPayload instanceof Uint8Array) {
    payload = rawPayload;
  } else if (rawPayload instanceof ArrayBuffer) {
    payload = new Uint8Array(rawPayload);
  } else {
    return fail('payload must be binary');
  }
  if (payload.byteLength === 0) return fail('payload is empty');
  return { encoding, payload };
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

  const scheduledTicks: ScheduledTickData[] = Array.isArray(meta.scheduledTicks)
    ? meta.scheduledTicks
        .filter((tick): tick is ScheduledTickData => isPlainRecord(tick))
        .map((tick) => clonePlainValue(tick))
    : [];

  const gameTick = Number.isSafeInteger(meta.gameTick) && meta.gameTick >= 0 ? meta.gameTick : 0;
  const sanitized: WorldSaveMeta = {
    ...clonePlainValue(meta),
    gameTick,
    worldTick: meta.worldTick !== undefined && Number.isSafeInteger(meta.worldTick) && meta.worldTick >= 0
      ? meta.worldTick : gameTick,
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
  if (encoding !== 'gzip') {
    throw new SaveManagerError('corrupt-chunk', `Unsupported saved chunk encoding: ${String(encoding)}`);
  }
  if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
    throw new Error('DecompressionStream("gzip") is unavailable in this environment.');
  }

  try {
    const copy = payload.slice();
    const stream = new Response(copy).body?.pipeThrough(new DecompressionStream('gzip'));
    if (!stream) {
      throw new Error('Failed to create gzip decompression stream.');
    }
    const decompressedBuf = await new Response(stream).arrayBuffer();
    return new Uint8Array(decompressedBuf);
  } catch (err) {
    throw new SaveManagerError('corrupt-chunk', 'Failed to decompress saved chunk payload', err);
  }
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
  private readonly pendingChunks = new Map<string, PendingChunkEntry>();

  public isInitialized(): boolean {
    return this.db !== null;
  }

  public async init(): Promise<void> {
    if (this.db !== null) return;
    if (this.initPromise !== null) return this.initPromise;

    if (typeof indexedDB === 'undefined') {
      throw new SaveManagerError(
        'not-available',
        'IndexedDB is not available in this browser environment.',
      );
    }

    const opening = new Promise<void>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(normalizeSaveError(err, 'open-failed', 'Failed to open webcraft_db'));
        return;
      }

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
        const opened = request.result;
        this.db = opened;
        this.initPromise = null;
        opened.onversionchange = () => {
          opened.close();
          if (this.db === opened) this.db = null;
          this.initPromise = null;
        };
        opened.onclose = () => {
          if (this.db === opened) this.db = null;
          this.initPromise = null;
        };
        resolve();
      };

      request.onerror = () => {
        reject(
          normalizeSaveError(request.error, 'open-failed', 'Failed to open webcraft_db'),
        );
      };
    });
    this.initPromise = opening;
    opening.catch(() => {
      if (this.initPromise === opening) this.initPromise = null;
    });

    return opening;
  }

  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) {
      await this.init();
    }
    if (!this.db) {
      throw new SaveManagerError('open-failed', 'SaveManager database is not open.');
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
    let result: unknown;
    try {
      const db = await this.ensureDb();
      const tx = db.transaction(WORLDS_STORE, 'readonly');
      const store = tx.objectStore(WORLDS_STORE);
      result = await requestToPromise<unknown>(store.get(worldId));
    } catch (err) {
      throw normalizeSaveError(err, 'read-failed', 'Failed to read saved world metadata');
    }
    if (result === undefined) return null;
    validateStoredWorld(result, worldId);
    try {
      return sanitizeWorldSaveMeta(result);
    } catch (err) {
      throw new SaveManagerError(
        'corrupt-world',
        'Corrupt saved world metadata: sanitization failed',
        err,
      );
    }
  }

  public async saveWorldMeta(meta: WorldSaveMeta): Promise<void> {
    await this.saveDirtyChunks(meta.id, [], meta);
  }

  public async listWorlds(): Promise<WorldSaveMeta[]> {
    let worlds: unknown;
    try {
      const db = await this.ensureDb();
      const tx = db.transaction(WORLDS_STORE, 'readonly');
      worlds = await requestToPromise<unknown[]>(tx.objectStore(WORLDS_STORE).getAll());
    } catch (err) {
      throw normalizeSaveError(err, 'read-failed', 'Failed to list saved worlds');
    }
    if (!Array.isArray(worlds)) {
      throw new SaveManagerError('corrupt-world', 'Corrupt saved world list');
    }
    const valid: WorldSaveMeta[] = [];
    for (const world of worlds) {
      if (!isPlainRecord(world) || typeof world.id !== 'string') {
        console.warn('[SaveManager] Skipping corrupt world record without a valid id.');
        continue;
      }
      try {
        validateStoredWorld(world, world.id);
        valid.push(sanitizeWorldSaveMeta(world));
      } catch (err) {
        console.warn(`[SaveManager] Skipping corrupt world record ${world.id}:`, err);
      }
    }
    return valid.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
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
    if (pending) return pending.record.payload.slice();

    let record: unknown;
    try {
      const db = await this.ensureDb();
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      record = await requestToPromise<unknown>(tx.objectStore(CHUNKS_STORE).get(key));
    } catch (err) {
      throw normalizeSaveError(err, 'read-failed', `Failed to read saved chunk ${key}`);
    }
    if (record === undefined) return null;

    const decoded = decodeStoredChunkRecord(record, { key, worldId, cx, cz });
    let bytes: Uint8Array;
    try {
      bytes = await decompressBytes(decoded.payload, decoded.encoding);
    } catch (err) {
      throw normalizeSaveError(err, 'corrupt-chunk', `Failed to read saved chunk ${key}`);
    }
    try {
      validateChunkRaw(bytes);
    } catch (err) {
      throw wrapChunkFormatError(err, `Corrupt saved chunk ${key}`);
    }
    return bytes;
  }

  /**
   * Convenience helper that loads and hydrates a `Chunk` instance from IndexedDB.
   */
  public async loadChunk(worldId: string, cx: number, cz: number): Promise<Chunk | null> {
    const raw = await this.loadChunkData(worldId, cx, cz);
    if (!raw) return null;
    try {
      return Chunk.fromRaw(cx, cz, raw);
    } catch (err) {
      throw wrapChunkFormatError(err, `Corrupt saved chunk ${worldId}:${cx}:${cz}`);
    }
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
    if (!(raw instanceof Uint8Array)) {
      throw new SaveManagerError('corrupt-chunk', 'Chunk payload must be a Uint8Array');
    }
    const snapshot = raw.slice();
    try {
      validateChunkRaw(snapshot);
    } catch (err) {
      throw wrapChunkFormatError(
        err,
        `Refusing to persist invalid chunk payload for ${formatSavedChunkKey(worldId, cx, cz)}`,
      );
    }
    await this.writeSnapshot(worldId, [{ cx, cz, raw: snapshot }]);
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
    const world: WorldSaveMeta | undefined = meta
      ? { ...sanitizeWorldSaveMeta(meta), updatedAt }
      : undefined;
    // Capture older candidates synchronously, before this snapshot supersedes them.
    // A full metadata save flushes all pending chunks for the world; chunk-only
    // writes retry records whose last attempt failed.
    const retryRecords = this.pendingForWorld(worldId).filter((record) => {
      const pending = this.pendingChunks.get(record.key);
      return pending !== undefined && pending.record === record && (world !== undefined || pending.failed);
    });
    const ownRecords: StoredChunkRecord[] = [];
    for (const { cx, cz, raw } of entries) {
      const key = formatSavedChunkKey(worldId, cx, cz);
      const record: StoredChunkRecord = {
        key,
        worldId,
        cx,
        cz,
        encoding: 'raw',
        payload: raw.slice(),
        updatedAt,
      };
      this.pendingChunks.set(key, { record, failed: false });
      ownRecords.push(record);
    }
    const ownSet = new Set(ownRecords);
    const stagedByKey = new Map<string, StoredChunkRecord>();
    for (const record of retryRecords) stagedByKey.set(record.key, record);
    for (const record of ownRecords) stagedByKey.set(record.key, record);
    const staged = Array.from(stagedByKey.values());

    return this.queueWrite(async () => {
      try {
        const db = await this.ensureDb();
        // Stale retries may have been committed by a newer snapshot or cleared by a delete.
        const liveRecords = staged.filter((record) => {
          if (ownSet.has(record)) return true;
          const current = this.pendingChunks.get(record.key);
          return current !== undefined && current.record === record && current.failed;
        });
        const compressed = await Promise.all(
          liveRecords.map(async (record) => ({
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
          try {
            tx.abort();
          } catch {
            // The transaction may already be inactive after a failed request.
          }
          throw err;
        }
        await transactionDone(tx);
        this.clearPending(staged);
      } catch (err) {
        for (const record of staged) {
          const current = this.pendingChunks.get(record.key);
          if (current !== undefined && current.record === record) {
            current.failed = true;
          }
        }
        throw normalizeSaveError(err, 'write-failed', 'Failed to persist world snapshot');
      }
    });
  }

  private pendingForWorld(worldId: string): StoredChunkRecord[] {
    return Array.from(this.pendingChunks.values())
      .filter((entry) => entry.record.worldId === worldId)
      .map((entry) => entry.record);
  }

  private clearPending(records: StoredChunkRecord[]): void {
    for (const record of records) {
      const current = this.pendingChunks.get(record.key);
      if (current !== undefined && current.record === record) {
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
      try {
        await this.deleteWorldRecords(worldId);
      } catch (err) {
        throw normalizeSaveError(err, 'delete-failed', `Failed to delete world ${worldId}`);
      }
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
