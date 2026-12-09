/**
 * Deterministic Full Redstone Simulation Engine for WebCraft (Phase 2 & Phase 3 ready).
 *
 * Architecture:
 * - **True Strong vs Weak Power Model**:
 *   - Conductive solid blocks pack `(strong << 4) | weak` in Chunk's 8-bit `power` byte.
 *   - Strong power is injected by Repeaters, Comparators, Lit Torches (block above),
 *     Levers/Buttons (attached block), Pressure Plates (block below), Pulsing Observers,
 *     and Phase 3 External Power Providers (e.g. struck Lightning Rods).
 *   - Weak power is injected exclusively by Redstone Dust (on top or horizontally pointing in).
 *   - Weakly powered solid blocks activate adjacent mechanisms/diodes/torches, and NEVER
 *     re-power adjacent Redstone Dust!
 * - **Incremental Local Signal Solver**:
 *   - 7-phase local convergence (Dust meta -> Strong power -> Previously-powered dust reset
 *     -> Bucketed 15..1 BFS relaxation -> Dust commit -> Weak power -> Reactive components),
 *     strictly local to affected networks (never full-chunk scans) with iterative cascade
 *     protection and single-pass batched SubChunk remeshing.
 * - **Authentic Redstone Components on Deterministic 20 TPS / 10 Hz `TickScheduler`**:
 *   - Redstone Dust (0..15 attenuation, auto-topology, straight-wire pointing, step-up/down,
 *     opaque ceiling cut-off, transparent glass upward-only diode).
 *   - Redstone Torch (1-RT inversion + 60-tick / >8-toggle burnout protection + clean recovery).
 *   - Repeater (1..4 RT exact timing, pulse preservation, side-locking D-latch).
 *   - Comparator (1-RT Compare & Subtract modes, analog fader decay, Chest/Hopper fullness
 *     reading both directly and through 1 conductive solid block).
 *   - Observer (6-dir block placement/break/state detection -> exact 1-RT strong pulse from rear).
 *   - Lever, Stone Button (20 gt), Oak Button (30 gt), Pressure Plate (20 gt debounce),
 *     Redstone Lamp (instant ON, 2-RT OFF delay), Iron/Oak Doors (synced halves),
 *     Iron Trapdoor, Note Block (rising-edge latch + 25-semitone procedural synthesis),
 *     Chest (27 slots), Hopper (5 slots, 8-tick transfer, Redstone locking), and
 *     Pistons / Sticky Pistons (via `PistonSystem`).
 */

