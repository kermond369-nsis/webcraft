import type { Vec3 } from '../../core/types';
import type { TickScheduler } from '../../core/TickScheduler';
import {
  BlockId,
  isContainerBlock,
  isRedstoneConductor,
} from '../../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../../voxel/Chunk';
import type { SoundEngine } from '../../audio/SoundEngine';
import type { RedstoneNetworkSolver } from './RedstoneNetworkSolver';
import {
  DIR4_DX,
  DIR4_DZ,
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  Dir6,
  DirH,
  LAMP_OFF_DELAY_TICKS,
  MOUNT_ATTACH_DX,
  MOUNT_ATTACH_DY,
  MOUNT_ATTACH_DZ,
  PRIORITY_DIODE_INTO_DIODE,
  PRIORITY_DIODE_OFF,
  PRIORITY_DIODE_ON,
  PRIORITY_LAMP_OFF,
  PRIORITY_NORMAL,
  REDSTONE_TICK_GT,
  TORCH_BURNOUT_COOLDOWN_TICKS,
  TORCH_BURNOUT_MAX_TOGGLES,
  TORCH_BURNOUT_WINDOW_TICKS,
  getComparatorFacing,
  getEffectiveSolidPower,
  getObserverDetectFace,
  getObserverOutputFace,
  getRepeaterDelayIdx,
  getRepeaterDelayTicks,
  getRepeaterFacing,
  getSignalPower,
  getTorchMount,
  isComparatorLit,
  isComparatorSubtract,
  isObserverPulsing,
  isRepeaterLit,
  isRepeaterLocked,
  isTorchLit,
  leftDirH,
  oppositeDir6,
  oppositeDirH,
  packComparatorMeta,
  packRepeaterMeta,
  posKey,
  rightDirH,
  setObserverPulsing,
  setTorchLit,
  worldSetBlock,
  worldSetMeta,
  worldSetPower,
  type RedstoneEventCallbacks,
  type RedstoneWorldAccess,
} from './RedstoneBits';

export type DelayedComponentTickKind =
  | 'torch'
  | 'torch_recover'
  | 'repeater'
  | 'comparator'
  | 'observer_on'
  | 'observer_off'
  | 'lamp_off';

export interface DelayedComponentsHost {
  getContainerSignal(x: number, y: number, z: number): number;
  scheduleDeduped(
    x: number,
    y: number,
    z: number,
    delayTicks: number,
    blockId: BlockId,
    priority: number,
    kind: DelayedComponentTickKind,
  ): void;
  enqueueCascade(positions: readonly Vec3[]): void;
}

/**
 * Stateful Redstone torches, repeaters, comparators, observers, and lamps.
 * Scheduling and batch flushing remain owned by RedstoneEngine.
 */
export class DelayedComponents {
  private readonly world: RedstoneWorldAccess;
  private readonly scheduler: TickScheduler;
  private readonly network: RedstoneNetworkSolver;
  private readonly sound?: SoundEngine;
  private readonly getCallbacks: () => RedstoneEventCallbacks;
  private readonly host: DelayedComponentsHost;

  private readonly torchToggleHistory = new Map<string, number[]>();
  private readonly torchBurnoutUntil = new Map<string, number>();

  constructor(
    world: RedstoneWorldAccess,
    scheduler: TickScheduler,
    network: RedstoneNetworkSolver,
    sound: SoundEngine | undefined,
    getCallbacks: () => RedstoneEventCallbacks,
    host: DelayedComponentsHost,
  ) {
    this.world = world;
    this.scheduler = scheduler;
    this.network = network;
    this.sound = sound;
    this.getCallbacks = getCallbacks;
    this.host = host;
  }

  public reset(): void {
    this.torchToggleHistory.clear();
    this.torchBurnoutUntil.clear();
  }

  public clearTorchState(x: number, y: number, z: number): void {
    const key = posKey(x, y, z);
    this.torchToggleHistory.delete(key);
    this.torchBurnoutUntil.delete(key);
  }

  public isTorchBurnedOut(x: number, y: number, z: number, currentTick: number): boolean {
    return (this.torchBurnoutUntil.get(posKey(x, y, z)) ?? 0) > currentTick;
  }

