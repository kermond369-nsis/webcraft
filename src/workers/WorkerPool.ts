/**
 * Prioritized Web Worker pool for asynchronous chunk generation, lighting,
 * and SubChunk Greedy Meshing.
 *
 * Uses `Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1))`
 * dedicated module workers with zero-copy `Transferable` ArrayBuffer transport,
 * and automatically falls back to async microtask execution if Web Workers are
 * unavailable (e.g., headless Node.js verification).
 */

import { chunkKey } from '../voxel/Chunk';
import {
  executeChunkBuildTask,
  type ChunkWorkerRequest,
  type ChunkWorkerResponse,
} from './chunk.worker';

export interface QueuedChunkJob {
  key: string;
  jobId: number;
  cx: number;
  cz: number;
  seed: number;
  priority: number;
  rawChunkData?: Uint8Array;
  onComplete: (response: ChunkWorkerResponse) => void;
  onCancel?: () => void;
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  currentJob: QueuedChunkJob | null;
}

/** Computes default worker pool concurrency matching system CPU cores. */
export function getDefaultWorkerCount(): number {
  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  return Math.min(4, Math.max(2, cores - 1));
}

/**
 * Manages a fixed pool of `chunk.worker.ts` module workers, scheduling the
 * closest chunks to the player first and discarding stale queued tasks.
 */
export class WorkerPool {
  public readonly workerCount: number;
  private readonly slots: WorkerSlot[] = [];
  private readonly pending: QueuedChunkJob[] = [];
  private readonly pendingKeys = new Set<string>();
  private readonly running = new Set<QueuedChunkJob>();
  private readonly useFallback: boolean;

  private nextJobId = 1;
  private activeJobs = 0;
  private disposed = false;

  constructor(workerCount?: number) {
    this.workerCount = workerCount ?? getDefaultWorkerCount();
    this.useFallback = typeof Worker === 'undefined';

    if (!this.useFallback) {
      for (let i = 0; i < this.workerCount; i++) {
        const worker = new Worker(new URL('./chunk.worker.ts', import.meta.url), {
          type: 'module',
        });
        const slot: WorkerSlot = {
          worker,
          busy: false,
          currentJob: null,
        };

        worker.onmessage = (ev: MessageEvent<ChunkWorkerResponse>) => {
          this.handleSlotResult(slot, ev.data);
        };

        worker.onerror = worker.onmessageerror = (err: Event) => {
          const job = slot.currentJob;
          if (job) {
            this.handleSlotResult(slot, {
              jobId: job.jobId,
              cx: job.cx,
              cz: job.cz,
              subChunks: [],
              meshes: [],
              error: ('message' in err && String(err.message)) || 'Chunk worker crashed',
            });
          } else {
            slot.busy = false;
            this.pump();
          }
        };

        this.slots.push(slot);
      }
    }
  }

  public get pendingCount(): number {
    return this.pending.length;
  }

  public get activeCount(): number {
    return this.activeJobs;
  }

  /**
   * Enqueues a chunk build task (generation/deserialization + initial lighting + meshing).
   * Lower `priority` values (e.g. squared distance to player) are dispatched first.
   * Duplicate pending keys are ignored cleanly.
   */
  public enqueue(
    cx: number,
    cz: number,
    seed: number,
    priority: number,
    onComplete: (response: ChunkWorkerResponse) => void,
    rawChunkData?: Uint8Array,
    onCancel?: () => void,
  ): boolean {
    if (this.disposed) return false;
    const key = chunkKey(cx, cz);
    if (this.pendingKeys.has(key)) return false;

    const job: QueuedChunkJob = {
      key,
      jobId: this.nextJobId++,
      cx,
      cz,
      seed,
      priority,
      rawChunkData,
      onComplete,
      onCancel,
    };

    this.pendingKeys.add(key);
    this.pending.push(job);
    this.pump();
    return true;
  }

  /**
   * Promise-based convenience helper for one-off or test chunk builds.
   */
  public buildChunk(
    cx: number,
    cz: number,
    seed: number,
    rawChunkData?: Uint8Array,
  ): Promise<ChunkWorkerResponse> {
    return new Promise((resolve, reject) => {
      const ok = this.enqueue(
        cx,
        cz,
        seed,
        0,
        (res) => {
          if (res.error) reject(new Error(res.error));
          else resolve(res);
        },
        rawChunkData,
        () => reject(new Error(`Chunk build cancelled (${cx}, ${cz})`)),
      );
      if (!ok) {
        reject(new Error(`Unable to enqueue chunk (${cx}, ${cz})`));
      }
    });
  }

