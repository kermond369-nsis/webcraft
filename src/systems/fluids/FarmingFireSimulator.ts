import { BlockId, isOpaque, isSolid } from '../../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  SUBCHUNK_VOLUME,
  subIndex,
  type Chunk,
} from '../../voxel/Chunk';
import type {
  BoneMealResult,
  DripleafTiltState,
  FluidRuntimeContext,
  SavedComposterTimer,
  SavedDripleafTimer,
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
  parsePosKey,
  posKey,
  readChunkBlock,
  readChunkMeta,
} from './FluidShared';

export const DRIPLEAF_TILT_NONE = 0x00;
export const DRIPLEAF_TILT_UNSTABLE = 0x04;
export const DRIPLEAF_TILT_PARTIAL = 0x08;
export const DRIPLEAF_TILT_FULL = 0x0c;

export const COMPOSTER_RIPEN_DELAY_TICKS = 20;

const RANDOM_SAMPLE_CHUNK_RADIUS = 4;
const RANDOM_SAMPLES_PER_SUBCHUNK = 2;

const MOSS_REPLACEABLE = new Set<number>([
  BlockId.STONE,
  BlockId.DEEPSLATE,
  BlockId.TUFF,
  BlockId.GRANITE,
  BlockId.DIORITE,
  BlockId.ANDESITE,
  BlockId.DIRT,
  BlockId.GRASS,
  BlockId.ROOTED_DIRT,
]);

const COMPOST_CHANCES: Readonly<Record<number, number>> = {
  [BlockId.WHEAT_SEEDS]: 0.3,
  [BlockId.OAK_SAPLING]: 0.3,
  [BlockId.BIRCH_SAPLING]: 0.3,
  [BlockId.SPRUCE_SAPLING]: 0.3,
  [BlockId.OAK_LEAVES]: 0.3,
  [BlockId.BIRCH_LEAVES]: 0.3,
  [BlockId.SPRUCE_LEAVES]: 0.3,
  [BlockId.AZALEA_LEAVES]: 0.3,
  [BlockId.TALL_GRASS]: 0.3,
  [BlockId.MOSS_CARPET]: 0.3,
  [BlockId.SMALL_DRIPLEAF]: 0.3,
  [BlockId.HANGING_ROOTS]: 0.3,
  [BlockId.GLOW_BERRIES]: 0.3,
  [BlockId.SWEET_BERRIES]: 0.3,
  [BlockId.SUGAR_CANE]: 0.5,
  [BlockId.CACTUS]: 0.5,
  [BlockId.MELON_SLICE]: 0.5,
  [BlockId.GLOW_LICHEN]: 0.5,
  [BlockId.FLOWERING_AZALEA_LEAVES]: 0.5,
  [BlockId.APPLE]: 0.65,
  [BlockId.WHEAT]: 0.65,
  [BlockId.CARROT]: 0.65,
  [BlockId.POTATO]: 0.65,
  [BlockId.POPPY]: 0.65,
  [BlockId.DANDELION]: 0.65,
  [BlockId.MOSS_BLOCK]: 0.65,
  [BlockId.AZALEA]: 0.65,
  [BlockId.BIG_DRIPLEAF]: 0.65,
  [BlockId.SPORE_BLOSSOM]: 0.65,
  [BlockId.PUMPKIN]: 0.65,
  [BlockId.MELON]: 0.65,
  [BlockId.BREAD]: 0.85,
  [BlockId.BAKED_POTATO]: 0.85,
  [BlockId.COOKIE]: 0.85,
  [BlockId.HAY_BALE]: 0.85,
  [BlockId.FLOWERING_AZALEA]: 0.85,
  [BlockId.PUMPKIN_PIE]: 1.0,
};

export function getCompostChance(itemId: BlockId | number): number {
  return COMPOST_CHANCES[itemId] ?? 0;
}

export class FarmingFireSimulator {
  private readonly activeFires = new Set<string>();
  private readonly activeComposters = new Map<string, number>();
  private readonly suspendedComposters = new Map<string, number>();
  private readonly activeDripleaves = new Map<string, DripleafTiltState>();
  private readonly suspendedDripleaves = new Map<string, DripleafTiltState>();

  constructor(private readonly runtime: FluidRuntimeContext) {}

  public reset(): void {
    this.activeFires.clear();
    this.activeComposters.clear();
    this.suspendedComposters.clear();
    this.activeDripleaves.clear();
    this.suspendedDripleaves.clear();
  }

  public restore(
    composters: readonly SavedComposterTimer[],
    dripleaves: readonly SavedDripleafTimer[],
  ): void {
    this.activeComposters.clear();
    this.suspendedComposters.clear();
    this.activeDripleaves.clear();
    this.suspendedDripleaves.clear();
    for (const timer of composters) {
      const key = posKey(timer.x, timer.y, timer.z);
      const existing = this.activeComposters.get(key);
      if (existing === undefined || timer.readyTick < existing) {
        this.activeComposters.set(key, timer.readyTick);
      }
    }
    for (const timer of dripleaves) {
      const key = posKey(timer.x, timer.y, timer.z);
      const existing = this.activeDripleaves.get(key);
      if (!existing || timer.nextTick < existing.nextTick) {
        this.activeDripleaves.set(key, {
          stage: timer.stage,
          nextTick: timer.nextTick,
        });
      }
    }
  }

