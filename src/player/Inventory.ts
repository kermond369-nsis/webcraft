import type { CraftingIngredient, InventorySlot } from '../core/types';
import { BlockId, getMaxStackSize } from '../voxel/BlockRegistry';

export const HOTBAR_SIZE = 9;
export const BACKPACK_SIZE = 27;
export const INVENTORY_SIZE = HOTBAR_SIZE + BACKPACK_SIZE; // 36 slots total
export const MAX_STACK_SIZE = 64;

export type InventoryChangeListener = () => void;

/**
 * Starter kit granted for fresh worlds:
 * - Slots 0..5: torches, glow lanterns, building materials for immediate cave exploration
 * - Slots 6..8: Copper Pickaxe, Copper Axe, Spyglass
 * - Slots 9..13 (backpack): Honeycomb ×16, Glow Berries ×8, Flint & Steel ×1,
 *   Snow Boots ×1, and Beeswax Candles ×4 for immediate Phase 3 & 4 exploration
 */
export const STARTER_KIT: ReadonlyArray<{ blockId: BlockId; count: number }> = [
  { blockId: BlockId.TORCH, count: 32 },
  { blockId: BlockId.GLOW_LANTERN, count: 8 },
  { blockId: BlockId.COBBLESTONE, count: 64 },
  { blockId: BlockId.OAK_PLANKS, count: 64 },
  { blockId: BlockId.GLASS, count: 32 },
  { blockId: BlockId.BRICKS, count: 32 },
  { blockId: BlockId.COPPER_PICKAXE, count: 1 },
  { blockId: BlockId.COPPER_AXE, count: 1 },
  { blockId: BlockId.SPYGLASS, count: 1 },
  { blockId: BlockId.HONEYCOMB, count: 16 },
  { blockId: BlockId.GLOW_BERRIES, count: 8 },
  { blockId: BlockId.FLINT_AND_STEEL, count: 1 },
  { blockId: BlockId.LEATHER_BOOTS, count: 1 },
  { blockId: BlockId.CANDLE, count: 4 },
];

/**
 * 36-slot player inventory:
 * - Slots 0..8: Hotbar
 * - Slots 9..35: Main Backpack
 * Per-item stack limits respected via `getMaxStackSize(blockId)` (tools/spyglass = 1, blocks/materials = 64).
 */
export class Inventory {
  private readonly slots: InventorySlot[];
  private selectedIndex = 0;
  private readonly listeners = new Set<InventoryChangeListener>();

  constructor(useStarterKit = true) {
    this.slots = Array.from({ length: INVENTORY_SIZE }, () => ({
      blockId: BlockId.AIR,
      count: 0,
    }));
    if (useStarterKit) {
      this.applyStarterKit();
    }
  }

  public get selectedHotbarIndex(): number {
    return this.selectedIndex;
  }

  public get size(): number {
    return INVENTORY_SIZE;
  }

  public subscribe(listener: InventoryChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  public clear(): void {
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      this.slots[i].blockId = BlockId.AIR;
      this.slots[i].count = 0;
    }
    this.selectedIndex = 0;
    this.emitChange();
  }

