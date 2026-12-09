/**
 * 3D Dropped Item Entity Lifecycle, Merging, Magnetic Pickup & Hopper Bridge (Bug #3).
 *
 * Manages all active `ItemEntity` instances in WebCraft:
 * - Hard entity cap (`MAX_ITEM_ENTITIES = 256`) with oldest eviction
 * - Periodic stack merging (every 5 ticks within `1.0m` up to `getMaxStackSize`)
 * - Smooth magnetic player attraction (`1.6m`) and collection (`0.75m`) honoring `pickupDelayTicks`
 * - Hopper item vacuum (`pullItemInBox`) and Pressure Plate / Tripwire entity counter (`countEntitiesInBox`)
 * - Clean save serialization (`SavedItemEntity[]`) and GPU disposal
 */

import * as THREE from 'three';
import type { SavedItemEntity, Vec3 } from '../core/types';
import { BlockId, getBlockDef, getMaxStackSize } from '../voxel/BlockRegistry';
import type { Inventory } from '../player/Inventory';
import {
  ITEM_DESPAWN_TICKS,
  ItemEntity,
  ItemMeshAssetCache,
  type ItemAtlasLike,
  type ItemWorldAccess,
} from './ItemEntity';

export const MAX_ITEM_ENTITIES = 256;
export const ITEM_MERGE_INTERVAL_TICKS = 5;
export const ITEM_MERGE_RADIUS = 1.0;
export const ITEM_ATTRACT_RADIUS = 1.6;
export const ITEM_PICKUP_RADIUS = 0.75;

export interface ItemEntityManagerOptions {
  maxItems?: number;
  buildMeshes?: boolean;
}

export interface ItemPlayerPickupContext {
  pos: Vec3;
  isDead: boolean;
  inventory: Inventory;
  onPickup?: (itemId: BlockId, count: number) => void;
  onBurned?: (pos: Vec3) => void;
}

export class ItemEntityManager {
  private readonly scene: THREE.Scene | null;
  private readonly itemGroup: THREE.Group;
  private readonly maxItems: number;
  private readonly buildMeshes: boolean;
  private readonly assets: ItemMeshAssetCache | null;

  private readonly items = new Map<string, ItemEntity>();
  private nextIdCounter = 1;
  private mergeTickCounter = 0;
  private disposed = false;

  constructor(
    scene: THREE.Scene | null = null,
    atlas?: ItemAtlasLike,
    options: ItemEntityManagerOptions = {},
  ) {
    this.scene = scene;
    this.maxItems = Math.max(16, options.maxItems ?? MAX_ITEM_ENTITIES);
    this.buildMeshes = options.buildMeshes ?? scene !== null;
    this.assets = this.buildMeshes ? new ItemMeshAssetCache(atlas) : null;

    this.itemGroup = new THREE.Group();
    this.itemGroup.name = 'webcraft_item_entities';
    if (this.scene) {
      this.scene.add(this.itemGroup);
    }
  }

  public getCount(): number {
    return this.items.size;
  }

  public getAll(): ItemEntity[] {
    return Array.from(this.items.values());
  }

  public getById(id: string): ItemEntity | undefined {
    return this.items.get(id);
  }

  // =========================================================================
  // Spawning Helpers (Generic, Block Drop, Player Q-Drop, Death Scatter)
  // =========================================================================

  /**
   * Spawns one or more `ItemEntity` stacks (splitting automatically if `count > maxStack`)
   * at `pos` with velocity `vel` and `pickupDelayTicks`.
   */
  public spawnItem(
    itemId: BlockId | number,
    count: number,
    pos: Vec3,
    vel?: Vec3,
    pickupDelayTicks = 10,
    explicitId?: string,
    ageTicks = 0,
  ): ItemEntity[] {
    if (this.disposed || itemId === BlockId.AIR || count <= 0) return [];
    const def = getBlockDef(itemId);
    if (def.id === BlockId.AIR) return [];

    const maxStack = getMaxStackSize(itemId);
    let remaining = Math.floor(count);
    const spawned: ItemEntity[] = [];

    while (remaining > 0) {
      const stackCount = Math.min(maxStack, remaining);
      remaining -= stackCount;

      // Enforce entity cap by evicting oldest item
      if (this.items.size >= this.maxItems) {
        const oldestKey = this.items.keys().next();
        if (!oldestKey.done) {
          this.removeItem(oldestKey.value);
        }
      }

      let id = spawned.length === 0 ? explicitId : undefined;
      if (!id || this.items.has(id)) {
        do {
          id = `it_${this.nextIdCounter++}`;
        } while (this.items.has(id));
      } else {
        const match = /^it_(\d+)$/.exec(id);
        if (match) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isFinite(parsed) && parsed >= this.nextIdCounter) {
            this.nextIdCounter = parsed + 1;
          }
        }
      }

