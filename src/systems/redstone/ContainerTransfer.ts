import type {
  BlockEntityData,
  BrewingStandBlockEntityData,
  ContainerKind,
  ContainerState,
  FurnaceBlockEntityData,
  InventorySlot,
  JukeboxBlockEntityData,
  LecternBlockEntityData,
} from '../../core/types';
import {
  BlockId,
  getFuelTicks,
  getMaxStackSize,
  isContainerBlock,
  isFurnaceBlock,
  isPotionItem,
} from '../../voxel/BlockRegistry';
import { CHUNK_SIZE, MAX_Y, MIN_Y } from '../../voxel/Chunk';
import {
  CHEST_SLOT_COUNT,
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  Dir6,
  HOPPER_SLOT_COUNT,
  HOPPER_TRANSFER_COOLDOWN_TICKS,
  computeContainerSignalFromSlots,
  createEmptySlots,
  getHopperOutputDir,
  isHopperLocked,
  parsePosKey,
  posKey,
  setHopperLocked,
  worldSetMeta,
  worldSetPower,
  type RedstoneWorldAccess,
} from './RedstoneBits';

export const DISPENSER_SLOT_COUNT = 9;
export const FURNACE_SLOT_COUNT = 3;
export const BREWING_STAND_SLOT_COUNT = 5;

export interface ContainerSpec {
  kind: ContainerKind;
  slotCount: number;
  title: string;
}

export function getContainerSpec(blockId: BlockId | number): ContainerSpec | null {
  switch (blockId) {
    case BlockId.CHEST:
      return { kind: 'chest', slotCount: CHEST_SLOT_COUNT, title: '储物箱 (27格)' };
    case BlockId.TRAPPED_CHEST:
      return { kind: 'trapped_chest', slotCount: CHEST_SLOT_COUNT, title: '陷阱箱 (27格)' };
    case BlockId.BARREL:
      return { kind: 'barrel', slotCount: CHEST_SLOT_COUNT, title: '木桶 (27格)' };
    case BlockId.HOPPER:
      return { kind: 'hopper', slotCount: HOPPER_SLOT_COUNT, title: '漏斗 (5格)' };
    case BlockId.DISPENSER:
      return { kind: 'dispenser', slotCount: DISPENSER_SLOT_COUNT, title: '发射器 (9格)' };
    case BlockId.DROPPER:
      return { kind: 'dropper', slotCount: DISPENSER_SLOT_COUNT, title: '投掷器 (9格)' };
    case BlockId.FURNACE:
      return { kind: 'furnace', slotCount: FURNACE_SLOT_COUNT, title: '熔炉' };
    case BlockId.BLAST_FURNACE:
      return { kind: 'blast_furnace', slotCount: FURNACE_SLOT_COUNT, title: '高炉' };
    case BlockId.SMOKER:
      return { kind: 'smoker', slotCount: FURNACE_SLOT_COUNT, title: '烟熏炉' };
    case BlockId.BREWING_STAND:
      return {
        kind: 'brewing_stand',
        slotCount: BREWING_STAND_SLOT_COUNT,
        title: '酿造台',
      };
    default:
      return null;
  }
}

export interface ContainerTransferCallbacks {
  onContainerUpdated?: (state: ContainerState) => void;
  onPullItemEntity?: (
    x: number,
    y: number,
    z: number,
    maxCount: number,
    acceptFilter?: (blockId: BlockId) => boolean,
  ) => { blockId: BlockId; count: number } | null;
}

export interface ContainerTransferHost {
  getReceivedMechanismPower(x: number, y: number, z: number): number;
  notifyObserversOfChange(x: number, y: number, z: number, reason: string): void;
  notifyComparatorsOfContainer(x: number, y: number, z: number): void;
}

/**
 * Container entities, slot routing, hopper transfer, and comparator fullness.
 * All world writes happen inside the caller's runInBatch boundary.
 */
export class ContainerTransferSystem {
  private readonly world: RedstoneWorldAccess;
  private readonly getCallbacks: () => ContainerTransferCallbacks;
  private readonly host: ContainerTransferHost;
  private readonly activeHoppers = new Set<string>();

