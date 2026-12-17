import type {
  JukeboxBlockEntityData,
  LecternBlockEntityData,
} from '../../core/types';
import {
  BlockId,
  isMusicDisc,
} from '../../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../../voxel/Chunk';
import type {
  FluidRuntimeContext,
  WorkstationInteractionResult,
} from './FluidContracts';

export const CAULDRON_META_EMPTY = 0x00;
export const CAULDRON_META_WATER_FULL = 0x03;
export const CAULDRON_META_LAVA = 0x0b;
export const CAULDRON_META_SNOW_FULL = 0x0f;

export class UtilityInteractions {
  constructor(
    private readonly runtime: FluidRuntimeContext,
    private readonly hasWaterNear: (x: number, y: number, z: number, radius: number) => boolean,
  ) {}

  public interactCauldron(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = this.runtime.world;
    if (world.getBlock(bx, by, bz) !== BlockId.CAULDRON) return { handled: false };

    const meta = world.getMeta(bx, by, bz);
    const isLava = (meta & 0x0c) === 0x08 || meta === 4;
    const isSnow = (meta & 0x0c) === 0x0c;
    const waterLvl = !isLava && !isSnow ? meta & 0x03 : 0;

    if (heldItem === BlockId.WATER_BUCKET) {
      world.setMeta(bx, by, bz, CAULDRON_META_WATER_FULL);
      this.runtime.sound?.playSplash(0.75);
      this.runtime.callbacks.onSpawnParticles?.([bx + 0.5, by + 0.9, bz + 0.5], 'splash');
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_water');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        replaceHeldItem: BlockId.BUCKET,
        toast: '炼药锅已装满清水 (3/3)',
      };
    }