      const entity = new ItemEntity({
        id,
        itemId: itemId as BlockId,
        count: stackCount,
        pos: [pos[0], pos[1], pos[2]],
        vel: vel ? [vel[0], vel[1], vel[2]] : [0, 0, 0],
        ageTicks,
        pickupDelayTicks,
        despawnTicks: ITEM_DESPAWN_TICKS,
        buildMesh: this.buildMeshes,
        assets: this.assets,
      });

      this.items.set(id, entity);
      if (this.buildMeshes) {
        this.itemGroup.add(entity.mesh);
      }
      spawned.push(entity);
    }

    return spawned;
  }

  /** Spawns a block-break drop centered in `(bx, by, bz)` with a lively MC pop velocity (`pickupDelay = 10t`). */
  public spawnBlockDrop(
    itemId: BlockId | number,
    count: number,
    blockPos: Vec3,
    rng: () => number = Math.random,
  ): ItemEntity[] {
    const px = blockPos[0] + 0.25 + rng() * 0.5;
    const py = blockPos[1] + 0.35 + rng() * 0.3;
    const pz = blockPos[2] + 0.25 + rng() * 0.5;
    const vx = (rng() - 0.5) * 2.4;
    const vy = 2.2 + rng() * 1.4;
    const vz = (rng() - 0.5) * 2.4;
    return this.spawnItem(itemId, count, [px, py, pz], [vx, vy, vz], 10);
  }

  /** Spawns a player-thrown item (`Q` / `Ctrl+Q`) from eyes along `lookDir` (`pickupDelay = 40t = 2.0s`). */
  public spawnPlayerDrop(
    itemId: BlockId | number,
    count: number,
    eyePos: Vec3,
    lookDir: Vec3,
  ): ItemEntity[] {
    const len = Math.hypot(lookDir[0], lookDir[1], lookDir[2]) || 1;
    const dx = lookDir[0] / len;
    const dy = lookDir[1] / len;
    const dz = lookDir[2] / len;

    const spawnPos: Vec3 = [
      eyePos[0] + dx * 0.45,
      eyePos[1] - 0.28,
      eyePos[2] + dz * 0.45,
    ];
    const vel: Vec3 = [dx * 6.0, dy * 6.0 + 1.5, dz * 6.0];
    return this.spawnItem(itemId, count, spawnPos, vel, 40);
  }

  /** Scatters an entire drained survival inventory & armor set around `deathPos`. */
  public spawnDeathDrops(
    drops: ReadonlyArray<{ blockId: BlockId; count: number }>,
    deathPos: Vec3,
    rng: () => number = Math.random,
  ): void {
    for (let i = 0; i < drops.length; i++) {
      const entry = drops[i];
      if (entry.blockId === BlockId.AIR || entry.count <= 0) continue;
      const angle = rng() * Math.PI * 2;
      const speed = 1.6 + rng() * 3.0;
      const vx = Math.cos(angle) * speed;
      const vy = 2.5 + rng() * 2.4;
      const vz = Math.sin(angle) * speed;
      this.spawnItem(
        entry.blockId,
        entry.count,
        [deathPos[0], deathPos[1] + 0.6, deathPos[2]],
        [vx, vy, vz],
        20,
      );
    }
  }

  public removeItem(id: string): boolean {
    const entity = this.items.get(id);
    if (!entity) return false;
    this.items.delete(id);
    if (this.buildMeshes) {
      this.itemGroup.remove(entity.mesh);
    }
    entity.dispose();
    return true;
  }

  // =========================================================================
  // 20 TPS Simulation, Stack Merging & Magnetic Player Pickup
  // =========================================================================

  public tick(
    dtTick: number,
    world: ItemWorldAccess,
    playerCtx?: ItemPlayerPickupContext,
  ): void {
    if (this.disposed || this.items.size === 0) return;

    const toRemove: string[] = [];

    // 1. Physics & hazard tick
    for (const [id, item] of this.items) {
      const outcome = item.tick(dtTick, world);
      if (outcome !== 'alive') {
        if (outcome === 'burned') {
          playerCtx?.onBurned?.([item.x, item.y, item.z]);
        }
        toRemove.push(id);
      }
    }
    for (let i = 0; i < toRemove.length; i++) {
      this.removeItem(toRemove[i]);
    }
    toRemove.length = 0;

    // 2. Magnetic player attraction & inventory pickup
    if (playerCtx && !playerCtx.isDead) {
      const px = playerCtx.pos[0];
      const py = playerCtx.pos[1] + 0.72;
      const pz = playerCtx.pos[2];
      const attractSq = ITEM_ATTRACT_RADIUS * ITEM_ATTRACT_RADIUS;
      const pickupSq = ITEM_PICKUP_RADIUS * ITEM_PICKUP_RADIUS;

      for (const [id, item] of this.items) {
        if (item.destroyed || item.pickupDelayTicks > 0) continue;

        const dx = px - item.x;
        const dy = py - item.y;
        const dz = pz - item.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > attractSq) continue;

        if (!playerCtx.inventory.canAccept(item.itemId, 1)) continue;

        if (distSq <= pickupSq) {
          const added = playerCtx.inventory.addItem(item.itemId, item.count);
          if (added > 0) {
            playerCtx.onPickup?.(item.itemId, added);
            const left = item.count - added;
            if (left <= 0) {
              toRemove.push(id);
            } else {
              item.setCount(left);
            }
          }
        } else {
          // Smooth magnetic pull toward player chest
          const dist = Math.sqrt(distSq);
          const pullSpeed = 7.5;
          const inv = 1 / Math.max(0.05, dist);
          item.vx += (dx * inv * pullSpeed - item.vx) * 0.45;
          item.vy += (dy * inv * pullSpeed - item.vy) * 0.45;
          item.vz += (dz * inv * pullSpeed - item.vz) * 0.45;
          item.onGround = false;
        }
      }

      for (let i = 0; i < toRemove.length; i++) {
        this.removeItem(toRemove[i]);
      }
      toRemove.length = 0;
    }

    // 3. Periodic nearby stack merging (every 5 ticks within 1.0m)
    this.mergeTickCounter++;
    if (this.mergeTickCounter >= ITEM_MERGE_INTERVAL_TICKS && this.items.size > 1) {
      this.mergeTickCounter = 0;
      this.mergeNearbyStacks();
    }
  }

  private mergeNearbyStacks(): void {
    const list = Array.from(this.items.values());
    const mergeSq = ITEM_MERGE_RADIUS * ITEM_MERGE_RADIUS;
    const absorbed = new Set<string>();

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.destroyed || absorbed.has(a.id)) continue;
      const maxStack = getMaxStackSize(a.itemId);
      if (maxStack <= 1 || a.count >= maxStack) continue;

      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.destroyed || absorbed.has(b.id) || b.itemId !== a.itemId) continue;
        if (b.count >= maxStack) continue;

        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dz = a.z - b.z;
        if (dx * dx + dy * dy + dz * dz > mergeSq) continue;

        const space = maxStack - a.count;
        const transfer = Math.min(space, b.count);
        if (transfer > 0) {
          a.setCount(a.count + transfer);
          a.ageTicks = Math.min(a.ageTicks, b.ageTicks);
          a.pickupDelayTicks = Math.max(a.pickupDelayTicks, b.pickupDelayTicks);

          const left = b.count - transfer;
          if (left <= 0) {
            absorbed.add(b.id);
          } else {
            b.setCount(left);
          }
          if (a.count >= maxStack) break;
        }
      }
    }

    for (const id of absorbed) {
      this.removeItem(id);
    }
  }

  // =========================================================================
  // Redstone Bridges (Hopper Pickup, Wooden/Weighted Pressure Plates, Tripwire)
  // =========================================================================

  /**
   * Pulls up to `maxCount` items from the first `ItemEntity` overlapping `[min..max]`
   * that passes optional `acceptFilter` (used by unlocked Hoppers sucking dropped items above them
   * without void-deleting items that cannot fit into Hopper slots).
   */
  public pullItemInBox(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    maxCount = 1,
    acceptFilter?: (itemId: BlockId) => boolean,
  ): { blockId: BlockId; count: number } | null {
    if (this.disposed || maxCount <= 0 || this.items.size === 0) return null;

    for (const [id, item] of this.items) {
      if (item.destroyed || item.count <= 0) continue;
      if (acceptFilter && !acceptFilter(item.itemId)) continue;
      if (
        item.x >= minX &&
        item.x <= maxX &&
        item.y >= minY &&
        item.y <= maxY &&
        item.z >= minZ &&
        item.z <= maxZ
      ) {
        const take = Math.min(item.count, Math.floor(maxCount));
        const blockId = item.itemId;
        const left = item.count - take;
        if (left <= 0) {
          this.removeItem(id);
        } else {
          item.setCount(left);
        }
        return { blockId, count: take };
      }
    }
    return null;
  }

  /**
   * Counts `ItemEntity` instances whose position lies inside `[min..max]`
   * (used by Wooden/Gold/Iron Pressure Plates and Tripwire).
   */
  public countEntitiesInBox(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
  ): number {
    if (this.disposed || this.items.size === 0) return 0;
    let count = 0;
    for (const item of this.items.values()) {
      if (item.destroyed) continue;
      if (
        item.x >= minX &&
        item.x <= maxX &&
        item.y >= minY &&
        item.y <= maxY &&
        item.z >= minZ &&
        item.z <= maxZ
      ) {
        count++;
      }
    }
    return count;
  }

  // =========================================================================
  // Visual Updates, Persistence & Cleanup
  // =========================================================================

  public updateVisuals(
    dt: number,
    elapsedSec: number,
    world?: ItemWorldAccess,
    dayFactor = 1.0,
  ): void {
    if (this.disposed || !this.buildMeshes) return;
    for (const item of this.items.values()) {
      item.updateVisuals(dt, elapsedSec, world, dayFactor);
    }
  }

  public serialize(): SavedItemEntity[] {
    const out: SavedItemEntity[] = [];
    for (const item of this.items.values()) {
      if (!item.destroyed && item.count > 0) {
        out.push(item.toSaved());
      }
    }
    return out;
  }

  public deserialize(saved: readonly SavedItemEntity[] | null | undefined): void {
    this.clear();
    if (!Array.isArray(saved)) return;

    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i];
      if (!entry || !Array.isArray(entry.pos) || entry.pos.length < 3) continue;
      const px = Number(entry.pos[0]);
      const py = Number(entry.pos[1]);
      const pz = Number(entry.pos[2]);
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;

      const itemId = Math.floor(Number(entry.itemId));
      const count = Math.floor(Number(entry.count));
      if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(count) || count <= 0) {
        continue;
      }

      const vx = entry.vel && Number.isFinite(entry.vel[0]) ? entry.vel[0] : 0;
      const vy = entry.vel && Number.isFinite(entry.vel[1]) ? entry.vel[1] : 0;
      const vz = entry.vel && Number.isFinite(entry.vel[2]) ? entry.vel[2] : 0;
      const ageTicks = Number.isFinite(entry.ageTicks) ? Math.max(0, Math.floor(entry.ageTicks)) : 0;
      const delay = Number.isFinite(entry.pickupDelayTicks)
        ? Math.max(0, Math.floor(entry.pickupDelayTicks as number))
        : 0;

      this.spawnItem(
        itemId,
        count,
        [px, py, pz],
        [vx, vy, vz],
        delay,
        typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : undefined,
        ageTicks,
      );
    }
  }

  public clear(): void {
    for (const item of this.items.values()) {
      if (this.buildMeshes) {
        this.itemGroup.remove(item.mesh);
      }
      item.dispose();
    }
    this.items.clear();
    this.mergeTickCounter = 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.assets?.dispose();
    if (this.scene) {
      this.scene.remove(this.itemGroup);
    }
  }
}
