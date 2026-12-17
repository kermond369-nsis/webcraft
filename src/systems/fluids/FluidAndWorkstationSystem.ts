import type {
  FluidAndWorkstationCallbacks,
  FluidAndWorkstationOptions,
  FluidRuntimeContext,
  FluidTickContext,
  FluidWorldAccess,
  SavedFluidTimers,
} from './FluidContracts';
import { BlockId } from '../../voxel/BlockRegistry';
import { normalizeWorldTick, sanitizeSavedFluidTimers } from './FluidShared';
import { FarmingFireSimulator } from './FarmingFireSimulator';
import { UtilityInteractions } from './UtilityInteractions';
import { WaterLavaSimulator } from './WaterLavaSimulator';
import { WorkstationSimulator } from './WorkstationSimulator';
import type { Chunk } from '../../voxel/Chunk';
import type { Vec3 } from '../../core/types';
import type {
  BoneMealResult,
  WorkstationInteractionResult,
} from './FluidContracts';

export type {
  BoneMealResult,
  FluidAndWorkstationCallbacks,
  FluidAndWorkstationOptions,
  FluidTickContext,
  FluidWorldAccess,
  SavedComposterTimer,
  SavedDripleafTimer,
  SavedFluidTimers,
  SavedFluidUpdate,
  WorkstationInteractionResult,
} from './FluidContracts';

export {
  FLUID_FALLING_BIT,
  FLUID_LEVEL_MASK,
  LAVA_FLOW_DELAY_TICKS,
  LAVA_MAX_FLOW_LEVEL,
  LAVA_STEP_DROP,
  WATER_FLOW_DELAY_TICKS,
  WATER_MAX_FLOW_LEVEL,
  WATER_STEP_DROP,
} from './WaterLavaSimulator';

export {
  BREWING_DISPLAY_MAX_TICKS,
  BREWING_FUEL_PER_POWDER,
  BREWING_SLOT_BOTTLES,
  BREWING_SLOT_FUEL,
  BREWING_SLOT_INGREDIENT,
  BREWING_STEP_PER_TICK,
  CAMPFIRE_COOK_TICKS,
  CAMPFIRE_EXTINGUISHED_BIT,
  CAMPFIRE_MAX_SLOTS,
  FAST_FURNACE_COOK_TICKS,
  FURNACE_COOK_TICKS,
  FURNACE_SLOT_FUEL,
  FURNACE_SLOT_INPUT,
  FURNACE_SLOT_OUTPUT,
  getBrewingOutput,
  getCampfireCookOutput,
} from './WorkstationSimulator';
export type { CampfireCookingSlot } from './WorkstationSimulator';

export {
  COMPOSTER_RIPEN_DELAY_TICKS,
  DRIPLEAF_TILT_FULL,
  DRIPLEAF_TILT_NONE,
  DRIPLEAF_TILT_PARTIAL,
  DRIPLEAF_TILT_UNSTABLE,
  getCompostChance,
} from './FarmingFireSimulator';

export {
  CAULDRON_META_EMPTY,
  CAULDRON_META_LAVA,
  CAULDRON_META_SNOW_FULL,
  CAULDRON_META_WATER_FULL,
} from './UtilityInteractions';

export class FluidAndWorkstationSystem {
  private readonly runtime: FluidRuntimeContext;
  private readonly waterLava: WaterLavaSimulator;
  private readonly workstations: WorkstationSimulator;
  private readonly farmingFire: FarmingFireSimulator;
  private readonly utilities: UtilityInteractions;
  private lastTick = 0;

  constructor(world: FluidWorldAccess, options: FluidAndWorkstationOptions = {}) {
    this.runtime = {
      world,
      sound: options.sound,
      callbacks: options.callbacks ?? {},
      growthSpeed: Math.max(1, options.growthSpeed ?? 1),
    };
    this.waterLava = new WaterLavaSimulator(this.runtime);
    this.workstations = new WorkstationSimulator(this.runtime);
    this.farmingFire = new FarmingFireSimulator(this.runtime);
    this.utilities = new UtilityInteractions(this.runtime, (x, y, z, radius) =>
      this.farmingFire.hasWaterNear(x, y, z, radius),
    );
  }

  public setCallbacks(callbacks: FluidAndWorkstationCallbacks): void {
    this.runtime.callbacks = callbacks;
  }

  public setGrowthSpeed(speed: number): void {
    this.runtime.growthSpeed = Math.max(1, Math.min(300, speed));
  }

  public getPendingFluidCount(): number {
    return this.waterLava.getPendingCount();
  }

