import { chunkKey } from './Chunk';
import type { ChunkManagerOptions } from './ChunkManager';
import type { ChunkWorkerResponse } from '../workers/chunk.worker';
import { WorkerPool } from '../workers/WorkerPool';

interface Load {
  cx: number;
  cz: number;
  waiters: Array<() => void>;
}

/** A request's identity covers both world changes and revisits to the same coordinates. */
export class ChunkRequests {
  private readonly pool: WorkerPool;
  private readonly pending = new Map<string, Load>();
  private readonly ready = new Map<Load, () => void>();
  private readonly retryAfter = new Map<string, number>();
  private readonly overrides = new Map<string, Uint8Array>();
  public read: ChunkManagerOptions['loadSavedChunk'];

  constructor(options: ChunkManagerOptions) {
    this.pool = new WorkerPool(options.workerCount);
    this.read = options.loadSavedChunk;
  }

  get size(): number { return this.pending.size; }
  get readyCount(): number { return this.ready.size; }

  flushReady(budgetMs: number): void {
    const deadline = performance.now() + budgetMs;
    for (const finish of this.ready.values()) {
      finish();
      if (performance.now() >= deadline) break;
    }
  }

  setOverride(key: string, raw: Uint8Array): void {
    this.overrides.set(key, raw.slice());
    this.retryAfter.delete(key);
  }

  canStream(key: string): boolean {
    const time = this.retryAfter.get(key);
    return !this.pending.has(key) && (time === undefined || performance.now() >= time);
  }

  /** Spawn requests bypass the cooldown and wait for any existing read or build. */
  wait(cx: number, cz: number, start: () => void): Promise<void> {
    const key = chunkKey(cx, cz);
    return new Promise((resolve) => {
      start();
      const request = this.pending.get(key);
      if (!request) return resolve();
      request.waiters.push(resolve);
      this.ready.get(request)?.();
    });
  }

  request(
    cx: number, cz: number, seed: number, priority: number,
    mount: (result: ChunkWorkerResponse, fromSave: boolean) => void,
    defer = false,
  ): void {
    const key = chunkKey(cx, cz);
    if (this.pending.has(key)) return;
    const request: Load = { cx, cz, waiters: [] };
    this.pending.set(key, request);
    const fail = (error: unknown) => {
      if (this.pending.get(key) !== request) return;
      console.warn(`[WebCraft] 区块 ${key} 加载失败，将重试`, error);
      this.retryAfter.set(key, performance.now() + 5000);
      this.finish(key, request);
    };
    const dispatch = (bytes: Uint8Array | null) => {
      if (this.pending.get(key) !== request) return;
      if (bytes !== null && (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)) {
        fail(new Error('Empty or invalid saved chunk'));
        return;
      }
      const accepted = this.pool.enqueue(cx, cz, seed, priority, (result) => {
        if (this.pending.get(key) !== request) return;
        if (result.error || result.cx !== cx || result.cz !== cz) {
          fail(new Error(result.error ?? 'Unexpected chunk coordinates'));
          return;
        }
        const finish = () => {
          try {
            mount(result, bytes !== null);
            this.retryAfter.delete(key);
            this.overrides.delete(key);
            this.finish(key, request);
          } catch (error) {
            fail(error);
          }
        };
        if (defer && !request.waiters.length) this.ready.set(request, finish);
        else finish();
      }, bytes ?? undefined);
      if (!accepted) fail(new Error('Unable to dispatch chunk'));
    };
    try {
      const override = this.overrides.get(key);
      if (override) dispatch(override.slice());
      else if (this.read) Promise.resolve(this.read(cx, cz)).then(dispatch).catch(fail);
      else dispatch(null);
    } catch (error) {
      fail(error);
    }
  }

  private finish(key: string, request: Load): void {
    this.ready.delete(request);
    this.pending.delete(key);
    for (const resolve of request.waiters) resolve();
  }

  move(cx: number, cz: number, radius: number): void {
    this.pool.reprioritize(cx, cz);
    for (const [key, request] of this.pending) {
      if ((request.cx - cx) ** 2 + (request.cz - cz) ** 2 <= radius ** 2) continue;
      this.pool.cancelPending(key);
      this.finish(key, request);
    }
    for (const key of this.retryAfter.keys()) {
      const [x, z] = key.split(',').map(Number);
      if ((x - cx) ** 2 + (z - cz) ** 2 > radius ** 2) this.retryAfter.delete(key);
    }
  }

  clear(): void {
    this.pool.clearPending();
    for (const [key, request] of this.pending) this.finish(key, request);
    this.retryAfter.clear();
    this.overrides.clear();
  }

  dispose(): void {
    this.clear();
    this.pool.dispose();
  }
}
