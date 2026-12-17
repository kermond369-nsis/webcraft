import type { ScheduledTickData } from './types';

/** Fixed simulation rate: 20 game ticks per second (50ms per tick). */
export const TPS = 20;
export const TICK_MS = 1000 / TPS;
export const TICK_DT = 1 / TPS;

/**
 * Compares two scheduled ticks in strict deterministic execution order:
 *   1. Earlier `targetTick` first
 *   2. Lower `priority` value first (e.g., -3 before 0 before +1)
 *   3. Earlier insertion order (`seqId`) first
 */
function compareTicks(a: ScheduledTickData, b: ScheduledTickData): number {
  if (a.targetTick !== b.targetTick) return a.targetTick - b.targetTick;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.seqId - b.seqId;
}

/**
 * Redstone clock and deterministic binary min-heap. Its speed and pause state
 * are independent of the 20 TPS world loop.
 */
export class TickScheduler {
  private heap: ScheduledTickData[] = [];
  private readonly suspended = new Map<string, ScheduledTickData[]>();
  private suspendedCount = 0;
  private currentTick: number = 0;
  private nextSeqId: number = 1;

  constructor(initialTick: number = 0) {
    this.setCurrentTick(initialTick);
  }

  /** Current redstone scheduler tick. */
  public getCurrentTick(): number {
    return this.currentTick;
  }

  /** Sets the current game tick (used when loading a saved world). */
  public setCurrentTick(tick: number): void {
    this.currentTick = Number.isSafeInteger(tick) && tick >= 0 ? tick : 0;
  }

  /** Advances the tick counter by 1 and returns the new tick number. */
  public advanceTick(): number {
    this.currentTick += 1;
    return this.currentTick;
  }

  /** Number of pending scheduled ticks currently in the queue. */
  public get size(): number {
    return this.heap.length + this.suspendedCount;
  }

  public hasPending(): boolean {
    return this.heap.length > 0;
  }

  /** Keep a due event off the active heap until its owning chunk is scanned again. */
  public suspend(key: string, event: ScheduledTickData): void {
    const events = this.suspended.get(key);
    if (events) events.push(event);
    else this.suspended.set(key, [event]);
    this.suspendedCount++;
  }

  public resume(key: string): void {
    const events = this.suspended.get(key);
    if (!events) return;
    this.suspended.delete(key);
    this.suspendedCount -= events.length;
    for (const event of events) this.push(event);
  }

  /** Peeks at the earliest scheduled tick without removing it. */
  public peek(): ScheduledTickData | undefined {
    return this.heap[0];
  }

  /**
   * Schedules a voxel tick to execute after `delayTicks` (relative to `currentTick`).
   * Minimum delay is 0 ticks (runs on current tick if popped immediately).
   */
  public schedule(
    x: number,
    y: number,
    z: number,
    delayTicks: number,
    blockId: number,
    priority: number = 0,
    payload?: Record<string, unknown>,
  ): ScheduledTickData {
    const entry: ScheduledTickData = {
      x: Math.floor(x),
      y: Math.floor(y),
      z: Math.floor(z),
      targetTick: this.currentTick + Math.max(0, Math.floor(delayTicks)),
      priority,
      seqId: this.nextSeqId++,
      blockId,
      ...(payload !== undefined ? { payload } : {}),
    };
    this.push(entry);
    return entry;
  }

  /**
   * Pops and returns all scheduled ticks whose `targetTick <= currentTick`
   * in exact `(targetTick, priority, seqId)` order.
   */
  public popDue(currentTick: number = this.currentTick): ScheduledTickData[] {
    const due: ScheduledTickData[] = [];
    while (this.heap.length > 0 && this.heap[0].targetTick <= currentTick) {
      const top = this.popMin();
      if (top !== undefined) {
        due.push(top);
      }
    }
    return due;
  }

  /** Removes all queued ticks (does not reset `currentTick`). */
  public clear(): void {
    this.heap.length = 0;
    this.suspended.clear();
    this.suspendedCount = 0;
  }

  /** Exports all pending ticks sorted in execution order for WorldSaveMeta persistence. */
  public serialize(): ScheduledTickData[] {
    const pending = [...this.heap];
    for (const events of this.suspended.values()) {
      for (const event of events) pending.push(event);
    }
    return pending.sort(compareTicks).map((t) => ({
      ...t,
      ...(t.payload !== undefined ? { payload: { ...t.payload } } : {}),
    }));
  }

  /** Restores pending ticks from WorldSaveMeta persistence. */
  public deserialize(ticks: readonly ScheduledTickData[], currentTick?: number): void {
    if (currentTick !== undefined) {
      this.setCurrentTick(currentTick);
    }
    this.clear();
    let maxSeq = 0;
    for (const t of ticks) {
      const copy: ScheduledTickData = {
        x: t.x,
        y: t.y,
        z: t.z,
        targetTick: t.targetTick,
        priority: t.priority,
        seqId: t.seqId,
        blockId: t.blockId,
        ...(t.payload !== undefined ? { payload: { ...t.payload } } : {}),
      };
      if (copy.seqId > maxSeq) maxSeq = copy.seqId;
      this.push(copy);
    }
    this.nextSeqId = maxSeq + 1;
  }

  private push(item: ScheduledTickData): void {
    const h = this.heap;
    h.push(item);
    let idx = h.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compareTicks(h[idx], h[parent]) < 0) {
        const tmp = h[parent];
        h[parent] = h[idx];
        h[idx] = tmp;
        idx = parent;
      } else {
        break;
      }
    }
  }

  private popMin(): ScheduledTickData | undefined {
    const h = this.heap;
    const len = h.length;
    if (len === 0) return undefined;
    const min = h[0];
    const last = h.pop()!;
    if (len > 1) {
      h[0] = last;
      this.siftDown(0);
    }
    return min;
  }

  private siftDown(startIdx: number): void {
    const h = this.heap;
    const len = h.length;
    let idx = startIdx;
    while (true) {
      const left = (idx << 1) + 1;
      const right = left + 1;
      let smallest = idx;

      if (left < len && compareTicks(h[left], h[smallest]) < 0) {
        smallest = left;
      }
      if (right < len && compareTicks(h[right], h[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === idx) break;

      const tmp = h[idx];
      h[idx] = h[smallest];
      h[smallest] = tmp;
      idx = smallest;
    }
  }
}