  constructor(
    world: RedstoneWorldAccess,
    getCallbacks: () => ContainerTransferCallbacks,
    host: ContainerTransferHost,
  ) {
    this.world = world;
    this.getCallbacks = getCallbacks;
    this.host = host;
  }

  public reset(): void {
    this.activeHoppers.clear();
  }

  public registerHopper(x: number, y: number, z: number): void {
    this.activeHoppers.add(posKey(Math.floor(x), Math.floor(y), Math.floor(z)));
  }

  public unregisterHopper(x: number, y: number, z: number): void {
    this.activeHoppers.delete(posKey(Math.floor(x), Math.floor(y), Math.floor(z)));
  }

  public getActiveHopperCount(): number {
    return this.activeHoppers.size;
  }

  public unregisterChunk(cx: number, cz: number): void {
    const minX = cx * CHUNK_SIZE;
    const maxX = minX + CHUNK_SIZE - 1;
    const minZ = cz * CHUNK_SIZE;
    const maxZ = minZ + CHUNK_SIZE - 1;
    for (const key of this.activeHoppers) {
      const [x, , z] = parsePosKey(key);
      if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
        this.activeHoppers.delete(key);
      }
    }
  }

  public evaluateHopper(x: number, y: number, z: number): void {
    this.registerHopper(x, y, z);
    const meta = this.world.getMeta(x, y, z);
    const powered = this.host.getReceivedMechanismPower(x, y, z) > 0;
    const wasLocked = isHopperLocked(meta);

    if (powered !== wasLocked) {
      worldSetMeta(this.world, x, y, z, setHopperLocked(meta, powered));
      worldSetPower(this.world, x, y, z, powered ? 15 : 0);
      this.host.notifyObserversOfChange(
        x,
        y,
        z,
        powered ? 'hopper_lock' : 'hopper_unlock',
      );
    }
  }

  public tickHoppers(): void {
    if (this.activeHoppers.size === 0) return;

    const keys = Array.from(this.activeHoppers);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const [x, y, z] = parsePosKey(key);
      if (this.world.isLoaded && !this.world.isLoaded(x, y, z)) continue;

      if (this.world.getBlock(x, y, z) !== BlockId.HOPPER) {
        this.activeHoppers.delete(key);
        continue;
      }

      const meta = this.world.getMeta(x, y, z);
      const locked = isHopperLocked(meta);
      const slots = this.ensureContainerEntity(x, y, z, BlockId.HOPPER);
      const entity = this.world.getBlockEntity(x, y, z)!;
      let cooldown = typeof entity.data.cooldown === 'number' ? entity.data.cooldown : 0;

      if (locked) continue;
      if (cooldown > 0) {
        cooldown--;
        entity.data.cooldown = cooldown;
        if (cooldown > 0) continue;
      }

      let transferred = false;
      const outDir = getHopperOutputDir(meta);
      const tx = x + DIR6_DX[outDir];
      const ty = y + DIR6_DY[outDir];
      const tz = z + DIR6_DZ[outDir];
      if (ty >= MIN_Y && ty <= MAX_Y) {
        const targetId = this.world.getBlock(tx, ty, tz);
        if (isContainerBlock(targetId)) {
          const targetSlots = this.ensureContainerEntity(tx, ty, tz, targetId);
          if (this.transferOneItemIntoContainer(slots, targetId, targetSlots, outDir)) {
            transferred = true;
            if (targetId === BlockId.HOPPER) {
              this.registerHopper(tx, ty, tz);
              const targetEntity = this.world.getBlockEntity(tx, ty, tz)!;
              const previousCooldown =
                typeof targetEntity.data.cooldown === 'number'
                  ? targetEntity.data.cooldown
                  : 0;
              targetEntity.data.cooldown = Math.max(
                previousCooldown,
                HOPPER_TRANSFER_COOLDOWN_TICKS,
              );
              this.world.setBlockEntity(tx, ty, tz, targetEntity);
            } else {
              const targetEntity = this.world.getBlockEntity(tx, ty, tz)!;
              this.world.setBlockEntity(tx, ty, tz, targetEntity);
            }
            this.host.notifyComparatorsOfContainer(tx, ty, tz);
            this.emitContainerUpdated(tx, ty, tz, targetId, targetSlots);
          }
        }
      }

      if (y + 1 <= MAX_Y) {
        const sourceId = this.world.getBlock(x, y + 1, z);
        if (isContainerBlock(sourceId)) {
          const sourceSlots = this.ensureContainerEntity(x, y + 1, z, sourceId);
          const sourceEntity = this.world.getBlockEntity(x, y + 1, z);
          if (this.pullOneItemFromContainer(sourceId, sourceSlots, sourceEntity, slots)) {
            transferred = true;
            if (sourceEntity) {
              this.world.setBlockEntity(x, y + 1, z, sourceEntity);
            }
            this.host.notifyComparatorsOfContainer(x, y + 1, z);
            this.emitContainerUpdated(x, y + 1, z, sourceId, sourceSlots);
          }
        } else {
          const pullItemEntity = this.getCallbacks().onPullItemEntity;
          if (pullItemEntity) {
            const acceptFilter = (itemId: BlockId): boolean =>
              this.canSlotsAcceptItem(slots, HOPPER_SLOT_COUNT, itemId);
            if (this.hasAnySlotRoom(slots, HOPPER_SLOT_COUNT)) {
              const pulled = pullItemEntity(x, y, z, 1, acceptFilter);
              if (pulled && pulled.blockId !== BlockId.AIR && pulled.count > 0) {
                let inserted = 0;
                for (let count = 0; count < pulled.count; count++) {
                  if (this.insertOneItemIntoSlots(slots, HOPPER_SLOT_COUNT, pulled.blockId)) {
                    inserted++;
                  } else {
                    break;
                  }
                }
                if (inserted > 0) {
                  transferred = true;
                }
              }
            }
          }
        }
      }

      if (transferred) {
        entity.data.cooldown = HOPPER_TRANSFER_COOLDOWN_TICKS;
        this.world.setBlockEntity(x, y, z, entity);
        this.host.notifyComparatorsOfContainer(x, y, z);
        this.emitContainerUpdated(x, y, z, BlockId.HOPPER, slots);
      }
    }
  }

  private hasAnySlotRoom(slots: readonly InventorySlot[], capacity: number): boolean {
    for (let i = 0; i < capacity && i < slots.length; i++) {
      const slot = slots[i];
      if (!slot || slot.blockId === BlockId.AIR || slot.count <= 0) return true;
      const maxStack = Math.max(1, getMaxStackSize(slot.blockId));
      if (slot.count < maxStack) return true;
    }
    return false;
  }

  private canSlotsAcceptItem(
    slots: readonly InventorySlot[],
    capacity: number,
    itemId: BlockId,
  ): boolean {
    const maxStack = Math.max(1, getMaxStackSize(itemId));
    for (let i = 0; i < capacity && i < slots.length; i++) {
      const slot = slots[i];
      if (!slot || slot.blockId === BlockId.AIR || slot.count <= 0) return true;
      if (slot.blockId === itemId && slot.count < maxStack) return true;
    }
    return false;
  }

  private insertOneItemIntoSlots(
    destinationSlots: InventorySlot[],
    destinationCapacity: number,
    itemId: BlockId,
    allowedIndices?: readonly number[],
  ): boolean {
    const maxStack = Math.max(1, getMaxStackSize(itemId));
    const indices: number[] = [];
    if (allowedIndices) {
      for (let i = 0; i < allowedIndices.length; i++) {
        const index = allowedIndices[i];
        if (
          index >= 0 &&
          index < destinationCapacity &&
          index < destinationSlots.length
        ) {
          indices.push(index);
        }
      }
    } else {
      for (
        let i = 0;
        i < destinationCapacity && i < destinationSlots.length;
        i++
      ) {
        indices.push(i);
      }
    }

    if (maxStack > 1) {
      for (let i = 0; i < indices.length; i++) {
        const destination = destinationSlots[indices[i]];
        if (
          destination &&
          destination.blockId === itemId &&
          destination.count > 0 &&
          destination.count < maxStack
        ) {
          destination.count += 1;
          return true;
        }
      }
    }

    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      const destination = destinationSlots[index];
      if (!destination || destination.blockId === BlockId.AIR || destination.count <= 0) {
        destinationSlots[index] = { blockId: itemId, count: 1 };
        return true;
      }
    }
    return false;
  }

  public insertOneItemIntoContainer(
    targetId: BlockId,
    targetSlots: InventorySlot[],
    itemId: BlockId,
    pushDirection: Dir6,
  ): boolean {
    const spec = getContainerSpec(targetId);
    if (!spec) return false;

    if (isFurnaceBlock(targetId)) {
      if (pushDirection === Dir6.DOWN) {
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [0]);
      }
      if (pushDirection < 4) {
        if (getFuelTicks(itemId) <= 0) return false;
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [1]);
      }
      return false;
    }

    if (targetId === BlockId.BREWING_STAND) {
      if (pushDirection === Dir6.DOWN) {
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [0]);
      }
      if (pushDirection < 4) {
        if (itemId === BlockId.BLAZE_POWDER) {
          return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [4]);
        }
        if (isPotionItem(itemId) || itemId === BlockId.GLASS_BOTTLE) {
          return this.insertOneItemIntoSlots(
            targetSlots,
            spec.slotCount,
            itemId,
            [1, 2, 3],
          );
        }
      }
      return false;
    }

    return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId);
  }

  private transferOneItemIntoContainer(
    sourceSlots: InventorySlot[],
    targetId: BlockId,
    targetSlots: InventorySlot[],
    pushDirection: Dir6,
  ): boolean {
    for (let i = 0; i < sourceSlots.length; i++) {
      const source = sourceSlots[i];
      if (!source || source.blockId === BlockId.AIR || source.count <= 0) continue;
      if (
        this.insertOneItemIntoContainer(
          targetId,
          targetSlots,
          source.blockId as BlockId,
          pushDirection,
        )
      ) {
        source.count -= 1;
        if (source.count <= 0) {
          source.blockId = BlockId.AIR;
          source.count = 0;
        }
        return true;
      }
    }
    return false;
  }

  private pullOneItemFromContainer(
    sourceId: BlockId,
    sourceSlots: InventorySlot[],
    sourceEntity: BlockEntityData | undefined,
    hopperSlots: InventorySlot[],
  ): boolean {
    let candidateIndices: number[];
    if (isFurnaceBlock(sourceId)) {
      candidateIndices = [2];
      const fuelSlot = sourceSlots[1];
      if (fuelSlot && fuelSlot.blockId === BlockId.BUCKET && fuelSlot.count > 0) {
        candidateIndices.push(1);
      }
    } else if (sourceId === BlockId.BREWING_STAND) {
      const brewTicks =
        sourceEntity && typeof sourceEntity.data.brewTicks === 'number'
          ? sourceEntity.data.brewTicks
          : 0;
      if (brewTicks > 0) return false;
      candidateIndices = [1, 2, 3];
    } else {
      candidateIndices = [];
      for (let i = 0; i < sourceSlots.length; i++) candidateIndices.push(i);
    }

    for (let i = 0; i < candidateIndices.length; i++) {
      const source = sourceSlots[candidateIndices[i]];
      if (!source || source.blockId === BlockId.AIR || source.count <= 0) continue;
      if (
        this.insertOneItemIntoSlots(
          hopperSlots,
          HOPPER_SLOT_COUNT,
          source.blockId as BlockId,
        )
      ) {
        source.count -= 1;
        if (source.count <= 0) {
          source.blockId = BlockId.AIR;
          source.count = 0;
        }
        return true;
      }
    }
    return false;
  }

  public ensureContainerEntity(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
  ): InventorySlot[] {
    const spec = getContainerSpec(blockId);
    if (!spec) return [];

    const entity = this.world.getBlockEntity(x, y, z);
    if (!entity || entity.type !== spec.kind || !Array.isArray(entity.data.slots)) {
      const slots = createEmptySlots(spec.slotCount);
      let created: BlockEntityData;
      if (blockId === BlockId.HOPPER) {
        created = { type: 'hopper', data: { slots, cooldown: 0 } };
      } else if (isFurnaceBlock(blockId)) {
        created = {
          type: spec.kind,
          data: {
            slots,
            burnTicks: 0,
            burnMaxTicks: 0,
            cookTicks: 0,
            cookMaxTicks: blockId === BlockId.FURNACE ? 200 : 100,
          },
        };
      } else if (blockId === BlockId.BREWING_STAND) {
        created = {
          type: 'brewing_stand',
          data: { slots, brewTicks: 0, fuel: 0 },
        };
      } else {
        created = { type: spec.kind, data: { slots } };
      }
      this.world.setBlockEntity(x, y, z, created);
      return slots;
    }

    const slots = entity.data.slots as InventorySlot[];
    while (slots.length < spec.slotCount) {
      slots.push({ blockId: BlockId.AIR, count: 0 });
    }
    return slots;
  }

  public getContainerState(
    x: number,
    y: number,
    z: number,
  ): ContainerState | null {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    const spec = getContainerSpec(id);
    if (!spec) return null;

    const slots = this.ensureContainerEntity(bx, by, bz, id);
    const entity = this.world.getBlockEntity(bx, by, bz);
    const state: ContainerState = {
      kind: spec.kind,
      pos: [bx, by, bz],
      title: spec.title,
      slots: slots.map((slot) => ({ blockId: slot.blockId, count: slot.count })),
    };

    if (isFurnaceBlock(id) && entity) {
      const furnace = entity.data as unknown as Partial<FurnaceBlockEntityData>;
      state.burnTicks = typeof furnace.burnTicks === 'number' ? furnace.burnTicks : 0;
      state.burnMaxTicks =
        typeof furnace.burnMaxTicks === 'number' ? furnace.burnMaxTicks : 0;
      state.cookTicks = typeof furnace.cookTicks === 'number' ? furnace.cookTicks : 0;
      state.cookMaxTicks =
        typeof furnace.cookMaxTicks === 'number'
          ? furnace.cookMaxTicks
          : id === BlockId.FURNACE
            ? 200
            : 100;
    } else if (id === BlockId.BREWING_STAND && entity) {
      const brewing = entity.data as unknown as Partial<BrewingStandBlockEntityData>;
      state.brewTicks = typeof brewing.brewTicks === 'number' ? brewing.brewTicks : 0;
      state.fuel = typeof brewing.fuel === 'number' ? brewing.fuel : 0;
    }
    return state;
  }

  public setContainerSlots(
    x: number,
    y: number,
    z: number,
    nextSlots: readonly InventorySlot[],
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    const spec = getContainerSpec(id);
    if (!spec) return;

    const normalized = createEmptySlots(spec.slotCount);
    for (let i = 0; i < spec.slotCount && i < nextSlots.length; i++) {
      const slot = nextSlots[i];
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        const maxStack = Math.max(1, getMaxStackSize(slot.blockId));
        normalized[i] = {
          blockId: slot.blockId,
          count: Math.min(maxStack, Math.floor(slot.count)),
        };
      }
    }

    const existing = this.world.getBlockEntity(bx, by, bz);
    if (id === BlockId.HOPPER) {
      this.registerHopper(bx, by, bz);
      const cooldown =
        existing && typeof existing.data.cooldown === 'number' ? existing.data.cooldown : 0;
      this.world.setBlockEntity(bx, by, bz, {
        type: 'hopper',
        data: { slots: normalized, cooldown },
      });
    } else if (isFurnaceBlock(id)) {
      const previous = (existing?.data ?? {}) as Partial<FurnaceBlockEntityData>;
      this.world.setBlockEntity(bx, by, bz, {
        type: spec.kind,
        data: {
          slots: normalized,
          burnTicks: typeof previous.burnTicks === 'number' ? previous.burnTicks : 0,
          burnMaxTicks:
            typeof previous.burnMaxTicks === 'number' ? previous.burnMaxTicks : 0,
          cookTicks: typeof previous.cookTicks === 'number' ? previous.cookTicks : 0,
          cookMaxTicks:
            typeof previous.cookMaxTicks === 'number'
              ? previous.cookMaxTicks
              : id === BlockId.FURNACE
                ? 200
                : 100,
        },
      });
    } else if (id === BlockId.BREWING_STAND) {
      const previous = (existing?.data ?? {}) as Partial<BrewingStandBlockEntityData>;
      this.world.setBlockEntity(bx, by, bz, {
        type: 'brewing_stand',
        data: {
          slots: normalized,
          brewTicks: typeof previous.brewTicks === 'number' ? previous.brewTicks : 0,
          fuel: typeof previous.fuel === 'number' ? previous.fuel : 0,
        },
      });
    } else {
      this.world.setBlockEntity(bx, by, bz, {
        type: spec.kind,
        data: { slots: normalized },
      });
    }

    this.host.notifyComparatorsOfContainer(bx, by, bz);
  }

  public getContainerSlotsForSpill(
    x: number,
    y: number,
    z: number,
  ): Array<{ blockId: BlockId; count: number }> {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return [];

    const id = this.world.getBlock(bx, by, bz);
    const entity = this.world.getBlockEntity(bx, by, bz);
    if (!entity) return [];

    const drops: Array<{ blockId: BlockId; count: number }> = [];
    if (isContainerBlock(id) && Array.isArray(entity.data.slots)) {
      const slots = entity.data.slots as InventorySlot[];
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
          drops.push({
            blockId: slot.blockId as BlockId,
            count: Math.floor(slot.count),
          });
        }
      }
    } else if (id === BlockId.JUKEBOX) {
      const jukebox = entity.data as unknown as Partial<JukeboxBlockEntityData>;
      if (typeof jukebox.recordId === 'number' && jukebox.recordId !== BlockId.AIR) {
        drops.push({ blockId: jukebox.recordId as BlockId, count: 1 });
      }
    } else if (id === BlockId.LECTERN) {
      const lectern = entity.data as unknown as Partial<LecternBlockEntityData>;
      if (lectern.hasBook) {
        drops.push({ blockId: BlockId.BOOK, count: 1 });
      }
    }
    return drops;
  }

  public getContainerSignal(x: number, y: number, z: number): number {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return 0;

    const id = this.world.getBlock(bx, by, bz);
    const spec = getContainerSpec(id);
    if (!spec) return 0;
    const entity = this.world.getBlockEntity(bx, by, bz);
    if (!entity || !Array.isArray(entity.data.slots)) return 0;
    return computeContainerSignalFromSlots(
      entity.data.slots as InventorySlot[],
      spec.slotCount,
    );
  }

  public emitContainerUpdated(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    slots: readonly InventorySlot[],
  ): void {
    const callback = this.getCallbacks().onContainerUpdated;
    if (!callback) return;
    const spec = getContainerSpec(blockId);
    if (!spec) return;
    const entity = this.world.getBlockEntity(x, y, z);
    const state: ContainerState = {
      kind: spec.kind,
      pos: [x, y, z],
      title: spec.title,
      slots: slots.map((slot) => ({ blockId: slot.blockId, count: slot.count })),
    };
    if (isFurnaceBlock(blockId) && entity) {
      const furnace = entity.data as unknown as Partial<FurnaceBlockEntityData>;
      state.burnTicks = typeof furnace.burnTicks === 'number' ? furnace.burnTicks : 0;
      state.burnMaxTicks =
        typeof furnace.burnMaxTicks === 'number' ? furnace.burnMaxTicks : 0;
      state.cookTicks = typeof furnace.cookTicks === 'number' ? furnace.cookTicks : 0;
      state.cookMaxTicks =
        typeof furnace.cookMaxTicks === 'number'
          ? furnace.cookMaxTicks
          : blockId === BlockId.FURNACE
            ? 200
            : 100;
    } else if (blockId === BlockId.BREWING_STAND && entity) {
      const brewing = entity.data as unknown as Partial<BrewingStandBlockEntityData>;
      state.brewTicks = typeof brewing.brewTicks === 'number' ? brewing.brewTicks : 0;
      state.fuel = typeof brewing.fuel === 'number' ? brewing.fuel : 0;
    }
    callback(state);
  }
}