    if (heldItem === BlockId.LAVA_BUCKET) {
      world.setMeta(bx, by, bz, CAULDRON_META_LAVA);
      this.runtime.sound?.playSplash(0.8);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_lava');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        replaceHeldItem: BlockId.BUCKET,
        toast: '炼药锅已装满岩浆 (照明 15)',
      };
    }

    if (heldItem === BlockId.POWDER_SNOW_BUCKET) {
      world.setMeta(bx, by, bz, CAULDRON_META_SNOW_FULL);
      this.runtime.sound?.playSnowStep();
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_fill_snow');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        replaceHeldItem: BlockId.BUCKET,
        toast: '炼药锅已装满细雪 (3/3)',
      };
    }

    if (heldItem === BlockId.BUCKET) {
      if (isLava) {
        world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.runtime.sound?.playSplash(0.7);
        this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.LAVA_BUCKET, count: 1 },
          toast: '已盛取岩浆桶',
        };
      }
      if (isSnow && ((meta & 0x03) === 3 || (meta & 0x03) === 0)) {
        world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.runtime.sound?.playSnowStep();
        this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.POWDER_SNOW_BUCKET, count: 1 },
          toast: '已盛取细雪桶',
        };
      }
      if (waterLvl === 3) {
        world.setMeta(bx, by, bz, CAULDRON_META_EMPTY);
        this.runtime.sound?.playSplash(0.7);
        this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_empty');
        this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
        return {
          handled: true,
          consumeHeldCount: 1,
          giveItem: { blockId: BlockId.WATER_BUCKET, count: 1 },
          toast: '已盛取水桶',
        };
      }
      return { handled: false };
    }

    if (heldItem === BlockId.GLASS_BOTTLE && waterLvl > 0) {
      world.setMeta(bx, by, bz, waterLvl - 1);
      this.runtime.sound?.playSplash(0.5);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_bottle');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        giveItem: { blockId: BlockId.WATER_BOTTLE, count: 1 },
        toast: `已装取水瓶 (剩 ${waterLvl - 1}/3)`,
      };
    }

    if (heldItem === BlockId.WATER_BOTTLE && !isLava && !isSnow && waterLvl < 3) {
      const nextLvl = waterLvl + 1;
      world.setMeta(bx, by, bz, nextLvl);
      this.runtime.sound?.playSplash(0.5);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'cauldron_pour_bottle');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        replaceHeldItem: BlockId.GLASS_BOTTLE,
        toast: `炼药锅水量 ${nextLvl}/3`,
      };
    }

    return { handled: false };
  }

  public interactJukebox(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = this.runtime.world;
    if (world.getBlock(bx, by, bz) !== BlockId.JUKEBOX) return { handled: false };

    const existing = world.getBlockEntity(bx, by, bz);
    const partial =
      existing && typeof (existing.data as Partial<JukeboxBlockEntityData>).recordId === 'number'
        ? (existing.data as Partial<JukeboxBlockEntityData>)
        : null;
    const prevRecord = partial?.recordId ?? 0;

    if (prevRecord !== 0 && prevRecord !== BlockId.AIR) {
      world.setBlockEntity(bx, by, bz, null);
      this.runtime.sound?.playClick(false);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'jukebox_eject');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      if (this.runtime.callbacks.onSpawnDrop) {
        this.runtime.callbacks.onSpawnDrop(bx, by + 1.0, bz, prevRecord as BlockId, 1);
        return {
          handled: true,
          toast: '已弹出音乐唱片',
        };
      }
      return {
        handled: true,
        giveItem: { blockId: prevRecord as BlockId, count: 1 },
        toast: '已取出音乐唱片',
      };
    }

    if (!isMusicDisc(heldItem)) {
      return { handled: true, toast: '手持音乐唱片右键插入唱片机' };
    }

    const payload: JukeboxBlockEntityData = { recordId: heldItem };
    world.setBlockEntity(bx, by, bz, {
      type: 'jukebox',
      data: payload as unknown as Record<string, unknown>,
    });

    const discIndex =
      heldItem === BlockId.MUSIC_DISC_CAT
        ? 0
        : heldItem === BlockId.MUSIC_DISC_BLOCKS
          ? 1
          : 2;
    const discName = discIndex === 0 ? 'Cat' : discIndex === 1 ? 'Blocks' : 'Pigstep';
    this.runtime.sound?.playDiscMelody(discIndex);
    this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'jukebox_insert');
    this.runtime.callbacks.onContainerChanged?.(bx, by, bz);

    return {
      handled: true,
      consumeHeldCount: 1,
      toast: `♪ 正在播放音乐唱片：${discName}`,
    };
  }

  public interactLectern(
    x: number,
    y: number,
    z: number,
    heldItem: BlockId = BlockId.AIR,
  ): WorkstationInteractionResult {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = this.runtime.world;
    if (world.getBlock(bx, by, bz) !== BlockId.LECTERN) return { handled: false };

    const meta = world.getMeta(bx, by, bz);
    const existing = world.getBlockEntity(bx, by, bz);
    const prevData = (existing?.data ?? {}) as Partial<LecternBlockEntityData>;
    const hasBook = prevData.hasBook === true;

    if (!hasBook) {
      if (heldItem !== BlockId.BOOK) {
        return { handled: true, toast: '手持书本右键放置到讲台' };
      }
      const next: LecternBlockEntityData = { hasBook: true, page: 0 };
      world.setBlockEntity(bx, by, bz, {
        type: 'lectern',
        data: next as unknown as Record<string, unknown>,
      });
      world.setMeta(bx, by, bz, meta | 0x04);
      this.runtime.sound?.playClick(true);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'lectern_place_book');
      this.runtime.callbacks.onContainerChanged?.(bx, by, bz);
      return {
        handled: true,
        consumeHeldCount: 1,
        toast: '已放置书本（第 1/15 页 · 信号 1）',
      };
    }

    const nextPage = ((typeof prevData.page === 'number' ? Math.floor(prevData.page) : 0) + 1) % 15;
    const next: LecternBlockEntityData = { hasBook: true, page: nextPage };
    world.setBlockEntity(bx, by, bz, {
      type: 'lectern',
      data: next as unknown as Record<string, unknown>,
    });
    this.runtime.sound?.playClick(true);
    this.runtime.callbacks.onLecternPulse?.(bx, by, bz);
    this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'lectern_turn_page');
    this.runtime.callbacks.onContainerChanged?.(bx, by, bz);

    return {
      handled: true,
      toast: `讲台翻页：第 ${nextPage + 1}/15 页（信号 ${nextPage + 1}）`,
    };
  }

  public interactFarmlandTill(x: number, y: number, z: number): boolean {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < MIN_Y || by + 1 > MAX_Y) return false;

    const world = this.runtime.world;
    const id = world.getBlock(bx, by, bz);
    if (id === BlockId.ROOTED_DIRT) {
      world.setBlock(bx, by, bz, BlockId.DIRT, 0);
      this.runtime.callbacks.onSpawnDrop?.(bx, by + 1, bz, BlockId.HANGING_ROOTS, 1);
      this.runtime.sound?.playClick(true);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'rooted_dirt_till');
      return true;
    }

    if (
      (id === BlockId.DIRT || id === BlockId.GRASS) &&
      world.getBlock(bx, by + 1, bz) === BlockId.AIR
    ) {
      const hydrated = this.hasWaterNear(bx, by, bz, 4);
      world.setBlock(bx, by, bz, BlockId.FARMLAND, hydrated ? 7 : 0);
      this.runtime.sound?.playClick(true);
      this.runtime.callbacks.onBlockStateChanged?.(bx, by, bz, 'farmland_till');
      return true;
    }

    return false;
  }
}
