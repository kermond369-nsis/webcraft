import { BlockId, isSolid } from '../../voxel/BlockRegistry';
import { MAX_Y, MIN_Y, type Chunk } from '../../voxel/Chunk';
import type {
  FluidRuntimeContext,
  SavedFluidUpdate,
  ScheduledFluidEntry,
  WorkstationInteractionResult,
} from './FluidContracts';
import {
  DIR4_DX,
  DIR4_DZ,
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  isChunkLoadedAt,
  isCoordInChunk,
  posKey,
  readChunkBlock,
} from './FluidShared';

export const WATER_FLOW_DELAY_TICKS = 5;
export const WATER_STEP_DROP = 1;
export const WATER_MAX_FLOW_LEVEL = 7;

export const LAVA_FLOW_DELAY_TICKS = 30;
export const LAVA_STEP_DROP = 2;
export const LAVA_MAX_FLOW_LEVEL = 6;

export const FLUID_FALLING_BIT = 0x08;
export const FLUID_LEVEL_MASK = 0x07;

const MAX_FLUID_UPDATES_PER_TICK = 128;
const SPONGE_MAX_ABSORB = 65;
const SPONGE_MAX_RADIUS = 6;

const FLUID_WASHABLE_BLOCKS = new Set<number>([
  BlockId.REDSTONE_DUST,
  BlockId.REDSTONE_TORCH,
  BlockId.TORCH,
  BlockId.SOUL_TORCH,
  BlockId.FIRE,
  BlockId.LEVER,
  BlockId.STONE_BUTTON,
  BlockId.OAK_BUTTON,
  BlockId.REPEATER,
  BlockId.COMPARATOR,
  BlockId.TRIPWIRE,
  BlockId.TRIPWIRE_HOOK,
  BlockId.RAIL,
  BlockId.POWERED_RAIL,
  BlockId.DETECTOR_RAIL,
  BlockId.ACTIVATOR_RAIL,
  BlockId.WHEAT_CROPS,
  BlockId.SUGAR_CANE,
  BlockId.OAK_SAPLING,
  BlockId.BIRCH_SAPLING,
  BlockId.SPRUCE_SAPLING,
  BlockId.TALL_GRASS,
  BlockId.POPPY,
  BlockId.DANDELION,
  BlockId.MOSS_CARPET,
  BlockId.AZALEA,
  BlockId.FLOWERING_AZALEA,
  BlockId.SMALL_DRIPLEAF,
  BlockId.SPORE_BLOSSOM,
  BlockId.HANGING_ROOTS,
  BlockId.COBWEB,
  BlockId.CAVE_VINES,
]);

export class WaterLavaSimulator {
  private readonly activeUpdates = new Map<string, ScheduledFluidEntry>();
  private readonly suspendedUpdates = new Map<string, ScheduledFluidEntry>();

  constructor(private readonly runtime: FluidRuntimeContext) {}

  public reset(): void {
    this.activeUpdates.clear();
    this.suspendedUpdates.clear();
  }

  public getPendingCount(): number {
    return this.activeUpdates.size + this.suspendedUpdates.size;
  }

  public restore(updates: readonly SavedFluidUpdate[]): void {
    this.activeUpdates.clear();
    this.suspendedUpdates.clear();
    for (const update of updates) {
      this.putActiveEarliest({
        x: update.x,
        y: update.y,
        z: update.z,
        targetTick: update.targetTick,
      });
    }
  }

