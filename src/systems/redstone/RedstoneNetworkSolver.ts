import type { Vec3 } from '../../core/types';
import {
  BlockId,
  isOpaque,
  isRedstoneConductor,
  isSolid,
} from '../../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../../voxel/Chunk';
import {
  DIR4_DX,
  DIR4_DZ,
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  Dir6,
  DirH,
  DustConn,
  dustPointsInDir,
  getButtonMount,
  getComparatorFacing,
  getEffectiveSolidPower,
  getLeverMount,
  getLightningRodAttachDir6,
  getMountAttachDir6,
  getObserverOutputFace,
  getRepeaterFacing,
  getSignalPower,
  getStrongPower,
  getTorchMount,
  getTripwireHookFacing,
  getWeakPower,
  isButtonPressed,
  isComparatorLit,
  isLecternPulsing,
  isLeverOn,
  isLightningRodEnergized,
  isObserverPulsing,
  isPlatePressed,
  isRailPowered,
  isRepeaterLit,
  isSculkSensorActive,
  isTorchLit,
  isTripwireHookPowered,
  oppositeDir6,
  oppositeDirH,
  packDustMeta,
  packSolidPower,
  posKey,
  worldSetMeta,
  worldSetPower,
  type ExternalPowerProvider,
  type RedstoneWorldAccess,
} from './RedstoneBits';

const MAX_DUST_SOLVE_NODES = 4096;
const MAX_CASCADE_ITERATIONS = 24;

interface DustNode {
  x: number;
  y: number;
  z: number;
  key: string;
  oldPower: number;
  newPower: number;
}

export interface RedstoneNetworkHost {
  notifyObserversOfChange(x: number, y: number, z: number, reason: string): void;
  evaluateReactiveBlock(x: number, y: number, z: number): void;
  getTargetPower(x: number, y: number, z: number): number;
  isTrappedChestOpen(x: number, y: number, z: number): boolean;
}

/**
 * Incremental local solver for dust topology, strong/weak power, and reactive dispatch.
 * All world mutations are queued through the engine's outer runInBatch boundary.
 */
export class RedstoneNetworkSolver {
  private readonly world: RedstoneWorldAccess;
  private readonly host: RedstoneNetworkHost;

  private readonly externalStrongOverrides = new Map<string, number>();
  private readonly externalProviders: ExternalPowerProvider[] = [];
  private readonly cascadeDirty = new Map<string, Vec3>();
  private solvingNetwork = false;

  constructor(world: RedstoneWorldAccess, host: RedstoneNetworkHost) {
    this.world = world;
    this.host = host;
  }

  public reset(): void {
    this.externalStrongOverrides.clear();
    this.cascadeDirty.clear();
    this.solvingNetwork = false;
  }

  public registerExternalPowerProvider(provider: ExternalPowerProvider): void {
    if (!this.externalProviders.includes(provider)) {
      this.externalProviders.push(provider);
    }
  }

  public setExternalStrongOverride(x: number, y: number, z: number, strength: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const clamped = Math.max(0, Math.min(15, Math.floor(strength)));
    const key = posKey(bx, by, bz);
    const previous = this.externalStrongOverrides.get(key) ?? 0;
    if (previous === clamped) return false;

    if (clamped === 0) {
      this.externalStrongOverrides.delete(key);
    } else {
      this.externalStrongOverrides.set(key, clamped);
    }
    return true;
  }

  public isExternalPowerSource(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if ((this.externalStrongOverrides.get(posKey(bx, by, bz)) ?? 0) > 0) return true;
    for (let i = 0; i < this.externalProviders.length; i++) {
      const provider = this.externalProviders[i];
      if (provider.getStrongPowerInto && provider.getStrongPowerInto(bx, by, bz) > 0) {
        return true;
      }
      if (provider.getDirectPower) {
        for (let direction = 0; direction < 6; direction++) {
          if (provider.getDirectPower(bx, by, bz, direction as Dir6) > 0) {
            return true;
          }
        }
      }
    }
    return false;
  }