  /** Clears all runtime queues and tracked workstation sets on world reload/reset. */
  public reset(currentTick = 0): void {
    this.lastTick = normalizeWorldTick(currentTick, 0);
    this.waterLava.reset();
    this.workstations.reset();
    this.farmingFire.reset();
  }

  /**
   * Restores the absolute world clock and optional persisted timers before chunk scans.
   * Invalid legacy timer fields are ignored; workstation state remains in chunk BlockEntities.
   */
  public restoreTimers(worldTick: number, state?: SavedFluidTimers): void {
    this.lastTick = normalizeWorldTick(worldTick, this.lastTick);
    const sanitized = sanitizeSavedFluidTimers(state);
    this.waterLava.restore(sanitized.fluidUpdates);
    this.farmingFire.restore(sanitized.composters, sanitized.dripleaves);
  }

  /** Serializes all absolute world-tick timers, including timers suspended on unloaded chunks. */
  public serializeTimers(): SavedFluidTimers {
    const farming = this.farmingFire.serialize();
    return {
      version: 1,
      fluidUpdates: this.waterLava.serialize(),
      composters: farming.composters,
      dripleaves: farming.dripleaves,
    };
  }

  public scanChunk(chunk: Chunk): void {
    this.waterLava.resumeChunk(chunk);
    this.workstations.scanChunk(chunk);
    this.farmingFire.scanChunk(chunk, this.lastTick);
  }

  public unregisterChunk(cx: number, cz: number): void {
    this.waterLava.suspendChunk(cx, cz);
    this.workstations.unregisterChunk(cx, cz);
    this.farmingFire.unregisterChunk(cx, cz);
  }

  public notifyWorkstationChanged(x: number, y: number, z: number): void {
    this.workstations.notifyWorkstationChanged(x, y, z);
  }

  public onBlockPlaced(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    _meta: number = 0,
  ): void {
    this.workstations.onBlockPlaced(x, y, z, blockId);
    this.farmingFire.onBlockPlaced(x, y, z, blockId);
    this.waterLava.onBlockPlaced(x, y, z, blockId, this.lastTick);
  }

  public onBlockBroken(x: number, y: number, z: number, previousBlockId: BlockId): void {
    this.workstations.onBlockBroken(x, y, z, previousBlockId);
    this.farmingFire.onBlockBroken(x, y, z, previousBlockId);
    this.waterLava.onBlockBroken(x, y, z, this.lastTick);
  }

  public scheduleFluidUpdate(
    x: number,
    y: number,
    z: number,
    delayTicks?: number,
  ): void {
    this.waterLava.scheduleFluidUpdate(x, y, z, this.lastTick, delayTicks);
  }

  public tick(currentTick: number, playerPos?: Vec3, ctx: FluidTickContext = {}): void {
    this.lastTick = normalizeWorldTick(currentTick, this.lastTick);
    const rng = ctx.rng ?? Math.random;
    const isRaining = ctx.isRaining === true;

    this.waterLava.tick(this.lastTick);
    this.workstations.tick(this.lastTick);
    this.farmingFire.tick(this.lastTick, playerPos, isRaining, rng);
  }

  public applyBoneMeal(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): BoneMealResult {
    return this.farmingFire.applyBoneMeal(x, y, z, rng);
  }

  public tryGrowTree(
    x: number,
    y: number,
    z: number,
    saplingId: BlockId,
    rng: () => number = Math.random,
  ): boolean {
    return this.farmingFire.tryGrowTree(x, y, z, saplingId, rng);
  }

  public interactCauldron(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    return this.utilities.interactCauldron(x, y, z, heldItem);
  }

  public interactComposter(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
    rng: () => number = Math.random,
  ): WorkstationInteractionResult {
    return this.farmingFire.interactComposter(x, y, z, heldItem, rng, this.lastTick);
  }

  public interactCampfire(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    return this.workstations.interactCampfire(x, y, z, heldItem);
  }

  public interactJukebox(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    return this.utilities.interactJukebox(x, y, z, heldItem);
  }

  public interactLectern(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId = BlockId.AIR,
  ): WorkstationInteractionResult {
    return this.utilities.interactLectern(x, y, z, heldItem);
  }

  public interactFarmlandTill(x: number, y: number, z: number): boolean {
    return this.utilities.interactFarmlandTill(x, y, z);
  }

  public interactBucket(
    targetPos: Vec3,
    placePos: Vec3,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    return this.waterLava.interactBucket(targetPos, placePos, heldItem, this.lastTick);
  }
}