  public applyStarterKit(): void {
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      this.slots[i].blockId = BlockId.AIR;
      this.slots[i].count = 0;
    }
    for (let i = 0; i < STARTER_KIT.length && i < INVENTORY_SIZE; i++) {
      const entry = STARTER_KIT[i];
      const maxStack = getMaxStackSize(entry.blockId);
      this.slots[i].blockId = entry.blockId;
      this.slots[i].count = Math.min(maxStack, entry.count);
    }
    this.selectedIndex = 0;
    this.emitChange();
  }

  public getSlot(index: number): InventorySlot {
    if (index < 0 || index >= INVENTORY_SIZE) {
      return { blockId: BlockId.AIR, count: 0 };
    }
    return this.slots[index];
  }

  public getSlots(): readonly InventorySlot[] {
    return this.slots;
  }

  public setSlot(index: number, blockId: BlockId | number, count: number): void {
    if (index < 0 || index >= INVENTORY_SIZE) return;
    const maxStack = getMaxStackSize(blockId);
    const clamped = Math.max(0, Math.min(maxStack, Math.floor(count)));
    if (blockId === BlockId.AIR || clamped <= 0) {
      this.slots[index].blockId = BlockId.AIR;
      this.slots[index].count = 0;
    } else {
      this.slots[index].blockId = blockId;
      this.slots[index].count = clamped;
    }
    this.emitChange();
  }

  public getSelectedSlot(): InventorySlot {
    return this.slots[this.selectedIndex];
  }

  public selectHotbar(idx: number): void {
    const wrapped = ((Math.floor(idx) % HOTBAR_SIZE) + HOTBAR_SIZE) % HOTBAR_SIZE;
    if (wrapped !== this.selectedIndex) {
      this.selectedIndex = wrapped;
      this.emitChange();
    }
  }

  public scrollHotbar(delta: number): void {
    if (delta === 0) return;
    const step = delta > 0 ? 1 : -1;
    this.selectHotbar(this.selectedIndex + step);
  }

  /** Returns the total count of `blockId` across all 36 inventory slots. */
  public countItem(blockId: BlockId | number): number {
    if (blockId === BlockId.AIR) return 0;
    let total = 0;
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      const slot = this.slots[i];
      if (slot.blockId === blockId && slot.count > 0) {
        total += slot.count;
      }
    }
    return total;
  }

  /** Returns true if the inventory holds at least `minCount` of `blockId`. */
  public hasItem(blockId: BlockId | number, minCount = 1): boolean {
    return this.countItem(blockId) >= minCount;
  }

  /** Returns true if the inventory holds at least the required counts of all ingredients. */
  public hasIngredients(ingredients: readonly CraftingIngredient[]): boolean {
    if (ingredients.length === 0) return true;
    const totals = new Map<number, number>();
    for (const ing of ingredients) {
      if (ing.count <= 0) continue;
      totals.set(ing.blockId, (totals.get(ing.blockId) ?? 0) + ing.count);
    }
    for (const [id, needed] of totals) {
      if (this.countItem(id) < needed) {
        return false;
      }
    }
    return true;
  }

  /**
   * Atomically consumes all required `ingredients` from the inventory.
   * Returns `false` without mutating any slot if any ingredient is insufficient.
   */
  public consumeIngredients(ingredients: readonly CraftingIngredient[]): boolean {
    if (!this.hasIngredients(ingredients)) {
      return false;
    }
    const totals = new Map<number, number>();
    for (const ing of ingredients) {
      if (ing.count <= 0) continue;
      totals.set(ing.blockId, (totals.get(ing.blockId) ?? 0) + ing.count);
    }

    let changed = false;
    for (const [id, neededInit] of totals) {
      let remaining = neededInit;
      // Consume from backpack slots first (9..35), then hotbar (0..8) to preserve hotbar items
      for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE && remaining > 0; i++) {
        const slot = this.slots[i];
        if (slot.blockId === id && slot.count > 0) {
          const take = Math.min(slot.count, remaining);
          slot.count -= take;
          remaining -= take;
          if (slot.count <= 0) {
            slot.blockId = BlockId.AIR;
            slot.count = 0;
          }
          changed = true;
        }
      }
      for (let i = 0; i < HOTBAR_SIZE && remaining > 0; i++) {
        const slot = this.slots[i];
        if (slot.blockId === id && slot.count > 0) {
          const take = Math.min(slot.count, remaining);
          slot.count -= take;
          remaining -= take;
          if (slot.count <= 0) {
            slot.blockId = BlockId.AIR;
            slot.count = 0;
          }
          changed = true;
        }
      }
    }

    if (changed) {
      this.emitChange();
    }
    return true;
  }

  /**
   * Adds up to `count` items of `blockId`, first stacking onto matching non-full
   * slots (hotbar first, then backpack) up to `getMaxStackSize(blockId)`, then empty slots.
   *
   * @returns The number of items actually added.
   */
  public addItem(blockId: BlockId | number, count = 1): number {
    if (blockId === BlockId.AIR || count <= 0) return 0;

    const maxStack = getMaxStackSize(blockId);
    let remaining = Math.floor(count);
    const initial = remaining;

    // Pass 1: stack onto existing matching slots
    if (maxStack > 1) {
      for (let i = 0; i < INVENTORY_SIZE && remaining > 0; i++) {
        const slot = this.slots[i];
        if (slot.blockId === blockId && slot.count > 0 && slot.count < maxStack) {
          const space = maxStack - slot.count;
          const add = Math.min(space, remaining);
          slot.count += add;
          remaining -= add;
        }
      }
    }

    // Pass 2: place into empty slots
    for (let i = 0; i < INVENTORY_SIZE && remaining > 0; i++) {
      const slot = this.slots[i];
      if (slot.blockId === BlockId.AIR || slot.count <= 0) {
        const add = Math.min(maxStack, remaining);
        slot.blockId = blockId;
        slot.count = add;
        remaining -= add;
      }
    }

    const added = initial - remaining;
    if (added > 0) {
      this.emitChange();
    }
    return added;
  }

  /**
   * Consumes `count` items from the currently selected hotbar slot.
   *
   * @returns true if sufficient items existed and were deducted, false otherwise.
   */
  public consumeSelected(count = 1): boolean {
    if (count <= 0) return true;
    const slot = this.slots[this.selectedIndex];
    if (slot.blockId === BlockId.AIR || slot.count < count) {
      return false;
    }
    slot.count -= count;
    if (slot.count <= 0) {
      slot.blockId = BlockId.AIR;
      slot.count = 0;
    }
    this.emitChange();
    return true;
  }

  /**
   * Swaps the contents of slots `a` and `b`.
   */
  public swapSlots(a: number, b: number): void {
    if (
      a === b ||
      a < 0 ||
      a >= INVENTORY_SIZE ||
      b < 0 ||
      b >= INVENTORY_SIZE
    ) {
      return;
    }
    const tmpId = this.slots[a].blockId;
    const tmpCount = this.slots[a].count;
    this.slots[a].blockId = this.slots[b].blockId;
    this.slots[a].count = this.slots[b].count;
    this.slots[b].blockId = tmpId;
    this.slots[b].count = tmpCount;
    this.emitChange();
  }

  /**
   * Transfers items from slot `from` to slot `to`, merging stacks if both slots
   * hold the same item type and destination has room up to `getMaxStackSize`, or swapping otherwise.
   */
  public moveOrMergeSlots(from: number, to: number): void {
    if (
      from === to ||
      from < 0 ||
      from >= INVENTORY_SIZE ||
      to < 0 ||
      to >= INVENTORY_SIZE
    ) {
      return;
    }
    const src = this.slots[from];
    const dst = this.slots[to];
    const maxStack = getMaxStackSize(src.blockId);

    if (
      src.blockId !== BlockId.AIR &&
      src.blockId === dst.blockId &&
      dst.count < maxStack
    ) {
      const space = maxStack - dst.count;
      const move = Math.min(space, src.count);
      dst.count += move;
      src.count -= move;
      if (src.count <= 0) {
        src.blockId = BlockId.AIR;
        src.count = 0;
      }
      this.emitChange();
      return;
    }

    this.swapSlots(from, to);
  }

  /**
   * Shift-click quick-move: moves stack between hotbar (0..8) and backpack (9..35).
   */
  public quickMoveSlot(index: number): boolean {
    if (index < 0 || index >= INVENTORY_SIZE) return false;
    const src = this.slots[index];
    if (src.blockId === BlockId.AIR || src.count <= 0) return false;

    const maxStack = getMaxStackSize(src.blockId);
    const isHotbar = index < HOTBAR_SIZE;
    const rangeStart = isHotbar ? HOTBAR_SIZE : 0;
    const rangeEnd = isHotbar ? INVENTORY_SIZE : HOTBAR_SIZE;

    let movedAny = false;

    // First merge into matching stacks in destination range
    if (maxStack > 1) {
      for (let i = rangeStart; i < rangeEnd && src.count > 0; i++) {
        const dst = this.slots[i];
        if (dst.blockId === src.blockId && dst.count < maxStack) {
          const add = Math.min(maxStack - dst.count, src.count);
          dst.count += add;
          src.count -= add;
          movedAny = true;
        }
      }
    }

    // Then move remainder into an empty slot in destination range
    for (let i = rangeStart; i < rangeEnd && src.count > 0; i++) {
      const dst = this.slots[i];
      if (dst.blockId === BlockId.AIR || dst.count <= 0) {
        dst.blockId = src.blockId;
        dst.count = src.count;
        src.count = 0;
        movedAny = true;
      }
    }

    if (src.count <= 0) {
      src.blockId = BlockId.AIR;
      src.count = 0;
    }

    if (movedAny) {
      this.emitChange();
    }
    return movedAny;
  }

  /**
   * Grants a full stack (up to `getMaxStackSize(blockId)`) from the Creative catalog.
   */
  public giveCreativeBlock(blockId: BlockId | number, targetSlot?: number): void {
    if (blockId === BlockId.AIR) return;
    const stackSize = getMaxStackSize(blockId);

    if (targetSlot !== undefined && targetSlot >= 0 && targetSlot < INVENTORY_SIZE) {
      this.setSlot(targetSlot, blockId, stackSize);
      if (targetSlot < HOTBAR_SIZE) {
        this.selectHotbar(targetSlot);
      }
      return;
    }

    // Reuse existing hotbar slot if present
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      if (this.slots[i].blockId === blockId) {
        this.slots[i].count = stackSize;
        this.selectedIndex = i;
        this.emitChange();
        return;
      }
    }

    // Place in selected slot if empty
    const current = this.slots[this.selectedIndex];
    if (current.blockId === BlockId.AIR || current.count <= 0) {
      current.blockId = blockId;
      current.count = stackSize;
      this.emitChange();
      return;
    }

    // Place in first empty hotbar slot
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      if (this.slots[i].blockId === BlockId.AIR || this.slots[i].count <= 0) {
        this.slots[i].blockId = blockId;
        this.slots[i].count = stackSize;
        this.selectedIndex = i;
        this.emitChange();
        return;
      }
    }

    // Otherwise replace selected hotbar slot
    current.blockId = blockId;
    current.count = stackSize;
    this.emitChange();
  }

  public serialize(): InventorySlot[] {
    return this.slots.map((slot) => ({
      blockId: slot.blockId,
      count: slot.count,
    }));
  }

  public deserialize(data: readonly InventorySlot[] | null | undefined): void {
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      const entry = data?.[i];
      if (entry && entry.blockId > 0 && entry.count > 0) {
        const id = Math.floor(entry.blockId);
        const maxStack = getMaxStackSize(id);
        this.slots[i].blockId = id;
        this.slots[i].count = Math.max(1, Math.min(maxStack, Math.floor(entry.count)));
      } else {
        this.slots[i].blockId = BlockId.AIR;
        this.slots[i].count = 0;
      }
    }
    this.emitChange();
  }
}