  public hasPendingCascade(): boolean {
    return this.cascadeDirty.size > 0;
  }

  public enqueueCascade(positions: readonly Vec3[]): void {
    for (let i = 0; i < positions.length; i++) {
      const [x, y, z] = positions[i];
      if (y < MIN_Y || y > MAX_Y) continue;
      this.cascadeDirty.set(posKey(x, y, z), [x, y, z]);
    }
  }

  /**
   * Solves strong power, dust topology and BFS, weak power, then reactive components
   * strictly within the locally affected region around `initialDirty`.
   */
  public solveNetwork(initialDirty: readonly Vec3[]): void {
    this.enqueueCascade(initialDirty);
    if (this.solvingNetwork) return;

    this.solvingNetwork = true;
    try {
      let iteration = 0;
      while (this.cascadeDirty.size > 0 && iteration < MAX_CASCADE_ITERATIONS) {
        iteration++;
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
              const key = posKey(nx, ny, nz);
              if (!localDustSeeds.has(key)) {
                localDustSeeds.set(key, [nx, ny, nz]);
              }
            } else if (isRedstoneConductor(id)) {
              const key = posKey(nx, ny, nz);
              if (!localSolidCandidates.has(key)) {
                localSolidCandidates.set(key, [nx, ny, nz]);
              }
            }
          }
        }
      }
    }

    for (const [key, [x, y, z]] of localDustSeeds) {
      const nextMeta = this.computeDustMeta(x, y, z);
      const previousMeta = this.world.getMeta(x, y, z);
      if (nextMeta !== previousMeta) {
        worldSetMeta(this.world, x, y, z, nextMeta);
        dustMetaChanged.set(key, [x, y, z]);
        recordChanged(x, y, z);
        this.host.notifyObserversOfChange(x, y, z, 'dust_shape');
      }
    }

    for (const [, [x, y, z]] of localSolidCandidates) {
      const oldByte = this.world.getPower(x, y, z);
      const oldStrong = getStrongPower(oldByte);
      const oldWeak = getWeakPower(oldByte);
      const nextStrong = this.computeSolidStrongPower(x, y, z);
      if (nextStrong !== oldStrong) {
        worldSetPower(this.world, x, y, z, packSolidPower(oldWeak, nextStrong));
        recordChanged(x, y, z);

        for (let direction = 0; direction < 6; direction++) {
          const ax = x + DIR6_DX[direction];
          const ay = y + DIR6_DY[direction];
          const az = z + DIR6_DZ[direction];
          if (
            ay >= MIN_Y &&
            ay <= MAX_Y &&
            this.world.getBlock(ax, ay, az) === BlockId.REDSTONE_DUST
          ) {
            localDustSeeds.set(posKey(ax, ay, az), [ax, ay, az]);
          }
        }
      }
    }

    const dustNodes = new Map<string, DustNode>();
    const collectQueue: DustNode[] = [];

    const addDustNode = (x: number, y: number, z: number): DustNode | null => {
      if (y < MIN_Y || y > MAX_Y) return null;
      if (dustNodes.size >= MAX_DUST_SOLVE_NODES) return null;
      const key = posKey(x, y, z);
      const existing = dustNodes.get(key);
      if (existing) return existing;
      if (this.world.getBlock(x, y, z) !== BlockId.REDSTONE_DUST) return null;
      const node: DustNode = {
        x,
        y,
        z,
        key,
        oldPower: getSignalPower(this.world.getPower(x, y, z)),
        newPower: 0,
      };
      dustNodes.set(key, node);
      return node;
    };

    for (const [, [x, y, z]] of localDustSeeds) {
      const node = addDustNode(x, y, z);
      if (node) collectQueue.push(node);
    }

    let queueHead = 0;
    while (queueHead < collectQueue.length && dustNodes.size < MAX_DUST_SOLVE_NODES) {
      const current = collectQueue[queueHead++];
      this.forEachConnectedDustNeighbor(current.x, current.y, current.z, true, (nx, ny, nz) => {
        const neighborKey = posKey(nx, ny, nz);
        if (dustNodes.has(neighborKey)) return;
        const neighborPower = getSignalPower(this.world.getPower(nx, ny, nz));
        if (neighborPower > 0 || current.oldPower > 0) {
          const node = addDustNode(nx, ny, nz);
          if (node && neighborPower > 0) {
            collectQueue.push(node);
          }
        }
      });
    }

    const buckets: DustNode[][] = new Array(16);
    for (let i = 0; i < 16; i++) buckets[i] = [];

    for (const node of dustNodes.values()) {
      let seed = this.computeDirectDustPower(node.x, node.y, node.z);

      this.forEachIncomingDustNeighbor(node.x, node.y, node.z, (nx, ny, nz) => {
        if (dustNodes.has(posKey(nx, ny, nz))) return;
        const externalPower = getSignalPower(this.world.getPower(nx, ny, nz));
        if (externalPower - 1 > seed) {
          seed = externalPower - 1;
        }
      });

      if (seed > 0) {
        node.newPower = seed;
        buckets[seed].push(node);
      }
    }

    for (let level = 15; level >= 2; level--) {
      const bucket = buckets[level];
      let bucketIndex = 0;
      while (bucketIndex < bucket.length) {
        const current = bucket[bucketIndex++];
        if (current.newPower !== level) continue;

        const nextLevel = level - 1;
        this.forEachOutgoingDustNeighbor(current.x, current.y, current.z, (nx, ny, nz) => {
          const neighborKey = posKey(nx, ny, nz);
          let target = dustNodes.get(neighborKey);
          if (!target) {
            const currentExternalPower = getSignalPower(this.world.getPower(nx, ny, nz));
            if (nextLevel <= currentExternalPower) return;
            target = addDustNode(nx, ny, nz) ?? undefined;
            if (!target) return;
          }
          if (nextLevel > target.newPower) {
            target.newPower = nextLevel;
            buckets[nextLevel].push(target);
          }
        });
      }
    }

    const weakSolidCandidates = new Map<string, Vec3>(localSolidCandidates);

    const addAdjacentSolidsOfDust = (dustX: number, dustY: number, dustZ: number): void => {
      if (
        dustY - 1 >= MIN_Y &&
        isRedstoneConductor(this.world.getBlock(dustX, dustY - 1, dustZ))
      ) {
        weakSolidCandidates.set(posKey(dustX, dustY - 1, dustZ), [dustX, dustY - 1, dustZ]);
      }
      for (let direction = 0; direction < 4; direction++) {
        const sx = dustX + DIR4_DX[direction];
        const sz = dustZ + DIR4_DZ[direction];
        if (isRedstoneConductor(this.world.getBlock(sx, dustY, sz))) {
          weakSolidCandidates.set(posKey(sx, dustY, sz), [sx, dustY, sz]);
        }
      }
    };

    for (const node of dustNodes.values()) {
      const metaChanged = dustMetaChanged.has(node.key);
      if (node.newPower !== node.oldPower) {
        worldSetPower(this.world, node.x, node.y, node.z, node.newPower);
        recordChanged(node.x, node.y, node.z);
        addAdjacentSolidsOfDust(node.x, node.y, node.z);
        this.host.notifyObserversOfChange(node.x, node.y, node.z, 'dust_power');
      } else if (metaChanged) {
        addAdjacentSolidsOfDust(node.x, node.y, node.z);
      }
    }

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

    const reactiveCandidates = new Map<string, Vec3>();
    const markReactive = (rx: number, ry: number, rz: number): void => {
      if (ry < MIN_Y || ry > MAX_Y) return;
      reactiveCandidates.set(posKey(rx, ry, rz), [rx, ry, rz]);
    };

    for (const [, [cx, cy, cz]] of changedPositions) {
      markReactive(cx, cy, cz);
      for (let direction = 0; direction < 6; direction++) {
        markReactive(
          cx + DIR6_DX[direction],
          cy + DIR6_DY[direction],
          cz + DIR6_DZ[direction],
        );
      }
      if (cy - 1 >= MIN_Y) {
        const belowId = this.world.getBlock(cx, cy - 1, cz);
        if (belowId === BlockId.IRON_DOOR || belowId === BlockId.OAK_DOOR) {
          markReactive(cx, cy - 1, cz);
        }
      }
      for (let direction = 0; direction < 4; direction++) {
        const x2 = cx + DIR4_DX[direction] * 2;
        const z2 = cz + DIR4_DZ[direction] * 2;
        if (this.world.getBlock(x2, cy, z2) === BlockId.COMPARATOR) {
          markReactive(x2, cy, z2);
        }
      }
    }

    for (const [, [rx, ry, rz]] of reactiveCandidates) {
      this.host.evaluateReactiveBlock(rx, ry, rz);
    }
  }

  public computeDustMeta(x: number, y: number, z: number): number {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));
    let north = DustConn.NONE;
    let east = DustConn.NONE;
    let south = DustConn.NONE;
    let west = DustConn.NONE;

    for (let direction = 0; direction < 4; direction++) {
      const nx = x + DIR4_DX[direction];
      const nz = z + DIR4_DZ[direction];
      const sideId = this.world.getBlock(nx, y, nz);
      const sideMeta = this.world.getMeta(nx, y, nz);

      let connection = DustConn.NONE;
      if (
        !aboveSelfOpaque &&
        isSolid(sideId) &&
        y + 1 <= MAX_Y &&
        this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST
      ) {
        connection = DustConn.UP;
      } else if (
        this.doesDustConnectHorizontally(sideId, sideMeta, direction as DirH)
      ) {
        connection = DustConn.SIDE;
      } else if (
        !isOpaque(sideId) &&
        y - 1 >= MIN_Y &&
        this.world.getBlock(nx, y - 1, nz) === BlockId.REDSTONE_DUST
      ) {
        connection = DustConn.SIDE;
      }

      if (direction === DirH.NORTH) north = connection;
      else if (direction === DirH.EAST) east = connection;
      else if (direction === DirH.SOUTH) south = connection;
      else west = connection;
    }

    return packDustMeta(north, east, south, west);
  }

  private doesDustConnectHorizontally(
    blockId: BlockId,
    meta: number,
    dirFromDust: DirH,
  ): boolean {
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
        const facing = getRepeaterFacing(meta);
        return facing === dirFromDust || facing === oppositeDirH(dirFromDust);
      }

      case BlockId.OBSERVER: {
        const outputFace = getObserverOutputFace(meta);
        return outputFace === (oppositeDirH(dirFromDust) as unknown as Dir6);
      }

      default:
        return false;
    }
  }

  private forEachOutgoingDustNeighbor(
    x: number,
    y: number,
    z: number,
    visit: (nx: number, ny: number, nz: number) => void,
  ): void {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));
    const canStepDown =
      y - 1 >= MIN_Y && isRedstoneConductor(this.world.getBlock(x, y - 1, z));

    for (let direction = 0; direction < 4; direction++) {
      const nx = x + DIR4_DX[direction];
      const nz = z + DIR4_DZ[direction];
      const sideId = this.world.getBlock(nx, y, nz);

      if (sideId === BlockId.REDSTONE_DUST) {
        visit(nx, y, nz);
        continue;
      }

      if (
        !aboveSelfOpaque &&
        y + 1 <= MAX_Y &&
        this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST
      ) {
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

  private forEachIncomingDustNeighbor(
    x: number,
    y: number,
    z: number,
    visit: (nx: number, ny: number, nz: number) => void,
  ): void {
    const aboveSelfOpaque = y + 1 <= MAX_Y && isOpaque(this.world.getBlock(x, y + 1, z));

    for (let direction = 0; direction < 4; direction++) {
      const nx = x + DIR4_DX[direction];
      const nz = z + DIR4_DZ[direction];
      const sideId = this.world.getBlock(nx, y, nz);

      if (sideId === BlockId.REDSTONE_DUST) {
        visit(nx, y, nz);
        continue;
      }

      if (
        !aboveSelfOpaque &&
        isRedstoneConductor(sideId) &&
        y + 1 <= MAX_Y &&
        this.world.getBlock(nx, y + 1, nz) === BlockId.REDSTONE_DUST
      ) {
        visit(nx, y + 1, nz);
      }

      if (
        !isOpaque(sideId) &&
        y - 1 >= MIN_Y &&
        this.world.getBlock(nx, y - 1, nz) === BlockId.REDSTONE_DUST
      ) {
        visit(nx, y - 1, nz);
      }
    }
  }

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

  private computeSolidStrongPower(x: number, y: number, z: number): number {
    let maxStrong = this.externalStrongOverrides.get(posKey(x, y, z)) ?? 0;

    for (let i = 0; i < this.externalProviders.length; i++) {
      const provider = this.externalProviders[i];
      if (provider.getStrongPowerInto) {
        const value = provider.getStrongPowerInto(x, y, z);
        if (value > maxStrong) maxStrong = value;
      }
    }
    if (maxStrong >= 15) return 15;

    for (let direction = 0; direction < 6; direction++) {
      const nx = x + DIR6_DX[direction];
      const ny = y + DIR6_DY[direction];
      const nz = z + DIR6_DZ[direction];
      if (ny < MIN_Y || ny > MAX_Y) continue;

      const neighborId = this.world.getBlock(nx, ny, nz);
      const neighborMeta = this.world.getMeta(nx, ny, nz);
      const directionIntoSelf = oppositeDir6(direction);

      switch (neighborId) {
        case BlockId.REPEATER:
          if (
            direction < 4 &&
            isRepeaterLit(neighborMeta) &&
            (getRepeaterFacing(neighborMeta) as number) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.COMPARATOR:
          if (
            direction < 4 &&
            isComparatorLit(neighborMeta) &&
            (getComparatorFacing(neighborMeta) as number) === directionIntoSelf
          ) {
            const power = getSignalPower(this.world.getPower(nx, ny, nz));
            if (power > maxStrong) maxStrong = power;
          }
          break;

        case BlockId.REDSTONE_TORCH:
          if (direction === Dir6.DOWN && isTorchLit(neighborMeta)) {
            return 15;
          }
          break;

        case BlockId.LEVER:
          if (
            isLeverOn(neighborMeta) &&
            getMountAttachDir6(getLeverMount(neighborMeta)) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.STONE_BUTTON:
        case BlockId.OAK_BUTTON:
          if (
            isButtonPressed(neighborMeta) &&
            getMountAttachDir6(getButtonMount(neighborMeta)) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.PRESSURE_PLATE:
        case BlockId.OAK_PRESSURE_PLATE:
        case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
        case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
          if (direction === Dir6.UP && isPlatePressed(neighborMeta)) {
            const power = getSignalPower(this.world.getPower(nx, ny, nz)) || 15;
            if (power > maxStrong) maxStrong = power;
          }
          break;

        case BlockId.TRAPPED_CHEST:
          if (
            direction === Dir6.UP &&
            this.host.isTrappedChestOpen(nx, ny, nz)
          ) {
            if (1 > maxStrong) maxStrong = 1;
          }
          break;

        case BlockId.TRIPWIRE_HOOK:
          if (
            direction < 4 &&
            isTripwireHookPowered(neighborMeta) &&
            (oppositeDirH(getTripwireHookFacing(neighborMeta)) as number) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.DETECTOR_RAIL:
          if (direction === Dir6.UP && isRailPowered(neighborMeta)) {
            return 15;
          }
          break;

        case BlockId.LECTERN:
          if (direction === Dir6.UP && isLecternPulsing(neighborMeta)) {
            return 15;
          }
          break;

        case BlockId.SCULK_SENSOR:
          if (direction === Dir6.UP && isSculkSensorActive(neighborMeta)) {
            const power = getSignalPower(this.world.getPower(nx, ny, nz));
            if (power > maxStrong) maxStrong = power;
          }
          break;

        case BlockId.OBSERVER:
          if (
            isObserverPulsing(neighborMeta) &&
            getObserverOutputFace(neighborMeta) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        case BlockId.LIGHTNING_ROD:
          if (
            isLightningRodEnergized(neighborMeta) &&
            getLightningRodAttachDir6(neighborMeta) === directionIntoSelf
          ) {
            return 15;
          }
          break;

        default: {
          const external = this.getExternalDirectPower(nx, ny, nz, directionIntoSelf);
          if (external > maxStrong) maxStrong = external;
          break;
        }
      }
    }

    return maxStrong > 15 ? 15 : maxStrong;
  }

  private computeSolidWeakPower(x: number, y: number, z: number): number {
    let maxWeak = 0;
    if (
      y + 1 <= MAX_Y &&
      this.world.getBlock(x, y + 1, z) === BlockId.REDSTONE_DUST
    ) {
      const power = getSignalPower(this.world.getPower(x, y + 1, z));
      if (power > maxWeak) maxWeak = power;
    }

    for (let direction = 0; direction < 4; direction++) {
      const nx = x + DIR4_DX[direction];
      const nz = z + DIR4_DZ[direction];
      if (this.world.getBlock(nx, y, nz) === BlockId.REDSTONE_DUST) {
        const dustMeta = this.world.getMeta(nx, y, nz);
        const dirFromDustIntoSolid = oppositeDirH(direction);
        if (dustPointsInDir(dustMeta, dirFromDustIntoSolid)) {
          const power = getSignalPower(this.world.getPower(nx, y, nz));
          if (power > maxWeak) maxWeak = power;
        }
      }
    }
    return maxWeak;
  }

  private computeDirectDustPower(x: number, y: number, z: number): number {
    let maxPower = 0;
    for (let direction = 0; direction < 6; direction++) {
      const nx = x + DIR6_DX[direction];
      const ny = y + DIR6_DY[direction];
      const nz = z + DIR6_DZ[direction];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const power = this.getPowerEmittedInDir(nx, ny, nz, oppositeDir6(direction), true);
      if (power > maxPower) maxPower = power;
      if (maxPower >= 15) return 15;
    }
    return maxPower;
  }

  public getPowerEmittedInDir(
    sx: number,
    sy: number,
    sz: number,
    dirToReceiver: Dir6,
    forDust: boolean,
  ): number {
    if (sy < MIN_Y || sy > MAX_Y) return 0;

    const external = this.getExternalDirectPower(sx, sy, sz, dirToReceiver);
    const id = this.world.getBlock(sx, sy, sz);
    const meta = this.world.getMeta(sx, sy, sz);

    let power = 0;
    switch (id) {
      case BlockId.REDSTONE_BLOCK:
        power = 15;
        break;

      case BlockId.REDSTONE_DUST:
        if (!forDust) {
          if (dirToReceiver === Dir6.DOWN) {
            power = getSignalPower(this.world.getPower(sx, sy, sz));
          } else if (
            dirToReceiver < 4 &&
            dustPointsInDir(meta, dirToReceiver as unknown as DirH)
          ) {
            power = getSignalPower(this.world.getPower(sx, sy, sz));
          }
        }
        break;

      case BlockId.REDSTONE_TORCH:
        if (
          isTorchLit(meta) &&
          getMountAttachDir6(getTorchMount(meta)) !== dirToReceiver
        ) {
          power = 15;
        }
        break;

      case BlockId.LEVER:
        power = isLeverOn(meta) ? 15 : 0;
        break;

      case BlockId.STONE_BUTTON:
      case BlockId.OAK_BUTTON:
        power = isButtonPressed(meta) ? 15 : 0;
        break;

      case BlockId.PRESSURE_PLATE:
      case BlockId.OAK_PRESSURE_PLATE:
      case BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE:
      case BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE:
        power = isPlatePressed(meta)
          ? getSignalPower(this.world.getPower(sx, sy, sz)) || 15
          : 0;
        break;

      case BlockId.DAYLIGHT_DETECTOR:
        power = getSignalPower(this.world.getPower(sx, sy, sz));
        break;

      case BlockId.TARGET: {
        const byte = this.world.getPower(sx, sy, sz);
        const solidPower = forDust ? getStrongPower(byte) : getEffectiveSolidPower(byte);
        const targetPower = this.host.getTargetPower(sx, sy, sz);
        power = targetPower > solidPower ? targetPower : solidPower;
        break;
      }

      case BlockId.TRAPPED_CHEST:
        power = this.host.isTrappedChestOpen(sx, sy, sz) ? 1 : 0;
        break;

      case BlockId.TRIPWIRE_HOOK:
        power = isTripwireHookPowered(meta) ? 15 : 0;
        break;

      case BlockId.DETECTOR_RAIL:
        power = isRailPowered(meta) ? 15 : 0;
        break;

      case BlockId.LECTERN:
        power = isLecternPulsing(meta) ? 15 : 0;
        break;

      case BlockId.SCULK_SENSOR:
        power = isSculkSensorActive(meta)
          ? getSignalPower(this.world.getPower(sx, sy, sz))
          : 0;
        break;

      case BlockId.REPEATER:
        if (
          isRepeaterLit(meta) &&
          (getRepeaterFacing(meta) as number) === dirToReceiver
        ) {
          power = 15;
        }
        break;

      case BlockId.COMPARATOR:
        if (
          isComparatorLit(meta) &&
          (getComparatorFacing(meta) as number) === dirToReceiver
        ) {
          power = getSignalPower(this.world.getPower(sx, sy, sz));
        }
        break;

      case BlockId.OBSERVER:
        if (
          isObserverPulsing(meta) &&
          getObserverOutputFace(meta) === dirToReceiver
        ) {
          power = 15;
        }
        break;

      case BlockId.LIGHTNING_ROD:
        power = isLightningRodEnergized(meta) ? 15 : 0;
        break;

      default:
        if (isRedstoneConductor(id)) {
          const byte = this.world.getPower(sx, sy, sz);
          power = forDust ? getStrongPower(byte) : getEffectiveSolidPower(byte);
        }
        break;
    }

    return power > external ? power : external;
  }

  private getExternalDirectPower(
    sx: number,
    sy: number,
    sz: number,
    dirToReceiver: Dir6,
  ): number {
    let maxPower = this.externalStrongOverrides.get(posKey(sx, sy, sz)) ?? 0;
    for (let i = 0; i < this.externalProviders.length; i++) {
      const provider = this.externalProviders[i];
      if (provider.getDirectPower) {
        const value = provider.getDirectPower(sx, sy, sz, dirToReceiver);
        if (value > maxPower) maxPower = value;
      }
    }
    return maxPower > 15 ? 15 : maxPower;
  }

  public getReceivedMechanismPower(
    x: number,
    y: number,
    z: number,
    skipDir: Dir6 | -1 = -1,
  ): number {
    let maxPower = 0;
    for (let direction = 0; direction < 6; direction++) {
      if (direction === skipDir) continue;
      const nx = x + DIR6_DX[direction];
      const ny = y + DIR6_DY[direction];
      const nz = z + DIR6_DZ[direction];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const power = this.getPowerEmittedInDir(
        nx,
        ny,
        nz,
        oppositeDir6(direction),
        false,
      );
      if (power > maxPower) maxPower = power;
      if (maxPower >= 15) return 15;
    }
    return maxPower;
  }
}
