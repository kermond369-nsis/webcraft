import type {
  BrewingStandBlockEntityData,
  ContainerKind,
  FurnaceBlockEntityData,
  InventorySlot,
} from '../../core/types';
import {
  BlockId,
  getFuelTicks,
  getMaxStackSize,
  getToolProps,
  isFurnaceBlock,
} from '../../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  subIndex,
  type Chunk,
} from '../../voxel/Chunk';
import { getSmeltingResult, type FurnaceKind } from '../crafting/CraftingSystem';
import type {
  FluidRuntimeContext,
  WorkstationInteractionResult,
} from './FluidContracts';
import {
  isChunkLoadedAt,
  isCoordInChunk,
  parsePosKey,
  posKey,
} from './FluidShared';

export const FURNACE_SLOT_INPUT = 0;
export const FURNACE_SLOT_FUEL = 1;
export const FURNACE_SLOT_OUTPUT = 2;
export const FURNACE_COOK_TICKS = 200;
export const FAST_FURNACE_COOK_TICKS = 100;

export const BREWING_SLOT_INGREDIENT = 0;
export const BREWING_SLOT_BOTTLES = [1, 2, 3] as const;
export const BREWING_SLOT_FUEL = 4;
export const BREWING_DISPLAY_MAX_TICKS = 400;
export const BREWING_STEP_PER_TICK = 2;
export const BREWING_FUEL_PER_POWDER = 20;

export const CAMPFIRE_EXTINGUISHED_BIT = 0x04;
export const CAMPFIRE_MAX_SLOTS = 4;
export const CAMPFIRE_COOK_TICKS = 200;

export interface CampfireCookingSlot {
  inputId: BlockId;
  outputId: BlockId;
  ticksLeft: number;
}

const CAMPFIRE_COOKING_TABLE: Readonly<Record<number, BlockId>> = {
  [BlockId.RAW_BEEF]: BlockId.COOKED_BEEF,
  [BlockId.RAW_PORKCHOP]: BlockId.COOKED_PORKCHOP,
  [BlockId.RAW_CHICKEN]: BlockId.COOKED_CHICKEN,
  [BlockId.POTATO]: BlockId.BAKED_POTATO,
};

export function getCampfireCookOutput(itemId: BlockId | number): BlockId | null {
  return CAMPFIRE_COOKING_TABLE[itemId] ?? null;
}

export function getBrewingOutput(
  basePotionId: BlockId | number,
  ingredientId: BlockId | number,
): BlockId | null {
  if (basePotionId === BlockId.WATER_BOTTLE) {
    if (ingredientId === BlockId.NETHER_WART) return BlockId.AWKWARD_POTION;
    if (ingredientId === BlockId.FERMENTED_SPIDER_EYE) return BlockId.POTION_WEAKNESS;
    return null;
  }

  if (basePotionId === BlockId.AWKWARD_POTION) {
    switch (ingredientId) {
      case BlockId.GLISTERING_MELON:
        return BlockId.POTION_HEALING;
      case BlockId.GHAST_TEAR:
        return BlockId.POTION_REGENERATION;
      case BlockId.SUGAR:
        return BlockId.POTION_SWIFTNESS;
      case BlockId.SLIMEBALL:
      case BlockId.FEATHER:
        return BlockId.POTION_LEAPING;
      case BlockId.BLAZE_POWDER:
        return BlockId.POTION_STRENGTH;
      case BlockId.MAGMA_CREAM:
        return BlockId.POTION_FIRE_RESISTANCE;
      case BlockId.PUFFERFISH:
        return BlockId.POTION_WATER_BREATHING;
      case BlockId.GOLDEN_CARROT:
        return BlockId.POTION_NIGHT_VISION;
      case BlockId.PHANTOM_MEMBRANE:
        return BlockId.POTION_SLOW_FALLING;
      case BlockId.SPIDER_EYE:
        return BlockId.POTION_POISON;
      case BlockId.SHIELD:
      case BlockId.IRON_INGOT:
        return BlockId.POTION_TURTLE_MASTER;
      default:
        return null;
    }
  }

  if (ingredientId === BlockId.FERMENTED_SPIDER_EYE) {
    if (basePotionId === BlockId.POTION_NIGHT_VISION) return BlockId.POTION_INVISIBILITY;
    if (basePotionId === BlockId.POTION_SWIFTNESS || basePotionId === BlockId.POTION_LEAPING) {
      return BlockId.POTION_SLOWNESS;
    }
  }

  return null;
}