  public evaluateReactiveBlock(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
  ): boolean {
    switch (blockId) {
      case BlockId.REDSTONE_TORCH:
        this.evaluateTorch(x, y, z);
        return true;
      case BlockId.REPEATER:
        this.evaluateRepeater(x, y, z);
        return true;
      case BlockId.COMPARATOR:
        this.evaluateComparator(x, y, z);
        return true;
      case BlockId.REDSTONE_LAMP:
      case BlockId.REDSTONE_LAMP_LIT:
        this.evaluateLamp(x, y, z, blockId);
        return true;
      default:
        return false;
    }
  }

  private getAttachedPos(x: number, y: number, z: number, mount: number): Vec3 {
    const normalized = mount & 7;
    if (normalized >= 6) return [x, y - 1, z];
    return [
      x + MOUNT_ATTACH_DX[normalized],
      y + MOUNT_ATTACH_DY[normalized],
      z + MOUNT_ATTACH_DZ[normalized],
    ];
  }

  private isTorchAttachedPowered(x: number, y: number, z: number, meta: number): boolean {
    const [ax, ay, az] = this.getAttachedPos(x, y, z, getTorchMount(meta));
    if (ay < MIN_Y || ay > MAX_Y) return false;
    const attachedId = this.world.getBlock(ax, ay, az);
    if (attachedId === BlockId.REDSTONE_BLOCK) return true;
    if (isRedstoneConductor(attachedId)) {
      return getEffectiveSolidPower(this.world.getPower(ax, ay, az)) > 0;
    }
    return this.network.isExternalPowerSource(ax, ay, az);
  }

  private evaluateTorch(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const currentLit = isTorchLit(meta);
    const currentTick = this.scheduler.getCurrentTick();
    const burnoutUntil = this.torchBurnoutUntil.get(posKey(x, y, z)) ?? 0;
    if (burnoutUntil > currentTick) return;

    const shouldBeLit = !this.isTorchAttachedPowered(x, y, z, meta);
    if (shouldBeLit !== currentLit) {
      this.host.scheduleDeduped(
        x,
        y,
        z,
        REDSTONE_TICK_GT,
        BlockId.REDSTONE_TORCH,
        PRIORITY_NORMAL,
        'torch',
      );
    }
  }

  public executeTorchTick(
    x: number,
    y: number,
    z: number,
    currentTick: number,
    isRecovery: boolean,
  ): void {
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

    const currentLit = isTorchLit(meta);
    const shouldBeLit = !this.isTorchAttachedPowered(x, y, z, meta);
    if (shouldBeLit === currentLit) return;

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
        this.torchBurnoutUntil.set(key, currentTick + TORCH_BURNOUT_COOLDOWN_TICKS);
        history.length = 0;

        if (currentLit) {
          worldSetMeta(this.world, x, y, z, setTorchLit(meta, false));
          worldSetPower(this.world, x, y, z, 0);
          this.notifyObserversOfChange(x, y, z, 'torch_burnout');
          this.host.enqueueCascade([[x, y, z], [x, y + 1, z]]);
        }
        this.sound?.playTorchBurnout();
        this.getCallbacks().onBurnoutSmoke?.([x + 0.5, y + 0.75, z + 0.5]);
        this.host.scheduleDeduped(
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

    worldSetMeta(this.world, x, y, z, setTorchLit(meta, shouldBeLit));
    worldSetPower(this.world, x, y, z, shouldBeLit ? 15 : 0);
    this.notifyObserversOfChange(x, y, z, shouldBeLit ? 'torch_on' : 'torch_off');
    this.host.enqueueCascade([[x, y, z], [x, y + 1, z]]);
  }

  private isSideDiodePowering(
    x: number,
    y: number,
    z: number,
    directionIntoTarget: DirH,
  ): boolean {
    const id = this.world.getBlock(x, y, z);
    if (id === BlockId.REPEATER) {
      const meta = this.world.getMeta(x, y, z);
      return isRepeaterLit(meta) && getRepeaterFacing(meta) === directionIntoTarget;
    }
    if (id === BlockId.COMPARATOR) {
      const meta = this.world.getMeta(x, y, z);
      return (
        isComparatorLit(meta) &&
        getComparatorFacing(meta) === directionIntoTarget &&
        getSignalPower(this.world.getPower(x, y, z)) > 0
      );
    }
    return false;
  }

  private computeRepeaterLocked(
    x: number,
    y: number,
    z: number,
    facing: DirH,
  ): boolean {
    const left = leftDirH(facing);
    const right = rightDirH(facing);
    return (
      this.isSideDiodePowering(
        x + DIR4_DX[left],
        y,
        z + DIR4_DZ[left],
        right,
      ) ||
      this.isSideDiodePowering(
        x + DIR4_DX[right],
        y,
        z + DIR4_DZ[right],
        left,
      )
    );
  }

  private getRepeaterRearPower(
    x: number,
    y: number,
    z: number,
    facing: DirH,
  ): number {
    const back = oppositeDirH(facing);
    return this.network.getPowerEmittedInDir(
      x + DIR4_DX[back],
      y,
      z + DIR4_DZ[back],
      facing as unknown as Dir6,
      false,
    );
  }

  private isFrontDiode(
    x: number,
    y: number,
    z: number,
    facing: DirH,
  ): boolean {
    const frontId = this.world.getBlock(
      x + DIR4_DX[facing],
      y,
      z + DIR4_DZ[facing],
    );
    return frontId === BlockId.REPEATER || frontId === BlockId.COMPARATOR;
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
      this.notifyObserversOfChange(
        x,
        y,
        z,
        isLockedNow ? 'repeater_lock' : 'repeater_unlock',
      );
    }

    if (isLockedNow) return;

    const currentLit = isRepeaterLit(meta);
    const shouldBeLit = this.getRepeaterRearPower(x, y, z, facing) > 0;
    if (shouldBeLit !== currentLit) {
      const delay = getRepeaterDelayTicks(meta);
      const priority = this.isFrontDiode(x, y, z, facing)
        ? PRIORITY_DIODE_INTO_DIODE
        : shouldBeLit
          ? PRIORITY_DIODE_ON
          : PRIORITY_DIODE_OFF;
      this.host.scheduleDeduped(
        x,
        y,
        z,
        delay,
        BlockId.REPEATER,
        priority,
        'repeater',
      );
    }
  }