  public serialize(): SavedFluidUpdate[] {
    const merged = new Map<string, ScheduledFluidEntry>();
    const insertEarliest = (entry: ScheduledFluidEntry): void => {
      const key = posKey(entry.x, entry.y, entry.z);
      const existing = merged.get(key);
      if (!existing || entry.targetTick < existing.targetTick) {
        merged.set(key, { ...entry });
      }
    };
    for (const entry of this.activeUpdates.values()) insertEarliest(entry);
    for (const entry of this.suspendedUpdates.values()) insertEarliest(entry);
    return Array.from(merged.values())
      .sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z)
      .map((entry) => ({ ...entry }));
  }

  public onBlockPlaced(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    currentTick: number,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (blockId === BlockId.SPONGE) {
      this.tryAbsorbWaterWithSponge(bx, by, bz);
    }
    this.scheduleAround(bx, by, bz, currentTick);
  }

  public onBlockBroken(x: number, y: number, z: number, currentTick: number): void {
    this.scheduleAround(Math.floor(x), Math.floor(y), Math.floor(z), currentTick);
  }

  public scheduleFluidUpdate(
    x: number,
    y: number,
    z: number,
    currentTick: number,
    delayTicks?: number,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return;

    const id = this.runtime.world.getBlock(bx, by, bz);
    if (id !== BlockId.WATER && id !== BlockId.LAVA) return;

    const delay =
      delayTicks !== undefined && Number.isFinite(delayTicks)
        ? Math.max(0, Math.floor(delayTicks))
        : id === BlockId.WATER
          ? WATER_FLOW_DELAY_TICKS
          : LAVA_FLOW_DELAY_TICKS;
    this.putActiveEarliest({
      x: bx,
      y: by,
      z: bz,
      targetTick: currentTick + delay,
    });
  }

  public scheduleAround(x: number, y: number, z: number, currentTick: number): void {
    this.scheduleFluidUpdate(x, y, z, currentTick);
    for (let d = 0; d < 6; d++) {
      this.scheduleFluidUpdate(
        x + DIR6_DX[d],
        y + DIR6_DY[d],
        z + DIR6_DZ[d],
        currentTick,
      );
    }
  }

  public suspendChunk(cx: number, cz: number): void {
    for (const [key, entry] of Array.from(this.activeUpdates)) {
      if (!isCoordInChunk(entry.x, entry.z, cx, cz)) continue;
      this.activeUpdates.delete(key);
      const existing = this.suspendedUpdates.get(key);
      if (!existing || entry.targetTick < existing.targetTick) {
        this.suspendedUpdates.set(key, entry);
      }
    }
  }

  public resumeChunk(chunk: Chunk): void {
    for (const [key, entry] of Array.from(this.suspendedUpdates)) {
      if (!isCoordInChunk(entry.x, entry.z, chunk.cx, chunk.cz)) continue;
      const blockId = readChunkBlock(chunk, entry.x, entry.y, entry.z);
      this.suspendedUpdates.delete(key);
      if (blockId !== BlockId.WATER && blockId !== BlockId.LAVA) continue;
      const existing = this.activeUpdates.get(key);
      if (!existing || entry.targetTick < existing.targetTick) {
        this.activeUpdates.set(key, entry);
      }
    }
  }

  public tick(currentTick: number): void {
    if (this.activeUpdates.size === 0) return;

    const due: ScheduledFluidEntry[] = [];
    for (const [key, entry] of this.activeUpdates) {
      if (entry.targetTick > currentTick) continue;
      if (!isChunkLoadedAt(this.runtime, entry.x, entry.z)) continue;
      due.push(entry);
      this.activeUpdates.delete(key);
      if (due.length >= MAX_FLUID_UPDATES_PER_TICK) break;
    }

    for (let i = 0; i < due.length; i++) {
      const entry = due[i];
      this.processFluidBlock(entry.x, entry.y, entry.z, currentTick);
    }
  }

  public interactBucket(
    targetPos: [number, number, number],
    placePos: [number, number, number],
    heldItem: BlockId,
    currentTick: number,
  ): WorkstationInteractionResult {
    const [tx, ty, tz] = targetPos;
    const [px, py, pz] = placePos;
    const world = this.runtime.world;

    if (heldItem === BlockId.BUCKET) {
      const checkCoords: readonly [number, number, number][] = [
        [tx, ty, tz],
        [px, py, pz],
      ];
      for (let i = 0; i < checkCoords.length; i++) {
        const [cx, cy, cz] = checkCoords[i];
        if (cy < MIN_Y || cy > MAX_Y) continue;
        const bid = world.getBlock(cx, cy, cz);
        const bmeta = world.getMeta(cx, cy, cz);
        if (bid === BlockId.WATER && bmeta === 0) {
          world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.scheduleAround(cx, cy, cz, currentTick);
          this.runtime.sound?.playSplash(0.7);
          this.runtime.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_water');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.WATER_BUCKET, count: 1 },
          };
        }
        if (bid === BlockId.LAVA && bmeta === 0) {
          world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.scheduleAround(cx, cy, cz, currentTick);
          this.runtime.sound?.playSplash(0.75);
          this.runtime.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_lava');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.LAVA_BUCKET, count: 1 },
          };
        }
        if (bid === BlockId.POWDER_SNOW) {
          world.setBlock(cx, cy, cz, BlockId.AIR, 0);
          this.runtime.sound?.playSnowStep();
          this.runtime.callbacks.onBlockStateChanged?.(cx, cy, cz, 'bucket_scoop_snow');
          return {
            handled: true,
            consumeHeldCount: 1,
            giveItem: { blockId: BlockId.POWDER_SNOW_BUCKET, count: 1 },
          };
        }
      }
      return { handled: false };
    }

    if (py < MIN_Y || py > MAX_Y) return { handled: false };
    const existing = world.getBlock(px, py, pz);
    if (!this.canFluidFlowInto(existing) && existing !== BlockId.WATER && existing !== BlockId.LAVA) {
      return { handled: false };
    }

    if (heldItem === BlockId.WATER_BUCKET) {
      this.washBlockIfNeeded(px, py, pz, existing);
      world.setBlock(px, py, pz, BlockId.WATER, 0);
      this.scheduleAround(px, py, pz, currentTick);
      this.runtime.sound?.playSplash(0.8);
      this.runtime.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_water');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    if (heldItem === BlockId.LAVA_BUCKET) {
      this.washBlockIfNeeded(px, py, pz, existing);
      world.setBlock(px, py, pz, BlockId.LAVA, 0);
      this.scheduleAround(px, py, pz, currentTick);
      this.runtime.sound?.playSplash(0.85);
      this.runtime.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_lava');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    if (heldItem === BlockId.POWDER_SNOW_BUCKET && existing === BlockId.AIR) {
      world.setBlock(px, py, pz, BlockId.POWDER_SNOW, 0);
      this.runtime.sound?.playSnowStep();
      this.runtime.callbacks.onBlockStateChanged?.(px, py, pz, 'bucket_place_snow');
      return { handled: true, replaceHeldItem: BlockId.BUCKET };
    }

    return { handled: false };
  }

  private putActiveEarliest(entry: ScheduledFluidEntry): void {
    const key = posKey(entry.x, entry.y, entry.z);
    const suspended = this.suspendedUpdates.get(key);
    const candidate =
      suspended && suspended.targetTick < entry.targetTick ? suspended : entry;
    this.suspendedUpdates.delete(key);
    const existing = this.activeUpdates.get(key);
    if (existing && existing.targetTick <= candidate.targetTick) return;
    this.activeUpdates.set(key, { ...candidate });
  }

  private processFluidBlock(x: number, y: number, z: number, currentTick: number): void {
    if (y < MIN_Y || y > MAX_Y) return;
    const world = this.runtime.world;
    const fluidId = world.getBlock(x, y, z);
    if (fluidId !== BlockId.WATER && fluidId !== BlockId.LAVA) return;

    if (this.tryMixFluidsAt(x, y, z, fluidId, currentTick)) {
      return;
    }

    const isWater = fluidId === BlockId.WATER;
    const stepDrop = isWater ? WATER_STEP_DROP : LAVA_STEP_DROP;
    const maxLevel = isWater ? WATER_MAX_FLOW_LEVEL : LAVA_MAX_FLOW_LEVEL;
    const delay = isWater ? WATER_FLOW_DELAY_TICKS : LAVA_FLOW_DELAY_TICKS;

    let meta = world.getMeta(x, y, z);

    if (meta !== 0) {
      let adjacentSources = 0;
      let minHorizLevel = 99;

      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (world.getBlock(nx, y, nz) === fluidId) {
          const nMeta = world.getMeta(nx, y, nz);
          if (nMeta === 0) {
            adjacentSources++;
            minHorizLevel = 0;
          } else {
            const effLvl = (nMeta & FLUID_FALLING_BIT) !== 0 ? 0 : (nMeta & FLUID_LEVEL_MASK);
            if (effLvl < minHorizLevel) minHorizLevel = effLvl;
          }
        }
      }

      if (isWater && adjacentSources >= 2) {
        const belowId = y - 1 >= MIN_Y ? world.getBlock(x, y - 1, z) : BlockId.BEDROCK;
        const belowMeta = y - 1 >= MIN_Y ? world.getMeta(x, y - 1, z) : 0;
        if (isSolid(belowId) || (belowId === BlockId.WATER && belowMeta === 0)) {
          world.setMeta(x, y, z, 0);
          meta = 0;
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'water_source_formed');
        }
      }

      if (meta !== 0) {
        const aboveSame = y + 1 <= MAX_Y && world.getBlock(x, y + 1, z) === fluidId;
        let desiredMeta = -1;

        if (aboveSame) {
          desiredMeta = FLUID_FALLING_BIT;
        } else if (minHorizLevel + stepDrop <= maxLevel) {
          desiredMeta = minHorizLevel + stepDrop;
        }

        if (desiredMeta < 0) {
          world.setBlock(x, y, z, BlockId.AIR, 0);
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_drain');
          this.scheduleAround(x, y, z, currentTick);
          return;
        }

        if (desiredMeta !== meta) {
          world.setMeta(x, y, z, desiredMeta);
          meta = desiredMeta;
          this.scheduleAround(x, y, z, currentTick);
          this.scheduleFluidUpdate(x, y, z, currentTick, delay);
          return;
        }
      }
    }

    let flowedDown = false;
    if (y - 1 >= MIN_Y) {
      const belowId = world.getBlock(x, y - 1, z);
      const otherFluid = isWater ? BlockId.LAVA : BlockId.WATER;

      if (belowId === otherFluid) {
        this.mixVerticalFluidContact(x, y, z, fluidId, x, y - 1, z, belowId, currentTick);
        return;
      }

      if (this.canFluidFlowInto(belowId)) {
        this.washBlockIfNeeded(x, y - 1, z, belowId);
        world.setBlock(x, y - 1, z, fluidId, FLUID_FALLING_BIT);
        this.scheduleFluidUpdate(x, y - 1, z, currentTick, delay);
        flowedDown = true;
      } else if (belowId === fluidId) {
        flowedDown = true;
      }
    }

    const canSpreadHoriz = meta === 0 || !flowedDown;
    if (!canSpreadHoriz) return;

    const curEffectiveLevel =
      (meta & FLUID_FALLING_BIT) !== 0 ? 0 : (meta & FLUID_LEVEL_MASK);
    const nextLevel = curEffectiveLevel + stepDrop;
    if (nextLevel > maxLevel) return;

    const otherFluid = isWater ? BlockId.LAVA : BlockId.WATER;
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR4_DX[d];
      const nz = z + DIR4_DZ[d];
      const nId = world.getBlock(nx, y, nz);

      if (nId === otherFluid) {
        this.mixHorizontalFluidContact(
          x,
          y,
          z,
          fluidId,
          nx,
          y,
          nz,
          nId,
          currentTick,
        );
        continue;
      }

      if (this.canFluidFlowInto(nId)) {
        this.washBlockIfNeeded(nx, y, nz, nId);
        world.setBlock(nx, y, nz, fluidId, nextLevel);
        this.scheduleFluidUpdate(nx, y, nz, currentTick, delay);
      } else if (nId === fluidId) {
        const nMeta = world.getMeta(nx, y, nz);
        if (nMeta !== 0 && (nMeta & FLUID_FALLING_BIT) === 0 && nMeta > nextLevel) {
          world.setMeta(nx, y, nz, nextLevel);
          this.scheduleFluidUpdate(nx, y, nz, currentTick, delay);
        }
      }
    }
  }

  private tryMixFluidsAt(
    x: number,
    y: number,
    z: number,
    fluidId: BlockId,
    currentTick: number,
  ): boolean {
    const world = this.runtime.world;
    if (fluidId === BlockId.LAVA) {
      const lavaMeta = world.getMeta(x, y, z);
      if (y + 1 <= MAX_Y && world.getBlock(x, y + 1, z) === BlockId.WATER) {
        const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE;
        this.commitFluidMix(x, y, z, product, currentTick);
        return true;
      }
      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (world.getBlock(nx, y, nz) === BlockId.WATER) {
          const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE;
          this.commitFluidMix(x, y, z, product, currentTick);
          return true;
        }
      }
      if (y - 1 >= MIN_Y && world.getBlock(x, y - 1, z) === BlockId.WATER) {
        this.commitFluidMix(x, y - 1, z, BlockId.STONE, currentTick);
        return false;
      }
    } else if (fluidId === BlockId.WATER) {
      if (y - 1 >= MIN_Y && world.getBlock(x, y - 1, z) === BlockId.LAVA) {
        const lavaMeta = world.getMeta(x, y - 1, z);
        const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE;
        this.commitFluidMix(x, y - 1, z, product, currentTick);
        return false;
      }
      for (let d = 0; d < 4; d++) {
        const nx = x + DIR4_DX[d];
        const nz = z + DIR4_DZ[d];
        if (world.getBlock(nx, y, nz) === BlockId.LAVA) {
          const lavaMeta = world.getMeta(nx, y, nz);
          const product = lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE;
          this.commitFluidMix(nx, y, nz, product, currentTick);
        }
      }
    }
    return false;
  }

  private mixVerticalFluidContact(
    _upperX: number,
    _upperY: number,
    _upperZ: number,
    upperFluid: BlockId,
    lowerX: number,
    lowerY: number,
    lowerZ: number,
    lowerFluid: BlockId,
    currentTick: number,
  ): void {
    if (upperFluid === BlockId.LAVA && lowerFluid === BlockId.WATER) {
      this.commitFluidMix(lowerX, lowerY, lowerZ, BlockId.STONE, currentTick);
    } else if (upperFluid === BlockId.WATER && lowerFluid === BlockId.LAVA) {
      const lavaMeta = this.runtime.world.getMeta(lowerX, lowerY, lowerZ);
      this.commitFluidMix(
        lowerX,
        lowerY,
        lowerZ,
        lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.STONE,
        currentTick,
      );
    }
  }

  private mixHorizontalFluidContact(
    srcX: number,
    srcY: number,
    srcZ: number,
    srcFluid: BlockId,
    dstX: number,
    dstY: number,
    dstZ: number,
    dstFluid: BlockId,
    currentTick: number,
  ): void {
    if (srcFluid === BlockId.WATER && dstFluid === BlockId.LAVA) {
      const lavaMeta = this.runtime.world.getMeta(dstX, dstY, dstZ);
      this.commitFluidMix(
        dstX,
        dstY,
        dstZ,
        lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE,
        currentTick,
      );
    } else if (srcFluid === BlockId.LAVA && dstFluid === BlockId.WATER) {
      const lavaMeta = this.runtime.world.getMeta(srcX, srcY, srcZ);
      this.commitFluidMix(
        srcX,
        srcY,
        srcZ,
        lavaMeta === 0 ? BlockId.OBSIDIAN : BlockId.COBBLESTONE,
        currentTick,
      );
    }
  }

  private commitFluidMix(
    x: number,
    y: number,
    z: number,
    resultBlock: BlockId,
    currentTick: number,
  ): void {
    this.runtime.world.setBlock(x, y, z, resultBlock, 0);
    this.runtime.sound?.playFizz();
    this.runtime.callbacks.onSpawnSmoke?.([x + 0.5, y + 1.05, z + 0.5], 6);
    this.runtime.callbacks.onSpawnParticles?.([x + 0.5, y + 1.05, z + 0.5], 'fizz');
    this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_mix');
    this.scheduleAround(x, y, z, currentTick);
  }

  private canFluidFlowInto(blockId: BlockId): boolean {
    return blockId === BlockId.AIR || FLUID_WASHABLE_BLOCKS.has(blockId);
  }

  private washBlockIfNeeded(x: number, y: number, z: number, blockId: BlockId): void {
    if (
      blockId === BlockId.AIR ||
      blockId === BlockId.WATER ||
      blockId === BlockId.LAVA
    ) {
      return;
    }
    if (blockId === BlockId.FIRE) {
      this.runtime.sound?.playFizz();
      return;
    }
    const dropId: BlockId =
      blockId === BlockId.TRIPWIRE
        ? BlockId.STRING
        : blockId === BlockId.WHEAT_CROPS
          ? BlockId.WHEAT_SEEDS
          : blockId;
    this.runtime.callbacks.onSpawnDrop?.(x, y, z, dropId, 1);
    this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fluid_wash');
  }

  private tryAbsorbWaterWithSponge(sx: number, sy: number, sz: number): void {
    let absorbed = 0;
    const visited = new Set<string>([posKey(sx, sy, sz)]);
    const queue: Array<[number, number, number, number]> = [[sx, sy, sz, 0]];
    let head = 0;

    while (head < queue.length && absorbed < SPONGE_MAX_ABSORB) {
      const [cx, cy, cz, dist] = queue[head++];
      if (dist >= SPONGE_MAX_RADIUS) continue;
      for (let d = 0; d < 6; d++) {
        const nx = cx + DIR6_DX[d];
        const ny = cy + DIR6_DY[d];
        const nz = cz + DIR6_DZ[d];
        if (ny < MIN_Y || ny > MAX_Y) continue;
        const k = posKey(nx, ny, nz);
        if (visited.has(k)) continue;
        visited.add(k);
        if (this.runtime.world.getBlock(nx, ny, nz) === BlockId.WATER) {
          this.runtime.world.setBlock(nx, ny, nz, BlockId.AIR, 0);
          absorbed++;
          queue.push([nx, ny, nz, dist + 1]);
          if (absorbed >= SPONGE_MAX_ABSORB) break;
        }
      }
    }

    if (absorbed > 0) {
      this.runtime.world.setBlock(sx, sy, sz, BlockId.WET_SPONGE, 0);
      this.runtime.sound?.playSplash(0.8);
      this.runtime.callbacks.onSpawnParticles?.([sx + 0.5, sy + 0.8, sz + 0.5], 'splash');
      this.runtime.callbacks.onBlockStateChanged?.(sx, sy, sz, 'sponge_absorb');
    }
  }
}