function makeEmptySlots(count: number): InventorySlot[] {
  const slots: InventorySlot[] = new Array(count);
  for (let i = 0; i < count; i++) {
    slots[i] = { blockId: BlockId.AIR, count: 0 };
  }
  return slots;
}

function furnaceBlockToKind(blockId: BlockId): FurnaceKind {
  if (blockId === BlockId.BLAST_FURNACE) return 'blast_furnace';
  if (blockId === BlockId.SMOKER) return 'smoker';
  return 'furnace';
}

function furnaceBlockToTitle(blockId: BlockId): string {
  if (blockId === BlockId.BLAST_FURNACE) return '高炉';
  if (blockId === BlockId.SMOKER) return '烟熏炉';
  return '熔炉';
}

export class WorkstationSimulator {
  private readonly activeFurnaces = new Set<string>();
  private readonly activeBrewingStands = new Set<string>();
  private readonly activeCampfires = new Set<string>();

  constructor(private readonly runtime: FluidRuntimeContext) {}

  public reset(): void {
    this.activeFurnaces.clear();
    this.activeBrewingStands.clear();
    this.activeCampfires.clear();
  }

  public scanChunk(chunk: Chunk): void {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;
    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const sub = chunk.subChunks[sy];
      if (!sub || sub.nonEmptyCount === 0) continue;
      const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
      const blocks = sub.blocks;
      for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
        for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
          for (let lx = 0; lx < SUBCHUNK_SIZE; lx++) {
            const idx = subIndex(lx, ly, lz);
            const id = blocks[idx];
            if (isFurnaceBlock(id)) {
              this.activeFurnaces.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.BREWING_STAND) {
              this.activeBrewingStands.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.CAMPFIRE) {
              const entity = chunk.getBlockEntity(lx, baseY + ly, lz);
              if (
                entity &&
                Array.isArray(entity.data.items) &&
                entity.data.items.length > 0
              ) {
                this.activeCampfires.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
              }
            }
          }
        }
      }
    }
  }

  public unregisterChunk(cx: number, cz: number): void {
    this.pruneInChunk(this.activeFurnaces, cx, cz);
    this.pruneInChunk(this.activeBrewingStands, cx, cz);
    this.pruneInChunk(this.activeCampfires, cx, cz);
  }

  public notifyWorkstationChanged(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.runtime.world.getBlock(bx, by, bz);
    if (isFurnaceBlock(id)) {
      this.activeFurnaces.add(posKey(bx, by, bz));
    } else if (id === BlockId.BREWING_STAND) {
      this.activeBrewingStands.add(posKey(bx, by, bz));
    }
  }

  public onBlockPlaced(x: number, y: number, z: number, blockId: BlockId): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (isFurnaceBlock(blockId)) {
      this.activeFurnaces.add(posKey(bx, by, bz));
    } else if (blockId === BlockId.BREWING_STAND) {
      this.activeBrewingStands.add(posKey(bx, by, bz));
    }
  }

  public onBlockBroken(x: number, y: number, z: number, previousBlockId: BlockId): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);
    if (isFurnaceBlock(previousBlockId)) {
      this.activeFurnaces.delete(key);
    } else if (previousBlockId === BlockId.BREWING_STAND) {
      this.activeBrewingStands.delete(key);
    } else if (previousBlockId === BlockId.CAMPFIRE) {
      this.spillCampfireItems(bx, by, bz);
    }
  }

  public tick(currentTick: number): void {
    this.tickFurnaces(currentTick);
    this.tickBrewingStands();
    this.tickCampfires(currentTick);
  }

  public interactCampfire(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = this.runtime.world;
    if (world.getBlock(bx, by, bz) !== BlockId.CAMPFIRE) return { handled: false };

    const meta = world.getMeta(bx, by, bz);
    const isLit = (meta & CAMPFIRE_EXTINGUISHED_BIT) === 0;
    if (!isLit) return { handled: false };

    if (getToolProps(heldItem)?.kind === 'shovel') {
      world.setMeta(bx, by, bz, meta | CAMPFIRE_EXTINGUISHED_BIT);
      this.spillCampfireItems(bx, by, bz);
      this.runtime.sound?.playFizz();
      this.runtime.callbacks.onSpawnSmoke?.([bx + 0.5, by + 0.55, bz + 0.5], 8);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'campfire_extinguish');
      return {
        handled: true,
        toast: '熄灭了营火',
      };
    }

    const outputId = getCampfireCookOutput(heldItem);
    if (outputId !== null) {
      const items = this.readCampfireItems(bx, by, bz);
      if (items.length >= CAMPFIRE_MAX_SLOTS) {
        return {
          handled: true,
          toast: '营火烤架已满 (4/4)',
        };
      }

      items.push({
        inputId: heldItem,
        outputId,
        ticksLeft: CAMPFIRE_COOK_TICKS,
      });
      world.setBlockEntity(bx, by, bz, {
        type: 'campfire',
        data: { items },
      });
      this.activeCampfires.add(posKey(bx, by, bz));
      this.runtime.sound?.playClick(true);
      this.runtime.callbacks.onSpawnSmoke?.([bx + 0.5, by + 0.65, bz + 0.5], 2);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'campfire_add_food');
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: `已放上营火烤制 (${items.length}/${CAMPFIRE_MAX_SLOTS})`,
      };
    }

    return { handled: false };
  }

  public getCampfireItems(x: number, y: number, z: number): CampfireCookingSlot[] {
    return this.readCampfireItems(x, y, z);
  }

  public spillCampfireItems(x: number, y: number, z: number): void {
    const key = posKey(x, y, z);
    this.activeCampfires.delete(key);
    const items = this.readCampfireItems(x, y, z);
    if (items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        this.runtime.callbacks.onSpawnDrop?.(x, y + 0.5, z, items[i].inputId, 1);
      }
      this.runtime.world.setBlockEntity(x, y, z, null);
    }
  }

  private pruneInChunk(set: Set<string>, cx: number, cz: number): void {
    for (const key of Array.from(set)) {
      const [x, , z] = parsePosKey(key);
      if (isCoordInChunk(x, z, cx, cz)) set.delete(key);
    }
  }

  private tickFurnaces(currentTick: number): void {
    if (this.activeFurnaces.size === 0) return;
    const world = this.runtime.world;

    for (const key of Array.from(this.activeFurnaces)) {
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;

      const id = world.getBlock(x, y, z);
      if (!isFurnaceBlock(id)) {
        this.activeFurnaces.delete(key);
        continue;
      }

      const kind = furnaceBlockToKind(id);
      const cookMax = id === BlockId.FURNACE ? FURNACE_COOK_TICKS : FAST_FURNACE_COOK_TICKS;
      const data = this.ensureFurnaceEntity(x, y, z, kind, cookMax);
      const input = data.slots[FURNACE_SLOT_INPUT];
      const fuel = data.slots[FURNACE_SLOT_FUEL];
      const output = data.slots[FURNACE_SLOT_OUTPUT];

      const prevBurn = data.burnTicks;
      const prevCook = data.cookTicks;
      let slotsChanged = false;

      if (data.burnTicks > 0) {
        data.burnTicks = Math.max(0, data.burnTicks - 1);
      }

      const recipe =
        input && input.blockId !== BlockId.AIR && input.count > 0
          ? getSmeltingResult(input.blockId as BlockId, kind)
          : null;

      const canAcceptOutput =
        recipe !== null &&
        (!output ||
          output.blockId === BlockId.AIR ||
          output.count <= 0 ||
          (output.blockId === recipe.outputId &&
            output.count + recipe.count <= Math.max(1, getMaxStackSize(recipe.outputId))));

      if (
        data.burnTicks <= 0 &&
        canAcceptOutput &&
        fuel &&
        fuel.blockId !== BlockId.AIR &&
        fuel.count > 0
      ) {
        const rawFuelTicks = getFuelTicks(fuel.blockId);
        if (rawFuelTicks > 0) {
          const effectiveFuel =
            id === BlockId.FURNACE ? rawFuelTicks : Math.max(1, Math.floor(rawFuelTicks / 2));
          data.burnTicks = effectiveFuel;
          data.burnMaxTicks = effectiveFuel;

          if (fuel.blockId === BlockId.LAVA_BUCKET) {
            fuel.blockId = BlockId.BUCKET;
            fuel.count = 1;
          } else {
            fuel.count -= 1;
            if (fuel.count <= 0) {
              fuel.blockId = BlockId.AIR;
              fuel.count = 0;
            }
          }
          slotsChanged = true;
        }
      }

      if (data.burnTicks > 0 && canAcceptOutput && recipe) {
        data.cookMaxTicks = cookMax;
        data.cookTicks += 1;
        if (data.cookTicks >= cookMax) {
          data.cookTicks = 0;
          const smeltedWetSponge = input.blockId === BlockId.WET_SPONGE;

          input.count -= 1;
          if (input.count <= 0) {
            input.blockId = BlockId.AIR;
            input.count = 0;
          }

          if (!output || output.blockId === BlockId.AIR || output.count <= 0) {
            data.slots[FURNACE_SLOT_OUTPUT] = {
              blockId: recipe.outputId,
              count: recipe.count,
            };
          } else {
            output.count += recipe.count;
          }

          if (smeltedWetSponge && fuel && fuel.blockId === BlockId.BUCKET && fuel.count === 1) {
            fuel.blockId = BlockId.WATER_BUCKET;
          }

          slotsChanged = true;
        }
      } else if (!canAcceptOutput) {
        data.cookTicks = 0;
      } else if (data.cookTicks > 0) {
        data.cookTicks = Math.max(0, data.cookTicks - 2);
      }

      const meta = world.getMeta(x, y, z);
      const shouldBeLit = data.burnTicks > 0;
      const wasLit = (meta & 0x08) !== 0;
      if (shouldBeLit !== wasLit) {
        const nextMeta = shouldBeLit ? meta | 0x08 : meta & ~0x08;
        world.setMeta(x, y, z, nextMeta);
        this.runtime.callbacks.onBlockStateChanged?.(
          x,
          y,
          z,
          shouldBeLit ? 'furnace_lit' : 'furnace_unlit',
        );
      }

      if (shouldBeLit && (currentTick + x * 7 + z * 13) % 24 === 0) {
        this.runtime.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.7, z + 0.5], 1);
      }

      const dirty = slotsChanged || data.burnTicks !== prevBurn || data.cookTicks !== prevCook;
      if (dirty) {
        world.setBlockEntity(x, y, z, {
          type: kind,
          data: data as unknown as Record<string, unknown>,
        });
        if (slotsChanged) {
          this.runtime.callbacks.onContainerChanged?.(x, y, z);
        }
        this.runtime.callbacks.onContainerUpdated?.({
          kind: kind as ContainerKind,
          pos: [x, y, z],
          title: furnaceBlockToTitle(id),
          slots: data.slots.map((slot) => ({ blockId: slot.blockId, count: slot.count })),
          burnTicks: data.burnTicks,
          burnMaxTicks: data.burnMaxTicks,
          cookTicks: data.cookTicks,
          cookMaxTicks: data.cookMaxTicks,
        });
      }
    }
  }

  private ensureFurnaceEntity(
    x: number,
    y: number,
    z: number,
    kind: FurnaceKind,
    cookMaxTicks: number,
  ): FurnaceBlockEntityData {
    const world = this.runtime.world;
    const existing = world.getBlockEntity(x, y, z);
    if (existing && Array.isArray(existing.data.slots)) {
      const slots = existing.data.slots as InventorySlot[];
      while (slots.length < 3) slots.push({ blockId: BlockId.AIR, count: 0 });
      return {
        slots,
        burnTicks:
          typeof existing.data.burnTicks === 'number' ? existing.data.burnTicks : 0,
        burnMaxTicks:
          typeof existing.data.burnMaxTicks === 'number' ? existing.data.burnMaxTicks : 0,
        cookTicks:
          typeof existing.data.cookTicks === 'number' ? existing.data.cookTicks : 0,
        cookMaxTicks:
          typeof existing.data.cookMaxTicks === 'number'
            ? existing.data.cookMaxTicks
            : cookMaxTicks,
      };
    }

    const fresh: FurnaceBlockEntityData = {
      slots: makeEmptySlots(3),
      burnTicks: 0,
      burnMaxTicks: 0,
      cookTicks: 0,
      cookMaxTicks,
    };
    world.setBlockEntity(x, y, z, {
      type: kind,
      data: fresh as unknown as Record<string, unknown>,
    });
    return fresh;
  }

  private tickBrewingStands(): void {
    if (this.activeBrewingStands.size === 0) return;
    const world = this.runtime.world;

    for (const key of Array.from(this.activeBrewingStands)) {
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;

      if (world.getBlock(x, y, z) !== BlockId.BREWING_STAND) {
        this.activeBrewingStands.delete(key);
        continue;
      }

      const data = this.ensureBrewingStandEntity(x, y, z);
      const prevBrew = data.brewTicks;
      const prevFuel = data.fuel;
      let slotsChanged = false;

      const blazeSlot = data.slots[BREWING_SLOT_FUEL];
      if (
        data.fuel <= 0 &&
        blazeSlot &&
        blazeSlot.blockId === BlockId.BLAZE_POWDER &&
        blazeSlot.count > 0
      ) {
        data.fuel = BREWING_FUEL_PER_POWDER;
        blazeSlot.count -= 1;
        if (blazeSlot.count <= 0) {
          blazeSlot.blockId = BlockId.AIR;
          blazeSlot.count = 0;
        }
        slotsChanged = true;
      }

      const ingSlot = data.slots[BREWING_SLOT_INGREDIENT];
      const ingId = ingSlot && ingSlot.count > 0 ? (ingSlot.blockId as BlockId) : BlockId.AIR;

      let canBrew = false;
      if (ingId !== BlockId.AIR && data.fuel > 0) {
        for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
          const bottleSlot = data.slots[BREWING_SLOT_BOTTLES[i]];
          if (
            bottleSlot &&
            bottleSlot.blockId !== BlockId.AIR &&
            bottleSlot.count > 0 &&
            getBrewingOutput(bottleSlot.blockId, ingId) !== null
          ) {
            canBrew = true;
            break;
          }
        }
      }

      if (canBrew) {
        if (data.brewTicks <= 0) {
          data.brewTicks = BREWING_DISPLAY_MAX_TICKS;
        } else {
          data.brewTicks = Math.max(0, data.brewTicks - BREWING_STEP_PER_TICK);
          if (data.brewTicks === 0) {
            for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
              const bottleIndex = BREWING_SLOT_BOTTLES[i];
              const bottleSlot = data.slots[bottleIndex];
              if (!bottleSlot || bottleSlot.blockId === BlockId.AIR || bottleSlot.count <= 0) {
                continue;
              }
              const nextPotion = getBrewingOutput(bottleSlot.blockId, ingId);
              if (nextPotion !== null) {
                data.slots[bottleIndex] = { blockId: nextPotion, count: 1 };
              }
            }
            if (ingSlot) {
              ingSlot.count -= 1;
              if (ingSlot.count <= 0) {
                ingSlot.blockId = BlockId.AIR;
                ingSlot.count = 0;
              }
            }
            data.fuel = Math.max(0, data.fuel - 1);
            slotsChanged = true;

            this.runtime.sound?.playBrew();
            this.runtime.callbacks.onSpawnParticles?.([x + 0.5, y + 0.9, z + 0.5], 'brew');
            this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'brew_complete');
          }
        }
      } else {
        data.brewTicks = 0;
      }

      let bottleMask = 0;
      for (let i = 0; i < BREWING_SLOT_BOTTLES.length; i++) {
        const slot = data.slots[BREWING_SLOT_BOTTLES[i]];
        if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
          bottleMask |= 1 << i;
        }
      }
      if ((world.getMeta(x, y, z) & 0x07) !== bottleMask) {
        world.setMeta(x, y, z, bottleMask);
      }

      const dirty = slotsChanged || data.brewTicks !== prevBrew || data.fuel !== prevFuel;
      if (dirty) {
        world.setBlockEntity(x, y, z, {
          type: 'brewing_stand',
          data: data as unknown as Record<string, unknown>,
        });
        if (slotsChanged) {
          this.runtime.callbacks.onContainerChanged?.(x, y, z);
        }
        this.runtime.callbacks.onContainerUpdated?.({
          kind: 'brewing_stand',
          pos: [x, y, z],
          title: '酿造台',
          slots: data.slots.map((slot) => ({ blockId: slot.blockId, count: slot.count })),
          brewTicks: data.brewTicks,
          fuel: data.fuel,
        });
      }
    }
  }

  private ensureBrewingStandEntity(
    x: number,
    y: number,
    z: number,
  ): BrewingStandBlockEntityData {
    const world = this.runtime.world;
    const existing = world.getBlockEntity(x, y, z);
    if (existing && Array.isArray(existing.data.slots)) {
      const slots = existing.data.slots as InventorySlot[];
      while (slots.length < 5) slots.push({ blockId: BlockId.AIR, count: 0 });
      return {
        slots,
        brewTicks:
          typeof existing.data.brewTicks === 'number' ? existing.data.brewTicks : 0,
        fuel: typeof existing.data.fuel === 'number' ? existing.data.fuel : 0,
      };
    }

    const fresh: BrewingStandBlockEntityData = {
      slots: makeEmptySlots(5),
      brewTicks: 0,
      fuel: 0,
    };
    world.setBlockEntity(x, y, z, {
      type: 'brewing_stand',
      data: fresh as unknown as Record<string, unknown>,
    });
    return fresh;
  }

  private tickCampfires(currentTick: number): void {
    if (this.activeCampfires.size === 0) return;
    const world = this.runtime.world;

    for (const key of Array.from(this.activeCampfires)) {
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;

      if (world.getBlock(x, y, z) !== BlockId.CAMPFIRE) {
        this.activeCampfires.delete(key);
        continue;
      }

      if ((world.getMeta(x, y, z) & CAMPFIRE_EXTINGUISHED_BIT) !== 0) {
        this.spillCampfireItems(x, y, z);
        continue;
      }

      const items = this.readCampfireItems(x, y, z);
      if (items.length === 0) {
        this.activeCampfires.delete(key);
        world.setBlockEntity(x, y, z, null);
        continue;
      }

      const remaining: CampfireCookingSlot[] = [];
      let finishedAny = false;
      for (let i = 0; i < items.length; i++) {
        const slot = items[i];
        slot.ticksLeft -= 1;
        if (slot.ticksLeft <= 0) {
          finishedAny = true;
          this.runtime.callbacks.onSpawnDrop?.(x, y + 0.6, z, slot.outputId, 1);
          this.runtime.sound?.playItemPickup();
          this.runtime.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.75, z + 0.5], 5);
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'campfire_cook_done');
        } else {
          remaining.push(slot);
        }
      }

      if (remaining.length === 0) {
        this.activeCampfires.delete(key);
        world.setBlockEntity(x, y, z, null);
      } else {
        world.setBlockEntity(x, y, z, {
          type: 'campfire',
          data: { items: remaining },
        });
        if (!finishedAny && (currentTick + x * 7 + z * 11) % 24 === 0) {
          this.runtime.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.7, z + 0.5], 1);
        }
      }
    }
  }

  private readCampfireItems(x: number, y: number, z: number): CampfireCookingSlot[] {
    const entity = this.runtime.world.getBlockEntity(x, y, z);
    if (!entity || !Array.isArray(entity.data.items)) return [];
    const raw = entity.data.items as Array<Partial<CampfireCookingSlot>>;
    const result: CampfireCookingSlot[] = [];
    for (let i = 0; i < raw.length && result.length < CAMPFIRE_MAX_SLOTS; i++) {
      const slot = raw[i];
      if (
        slot &&
        typeof slot.outputId === 'number' &&
        slot.outputId !== BlockId.AIR &&
        typeof slot.ticksLeft === 'number' &&
        Number.isFinite(slot.ticksLeft)
      ) {
        const inputId =
          typeof slot.inputId === 'number' && slot.inputId !== BlockId.AIR
            ? (slot.inputId as BlockId)
            : (slot.outputId as BlockId);
        result.push({
          inputId,
          outputId: slot.outputId as BlockId,
          ticksLeft: Math.max(1, Math.floor(slot.ticksLeft)),
        });
      }
    }
    return result;
  }
}