import type {
  BlockEntityData,
  BrewingStandBlockEntityData,
  ContainerKind,
  ContainerState,
  FurnaceBlockEntityData,
  InventorySlot,
  JukeboxBlockEntityData,
  LecternBlockEntityData,
  RedstoneSimState,
  ScheduledTickData,
  Vec3,
} from '../../core/types';
import type { TickScheduler } from '../../core/TickScheduler';
import {
  BlockId,
  getFuelTicks,
  getMaxStackSize,
  isContainerBlock,
  isFurnaceBlock,
  isOpaque,
  isPotionItem,
  isPressurePlateBlock,
  isRailBlock,
  isRedstoneConductor,
  isSolid,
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
import {
  NOTE_PITCH_NAMES,
  getInstrumentDisplayName,
  resolveNoteInstrument,
  type SoundEngine,
} from '../../audio/SoundEngine';
import {
  CHEST_SLOT_COUNT,
  DIR4_DX,
  DIR4_DZ,
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  Dir6,
  DirH,
  DustConn,
  HOPPER_SLOT_COUNT,
  HOPPER_TRANSFER_COOLDOWN_TICKS,
  LAMP_OFF_DELAY_TICKS,
  MAX_STACK_SIZE,
  MOUNT_ATTACH_DX,
  MOUNT_ATTACH_DY,
  MOUNT_ATTACH_DZ,
  OAK_BUTTON_TICKS,
  PRESSURE_PLATE_DEBOUNCE_TICKS,
  PRIORITY_DIODE_INTO_DIODE,
  PRIORITY_DIODE_OFF,
  PRIORITY_DIODE_ON,
  PRIORITY_LAMP_OFF,
  PRIORITY_NORMAL,
  REDSTONE_TICK_GT,
  STONE_BUTTON_TICKS,
  TORCH_BURNOUT_COOLDOWN_TICKS,
  TORCH_BURNOUT_MAX_TOGGLES,
  TORCH_BURNOUT_WINDOW_TICKS,
  computeContainerSignalFromSlots,
  createEmptySlots,
  dustPointsInDir,
  getButtonMount,
  getComparatorFacing,
  getDoorFacing,
  getEffectiveSolidPower,
  getHopperOutputDir,
  getInteractionHint,
  getLeverMount,
  getLightningRodAttachDir6,
  getMountAttachDir6,
  getNotePitch,
  getObserverDetectFace,
  getObserverOutputFace,
  getPistonFacing,
  getPistonHeadFacing,
  getRepeaterDelayIdx,
  getRepeaterDelayTicks,
  getRepeaterFacing,
  getSignalPower,
  getStrongPower,
  getTorchMount,
  getWeakPower,
  isButtonPressed,
  isComparatorLit,
  isComparatorSubtract,
  isDoorOpen,
  isDoorUpper,
  isHopperLocked,
  isLeverOn,
  isLightningRodEnergized,
  isNotePrevPowered,
  isObserverPulsing,
  isPistonExtended,
  isPlatePressed,
  isRepeaterLit,
  isRepeaterLocked,
  isTorchLit,
  isTrapdoorOpen,
  leftDirH,
  oppositeDir6,
  oppositeDirH,
  packComparatorMeta,
  packDustMeta,
  packNoteMeta,
  packRepeaterMeta,
  packSolidPower,
  parsePosKey,
  posKey,
  rightDirH,
  setButtonPressed,
  setDoorOpen,
  setHopperLocked,
  setLeverOn,
  setObserverPulsing,
  setPlatePressed,
  setTorchLit,
  setTrapdoorOpen,
  worldSetBlock,
  worldSetMeta,
  worldSetPower,
  type ExternalPowerProvider,
  type RedstoneDebugInfo,
  type RedstoneEventCallbacks,
  type RedstoneInteractionResult,
  type RedstoneWorldAccess,
} from './RedstoneBits';
import { PistonSystem, type PoppedBreakableBlock } from './PistonSystem';

// =========================================================================
// MC 1.17 Redstone Expansion Bit Helpers & Constants
// =========================================================================

export const DISPENSER_SLOT_COUNT = 9;
export const FURNACE_SLOT_COUNT = 3;
export const BREWING_STAND_SLOT_COUNT = 5;
export const TRIPWIRE_MAX_LENGTH = 40;
export const TRIPWIRE_PULSE_TICKS = 10;
export const RAIL_MAX_POWER_PROPAGATION = 8;
export const SCULK_SENSOR_RANGE = 8;
export const SCULK_SENSOR_ACTIVE_TICKS = 40;
export const DAY_TICKS = 24000;

/** Dispenser / Dropper: bits 0..2 = 6-dir facing (`Dir6`), bit 3 (`0x08`) = rising-edge latch. */
export function getDispenserFacing(meta: number): Dir6 {
  const f = meta & 0x07;
  return (f <= 5 ? f : Dir6.NORTH) as Dir6;
}
export function isDispenserPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setDispenserPowered(meta: number, powered: boolean): number {
  return powered ? (meta | 0x08) : (meta & ~0x08);
}

/** Daylight Detector: bit 0 (`0x01`) = inverted (night sensor). */
export function isDaylightInverted(meta: number): boolean {
  return (meta & 0x01) !== 0;
}
export function setDaylightInverted(meta: number, inverted: boolean): number {
  return inverted ? (meta | 0x01) : (meta & ~0x01);
}

/** Oak Fence Gate: bits 0..1 = facing (`DirH`), bit 2 (`0x04`) = OPEN. */
export function getFenceGateFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isFenceGateOpen(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function setFenceGateOpen(meta: number, open: boolean): number {
  return open ? (meta | 0x04) : (meta & ~0x04);
}

/** Tripwire Hook: bits 0..1 = outward facing (`DirH`), bit 2 (`0x04`) = ATTACHED, bit 3 (`0x08`) = POWERED. */
export function getTripwireHookFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isTripwireHookAttached(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function isTripwireHookPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function packTripwireHookMeta(facing: DirH, attached: boolean, powered: boolean): number {
  return (facing & 0x03) | (attached ? 0x04 : 0) | (powered ? 0x08 : 0);
}

/** Lectern: bits 0..1 = facing, bit 2 (`0x04`) = HAS_BOOK, bit 3 (`0x08`) = PULSING. */
export function isLecternPulsing(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setLecternPulsing(meta: number, pulsing: boolean): number {
  return pulsing ? (meta | 0x08) : (meta & ~0x08);
}

/**
 * Rails:
 * - Normal `RAIL`: `meta & 0x0f` = shape `0..9` (`0=NS, 1=EW, 2=AscE, 3=AscW, 4=AscN, 5=AscS, 6=SE, 7=SW, 8=NW, 9=NE`).
 * - `POWERED_RAIL` / `DETECTOR_RAIL` / `ACTIVATOR_RAIL`: `meta & 0x07` = shape `0..5`, `meta & 0x08` = POWERED.
 */
export function getRailShape(blockId: BlockId | number, meta: number): number {
  return blockId === BlockId.RAIL ? (meta & 0x0f) : (meta & 0x07);
}
export function isRailPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setRailPowered(meta: number, powered: boolean): number {
  return powered ? ((meta & 0x07) | 0x08) : (meta & 0x07);
}

/** Sculk Sensor: bit 3 (`0x08`) = ACTIVE (matches ExtraBlockShapes glowing tendril state). */
export function isSculkSensorActive(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setSculkSensorActive(meta: number, active: boolean): number {
  return active ? (meta | 0x08) : (meta & ~0x08);
}

/** Optional query returning the number of ItemEntities inside the world AABB `[minX..maxX] × [minY..maxY] × [minZ..maxZ]`. */
export type ItemEntityCountQuery = (
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
) => number;

/** Optional result returned by `onDispenserFire` to customize item consumption/replacement (e.g. Buckets, Flint & Steel). */
export interface DispenserFireResult {
  keepItem?: boolean;
  replacementItemId?: BlockId;
}

/** Extended Redstone callbacks including MC 1.17 TNT, Dispenser/Dropper, Hopper item pickup & Sculk Sensor hooks. */
export interface RedstoneEngineCallbacks extends RedstoneEventCallbacks {
  /** Fired when TNT is powered by Redstone (TNT block has already been removed). */
  onIgniteTnt?: (x: number, y: number, z: number) => void;
  /** Fired when a Dispenser fires an item, or a Dropper drops an item into open space (not a container). */
  onDispenserFire?: (
    x: number,
    y: number,
    z: number,
    dir6: Dir6,
    kind: 'dispenser' | 'dropper',
    slotIdx: number,
    itemId: BlockId,
  ) => DispenserFireResult | void;
  /**
   * Called by an unlocked Hopper when there is no container directly above it,
   * pulling dropped 3D `ItemEntity` stacks overlapping `[x, x+1] × [y+0.5, y+2.0] × [z, z+1]`.
   */
  onPullItemEntity?: (
    x: number,
    y: number,
    z: number,
    maxCount: number,
    acceptFilter?: (blockId: BlockId) => boolean,
  ) => { blockId: BlockId; count: number } | null;
  /** Optional visual/audio callback fired when a Sculk Sensor triggers on a nearby vibration. */
  onSculkVibration?: (
    sensorPos: Vec3,
    sourcePos: Vec3,
    signal: number,
    frequency: number,
  ) => void;
  /** Fired whenever a Piston pops a breakable-on-push block so caller can spawn 3D item drops. */
  onBreakableBlockPopped?: (
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    meta: number,
  ) => void;
}

export interface RedstoneEngineOptions {
  sound?: SoundEngine;
  callbacks?: RedstoneEngineCallbacks;
  externalPowerProviders?: ExternalPowerProvider[];
}

type ExtendedRedstoneWorldAccess = RedstoneWorldAccess & {
  getSkyLight?(x: number, y: number, z: number): number;
};

type TickKind =
  | 'torch'
  | 'torch_recover'
  | 'repeater'
  | 'comparator'
  | 'observer_on'
  | 'observer_off'
  | 'button_off'
  | 'plate_check'
  | 'lamp_off'
  | 'piston_eval'
  | 'target_off'
  | 'tripwire_off'
  | 'lectern_off'
  | 'sculk_off'
  | 'detector_rail_off';

const MAX_DUST_SOLVE_NODES = 4096;
const MAX_CASCADE_ITERATIONS = 24;
const ORE_SPARK_COOLDOWN_TICKS = 8;

interface DustNode {
  x: number;
  y: number;
  z: number;
  key: string;
  oldPower: number;
  newPower: number;
}

interface TargetPulseState {
  power: number;
  expiresTick: number;
}

interface SculkPulseState {
  signal: number;
  frequency: number;
  expiresTick: number;
}

interface ContainerSpec {
  kind: ContainerKind;
  slotCount: number;
  title: string;
}

function getContainerSpec(blockId: BlockId | number): ContainerSpec | null {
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
      return { kind: 'brewing_stand', slotCount: BREWING_STAND_SLOT_COUNT, title: '酿造台' };
    default:
      return null;
  }
}

function isWoolBlock(id: BlockId | number): boolean {
  return id >= BlockId.WHITE_WOOL && id <= BlockId.BLACK_WOOL;
}

function getJukeboxDiscSignal(recordId: number): number {
  if (!recordId || recordId === BlockId.AIR) return 0;
  switch (recordId) {
    case BlockId.MUSIC_DISC_CAT:
      return 2;
    case BlockId.MUSIC_DISC_BLOCKS:
      return 3;
    case BlockId.MUSIC_DISC_PIGSTEP:
      return 13;
    default:
      return Math.max(1, Math.min(13, (recordId % 13) + 1));
  }
}

function getExtendedInteractionHint(blockId: BlockId | number, meta: number): string | undefined {
  const base = getInteractionHint(blockId, meta);
  if (base) return base;
  switch (blockId) {
    case BlockId.DAYLIGHT_DETECTOR:
      return isDaylightInverted(meta) ? '右键 切换为日间探测模式' : '右键 切换为夜间反相模式';
    case BlockId.DISPENSER:
      return '右键 打开发射器';
    case BlockId.DROPPER:
      return '右键 打开投掷器';
    case BlockId.TRAPPED_CHEST:
      return '右键 打开陷阱箱';
    case BlockId.BARREL:
      return '右键 打开木桶';
    case BlockId.OAK_TRAPDOOR:
      return isTrapdoorOpen(meta) ? '右键 关闭橡木活板门' : '右键 打开橡木活板门';
    case BlockId.OAK_FENCE_GATE:
      return isFenceGateOpen(meta) ? '右键 关闭橡木栅栏门' : '右键 打开橡木栅栏门';
    case BlockId.FURNACE:
      return '右键 打开熔炉';
    case BlockId.BLAST_FURNACE:
      return '右键 打开高炉';
    case BlockId.SMOKER:
      return '右键 打开烟熏炉';
    case BlockId.BREWING_STAND:
      return '右键 打开酿造台';
    case BlockId.LECTERN:
      return '右键 讲台放书 / 翻页';
    case BlockId.COMPOSTER:
      return (meta & 0x0f) >= 8 ? '右键 收取骨粉' : '右键 投入堆肥材料';
    case BlockId.JUKEBOX:
      return '右键 插入 / 取出唱片';
    case BlockId.CAULDRON:
      return '右键 使用桶 / 玻璃瓶交互';
    default:
      return undefined;
  }
}

/**
 * Full Redstone Circuit, Mechanism, Container, and Tick Simulation Engine.
 */
export class RedstoneEngine {
  public readonly pistons: PistonSystem;

  private readonly world: ExtendedRedstoneWorldAccess;
  private readonly scheduler: TickScheduler;
  private readonly sound?: SoundEngine;
  private callbacks: RedstoneEngineCallbacks;

  private _paused = false;
  private _simSpeed: 1 | 2 | 4 = 1;

  /** Deduplication map (`"x,y,z|kind" -> targetTick`) preventing duplicate scheduled ticks. */
  private readonly pendingTicks = new Map<string, number>();
  /** Rolling toggle timestamps per Redstone Torch for 60-tick / >8-toggle burnout protection. */
  private readonly torchToggleHistory = new Map<string, number[]>();
  /** Burnout expiration game tick per burned-out Redstone Torch. */
  private readonly torchBurnoutUntil = new Map<string, number>();
  /** Active loaded Hoppers keyed by `posKey(x, y, z)`. */
  private readonly activeHoppers = new Set<string>();
  /** Active loaded Daylight Detectors keyed by `posKey(x, y, z)`. */
  private readonly activeDaylightDetectors = new Set<string>();
  /** Active loaded Sculk Sensors keyed by `posKey(x, y, z)`. */
  private readonly activeSculkSensors = new Set<string>();
  /** Loaded item-sensitive pressure plates (Oak / Light Weighted / Heavy Weighted). */
  private readonly trackedItemPlates = new Set<string>();
  /** Loaded Tripwire blocks for entity/item crossing checks. */
  private readonly trackedTripwires = new Set<string>();
  /** Loaded Detector Rails for entity/item crossing checks. */
  private readonly trackedDetectorRails = new Set<string>();
  /** Pressure plates currently depressed (`posKey -> lastActiveTick`). */
  private readonly activePlates = new Map<string, number>();
  /** Coordinates the player's footprint currently overlaps (pressure plates). */
  private readonly playerStandingPlates = new Set<string>();
  /** Detector rails currently depressed (`posKey -> lastActiveTick`). */
  private readonly activeDetectorRails = new Map<string, number>();
  /** Detector rails currently overlapped by player. */
  private readonly playerStandingDetectorRails = new Set<string>();
  /** Active Target Block pulses (`posKey -> { power, expiresTick }`). */
  private readonly activeTargets = new Map<string, TargetPulseState>();
  /** Currently open Trapped Chests emitting Redstone signal 1. */
  private readonly openTrappedChests = new Set<string>();
  /** Active Tripwire Hook pulse expirations (`posKey -> expiresTick`). */
  private readonly activeTripwireHooks = new Map<string, number>();
  /** Active Sculk Sensor vibration states (`posKey -> { signal, frequency, expiresTick }`). */
  private readonly activeSculkPulses = new Map<string, SculkPulseState>();
  /** Cached last world time & storm state for immediate Daylight Detector inversion toggles. */
  private lastWorldTime = 6000;
  private lastIsStorming = false;
  /** Throttle tick for redstone ore step sparks. */
  private lastOreSparkTick = -100;

  /** Explicit per-coordinate external strong power overrides (e.g. Phase 3 Lightning Rod). */
  private readonly externalStrongOverrides = new Map<string, number>();
  /** Registered Phase 3 external power provider hooks. */
  private readonly externalProviders: ExternalPowerProvider[] = [];

  /** Deferred dirty coordinates accumulated across cascades during a solve. */
  private readonly cascadeDirty = new Map<string, Vec3>();
  private solvingNetwork = false;

  constructor(
    world: RedstoneWorldAccess,
    scheduler: TickScheduler,
    options: RedstoneEngineOptions = {},
  ) {
    this.world = world as ExtendedRedstoneWorldAccess;
    this.scheduler = scheduler;
    this.sound = options.sound;
    this.callbacks = options.callbacks ?? {};
    if (options.externalPowerProviders) {
      this.externalProviders.push(...options.externalPowerProviders);
    }
    this.pistons = new PistonSystem(this.world, this.sound, this.callbacks);
  }

  // =========================================================================
  // Simulation Controls & Telemetry
  // =========================================================================

  public get paused(): boolean {
    return this._paused;
  }

  public set paused(value: boolean) {
    this._paused = value;
  }

  public togglePause(): boolean {
    this._paused = !this._paused;
    return this._paused;
  }

  public get simSpeed(): 1 | 2 | 4 {
    return this._simSpeed;
  }

  public set simSpeed(speed: 1 | 2 | 4) {
    this._simSpeed = speed;
  }

  public setSimSpeed(speed: 1 | 2 | 4): void {
    this._simSpeed = speed;
  }

  public getSimState(): RedstoneSimState {
    return {
      paused: this._paused,
      speed: this._simSpeed,
      scheduledTicks: this.scheduler.size,
      activeHoppers: this.activeHoppers.size,
    };
  }

  public setCallbacks(callbacks: RedstoneEngineCallbacks): void {
    this.callbacks = callbacks;
    this.pistons.setCallbacks(callbacks);
  }

  /** Clears runtime caches when resetting to a new world or reloading a save. */
  public reset(): void {
    this.pendingTicks.clear();
    this.torchToggleHistory.clear();
    this.torchBurnoutUntil.clear();
    this.activeHoppers.clear();
    this.activeDaylightDetectors.clear();
    this.activeSculkSensors.clear();
    this.trackedItemPlates.clear();
    this.trackedTripwires.clear();
    this.trackedDetectorRails.clear();
    this.activePlates.clear();
    this.playerStandingPlates.clear();
    this.activeDetectorRails.clear();
    this.playerStandingDetectorRails.clear();
    this.activeTargets.clear();
    this.openTrappedChests.clear();
    this.activeTripwireHooks.clear();
    this.activeSculkPulses.clear();
    this.externalStrongOverrides.clear();
    this.cascadeDirty.clear();
    this.lastOreSparkTick = -100;
    this.lastWorldTime = 6000;
    this.lastIsStorming = false;
    this.lastItemEntityQuery = undefined;
    this.pistons.reset();
  }

  // =========================================================================
  // Phase 3 External Strong Power Hooks (Lightning Rod, etc.)
  // =========================================================================

  /**
   * Registers a Phase 3 external power provider (e.g. Lightning Rod strike pulse).
   */
  public registerExternalPowerProvider(provider: ExternalPowerProvider): void {
    if (!this.externalProviders.includes(provider)) {
      this.externalProviders.push(provider);
    }
  }

  /**
   * Sets or clears an explicit strong Redstone power source at `(x, y, z)` (`0..15`).
   * Useful for Phase 3 Lightning Rod strikes or scripted triggers.
   */
  public setExternalStrongPower(x: number, y: number, z: number, strength: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const clamped = Math.max(0, Math.min(15, Math.floor(strength)));
    const key = posKey(bx, by, bz);
    const prev = this.externalStrongOverrides.get(key) ?? 0;
    if (prev === clamped) return;

    if (clamped === 0) {
      this.externalStrongOverrides.delete(key);
    } else {
      this.externalStrongOverrides.set(key, clamped);
    }

    this.runInBatch(() => {
      this.solveNetwork([[bx, by, bz]]);
    });
  }

  public isExternalPowerSource(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if ((this.externalStrongOverrides.get(posKey(bx, by, bz)) ?? 0) > 0) return true;
    for (let i = 0; i < this.externalProviders.length; i++) {
      const p = this.externalProviders[i];
      if (p.getStrongPowerInto && p.getStrongPowerInto(bx, by, bz) > 0) return true;
      if (p.getDirectPower) {
        for (let d = 0; d < 6; d++) {
          if (p.getDirectPower(bx, by, bz, d as Dir6) > 0) return true;
        }
      }
    }
    return false;
  }

  // =========================================================================
  // Tick Stepping & Scheduled Tick Dispatch
  // =========================================================================

  /**
   * Standalone simulation tick: if not paused, advances `simSpeed` game ticks (1x, 2x, or 4x).
   */
  public tick(): void {
    if (this._paused) return;
    for (let i = 0; i < this._simSpeed; i++) {
      this.stepGameTick();
    }
  }

  /**
   * Advances exactly ONE game tick (50ms @ 20 TPS), dispatching all due scheduled ticks
   * and ticking active Hoppers & Pressure Plates.
   */
  public stepGameTick(): number {
    const tick = this.scheduler.advanceTick();
    this.runInBatch(() => {
      if (this.scheduler.hasPending()) {
        const due = this.scheduler.popDue(tick);
        if (due.length > 0) {
          this.processScheduledTicksInternal(due, tick);
        }
      }
      this.tickHoppersInternal(tick);
    });
    return tick;
  }

  /**
   * Single-steps exactly ONE Redstone Tick (2 game ticks = 100ms), even while `paused === true`.
   */
  public stepRedstoneTick(): number {
    this.stepGameTick();
    return this.stepGameTick();
  }

  /**
   * Processes due scheduled ticks popped externally by `Game.ts` on the current game tick.
   */
  public processScheduledTicks(dueTicks: readonly ScheduledTickData[]): void {
    const tick = this.scheduler.getCurrentTick();
    this.runInBatch(() => {
      this.processScheduledTicksInternal(dueTicks, tick);
    });
  }

  /**
   * Runs per-game-tick Hopper item transfers (1 item / 8 game ticks when unlocked).
   * Call once per game tick when `Game.ts` drives `TickScheduler` directly.
   */
  public tickHoppers(currentTick: number = this.scheduler.getCurrentTick()): void {
    this.runInBatch(() => {
      this.tickHoppersInternal(currentTick);
    });
  }

  // =========================================================================
  // World Lifecycle & Player Interaction Entry Points
  // =========================================================================

  /** Cached last item-entity query callback for deferred pressure-plate / detector-rail release checks. */
  private lastItemEntityQuery?: ItemEntityCountQuery;

  /**
   * Registers any Hoppers, Daylight Detectors, Sculk Sensors, item-sensitive Pressure Plates,
   * Tripwires, and Detector Rails inside a newly loaded/deserialized `Chunk`.
   */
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
            const id = blocks[subIndex(lx, ly, lz)];
            if (id === BlockId.HOPPER) {
              this.activeHoppers.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.DAYLIGHT_DETECTOR) {
              this.activeDaylightDetectors.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.SCULK_SENSOR) {
              this.activeSculkSensors.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (
              id === BlockId.OAK_PRESSURE_PLATE ||
              id === BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE ||
              id === BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE
            ) {
              this.trackedItemPlates.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.TRIPWIRE) {
              this.trackedTripwires.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            } else if (id === BlockId.DETECTOR_RAIL) {
              this.trackedDetectorRails.add(posKey(baseX + lx, baseY + ly, baseZ + lz));
            }
          }
        }
      }
    }
  }

  /** Unregisters tracked Redstone blocks belonging to an unloading chunk `(cx, cz)`. */
  public unregisterChunk(cx: number, cz: number): void {
    const minX = cx * CHUNK_SIZE;
    const maxX = minX + CHUNK_SIZE - 1;
    const minZ = cz * CHUNK_SIZE;
    const maxZ = minZ + CHUNK_SIZE - 1;
    const pruneSet = (set: Set<string>): void => {
      for (const key of set) {
        const [x, , z] = parsePosKey(key);
        if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
          set.delete(key);
        }
      }
    };
    pruneSet(this.activeHoppers);
    pruneSet(this.activeDaylightDetectors);
    pruneSet(this.activeSculkSensors);
    pruneSet(this.trackedItemPlates);
    pruneSet(this.trackedTripwires);
    pruneSet(this.trackedDetectorRails);
    pruneSet(this.openTrappedChests);
  }

  /**
   * Call immediately after a block is placed at `(x, y, z)`.
   * Initializes Redstone/Container state, auto-connects rails & tripwires, triggers adjacent
   * Observers, and solves local networks.
   */
  public onBlockPlaced(x: number, y: number, z: number, blockId: BlockId, meta: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);

    this.runInBatch(() => {
      const dirty: Vec3[] = [[bx, by, bz]];

      if (blockId === BlockId.REDSTONE_BLOCK) {
        worldSetPower(this.world, bx, by, bz, 15);
      } else if (blockId === BlockId.REDSTONE_TORCH) {
        worldSetPower(this.world, bx, by, bz, isTorchLit(meta) ? 15 : 0);
        dirty.push([bx, by + 1, bz]);
      } else if (blockId === BlockId.LEVER) {
        worldSetPower(this.world, bx, by, bz, isLeverOn(meta) ? 15 : 0);
        const att = this.getAttachedPos(bx, by, bz, getLeverMount(meta));
        dirty.push(att);
      } else if (blockId === BlockId.STONE_BUTTON || blockId === BlockId.OAK_BUTTON) {
        worldSetPower(this.world, bx, by, bz, isButtonPressed(meta) ? 15 : 0);
        const att = this.getAttachedPos(bx, by, bz, getButtonMount(meta));
        dirty.push(att);
      } else if (isPressurePlateBlock(blockId)) {
        if (blockId !== BlockId.PRESSURE_PLATE) {
          this.trackedItemPlates.add(key);
        }
        worldSetPower(this.world, bx, by, bz, isPlatePressed(meta) ? 15 : 0);
        dirty.push([bx, by - 1, bz]);
      } else if (blockId === BlockId.REPEATER) {
        worldSetPower(this.world, bx, by, bz, isRepeaterLit(meta) ? 15 : 0);
        const f = getRepeaterFacing(meta);
        dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
      } else if (blockId === BlockId.COMPARATOR) {
        worldSetPower(this.world, bx, by, bz, 0);
        const f = getComparatorFacing(meta);
        dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
      } else if (blockId === BlockId.LIGHTNING_ROD) {
        worldSetPower(this.world, bx, by, bz, isLightningRodEnergized(meta) ? 15 : 0);
        const attDir = getLightningRodAttachDir6(meta);
        dirty.push([bx + DIR6_DX[attDir], by + DIR6_DY[attDir], bz + DIR6_DZ[attDir]]);
      } else if (blockId === BlockId.DAYLIGHT_DETECTOR) {
        this.activeDaylightDetectors.add(key);
        const sig = this.computeDaylightSignal(bx, by, bz, meta, this.lastWorldTime, this.lastIsStorming);
        worldSetPower(this.world, bx, by, bz, sig);
      } else if (blockId === BlockId.SCULK_SENSOR) {
        this.activeSculkSensors.add(key);
        worldSetPower(this.world, bx, by, bz, 0);
      } else if (blockId === BlockId.TRIPWIRE_HOOK) {
        worldSetPower(this.world, bx, by, bz, 0);
        this.revalidateTripwireFromHook(bx, by, bz, dirty);
      } else if (blockId === BlockId.TRIPWIRE) {
        this.trackedTripwires.add(key);
        worldSetPower(this.world, bx, by, bz, 0);
        this.revalidateTripwireAroundWire(bx, by, bz, dirty);
      } else if (isRailBlock(blockId)) {
        if (blockId === BlockId.DETECTOR_RAIL) {
          this.trackedDetectorRails.add(key);
        }
        worldSetPower(this.world, bx, by, bz, 0);
        this.updateRailAndNeighbors(bx, by, bz, dirty);
      } else if (isContainerBlock(blockId)) {
        if (blockId === BlockId.HOPPER) {
          this.activeHoppers.add(key);
        }
        this.ensureContainerEntity(bx, by, bz, blockId);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (
        blockId === BlockId.COMPOSTER ||
        blockId === BlockId.CAULDRON ||
        blockId === BlockId.JUKEBOX ||
        blockId === BlockId.LECTERN
      ) {
        worldSetPower(this.world, bx, by, bz, 0);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else {
        worldSetPower(this.world, bx, by, bz, 0);
      }

      this.notifyObserversOfChange(bx, by, bz, 'place');
      this.solveNetwork(dirty);
    });
  }

  /**
   * Call immediately after a `LIGHTNING_ROD`'s energized state (`meta & 0x08`) changes.
   * Synchronizes rod power (`15` or `0`), notifies adjacent Observers, and immediately
   * solves local Redstone networks around both the rod AND its attached solid block!
   */
  public notifyLightningRodState(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;

    this.runInBatch(() => {
      const id = this.world.getBlock(bx, by, bz);
      const meta = this.world.getMeta(bx, by, bz);
      const energized = id === BlockId.LIGHTNING_ROD && isLightningRodEnergized(meta);
      worldSetPower(this.world, bx, by, bz, energized ? 15 : 0);

      const dirty: Vec3[] = [[bx, by, bz]];
      if (id === BlockId.LIGHTNING_ROD) {
        const attDir = getLightningRodAttachDir6(meta);
        dirty.push([bx + DIR6_DX[attDir], by + DIR6_DY[attDir], bz + DIR6_DZ[attDir]]);
      }

      this.notifyObserversOfChange(
        bx,
        by,
        bz,
        energized ? 'lightning_rod_on' : 'lightning_rod_off',
      );
      this.solveNetwork(dirty);
    });
  }

  /**
   * Call immediately after a block at `(x, y, z)` has been broken (replaced with AIR).
   * Cleans up paired Door halves, Piston heads/bases, torch history, Hoppers, Containers,
   * Daylight Detectors, Sculk Sensors, Tripwires, Rails, notifies Observers,
   * and updates local Redstone networks cleanly with zero ghost power.
   */
  public onBlockBroken(
    x: number,
    y: number,
    z: number,
    prevBlockId: BlockId,
    prevMeta: number = 0,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);

    this.runInBatch(() => {
      const dirty: Vec3[] = [[bx, by, bz]];
      worldSetPower(this.world, bx, by, bz, 0);

      if (prevBlockId === BlockId.REDSTONE_TORCH) {
        this.torchToggleHistory.delete(key);
        this.torchBurnoutUntil.delete(key);
        dirty.push([bx, by + 1, bz]);
      } else if (prevBlockId === BlockId.LEVER) {
        dirty.push(this.getAttachedPos(bx, by, bz, getLeverMount(prevMeta)));
      } else if (prevBlockId === BlockId.STONE_BUTTON || prevBlockId === BlockId.OAK_BUTTON) {
        dirty.push(this.getAttachedPos(bx, by, bz, getButtonMount(prevMeta)));
      } else if (isPressurePlateBlock(prevBlockId)) {
        this.activePlates.delete(key);
        this.playerStandingPlates.delete(key);
        this.trackedItemPlates.delete(key);
        dirty.push([bx, by - 1, bz]);
      } else if (prevBlockId === BlockId.REPEATER) {
        const f = getRepeaterFacing(prevMeta);
        dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
      } else if (prevBlockId === BlockId.COMPARATOR) {
        const f = getComparatorFacing(prevMeta);
        dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
      } else if (prevBlockId === BlockId.OBSERVER) {
        const out = getObserverOutputFace(prevMeta);
        dirty.push([bx + DIR6_DX[out], by + DIR6_DY[out], bz + DIR6_DZ[out]]);
      } else if (prevBlockId === BlockId.LIGHTNING_ROD) {
        const attDir = getLightningRodAttachDir6(prevMeta);
        dirty.push([bx + DIR6_DX[attDir], by + DIR6_DY[attDir], bz + DIR6_DZ[attDir]]);
      } else if (prevBlockId === BlockId.DAYLIGHT_DETECTOR) {
        this.activeDaylightDetectors.delete(key);
      } else if (prevBlockId === BlockId.TARGET) {
        this.activeTargets.delete(key);
      } else if (prevBlockId === BlockId.SCULK_SENSOR) {
        this.activeSculkSensors.delete(key);
        this.activeSculkPulses.delete(key);
        dirty.push([bx, by - 1, bz]);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (prevBlockId === BlockId.TRIPWIRE_HOOK) {
        this.activeTripwireHooks.delete(key);
        const opp = oppositeDirH(getTripwireHookFacing(prevMeta));
        dirty.push([bx + DIR4_DX[opp], by, bz + DIR4_DZ[opp]]);
        this.revalidateTripwireAfterHookBroken(bx, by, bz, getTripwireHookFacing(prevMeta), dirty);
      } else if (prevBlockId === BlockId.TRIPWIRE) {
        this.trackedTripwires.delete(key);
        this.revalidateTripwireAroundWire(bx, by, bz, dirty);
      } else if (isRailBlock(prevBlockId)) {
        if (prevBlockId === BlockId.DETECTOR_RAIL) {
          this.trackedDetectorRails.delete(key);
          this.activeDetectorRails.delete(key);
          this.playerStandingDetectorRails.delete(key);
          dirty.push([bx, by - 1, bz]);
        }
        this.updateNeighborRailsAfterChange(bx, by, bz, dirty);
      } else if (prevBlockId === BlockId.PISTON || prevBlockId === BlockId.STICKY_PISTON) {
        this.pistons.clearState(bx, by, bz);
        if (isPistonExtended(prevMeta)) {
          const f = getPistonFacing(prevMeta);
          const hx = bx + DIR6_DX[f];
          const hy = by + DIR6_DY[f];
          const hz = bz + DIR6_DZ[f];
          if (this.world.getBlock(hx, hy, hz) === BlockId.PISTON_HEAD) {
            worldSetBlock(this.world, hx, hy, hz, BlockId.AIR, 0);
            worldSetPower(this.world, hx, hy, hz, 0);
            dirty.push([hx, hy, hz]);
            this.notifyObserversOfChange(hx, hy, hz, 'piston_head_cleanup');
          }
        }
      } else if (prevBlockId === BlockId.PISTON_HEAD) {
        const f = getPistonHeadFacing(prevMeta);
        const px = bx - DIR6_DX[f];
        const py = by - DIR6_DY[f];
        const pz = bz - DIR6_DZ[f];
        const baseId = this.world.getBlock(px, py, pz);
        if (baseId === BlockId.PISTON || baseId === BlockId.STICKY_PISTON) {
          this.pistons.clearState(px, py, pz);
          worldSetBlock(this.world, px, py, pz, BlockId.AIR, 0);
          worldSetPower(this.world, px, py, pz, 0);
          dirty.push([px, py, pz]);
          this.notifyObserversOfChange(px, py, pz, 'piston_base_cleanup');
        }
      } else if (prevBlockId === BlockId.IRON_DOOR || prevBlockId === BlockId.OAK_DOOR) {
        const partnerY = isDoorUpper(prevMeta) ? by - 1 : by + 1;
        if (
          partnerY >= MIN_Y &&
          partnerY <= MAX_Y &&
          this.world.getBlock(bx, partnerY, bz) === prevBlockId
        ) {
          worldSetBlock(this.world, bx, partnerY, bz, BlockId.AIR, 0);
          worldSetPower(this.world, bx, partnerY, bz, 0);
          dirty.push([bx, partnerY, bz]);
          this.notifyObserversOfChange(bx, partnerY, bz, 'door_partner_break');
        }
      } else if (isContainerBlock(prevBlockId)) {
        if (prevBlockId === BlockId.HOPPER) {
          this.activeHoppers.delete(key);
        } else if (prevBlockId === BlockId.TRAPPED_CHEST) {
          this.openTrappedChests.delete(key);
          dirty.push([bx, by - 1, bz]);
        }
        this.world.setBlockEntity(bx, by, bz, null);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (prevBlockId === BlockId.JUKEBOX || prevBlockId === BlockId.LECTERN) {
        this.world.setBlockEntity(bx, by, bz, null);
        if (prevBlockId === BlockId.LECTERN) {
          dirty.push([bx, by - 1, bz]);
        }
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (prevBlockId === BlockId.COMPOSTER || prevBlockId === BlockId.CAULDRON) {
        this.notifyComparatorsOfContainer(bx, by, bz);
      }

      this.notifyObserversOfChange(bx, by, bz, 'break');
      this.solveNetwork(dirty);
    });
  }

  /**
   * Handles player right-click interaction on interactive Redstone & container blocks:
   * Lever, Stone/Oak Button, Repeater, Comparator, Daylight Detector (invert),
   * Oak Door / Oak Trapdoor / Oak Fence Gate, Note Block, and all 10 Containers
   * (Chest, Trapped Chest, Barrel, Hopper, Dispenser, Dropper, Furnace, Blast Furnace,
   * Smoker, Brewing Stand).
   */
  public onBlockInteracted(x: number, y: number, z: number): RedstoneInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const blockId = this.world.getBlock(bx, by, bz);
    const meta = this.world.getMeta(bx, by, bz);

    switch (blockId) {
      case BlockId.LEVER: {
        this.runInBatch(() => {
          const nextOn = !isLeverOn(meta);
          const nextMeta = setLeverOn(meta, nextOn);
          worldSetMeta(this.world, bx, by, bz, nextMeta);
          worldSetPower(this.world, bx, by, bz, nextOn ? 15 : 0);
          this.sound?.playClick(nextOn);
          this.notifyObserversOfChange(bx, by, bz, 'lever_toggle');
          const att = this.getAttachedPos(bx, by, bz, getLeverMount(meta));
          this.solveNetwork([[bx, by, bz], att]);
        });
        return { handled: true };
      }

      case BlockId.STONE_BUTTON:
      case BlockId.OAK_BUTTON: {
        if (!isButtonPressed(meta)) {
          this.runInBatch(() => {
            const nextMeta = setButtonPressed(meta, true);
            worldSetMeta(this.world, bx, by, bz, nextMeta);
            worldSetPower(this.world, bx, by, bz, 15);
            this.sound?.playClick(true);
            const duration =
              blockId === BlockId.STONE_BUTTON ? STONE_BUTTON_TICKS : OAK_BUTTON_TICKS;
            this.scheduleDeduped(bx, by, bz, duration, blockId, PRIORITY_NORMAL, 'button_off');
            this.notifyObserversOfChange(bx, by, bz, 'button_press');
            const att = this.getAttachedPos(bx, by, bz, getButtonMount(meta));
            this.solveNetwork([[bx, by, bz], att]);
          });
        }
        return { handled: true };
      }

      case BlockId.REPEATER: {
        this.runInBatch(() => {
          const facing = getRepeaterFacing(meta);
          const nextDelay = (getRepeaterDelayIdx(meta) + 1) & 3;
          const nextMeta = packRepeaterMeta(
            facing,
            nextDelay,
            isRepeaterLit(meta),
            isRepeaterLocked(meta),
          );
          worldSetMeta(this.world, bx, by, bz, nextMeta);
          this.sound?.playClick(true);
          this.notifyObserversOfChange(bx, by, bz, 'repeater_delay');
        });
        return { handled: true };
      }

      case BlockId.COMPARATOR: {
        this.runInBatch(() => {
          const facing = getComparatorFacing(meta);
          const nextSub = !isComparatorSubtract(meta);
          const nextMeta = packComparatorMeta(facing, nextSub, isComparatorLit(meta));
          worldSetMeta(this.world, bx, by, bz, nextMeta);
          this.sound?.playClick(nextSub);
          this.notifyObserversOfChange(bx, by, bz, 'comparator_mode');
          this.evaluateComparator(bx, by, bz);
        });
        return { handled: true };
      }

      case BlockId.DAYLIGHT_DETECTOR: {
        this.runInBatch(() => {
          this.activeDaylightDetectors.add(posKey(bx, by, bz));
          const nextInv = !isDaylightInverted(meta);
          const nextMeta = setDaylightInverted(meta, nextInv);
          worldSetMeta(this.world, bx, by, bz, nextMeta);
          const nextPower = this.computeDaylightSignal(
            bx,
            by,
            bz,
            nextMeta,
            this.lastWorldTime,
            this.lastIsStorming,
          );
          worldSetPower(this.world, bx, by, bz, nextPower);
          this.sound?.playClick(nextInv);
          this.notifyObserversOfChange(bx, by, bz, 'daylight_invert');
          this.solveNetwork([[bx, by, bz]]);
        });
        return { handled: true };
      }

      case BlockId.OAK_DOOR: {
        this.runInBatch(() => {
          const lowerY = isDoorUpper(meta) ? by - 1 : by;
          if (lowerY < MIN_Y || this.world.getBlock(bx, lowerY, bz) !== BlockId.OAK_DOOR) {
            return;
          }
          const lowerMeta = this.world.getMeta(bx, lowerY, bz);
          const nextOpen = !isDoorOpen(lowerMeta);
          const curPow = getSignalPower(this.world.getPower(bx, lowerY, bz)) > 0;
          this.setDoorOpenState(bx, lowerY, bz, BlockId.OAK_DOOR, nextOpen, curPow);
        });
        return { handled: true };
      }

      case BlockId.OAK_TRAPDOOR: {
        this.runInBatch(() => {
          const nextOpen = !isTrapdoorOpen(meta);
          worldSetMeta(this.world, bx, by, bz, setTrapdoorOpen(meta, nextOpen));
          this.sound?.playDoor(false, nextOpen);
          this.notifyObserversOfChange(bx, by, bz, nextOpen ? 'trapdoor_open' : 'trapdoor_close');
        });
        return { handled: true };
      }

      case BlockId.OAK_FENCE_GATE: {
        this.runInBatch(() => {
          const nextOpen = !isFenceGateOpen(meta);
          worldSetMeta(this.world, bx, by, bz, setFenceGateOpen(meta, nextOpen));
          this.sound?.playDoor(false, nextOpen);
          this.notifyObserversOfChange(bx, by, bz, nextOpen ? 'fence_gate_open' : 'fence_gate_close');
        });
        return { handled: true };
      }

      case BlockId.NOTE_BLOCK: {
        this.runInBatch(() => {
          const nextPitch = (getNotePitch(meta) + 1) % 25;
          const nextMeta = packNoteMeta(nextPitch, isNotePrevPowered(meta));
          worldSetMeta(this.world, bx, by, bz, nextMeta);
          this.triggerNoteBlockSound(bx, by, bz, nextPitch);
          this.notifyObserversOfChange(bx, by, bz, 'note_tune');
        });
        return { handled: true };
      }

      case BlockId.CHEST:
      case BlockId.TRAPPED_CHEST:
      case BlockId.BARREL:
      case BlockId.HOPPER:
      case BlockId.DISPENSER:
      case BlockId.DROPPER:
      case BlockId.FURNACE:
      case BlockId.BLAST_FURNACE:
      case BlockId.SMOKER:
      case BlockId.BREWING_STAND: {
        if (blockId === BlockId.HOPPER) {
          this.activeHoppers.add(posKey(bx, by, bz));
        }
        if (
          blockId === BlockId.CHEST ||
          blockId === BlockId.TRAPPED_CHEST ||
          blockId === BlockId.BARREL
        ) {
          this.sound?.playChestOpen?.();
        }
        const state = this.getContainerState(bx, by, bz);
        return {
          handled: true,
          ...(state ? { openContainer: state } : {}),
        };
      }

      default:
        return { handled: false };
    }
  }

  /**
   * Public block-change notification hook for Observers & local Redstone recalculation.
   * Call on ANY block placement, break, meta change, Copper oxidation/wax/scrape, or
   * Cauldron/Composter/Jukebox/Lectern state change!
   */
  public notifyBlockChanged(x: number, y: number, z: number, reason: string = 'state'): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

    this.runInBatch(() => {
      this.notifyObserversOfChange(bx, by, bz, reason);
      this.notifyComparatorsOfContainer(bx, by, bz);
      this.solveNetwork([[bx, by, bz]]);
    });
  }

  // =========================================================================
  // MC 1.17 Public Redstone Sensors, Triggers & Power Query APIs
  // =========================================================================

  /**
   * Returns `true` if block `(x, y, z)` is currently powered by Redstone (strong/weak solid power
   * OR receiving mechanism power from any of its 6 neighbors). Used by `BIG_DRIPLEAF` to lock tilt.
   */
  public isBlockPowered(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;
    const id = this.world.getBlock(bx, by, bz);
    if (isRedstoneConductor(id) && getEffectiveSolidPower(this.world.getPower(bx, by, bz)) > 0) {
      return true;
    }
    return this.getReceivedMechanismPower(bx, by, bz) > 0;
  }

  /**
   * Periodically updates all loaded `DAYLIGHT_DETECTOR` blocks based on `worldTime` (`0..24000`)
   * and local skylight (`0..15`). Recommended call cadence: every 20 game ticks (1 Hz).
   */
  public updateDaylightDetectors(worldTime: number, isStorming: boolean = false): void {
    this.lastWorldTime = worldTime;
    this.lastIsStorming = isStorming;
    if (this.activeDaylightDetectors.size === 0) return;

    const dirty: Vec3[] = [];
    for (const key of Array.from(this.activeDaylightDetectors)) {
      const [x, y, z] = parsePosKey(key);
      if (this.world.isLoaded && !this.world.isLoaded(x, y, z)) continue;
      if (this.world.getBlock(x, y, z) !== BlockId.DAYLIGHT_DETECTOR) {
        this.activeDaylightDetectors.delete(key);
        continue;
      }
      const meta = this.world.getMeta(x, y, z);
      const nextPower = this.computeDaylightSignal(x, y, z, meta, worldTime, isStorming);
      const prevPower = getSignalPower(this.world.getPower(x, y, z));
      if (nextPower !== prevPower) {
        worldSetPower(this.world, x, y, z, nextPower);
        dirty.push([x, y, z]);
      }
    }

    if (dirty.length > 0) {
      this.runInBatch(() => {
        for (let i = 0; i < dirty.length; i++) {
          const [dx, dy, dz] = dirty[i];
          this.notifyObserversOfChange(dx, dy, dz, 'daylight_power');
        }
        this.solveNetwork(dirty);
      });
    }
  }

  /**
   * Triggers a `TARGET` block at `(x, y, z)` (e.g. hit by Arrow/Snowball) to emit Redstone
   * signal `power` (`1..15`) for `durationTicks` (default `20` gt).
   */
  public triggerTargetBlock(
    x: number,
    y: number,
    z: number,
    power: number,
    durationTicks: number = 20,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;
    if (this.world.getBlock(bx, by, bz) !== BlockId.TARGET) return;

    const clampedPower = Math.max(1, Math.min(15, Math.floor(power)));
    const dur = Math.max(1, Math.floor(durationTicks));
    const curTick = this.scheduler.getCurrentTick();
    const key = posKey(bx, by, bz);

    this.activeTargets.set(key, {
      power: clampedPower,
      expiresTick: curTick + dur,
    });

    this.runInBatch(() => {
      this.scheduler.schedule(bx, by, bz, dur, BlockId.TARGET, PRIORITY_NORMAL, {
        kind: 'target_off',
      });
      this.notifyObserversOfChange(bx, by, bz, 'target_hit');
      this.solveNetwork([[bx, by, bz]]);
    });
  }

  /**
   * Opens or closes a `TRAPPED_CHEST` at `(x, y, z)`, emitting strong (downward) and
   * weak/direct Redstone signal `1` while open and `0` when closed.
   */
  public setTrappedChestOpen(x: number, y: number, z: number, isOpen: boolean): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;
    if (this.world.getBlock(bx, by, bz) !== BlockId.TRAPPED_CHEST) return;

    const key = posKey(bx, by, bz);
    const wasOpen = this.openTrappedChests.has(key);
    if (wasOpen === isOpen) return;

    if (isOpen) {
      this.openTrappedChests.add(key);
    } else {
      this.openTrappedChests.delete(key);
    }

    this.runInBatch(() => {
      worldSetPower(this.world, bx, by, bz, isOpen ? 1 : 0);
      this.notifyObserversOfChange(bx, by, bz, isOpen ? 'trapped_chest_open' : 'trapped_chest_close');
      this.solveNetwork([
        [bx, by, bz],
        [bx, by - 1, bz],
      ]);
    });
  }

  /**
   * Fires a 1-RT (`2` gt) strong/direct Redstone pulse (`15`) from a `LECTERN` at `(x, y, z)`
   * (typically when a page is turned) and refreshes adjacent Comparators.
   */
  public pulseLectern(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;
    if (this.world.getBlock(bx, by, bz) !== BlockId.LECTERN) return;

    this.runInBatch(() => {
      const meta = this.world.getMeta(bx, by, bz);
      worldSetMeta(this.world, bx, by, bz, setLecternPulsing(meta, true));
      worldSetPower(this.world, bx, by, bz, 15);
      this.scheduleDeduped(bx, by, bz, REDSTONE_TICK_GT, BlockId.LECTERN, PRIORITY_NORMAL, 'lectern_off');
      this.notifyObserversOfChange(bx, by, bz, 'lectern_pulse');
      this.notifyComparatorsOfContainer(bx, by, bz);
      this.solveNetwork([
        [bx, by, bz],
        [bx, by - 1, bz],
      ]);
    });
  }

  /**
   * Triggers a `TRIPWIRE` (or `TRIPWIRE_HOOK`) at `(x, y, z)`: if part of a valid connected pair
   * of opposing `TRIPWIRE_HOOK`s up to 40 `TRIPWIRE` blocks apart, fires signal `15` on BOTH hooks
   * (and strongly powers both hooks' attached wall blocks) for `10` game ticks.
   */
  public triggerTripwire(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return false;

    const id = this.world.getBlock(bx, by, bz);
    if (id !== BlockId.TRIPWIRE && id !== BlockId.TRIPWIRE_HOOK) return false;

    const pairs = this.findConnectedTripwirePairsContaining(bx, by, bz);
    if (pairs.length === 0) return false;

    const curTick = this.scheduler.getCurrentTick();
    const expiresTick = curTick + TRIPWIRE_PULSE_TICKS;

    this.runInBatch(() => {
      const dirty: Vec3[] = [];
      let playedSound = false;

      if (id === BlockId.TRIPWIRE) {
        const wMeta = this.world.getMeta(bx, by, bz);
        if ((wMeta & 0x01) === 0) {
          worldSetMeta(this.world, bx, by, bz, wMeta | 0x01);
          dirty.push([bx, by, bz]);
        }
      }

      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        const hooks: Array<{ pos: Vec3; facing: DirH }> = [pair.hookA, pair.hookB];
        for (let h = 0; h < hooks.length; h++) {
          const [hx, hy, hz] = hooks[h].pos;
          const facing = hooks[h].facing;
          const hKey = posKey(hx, hy, hz);
          const prevMeta = this.world.getMeta(hx, hy, hz);
          const wasPowered = isTripwireHookPowered(prevMeta);

          this.activeTripwireHooks.set(hKey, expiresTick);
          const nextMeta = packTripwireHookMeta(facing, true, true);
          if (nextMeta !== prevMeta) {
            worldSetMeta(this.world, hx, hy, hz, nextMeta);
          }
          worldSetPower(this.world, hx, hy, hz, 15);
          this.scheduler.schedule(hx, hy, hz, TRIPWIRE_PULSE_TICKS, BlockId.TRIPWIRE_HOOK, PRIORITY_NORMAL, {
            kind: 'tripwire_off',
          });

          if (!wasPowered) {
            if (!playedSound) {
              this.sound?.playClick(true);
              playedSound = true;
            }
            this.notifyObserversOfChange(hx, hy, hz, 'tripwire_trigger');
            const opp = oppositeDirH(facing);
            dirty.push([hx, hy, hz], [hx + DIR4_DX[opp], hy, hz + DIR4_DZ[opp]]);
          }
        }
      }

      if (dirty.length > 0) {
        this.solveNetwork(dirty);
      }
    });

    return true;
  }

  /**
   * Emits a Minecraft 1.17 acoustic vibration at `(x, y, z)` with `frequency` (`1..15`, default `8`).
   * Activates every idle `SCULK_SENSOR` within 8 blocks (unless occluded by a Wool block!)
   * for `40` game ticks with distance-scaled Redstone power (`1..15`) and Comparator output `frequency`.
   * Returns the number of sensors triggered.
   */
  public emitVibration(x: number, y: number, z: number, frequency: number = 8): number {
    if (this.activeSculkSensors.size === 0) return 0;

    const freq = Math.max(1, Math.min(15, Math.floor(frequency)));
    const curTick = this.scheduler.getCurrentTick();
    const maxDistSq = SCULK_SENSOR_RANGE * SCULK_SENSOR_RANGE;
    const triggered: Array<{ pos: Vec3; signal: number }> = [];

    for (const key of Array.from(this.activeSculkSensors)) {
      const [sx, sy, sz] = parsePosKey(key);
      if (this.world.isLoaded && !this.world.isLoaded(sx, sy, sz)) continue;
      if (this.world.getBlock(sx, sy, sz) !== BlockId.SCULK_SENSOR) {
        this.activeSculkSensors.delete(key);
        this.activeSculkPulses.delete(key);
        continue;
      }

      // Skip sensors already active (40gt cooldown/active phase)
      const existing = this.activeSculkPulses.get(key);
      if (existing && existing.expiresTick > curTick) continue;

      const dx = sx + 0.5 - x;
      const dy = sy + 0.5 - y;
      const dz = sz + 0.5 - z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > maxDistSq) continue;

      if (this.isVibrationOccludedByWool(x, y, z, sx + 0.5, sy + 0.5, sz + 0.5)) {
        continue;
      }

      const dist = Math.sqrt(distSq);
      const signal = Math.max(
        1,
        Math.min(15, 15 - Math.floor((dist / SCULK_SENSOR_RANGE) * 14)),
      );
      triggered.push({ pos: [sx, sy, sz], signal });
    }

    if (triggered.length === 0) return 0;

    this.runInBatch(() => {
      const dirty: Vec3[] = [];
      for (let i = 0; i < triggered.length; i++) {
        const { pos, signal } = triggered[i];
        const [sx, sy, sz] = pos;
        const key = posKey(sx, sy, sz);
        this.activeSculkPulses.set(key, {
          signal,
          frequency: freq,
          expiresTick: curTick + SCULK_SENSOR_ACTIVE_TICKS,
        });
        const meta = this.world.getMeta(sx, sy, sz);
        worldSetMeta(this.world, sx, sy, sz, setSculkSensorActive(meta, true));
        worldSetPower(this.world, sx, sy, sz, signal);
        this.scheduler.schedule(sx, sy, sz, SCULK_SENSOR_ACTIVE_TICKS, BlockId.SCULK_SENSOR, PRIORITY_NORMAL, {
          kind: 'sculk_off',
        });
        this.notifyObserversOfChange(sx, sy, sz, 'sculk_activate');
        this.notifyComparatorsOfContainer(sx, sy, sz);
        this.callbacks.onSculkVibration?.([sx, sy, sz], [x, y, z], signal, freq);
        dirty.push([sx, sy, sz], [sx, sy - 1, sz]);
      }
      this.sound?.playAmethystChime?.(5);
      this.solveNetwork(dirty);
    });

    return triggered.length;
  }

  /**
   * Updates all Pressure Plates (Stone, Oak, Light Weighted Gold, Heavy Weighted Iron)
   * using player position AND optional `itemEntityQuery` for item-sensitive / weighted plates.
   */
  public updatePressurePlates(playerPos: Vec3, itemEntityQuery?: ItemEntityCountQuery): void {
    if (itemEntityQuery) {
      this.lastItemEntityQuery = itemEntityQuery;
    }
    const queryItems = itemEntityQuery ?? this.lastItemEntityQuery;

    const [px, py, pz] = playerPos;
    const footY = Math.floor(py + 0.05);
    const curTick = this.scheduler.getCurrentTick();

    const minX = Math.floor(px - 0.3);
    const maxX = Math.floor(px + 0.3);
    const minZ = Math.floor(pz - 0.3);
    const maxZ = Math.floor(pz + 0.3);

    const playerOccupied = new Set<string>();
    const candidateCoords = new Map<string, Vec3>();

    // 1. Plates overlapped by player's footprint
    if (footY >= MIN_Y && footY <= MAX_Y) {
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          const id = this.world.getBlock(x, footY, z);
          if (isPressurePlateBlock(id)) {
            const key = posKey(x, footY, z);
            playerOccupied.add(key);
            candidateCoords.set(key, [x, footY, z]);
            if (id !== BlockId.PRESSURE_PLATE) {
              this.trackedItemPlates.add(key);
            }
          }
        }
      }
    }

    // 2. Tracked item-sensitive / weighted plates (detect dropped items even when player is away)
    if (queryItems && this.trackedItemPlates.size > 0) {
      for (const key of Array.from(this.trackedItemPlates)) {
        if (candidateCoords.has(key)) continue;
        const [tx, ty, tz] = parsePosKey(key);
        if (this.world.isLoaded && !this.world.isLoaded(tx, ty, tz)) continue;
        const id = this.world.getBlock(tx, ty, tz);
        if (
          id !== BlockId.OAK_PRESSURE_PLATE &&
          id !== BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE &&
          id !== BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE
        ) {
          this.trackedItemPlates.delete(key);
          continue;
        }
        candidateCoords.set(key, [tx, ty, tz]);
      }
    }

    // Also evaluate any currently-pressed plates so weighted signal changes update immediately
    for (const key of this.activePlates.keys()) {
      if (!candidateCoords.has(key)) {
        const [tx, ty, tz] = parsePosKey(key);
        candidateCoords.set(key, [tx, ty, tz]);
      }
    }

    this.playerStandingPlates.clear();
    for (const k of playerOccupied) {
      this.playerStandingPlates.add(k);
    }

    if (candidateCoords.size === 0) return;

    const plateUpdates: Array<{ pos: Vec3; id: BlockId; nextSignal: number; prevPressed: boolean }> = [];

    for (const [key, [x, y, z]] of candidateCoords) {
      const id = this.world.getBlock(x, y, z);
      if (!isPressurePlateBlock(id)) {
        this.activePlates.delete(key);
        this.trackedItemPlates.delete(key);
        continue;
      }

      const playerOn = playerOccupied.has(key);
      const itemCount =
        id !== BlockId.PRESSURE_PLATE && queryItems
          ? Math.max(0, Math.floor(queryItems(x, y, z, x + 1, y + 0.5, z + 1)))
          : 0;

      const targetSignal = this.computePressurePlateSignal(id, playerOn, itemCount);
      const meta = this.world.getMeta(x, y, z);
      const prevPressed = isPlatePressed(meta);
      const prevSignal = prevPressed ? (getSignalPower(this.world.getPower(x, y, z)) || 15) : 0;

      if (targetSignal > 0) {
        this.activePlates.set(key, curTick);
        this.scheduleDeduped(
          x,
          y,
          z,
          PRESSURE_PLATE_DEBOUNCE_TICKS,
          id,
          PRIORITY_NORMAL,
          'plate_check',
        );
        if (!prevPressed || targetSignal !== prevSignal) {
          plateUpdates.push({ pos: [x, y, z], id, nextSignal: targetSignal, prevPressed });
        }
      } else if (prevPressed) {
        // Ensure a release check is scheduled for debounce expiry
        this.scheduleDeduped(
          x,
          y,
          z,
          PRESSURE_PLATE_DEBOUNCE_TICKS,
          id,
          PRIORITY_NORMAL,
          'plate_check',
        );
      }
    }

    if (plateUpdates.length > 0) {
      this.runInBatch(() => {
        const netDirty: Vec3[] = [];
        for (let i = 0; i < plateUpdates.length; i++) {
          const { pos, nextSignal, prevPressed } = plateUpdates[i];
          const [x, y, z] = pos;
          const meta = this.world.getMeta(x, y, z);
          worldSetMeta(this.world, x, y, z, setPlatePressed(meta, true));
          worldSetPower(this.world, x, y, z, nextSignal);
          if (!prevPressed) {
            this.sound?.playClick(true);
            this.notifyObserversOfChange(x, y, z, 'plate_press');
          } else {
            this.notifyObserversOfChange(x, y, z, 'plate_signal');
          }
          netDirty.push([x, y, z], [x, y - 1, z]);
        }
        if (netDirty.length > 0) {
          this.solveNetwork(netDirty);
        }
      });
    }
  }

  /**
   * Updates Pressure Plates, Detector Rails, Tripwires, Redstone Ore step spark particles,
   * and player position for Piston push nudging. Call once per game tick (or frame).
   */
  public updatePlayerPresence(playerPos: Vec3, itemEntityQuery?: ItemEntityCountQuery): void {
    this.pistons.setPlayerPosition(playerPos);
    this.updatePressurePlates(playerPos, itemEntityQuery);

    const [px, py, pz] = playerPos;
    const footY = Math.floor(py + 0.05);
    const curTick = this.scheduler.getCurrentTick();
    const minX = Math.floor(px - 0.3);
    const maxX = Math.floor(px + 0.3);
    const minZ = Math.floor(pz - 0.3);
    const maxZ = Math.floor(pz + 0.3);

    // 1. Detector Rails & Tripwire crossings under player footprint
    const occupiedDetectorRails = new Set<string>();
    const newlyPressedRails: Vec3[] = [];

    if (footY >= MIN_Y && footY <= MAX_Y) {
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          const id = this.world.getBlock(x, footY, z);
          if (id === BlockId.DETECTOR_RAIL) {
            const key = posKey(x, footY, z);
            occupiedDetectorRails.add(key);
            this.trackedDetectorRails.add(key);
            this.activeDetectorRails.set(key, curTick);
            if (!isRailPowered(this.world.getMeta(x, footY, z))) {
              newlyPressedRails.push([x, footY, z]);
            }
          } else if (id === BlockId.TRIPWIRE) {
            this.triggerTripwire(x, footY, z);
          }
        }
      }
    }

    // Also check tracked Tripwires & Detector Rails against ItemEntities when query is provided
    const queryItems = itemEntityQuery ?? this.lastItemEntityQuery;
    if (queryItems) {
      for (const key of Array.from(this.trackedTripwires)) {
        const [tx, ty, tz] = parsePosKey(key);
        if (this.world.isLoaded && !this.world.isLoaded(tx, ty, tz)) continue;
        if (this.world.getBlock(tx, ty, tz) !== BlockId.TRIPWIRE) {
          this.trackedTripwires.delete(key);
          continue;
        }
        if (queryItems(tx, ty, tz, tx + 1, ty + 0.5, tz + 1) > 0) {
          this.triggerTripwire(tx, ty, tz);
        }
      }
      for (const key of Array.from(this.trackedDetectorRails)) {
        if (occupiedDetectorRails.has(key)) continue;
        const [tx, ty, tz] = parsePosKey(key);
        if (this.world.isLoaded && !this.world.isLoaded(tx, ty, tz)) continue;
        if (this.world.getBlock(tx, ty, tz) !== BlockId.DETECTOR_RAIL) {
          this.trackedDetectorRails.delete(key);
          continue;
        }
        if (queryItems(tx, ty, tz, tx + 1, ty + 0.6, tz + 1) > 0) {
          occupiedDetectorRails.add(key);
          this.activeDetectorRails.set(key, curTick);
          if (!isRailPowered(this.world.getMeta(tx, ty, tz))) {
            newlyPressedRails.push([tx, ty, tz]);
          }
        }
      }
    }

    this.playerStandingDetectorRails.clear();
    for (const k of occupiedDetectorRails) {
      this.playerStandingDetectorRails.add(k);
    }

    if (newlyPressedRails.length > 0) {
      this.runInBatch(() => {
        const netDirty: Vec3[] = [];
        for (let i = 0; i < newlyPressedRails.length; i++) {
          const [rx, ry, rz] = newlyPressedRails[i];
          const meta = this.world.getMeta(rx, ry, rz);
          if (!isRailPowered(meta)) {
            worldSetMeta(this.world, rx, ry, rz, setRailPowered(meta, true));
            worldSetPower(this.world, rx, ry, rz, 15);
            this.sound?.playClick(true);
            this.notifyObserversOfChange(rx, ry, rz, 'detector_rail_on');
            netDirty.push([rx, ry, rz], [rx, ry - 1, rz]);
          }
          this.scheduleDeduped(
            rx,
            ry,
            rz,
            PRESSURE_PLATE_DEBOUNCE_TICKS,
            BlockId.DETECTOR_RAIL,
            PRIORITY_NORMAL,
            'detector_rail_off',
          );
        }
        if (netDirty.length > 0) {
          this.solveNetwork(netDirty);
        }
      });
    }

    for (const key of occupiedDetectorRails) {
      const [rx, ry, rz] = parsePosKey(key);
      this.scheduleDeduped(
        rx,
        ry,
        rz,
        PRESSURE_PLATE_DEBOUNCE_TICKS,
        BlockId.DETECTOR_RAIL,
        PRIORITY_NORMAL,
        'detector_rail_off',
      );
    }

    // 2. Redstone Ore step sparks when walking on REDSTONE_ORE / DEEPSLATE_REDSTONE_ORE
    const underY = Math.floor(py - 0.08);
    if (underY >= MIN_Y && underY <= MAX_Y && curTick - this.lastOreSparkTick >= ORE_SPARK_COOLDOWN_TICKS) {
      const bx = Math.floor(px);
      const bz = Math.floor(pz);
      const underId = this.world.getBlock(bx, underY, bz);
      if (underId === BlockId.REDSTONE_ORE || underId === BlockId.DEEPSLATE_REDSTONE_ORE) {
        this.lastOreSparkTick = curTick;
        this.callbacks.onRedstoneSparks?.([bx + 0.5, underY + 1.05, bz + 0.5]);
      }
    }
  }

  // =========================================================================
  // Container & Comparator Readout Public API
  // =========================================================================

  /**
   * Reads or initializes the `ContainerState` for any of the 10 container/workstation blocks:
   * Chest, Trapped Chest, Barrel, Hopper, Dispenser, Dropper, Furnace, Blast Furnace, Smoker, Brewing Stand.
   */
  public getContainerState(x: number, y: number, z: number): ContainerState | null {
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
      slots: slots.map((s) => ({ blockId: s.blockId, count: s.count })),
    };

    if (isFurnaceBlock(id) && entity) {
      const f = entity.data as unknown as Partial<FurnaceBlockEntityData>;
      state.burnTicks = typeof f.burnTicks === 'number' ? f.burnTicks : 0;
      state.burnMaxTicks = typeof f.burnMaxTicks === 'number' ? f.burnMaxTicks : 0;
      state.cookTicks = typeof f.cookTicks === 'number' ? f.cookTicks : 0;
      state.cookMaxTicks =
        typeof f.cookMaxTicks === 'number'
          ? f.cookMaxTicks
          : id === BlockId.FURNACE
            ? 200
            : 100;
    } else if (id === BlockId.BREWING_STAND && entity) {
      const b = entity.data as unknown as Partial<BrewingStandBlockEntityData>;
      state.brewTicks = typeof b.brewTicks === 'number' ? b.brewTicks : 0;
      state.fuel = typeof b.fuel === 'number' ? b.fuel : 0;
    }

    return state;
  }

  /**
   * Updates all slots of any container/workstation block (e.g. from the Container Modal UI)
   * while preserving Hopper cooldowns / Furnace burn progress / Brewing Stand state,
   * and immediately notifies adjacent Comparators!
   */
  public setContainerSlots(x: number, y: number, z: number, nextSlots: readonly InventorySlot[]): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    const spec = getContainerSpec(id);
    if (!spec) return;

    const normalized = createEmptySlots(spec.slotCount);
    for (let i = 0; i < spec.slotCount && i < nextSlots.length; i++) {
      const s = nextSlots[i];
      if (s && s.blockId !== BlockId.AIR && s.count > 0) {
        const maxStack = Math.max(1, getMaxStackSize(s.blockId));
        normalized[i] = {
          blockId: s.blockId,
          count: Math.min(maxStack, Math.floor(s.count)),
        };
      }
    }

    const existing = this.world.getBlockEntity(bx, by, bz);
    if (id === BlockId.HOPPER) {
      this.activeHoppers.add(posKey(bx, by, bz));
      const cooldown =
        existing && typeof existing.data.cooldown === 'number' ? existing.data.cooldown : 0;
      this.world.setBlockEntity(bx, by, bz, {
        type: 'hopper',
        data: { slots: normalized, cooldown },
      });
    } else if (isFurnaceBlock(id)) {
      const prev = (existing?.data ?? {}) as Partial<FurnaceBlockEntityData>;
      this.world.setBlockEntity(bx, by, bz, {
        type: spec.kind,
        data: {
          slots: normalized,
          burnTicks: typeof prev.burnTicks === 'number' ? prev.burnTicks : 0,
          burnMaxTicks: typeof prev.burnMaxTicks === 'number' ? prev.burnMaxTicks : 0,
          cookTicks: typeof prev.cookTicks === 'number' ? prev.cookTicks : 0,
          cookMaxTicks:
            typeof prev.cookMaxTicks === 'number'
              ? prev.cookMaxTicks
              : id === BlockId.FURNACE
                ? 200
                : 100,
        },
      });
    } else if (id === BlockId.BREWING_STAND) {
      const prev = (existing?.data ?? {}) as Partial<BrewingStandBlockEntityData>;
      this.world.setBlockEntity(bx, by, bz, {
        type: 'brewing_stand',
        data: {
          slots: normalized,
          brewTicks: typeof prev.brewTicks === 'number' ? prev.brewTicks : 0,
          fuel: typeof prev.fuel === 'number' ? prev.fuel : 0,
        },
      });
    } else {
      this.world.setBlockEntity(bx, by, bz, {
        type: spec.kind,
        data: { slots: normalized },
      });
    }

    this.notifyContainerChanged(bx, by, bz);
  }

  /**
   * Extracts all stored items from a container, Jukebox, or Lectern at `(x, y, z)` so the
   * caller (`Game.ts`) can spill them as 3D `ItemEntity` drops BEFORE `onBlockBroken` clears them!
   */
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
        const s = slots[i];
        if (s && s.blockId !== BlockId.AIR && s.count > 0) {
          drops.push({ blockId: s.blockId as BlockId, count: Math.floor(s.count) });
        }
      }
    } else if (id === BlockId.JUKEBOX) {
      const jb = entity.data as unknown as Partial<JukeboxBlockEntityData>;
      if (typeof jb.recordId === 'number' && jb.recordId !== BlockId.AIR) {
        drops.push({ blockId: jb.recordId as BlockId, count: 1 });
      }
    } else if (id === BlockId.LECTERN) {
      const lec = entity.data as unknown as Partial<LecternBlockEntityData>;
      if (lec.hasBook) {
        drops.push({ blockId: BlockId.BOOK, count: 1 });
      }
    }

    return drops;
  }

  /** Re-evaluates all Comparators reading `(x, y, z)` directly or through 1 conductive block. */
  public notifyContainerChanged(x: number, y: number, z: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    this.runInBatch(() => {
      this.notifyComparatorsOfContainer(bx, by, bz);
    });
  }

  /**
   * Returns the authentic MC 1.17 Comparator analog readout (`0..15`) for any container
   * or comparator-readable utility block at `(x, y, z)`:
   * - Containers (`CHEST`, `TRAPPED_CHEST`, `BARREL`, `HOPPER`, `DISPENSER`, `DROPPER`,
   *   `FURNACE`, `BLAST_FURNACE`, `SMOKER`, `BREWING_STAND`): fullness `0..15`
   * - `LECTERN`: `1..15` (current page + 1 when holding a book)
   * - `COMPOSTER`: `0..8` fill level
   * - `JUKEBOX`: `1..13` disc ID signal
   * - `CAULDRON`: `0..3` (water/powder-snow level `0..3`, lava `3`)
   * - `SCULK_SENSOR`: `1..15` vibration frequency while active
   */
  public getContainerSignal(x: number, y: number, z: number): number {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return 0;

    const id = this.world.getBlock(bx, by, bz);
    const meta = this.world.getMeta(bx, by, bz);

    const spec = getContainerSpec(id);
    if (spec) {
      const entity = this.world.getBlockEntity(bx, by, bz);
      if (!entity || !Array.isArray(entity.data.slots)) return 0;
      const slots = entity.data.slots as InventorySlot[];
      return computeContainerSignalFromSlots(slots, spec.slotCount);
    }

    switch (id) {
      case BlockId.LECTERN: {
        const entity = this.world.getBlockEntity(bx, by, bz);
        if (!entity) return 0;
        const lec = entity.data as unknown as Partial<LecternBlockEntityData>;
        if (!lec.hasBook) return 0;
        const page = typeof lec.page === 'number' ? Math.floor(lec.page) : 0;
        return Math.max(1, Math.min(15, page + 1));
      }

      case BlockId.COMPOSTER:
        return Math.min(8, meta & 0x0f);

      case BlockId.JUKEBOX: {
        const entity = this.world.getBlockEntity(bx, by, bz);
        if (!entity) return 0;
        const jb = entity.data as unknown as Partial<JukeboxBlockEntityData>;
        return getJukeboxDiscSignal(typeof jb.recordId === 'number' ? jb.recordId : 0);
      }

      case BlockId.CAULDRON: {
        const isLava = (meta & 0x0c) === 0x08 || meta === 4;
        const isSnow = (meta & 0x0c) === 0x0c;
        if (isLava) return 3; // Lava cauldron always outputs 3
        if (isSnow) return Math.max(1, Math.min(3, (meta & 0x03) || 3)); // Powder snow (1..3)
        return Math.min(3, meta & 0x03); // Empty (0) or Water (1..3)
      }

      case BlockId.SCULK_SENSOR: {
        if (!isSculkSensorActive(meta)) return 0;
        const pulse = this.activeSculkPulses.get(posKey(bx, by, bz));
        return pulse ? pulse.frequency : getSignalPower(this.world.getPower(bx, by, bz));
      }

      default:
        return 0;
    }
  }

  // =========================================================================
  // Debug Inspection Telemetry (F3 DebugOverlay & HUD Hints)
  // =========================================================================

  public getRedstoneDebugInfo(x: number, y: number, z: number): RedstoneDebugInfo {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const blockId = this.world.getBlock(bx, by, bz);
    const meta = this.world.getMeta(bx, by, bz);
    const rawPower = this.world.getPower(bx, by, bz);

    let strongPower = 0;
    let weakPower = 0;
    let signal = 0;
    let detail: string | undefined;

    if (isRedstoneConductor(blockId)) {
      strongPower = getStrongPower(rawPower);
      weakPower = getWeakPower(rawPower);
      signal = strongPower > weakPower ? strongPower : weakPower;
      if (blockId === BlockId.NOTE_BLOCK) {
        const pitch = getNotePitch(meta);
        const inst = resolveNoteInstrument(this.world.getBlock(bx, by - 1, bz));
        detail = `音高 ${NOTE_PITCH_NAMES[pitch] ?? 'F#4'} · ${getInstrumentDisplayName(inst)}`;
      } else if (blockId === BlockId.REDSTONE_LAMP_LIT) {
        detail = '照明 15';
      } else if (blockId === BlockId.TARGET) {
        const tp = this.activeTargets.get(posKey(bx, by, bz))?.power ?? 0;
        if (tp > signal) signal = tp;
        detail = tp > 0 ? `命中信号 ${tp}` : '标靶待机';
      } else if (blockId === BlockId.BARREL || blockId === BlockId.DISPENSER || blockId === BlockId.DROPPER) {
        const cs = this.getContainerSignal(bx, by, bz);
        detail = `比较器满度 ${cs}`;
      } else if (blockId === BlockId.JUKEBOX) {
        const cs = this.getContainerSignal(bx, by, bz);
        detail = cs > 0 ? `播放中 · 信号 ${cs}` : '空唱片机';
      } else if (isFurnaceBlock(blockId)) {
        const lit = (meta & 0x08) !== 0;
        detail = `${lit ? '燃烧中 · 照明 13' : '待机'} · 满度 ${this.getContainerSignal(bx, by, bz)}`;
      }
    } else if (blockId === BlockId.REDSTONE_BLOCK) {
      signal = 15;
      detail = '恒定信号 15';
    } else if (blockId === BlockId.REDSTONE_DUST) {
      signal = getSignalPower(rawPower);
    } else if (blockId === BlockId.REPEATER) {
      const lit = isRepeaterLit(meta);
      const locked = isRepeaterLocked(meta);
      signal = lit ? 15 : 0;
      strongPower = signal;
      detail = `延迟 ${getRepeaterDelayIdx(meta) + 1}刻${locked ? ' · 已锁定' : ''}`;
    } else if (blockId === BlockId.COMPARATOR) {
      signal = isComparatorLit(meta) ? getSignalPower(rawPower) : 0;
      strongPower = signal;
      detail = `${isComparatorSubtract(meta) ? '减法' : '比较'}模式 · 输出 ${signal}`;
    } else if (blockId === BlockId.REDSTONE_TORCH) {
      signal = isTorchLit(meta) ? 15 : 0;
      strongPower = signal;
      const burned = (this.torchBurnoutUntil.get(posKey(bx, by, bz)) ?? 0) > this.scheduler.getCurrentTick();
      detail = burned ? '过载冷却中' : isTorchLit(meta) ? '点亮' : '熄灭';
    } else if (blockId === BlockId.LEVER) {
      signal = isLeverOn(meta) ? 15 : 0;
      strongPower = signal;
      detail = isLeverOn(meta) ? '开启' : '关闭';
    } else if (blockId === BlockId.STONE_BUTTON || blockId === BlockId.OAK_BUTTON) {
      signal = isButtonPressed(meta) ? 15 : 0;
      strongPower = signal;
    } else if (isPressurePlateBlock(blockId)) {
      signal = isPlatePressed(meta) ? (getSignalPower(rawPower) || 15) : 0;
      strongPower = signal;
      if (blockId === BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE || blockId === BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE) {
        detail = `测重输出 ${signal}`;
      }
    } else if (blockId === BlockId.DAYLIGHT_DETECTOR) {
      signal = getSignalPower(rawPower);
      detail = `${isDaylightInverted(meta) ? '夜间反相' : '日间探测'} · 输出 ${signal}`;
    } else if (blockId === BlockId.TRIPWIRE_HOOK) {
      signal = isTripwireHookPowered(meta) ? 15 : 0;
      strongPower = signal;
      detail = isTripwireHookPowered(meta)
        ? '绊线触发 · 信号 15'
        : isTripwireHookAttached(meta)
          ? '已连接绊线'
          : '未连接';
    } else if (blockId === BlockId.SCULK_SENSOR) {
      signal = isSculkSensorActive(meta) ? getSignalPower(rawPower) : 0;
      strongPower = signal;
      detail = isSculkSensorActive(meta) ? `幽匿感应 · 信号 ${signal}` : '幽匿监听中';
    } else if (blockId === BlockId.OBSERVER) {
      signal = isObserverPulsing(meta) ? 15 : 0;
      strongPower = signal;
      detail = isObserverPulsing(meta) ? '脉冲输出 15' : '待机侦测';
    } else if (blockId === BlockId.LIGHTNING_ROD) {
      const energized = isLightningRodEnergized(meta);
      signal = energized ? 15 : 0;
      strongPower = signal;
      detail = energized ? '引雷充能 · 强信号 15' : '避雷针待机';
    } else if (blockId === BlockId.PISTON || blockId === BlockId.STICKY_PISTON) {
      signal = getSignalPower(rawPower);
      detail = isPistonExtended(meta) ? '已伸出' : '已收回';
    } else if (isRailBlock(blockId)) {
      const shape = getRailShape(blockId, meta);
      if (blockId === BlockId.RAIL) {
        detail = `轨道形状 ${shape}`;
      } else {
        const powered = isRailPowered(meta);
        signal = powered ? 15 : 0;
        detail = `${powered ? '已激活' : '未激活'} · 形状 ${shape}`;
      }
    } else if (
      blockId === BlockId.CHEST ||
      blockId === BlockId.TRAPPED_CHEST ||
      blockId === BlockId.HOPPER ||
      blockId === BlockId.BREWING_STAND
    ) {
      signal = this.getContainerSignal(bx, by, bz);
      if (blockId === BlockId.HOPPER) {
        detail = `${isHopperLocked(meta) ? '已锁存' : '传输中'} · 满度信号 ${signal}`;
      } else if (blockId === BlockId.TRAPPED_CHEST) {
        const openSig = this.openTrappedChests.has(posKey(bx, by, bz)) ? 1 : 0;
        detail = `满度 ${signal}${openSig > 0 ? ' · 开启信号 1' : ''}`;
      } else {
        detail = `满度信号 ${signal}`;
      }
    } else if (blockId === BlockId.COMPOSTER || blockId === BlockId.CAULDRON || blockId === BlockId.LECTERN) {
      signal = this.getContainerSignal(bx, by, bz);
      if (blockId === BlockId.COMPOSTER) {
        detail = `堆肥层数 ${meta & 0x0f}/8`;
      } else if (blockId === BlockId.CAULDRON) {
        const isLava = (meta & 0x0c) === 0x08 || meta === 4;
        const isSnow = (meta & 0x0c) === 0x0c;
        detail = isLava
          ? '岩浆 · 照明 15'
          : isSnow
            ? `细雪 ${(meta & 3) || 3}/3`
            : `水量 ${meta & 3}/3`;
      } else {
        detail = signal > 0 ? `书页信号 ${signal}/15` : '空讲台';
      }
    } else {
      signal = getSignalPower(rawPower);
    }

    return {
      blockId,
      meta,
      rawPower,
      strongPower,
      weakPower,
      signal,
      interactionHint: getExtendedInteractionHint(blockId, meta),
      ...(detail ? { detail } : {}),
    };
  }

  // =========================================================================
  // Core 7-Phase Local Incremental Redstone Network Solver
  // =========================================================================

  private runInBatch(fn: () => void): void {
    try {
      fn();
    } finally {
      this.world.flushDirtySubChunks?.();
    }
  }

  private enqueueCascade(positions: readonly Vec3[]): void {
    for (let i = 0; i < positions.length; i++) {
      const [x, y, z] = positions[i];
      if (y < MIN_Y || y > MAX_Y) continue;
      this.cascadeDirty.set(posKey(x, y, z), [x, y, z]);
    }
  }

  /**
   * Solves Strong Power -> Redstone Dust Topology & BFS -> Weak Power -> Reactive Components
   * strictly within the locally affected region around `initialDirty`.
   */
  private solveNetwork(initialDirty: readonly Vec3[]): void {
    this.enqueueCascade(initialDirty);
    if (this.solvingNetwork) return;

    this.solvingNetwork = true;
    try {
      let iter = 0;
      while (this.cascadeDirty.size > 0 && iter < MAX_CASCADE_ITERATIONS) {
        iter++;
        const dirtyBatch = Array.from(this.cascadeDirty.values());
        this.cascadeDirty.clear();
        this.solveSinglePass(dirtyBatch);
      }
    } finally {
      this.solvingNetwork = false;
      this.cascadeDirty.clear();
    }
  }

  private solveSinglePass(dirtySeeds: readonly Vec3[]): void {
    const changedSolidStrong = new Map<string, Vec3>();
    const changedPositions = new Map<string, Vec3>();
    const dustMetaChanged = new Map<string, Vec3>();

    const recordChanged = (x: number, y: number, z: number): void => {
      if (y < MIN_Y || y > MAX_Y) return;
      changedPositions.set(posKey(x, y, z), [x, y, z]);
    };

    for (let i = 0; i < dirtySeeds.length; i++) {
      const [x, y, z] = dirtySeeds[i];
      recordChanged(x, y, z);
    }

    // -----------------------------------------------------------------------
    // Phase 1: Local Redstone Dust visual topology (`meta`) update in +-1 cube
    // -----------------------------------------------------------------------
    const localDustSeeds = new Map<string, Vec3>();
    const localSolidCandidates = new Map<string, Vec3>();

    for (let i = 0; i < dirtySeeds.length; i++) {
      const [sx, sy, sz] = dirtySeeds[i];
      for (let dy = -1; dy <= 1; dy++) {
        const ny = sy + dy;
        if (ny < MIN_Y || ny > MAX_Y) continue;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = sx + dx;
            const nz = sz + dz;
            const id = this.world.getBlock(nx, ny, nz);
            if (id === BlockId.REDSTONE_DUST) {
              const k = posKey(nx, ny, nz);
              if (!localDustSeeds.has(k)) {
                localDustSeeds.set(k, [nx, ny, nz]);
              }
            } else if (isRedstoneConductor(id)) {
              const k = posKey(nx, ny, nz);
              if (!localSolidCandidates.has(k)) {
                localSolidCandidates.set(k, [nx, ny, nz]);
              }
            }
          }
        }
      }
    }

    for (const [key, [x, y, z]] of localDustSeeds) {
      const nextMeta = this.computeDustMeta(x, y, z);
      const prevMeta = this.world.getMeta(x, y, z);
      if (nextMeta !== prevMeta) {
        worldSetMeta(this.world, x, y, z, nextMeta);
        dustMetaChanged.set(key, [x, y, z]);
        recordChanged(x, y, z);
        this.notifyObserversOfChange(x, y, z, 'dust_shape');
      }
    }

    // -----------------------------------------------------------------------
    // Phase 2: Strong Power recomputation on conductive solid blocks in +-1
    // -----------------------------------------------------------------------
    for (const [key, [x, y, z]] of localSolidCandidates) {
      const oldByte = this.world.getPower(x, y, z);
      const oldStrong = getStrongPower(oldByte);
      const oldWeak = getWeakPower(oldByte);
      const nextStrong = this.computeSolidStrongPower(x, y, z);
      if (nextStrong !== oldStrong) {
        worldSetPower(this.world, x, y, z, packSolidPower(oldWeak, nextStrong));
        changedSolidStrong.set(key, [x, y, z]);
        recordChanged(x, y, z);

        // Any dust touching a solid block whose strong power changed enters dust BFS
        for (let d = 0; d < 6; d++) {
          const ax = x + DIR6_DX[d];
          const ay = y + DIR6_DY[d];
          const az = z + DIR6_DZ[d];
          if (ay >= MIN_Y && ay <= MAX_Y && this.world.getBlock(ax, ay, az) === BlockId.REDSTONE_DUST) {
            localDustSeeds.set(posKey(ax, ay, az), [ax, ay, az]);
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // Phase 3: Collect affected connected Redstone Dust set for clean reset
    // -----------------------------------------------------------------------
    const dustNodes = new Map<string, DustNode>();
    const collectQueue: DustNode[] = [];

    const addDustNode = (x: number, y: number, z: number): DustNode | null => {
      if (y < MIN_Y || y > MAX_Y) return null;
      if (dustNodes.size >= MAX_DUST_SOLVE_NODES) return null;
      const k = posKey(x, y, z);
      const existing = dustNodes.get(k);
      if (existing) return existing;
      if (this.world.getBlock(x, y, z) !== BlockId.REDSTONE_DUST) return null;
      const node: DustNode = {
        x,
        y,
        z,
        key: k,
        oldPower: getSignalPower(this.world.getPower(x, y, z)),
        newPower: 0,
      };
      dustNodes.set(k, node);
      return node;
    };

    for (const [, [x, y, z]] of localDustSeeds) {
      const node = addDustNode(x, y, z);
      if (node) collectQueue.push(node);
    }

    // Expand through any connected dust that previously carried signal > 0
    // (guarantees zero ghost power when power sources disconnect or wires break)
    let qHead = 0;
    while (qHead < collectQueue.length && dustNodes.size < MAX_DUST_SOLVE_NODES) {
      const cur = collectQueue[qHead++];
      this.forEachConnectedDustNeighbor(cur.x, cur.y, cur.z, true, (nx, ny, nz) => {
        const nk = posKey(nx, ny, nz);
        if (dustNodes.has(nk)) return;
        const nPow = getSignalPower(this.world.getPower(nx, ny, nz));
        // Crawl through all previously-powered dust (plus 1-hop neighbors of powered dust)
        if (nPow > 0 || cur.oldPower > 0) {
          const nNode = addDustNode(nx, ny, nz);
          if (nNode && nPow > 0) {
            collectQueue.push(nNode);
          }
        }
      });
    }

    // -----------------------------------------------------------------------
    // Phase 4: Seed & Bucketed 15..1 BFS Relaxation for Redstone Dust
    // -----------------------------------------------------------------------
    const buckets: DustNode[][] = new Array(16);
    for (let i = 0; i < 16; i++) buckets[i] = [];

    for (const node of dustNodes.values()) {
      let seed = this.computeDirectDustPower(node.x, node.y, node.z);

      // Boundary check: external dust outside `dustNodes` that legally transmits into `node`
      this.forEachIncomingDustNeighbor(node.x, node.y, node.z, (nx, ny, nz) => {
        if (dustNodes.has(posKey(nx, ny, nz))) return;
        const extPow = getSignalPower(this.world.getPower(nx, ny, nz));
        if (extPow - 1 > seed) {
          seed = extPow - 1;
        }
      });

      if (seed > 0) {
        node.newPower = seed;
        buckets[seed].push(node);
      }
    }

    // Propagate strictly from highest signal (15) down to 2 (single optimal O(V+E) pass)
    for (let lvl = 15; lvl >= 2; lvl--) {
      const bucket = buckets[lvl];
      let bIdx = 0;
      while (bIdx < bucket.length) {
        const cur = bucket[bIdx++];
        if (cur.newPower !== lvl) continue;

        const nextLvl = lvl - 1;
        this.forEachOutgoingDustNeighbor(cur.x, cur.y, cur.z, (nx, ny, nz) => {
          const nk = posKey(nx, ny, nz);
          let target = dustNodes.get(nk);
          if (!target) {
            const curExternalPow = getSignalPower(this.world.getPower(nx, ny, nz));
            if (nextLvl <= curExternalPow) return;
            target = addDustNode(nx, ny, nz) ?? undefined;
            if (!target) return;
          }
          if (nextLvl > target.newPower) {
            target.newPower = nextLvl;
            buckets[nextLvl].push(target);
          }
        });
      }
    }

    // -----------------------------------------------------------------------
    // Phase 5: Commit changed Dust powers & gather Weak-Power solid candidates
    // -----------------------------------------------------------------------
    const weakSolidCandidates = new Map<string, Vec3>(localSolidCandidates);

    const addAdjacentSolidsOfDust = (dx: number, dy: number, dz: number): void => {
      // Block directly underneath dust
      if (dy - 1 >= MIN_Y && isRedstoneConductor(this.world.getBlock(dx, dy - 1, dz))) {
        weakSolidCandidates.set(posKey(dx, dy - 1, dz), [dx, dy - 1, dz]);
      }
      // 4 horizontal neighbors
      for (let d = 0; d < 4; d++) {
        const sx = dx + DIR4_DX[d];
        const sz = dz + DIR4_DZ[d];
        if (isRedstoneConductor(this.world.getBlock(sx, dy, sz))) {
          weakSolidCandidates.set(posKey(sx, dy, sz), [sx, dy, sz]);
        }
      }
    };

    for (const node of dustNodes.values()) {
      const metaChanged = dustMetaChanged.has(node.key);
      if (node.newPower !== node.oldPower) {
        worldSetPower(this.world, node.x, node.y, node.z, node.newPower);
        recordChanged(node.x, node.y, node.z);
        addAdjacentSolidsOfDust(node.x, node.y, node.z);
        this.notifyObserversOfChange(node.x, node.y, node.z, 'dust_power');
      } else if (metaChanged) {
        addAdjacentSolidsOfDust(node.x, node.y, node.z);
      }
    }

    // -----------------------------------------------------------------------
    // Phase 6: Weak Power recomputation on affected conductive solid blocks
    // -----------------------------------------------------------------------
    for (const [, [x, y, z]] of weakSolidCandidates) {
      if (!isRedstoneConductor(this.world.getBlock(x, y, z))) continue;
      const oldByte = this.world.getPower(x, y, z);
      const strong = getStrongPower(oldByte);
      const oldWeak = getWeakPower(oldByte);
      const nextWeak = this.computeSolidWeakPower(x, y, z);
      if (nextWeak !== oldWeak) {
        worldSetPower(this.world, x, y, z, packSolidPower(nextWeak, strong));
        recordChanged(x, y, z);
      }
    }

    // -----------------------------------------------------------------------
    // Phase 7: Notify & Evaluate Reactive Components around all changed blocks
    // -----------------------------------------------------------------------
    const reactiveCandidates = new Map<string, Vec3>();
    const markReactive = (rx: number, ry: number, rz: number): void => {
      if (ry < MIN_Y || ry > MAX_Y) return;
      reactiveCandidates.set(posKey(rx, ry, rz), [rx, ry, rz]);
    };

    for (const [, [cx, cy, cz]] of changedPositions) {
      markReactive(cx, cy, cz);
      for (let d = 0; d < 6; d++) {
        markReactive(cx + DIR6_DX[d], cy + DIR6_DY[d], cz + DIR6_DZ[d]);
      }
      // Also check 1 block further down for upper door halves & 2 blocks horizontally for comparators
      if (cy - 1 >= MIN_Y) {
        const belowId = this.world.getBlock(cx, cy - 1, cz);
        if (belowId === BlockId.IRON_DOOR || belowId === BlockId.OAK_DOOR) {
          markReactive(cx, cy - 1, cz);
        }
      }
      for (let d = 0; d < 4; d++) {
        const x2 = cx + DIR4_DX[d] * 2;
        const z2 = cz + DIR4_DZ[d] * 2;
        if (this.world.getBlock(x2, cy, z2) === BlockId.COMPARATOR) {
          markReactive(x2, cy, z2);
        }
      }
    }

    for (const [, [rx, ry, rz]] of reactiveCandidates) {
      this.evaluateReactiveBlock(rx, ry, rz);
    }
  }

  // =========================================================================
  // Dust Topology & Directed Graph Edge Helpers
  // =========================================================================

  /**
   * Computes the 8-bit visual connection mask (`N:0-1, E:2-3, S:4-5, W:6-7`,
   * each `0=none, 1=side, 2=up`) for `REDSTONE_DUST` at `(x, y, z)`.
   */
  public computeDustMeta(x: number, y: number, z: number): number {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));
    let n = DustConn.NONE;
    let e = DustConn.NONE;
    let s = DustConn.NONE;
    let w = DustConn.NONE;

    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const sideId = this.world.getBlock(nx, y, nz);
      const sideMeta = this.world.getMeta(nx, y, nz);

      let conn = DustConn.NONE;

      // 1. Diagonal step-up onto adjacent solid block (blocked by opaque ceiling above self)
      if (
        !aboveSelfOpaque &&
        isSolid(sideId) &&
        y + 1 <= MAX_Y &&
        this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST
      ) {
        conn = DustConn.UP;
      } else if (this.doesDustConnectHorizontally(sideId, sideMeta, d as DirH)) {
        // 2. Direct horizontal connection
        conn = DustConn.SIDE;
      } else if (
        // 3. Diagonal step-down to lower dust (blocked if adjacent side block is opaque)
        !isOpaque(sideId) &&
        y - 1 >= MIN_Y &&
        this.world.getBlock(nx, y - 1, nz) === BlockId.REDSTONE_DUST
      ) {
        conn = DustConn.SIDE;
      }

      if (d === DirH.NORTH) n = conn;
      else if (d === DirH.EAST) e = conn;
      else if (d === DirH.SOUTH) s = conn;
      else w = conn;
    }

    return packDustMeta(n, e, s, w);
  }

  private doesDustConnectHorizontally(blockId: BlockId, meta: number, dirFromDust: DirH): boolean {
    switch (blockId) {
      case BlockId.REDSTONE_DUST:
      case BlockId.REDSTONE_BLOCK:
      case BlockId.REDSTONE_TORCH:
      case BlockId.LEVER:
      case BlockId.STONE_BUTTON:
      case BlockId.OAK_BUTTON:
      case BlockId.PRESSURE_PLATE:
      case BlockId.OAK_PRESSURE_PLATE:
      case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
      case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
      case BlockId.COMPARATOR:
      case BlockId.LIGHTNING_ROD:
      case BlockId.DAYLIGHT_DETECTOR:
      case BlockId.TARGET:
      case BlockId.TRAPPED_CHEST:
      case BlockId.TRIPWIRE_HOOK:
      case BlockId.DETECTOR_RAIL:
      case BlockId.LECTERN:
      case BlockId.SCULK_SENSOR:
        return true;

      case BlockId.REPEATER: {
        // Dust connects ONLY to Repeater's front or rear, never its left/right sides
        const repFacing = getRepeaterFacing(meta);
        return repFacing === dirFromDust || repFacing === oppositeDirH(dirFromDust);
      }

      case BlockId.OBSERVER: {
        // Dust connects ONLY to Observer's rear output face
        const outFace = getObserverOutputFace(meta);
        return outFace === (oppositeDirH(dirFromDust) as unknown as Dir6);
      }

      default:
        return false;
    }
  }

  /**
   * Visits every Redstone Dust block that `(x, y, z)` can legally transmit signal TO:
   * - Same Y horizontal neighbor
   * - Step-UP `(nx, y + 1, nz)` if `(x, y + 1, z)` is NOT opaque
   * - Step-DOWN `(nx, y - 1, nz)` if `(nx, y, nz)` is NOT opaque AND block directly under `(x, y, z)`
   *   is conductive (`isRedstoneConductor`, implementing the classic transparent-glass upward-only diode!)
   */
  private forEachOutgoingDustNeighbor(
    x: number,
    y: number,
    z: number,
    visit: (nx: number, ny: number, nz: number) => void,
  ): void {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));
    const canStepDown =
      y - 1 >= MIN_Y && isRedstoneConductor(this.world.getBlock(x, y - 1, z));

    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const sideId = this.world.getBlock(nx, y, nz);

      if (sideId === BlockId.REDSTONE_DUST) {
        visit(nx, y, nz);
        continue;
      }

      if (!aboveSelfOpaque && y + 1 <= MAX_Y && this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST) {
        visit(nx, y + 1, nz);
      }

      if (
        canStepDown &&
        !isOpaque(sideId) &&
        y - 1 >= MIN_Y &&
        this.world.getBlock(nx, y - 1, nz) === BlockId.REDSTONE_DUST
      ) {
        visit(nx, y - 1, nz);
      }
    }
  }

  /**
   * Visits every Redstone Dust block that can legally transmit signal INTO `(x, y, z)`.
   */
  private forEachIncomingDustNeighbor(
    x: number,
    y: number,
    z: number,
    visit: (nx: number, ny: number, nz: number) => void,
  ): void {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));

    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const sideId = this.world.getBlock(nx, y, nz);

      if (sideId === BlockId.REDSTONE_DUST) {
        visit(nx, y, nz);
        continue;
      }

      // Upper neighbor `(nx, y + 1, nz)` can send DOWN to `(x, y, z)` iff
      // `(x, y + 1, z)` is not opaque AND `(nx, y, nz)` (under the upper dust!) is conductive!
      if (
        !aboveSelfOpaque &&
        isRedstoneConductor(sideId) &&
        y + 1 <= MAX_Y &&
        this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST
      ) {
        visit(nx, y + 1, nz);
      }

      // Lower neighbor `(nx, y - 1, nz)` can send UP to `(x, y, z)` iff
      // `(nx, y, nz)` (directly above lower dust!) is NOT opaque!
      if (
        !isOpaque(sideId) &&
        y - 1 >= MIN_Y &&
        this.world.getBlock(nx, y - 1, nz) === BlockId.REDSTONE_DUST
      ) {
        visit(nx, y - 1, nz);
      }
    }
  }

  /** Visits union of outgoing (and optionally incoming) dust neighbors for component collection. */
  private forEachConnectedDustNeighbor(
    x: number,
    y: number,
    z: number,
    includeIncoming: boolean,
    visit: (nx: number, ny: number, nz: number) => void,
  ): void {
    this.forEachOutgoingDustNeighbor(x, y, z, visit);
    if (includeIncoming) {
      this.forEachIncomingDustNeighbor(x, y, z, visit);
    }
  }

  // =========================================================================
  // Strong Power, Weak Power & Direct Power Calculations
  // =========================================================================

  /**
   * Computes Strong Power (`0..15`) injected into conductive solid block `(x, y, z)`:
   * - Repeater pointing into `(x, y, z)` (15)
   * - Comparator pointing into `(x, y, z)` (`1..15`)
   * - Lit Redstone Torch directly BELOW `(x, y - 1, z)` (15)
   * - ON Lever / Pressed Button / Powered Tripwire Hook attached to `(x, y, z)` (15)
   * - Pressed Pressure Plate (`1..15`), active Detector Rail (15), pulsing Lectern (15),
   *   open Trapped Chest (1), or active Sculk Sensor (`1..15`) directly ABOVE `(x, y + 1, z)`
   * - Pulsing Observer outputting into `(x, y, z)` (15)
   * - Energized Lightning Rod attached to `(x, y, z)` (15)
   * - External strong power overrides / Phase 3 providers
   */
  private computeSolidStrongPower(x: number, y: number, z: number): number {
    let maxStrong = this.externalStrongOverrides.get(posKey(x, y, z)) ?? 0;

    for (let i = 0; i < this.externalProviders.length; i++) {
      const p = this.externalProviders[i];
      if (p.getStrongPowerInto) {
        const v = p.getStrongPowerInto(x, y, z);
        if (v > maxStrong) maxStrong = v;
      }
    }
    if (maxStrong >= 15) return 15;

    for (let d = 0; d < 6; d++) {
      const nx = x + DIR6_DX[d];
      const ny = y + DIR6_DY[d];
      const nz = z + DIR6_DZ[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;

      const nid = this.world.getBlock(nx, ny, nz);
      const nmeta = this.world.getMeta(nx, ny, nz);
      const dirIntoSelf = oppositeDir6(d);

      switch (nid) {
        case BlockId.REPEATER:
          if (d < 4 && isRepeaterLit(nmeta) && (getRepeaterFacing(nmeta) as number) === dirIntoSelf) {
            return 15;
          }
          break;

        case BlockId.COMPARATOR:
          if (d < 4 && isComparatorLit(nmeta) && (getComparatorFacing(nmeta) as number) === dirIntoSelf) {
            const p = getSignalPower(this.world.getPower(nx, ny, nz));
            if (p > maxStrong) maxStrong = p;
          }
          break;

        case BlockId.REDSTONE_TORCH:
          // Lit Redstone Torch strongly powers ONLY the solid block directly ABOVE it
          if (d === Dir6.DOWN && isTorchLit(nmeta)) {
            return 15;
          }
          break;

        case BlockId.LEVER:
          if (isLeverOn(nmeta) && getMountAttachDir6(getLeverMount(nmeta)) === dirIntoSelf) {
            return 15;
          }
          break;

        case BlockId.STONE_BUTTON:
        case BlockId.OAK_BUTTON:
          if (isButtonPressed(nmeta) && getMountAttachDir6(getButtonMount(nmeta)) === dirIntoSelf) {
            return 15;
          }
          break;

        case BlockId.PRESSURE_PLATE:
        case BlockId.OAK_PRESSURE_PLATE:
        case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
        case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
          if (d === Dir6.UP && isPlatePressed(nmeta)) {
            const p = getSignalPower(this.world.getPower(nx, ny, nz)) || 15;
            if (p > maxStrong) maxStrong = p;
          }
          break;

        case BlockId.TRAPPED_CHEST:
          if (d === Dir6.UP && this.openTrappedChests.has(posKey(nx, ny, nz))) {
            if (1 > maxStrong) maxStrong = 1;
          }
          break;

        case BlockId.TRIPWIRE_HOOK:
          if (
            d < 4 &&
            isTripwireHookPowered(nmeta) &&
            (oppositeDirH(getTripwireHookFacing(nmeta)) as number) === dirIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.DETECTOR_RAIL:
          if (d === Dir6.UP && isRailPowered(nmeta)) {
            return 15;
          }
          break;

        case BlockId.LECTERN:
          if (d === Dir6.UP && isLecternPulsing(nmeta)) {
            return 15;
          }
          break;

        case BlockId.SCULK_SENSOR:
          if (d === Dir6.UP && isSculkSensorActive(nmeta)) {
            const p = getSignalPower(this.world.getPower(nx, ny, nz));
            if (p > maxStrong) maxStrong = p;
          }
          break;

        case BlockId.OBSERVER:
          if (isObserverPulsing(nmeta) && getObserverOutputFace(nmeta) === dirIntoSelf) {
            return 15;
          }
          break;

        case BlockId.LIGHTNING_ROD:
          if (isLightningRodEnergized(nmeta) && getLightningRodAttachDir6(nmeta) === dirIntoSelf) {
            return 15;
          }
          break;

        default: {
          const ext = this.getExternalDirectPower(nx, ny, nz, dirIntoSelf);
          if (ext > maxStrong) maxStrong = ext;
          break;
        }
      }
    }

    return maxStrong > 15 ? 15 : maxStrong;
  }

  /**
   * Computes Weak Power (`0..15`) injected into conductive solid block `(x, y, z)`
   * exclusively from Redstone Dust on top of it or horizontally pointing into it.
   */
  private computeSolidWeakPower(x: number, y: number, z: number): number {
    let maxWeak = 0;

    // 1. Dust sitting directly on top `(x, y + 1, z)`
    if (y + 1 <= MAX_Y && this.world.getBlock(x, y + 1, z) === BlockId.REDSTONE_DUST) {
      const p = getSignalPower(this.world.getPower(x, y + 1, z));
      if (p > maxWeak) maxWeak = p;
    }

    // 2. Horizontally adjacent dust pointing INTO `(x, y, z)`
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      if (this.world.getBlock(nx, y, nz) === BlockId.REDSTONE_DUST) {
        const dMeta = this.world.getMeta(nx, y, nz);
        const dirFromDustIntoSolid = oppositeDirH(d);
        if (dustPointsInDir(dMeta, dirFromDustIntoSolid)) {
          const p = getSignalPower(this.world.getPower(nx, y, nz));
          if (p > maxWeak) maxWeak = p;
        }
      }
    }

    return maxWeak;
  }

  /**
   * Computes the non-dust direct power seeding a `REDSTONE_DUST` block at `(x, y, z)`.
   * Reads STRONG power from conductive solid blocks (NEVER weak power!) plus direct sources.
   */
  private computeDirectDustPower(x: number, y: number, z: number): number {
    let maxPower = 0;
    for (let d = 0; d < 6; d++) {
      const nx = x + DIR6_DX[d];
      const ny = y + DIR6_DY[d];
      const nz = z + DIR6_DZ[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const p = this.getPowerEmittedInDir(nx, ny, nz, oppositeDir6(d), true);
      if (p > maxPower) maxPower = p;
      if (maxPower >= 15) return 15;
    }
    return maxPower;
  }

  /**
   * Core power-emission query: returns signal `0..15` emitted by block `(sx, sy, sz)`
   * in direction `dirToReceiver`.
   * - When `forDust === true`: ignores dust-to-dust and reads ONLY STRONG power from solid blocks.
   * - When `forDust === false`: reads BOTH strong and weak power from solid blocks, plus pointing dust.
   */
  private getPowerEmittedInDir(
    sx: number,
    sy: number,
    sz: number,
    dirToReceiver: Dir6,
    forDust: boolean,
  ): number {
    if (sy < MIN_Y || sy > MAX_Y) return 0;

    let ext = this.getExternalDirectPower(sx, sy, sz, dirToReceiver);
    const id = this.world.getBlock(sx, sy, sz);
    const meta = this.world.getMeta(sx, sy, sz);

    let p = 0;
    switch (id) {
      case BlockId.REDSTONE_BLOCK:
        p = 15;
        break;

      case BlockId.REDSTONE_DUST:
        if (!forDust) {
          if (dirToReceiver === Dir6.DOWN) {
            p = getSignalPower(this.world.getPower(sx, sy, sz));
          } else if (dirToReceiver < 4 && dustPointsInDir(meta, dirToReceiver as unknown as DirH)) {
            p = getSignalPower(this.world.getPower(sx, sy, sz));
          }
        }
        break;

      case BlockId.REDSTONE_TORCH:
        if (isTorchLit(meta)) {
          // A lit torch powers all sides EXCEPT the block it is attached to
          if (getMountAttachDir6(getTorchMount(meta)) !== dirToReceiver) {
            p = 15;
          }
        }
        break;

      case BlockId.LEVER:
        p = isLeverOn(meta) ? 15 : 0;
        break;

      case BlockId.STONE_BUTTON:
      case BlockId.OAK_BUTTON:
        p = isButtonPressed(meta) ? 15 : 0;
        break;

      case BlockId.PRESSURE_PLATE:
      case BlockId.OAK_PRESSURE_PLATE:
      case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
      case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
        p = isPlatePressed(meta) ? (getSignalPower(this.world.getPower(sx, sy, sz)) || 15) : 0;
        break;

      case BlockId.DAYLIGHT_DETECTOR:
        p = getSignalPower(this.world.getPower(sx, sy, sz));
        break;

      case BlockId.TARGET: {
        const byte = this.world.getPower(sx, sy, sz);
        const solidPow = forDust ? getStrongPower(byte) : getEffectiveSolidPower(byte);
        const targetPow = this.activeTargets.get(posKey(sx, sy, sz))?.power ?? 0;
        p = targetPow > solidPow ? targetPow : solidPow;
        break;
      }

      case BlockId.TRAPPED_CHEST:
        p = this.openTrappedChests.has(posKey(sx, sy, sz)) ? 1 : 0;
        break;

      case BlockId.TRIPWIRE_HOOK:
        p = isTripwireHookPowered(meta) ? 15 : 0;
        break;

      case BlockId.DETECTOR_RAIL:
        p = isRailPowered(meta) ? 15 : 0;
        break;

      case BlockId.LECTERN:
        p = isLecternPulsing(meta) ? 15 : 0;
        break;

      case BlockId.SCULK_SENSOR:
        p = isSculkSensorActive(meta) ? getSignalPower(this.world.getPower(sx, sy, sz)) : 0;
        break;

      case BlockId.REPEATER:
        if (isRepeaterLit(meta) && (getRepeaterFacing(meta) as number) === dirToReceiver) {
          p = 15;
        }
        break;

      case BlockId.COMPARATOR:
        if (isComparatorLit(meta) && (getComparatorFacing(meta) as number) === dirToReceiver) {
          p = getSignalPower(this.world.getPower(sx, sy, sz));
        }
        break;

      case BlockId.OBSERVER:
        if (isObserverPulsing(meta) && getObserverOutputFace(meta) === dirToReceiver) {
          p = 15;
        }
        break;

      case BlockId.LIGHTNING_ROD:
        p = isLightningRodEnergized(meta) ? 15 : 0;
        break;

      default:
        if (isRedstoneConductor(id)) {
          const byte = this.world.getPower(sx, sy, sz);
          p = forDust ? getStrongPower(byte) : getEffectiveSolidPower(byte);
        }
        break;
    }

    return p > ext ? p : ext;
  }

  private getExternalDirectPower(sx: number, sy: number, sz: number, dirToReceiver: Dir6): number {
    let maxP = this.externalStrongOverrides.get(posKey(sx, sy, sz)) ?? 0;
    for (let i = 0; i < this.externalProviders.length; i++) {
      const prov = this.externalProviders[i];
      if (prov.getDirectPower) {
        const v = prov.getDirectPower(sx, sy, sz, dirToReceiver);
        if (v > maxP) maxP = v;
      }
    }
    return maxP > 15 ? 15 : maxP;
  }

  /**
   * Computes total activation power (`0..15`) received by a mechanism at `(x, y, z)`
   * from its 6 neighbors (optionally skipping `skipDir`, e.g. Piston front face).
   */
  private getReceivedMechanismPower(x: number, y: number, z: number, skipDir: Dir6 | -1 = -1): number {
    let maxP = 0;
    for (let d = 0; d < 6; d++) {
      if (d === skipDir) continue;
      const nx = x + DIR6_DX[d];
      const ny = y + DIR6_DY[d];
      const nz = z + DIR6_DZ[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const p = this.getPowerEmittedInDir(nx, ny, nz, oppositeDir6(d), false);
      if (p > maxP) maxP = p;
      if (maxP >= 15) return 15;
    }
    return maxP;
  }

  // =========================================================================
  // Component Evaluators & Scheduled Tick Execution
  // =========================================================================

  private evaluateReactiveBlock(x: number, y: number, z: number): void {
    const id = this.world.getBlock(x, y, z);
    switch (id) {
      case BlockId.REDSTONE_TORCH:
        this.evaluateTorch(x, y, z);
        break;
      case BlockId.REPEATER:
        this.evaluateRepeater(x, y, z);
        break;
      case BlockId.COMPARATOR:
        this.evaluateComparator(x, y, z);
        break;
      case BlockId.REDSTONE_LAMP:
      case BlockId.REDSTONE_LAMP_LIT:
        this.evaluateLamp(x, y, z, id);
        break;
      case BlockId.PISTON:
      case BlockId.STICKY_PISTON:
        this.evaluatePiston(x, y, z);
        break;
      case BlockId.IRON_DOOR:
      case BlockId.OAK_DOOR:
        this.evaluateDoor(x, y, z, id);
        break;
      case BlockId.IRON_TRAPDOOR:
      case BlockId.OAK_TRAPDOOR:
        this.evaluateTrapdoor(x, y, z, id);
        break;
      case BlockId.OAK_FENCE_GATE:
        this.evaluateFenceGate(x, y, z);
        break;
      case BlockId.NOTE_BLOCK:
        this.evaluateNoteBlock(x, y, z);
        break;
      case BlockId.HOPPER:
        this.evaluateHopper(x, y, z);
        break;
      case BlockId.TNT:
        this.evaluateTnt(x, y, z);
        break;
      case BlockId.DISPENSER:
      case BlockId.DROPPER:
        this.evaluateDispenserOrDropper(x, y, z, id);
        break;
      case BlockId.POWERED_RAIL:
      case BlockId.ACTIVATOR_RAIL:
        this.evaluatePowerableRailTrack(x, y, z, id);
        break;
      default:
        break;
    }
  }

  // --- Redstone Torch ---

  private isTorchAttachedPowered(x: number, y: number, z: number, meta: number): boolean {
    const [ax, ay, az] = this.getAttachedPos(x, y, z, getTorchMount(meta));
    if (ay < MIN_Y || ay > MAX_Y) return false;
    const aid = this.world.getBlock(ax, ay, az);
    if (aid === BlockId.REDSTONE_BLOCK) return true;
    if (isRedstoneConductor(aid)) {
      return getEffectiveSolidPower(this.world.getPower(ax, ay, az)) > 0;
    }
    return this.isExternalPowerSource(ax, ay, az);
  }

  private evaluateTorch(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const curLit = isTorchLit(meta);
    const curTick = this.scheduler.getCurrentTick();
    const burnoutUntil = this.torchBurnoutUntil.get(posKey(x, y, z)) ?? 0;

    if (burnoutUntil > curTick) {
      // Remain OFF while burned out
      return;
    }

    const shouldBeLit = !this.isTorchAttachedPowered(x, y, z, meta);
    if (shouldBeLit !== curLit) {
      this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, BlockId.REDSTONE_TORCH, PRIORITY_NORMAL, 'torch');
    }
  }

  private executeTorchTick(x: number, y: number, z: number, currentTick: number, isRecovery: boolean): void {
    if (this.world.getBlock(x, y, z) !== BlockId.REDSTONE_TORCH) return;
    const meta = this.world.getMeta(x, y, z);
    const key = posKey(x, y, z);

    if (isRecovery) {
      const until = this.torchBurnoutUntil.get(key) ?? 0;
      if (until > currentTick) return;
      this.torchBurnoutUntil.delete(key);
      this.torchToggleHistory.delete(key);
    } else {
      const until = this.torchBurnoutUntil.get(key) ?? 0;
      if (until > currentTick) return;
    }

    const curLit = isTorchLit(meta);
    const shouldBeLit = !this.isTorchAttachedPowered(x, y, z, meta);
    if (shouldBeLit === curLit) return;

    // Burnout check on toggle: > 8 toggles within a rolling 60-game-tick window
    if (!isRecovery) {
      let history = this.torchToggleHistory.get(key);
      if (!history) {
        history = [];
        this.torchToggleHistory.set(key, history);
      }
      const cutoff = currentTick - TORCH_BURNOUT_WINDOW_TICKS;
      while (history.length > 0 && history[0] < cutoff) {
        history.shift();
      }
      history.push(currentTick);

      if (history.length > TORCH_BURNOUT_MAX_TOGGLES) {
        // Trigger temporary 60-tick burnout: force OFF, emit smoke + hiss, schedule clean recovery
        this.torchBurnoutUntil.set(key, currentTick + TORCH_BURNOUT_COOLDOWN_TICKS);
        history.length = 0;

        if (curLit) {
          worldSetMeta(this.world, x, y, z, setTorchLit(meta, false));
          worldSetPower(this.world, x, y, z, 0);
          this.notifyObserversOfChange(x, y, z, 'torch_burnout');
          this.enqueueCascade([[x, y, z], [x, y + 1, z]]);
        }
        this.sound?.playTorchBurnout();
        this.callbacks.onBurnoutSmoke?.([x + 0.5, y + 0.75, z + 0.5]);
        this.scheduleDeduped(
          x,
          y,
          z,
          TORCH_BURNOUT_COOLDOWN_TICKS,
          BlockId.REDSTONE_TORCH,
          PRIORITY_NORMAL,
          'torch_recover',
        );
        return;
      }
    }

    // Normal state flip
    worldSetMeta(this.world, x, y, z, setTorchLit(meta, shouldBeLit));
    worldSetPower(this.world, x, y, z, shouldBeLit ? 15 : 0);
    this.notifyObserversOfChange(x, y, z, shouldBeLit ? 'torch_on' : 'torch_off');
    this.enqueueCascade([[x, y, z], [x, y + 1, z]]);
  }

  // --- Repeater ---

  private isSideDiodePowering(x: number, y: number, z: number, dirIntoTarget: DirH): boolean {
    const id = this.world.getBlock(x, y, z);
    if (id === BlockId.REPEATER) {
      const m = this.world.getMeta(x, y, z);
      return isRepeaterLit(m) && getRepeaterFacing(m) === dirIntoTarget;
    }
    if (id === BlockId.COMPARATOR) {
      const m = this.world.getMeta(x, y, z);
      return (
        isComparatorLit(m) &&
        getComparatorFacing(m) === dirIntoTarget &&
        getSignalPower(this.world.getPower(x, y, z)) > 0
      );
    }
    return false;
  }

  private computeRepeaterLocked(x: number, y: number, z: number, facing: DirH): boolean {
    const left = leftDirH(facing);
    const right = rightDirH(facing);
    return (
      this.isSideDiodePowering(x + DIR4_DX[left], y, z + DIR4_DZ[left], right) ||
      this.isSideDiodePowering(x + DIR4_DX[right], y, z + DIR4_DZ[right], left)
    );
  }

  private getRepeaterRearPower(x: number, y: number, z: number, facing: DirH): number {
    const back = oppositeDirH(facing);
    return this.getPowerEmittedInDir(
      x + DIR4_DX[back],
      y,
      z + DIR4_DZ[back],
      facing as unknown as Dir6,
      false,
    );
  }

  private isFrontDiode(x: number, y: number, z: number, facing: DirH): boolean {
    const fid = this.world.getBlock(x + DIR4_DX[facing], y, z + DIR4_DZ[facing]);
    return fid === BlockId.REPEATER || fid === BlockId.COMPARATOR;
  }

  private evaluateRepeater(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const facing = getRepeaterFacing(meta);
    const wasLocked = isRepeaterLocked(meta);
    const isLockedNow = this.computeRepeaterLocked(x, y, z, facing);

    if (isLockedNow !== wasLocked) {
      const nextMeta = packRepeaterMeta(
        facing,
        getRepeaterDelayIdx(meta),
        isRepeaterLit(meta),
        isLockedNow,
      );
      worldSetMeta(this.world, x, y, z, nextMeta);
      this.notifyObserversOfChange(x, y, z, isLockedNow ? 'repeater_lock' : 'repeater_unlock');
    }

    // Locked repeaters freeze output completely until side power drops
    if (isLockedNow) return;

    const curLit = isRepeaterLit(meta);
    const shouldBeLit = this.getRepeaterRearPower(x, y, z, facing) > 0;
    if (shouldBeLit !== curLit) {
      const delay = getRepeaterDelayTicks(meta);
      const priority = this.isFrontDiode(x, y, z, facing)
        ? PRIORITY_DIODE_INTO_DIODE
        : shouldBeLit
          ? PRIORITY_DIODE_ON
          : PRIORITY_DIODE_OFF;
      this.scheduleDeduped(x, y, z, delay, BlockId.REPEATER, priority, 'repeater');
    }
  }

  private executeRepeaterTick(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.REPEATER) return;
    const meta = this.world.getMeta(x, y, z);
    const facing = getRepeaterFacing(meta);

    if (this.computeRepeaterLocked(x, y, z, facing)) {
      if (!isRepeaterLocked(meta)) {
        worldSetMeta(
          this.world,
          x,
          y,
          z,
          packRepeaterMeta(facing, getRepeaterDelayIdx(meta), isRepeaterLit(meta), true),
        );
      }
      return;
    }

    const curLit = isRepeaterLit(meta);
    const rearPowered = this.getRepeaterRearPower(x, y, z, facing) > 0;
    const delay = getRepeaterDelayTicks(meta);
    const frontPos: Vec3 = [x + DIR4_DX[facing], y, z + DIR4_DZ[facing]];

    if (curLit) {
      if (!rearPowered) {
        const nextMeta = packRepeaterMeta(facing, getRepeaterDelayIdx(meta), false, false);
        worldSetMeta(this.world, x, y, z, nextMeta);
        worldSetPower(this.world, x, y, z, 0);
        this.notifyObserversOfChange(x, y, z, 'repeater_off');
        this.enqueueCascade([[x, y, z], frontPos]);
      }
    } else {
      // Classic pulse preservation: once scheduled to turn ON, always emit a pulse of length `delay`
      const nextMeta = packRepeaterMeta(facing, getRepeaterDelayIdx(meta), true, false);
      worldSetMeta(this.world, x, y, z, nextMeta);
      worldSetPower(this.world, x, y, z, 15);
      this.notifyObserversOfChange(x, y, z, 'repeater_on');
      this.enqueueCascade([[x, y, z], frontPos]);

      if (!rearPowered) {
        const priority = this.isFrontDiode(x, y, z, facing)
          ? PRIORITY_DIODE_INTO_DIODE
          : PRIORITY_DIODE_OFF;
        this.scheduleDeduped(x, y, z, delay, BlockId.REPEATER, priority, 'repeater');
      }
    }
  }

  // --- Comparator ---

  private getComparatorSidePower(x: number, y: number, z: number, dirIntoComp: DirH): number {
    const id = this.world.getBlock(x, y, z);
    switch (id) {
      case BlockId.REDSTONE_DUST:
        return getSignalPower(this.world.getPower(x, y, z));
      case BlockId.REDSTONE_BLOCK:
        return 15;
      case BlockId.REPEATER: {
        const m = this.world.getMeta(x, y, z);
        return isRepeaterLit(m) && getRepeaterFacing(m) === dirIntoComp ? 15 : 0;
      }
      case BlockId.COMPARATOR: {
        const m = this.world.getMeta(x, y, z);
        return isComparatorLit(m) && getComparatorFacing(m) === dirIntoComp
          ? getSignalPower(this.world.getPower(x, y, z))
          : 0;
      }
      default:
        return 0;
    }
  }

  private computeComparatorOutput(x: number, y: number, z: number, meta: number): number {
    const facing = getComparatorFacing(meta);
    const back = oppositeDirH(facing);
    const bx1 = x + DIR4_DX[back];
    const bz1 = z + DIR4_DZ[back];
    const backId1 = this.world.getBlock(bx1, y, bz1);

    // 1. Rear signal (direct redstone, direct comparator-readable block, or container behind 1 conductive solid block)
    let rear = this.getPowerEmittedInDir(bx1, y, bz1, facing as unknown as Dir6, false);
    if (backId1 === BlockId.SCULK_SENSOR) {
      // Authentic MC 1.17: Comparator reading a Sculk Sensor directly outputs its vibration frequency (1..15)
      rear = this.getContainerSignal(bx1, y, bz1);
    } else if (this.isComparatorReadable(backId1)) {
      const c1 = this.getContainerSignal(bx1, y, bz1);
      if (c1 > rear) rear = c1;
    } else if (rear < 15 && isRedstoneConductor(backId1)) {
      const bx2 = bx1 + DIR4_DX[back];
      const bz2 = bz1 + DIR4_DZ[back];
      const backId2 = this.world.getBlock(bx2, y, bz2);
      if (this.isComparatorReadable(backId2)) {
        const c2 = this.getContainerSignal(bx2, y, bz2);
        if (c2 > rear) rear = c2;
      }
    }

    // 2. Side signal (max of left/right dust, repeater, comparator, or redstone block)
    const left = leftDirH(facing);
    const right = rightDirH(facing);
    const sideL = this.getComparatorSidePower(x + DIR4_DX[left], y, z + DIR4_DZ[left], right);
    const sideR = this.getComparatorSidePower(x + DIR4_DX[right], y, z + DIR4_DZ[right], left);
    const side = sideL > sideR ? sideL : sideR;

    // 3. Compare vs Subtract output
    if (isComparatorSubtract(meta)) {
      return rear > side ? rear - side : 0;
    }
    return rear >= side ? rear : 0;
  }

  private evaluateComparator(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const facing = getComparatorFacing(meta);
    const curOut = isComparatorLit(meta) ? getSignalPower(this.world.getPower(x, y, z)) : 0;
    const targetOut = this.computeComparatorOutput(x, y, z, meta);

    if (targetOut !== curOut) {
      const priority = this.isFrontDiode(x, y, z, facing)
        ? PRIORITY_DIODE_INTO_DIODE
        : targetOut === 0
          ? PRIORITY_DIODE_OFF
          : PRIORITY_DIODE_ON;
      this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, BlockId.COMPARATOR, priority, 'comparator');
    }
  }

  private executeComparatorTick(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.COMPARATOR) return;
    const meta = this.world.getMeta(x, y, z);
    const facing = getComparatorFacing(meta);
    const curOut = isComparatorLit(meta) ? getSignalPower(this.world.getPower(x, y, z)) : 0;
    const targetOut = this.computeComparatorOutput(x, y, z, meta);

    if (targetOut === curOut) return;

    const nextMeta = packComparatorMeta(facing, isComparatorSubtract(meta), targetOut > 0);
    worldSetMeta(this.world, x, y, z, nextMeta);
    worldSetPower(this.world, x, y, z, targetOut);
    this.notifyObserversOfChange(x, y, z, 'comparator_out');
    this.enqueueCascade([
      [x, y, z],
      [x + DIR4_DX[facing], y, z + DIR4_DZ[facing]],
    ]);
  }

  private notifyComparatorsOfContainer(cx: number, cy: number, cz: number): void {
    for (let d = 0; d < 4; d++) {
      // Directly adjacent Comparator
      const x1 = cx + DIR4_DX[d];
      const z1 = cz + DIR4_DZ[d];
      const id1 = this.world.getBlock(x1, cy, z1);
      if (id1 === BlockId.COMPARATOR) {
        this.evaluateComparator(x1, cy, z1);
      } else if (isRedstoneConductor(id1)) {
        // Comparator reading through 1 conductive solid block
        const x2 = x1 + DIR4_DX[d];
        const z2 = z1 + DIR4_DZ[d];
        if (this.world.getBlock(x2, cy, z2) === BlockId.COMPARATOR) {
          this.evaluateComparator(x2, cy, z2);
        }
      }
    }
  }

  // --- Observer ---

  private notifyObserversOfChange(x: number, y: number, z: number, _reason: string): void {
    for (let d = 0; d < 6; d++) {
      const ox = x + DIR6_DX[d];
      const oy = y + DIR6_DY[d];
      const oz = z + DIR6_DZ[d];
      if (oy < MIN_Y || oy > MAX_Y) continue;
      if (this.world.getBlock(ox, oy, oz) !== BlockId.OBSERVER) continue;

      const oMeta = this.world.getMeta(ox, oy, oz);
      // Observer triggers iff its front detection face points at `(x, y, z)`
      if (getObserverDetectFace(oMeta) === oppositeDir6(d)) {
        if (!isObserverPulsing(oMeta)) {
          this.scheduleDeduped(ox, oy, oz, REDSTONE_TICK_GT, BlockId.OBSERVER, PRIORITY_NORMAL, 'observer_on');
        }
      }
    }
  }

  private executeObserverOn(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.OBSERVER) return;
    const meta = this.world.getMeta(x, y, z);
    if (isObserverPulsing(meta)) return;

    worldSetMeta(this.world, x, y, z, setObserverPulsing(meta, true));
    worldSetPower(this.world, x, y, z, 15);
    this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, BlockId.OBSERVER, PRIORITY_NORMAL, 'observer_off');
    this.notifyObserversOfChange(x, y, z, 'observer_pulse_on');

    const out = getObserverOutputFace(meta);
    this.enqueueCascade([
      [x, y, z],
      [x + DIR6_DX[out], y + DIR6_DY[out], z + DIR6_DZ[out]],
    ]);
  }

  private executeObserverOff(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.OBSERVER) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isObserverPulsing(meta)) return;

    worldSetMeta(this.world, x, y, z, setObserverPulsing(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.notifyObserversOfChange(x, y, z, 'observer_pulse_off');

    const out = getObserverOutputFace(meta);
    this.enqueueCascade([
      [x, y, z],
      [x + DIR6_DX[out], y + DIR6_DY[out], z + DIR6_DZ[out]],
    ]);
  }

  // --- Redstone Lamp ---

  private evaluateLamp(x: number, y: number, z: number, currentId: BlockId): void {
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    if (powered) {
      if (currentId === BlockId.REDSTONE_LAMP) {
        const curPowByte = this.world.getPower(x, y, z);
        worldSetBlock(this.world, x, y, z, BlockId.REDSTONE_LAMP_LIT, 0);
        // Preserve conductive solid strong/weak power byte across ID swap
        worldSetPower(this.world, x, y, z, curPowByte);
        this.notifyObserversOfChange(x, y, z, 'lamp_on');
      }
    } else if (currentId === BlockId.REDSTONE_LAMP_LIT) {
      this.scheduleDeduped(
        x,
        y,
        z,
        LAMP_OFF_DELAY_TICKS,
        BlockId.REDSTONE_LAMP_LIT,
        PRIORITY_LAMP_OFF,
        'lamp_off',
      );
    }
  }

  private executeLampOff(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.REDSTONE_LAMP_LIT) return;
    if (this.getReceivedMechanismPower(x, y, z) > 0) return;

    const curPowByte = this.world.getPower(x, y, z);
    worldSetBlock(this.world, x, y, z, BlockId.REDSTONE_LAMP, 0);
    worldSetPower(this.world, x, y, z, curPowByte);
    this.notifyObserversOfChange(x, y, z, 'lamp_off');
  }

  // --- Pistons & Sticky Pistons ---

  private evaluatePiston(x: number, y: number, z: number): void {
    const id = this.world.getBlock(x, y, z);
    if (id !== BlockId.PISTON && id !== BlockId.STICKY_PISTON) return;
    const meta = this.world.getMeta(x, y, z);
    const facing = getPistonFacing(meta);
    const extended = isPistonExtended(meta);
    // Piston checks all 5 faces EXCEPT its own front pushing face (prevents self-locking on Redstone Block)
    const powered = this.getReceivedMechanismPower(x, y, z, facing) > 0;

    const curTick = this.scheduler.getCurrentTick();
    if (powered && !extended) {
      const res = this.pistons.tryExtend(x, y, z, curTick);
      if (res.deferred) {
        this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, id, PRIORITY_NORMAL, 'piston_eval');
      } else if (res.moved) {
        this.handlePistonMoveAftermath(res.affectedPositions, res.movedObservers, res.poppedBlocks);
      }
    } else if (!powered && extended) {
      const res = this.pistons.tryRetract(x, y, z, curTick);
      if (res.deferred) {
        this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, id, PRIORITY_NORMAL, 'piston_eval');
      } else if (res.moved) {
        this.handlePistonMoveAftermath(res.affectedPositions, res.movedObservers, res.poppedBlocks);
      }
    }
  }

  private handlePistonMoveAftermath(
    affectedPositions: readonly Vec3[],
    movedObservers: readonly Vec3[],
    poppedBlocks?: readonly PoppedBreakableBlock[],
  ): void {
    const extraDirty: Vec3[] = [];
    if (poppedBlocks && poppedBlocks.length > 0) {
      for (let i = 0; i < poppedBlocks.length; i++) {
        const popped = poppedBlocks[i];
        this.cleanupPoppedBreakableBlock(
          popped.pos[0],
          popped.pos[1],
          popped.pos[2],
          popped.blockId,
          popped.meta,
          extraDirty,
        );
      }
    }

    for (let i = 0; i < affectedPositions.length; i++) {
      const [ax, ay, az] = affectedPositions[i];
      this.notifyObserversOfChange(ax, ay, az, 'piston_move');
    }
    // Moved Observers emit a 1-RT arrival pulse (enables flying machines!)
    for (let i = 0; i < movedObservers.length; i++) {
      const [ox, oy, oz] = movedObservers[i];
      if (this.world.getBlock(ox, oy, oz) === BlockId.OBSERVER) {
        this.scheduleDeduped(ox, oy, oz, REDSTONE_TICK_GT, BlockId.OBSERVER, PRIORITY_NORMAL, 'observer_on');
      }
    }
    this.enqueueCascade(affectedPositions);
    if (extraDirty.length > 0) {
      this.enqueueCascade(extraDirty);
    }
  }

  /**
   * Cleans up Redstone runtime tracking & neighbor links (Tripwire hooks, Rails, Pressure Plates,
   * Torches, Levers, Buttons, Repeaters, Comparators) for breakable blocks popped by a Piston move.
   */
  private cleanupPoppedBreakableBlock(
    bx: number,
    by: number,
    bz: number,
    prevBlockId: BlockId,
    prevMeta: number,
    dirty: Vec3[],
  ): void {
    const key = posKey(bx, by, bz);

    if (prevBlockId === BlockId.REDSTONE_TORCH) {
      this.torchToggleHistory.delete(key);
      this.torchBurnoutUntil.delete(key);
      dirty.push([bx, by + 1, bz]);
    } else if (prevBlockId === BlockId.LEVER) {
      dirty.push(this.getAttachedPos(bx, by, bz, getLeverMount(prevMeta)));
    } else if (prevBlockId === BlockId.STONE_BUTTON || prevBlockId === BlockId.OAK_BUTTON) {
      dirty.push(this.getAttachedPos(bx, by, bz, getButtonMount(prevMeta)));
    } else if (isPressurePlateBlock(prevBlockId)) {
      this.activePlates.delete(key);
      this.playerStandingPlates.delete(key);
      this.trackedItemPlates.delete(key);
      dirty.push([bx, by - 1, bz]);
    } else if (prevBlockId === BlockId.REPEATER) {
      const f = getRepeaterFacing(prevMeta);
      dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
    } else if (prevBlockId === BlockId.COMPARATOR) {
      const f = getComparatorFacing(prevMeta);
      dirty.push([bx + DIR4_DX[f], by, bz + DIR4_DZ[f]]);
    } else if (prevBlockId === BlockId.TRIPWIRE_HOOK) {
      this.activeTripwireHooks.delete(key);
      const opp = oppositeDirH(getTripwireHookFacing(prevMeta));
      dirty.push([bx + DIR4_DX[opp], by, bz + DIR4_DZ[opp]]);
      this.revalidateTripwireAfterHookBroken(bx, by, bz, getTripwireHookFacing(prevMeta), dirty);
    } else if (prevBlockId === BlockId.TRIPWIRE) {
      this.trackedTripwires.delete(key);
      this.revalidateTripwireAroundWire(bx, by, bz, dirty);
    } else if (isRailBlock(prevBlockId)) {
      if (prevBlockId === BlockId.DETECTOR_RAIL) {
        this.trackedDetectorRails.delete(key);
        this.activeDetectorRails.delete(key);
        this.playerStandingDetectorRails.delete(key);
        dirty.push([bx, by - 1, bz]);
      }
      this.updateNeighborRailsAfterChange(bx, by, bz, dirty);
    }
  }

  // --- Doors & Iron Trapdoor ---

  private evaluateDoor(x: number, y: number, z: number, doorId: BlockId): void {
    const meta = this.world.getMeta(x, y, z);
    const lowerY = isDoorUpper(meta) ? y - 1 : y;
    if (lowerY < MIN_Y || this.world.getBlock(x, lowerY, z) !== doorId) return;

    const upperY = lowerY + 1;
    const hasUpper = upperY <= MAX_Y && this.world.getBlock(x, upperY, z) === doorId;

    const poweredLower = this.getReceivedMechanismPower(x, lowerY, z, Dir6.UP) > 0;
    const poweredUpper = hasUpper
      ? this.getReceivedMechanismPower(x, upperY, z, Dir6.DOWN) > 0
      : false;
    const powered = poweredLower || poweredUpper;

    const lowerMeta = this.world.getMeta(x, lowerY, z);
    const prevPowered = getSignalPower(this.world.getPower(x, lowerY, z)) > 0;

    if (doorId === BlockId.IRON_DOOR) {
      if (powered !== isDoorOpen(lowerMeta) || powered !== prevPowered) {
        this.setDoorOpenState(x, lowerY, z, doorId, powered, powered);
      }
    } else {
      // Oak Door: updates open state whenever Redstone power transitions, preserving manual right-click
      if (powered !== prevPowered) {
        this.setDoorOpenState(x, lowerY, z, doorId, powered, powered);
      }
    }
  }

  private setDoorOpenState(
    x: number,
    lowerY: number,
    z: number,
    doorId: BlockId,
    open: boolean,
    powered: boolean,
  ): void {
    const lowerMeta = this.world.getMeta(x, lowerY, z);
    const prevOpen = isDoorOpen(lowerMeta);
    const powVal = powered ? 15 : 0;

    worldSetMeta(this.world, x, lowerY, z, setDoorOpen(lowerMeta, open));
    worldSetPower(this.world, x, lowerY, z, powVal);

    const upperY = lowerY + 1;
    if (upperY <= MAX_Y && this.world.getBlock(x, upperY, z) === doorId) {
      const upperMeta = this.world.getMeta(x, upperY, z);
      const facing = getDoorFacing(lowerMeta);
      const syncedUpper = (facing & 0x03) | (open ? 0x04 : 0) | 0x08;
      if (upperMeta !== syncedUpper) {
        worldSetMeta(this.world, x, upperY, z, syncedUpper);
      }
      worldSetPower(this.world, x, upperY, z, powVal);
      if (prevOpen !== open) {
        this.notifyObserversOfChange(x, upperY, z, open ? 'door_open' : 'door_close');
      }
    }

    if (prevOpen !== open) {
      this.sound?.playDoor(doorId === BlockId.IRON_DOOR, open);
      this.notifyObserversOfChange(x, lowerY, z, open ? 'door_open' : 'door_close');
    }
  }

  private evaluateTrapdoor(x: number, y: number, z: number, trapdoorId: BlockId): void {
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const curOpen = isTrapdoorOpen(meta);
    const prevPowered = getSignalPower(this.world.getPower(x, y, z)) > 0;

    if (trapdoorId === BlockId.IRON_TRAPDOOR) {
      if (powered !== curOpen || powered !== prevPowered) {
        worldSetMeta(this.world, x, y, z, setTrapdoorOpen(meta, powered));
        worldSetPower(this.world, x, y, z, powered ? 15 : 0);
        if (powered !== curOpen) {
          this.sound?.playDoor(true, powered);
          this.notifyObserversOfChange(x, y, z, powered ? 'trapdoor_open' : 'trapdoor_close');
        }
      }
    } else {
      // Oak Trapdoor: preserves manual RMB state until Redstone power transitions
      if (powered !== prevPowered) {
        worldSetPower(this.world, x, y, z, powered ? 15 : 0);
        if (powered !== curOpen) {
          worldSetMeta(this.world, x, y, z, setTrapdoorOpen(meta, powered));
          this.sound?.playDoor(false, powered);
          this.notifyObserversOfChange(x, y, z, powered ? 'trapdoor_open' : 'trapdoor_close');
        }
      }
    }
  }

  private evaluateFenceGate(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const curOpen = isFenceGateOpen(meta);
    const prevPowered = getSignalPower(this.world.getPower(x, y, z)) > 0;

    if (powered !== prevPowered) {
      worldSetPower(this.world, x, y, z, powered ? 15 : 0);
      if (powered !== curOpen) {
        worldSetMeta(this.world, x, y, z, setFenceGateOpen(meta, powered));
        this.sound?.playDoor(false, powered);
        this.notifyObserversOfChange(x, y, z, powered ? 'fence_gate_open' : 'fence_gate_close');
      }
    }
  }

  // --- TNT ---

  private evaluateTnt(x: number, y: number, z: number): void {
    if (this.getReceivedMechanismPower(x, y, z) <= 0) return;

    worldSetBlock(this.world, x, y, z, BlockId.AIR, 0);
    worldSetPower(this.world, x, y, z, 0);
    this.notifyObserversOfChange(x, y, z, 'tnt_ignite');
    this.enqueueCascade([[x, y, z]]);
    this.callbacks.onIgniteTnt?.(x, y, z);
  }

  // --- Dispenser & Dropper ---

  private evaluateDispenserOrDropper(
    x: number,
    y: number,
    z: number,
    blockId: BlockId.DISPENSER | BlockId.DROPPER,
  ): void {
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const prevPowered = isDispenserPowered(meta);

    if (powered && !prevPowered) {
      worldSetMeta(this.world, x, y, z, setDispenserPowered(meta, true));
      this.fireDispenserOrDropper(x, y, z, blockId, getDispenserFacing(meta));
      this.notifyObserversOfChange(x, y, z, blockId === BlockId.DISPENSER ? 'dispenser_fire' : 'dropper_fire');
    } else if (!powered && prevPowered) {
      worldSetMeta(this.world, x, y, z, setDispenserPowered(meta, false));
    }
  }

  private fireDispenserOrDropper(
    x: number,
    y: number,
    z: number,
    blockId: BlockId.DISPENSER | BlockId.DROPPER,
    dir6: Dir6,
  ): void {
    const slots = this.ensureContainerEntity(x, y, z, blockId);
    const nonEmpty: number[] = [];
    for (let i = 0; i < DISPENSER_SLOT_COUNT && i < slots.length; i++) {
      const s = slots[i];
      if (s && s.blockId !== BlockId.AIR && s.count > 0) {
        nonEmpty.push(i);
      }
    }

    if (nonEmpty.length === 0) {
      this.sound?.playClick(false);
      return;
    }

    const slotIdx = nonEmpty[Math.floor(Math.random() * nonEmpty.length)];
    const chosen = slots[slotIdx];
    const itemId = chosen.blockId as BlockId;
    const kind = blockId === BlockId.DISPENSER ? 'dispenser' : 'dropper';

    // Dropper pushes 1 item directly into a facing container (if present) instead of dropping in world
    if (blockId === BlockId.DROPPER) {
      const tx = x + DIR6_DX[dir6];
      const ty = y + DIR6_DY[dir6];
      const tz = z + DIR6_DZ[dir6];
      if (ty >= MIN_Y && ty <= MAX_Y) {
        const targetId = this.world.getBlock(tx, ty, tz);
        if (isContainerBlock(targetId)) {
          const targetSlots = this.ensureContainerEntity(tx, ty, tz, targetId);
          if (this.insertOneItemIntoContainer(targetId, targetSlots, itemId, dir6)) {
            chosen.count -= 1;
            if (chosen.count <= 0) {
              chosen.blockId = BlockId.AIR;
              chosen.count = 0;
            }
            const srcBe = this.world.getBlockEntity(x, y, z);
            if (srcBe) this.world.setBlockEntity(x, y, z, srcBe);
            const dstBe = this.world.getBlockEntity(tx, ty, tz);
            if (dstBe) this.world.setBlockEntity(tx, ty, tz, dstBe);

            this.notifyComparatorsOfContainer(x, y, z);
            this.notifyComparatorsOfContainer(tx, ty, tz);
            this.emitContainerUpdated(x, y, z, blockId, slots);
            this.emitContainerUpdated(tx, ty, tz, targetId, targetSlots);
            this.sound?.playClick(true);
          } else {
            // Facing container is full: fail cleanly without spilling into world
            this.sound?.playClick(false);
          }
          return;
        }
      }
    }

    // Dispenser fires or Dropper drops into open space via callback
    const result = this.callbacks.onDispenserFire?.(x, y, z, dir6, kind, slotIdx, itemId);
    if (!result?.keepItem) {
      if (result?.replacementItemId !== undefined && chosen.count === 1) {
        chosen.blockId = result.replacementItemId;
        chosen.count = 1;
      } else {
        chosen.count -= 1;
        if (chosen.count <= 0) {
          chosen.blockId = BlockId.AIR;
          chosen.count = 0;
        }
        if (result?.replacementItemId !== undefined) {
          this.insertOneItemIntoContainer(blockId, slots, result.replacementItemId, Dir6.DOWN);
        }
      }
    }

    const srcBe = this.world.getBlockEntity(x, y, z);
    if (srcBe) this.world.setBlockEntity(x, y, z, srcBe);
    this.notifyComparatorsOfContainer(x, y, z);
    this.emitContainerUpdated(x, y, z, blockId, slots);
    this.sound?.playClick(true);
  }

  // --- Powered & Activator Rail 8-Block Track Power Propagation ---

  private evaluatePowerableRailTrack(
    startX: number,
    startY: number,
    startZ: number,
    railId: BlockId.POWERED_RAIL | BlockId.ACTIVATOR_RAIL,
  ): void {
    // 1. Collect contiguous aligned same-type rail track (capped at 64 rails)
    const track = new Map<string, Vec3>();
    const queue: Vec3[] = [[startX, startY, startZ]];
    track.set(posKey(startX, startY, startZ), [startX, startY, startZ]);

    let head = 0;
    while (head < queue.length && track.size < 64) {
      const [cx, cy, cz] = queue[head++];
      const cShape = getRailShape(railId, this.world.getMeta(cx, cy, cz));
      const isEW = cShape === 1 || cShape === 2 || cShape === 3;
      const dirs: readonly DirH[] = isEW ? [DirH.EAST, DirH.WEST] : [DirH.NORTH, DirH.SOUTH];

      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        const nx = cx + DIR4_DX[d];
        const nz = cz + DIR4_DZ[d];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < MIN_Y || ny > MAX_Y) continue;
          if (this.world.getBlock(nx, ny, nz) !== railId) continue;
          const nShape = getRailShape(railId, this.world.getMeta(nx, ny, nz));
          const nIsEW = nShape === 1 || nShape === 2 || nShape === 3;
          if (nIsEW !== isEW) continue;
          const nk = posKey(nx, ny, nz);
          if (!track.has(nk)) {
            track.set(nk, [nx, ny, nz]);
            queue.push([nx, ny, nz]);
          }
          break;
        }
      }
    }

    // 2. Multi-source BFS of distance <= RAIL_MAX_POWER_PROPAGATION (8) from directly-powered rails
    const distMap = new Map<string, number>();
    const bfs: Array<{ pos: Vec3; dist: number }> = [];

    for (const [k, pos] of track) {
      const [rx, ry, rz] = pos;
      if (this.getReceivedMechanismPower(rx, ry, rz) > 0) {
        distMap.set(k, 0);
        bfs.push({ pos, dist: 0 });
      }
    }

    let bHead = 0;
    while (bHead < bfs.length) {
      const cur = bfs[bHead++];
      if (cur.dist >= RAIL_MAX_POWER_PROPAGATION) continue;
      const [cx, cy, cz] = cur.pos;
      const cShape = getRailShape(railId, this.world.getMeta(cx, cy, cz));
      const isEW = cShape === 1 || cShape === 2 || cShape === 3;
      const dirs: readonly DirH[] = isEW ? [DirH.EAST, DirH.WEST] : [DirH.NORTH, DirH.SOUTH];

      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        const nx = cx + DIR4_DX[d];
        const nz = cz + DIR4_DZ[d];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          const nk = posKey(nx, ny, nz);
          if (!track.has(nk)) continue;
          if ((distMap.get(nk) ?? 999) > cur.dist + 1) {
            distMap.set(nk, cur.dist + 1);
            bfs.push({ pos: [nx, ny, nz], dist: cur.dist + 1 });
          }
        }
      }
    }

    // 3. Apply powered state to every rail in the connected line
    for (const [k, [rx, ry, rz]] of track) {
      const shouldPower = distMap.has(k);
      const prevMeta = this.world.getMeta(rx, ry, rz);
      const wasPowered = isRailPowered(prevMeta);
      if (shouldPower !== wasPowered) {
        worldSetMeta(this.world, rx, ry, rz, setRailPowered(prevMeta, shouldPower));
        worldSetPower(this.world, rx, ry, rz, shouldPower ? 15 : 0);
        this.notifyObserversOfChange(rx, ry, rz, shouldPower ? 'rail_power_on' : 'rail_power_off');
      }
    }
  }

  // --- Note Block ---

  private evaluateNoteBlock(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const prevPowered = isNotePrevPowered(meta);

    if (powered && !prevPowered) {
      const pitch = getNotePitch(meta);
      worldSetMeta(this.world, x, y, z, packNoteMeta(pitch, true));
      this.triggerNoteBlockSound(x, y, z, pitch);
      this.notifyObserversOfChange(x, y, z, 'note_trigger');
    } else if (!powered && prevPowered) {
      const pitch = getNotePitch(meta);
      worldSetMeta(this.world, x, y, z, packNoteMeta(pitch, false));
      this.notifyObserversOfChange(x, y, z, 'note_unpower');
    }
  }

  private triggerNoteBlockSound(x: number, y: number, z: number, pitch: number): void {
    // Opaque full block directly above mutes Note Block (authentic Minecraft rule)
    if (y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z))) {
      return;
    }
    const belowId = y - 1 >= MIN_Y ? this.world.getBlock(x, y - 1, z) : BlockId.AIR;
    const instrument = resolveNoteInstrument(belowId);
    this.sound?.playNote(pitch, instrument);
    this.callbacks.onNoteParticle?.([x + 0.5, y + 1.15, z + 0.5], pitch);
  }

  // --- Hopper & Full MC 1.17 Container Transfer Routing ---

  private evaluateHopper(x: number, y: number, z: number): void {
    this.activeHoppers.add(posKey(x, y, z));
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const wasLocked = isHopperLocked(meta);

    if (powered !== wasLocked) {
      worldSetMeta(this.world, x, y, z, setHopperLocked(meta, powered));
      worldSetPower(this.world, x, y, z, powered ? 15 : 0);
      this.notifyObserversOfChange(x, y, z, powered ? 'hopper_lock' : 'hopper_unlock');
    }
  }

  private tickHoppersInternal(_currentTick: number): void {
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

      if (cooldown > 0) {
        cooldown--;
        entity.data.cooldown = cooldown;
        if (cooldown > 0) continue;
      }

      if (locked) continue;

      let transferred = false;

      // 1. Push 1 item from Hopper into ANY supported container in output direction (Down/N/E/S/W)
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
              this.activeHoppers.add(posKey(tx, ty, tz));
              const targetBe = this.world.getBlockEntity(tx, ty, tz)!;
              const prevCd = typeof targetBe.data.cooldown === 'number' ? targetBe.data.cooldown : 0;
              // Prevent single-tick multi-hopper item teleportation & preserve exact 8-tick clock cadence
              targetBe.data.cooldown = Math.max(prevCd, HOPPER_TRANSFER_COOLDOWN_TICKS);
              this.world.setBlockEntity(tx, ty, tz, targetBe);
            } else {
              const targetBe = this.world.getBlockEntity(tx, ty, tz)!;
              this.world.setBlockEntity(tx, ty, tz, targetBe);
            }
            this.notifyComparatorsOfContainer(tx, ty, tz);
            this.emitContainerUpdated(tx, ty, tz, targetId, targetSlots);
          }
        }
      }

      // 2. Pull 1 item from container directly ABOVE `(x, y + 1, z)`, OR pull dropped 3D ItemEntity!
      if (y + 1 <= MAX_Y) {
        const srcId = this.world.getBlock(x, y + 1, z);
        if (isContainerBlock(srcId)) {
          const srcSlots = this.ensureContainerEntity(x, y + 1, z, srcId);
          const srcEntity = this.world.getBlockEntity(x, y + 1, z);
          if (this.pullOneItemFromContainer(srcId, srcSlots, srcEntity, slots)) {
            transferred = true;
            if (srcEntity) {
              this.world.setBlockEntity(x, y + 1, z, srcEntity);
            }
            this.notifyComparatorsOfContainer(x, y + 1, z);
            this.emitContainerUpdated(x, y + 1, z, srcId, srcSlots);
          }
        } else if (this.callbacks.onPullItemEntity) {
          // Unlocked hopper with no container above: suck up dropped ItemEntities!
          const canAcceptItem = (itemId: BlockId): boolean =>
            this.canSlotsAcceptItem(slots, HOPPER_SLOT_COUNT, itemId);
          const hasAnyRoom = this.hasAnySlotRoom(slots, HOPPER_SLOT_COUNT);
          if (hasAnyRoom) {
            const pulled = this.callbacks.onPullItemEntity(x, y, z, 1, canAcceptItem);
            if (pulled && pulled.blockId !== BlockId.AIR && pulled.count > 0) {
              let inserted = 0;
              for (let c = 0; c < pulled.count; c++) {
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

      if (transferred) {
        entity.data.cooldown = HOPPER_TRANSFER_COOLDOWN_TICKS;
        this.world.setBlockEntity(x, y, z, entity);
        this.notifyComparatorsOfContainer(x, y, z);
        this.emitContainerUpdated(x, y, z, BlockId.HOPPER, slots);
      }
    }
  }

  private hasAnySlotRoom(slots: readonly InventorySlot[], cap: number): boolean {
    for (let i = 0; i < cap && i < slots.length; i++) {
      const s = slots[i];
      if (!s || s.blockId === BlockId.AIR || s.count <= 0) return true;
      const maxStack = Math.max(1, getMaxStackSize(s.blockId));
      if (s.count < maxStack) return true;
    }
    return false;
  }

  private canSlotsAcceptItem(slots: readonly InventorySlot[], cap: number, itemId: BlockId): boolean {
    const maxStack = Math.max(1, getMaxStackSize(itemId));
    for (let i = 0; i < cap && i < slots.length; i++) {
      const s = slots[i];
      if (!s || s.blockId === BlockId.AIR || s.count <= 0) return true;
      if (s.blockId === itemId && s.count < maxStack) return true;
    }
    return false;
  }

  private insertOneItemIntoSlots(
    dstSlots: InventorySlot[],
    dstCap: number,
    itemId: BlockId,
    allowedIndices?: readonly number[],
  ): boolean {
    const maxStack = Math.max(1, getMaxStackSize(itemId));
    const indices: number[] = [];
    if (allowedIndices) {
      for (let i = 0; i < allowedIndices.length; i++) {
        const idx = allowedIndices[i];
        if (idx >= 0 && idx < dstCap && idx < dstSlots.length) indices.push(idx);
      }
    } else {
      for (let j = 0; j < dstCap && j < dstSlots.length; j++) indices.push(j);
    }

    // Prefer stacking onto an existing partial stack
    if (maxStack > 1) {
      for (let i = 0; i < indices.length; i++) {
        const j = indices[i];
        const dst = dstSlots[j];
        if (dst && dst.blockId === itemId && dst.count > 0 && dst.count < maxStack) {
          dst.count += 1;
          return true;
        }
      }
    }

    // Otherwise fill first empty slot
    for (let i = 0; i < indices.length; i++) {
      const j = indices[i];
      const dst = dstSlots[j];
      if (!dst || dst.blockId === BlockId.AIR || dst.count <= 0) {
        dstSlots[j] = { blockId: itemId, count: 1 };
        return true;
      }
    }
    return false;
  }

  /**
   * Inserts 1 item of `itemId` into `targetId` container respecting MC 1.17 directional rules:
   * - Furnaces (`[0=input, 1=fuel, 2=output]`): DOWN -> input `[0]`, horizontal -> fuel `[1]` (only valid fuel)
   * - Brewing Stand (`[0=ingredient, 1..3=bottles, 4=blazeFuel]`): DOWN -> ingredient `[0]`,
   *   horizontal -> Blaze Powder into `[4]`, Potions into `[1, 2, 3]`
   * - All other containers: any slot `0..cap-1`
   */
  private insertOneItemIntoContainer(
    targetId: BlockId,
    targetSlots: InventorySlot[],
    itemId: BlockId,
    pushDir: Dir6,
  ): boolean {
    const spec = getContainerSpec(targetId);
    if (!spec) return false;

    if (isFurnaceBlock(targetId)) {
      if (pushDir === Dir6.DOWN) {
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [0]);
      }
      if (pushDir < 4) {
        if (getFuelTicks(itemId) <= 0) return false;
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [1]);
      }
      return false;
    }

    if (targetId === BlockId.BREWING_STAND) {
      if (pushDir === Dir6.DOWN) {
        return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [0]);
      }
      if (pushDir < 4) {
        if (itemId === BlockId.BLAZE_POWDER) {
          return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [4]);
        }
        if (isPotionItem(itemId)) {
          return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId, [1, 2, 3]);
        }
      }
      return false;
    }

    return this.insertOneItemIntoSlots(targetSlots, spec.slotCount, itemId);
  }

  private transferOneItemIntoContainer(
    srcSlots: InventorySlot[],
    targetId: BlockId,
    targetSlots: InventorySlot[],
    pushDir: Dir6,
  ): boolean {
    for (let i = 0; i < srcSlots.length; i++) {
      const src = srcSlots[i];
      if (!src || src.blockId === BlockId.AIR || src.count <= 0) continue;
      if (this.insertOneItemIntoContainer(targetId, targetSlots, src.blockId as BlockId, pushDir)) {
        src.count -= 1;
        if (src.count <= 0) {
          src.blockId = BlockId.AIR;
          src.count = 0;
        }
        return true;
      }
    }
    return false;
  }

  /**
   * Pulls 1 item from container directly ABOVE a Hopper into the Hopper's 5 slots:
   * - Furnaces: pulls from output slot `[2]` (or empty `BUCKET` in fuel slot `[1]`)
   * - Brewing Stand: pulls from bottle slots `[1, 2, 3]` when not actively brewing
   * - All other containers: pulls from first non-empty slot
   */
  private pullOneItemFromContainer(
    srcId: BlockId,
    srcSlots: InventorySlot[],
    srcEntity: BlockEntityData | undefined,
    hopperSlots: InventorySlot[],
  ): boolean {
    let candidateIndices: number[];
    if (isFurnaceBlock(srcId)) {
      candidateIndices = [2];
      const fuelSlot = srcSlots[1];
      if (fuelSlot && fuelSlot.blockId === BlockId.BUCKET && fuelSlot.count > 0) {
        candidateIndices.push(1);
      }
    } else if (srcId === BlockId.BREWING_STAND) {
      const brewTicks =
        srcEntity && typeof srcEntity.data.brewTicks === 'number' ? srcEntity.data.brewTicks : 0;
      if (brewTicks > 0) return false;
      candidateIndices = [1, 2, 3];
    } else {
      candidateIndices = [];
      for (let i = 0; i < srcSlots.length; i++) candidateIndices.push(i);
    }

    for (let k = 0; k < candidateIndices.length; k++) {
      const idx = candidateIndices[k];
      const src = srcSlots[idx];
      if (!src || src.blockId === BlockId.AIR || src.count <= 0) continue;
      if (this.insertOneItemIntoSlots(hopperSlots, HOPPER_SLOT_COUNT, src.blockId as BlockId)) {
        src.count -= 1;
        if (src.count <= 0) {
          src.blockId = BlockId.AIR;
          src.count = 0;
        }
        return true;
      }
    }
    return false;
  }

  private ensureContainerEntity(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
  ): InventorySlot[] {
    const spec = getContainerSpec(blockId);
    if (!spec) return [];

    let entity = this.world.getBlockEntity(x, y, z);

    if (!entity || entity.type !== spec.kind || !Array.isArray(entity.data.slots)) {
      const slots = createEmptySlots(spec.slotCount);
      if (blockId === BlockId.HOPPER) {
        entity = { type: 'hopper', data: { slots, cooldown: 0 } };
      } else if (isFurnaceBlock(blockId)) {
        entity = {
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
        entity = {
          type: 'brewing_stand',
          data: { slots, brewTicks: 0, fuel: 0 },
        };
      } else {
        entity = { type: spec.kind, data: { slots } };
      }
      this.world.setBlockEntity(x, y, z, entity);
      return slots;
    }

    const slots = entity.data.slots as InventorySlot[];
    while (slots.length < spec.slotCount) {
      slots.push({ blockId: BlockId.AIR, count: 0 });
    }
    return slots;
  }

  private emitContainerUpdated(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    slots: readonly InventorySlot[],
  ): void {
    if (!this.callbacks.onContainerUpdated) return;
    const spec = getContainerSpec(blockId);
    if (!spec) return;
    const entity = this.world.getBlockEntity(x, y, z);
    const state: ContainerState = {
      kind: spec.kind,
      pos: [x, y, z],
      title: spec.title,
      slots: slots.map((s) => ({ blockId: s.blockId, count: s.count })),
    };
    if (isFurnaceBlock(blockId) && entity) {
      const f = entity.data as unknown as Partial<FurnaceBlockEntityData>;
      state.burnTicks = typeof f.burnTicks === 'number' ? f.burnTicks : 0;
      state.burnMaxTicks = typeof f.burnMaxTicks === 'number' ? f.burnMaxTicks : 0;
      state.cookTicks = typeof f.cookTicks === 'number' ? f.cookTicks : 0;
      state.cookMaxTicks =
        typeof f.cookMaxTicks === 'number'
          ? f.cookMaxTicks
          : blockId === BlockId.FURNACE
            ? 200
            : 100;
    } else if (blockId === BlockId.BREWING_STAND && entity) {
      const b = entity.data as unknown as Partial<BrewingStandBlockEntityData>;
      state.brewTicks = typeof b.brewTicks === 'number' ? b.brewTicks : 0;
      state.fuel = typeof b.fuel === 'number' ? b.fuel : 0;
    }
    this.callbacks.onContainerUpdated(state);
  }

  // =========================================================================
  // Scheduled Tick Execution Dispatch
  // =========================================================================

  private scheduleDeduped(
    x: number,
    y: number,
    z: number,
    delayTicks: number,
    blockId: BlockId,
    priority: number,
    kind: TickKind,
  ): void {
    const curTick = this.scheduler.getCurrentTick();
    const targetTick = curTick + Math.max(0, Math.floor(delayTicks));
    const key = `${x},${y},${z}|${kind}`;
    const existing = this.pendingTicks.get(key);
    if (existing !== undefined && existing >= curTick && existing <= targetTick) {
      return;
    }
    this.pendingTicks.set(key, targetTick);
    this.scheduler.schedule(x, y, z, delayTicks, blockId, priority, { kind });
  }

  private processScheduledTicksInternal(
    dueTicks: readonly ScheduledTickData[],
    currentTick: number,
  ): void {
    for (let i = 0; i < dueTicks.length; i++) {
      const entry = dueTicks[i];
      const kind = (entry.payload?.kind as TickKind | undefined) ?? this.inferTickKind(entry.blockId);
      if (!kind) continue;

      const dedupKey = `${entry.x},${entry.y},${entry.z}|${kind}`;
      if (this.pendingTicks.get(dedupKey) === entry.targetTick) {
        this.pendingTicks.delete(dedupKey);
      }

      switch (kind) {
        case 'torch':
          this.executeTorchTick(entry.x, entry.y, entry.z, currentTick, false);
          break;
        case 'torch_recover':
          this.executeTorchTick(entry.x, entry.y, entry.z, currentTick, true);
          break;
        case 'repeater':
          this.executeRepeaterTick(entry.x, entry.y, entry.z);
          break;
        case 'comparator':
          this.executeComparatorTick(entry.x, entry.y, entry.z);
          break;
        case 'observer_on':
          this.executeObserverOn(entry.x, entry.y, entry.z);
          break;
        case 'observer_off':
          this.executeObserverOff(entry.x, entry.y, entry.z);
          break;
        case 'button_off':
          this.executeButtonOff(entry.x, entry.y, entry.z);
          break;
        case 'plate_check':
          this.executePlateCheck(entry.x, entry.y, entry.z, currentTick);
          break;
        case 'lamp_off':
          this.executeLampOff(entry.x, entry.y, entry.z);
          break;
        case 'piston_eval':
          this.evaluatePiston(entry.x, entry.y, entry.z);
          break;
        case 'target_off':
          this.executeTargetOff(entry.x, entry.y, entry.z, currentTick);
          break;
        case 'tripwire_off':
          this.executeTripwireOff(entry.x, entry.y, entry.z, currentTick);
          break;
        case 'lectern_off':
          this.executeLecternOff(entry.x, entry.y, entry.z);
          break;
        case 'sculk_off':
          this.executeSculkOff(entry.x, entry.y, entry.z, currentTick);
          break;
        case 'detector_rail_off':
          this.executeDetectorRailOff(entry.x, entry.y, entry.z, currentTick);
          break;
      }

      // Immediately solve any queued cascades after each tick so strict priority order
      // (e.g. PRIORITY_DIODE_INTO_DIODE before PRIORITY_DIODE_ON) propagates cleanly!
      if (this.cascadeDirty.size > 0) {
        this.solveNetwork([]);
      }
    }
  }

  private inferTickKind(blockId: number): TickKind | null {
    switch (blockId) {
      case BlockId.REDSTONE_TORCH:
        return 'torch';
      case BlockId.REPEATER:
        return 'repeater';
      case BlockId.COMPARATOR:
        return 'comparator';
      case BlockId.STONE_BUTTON:
      case BlockId.OAK_BUTTON:
        return 'button_off';
      case BlockId.PRESSURE_PLATE:
      case BlockId.OAK_PRESSURE_PLATE:
      case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
      case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
        return 'plate_check';
      case BlockId.REDSTONE_LAMP_LIT:
        return 'lamp_off';
      case BlockId.PISTON:
      case BlockId.STICKY_PISTON:
        return 'piston_eval';
      case BlockId.TARGET:
        return 'target_off';
      case BlockId.TRIPWIRE_HOOK:
        return 'tripwire_off';
      case BlockId.LECTERN:
        return 'lectern_off';
      case BlockId.SCULK_SENSOR:
        return 'sculk_off';
      case BlockId.DETECTOR_RAIL:
        return 'detector_rail_off';
      default:
        return null;
    }
  }

  private executeButtonOff(x: number, y: number, z: number): void {
    const id = this.world.getBlock(x, y, z);
    if (id !== BlockId.STONE_BUTTON && id !== BlockId.OAK_BUTTON) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isButtonPressed(meta)) return;

    worldSetMeta(this.world, x, y, z, setButtonPressed(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.sound?.playClick(false);
    this.notifyObserversOfChange(x, y, z, 'button_release');
    const att = this.getAttachedPos(x, y, z, getButtonMount(meta));
    this.enqueueCascade([[x, y, z], att]);
  }

  private executePlateCheck(x: number, y: number, z: number, currentTick: number): void {
    const id = this.world.getBlock(x, y, z);
    const key = posKey(x, y, z);
    if (!isPressurePlateBlock(id)) {
      this.activePlates.delete(key);
      return;
    }

    const meta = this.world.getMeta(x, y, z);
    if (!isPlatePressed(meta)) {
      this.activePlates.delete(key);
      return;
    }

    const standing = this.playerStandingPlates.has(key);
    const itemCount =
      id !== BlockId.PRESSURE_PLATE && this.lastItemEntityQuery
        ? Math.max(0, Math.floor(this.lastItemEntityQuery(x, y, z, x + 1, y + 0.5, z + 1)))
        : 0;
    const liveSignal = this.computePressurePlateSignal(id, standing, itemCount);

    if (liveSignal > 0) {
      this.activePlates.set(key, currentTick);
      const prevSig = getSignalPower(this.world.getPower(x, y, z)) || 15;
      if (liveSignal !== prevSig) {
        worldSetPower(this.world, x, y, z, liveSignal);
        this.notifyObserversOfChange(x, y, z, 'plate_signal');
        this.enqueueCascade([
          [x, y, z],
          [x, y - 1, z],
        ]);
      }
      this.scheduleDeduped(x, y, z, PRESSURE_PLATE_DEBOUNCE_TICKS, id, PRIORITY_NORMAL, 'plate_check');
      return;
    }

    // Stay pressed until 20-tick release debounce expires
    const lastStep = this.activePlates.get(key) ?? -999;
    const elapsed = currentTick - lastStep;
    if (elapsed < PRESSURE_PLATE_DEBOUNCE_TICKS) {
      const remaining = Math.max(1, PRESSURE_PLATE_DEBOUNCE_TICKS - elapsed);
      this.scheduleDeduped(x, y, z, remaining, id, PRIORITY_NORMAL, 'plate_check');
      return;
    }

    // Debounce expired: release pressure plate
    this.activePlates.delete(key);
    worldSetMeta(this.world, x, y, z, setPlatePressed(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.sound?.playClick(false);
    this.notifyObserversOfChange(x, y, z, 'plate_release');
    this.enqueueCascade([
      [x, y, z],
      [x, y - 1, z],
    ]);
  }

  private executeTargetOff(x: number, y: number, z: number, currentTick: number): void {
    const key = posKey(x, y, z);
    const state = this.activeTargets.get(key);
    if (!state) return;
    if (currentTick < state.expiresTick) return; // Superseded by a newer hit

    this.activeTargets.delete(key);
    if (this.world.getBlock(x, y, z) === BlockId.TARGET) {
      this.notifyObserversOfChange(x, y, z, 'target_off');
      this.enqueueCascade([[x, y, z]]);
    }
  }

  private executeTripwireOff(x: number, y: number, z: number, currentTick: number): void {
    const key = posKey(x, y, z);
    const expires = this.activeTripwireHooks.get(key);
    if (expires !== undefined && currentTick < expires) return; // Extended by another crossing
    this.activeTripwireHooks.delete(key);

    if (this.world.getBlock(x, y, z) !== BlockId.TRIPWIRE_HOOK) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isTripwireHookPowered(meta)) return;

    const facing = getTripwireHookFacing(meta);
    const attached = isTripwireHookAttached(meta);
    worldSetMeta(this.world, x, y, z, packTripwireHookMeta(facing, attached, false));
    worldSetPower(this.world, x, y, z, 0);
    this.sound?.playClick(false);
    this.notifyObserversOfChange(x, y, z, 'tripwire_release');

    // Clear triggered bit on connected tripwire blocks along facing direction
    for (let step = 1; step <= TRIPWIRE_MAX_LENGTH; step++) {
      const wx = x + DIR4_DX[facing] * step;
      const wz = z + DIR4_DZ[facing] * step;
      if (this.world.getBlock(wx, y, wz) !== BlockId.TRIPWIRE) break;
      const wMeta = this.world.getMeta(wx, y, wz);
      if ((wMeta & 0x01) !== 0) {
        worldSetMeta(this.world, wx, y, wz, wMeta & ~0x01);
      }
    }

    const opp = oppositeDirH(facing);
    this.enqueueCascade([
      [x, y, z],
      [x + DIR4_DX[opp], y, z + DIR4_DZ[opp]],
    ]);
  }

  private executeLecternOff(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.LECTERN) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isLecternPulsing(meta)) return;

    worldSetMeta(this.world, x, y, z, setLecternPulsing(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.notifyObserversOfChange(x, y, z, 'lectern_pulse_off');
    this.enqueueCascade([
      [x, y, z],
      [x, y - 1, z],
    ]);
  }

  private executeSculkOff(x: number, y: number, z: number, currentTick: number): void {
    const key = posKey(x, y, z);
    const pulse = this.activeSculkPulses.get(key);
    if (pulse && currentTick < pulse.expiresTick) return;
    this.activeSculkPulses.delete(key);

    if (this.world.getBlock(x, y, z) !== BlockId.SCULK_SENSOR) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isSculkSensorActive(meta)) return;

    worldSetMeta(this.world, x, y, z, setSculkSensorActive(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.notifyObserversOfChange(x, y, z, 'sculk_deactivate');
    this.notifyComparatorsOfContainer(x, y, z);
    this.enqueueCascade([
      [x, y, z],
      [x, y - 1, z],
    ]);
  }

  private executeDetectorRailOff(x: number, y: number, z: number, currentTick: number): void {
    const key = posKey(x, y, z);
    if (this.world.getBlock(x, y, z) !== BlockId.DETECTOR_RAIL) {
      this.activeDetectorRails.delete(key);
      return;
    }
    const meta = this.world.getMeta(x, y, z);
    if (!isRailPowered(meta)) {
      this.activeDetectorRails.delete(key);
      return;
    }

    const standing = this.playerStandingDetectorRails.has(key);
    const hasItems =
      this.lastItemEntityQuery !== undefined &&
      this.lastItemEntityQuery(x, y, z, x + 1, y + 0.6, z + 1) > 0;
    const lastStep = this.activeDetectorRails.get(key) ?? -999;
    const elapsed = currentTick - lastStep;

    if (standing || hasItems || elapsed < PRESSURE_PLATE_DEBOUNCE_TICKS) {
      if (standing || hasItems) {
        this.activeDetectorRails.set(key, currentTick);
      }
      const remaining =
        standing || hasItems
          ? PRESSURE_PLATE_DEBOUNCE_TICKS
          : Math.max(1, PRESSURE_PLATE_DEBOUNCE_TICKS - elapsed);
      this.scheduleDeduped(
        x,
        y,
        z,
        remaining,
        BlockId.DETECTOR_RAIL,
        PRIORITY_NORMAL,
        'detector_rail_off',
      );
      return;
    }

    this.activeDetectorRails.delete(key);
    worldSetMeta(this.world, x, y, z, setRailPowered(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.sound?.playClick(false);
    this.notifyObserversOfChange(x, y, z, 'detector_rail_off');
    this.enqueueCascade([
      [x, y, z],
      [x, y - 1, z],
    ]);
  }

  // =========================================================================
  // MC 1.17 Internal Helpers (Comparator, Daylight, Plates, Tripwire, Rails, Sculk)
  // =========================================================================

  private isComparatorReadable(blockId: BlockId | number): boolean {
    return (
      isContainerBlock(blockId) ||
      blockId === BlockId.LECTERN ||
      blockId === BlockId.COMPOSTER ||
      blockId === BlockId.JUKEBOX ||
      blockId === BlockId.CAULDRON ||
      blockId === BlockId.SCULK_SENSOR
    );
  }

  private computePressurePlateSignal(
    plateId: BlockId,
    playerOn: boolean,
    itemCount: number,
  ): number {
    switch (plateId) {
      case BlockId.PRESSURE_PLATE:
        return playerOn ? 15 : 0;
      case BlockId.OAK_PRESSURE_PLATE:
        return playerOn || itemCount > 0 ? 15 : 0;
      case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE: {
        const total = (playerOn ? 1 : 0) + itemCount;
        return total > 0 ? Math.min(15, total) : 0;
      }
      case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE: {
        const total = (playerOn ? 1 : 0) + itemCount;
        return total > 0 ? Math.min(15, Math.ceil(total / 10)) : 0;
      }
      default:
        return 0;
    }
  }

  /**
   * Computes authentic MC 1.17 Daylight Detector signal (`0..15`) from WebCraft's `worldTime`
   * (`0` sunrise, `6000` noon, `12000` sunset, `18000` midnight), skylight (`0..15`),
   * thunderstorm darkening, and inverted (night) mode (`meta & 1`).
   */
  private computeDaylightSignal(
    x: number,
    y: number,
    z: number,
    meta: number,
    worldTime: number,
    isStorming: boolean,
  ): number {
    const inverted = isDaylightInverted(meta);
    const sky = this.world.getSkyLight ? this.world.getSkyLight(x, y, z) : 15;
    const cycle = (((worldTime % DAY_TICKS) + DAY_TICKS) % DAY_TICKS) / DAY_TICKS;
    const sinElev = Math.sin(cycle * Math.PI * 2);
    const solarCurve = Math.max(0, Math.min(1, (sinElev + 0.12) / 1.12));
    const weatherMult = isStorming ? 0.72 : 1.0;

    if (!inverted) {
      const effectiveSky = Math.max(0, sky - (isStorming ? 3 : 0));
      return Math.max(0, Math.min(15, Math.round(effectiveSky * solarCurve)));
    }

    // Inverted (Night) mode: outputs 0 at open-sky noon, 15 at midnight or in total darkness
    const sunStrength = Math.round(sky * solarCurve * weatherMult);
    return Math.max(0, Math.min(15, 15 - sunStrength));
  }

  private isVibrationOccludedByWool(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): boolean {
    const steps = 16;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const sx = Math.floor(x0 + (x1 - x0) * t);
      const sy = Math.floor(y0 + (y1 - y0) * t);
      const sz = Math.floor(z0 + (z1 - z0) * t);
      if (sy < MIN_Y || sy > MAX_Y) continue;
      if (isWoolBlock(this.world.getBlock(sx, sy, sz))) {
        return true;
      }
    }
    return false;
  }

  // --- Tripwire Line Validation ---

  private findConnectedTripwirePairsContaining(
    x: number,
    y: number,
    z: number,
  ): Array<{ hookA: { pos: Vec3; facing: DirH }; hookB: { pos: Vec3; facing: DirH } }> {
    const pairs: Array<{ hookA: { pos: Vec3; facing: DirH }; hookB: { pos: Vec3; facing: DirH } }> = [];
    const axes: ReadonlyArray<[DirH, DirH]> = [
      [DirH.NORTH, DirH.SOUTH],
      [DirH.EAST, DirH.WEST],
    ];

    const centerId = this.world.getBlock(x, y, z);

    for (let a = 0; a < axes.length; a++) {
      const [dirNeg, dirPos] = axes[a];

      let hookA: { pos: Vec3; facing: DirH } | null = null;
      let hookB: { pos: Vec3; facing: DirH } | null = null;
      let wireCount = centerId === BlockId.TRIPWIRE ? 1 : 0;

      if (centerId === BlockId.TRIPWIRE_HOOK) {
        const f = getTripwireHookFacing(this.world.getMeta(x, y, z));
        if (f === dirPos) {
          hookA = { pos: [x, y, z], facing: dirPos };
        } else if (f === dirNeg) {
          hookB = { pos: [x, y, z], facing: dirNeg };
        } else {
          continue;
        }
      }

      if (!hookA) {
        for (let step = 1; step <= TRIPWIRE_MAX_LENGTH + 1; step++) {
          const nx = x + DIR4_DX[dirNeg] * step;
          const nz = z + DIR4_DZ[dirNeg] * step;
          const nid = this.world.getBlock(nx, y, nz);
          if (nid === BlockId.TRIPWIRE) {
            wireCount++;
          } else if (
            nid === BlockId.TRIPWIRE_HOOK &&
            getTripwireHookFacing(this.world.getMeta(nx, y, nz)) === dirPos
          ) {
            hookA = { pos: [nx, y, nz], facing: dirPos };
            break;
          } else {
            break;
          }
        }
      }

      if (!hookB) {
        for (let step = 1; step <= TRIPWIRE_MAX_LENGTH + 1; step++) {
          const nx = x + DIR4_DX[dirPos] * step;
          const nz = z + DIR4_DZ[dirPos] * step;
          const nid = this.world.getBlock(nx, y, nz);
          if (nid === BlockId.TRIPWIRE) {
            wireCount++;
          } else if (
            nid === BlockId.TRIPWIRE_HOOK &&
            getTripwireHookFacing(this.world.getMeta(nx, y, nz)) === dirNeg
          ) {
            hookB = { pos: [nx, y, nz], facing: dirNeg };
            break;
          } else {
            break;
          }
        }
      }

      if (hookA && hookB && wireCount >= 1 && wireCount <= TRIPWIRE_MAX_LENGTH) {
        pairs.push({ hookA, hookB });
      }
    }

    return pairs;
  }

  private revalidateTripwireFromHook(hx: number, hy: number, hz: number, dirty: Vec3[]): void {
    if (this.world.getBlock(hx, hy, hz) !== BlockId.TRIPWIRE_HOOK) return;
    const meta = this.world.getMeta(hx, hy, hz);
    const facing = getTripwireHookFacing(meta);
    const wires: Vec3[] = [];
    let partnerPos: Vec3 | null = null;

    for (let step = 1; step <= TRIPWIRE_MAX_LENGTH + 1; step++) {
      const nx = hx + DIR4_DX[facing] * step;
      const nz = hz + DIR4_DZ[facing] * step;
      const nid = this.world.getBlock(nx, hy, nz);
      if (nid === BlockId.TRIPWIRE) {
        wires.push([nx, hy, nz]);
      } else if (
        nid === BlockId.TRIPWIRE_HOOK &&
        getTripwireHookFacing(this.world.getMeta(nx, hy, nz)) === oppositeDirH(facing) &&
        wires.length >= 1 &&
        wires.length <= TRIPWIRE_MAX_LENGTH
      ) {
        partnerPos = [nx, hy, nz];
        break;
      } else {
        break;
      }
    }

    const valid = partnerPos !== null;
    const wasPowered = isTripwireHookPowered(meta);
    const curPow = valid && wasPowered;
    const nextMeta = packTripwireHookMeta(facing, valid, curPow);
    if (nextMeta !== meta) {
      worldSetMeta(this.world, hx, hy, hz, nextMeta);
      if (!curPow) {
        this.activeTripwireHooks.delete(posKey(hx, hy, hz));
        worldSetPower(this.world, hx, hy, hz, 0);
      }
      this.notifyObserversOfChange(hx, hy, hz, valid ? 'tripwire_attach' : 'tripwire_detach');
      dirty.push([hx, hy, hz]);
      if (wasPowered && !curPow) {
        const opp = oppositeDirH(facing);
        dirty.push([hx + DIR4_DX[opp], hy, hz + DIR4_DZ[opp]]);
      }
    }

    if (partnerPos) {
      const [px, py, pz] = partnerPos;
      const pMeta = this.world.getMeta(px, py, pz);
      const pPow = isTripwireHookPowered(pMeta);
      const nextPMeta = packTripwireHookMeta(oppositeDirH(facing), true, pPow);
      if (nextPMeta !== pMeta) {
        worldSetMeta(this.world, px, py, pz, nextPMeta);
        dirty.push([px, py, pz]);
      }
    }

    for (let i = 0; i < wires.length; i++) {
      const [wx, wy, wz] = wires[i];
      const wMeta = this.world.getMeta(wx, wy, wz);
      const nextWMeta = valid ? (wMeta | 0x02) : (wMeta & ~0x03);
      if (nextWMeta !== wMeta) {
        worldSetMeta(this.world, wx, wy, wz, nextWMeta);
      }
    }
  }

  private revalidateTripwireAroundWire(x: number, y: number, z: number, dirty: Vec3[]): void {
    for (let d = 0; d < 4; d++) {
      for (let step = 1; step <= TRIPWIRE_MAX_LENGTH + 1; step++) {
        const nx = x + DIR4_DX[d] * step;
        const nz = z + DIR4_DZ[d] * step;
        const nid = this.world.getBlock(nx, y, nz);
        if (nid === BlockId.TRIPWIRE_HOOK) {
          if (getTripwireHookFacing(this.world.getMeta(nx, y, nz)) === oppositeDirH(d)) {
            this.revalidateTripwireFromHook(nx, y, nz, dirty);
          }
          break;
        }
        if (nid !== BlockId.TRIPWIRE) break;
      }
    }
  }

  private revalidateTripwireAfterHookBroken(
    hx: number,
    hy: number,
    hz: number,
    oldFacing: DirH,
    dirty: Vec3[],
  ): void {
    for (let step = 1; step <= TRIPWIRE_MAX_LENGTH + 1; step++) {
      const nx = hx + DIR4_DX[oldFacing] * step;
      const nz = hz + DIR4_DZ[oldFacing] * step;
      const nid = this.world.getBlock(nx, hy, nz);
      if (nid === BlockId.TRIPWIRE) {
        const wMeta = this.world.getMeta(nx, hy, nz);
        if ((wMeta & 0x03) !== 0) {
          worldSetMeta(this.world, nx, hy, nz, wMeta & ~0x03);
        }
      } else if (nid === BlockId.TRIPWIRE_HOOK) {
        this.revalidateTripwireFromHook(nx, hy, nz, dirty);
        break;
      } else {
        break;
      }
    }
  }

  // --- Rail Auto-Connection Shape Solver ---

  private updateRailAndNeighbors(x: number, y: number, z: number, dirty: Vec3[]): void {
    this.refreshSingleRailShape(x, y, z, dirty);
    this.updateNeighborRailsAfterChange(x, y, z, dirty);
  }

  private updateNeighborRailsAfterChange(x: number, y: number, z: number, dirty: Vec3[]): void {
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < MIN_Y || ny > MAX_Y) continue;
        if (isRailBlock(this.world.getBlock(nx, ny, nz))) {
          this.refreshSingleRailShape(nx, ny, nz, dirty);
        }
      }
    }
  }

  private refreshSingleRailShape(x: number, y: number, z: number, dirty: Vec3[]): void {
    const id = this.world.getBlock(x, y, z);
    if (!isRailBlock(id)) return;
    const prevMeta = this.world.getMeta(x, y, z);
    const shape = this.computeRailShape(x, y, z, id);
    const nextMeta = id === BlockId.RAIL ? (shape & 0x0f) : ((shape & 0x07) | (prevMeta & 0x08));
    if (nextMeta !== prevMeta) {
      worldSetMeta(this.world, x, y, z, nextMeta);
      dirty.push([x, y, z]);
    }
  }

  private computeRailShape(x: number, y: number, z: number, railId: BlockId): number {
    const hasRailDir = (d: DirH): { connected: boolean; up: boolean } => {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const up = y + 1 <= MAX_Y && isRailBlock(this.world.getBlock(nx, y + 1, nz));
      if (up) return { connected: true, up: true };
      if (isRailBlock(this.world.getBlock(nx, y, nz))) return { connected: true, up: false };
      if (y - 1 >= MIN_Y && isRailBlock(this.world.getBlock(nx, y - 1, nz))) {
        return { connected: true, up: false };
      }
      return { connected: false, up: false };
    };

    const n = hasRailDir(DirH.NORTH);
    const e = hasRailDir(DirH.EAST);
    const s = hasRailDir(DirH.SOUTH);
    const w = hasRailDir(DirH.WEST);

    const canCurve = railId === BlockId.RAIL;
    if (canCurve) {
      if (s.connected && e.connected && !n.connected && !w.connected) return 6; // Curved SE
      if (s.connected && w.connected && !n.connected && !e.connected) return 7; // Curved SW
      if (n.connected && w.connected && !s.connected && !e.connected) return 8; // Curved NW
      if (n.connected && e.connected && !s.connected && !w.connected) return 9; // Curved NE
    }

    const ns = n.connected || s.connected;
    const ew = e.connected || w.connected;

    if (ew && !ns) {
      if (e.up) return 2; // Ascending East
      if (w.up) return 3; // Ascending West
      return 1; // Flat EW
    }
    if (ns && !ew) {
      if (n.up) return 4; // Ascending North
      if (s.up) return 5; // Ascending South
      return 0; // Flat NS
    }
    if (ew && ns) {
      // Preserve existing axis when at a T/cross intersection
      const cur = getRailShape(railId, this.world.getMeta(x, y, z));
      if (cur === 1 || cur === 2 || cur === 3) {
        if (e.up) return 2;
        if (w.up) return 3;
        return 1;
      }
      if (n.up) return 4;
      if (s.up) return 5;
      return 0;
    }

    // Isolated rail: preserve existing straight orientation (NS=0 or EW=1)
    const existing = getRailShape(railId, this.world.getMeta(x, y, z));
    return existing === 1 ? 1 : 0;
  }

  private getAttachedPos(x: number, y: number, z: number, mount: number): Vec3 {
    const m = mount & 7;
    if (m >= 6) return [x, y - 1, z];
    return [x + MOUNT_ATTACH_DX[m], y + MOUNT_ATTACH_DY[m], z + MOUNT_ATTACH_DZ[m]];
  }
}