  public executeRepeaterTick(x: number, y: number, z: number): void {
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
          packRepeaterMeta(
            facing,
            getRepeaterDelayIdx(meta),
            isRepeaterLit(meta),
            true,
          ),
        );
      }
      return;
    }

    const currentLit = isRepeaterLit(meta);
    const rearPowered = this.getRepeaterRearPower(x, y, z, facing) > 0;
    const delay = getRepeaterDelayTicks(meta);
    const frontPos: Vec3 = [
      x + DIR4_DX[facing],
      y,
      z + DIR4_DZ[facing],
    ];

    if (currentLit) {
      if (!rearPowered) {
        worldSetMeta(
          this.world,
          x,
          y,
          z,
          packRepeaterMeta(facing, getRepeaterDelayIdx(meta), false, false),
        );
        worldSetPower(this.world, x, y, z, 0);
        this.notifyObserversOfChange(x, y, z, 'repeater_off');
        this.host.enqueueCascade([[x, y, z], frontPos]);
      }
    } else {
      worldSetMeta(
        this.world,
        x,
        y,
        z,
        packRepeaterMeta(facing, getRepeaterDelayIdx(meta), true, false),
      );
      worldSetPower(this.world, x, y, z, 15);
      this.notifyObserversOfChange(x, y, z, 'repeater_on');
      this.host.enqueueCascade([[x, y, z], frontPos]);

      if (!rearPowered) {
        const priority = this.isFrontDiode(x, y, z, facing)
          ? PRIORITY_DIODE_INTO_DIODE
          : PRIORITY_DIODE_OFF;
        this.host.scheduleDeduped(
          x,
          y,
          z,
          delay,
          BlockId.REPEATER,
          priority,
          'repeater',
        );
      }
    }
  }

  private getComparatorSidePower(
    x: number,
    y: number,
    z: number,
    directionIntoComparator: DirH,
  ): number {
    const id = this.world.getBlock(x, y, z);
    switch (id) {
      case BlockId.REDSTONE_DUST:
        return getSignalPower(this.world.getPower(x, y, z));
      case BlockId.REDSTONE_BLOCK:
        return 15;
      case BlockId.REPEATER: {
        const meta = this.world.getMeta(x, y, z);
        return isRepeaterLit(meta) && getRepeaterFacing(meta) === directionIntoComparator
          ? 15
          : 0;
      }
      case BlockId.COMPARATOR: {
        const meta = this.world.getMeta(x, y, z);
        return isComparatorLit(meta) &&
          getComparatorFacing(meta) === directionIntoComparator
          ? getSignalPower(this.world.getPower(x, y, z))
          : 0;
      }
      default:
        return 0;
    }
  }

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

  private computeComparatorOutput(
    x: number,
    y: number,
    z: number,
    meta: number,
  ): number {
    const facing = getComparatorFacing(meta);
    const back = oppositeDirH(facing);
    const bx1 = x + DIR4_DX[back];
    const bz1 = z + DIR4_DZ[back];
    const backId1 = this.world.getBlock(bx1, y, bz1);

    let rear = this.network.getPowerEmittedInDir(
      bx1,
      y,
      bz1,
      facing as unknown as Dir6,
      false,
    );
    if (backId1 === BlockId.SCULK_SENSOR || backId1 === BlockId.LECTERN) {
      rear = this.host.getContainerSignal(bx1, y, bz1);
    } else if (this.isComparatorReadable(backId1)) {
      const directSignal = this.host.getContainerSignal(bx1, y, bz1);
      if (directSignal > rear) rear = directSignal;
    } else if (rear < 15 && isRedstoneConductor(backId1)) {
      const bx2 = bx1 + DIR4_DX[back];
      const bz2 = bz1 + DIR4_DZ[back];
      const backId2 = this.world.getBlock(bx2, y, bz2);
      if (this.isComparatorReadable(backId2)) {
        rear = this.host.getContainerSignal(bx2, y, bz2);
      }
    }

    const left = leftDirH(facing);
    const right = rightDirH(facing);
    const sideLeft = this.getComparatorSidePower(
      x + DIR4_DX[left],
      y,
      z + DIR4_DZ[left],
      right,
    );
    const sideRight = this.getComparatorSidePower(
      x + DIR4_DX[right],
      y,
      z + DIR4_DZ[right],
      left,
    );
    const side = sideLeft > sideRight ? sideLeft : sideRight;

    if (isComparatorSubtract(meta)) {
      return rear > side ? rear - side : 0;
    }
    return rear >= side ? rear : 0;
  }

  public evaluateComparator(x: number, y: number, z: number): void {
    const meta = this.world.getMeta(x, y, z);
    const facing = getComparatorFacing(meta);
    const currentOutput = isComparatorLit(meta)
      ? getSignalPower(this.world.getPower(x, y, z))
      : 0;
    const targetOutput = this.computeComparatorOutput(x, y, z, meta);

    if (targetOutput !== currentOutput) {
      const priority = this.isFrontDiode(x, y, z, facing)
        ? PRIORITY_DIODE_INTO_DIODE
        : targetOutput === 0
          ? PRIORITY_DIODE_OFF
          : PRIORITY_DIODE_ON;
      this.host.scheduleDeduped(
        x,
        y,
        z,
        REDSTONE_TICK_GT,
        BlockId.COMPARATOR,
        priority,
        'comparator',
      );
    }
  }

  public executeComparatorTick(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.COMPARATOR) return;
    const meta = this.world.getMeta(x, y, z);
    const facing = getComparatorFacing(meta);
    const currentOutput = isComparatorLit(meta)
      ? getSignalPower(this.world.getPower(x, y, z))
      : 0;
    const targetOutput = this.computeComparatorOutput(x, y, z, meta);
    if (targetOutput === currentOutput) return;

    const nextMeta = packComparatorMeta(
      facing,
      isComparatorSubtract(meta),
      targetOutput > 0,
    );
    worldSetMeta(this.world, x, y, z, nextMeta);
    worldSetPower(this.world, x, y, z, targetOutput);
    this.notifyObserversOfChange(x, y, z, 'comparator_out');
    this.host.enqueueCascade([
      [x, y, z],
      [x + DIR4_DX[facing], y, z + DIR4_DZ[facing]],
    ]);
  }

  public notifyComparatorsOfContainer(
    cx: number,
    cy: number,
    cz: number,
  ): void {
    for (let direction = 0; direction < 4; direction++) {
      const x1 = cx + DIR4_DX[direction];
      const z1 = cz + DIR4_DZ[direction];
      const id1 = this.world.getBlock(x1, cy, z1);
      if (id1 === BlockId.COMPARATOR) {
        this.evaluateComparator(x1, cy, z1);
      } else if (isRedstoneConductor(id1)) {
        const x2 = x1 + DIR4_DX[direction];
        const z2 = z1 + DIR4_DZ[direction];
        if (this.world.getBlock(x2, cy, z2) === BlockId.COMPARATOR) {
          this.evaluateComparator(x2, cy, z2);
        }
      }
    }
  }

  public notifyObserversOfChange(
    x: number,
    y: number,
    z: number,
    _reason: string,
  ): void {
    for (let direction = 0; direction < 6; direction++) {
      const ox = x + DIR6_DX[direction];
      const oy = y + DIR6_DY[direction];
      const oz = z + DIR6_DZ[direction];
      if (oy < MIN_Y || oy > MAX_Y) continue;
      if (this.world.getBlock(ox, oy, oz) !== BlockId.OBSERVER) continue;

      const observerMeta = this.world.getMeta(ox, oy, oz);
      if (
        getObserverDetectFace(observerMeta) === oppositeDir6(direction) &&
        !isObserverPulsing(observerMeta)
      ) {
        this.host.scheduleDeduped(
          ox,
          oy,
          oz,
          REDSTONE_TICK_GT,
          BlockId.OBSERVER,
          PRIORITY_NORMAL,
          'observer_on',
        );
      }
    }
  }

  public executeObserverOn(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.OBSERVER) return;
    const meta = this.world.getMeta(x, y, z);
    if (isObserverPulsing(meta)) return;

    worldSetMeta(this.world, x, y, z, setObserverPulsing(meta, true));
    worldSetPower(this.world, x, y, z, 15);
    this.host.scheduleDeduped(
      x,
      y,
      z,
      REDSTONE_TICK_GT,
      BlockId.OBSERVER,
      PRIORITY_NORMAL,
      'observer_off',
    );
    this.notifyObserversOfChange(x, y, z, 'observer_pulse_on');

    const outputFace = getObserverOutputFace(meta);
    this.host.enqueueCascade([
      [x, y, z],
      [
        x + DIR6_DX[outputFace],
        y + DIR6_DY[outputFace],
        z + DIR6_DZ[outputFace],
      ],
    ]);
  }

  public executeObserverOff(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.OBSERVER) return;
    const meta = this.world.getMeta(x, y, z);
    if (!isObserverPulsing(meta)) return;

    worldSetMeta(this.world, x, y, z, setObserverPulsing(meta, false));
    worldSetPower(this.world, x, y, z, 0);
    this.notifyObserversOfChange(x, y, z, 'observer_pulse_off');

    const outputFace = getObserverOutputFace(meta);
    this.host.enqueueCascade([
      [x, y, z],
      [
        x + DIR6_DX[outputFace],
        y + DIR6_DY[outputFace],
        z + DIR6_DZ[outputFace],
      ],
    ]);
  }

  private evaluateLamp(
    x: number,
    y: number,
    z: number,
    currentId: BlockId,
  ): void {
    const powered = this.network.getReceivedMechanismPower(x, y, z) > 0;
    if (powered) {
      if (currentId === BlockId.REDSTONE_LAMP) {
        const currentPowerByte = this.world.getPower(x, y, z);
        worldSetBlock(this.world, x, y, z, BlockId.REDSTONE_LAMP_LIT, 0);
        worldSetPower(this.world, x, y, z, currentPowerByte);
        this.notifyObserversOfChange(x, y, z, 'lamp_on');
      }
    } else if (currentId === BlockId.REDSTONE_LAMP_LIT) {
      this.host.scheduleDeduped(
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

  public executeLampOff(x: number, y: number, z: number): void {
    if (this.world.getBlock(x, y, z) !== BlockId.REDSTONE_LAMP_LIT) return;
    if (this.network.getReceivedMechanismPower(x, y, z) > 0) return;

    const currentPowerByte = this.world.getPower(x, y, z);
    worldSetBlock(this.world, x, y, z, BlockId.REDSTONE_LAMP, 0);
    worldSetPower(this.world, x, y, z, currentPowerByte);
    this.notifyObserversOfChange(x, y, z, 'lamp_off');
  }
}
