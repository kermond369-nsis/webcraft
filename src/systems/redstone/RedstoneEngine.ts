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
  ContainerState,
  InventorySlot,
  RedstoneSimState,
  ScheduledTickData,
  Vec3,
} from '../../core/types';
import type { TickScheduler } from '../../core/TickScheduler';
import {
  BlockId,
  isOpaque,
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
import { PistonSystem } from './PistonSystem';

export interface RedstoneEngineOptions {
  sound?: SoundEngine;
  callbacks?: RedstoneEventCallbacks;
  externalPowerProviders?: ExternalPowerProvider[];
}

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
  | 'piston_eval';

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

/**
 * Full Redstone Circuit, Mechanism, Container, and Tick Simulation Engine.
 */
export class RedstoneEngine {
  public readonly pistons: PistonSystem;

  private readonly world: RedstoneWorldAccess;
  private readonly scheduler: TickScheduler;
  private readonly sound?: SoundEngine;
  private callbacks: RedstoneEventCallbacks;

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
  /** Pressure plates currently depressed by player presence (`posKey -> lastSteppedTick`). */
  private readonly activePlates = new Map<string, number>();
  /** Coordinates the player's footprint currently overlaps (pressure plates). */
  private readonly playerStandingPlates = new Set<string>();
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
    this.world = world;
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

  public setCallbacks(callbacks: RedstoneEventCallbacks): void {
    this.callbacks = callbacks;
    this.pistons.setCallbacks(callbacks);
  }

  /** Clears runtime caches when resetting to a new world or reloading a save. */
  public reset(): void {
    this.pendingTicks.clear();
    this.torchToggleHistory.clear();
    this.torchBurnoutUntil.clear();
    this.activeHoppers.clear();
    this.activePlates.clear();
    this.playerStandingPlates.clear();
    this.externalStrongOverrides.clear();
    this.cascadeDirty.clear();
    this.lastOreSparkTick = -100;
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

  /**
   * Registers any Hoppers inside a newly loaded/deserialized `Chunk` so they tick automatically.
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
            }
          }
        }
      }
    }
  }

  /** Unregisters Hoppers belonging to an unloading chunk `(cx, cz)`. */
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

  /**
   * Call immediately after a block is placed at `(x, y, z)`.
   * Initializes Redstone/Container state, triggers adjacent Observers, and solves local networks.
   */
  public onBlockPlaced(x: number, y: number, z: number, blockId: BlockId, meta: number): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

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
      } else if (blockId === BlockId.PRESSURE_PLATE) {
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
      } else if (blockId === BlockId.CHEST) {
        this.ensureContainerEntity(bx, by, bz, BlockId.CHEST);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (blockId === BlockId.HOPPER) {
        this.activeHoppers.add(posKey(bx, by, bz));
        this.ensureContainerEntity(bx, by, bz, BlockId.HOPPER);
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
   * Cleans up paired Door halves, Piston heads/bases, torch history, Hoppers, notifies Observers,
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
      } else if (prevBlockId === BlockId.PRESSURE_PLATE) {
        this.activePlates.delete(key);
        this.playerStandingPlates.delete(key);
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
      } else if (prevBlockId === BlockId.HOPPER) {
        this.activeHoppers.delete(key);
        this.world.setBlockEntity(bx, by, bz, null);
        this.notifyComparatorsOfContainer(bx, by, bz);
      } else if (prevBlockId === BlockId.CHEST) {
        this.world.setBlockEntity(bx, by, bz, null);
        this.notifyComparatorsOfContainer(bx, by, bz);
      }

      this.notifyObserversOfChange(bx, by, bz, 'break');
      this.solveNetwork(dirty);
    });
  }

  /**
   * Handles player right-click interaction on interactive Redstone blocks:
   * Lever, Stone/Oak Button, Repeater (cycle 1..4 RT delay), Comparator (compare/subtract),
   * Oak Door (manual toggle), Note Block (tune 0..24 + play), Chest & Hopper (return ContainerState).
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

      case BlockId.OAK_DOOR: {
        this.runInBatch(() => {
          const lowerY = isDoorUpper(meta) ? by - 1 : by;
          if (lowerY < MIN_Y || this.world.getBlock(bx, lowerY, bz) !== BlockId.OAK_DOOR) {
            return;
          }
          const lowerMeta = this.world.getMeta(bx, lowerY, bz);
          const nextOpen = !isDoorOpen(lowerMeta);
          this.setDoorOpenState(bx, lowerY, bz, BlockId.OAK_DOOR, nextOpen, false);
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
      case BlockId.HOPPER: {
        if (blockId === BlockId.HOPPER) {
          this.activeHoppers.add(posKey(bx, by, bz));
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
   * Call on ANY block placement, break, meta change, or future Phase 3 Copper oxidation/wax/scrape!
   */
  public notifyBlockChanged(x: number, y: number, z: number, reason: string = 'state'): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);

    this.runInBatch(() => {
      this.notifyObserversOfChange(bx, by, bz, reason);
      this.solveNetwork([[bx, by, bz]]);
    });
  }

  /**
   * Updates Pressure Plate presence detection, Redstone Ore step spark particles,
   * and player position for Piston push nudging. Call once per game tick (or frame).
   */
  public updatePlayerPresence(playerPos: Vec3): void {
    this.pistons.setPlayerPosition(playerPos);

    const [px, py, pz] = playerPos;
    const footY = Math.floor(py + 0.05);
    const curTick = this.scheduler.getCurrentTick();

    // 1. Pressure plates overlapped by player AABB footprint (+/-0.3)
    const minX = Math.floor(px - 0.3);
    const maxX = Math.floor(px + 0.3);
    const minZ = Math.floor(pz - 0.3);
    const maxZ = Math.floor(pz + 0.3);

    const newlyOccupied = new Set<string>();
    const dirtyPlates: Vec3[] = [];

    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        if (footY >= MIN_Y && footY <= MAX_Y) {
          if (this.world.getBlock(x, footY, z) === BlockId.PRESSURE_PLATE) {
            const key = posKey(x, footY, z);
            newlyOccupied.add(key);
            this.activePlates.set(key, curTick);

            const meta = this.world.getMeta(x, footY, z);
            if (!isPlatePressed(meta)) {
              dirtyPlates.push([x, footY, z]);
            }
          }
        }
      }
    }

    // Track plates the player just stepped onto or just stepped off
    this.playerStandingPlates.clear();
    for (const k of newlyOccupied) {
      this.playerStandingPlates.add(k);
    }

    if (dirtyPlates.length > 0) {
      this.runInBatch(() => {
        const netDirty: Vec3[] = [];
        for (let i = 0; i < dirtyPlates.length; i++) {
          const [x, y, z] = dirtyPlates[i];
          const meta = this.world.getMeta(x, y, z);
          if (!isPlatePressed(meta)) {
            worldSetMeta(this.world, x, y, z, setPlatePressed(meta, true));
            worldSetPower(this.world, x, y, z, 15);
            this.sound?.playClick(true);
            this.notifyObserversOfChange(x, y, z, 'plate_press');
            netDirty.push([x, y, z], [x, y - 1, z]);
          }
          this.scheduleDeduped(
            x,
            y,
            z,
            PRESSURE_PLATE_DEBOUNCE_TICKS,
            BlockId.PRESSURE_PLATE,
            PRIORITY_NORMAL,
            'plate_check',
          );
        }
        if (netDirty.length > 0) {
          this.solveNetwork(netDirty);
        }
      });
    }

    // Also keep debounce timers refreshed for plates currently pressed
    for (const key of newlyOccupied) {
      const [x, y, z] = parsePosKey(key);
      this.scheduleDeduped(
        x,
        y,
        z,
        PRESSURE_PLATE_DEBOUNCE_TICKS,
        BlockId.PRESSURE_PLATE,
        PRIORITY_NORMAL,
        'plate_check',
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
  // Container (Chest & Hopper) Public API
  // =========================================================================

  /** Reads or initializes the `ContainerState` for a `CHEST` (27 slots) or `HOPPER` (5 slots). */
  public getContainerState(x: number, y: number, z: number): ContainerState | null {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    if (id !== BlockId.CHEST && id !== BlockId.HOPPER) return null;

    const slots = this.ensureContainerEntity(bx, by, bz, id);
    return {
      kind: id === BlockId.CHEST ? 'chest' : 'hopper',
      pos: [bx, by, bz],
      title: id === BlockId.CHEST ? '储物箱 (27格)' : '漏斗 (5格)',
      slots: slots.map((s) => ({ blockId: s.blockId, count: s.count })),
    };
  }

  /**
   * Updates all slots of a `CHEST` or `HOPPER` (e.g. from the Container Modal UI)
   * and immediately notifies adjacent Comparators!
   */
  public setContainerSlots(x: number, y: number, z: number, nextSlots: readonly InventorySlot[]): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    if (id !== BlockId.CHEST && id !== BlockId.HOPPER) return;

    const capacity = id === BlockId.CHEST ? CHEST_SLOT_COUNT : HOPPER_SLOT_COUNT;
    const normalized = createEmptySlots(capacity);
    for (let i = 0; i < capacity && i < nextSlots.length; i++) {
      const s = nextSlots[i];
      if (s && s.blockId !== BlockId.AIR && s.count > 0) {
        normalized[i] = {
          blockId: s.blockId,
          count: Math.min(MAX_STACK_SIZE, Math.floor(s.count)),
        };
      }
    }

    if (id === BlockId.HOPPER) {
      this.activeHoppers.add(posKey(bx, by, bz));
      const existing = this.world.getBlockEntity(bx, by, bz);
      const cooldown =
        existing && typeof existing.data.cooldown === 'number' ? existing.data.cooldown : 0;
      this.world.setBlockEntity(bx, by, bz, {
        type: 'hopper',
        data: { slots: normalized, cooldown },
      });
    } else {
      this.world.setBlockEntity(bx, by, bz, {
        type: 'chest',
        data: { slots: normalized },
      });
    }

    this.notifyContainerChanged(bx, by, bz);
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

  /** Returns the current Comparator fullness signal (`0..15`) of a Chest/Hopper at `(x, y, z)`. */
  public getContainerSignal(x: number, y: number, z: number): number {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const id = this.world.getBlock(bx, by, bz);
    if (id !== BlockId.CHEST && id !== BlockId.HOPPER) return 0;

    const entity = this.world.getBlockEntity(bx, by, bz);
    if (!entity || !Array.isArray(entity.data.slots)) return 0;
    const slots = entity.data.slots as InventorySlot[];
    const cap = id === BlockId.CHEST ? CHEST_SLOT_COUNT : HOPPER_SLOT_COUNT;
    return computeContainerSignalFromSlots(slots, cap);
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
    } else if (blockId === BlockId.PRESSURE_PLATE) {
      signal = isPlatePressed(meta) ? 15 : 0;
      strongPower = signal;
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
    } else if (blockId === BlockId.CHEST || blockId === BlockId.HOPPER) {
      signal = this.getContainerSignal(bx, by, bz);
      if (blockId === BlockId.HOPPER) {
        detail = `${isHopperLocked(meta) ? '已锁存' : '传输中'} · 满度信号 ${signal}`;
      } else {
        detail = `满度信号 ${signal}`;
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
      interactionHint: getInteractionHint(blockId, meta),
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
      case BlockId.COMPARATOR:
      case BlockId.LIGHTNING_ROD:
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
   * - ON Lever / Pressed Button attached to `(x, y, z)` (15)
   * - Pressed Pressure Plate directly ABOVE `(x, y + 1, z)` (15)
   * - Pulsing Observer outputting into `(x, y, z)` (15)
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
          if (d === Dir6.UP && isPlatePressed(nmeta)) {
            return 15;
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
        p = isPlatePressed(meta) ? 15 : 0;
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
        this.evaluateTrapdoor(x, y, z);
        break;
      case BlockId.NOTE_BLOCK:
        this.evaluateNoteBlock(x, y, z);
        break;
      case BlockId.HOPPER:
        this.evaluateHopper(x, y, z);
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

    // 1. Rear signal (direct redstone, direct container, or container behind 1 conductive solid block)
    let rear = this.getPowerEmittedInDir(bx1, y, bz1, facing as unknown as Dir6, false);
    if (backId1 === BlockId.CHEST || backId1 === BlockId.HOPPER) {
      const c1 = this.getContainerSignal(bx1, y, bz1);
      if (c1 > rear) rear = c1;
    } else if (rear < 15 && isRedstoneConductor(backId1)) {
      const bx2 = bx1 + DIR4_DX[back];
      const bz2 = bz1 + DIR4_DZ[back];
      const backId2 = this.world.getBlock(bx2, y, bz2);
      if (backId2 === BlockId.CHEST || backId2 === BlockId.HOPPER) {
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
        this.handlePistonMoveAftermath(res.affectedPositions, res.movedObservers);
      }
    } else if (!powered && extended) {
      const res = this.pistons.tryRetract(x, y, z, curTick);
      if (res.deferred) {
        this.scheduleDeduped(x, y, z, REDSTONE_TICK_GT, id, PRIORITY_NORMAL, 'piston_eval');
      } else if (res.moved) {
        this.handlePistonMoveAftermath(res.affectedPositions, res.movedObservers);
      }
    }
  }

  private handlePistonMoveAftermath(affectedPositions: readonly Vec3[], movedObservers: readonly Vec3[]): void {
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

  private evaluateTrapdoor(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const powered = this.getReceivedMechanismPower(x, y, z) > 0;
    const curOpen = isTrapdoorOpen(meta);
    if (powered !== curOpen) {
      worldSetMeta(this.world, x, y, z, setTrapdoorOpen(meta, powered));
      worldSetPower(this.world, x, y, z, powered ? 15 : 0);
      this.sound?.playDoor(true, powered);
      this.notifyObserversOfChange(x, y, z, powered ? 'trapdoor_open' : 'trapdoor_close');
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

  // --- Hopper & Container Transfer ---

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

      // 1. Push 1 item from Hopper into container in output direction (Down/N/E/S/W)
      const outDir = getHopperOutputDir(meta);
      const tx = x + DIR6_DX[outDir];
      const ty = y + DIR6_DY[outDir];
      const tz = z + DIR6_DZ[outDir];
      if (ty >= MIN_Y && ty <= MAX_Y) {
        const targetId = this.world.getBlock(tx, ty, tz);
        if (targetId === BlockId.CHEST || targetId === BlockId.HOPPER) {
          const targetSlots = this.ensureContainerEntity(tx, ty, tz, targetId);
          const targetCap = targetId === BlockId.CHEST ? CHEST_SLOT_COUNT : HOPPER_SLOT_COUNT;
          if (this.transferOneItem(slots, targetSlots, targetCap)) {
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

      // 2. Pull 1 item from container directly ABOVE `(x, y + 1, z)` into Hopper
      if (y + 1 <= MAX_Y) {
        const srcId = this.world.getBlock(x, y + 1, z);
        if (srcId === BlockId.CHEST || srcId === BlockId.HOPPER) {
          const srcSlots = this.ensureContainerEntity(x, y + 1, z, srcId);
          if (this.transferOneItem(srcSlots, slots, HOPPER_SLOT_COUNT)) {
            transferred = true;
            const srcBe = this.world.getBlockEntity(x, y + 1, z)!;
            this.world.setBlockEntity(x, y + 1, z, srcBe);
            this.notifyComparatorsOfContainer(x, y + 1, z);
            this.emitContainerUpdated(x, y + 1, z, srcId, srcSlots);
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

  private transferOneItem(
    srcSlots: InventorySlot[],
    dstSlots: InventorySlot[],
    dstCap: number,
  ): boolean {
    for (let i = 0; i < srcSlots.length; i++) {
      const src = srcSlots[i];
      if (!src || src.blockId === BlockId.AIR || src.count <= 0) continue;

      const itemId = src.blockId;

      // Prefer stacking onto existing partial stack of the same item
      let dstIdx = -1;
      for (let j = 0; j < dstCap && j < dstSlots.length; j++) {
        const dst = dstSlots[j];
        if (dst && dst.blockId === itemId && dst.count > 0 && dst.count < MAX_STACK_SIZE) {
          dstIdx = j;
          break;
        }
      }

      // Otherwise pick first empty slot
      if (dstIdx === -1) {
        for (let j = 0; j < dstCap && j < dstSlots.length; j++) {
          const dst = dstSlots[j];
          if (!dst || dst.blockId === BlockId.AIR || dst.count <= 0) {
            dstIdx = j;
            break;
          }
        }
      }

      if (dstIdx === -1) continue; // Try next source slot if this item cannot fit

      src.count -= 1;
      if (src.count <= 0) {
        src.blockId = BlockId.AIR;
        src.count = 0;
      }

      const dst = dstSlots[dstIdx];
      if (!dst || dst.blockId === BlockId.AIR || dst.count <= 0) {
        dstSlots[dstIdx] = { blockId: itemId, count: 1 };
      } else {
        dst.count += 1;
      }
      return true;
    }
    return false;
  }

  private ensureContainerEntity(
    x: number,
    y: number,
    z: number,
    blockId: BlockId.CHEST | BlockId.HOPPER,
  ): InventorySlot[] {
    const cap = blockId === BlockId.CHEST ? CHEST_SLOT_COUNT : HOPPER_SLOT_COUNT;
    const expectedType = blockId === BlockId.CHEST ? 'chest' : 'hopper';
    let entity = this.world.getBlockEntity(x, y, z);

    if (!entity || entity.type !== expectedType || !Array.isArray(entity.data.slots)) {
      const slots = createEmptySlots(cap);
      entity =
        blockId === BlockId.HOPPER
          ? { type: 'hopper', data: { slots, cooldown: 0 } }
          : { type: 'chest', data: { slots } };
      this.world.setBlockEntity(x, y, z, entity);
      return slots;
    }

    const slots = entity.data.slots as InventorySlot[];
    while (slots.length < cap) {
      slots.push({ blockId: BlockId.AIR, count: 0 });
    }
    return slots;
  }

  private emitContainerUpdated(
    x: number,
    y: number,
    z: number,
    blockId: BlockId.CHEST | BlockId.HOPPER,
    slots: readonly InventorySlot[],
  ): void {
    if (!this.callbacks.onContainerUpdated) return;
    this.callbacks.onContainerUpdated({
      kind: blockId === BlockId.CHEST ? 'chest' : 'hopper',
      pos: [x, y, z],
      title: blockId === BlockId.CHEST ? '储物箱 (27格)' : '漏斗 (5格)',
      slots: slots.map((s) => ({ blockId: s.blockId, count: s.count })),
    });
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
        return 'plate_check';
      case BlockId.REDSTONE_LAMP_LIT:
        return 'lamp_off';
      case BlockId.PISTON:
      case BlockId.STICKY_PISTON:
        return 'piston_eval';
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
    if (this.world.getBlock(x, y, z) !== BlockId.PRESSURE_PLATE) {
      this.activePlates.delete(posKey(x, y, z));
      return;
    }

    const key = posKey(x, y, z);
    const meta = this.world.getMeta(x, y, z);
    if (!isPlatePressed(meta)) {
      this.activePlates.delete(key);
      return;
    }

    // Stay pressed while player remains on the plate or within 20-tick release debounce
    const lastStep = this.activePlates.get(key) ?? -999;
    const standing = this.playerStandingPlates.has(key);
    const elapsed = currentTick - lastStep;
    if (standing || elapsed < PRESSURE_PLATE_DEBOUNCE_TICKS) {
      const remaining = standing
        ? PRESSURE_PLATE_DEBOUNCE_TICKS
        : Math.max(1, PRESSURE_PLATE_DEBOUNCE_TICKS - elapsed);
      this.scheduleDeduped(x, y, z, remaining, BlockId.PRESSURE_PLATE, PRIORITY_NORMAL, 'plate_check');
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

  private getAttachedPos(x: number, y: number, z: number, mount: number): Vec3 {
    const m = mount & 7;
    if (m >= 6) return [x, y - 1, z];
    return [x + MOUNT_ATTACH_DX[m], y + MOUNT_ATTACH_DY[m], z + MOUNT_ATTACH_DZ[m]];
  }
}