  public serialize(): {
    composters: SavedComposterTimer[];
    dripleaves: SavedDripleafTimer[];
  } {
    const composters = new Map<string, number>();
    const insertComposter = (key: string, readyTick: number): void => {
      const existing = composters.get(key);
      if (existing === undefined || readyTick < existing) {
        composters.set(key, readyTick);
      }
    };
    for (const [key, readyTick] of this.activeComposters) insertComposter(key, readyTick);
    for (const [key, readyTick] of this.suspendedComposters) insertComposter(key, readyTick);
    const savedComposters: SavedComposterTimer[] = Array.from(composters, ([key, readyTick]) => {
      const [x, y, z] = parsePosKey(key);
      return { x, y, z, readyTick };
    }).sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);

    const dripleaves = new Map<string, DripleafTiltState>();
    const insertDripleaf = (key: string, state: DripleafTiltState): void => {
      const existing = dripleaves.get(key);
      if (!existing || state.nextTick < existing.nextTick) {
        dripleaves.set(key, { ...state });
      }
    };
    for (const [key, state] of this.activeDripleaves) insertDripleaf(key, state);
    for (const [key, state] of this.suspendedDripleaves) insertDripleaf(key, state);
    const savedDripleaves: SavedDripleafTimer[] = Array.from(
      dripleaves,
      ([key, state]) => {
        const [x, y, z] = parsePosKey(key);
        return { x, y, z, stage: state.stage, nextTick: state.nextTick };
      },
    ).sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);

    return { composters: savedComposters, dripleaves: savedDripleaves };
  }

  public scanChunk(chunk: Chunk, currentTick: number): void {
    this.resumeChunkTimers(chunk);

    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;
    for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
      const sub = chunk.subChunks[sy];
      if (!sub || sub.nonEmptyCount === 0) continue;
      const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
      const blocks = sub.blocks;
      const metas = sub.meta;
      for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
        for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
          for (let lx = 0; lx < SUBCHUNK_SIZE; lx++) {
            const idx = subIndex(lx, ly, lz);
            const id = blocks[idx];
            if (id !== BlockId.FIRE && id !== BlockId.COMPOSTER && id !== BlockId.BIG_DRIPLEAF) continue;
            const wx = baseX + lx;
            const wy = baseY + ly;
            const wz = baseZ + lz;
            const key = posKey(wx, wy, wz);
            if (id === BlockId.FIRE) {
              this.activeFires.add(key);
            } else if (id === BlockId.COMPOSTER && (metas[idx] & 0x0f) === 7) {
              if (!this.activeComposters.has(key)) {
                this.activeComposters.set(key, currentTick + COMPOSTER_RIPEN_DELAY_TICKS);
              }
            } else if (id === BlockId.BIG_DRIPLEAF && !this.activeDripleaves.has(key)) {
              const tilt = metas[idx] & 0x0c;
              if (tilt === DRIPLEAF_TILT_UNSTABLE) {
                this.activeDripleaves.set(key, { stage: 1, nextTick: currentTick + 20 });
              } else if (tilt === DRIPLEAF_TILT_PARTIAL) {
                this.activeDripleaves.set(key, { stage: 2, nextTick: currentTick + 10 });
              } else if (tilt === DRIPLEAF_TILT_FULL) {
                this.activeDripleaves.set(key, { stage: 3, nextTick: currentTick + 100 });
              }
            }
          }
        }
      }
    }
  }

  public unregisterChunk(cx: number, cz: number): void {
    for (const key of Array.from(this.activeFires)) {
      const [x, , z] = parsePosKey(key);
      if (isCoordInChunk(x, z, cx, cz)) this.activeFires.delete(key);
    }
    for (const [key, readyTick] of Array.from(this.activeComposters)) {
      const [x, , z] = parsePosKey(key);
      if (!isCoordInChunk(x, z, cx, cz)) continue;
      this.activeComposters.delete(key);
      const existing = this.suspendedComposters.get(key);
      if (existing === undefined || readyTick < existing) {
        this.suspendedComposters.set(key, readyTick);
      }
    }
    for (const [key, state] of Array.from(this.activeDripleaves)) {
      const [x, , z] = parsePosKey(key);
      if (!isCoordInChunk(x, z, cx, cz)) continue;
      this.activeDripleaves.delete(key);
      const existing = this.suspendedDripleaves.get(key);
      if (!existing || state.nextTick < existing.nextTick) {
        this.suspendedDripleaves.set(key, { ...state });
      }
    }
  }

  public onBlockPlaced(
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
  ): void {
    if (blockId !== BlockId.FIRE) return;
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    this.activeFires.add(posKey(bx, by, bz));
    this.igniteAdjacentTntFromFire(bx, by, bz);
  }

  public onBlockBroken(
    x: number,
    y: number,
    z: number,
    previousBlockId: BlockId,
  ): void {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const key = posKey(bx, by, bz);

    if (previousBlockId === BlockId.FIRE) {
      this.activeFires.delete(key);
    } else if (previousBlockId === BlockId.BIG_DRIPLEAF) {
      this.activeDripleaves.delete(key);
      this.suspendedDripleaves.delete(key);
    } else if (previousBlockId === BlockId.COMPOSTER) {
      this.activeComposters.delete(key);
      this.suspendedComposters.delete(key);
    }

    if (by + 1 <= MAX_Y) {
      const aboveId = this.runtime.world.getBlock(bx, by + 1, bz);
      if (aboveId === BlockId.WHEAT_CROPS) {
        const age = this.runtime.world.getMeta(bx, by + 1, bz) & 0x07;
        this.runtime.world.setBlock(bx, by + 1, bz, BlockId.AIR, 0);
        this.runtime.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.WHEAT_SEEDS, 1);
        if (age >= 7) {
          this.runtime.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.WHEAT, 1);
        }
        this.runtime.callbacks.onBlockStateChanged?.(bx, by + 1, bz, 'crop_pop');
      } else if (aboveId === BlockId.SUGAR_CANE) {
        let cy = by + 1;
        while (cy <= MAX_Y && this.runtime.world.getBlock(bx, cy, bz) === BlockId.SUGAR_CANE) {
          this.runtime.world.setBlock(bx, cy, bz, BlockId.AIR, 0);
          this.runtime.callbacks.onSpawnDrop?.(bx, cy, bz, BlockId.SUGAR_CANE, 1);
          this.runtime.callbacks.onBlockStateChanged?.(bx, cy, bz, 'sugar_cane_pop');
          cy++;
        }
      }
    }
  }

  public tick(
    currentTick: number,
    playerPos: [number, number, number] | undefined,
    isRaining: boolean,
    rng: () => number,
  ): void {
    this.tickComposters(currentTick);
    this.tickBigDripleaves(currentTick, playerPos);
    this.tickFires(currentTick, isRaining, rng);
    if (playerPos) {
      this.tickRandomFarming(playerPos, rng);
    }
  }

  public interactComposter(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
    rng: () => number,
    currentTick: number,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = this.runtime.world;
    if (world.getBlock(bx, by, bz) !== BlockId.COMPOSTER) return { handled: false };

    const key = posKey(bx, by, bz);
    const level = world.getMeta(bx, by, bz) & 0x0f;
    if (level >= 8) {
      world.setMeta(bx, by, bz, 0);
      this.activeComposters.delete(key);
      this.suspendedComposters.delete(key);
      this.runtime.sound?.playItemPickup();
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'composter_harvest');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        giveItem: { blockId: BlockId.BONE_MEAL, count: 1 },
        toast: '从堆肥桶收获了 1 个骨粉！',
      };
    }

    if (level >= 7) {
      return { handled: true, toast: '堆肥桶发酵中，稍后即可收获骨粉…' };
    }

    const chance = getCompostChance(heldItem);
    if (chance <= 0) return { handled: false };

    if (rng() < chance) {
      const nextLevel = level + 1;
      world.setMeta(bx, by, bz, nextLevel);
      if (nextLevel >= 7) {
        this.suspendedComposters.delete(key);
        this.activeComposters.set(key, currentTick + COMPOSTER_RIPEN_DELAY_TICKS);
      }
      this.runtime.sound?.playClick(true);
      this.runtime.callbacks.onSpawnParticles?.([bx + 0.5, by + 0.9, bz + 0.5], 'compost');
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'composter_fill');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: nextLevel >= 7 ? '堆肥桶已满，正在生成骨粉…' : `堆肥层数 ${nextLevel}/7`,
      };
    }

    this.runtime.sound?.playClick(false);
    return { handled: true, consumeHeldCount: 1 };
  }

  public applyBoneMeal(
    x: number,
    y: number,
    z: number,
    rng: () => number = Math.random,
  ): BoneMealResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by > MAX_Y) return { applied: false };

    const world = this.runtime.world;
    const id = world.getBlock(bx, by, bz);
    const meta = world.getMeta(bx, by, bz);

    switch (id) {
      case BlockId.WHEAT_CROPS: {
        const age = meta & 0x07;
        if (age >= 7) return { applied: false };
        const nextAge = Math.min(7, age + 2 + Math.floor(rng() * 4));
        world.setMeta(bx, by, bz, nextAge);
        this.emitBoneMealFx(bx, by, bz, 'crop_bonemeal');
        return {
          applied: true,
          message: nextAge >= 7 ? '小麦已成熟！' : `小麦生长 (${nextAge}/7)`,
        };
      }

      case BlockId.OAK_SAPLING:
      case BlockId.BIRCH_SAPLING:
      case BlockId.SPRUCE_SAPLING: {
        const grew = this.tryGrowTree(bx, by, bz, id, rng);
        if (!grew) return { applied: false, message: '上方空间不足以长成树木' };
        this.emitBoneMealFx(bx, by, bz, 'tree_grow');
        return { applied: true, message: '树苗已长成大树！' };
      }

      case BlockId.AZALEA:
      case BlockId.FLOWERING_AZALEA: {
        const grew = this.tryGrowAzaleaTree(bx, by, bz, rng);
        if (!grew) return { applied: false, message: '上方空间不足以长成杜鹃树' };
        this.emitBoneMealFx(bx, by, bz, 'azalea_tree_grow');
        return { applied: true, message: '杜鹃花丛已长成杜鹃树！' };
      }

      case BlockId.MOSS_BLOCK: {
        const spread = this.spreadMossFrom(bx, by, bz, rng);
        if (spread === 0) return { applied: false };
        this.emitBoneMealFx(bx, by, bz, 'moss_spread');
        return { applied: true, message: `苔藓蔓延覆盖了 ${spread} 处地形` };
      }

      case BlockId.GLOW_LICHEN: {
        const spreadPos = this.trySpreadGlowLichen(bx, by, bz, rng);
        if (!spreadPos) return { applied: false };
        this.emitBoneMealFx(spreadPos[0], spreadPos[1], spreadPos[2], 'lichen_spread');
        return { applied: true, message: '发光地衣已扩散' };
      }

      case BlockId.CAVE_VINES: {
        if ((meta & 0x01) !== 0) return { applied: false };
        world.setMeta(bx, by, bz, meta | 0x01);
        this.emitBoneMealFx(bx, by, bz, 'vine_bonemeal');
        return { applied: true, message: '洞穴藤蔓结出了发光浆果！' };
      }

      case BlockId.SMALL_DRIPLEAF: {
        if (by + 1 > MAX_Y || world.getBlock(bx, by + 1, bz) !== BlockId.AIR) {
          return { applied: false };
        }
        const facing = meta & 0x03;
        world.setBlock(bx, by, bz, BlockId.BIG_DRIPLEAF, facing);
        world.setBlock(bx, by + 1, bz, BlockId.BIG_DRIPLEAF, facing);
        this.emitBoneMealFx(bx, by + 1, bz, 'dripleaf_grow');
        return { applied: true, message: '小型垂滴叶长成了大型垂滴叶' };
      }

      case BlockId.BIG_DRIPLEAF: {
        let topY = by;
        while (
          topY + 1 <= MAX_Y &&
          world.getBlock(bx, topY + 1, bz) === BlockId.BIG_DRIPLEAF
        ) {
          topY++;
        }
        if (topY + 1 > MAX_Y || world.getBlock(bx, topY + 1, bz) !== BlockId.AIR) {
          return { applied: false };
        }
        world.setBlock(bx, topY + 1, bz, BlockId.BIG_DRIPLEAF, meta & 0x03);
        this.emitBoneMealFx(bx, topY + 1, bz, 'dripleaf_extend');
        return { applied: true };
      }

      case BlockId.GRASS: {
        let planted = 0;
        for (let dz = -2; dz <= 2; dz++) {
          for (let dx = -2; dx <= 2; dx++) {
            const gx = bx + dx;
            const gz = bz + dz;
            if (by + 1 > MAX_Y) continue;
            if (world.getBlock(gx, by, gz) !== BlockId.GRASS) continue;
            if (world.getBlock(gx, by + 1, gz) !== BlockId.AIR) continue;
            if (rng() > 0.5) continue;
            const roll = rng();
            const flora =
              roll < 0.7 ? BlockId.TALL_GRASS : roll < 0.85 ? BlockId.POPPY : BlockId.DANDELION;
            world.setBlock(gx, by + 1, gz, flora, 0);
            planted++;
          }
        }
        if (planted === 0) return { applied: false };
        this.emitBoneMealFx(bx, by + 1, bz, 'grass_bonemeal');
        return { applied: true };
      }

      default:
        return { applied: false };
    }
  }

  public tryGrowTree(
    x: number,
    y: number,
    z: number,
    saplingId: BlockId,
    rng: () => number = Math.random,
  ): boolean {
    const world = this.runtime.world;
    const isSpruce = saplingId === BlockId.SPRUCE_SAPLING;
    const isBirch = saplingId === BlockId.BIRCH_SAPLING;
    const logId = isSpruce
      ? BlockId.SPRUCE_LOG
      : isBirch
        ? BlockId.BIRCH_LOG
        : BlockId.OAK_LOG;
    const leafId = isSpruce
      ? BlockId.SPRUCE_LEAVES
      : isBirch
        ? BlockId.BIRCH_LEAVES
        : BlockId.OAK_LEAVES;
    const trunkH = isSpruce
      ? 6 + Math.floor(rng() * 2)
      : isBirch
        ? 5 + Math.floor(rng() * 2)
        : 4 + Math.floor(rng() * 2);

    if (y + trunkH + 2 > MAX_Y) return false;
    for (let dy = 1; dy <= trunkH + 1; dy++) {
      const block = world.getBlock(x, y + dy, z);
      if (block !== BlockId.AIR && block !== leafId) return false;
    }

    for (let dy = 0; dy < trunkH; dy++) {
      world.setBlock(x, y + dy, z, logId, 0);
    }

    const placeLeaf = (lx: number, ly: number, lz: number): void => {
      if (ly < MIN_Y || ly > MAX_Y) return;
      if (world.getBlock(lx, ly, lz) === BlockId.AIR) {
        world.setBlock(lx, ly, lz, leafId, 0);
      }
    };

    if (isSpruce) {
      for (let dy = 2; dy <= trunkH + 1; dy++) {
        const distFromTop = trunkH + 1 - dy;
        const radius = distFromTop === 0 ? 0 : distFromTop <= 2 ? 1 : 2;
        for (let dz = -radius; dz <= radius; dz++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (dx === 0 && dz === 0 && dy < trunkH) continue;
            if (radius === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
            placeLeaf(x + dx, y + dy, z + dz);
          }
        }
      }
    } else {
      for (let dy = trunkH - 2; dy <= trunkH + 1; dy++) {
        const radius = dy >= trunkH ? 1 : 2;
        for (let dz = -radius; dz <= radius; dz++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (dx === 0 && dz === 0 && dy < trunkH) continue;
            if (
              Math.abs(dx) === radius &&
              Math.abs(dz) === radius &&
              (dy === trunkH + 1 || rng() < 0.45)
            ) {
              continue;
            }
            placeLeaf(x + dx, y + dy, z + dz);
          }
        }
      }
    }

    return true;
  }

  public hasWaterNear(x: number, y: number, z: number, radius: number): boolean {
    for (let dy = 0; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny > MAX_Y) continue;
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (this.runtime.world.getBlock(x + dx, ny, z + dz) === BlockId.WATER) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private resumeChunkTimers(chunk: Chunk): void {
    for (const [key, readyTick] of Array.from(this.suspendedComposters)) {
      const [x, y, z] = parsePosKey(key);
      if (!isCoordInChunk(x, z, chunk.cx, chunk.cz)) continue;
      this.suspendedComposters.delete(key);
      const blockId = readChunkBlock(chunk, x, y, z);
      const meta = readChunkMeta(chunk, x, y, z);
      if (blockId !== BlockId.COMPOSTER || (meta & 0x0f) !== 7) continue;
      const existing = this.activeComposters.get(key);
      if (existing === undefined || readyTick < existing) {
        this.activeComposters.set(key, readyTick);
      }
    }
    for (const [key, state] of Array.from(this.suspendedDripleaves)) {
      const [x, y, z] = parsePosKey(key);
      if (!isCoordInChunk(x, z, chunk.cx, chunk.cz)) continue;
      this.suspendedDripleaves.delete(key);
      const blockId = readChunkBlock(chunk, x, y, z);
      if (blockId !== BlockId.BIG_DRIPLEAF) continue;
      const existing = this.activeDripleaves.get(key);
      if (!existing || state.nextTick < existing.nextTick) {
        this.activeDripleaves.set(key, { ...state });
      }
    }
  }

  private tickComposters(currentTick: number): void {
    if (this.activeComposters.size === 0) return;
    for (const [key, readyTick] of Array.from(this.activeComposters)) {
      if (currentTick < readyTick) continue;
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;
      this.activeComposters.delete(key);
      const world = this.runtime.world;
      if (world.getBlock(x, y, z) !== BlockId.COMPOSTER) continue;
      const meta = world.getMeta(x, y, z);
      if ((meta & 0x0f) === 7) {
        world.setMeta(x, y, z, 8);
        this.runtime.sound?.playClick(true);
        this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'composter_ready');
        this.runtime.callbacks.onContainerChanged?.(x, y, z);
      }
    }
  }

  private tickBigDripleaves(
    currentTick: number,
    playerPos?: [number, number, number],
  ): void {
    const world = this.runtime.world;
    if (playerPos) {
      const [px, py, pz] = playerPos;
      const checkYs = [Math.floor(py - 0.08), Math.floor(py)];
      const minX = Math.floor(px - 0.3);
      const maxX = Math.floor(px + 0.3);
      const minZ = Math.floor(pz - 0.3);
      const maxZ = Math.floor(pz + 0.3);

      for (let yi = 0; yi < checkYs.length; yi++) {
        const y = checkYs[yi];
        if (y < MIN_Y || y > MAX_Y) continue;
        for (let x = minX; x <= maxX; x++) {
          for (let z = minZ; z <= maxZ; z++) {
            if (world.getBlock(x, y, z) !== BlockId.BIG_DRIPLEAF) continue;
            const key = posKey(x, y, z);
            const powered = this.runtime.callbacks.isBlockPowered?.(x, y, z) === true;
            const meta = world.getMeta(x, y, z);

            if (powered) {
              if ((meta & 0x0c) !== DRIPLEAF_TILT_NONE) {
                world.setMeta(x, y, z, (meta & 0x03) | DRIPLEAF_TILT_NONE);
                this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_lock');
              }
              this.activeDripleaves.delete(key);
              this.suspendedDripleaves.delete(key);
            } else if (!this.activeDripleaves.has(key)) {
              world.setMeta(x, y, z, (meta & 0x03) | DRIPLEAF_TILT_UNSTABLE);
              this.suspendedDripleaves.delete(key);
              this.activeDripleaves.set(key, { stage: 1, nextTick: currentTick + 20 });
              this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_unstable');
            }
          }
        }
      }
    }

    if (this.activeDripleaves.size === 0) return;

    for (const [key, state] of Array.from(this.activeDripleaves)) {
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;
      if (world.getBlock(x, y, z) !== BlockId.BIG_DRIPLEAF) {
        this.activeDripleaves.delete(key);
        continue;
      }

      const meta = world.getMeta(x, y, z);
      const facing = meta & 0x03;

      if (this.runtime.callbacks.isBlockPowered?.(x, y, z) === true) {
        if ((meta & 0x0c) !== DRIPLEAF_TILT_NONE) {
          world.setMeta(x, y, z, facing | DRIPLEAF_TILT_NONE);
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_lock');
        }
        this.activeDripleaves.delete(key);
        this.suspendedDripleaves.delete(key);
        continue;
      }

      if (currentTick < state.nextTick) continue;

      if (state.stage === 1) {
        world.setMeta(x, y, z, facing | DRIPLEAF_TILT_PARTIAL);
        state.stage = 2;
        state.nextTick = currentTick + 10;
        this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_partial');
      } else if (state.stage === 2) {
        world.setMeta(x, y, z, facing | DRIPLEAF_TILT_FULL);
        state.stage = 3;
        state.nextTick = currentTick + 100;
        this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_full');
      } else {
        world.setMeta(x, y, z, facing | DRIPLEAF_TILT_NONE);
        this.activeDripleaves.delete(key);
        this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'dripleaf_reset');
      }
    }
  }

  private tickFires(currentTick: number, isRaining: boolean, rng: () => number): void {
    if (this.activeFires.size === 0) return;
    const world = this.runtime.world;

    for (const key of Array.from(this.activeFires)) {
      const [x, y, z] = parsePosKey(key);
      if (!isChunkLoadedAt(this.runtime, x, z)) continue;
      if (world.getBlock(x, y, z) !== BlockId.FIRE) {
        this.activeFires.delete(key);
        continue;
      }

      if ((currentTick + x * 5 + z * 11) % 10 !== 0) continue;

      this.igniteAdjacentTntFromFire(x, y, z);

      const belowId = y - 1 >= MIN_Y ? world.getBlock(x, y - 1, z) : BlockId.AIR;
      const eternal = belowId === BlockId.NETHERRACK || belowId === BlockId.MAGMA_BLOCK;

      if (isRaining && !eternal) {
        const sky = world.getSkyLight ? world.getSkyLight(x, y, z) : 15;
        if (sky >= 15 && rng() < 0.35) {
          world.setBlock(x, y, z, BlockId.AIR, 0);
          this.activeFires.delete(key);
          this.runtime.sound?.playFizz();
          this.runtime.callbacks.onSpawnSmoke?.([x + 0.5, y + 0.3, z + 0.5], 3);
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fire_extinguish');
          continue;
        }
      }

      if (!isSolid(belowId)) {
        world.setBlock(x, y, z, BlockId.AIR, 0);
        this.activeFires.delete(key);
        this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fire_extinguish');
        continue;
      }

      if (!eternal && rng() < 0.28) {
        const age = world.getMeta(x, y, z) & 0x0f;
        if (age >= 15) {
          world.setBlock(x, y, z, BlockId.AIR, 0);
          this.activeFires.delete(key);
          this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'fire_burnout');
        } else {
          world.setMeta(x, y, z, age + 1);
        }
      }
    }
  }

  private igniteAdjacentTntFromFire(fx: number, fy: number, fz: number): void {
    for (let d = 0; d < 6; d++) {
      const tx = fx + DIR6_DX[d];
      const ty = fy + DIR6_DY[d];
      const tz = fz + DIR6_DZ[d];
      if (ty < MIN_Y || ty > MAX_Y) continue;
      if (this.runtime.world.getBlock(tx, ty, tz) === BlockId.TNT) {
        this.runtime.world.setBlock(tx, ty, tz, BlockId.AIR, 0);
        this.runtime.callbacks.onBlockStateChanged?.(tx, ty, tz, 'tnt_fire_ignite');
        this.runtime.callbacks.onIgniteTnt?.(tx, ty, tz);
      }
    }
  }

  private tickRandomFarming(playerPos: [number, number, number], rng: () => number): void {
    const world = this.runtime.world;
    if (!world.getChunk) return;

    const pcx = Math.floor(Math.floor(playerPos[0]) / CHUNK_SIZE);
    const pcz = Math.floor(Math.floor(playerPos[2]) / CHUNK_SIZE);
    const samplesPerSub = Math.min(
      24,
      Math.max(
        1,
        Math.round(RANDOM_SAMPLES_PER_SUBCHUNK * Math.sqrt(this.runtime.growthSpeed)),
      ),
    );

    for (let dcz = -RANDOM_SAMPLE_CHUNK_RADIUS; dcz <= RANDOM_SAMPLE_CHUNK_RADIUS; dcz++) {
      for (let dcx = -RANDOM_SAMPLE_CHUNK_RADIUS; dcx <= RANDOM_SAMPLE_CHUNK_RADIUS; dcx++) {
        const cx = pcx + dcx;
        const cz = pcz + dcz;
        const chunk = world.getChunk(cx, cz);
        if (!chunk) continue;

        const baseX = cx * CHUNK_SIZE;
        const baseZ = cz * CHUNK_SIZE;

        for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
          const sub = chunk.subChunks[sy];
          if (!sub || sub.nonEmptyCount === 0) continue;
          const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
          const blocks = sub.blocks;

          for (let sample = 0; sample < samplesPerSub; sample++) {
            const idx = (rng() * SUBCHUNK_VOLUME) | 0;
            const id = blocks[idx];
            if (
              id !== BlockId.FARMLAND &&
              id !== BlockId.WHEAT_CROPS &&
              id !== BlockId.SUGAR_CANE &&
              id !== BlockId.OAK_SAPLING &&
              id !== BlockId.BIRCH_SAPLING &&
              id !== BlockId.SPRUCE_SAPLING
            ) {
              continue;
            }

            const ly = idx >> 8;
            const lz = (idx >> 4) & 0x0f;
            const lx = idx & 0x0f;
            const wx = baseX + lx;
            const wy = baseY + ly;
            const wz = baseZ + lz;

            if (id === BlockId.FARMLAND) {
              this.randomTickFarmland(wx, wy, wz);
            } else if (id === BlockId.WHEAT_CROPS) {
              this.randomTickWheat(wx, wy, wz, rng);
            } else if (id === BlockId.SUGAR_CANE) {
              this.randomTickSugarCane(wx, wy, wz, rng);
            } else if (rng() < 0.14) {
              this.tryGrowTree(wx, wy, wz, id as BlockId, rng);
            }
          }
        }
      }
    }
  }

  private randomTickFarmland(x: number, y: number, z: number): void {
    const world = this.runtime.world;
    const hydrated = this.hasWaterNear(x, y, z, 4);
    const moisture = world.getMeta(x, y, z) & 0x07;
    if (hydrated) {
      if (moisture < 7) world.setMeta(x, y, z, 7);
    } else if (moisture > 0) {
      world.setMeta(x, y, z, moisture - 1);
    } else if (y + 1 <= MAX_Y && world.getBlock(x, y + 1, z) !== BlockId.WHEAT_CROPS) {
      world.setBlock(x, y, z, BlockId.DIRT, 0);
    }
  }

  private randomTickWheat(x: number, y: number, z: number, rng: () => number): void {
    const world = this.runtime.world;
    if (y - 1 < MIN_Y || world.getBlock(x, y - 1, z) !== BlockId.FARMLAND) {
      world.setBlock(x, y, z, BlockId.AIR, 0);
      this.runtime.callbacks.onSpawnDrop?.(x, y, z, BlockId.WHEAT_SEEDS, 1);
      return;
    }
    const age = world.getMeta(x, y, z) & 0x07;
    if (age >= 7) return;

    const sky = world.getSkyLight ? world.getSkyLight(x, y, z) : 15;
    const blockLight = world.getBlockLight ? world.getBlockLight(x, y, z) : 0;
    if (Math.max(sky, blockLight) < 9) return;

    const wet = (world.getMeta(x, y - 1, z) & 0x07) > 0;
    if (rng() < (wet ? 0.35 : 0.15)) {
      world.setMeta(x, y, z, age + 1);
      this.runtime.callbacks.onBlockStateChanged?.(x, y, z, 'crop_grow');
    }
  }

  private randomTickSugarCane(x: number, y: number, z: number, rng: () => number): void {
    const world = this.runtime.world;
    if (y + 1 > MAX_Y || world.getBlock(x, y + 1, z) !== BlockId.AIR) return;
    let height = 1;
    while (y - height >= MIN_Y && world.getBlock(x, y - height, z) === BlockId.SUGAR_CANE) {
      height++;
    }
    if (height >= 3) return;
    if (rng() < 0.12) {
      world.setBlock(x, y + 1, z, BlockId.SUGAR_CANE, 0);
      this.runtime.callbacks.onBlockStateChanged?.(x, y + 1, z, 'sugar_cane_grow');
    }
  }

  private emitBoneMealFx(x: number, y: number, z: number, reason: string): void {
    this.runtime.callbacks.onSpawnParticles?.([x + 0.5, y + 0.7, z + 0.5], 'bonemeal');
    this.runtime.callbacks.onBlockStateChanged?.(x, y, z, reason);
  }

  private tryGrowAzaleaTree(
    x: number,
    y: number,
    z: number,
    rng: () => number,
  ): boolean {
    const world = this.runtime.world;
    const trunkH = 5;
    if (y + trunkH + 2 > MAX_Y) return false;
    for (let dy = 1; dy <= trunkH + 1; dy++) {
      if (world.getBlock(x, y + dy, z) !== BlockId.AIR) return false;
    }

    if (y - 1 >= MIN_Y) {
      const below = world.getBlock(x, y - 1, z);
      if (below === BlockId.DIRT || below === BlockId.GRASS || below === BlockId.MOSS_BLOCK) {
        world.setBlock(x, y - 1, z, BlockId.ROOTED_DIRT, 0);
      }
    }

    const bendDir = Math.floor(rng() * 4);
    const bdx = DIR4_DX[bendDir];
    const bdz = DIR4_DZ[bendDir];

    world.setBlock(x, y, z, BlockId.OAK_LOG, 0);
    world.setBlock(x, y + 1, z, BlockId.OAK_LOG, 0);
    world.setBlock(x, y + 2, z, BlockId.OAK_LOG, 0);
    world.setBlock(x + bdx, y + 3, z + bdz, BlockId.OAK_LOG, 0);
    world.setBlock(x + bdx, y + 4, z + bdz, BlockId.OAK_LOG, 0);

    const cx = x + bdx;
    const cz = z + bdz;
    for (let dy = 3; dy <= 5; dy++) {
      const radius = dy === 5 ? 1 : 2;
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx === 0 && dz === 0 && dy <= 4) continue;
          if (
            Math.abs(dx) === radius &&
            Math.abs(dz) === radius &&
            rng() < 0.5
          ) {
            continue;
          }
          const lx = cx + dx;
          const ly = y + dy;
          const lz = cz + dz;
          if (ly <= MAX_Y && world.getBlock(lx, ly, lz) === BlockId.AIR) {
            const leaf =
              rng() < 0.35 ? BlockId.FLOWERING_AZALEA_LEAVES : BlockId.AZALEA_LEAVES;
            world.setBlock(lx, ly, lz, leaf, 0);
          }
        }
      }
    }
    return true;
  }

  private spreadMossFrom(
    bx: number,
    by: number,
    bz: number,
    rng: () => number,
  ): number {
    const world = this.runtime.world;
    let changed = 0;
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const dist = Math.abs(dx) + Math.abs(dz);
        if (dist > 4) continue;
        const prob = dist <= 1 ? 0.95 : dist === 2 ? 0.7 : 0.4;
        if (rng() > prob) continue;

        for (let dy = 2; dy >= -2; dy--) {
          const tx = bx + dx;
          const ty = by + dy;
          const tz = bz + dz;
          if (ty < MIN_Y || ty + 1 > MAX_Y) continue;
          const current = world.getBlock(tx, ty, tz);
          const above = world.getBlock(tx, ty + 1, tz);
          if (above !== BlockId.AIR) continue;

          if (MOSS_REPLACEABLE.has(current)) {
            world.setBlock(tx, ty, tz, BlockId.MOSS_BLOCK, 0);
            changed++;
            const decoRoll = rng();
            if (decoRoll < 0.28) {
              world.setBlock(tx, ty + 1, tz, BlockId.MOSS_CARPET, 0);
            } else if (decoRoll < 0.42) {
              world.setBlock(tx, ty + 1, tz, BlockId.TALL_GRASS, 0);
            } else if (decoRoll < 0.48) {
              world.setBlock(tx, ty + 1, tz, BlockId.AZALEA, 0);
            } else if (decoRoll < 0.51) {
              world.setBlock(tx, ty + 1, tz, BlockId.FLOWERING_AZALEA, 0);
            }
            break;
          } else if (current === BlockId.MOSS_BLOCK && rng() < 0.35) {
            const roll = rng();
            const flora =
              roll < 0.55
                ? BlockId.MOSS_CARPET
                : roll < 0.8
                  ? BlockId.TALL_GRASS
                  : roll < 0.93
                    ? BlockId.AZALEA
                    : BlockId.FLOWERING_AZALEA;
            world.setBlock(tx, ty + 1, tz, flora, 0);
            changed++;
            break;
          }
        }
      }
    }
    return changed;
  }

  private trySpreadGlowLichen(
    x: number,
    y: number,
    z: number,
    rng: () => number,
  ): [number, number, number] | null {
    const world = this.runtime.world;
    const candidates: [number, number, number][] = [];
    for (let d = 0; d < 6; d++) {
      const nx = x + DIR6_DX[d];
      const ny = y + DIR6_DY[d];
      const nz = z + DIR6_DZ[d];
      if (ny < MIN_Y || ny > MAX_Y) continue;
      if (world.getBlock(nx, ny, nz) !== BlockId.AIR) continue;
      for (let side = 0; side < 6; side++) {
        const sx = nx + DIR6_DX[side];
        const sy = ny + DIR6_DY[side];
        const sz = nz + DIR6_DZ[side];
        if (sy >= MIN_Y && sy <= MAX_Y && isOpaque(world.getBlock(sx, sy, sz))) {
          candidates.push([nx, ny, nz]);
          break;
        }
      }
    }
    if (candidates.length === 0) return null;
    const pick = candidates[Math.floor(rng() * candidates.length)];
    world.setBlock(pick[0], pick[1], pick[2], BlockId.GLOW_LICHEN, 0);
    return pick;
  }
}