  /**
   * Re-computes squared distance priorities for queued jobs as the player moves
   * so chunks nearest to the player always take precedence.
   */
  public reprioritize(playerCx: number, playerCz: number): void {
    for (let i = 0; i < this.pending.length; i++) {
      const job = this.pending[i];
      const dx = job.cx - playerCx;
      const dz = job.cz - playerCz;
      job.priority = dx * dx + dz * dz;
    }
  }

  /** Cancels a queued (not yet dispatched) chunk job by its chunkKey (`"cx,cz"`). */
  public cancelPending(key: string): boolean {
    if (!this.pendingKeys.has(key)) return false;
    this.pendingKeys.delete(key);
    const idx = this.pending.findIndex((j) => j.key === key);
    if (idx !== -1) {
      this.pending.splice(idx, 1)[0].onCancel?.();
      return true;
    }
    return false;
  }

  /** Discards all queued jobs that have not yet started (e.g., on world reset). */
  public clearPending(): void {
    for (const job of this.pending) job.onCancel?.();
    this.pending.length = 0;
    this.pendingKeys.clear();
  }

  /** Terminates all worker threads and releases pool resources. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPending();
    for (const job of this.running) job.onCancel?.();
    this.running.clear();
    for (const slot of this.slots) {
      slot.worker.terminate();
      slot.busy = false;
      slot.currentJob = null;
    }
    this.slots.length = 0;
    this.activeJobs = 0;
  }

  private popBestJob(): QueuedChunkJob | null {
    if (this.pending.length === 0) return null;
    let bestIdx = 0;
    let bestPrio = this.pending[0].priority;
    for (let i = 1; i < this.pending.length; i++) {
      if (this.pending[i].priority < bestPrio) {
        bestPrio = this.pending[i].priority;
        bestIdx = i;
      }
    }
    const [job] = this.pending.splice(bestIdx, 1);
    this.pendingKeys.delete(job.key);
    this.running.add(job);
    return job;
  }

  private pump(): void {
    if (this.disposed) return;

    if (this.useFallback) {
      while (this.activeJobs < this.workerCount && this.pending.length > 0) {
        const job = this.popBestJob();
        if (!job) break;
        this.activeJobs++;
        queueMicrotask(() => {
          if (this.disposed) return;
          let response: ChunkWorkerResponse;
          try {
            response = executeChunkBuildTask({
              jobId: job.jobId,
              cx: job.cx,
              cz: job.cz,
              seed: job.seed,
              rawChunkData: job.rawChunkData,
            }).response;
          } catch (err) {
            response = {
              jobId: job.jobId,
              cx: job.cx,
              cz: job.cz,
              subChunks: [],
              meshes: [],
              error: err instanceof Error ? err.message : String(err),
            };
          }
          this.activeJobs = Math.max(0, this.activeJobs - 1);
          this.running.delete(job);
          if (!this.disposed) {
            job.onComplete(response);
            this.pump();
          }
        });
      }
      return;
    }

    for (const slot of this.slots) {
      if (slot.busy) continue;
      const job = this.popBestJob();
      if (!job) break;

      slot.busy = true;
      slot.currentJob = job;
      this.activeJobs++;

      const req: ChunkWorkerRequest = {
        jobId: job.jobId,
        cx: job.cx,
        cz: job.cz,
        seed: job.seed,
      };
      const transfer: Transferable[] = [];

      if (job.rawChunkData && job.rawChunkData.byteLength > 0) {
        // Transfer an exact tightly-owned ArrayBuffer slice so caller buffers stay safe
        const owned =
          job.rawChunkData.byteOffset === 0 &&
          job.rawChunkData.byteLength === job.rawChunkData.buffer.byteLength
            ? job.rawChunkData
            : job.rawChunkData.slice();
        req.rawChunkData = owned;
        transfer.push(owned.buffer as ArrayBuffer);
      }

      try {
        slot.worker.postMessage(req, transfer);
      } catch (error) {
        this.handleSlotResult(slot, {
          jobId: job.jobId, cx: job.cx, cz: job.cz,
          meshes: [], subChunks: [], error: String(error),
        });
      }
    }
  }

  private handleSlotResult(slot: WorkerSlot, response: ChunkWorkerResponse): void {
    const job = slot.currentJob;
    if (!job || job.jobId !== response.jobId || this.disposed) return;
    this.running.delete(job);
    slot.currentJob = null;
    slot.busy = false;
    this.activeJobs = Math.max(0, this.activeJobs - 1);

    try {
      job.onComplete(response);
    } finally {
      this.pump();
    }
  }
}
