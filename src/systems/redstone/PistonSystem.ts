/**
 * Complete 6-Direction Piston & Sticky Piston Engine for WebCraft.
 *
 * Implements authentic Redstone piston mechanics:
 * - 6-direction push/pull up to a strict 12-block limit (`PISTON_MAX_PUSH_LIMIT`).
 * - Recursive Slime Block transitive adhesion (glues adjacent movable blocks,
 *   drags behind slime blocks, slides cleanly past immovable blocks on sides/rear,
 *   and aborts cleanly if any forward destination is blocked or exceeds 12 blocks).
 * - Immovable blocks: `BEDROCK`, `OBSIDIAN`, extended `PISTON`/`STICKY_PISTON`,
 *   `PISTON_HEAD`, `CHEST`, `HOPPER`, and world Y boundaries.
 * - Breakable-on-push blocks (cleared cleanly without counting toward push limit):
 *   `REDSTONE_DUST`, `REDSTONE_TORCH`, `LEVER`, `STONE_BUTTON`, `OAK_BUTTON`,
 *   `PRESSURE_PLATE`, `REPEATER`, `COMPARATOR`, `TORCH`, `WATER`, `IRON_DOOR`,
 *   `OAK_DOOR`, `OAK_LEAVES`.
 * - 1-Tick Sticky Piston Block-Spitting: a 1-RT (<= 2 game ticks) pulse that pushed
 *   at least one block causes a Sticky Piston to retract its head WITHOUT pulling
 *   the pushed block back; a subsequent 1-RT pulse into empty air grabs and pulls it
 *   back — enabling compact 1-piston T-Flip-Flops!
 * - Smooth ~125ms `PistonMoveAnimation[]` descriptors + player AABB push nudge callback.
 */

import type { PistonMoveAnimation, Vec3 } from '../../core/types';
import { BlockId, isMovableByPiston } from '../../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../../voxel/Chunk';
import type { SoundEngine } from '../../audio/SoundEngine';
import {
  DIR6_DX,
  DIR6_DY,
  DIR6_DZ,
  Dir6,
  PISTON_ANIMATION_DURATION_MS,
  PISTON_MAX_PUSH_LIMIT,
  PISTON_SPIT_MAX_PULSE_TICKS,
  getPistonFacing,
  isDoorUpper,
  isPistonExtended,
  oppositeDir6,
  packPistonHeadMeta,
  posKey,
  setPistonExtended,
  worldSetBlock,
  worldSetMeta,
  worldSetPower,
  type RedstoneEventCallbacks,
  type RedstoneWorldAccess,
} from './RedstoneBits';

/** Blocks popped/cleared cleanly when pushed into by a piston or pushed structure. */
const BREAKABLE_ON_PUSH = new Set<number>([
  // Existing Phase 1-2 breakables
  BlockId.REDSTONE_DUST,
  BlockId.REDSTONE_TORCH,
  BlockId.LEVER,
  BlockId.STONE_BUTTON,
  BlockId.OAK_BUTTON,
  BlockId.PRESSURE_PLATE,
  BlockId.REPEATER,
  BlockId.COMPARATOR,
  BlockId.TORCH,
  BlockId.WATER,
  BlockId.IRON_DOOR,
  BlockId.OAK_DOOR,
  BlockId.OAK_LEAVES,
  // Phase 4 & MC 1.17 fluids, fire, flora, leaves, caves & decorations
  BlockId.LAVA,
  BlockId.FIRE,
  BlockId.COBWEB,
  BlockId.CACTUS,
  BlockId.CAVE_VINES,
  BlockId.POINTED_DRIPSTONE,
  BlockId.SMALL_AMETHYST_BUD,
  BlockId.MEDIUM_AMETHYST_BUD,
  BlockId.LARGE_AMETHYST_BUD,
  BlockId.AMETHYST_CLUSTER,
  BlockId.CANDLE,
  BlockId.AMETHYST_CANDLE,
  BlockId.VERDIGRIS_CANDLE,
  BlockId.CRIMSON_CANDLE,
  BlockId.MOSS_BLOCK,
  BlockId.MOSS_CARPET,
  BlockId.AZALEA,
  BlockId.FLOWERING_AZALEA,
  BlockId.AZALEA_LEAVES,
  BlockId.FLOWERING_AZALEA_LEAVES,
  BlockId.BIG_DRIPLEAF,
  BlockId.SMALL_DRIPLEAF,
  BlockId.SPORE_BLOSSOM,
  BlockId.GLOW_LICHEN,
  BlockId.HANGING_ROOTS,
  BlockId.BIRCH_LEAVES,
  BlockId.SPRUCE_LEAVES,
  BlockId.LADDER,
  BlockId.LANTERN,
  BlockId.SOUL_LANTERN,
  BlockId.SOUL_TORCH,
  BlockId.CAMPFIRE,
  BlockId.WHEAT_CROPS,
  BlockId.SUGAR_CANE,
  BlockId.OAK_SAPLING,
  BlockId.BIRCH_SAPLING,
  BlockId.SPRUCE_SAPLING,
  BlockId.TALL_GRASS,
  BlockId.POPPY,
  BlockId.DANDELION,
  BlockId.PUMPKIN,
  BlockId.JACK_O_LANTERN,
  BlockId.MELON,
  // MC 1.17 Redstone plates, tripwire & rails
  BlockId.OAK_PRESSURE_PLATE,
  BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE,
  BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE,
  BlockId.TRIPWIRE_HOOK,
  BlockId.TRIPWIRE,
  BlockId.RAIL,
  BlockId.POWERED_RAIL,
  BlockId.DETECTOR_RAIL,
  BlockId.ACTIVATOR_RAIL,
]);

/** Blocks that can NEVER be moved or pushed into (in addition to extended pistons). */
const ALWAYS_IMMOVABLE = new Set<number>([
  BlockId.BEDROCK,
  BlockId.OBSIDIAN,
  BlockId.PISTON_HEAD,
  BlockId.CHEST,
  BlockId.TRAPPED_CHEST,
  BlockId.BARREL,
  BlockId.HOPPER,
  BlockId.DISPENSER,
  BlockId.DROPPER,
  BlockId.FURNACE,
  BlockId.BLAST_FURNACE,
  BlockId.SMOKER,
  BlockId.BREWING_STAND,
  BlockId.JUKEBOX,
  BlockId.LECTERN,
  BlockId.ENCHANTING_TABLE,
  BlockId.ANVIL,
  BlockId.RED_BED,
  BlockId.DAYLIGHT_DETECTOR,
  BlockId.SCULK_SENSOR,
  BlockId.BUDDING_AMETHYST,
]);

/** Returns true for sticky adhesion blocks (`SLIME_BLOCK` and `HONEY_BLOCK`). */
export function isStickyPistonBlock(blockId: BlockId | number): boolean {
  return blockId === BlockId.SLIME_BLOCK || blockId === BlockId.HONEY_BLOCK;
}

/**
 * Authentic Minecraft 1.15–1.17 adhesion rule:
 * Both Slime Blocks and Honey Blocks adhere to adjacent movable blocks,
 * EXCEPT `SLIME_BLOCK` and `HONEY_BLOCK` NEVER stick to each other!
 */
export function canStickyBlocksAdhere(
  stickyId: BlockId | number,
  neighborId: BlockId | number,
): boolean {
  if (stickyId === BlockId.SLIME_BLOCK && neighborId === BlockId.HONEY_BLOCK) return false;
  if (stickyId === BlockId.HONEY_BLOCK && neighborId === BlockId.SLIME_BLOCK) return false;
  return true;
}

/** World interface required by `PistonSystem` with optional drop hook for popped breakable blocks. */
export interface PistonWorldAccess extends RedstoneWorldAccess {
  /** Optional hook fired when a Piston breaks a breakable-on-push block (rails, torches, flowers, tripwire, etc.). */
  onBreakableBlockPopped?: (
    x: number,
    y: number,
    z: number,
    blockId: BlockId,
    meta: number,
  ) => void;
}

/** Snapshot of a breakable block destroyed by a piston move (used for drops & Redstone cleanup). */
export interface PoppedBreakableBlock {
  pos: Vec3;
  blockId: BlockId;
  meta: number;
}

export interface PistonActionResult {
  moved: boolean;
  /** True if the piston moved on the same tick already and caller should defer next check. */
  deferred?: boolean;
  /** All world coordinates modified (old + new + broken + piston + head) for network refresh. */
  affectedPositions: Vec3[];
  /** Destination coordinates of moved Observers (which trigger a 1-RT arrival pulse). */
  movedObservers: Vec3[];
  /** Visual interpolation descriptors emitted for this move. */
  animations: PistonMoveAnimation[];
  /** Breakable blocks destroyed during this piston move (for Redstone/Tripwire/Rail cleanup). */
  poppedBlocks?: PoppedBreakableBlock[];
}

interface ResolvedStructure {
  canMove: boolean;
  toPush: Vec3[];
  toDestroy: Vec3[];
  moveDir: Dir6;
}

interface BlockSnapshot {
  from: Vec3;
  to: Vec3;
  blockId: BlockId;
  meta: number;
}

interface PistonRuntimeState {
  lastActionTick: number;
  lastExtendTick: number;
  pushedBlocksOnExtend: boolean;
}

export function isBreakableByPiston(blockId: BlockId | number): boolean {
  return BREAKABLE_ON_PUSH.has(blockId);
}

export function isImmovableByPiston(blockId: BlockId | number, meta: number, y: number): boolean {
  if (y < MIN_Y || y > MAX_Y) return true;
  if (blockId === BlockId.AIR) return false;
  if (BREAKABLE_ON_PUSH.has(blockId)) return false;
  if (ALWAYS_IMMOVABLE.has(blockId)) return true;
  if (
    (blockId === BlockId.PISTON || blockId === BlockId.STICKY_PISTON) &&
    isPistonExtended(meta)
  ) {
    return true;
  }
  return !isMovableByPiston(blockId, meta);
}

/**
 * Manages Piston & Sticky Piston extension, retraction, Slime Block structure
 * resolution, 1-tick block-spitting, animation events, and player nudging.
 */
export class PistonSystem {
  private readonly world: PistonWorldAccess;
  private readonly sound?: SoundEngine;
  private callbacks: RedstoneEventCallbacks;
  private readonly pistonStates = new Map<string, PistonRuntimeState>();
  private lastPlayerPos: Vec3 | null = null;

  constructor(
    world: PistonWorldAccess,
    sound?: SoundEngine,
    callbacks: RedstoneEventCallbacks = {},
  ) {
    this.world = world;
    this.sound = sound;
    this.callbacks = callbacks;
  }

  public setCallbacks(callbacks: RedstoneEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public setPlayerPosition(pos: Vec3 | null): void {
    this.lastPlayerPos = pos ? [pos[0], pos[1], pos[2]] : null;
  }

  public clearState(x: number, y: number, z: number): void {
    this.pistonStates.delete(posKey(x, y, z));
  }

  public reset(): void {
    this.pistonStates.clear();
    this.lastPlayerPos = null;
  }

  /** Returns true if the piston at `(x,y,z)` already actuated on `currentTick` (prevents 0-tick bounce). */
  public actedThisTick(x: number, y: number, z: number, currentTick: number): boolean {
    const st = this.pistonStates.get(posKey(x, y, z));
    return st !== undefined && st.lastActionTick >= currentTick;
  }

  /**
   * Attempts to extend the Piston or Sticky Piston at `(px, py, pz)`.
   */
  public tryExtend(px: number, py: number, pz: number, currentTick: number): PistonActionResult {
    const empty: PistonActionResult = {
      moved: false,
      affectedPositions: [],
      movedObservers: [],
      animations: [],
    };

    const blockId = this.world.getBlock(px, py, pz);
    if (blockId !== BlockId.PISTON && blockId !== BlockId.STICKY_PISTON) return empty;
    const meta = this.world.getMeta(px, py, pz);
    if (isPistonExtended(meta)) return empty;

    const key = posKey(px, py, pz);
    const existing = this.pistonStates.get(key);
    if (existing && existing.lastActionTick >= currentTick) {
      return { ...empty, deferred: true };
    }

    const isSticky = blockId === BlockId.STICKY_PISTON;
    const facing = getPistonFacing(meta);
    const dx = DIR6_DX[facing];
    const dy = DIR6_DY[facing];
    const dz = DIR6_DZ[facing];
    const headX = px + dx;
    const headY = py + dy;
    const headZ = pz + dz;

    if (headY < MIN_Y || headY > MAX_Y) return empty;

    const structure = this.resolveStructure(
      [px, py, pz],
      [headX, headY, headZ],
      facing,
      null,
    );
    if (!structure.canMove) return empty;

    // 1. Snapshot all blocks to move BEFORE mutating the world (order-independent!)
    const snapshots: BlockSnapshot[] = [];
    const affectedPositions: Vec3[] = [
      [px, py, pz],
      [headX, headY, headZ],
    ];
    const movedObservers: Vec3[] = [];
    const animations: PistonMoveAnimation[] = [];

    for (let i = 0; i < structure.toPush.length; i++) {
      const [fx, fy, fz] = structure.toPush[i];
      const tx = fx + dx;
      const ty = fy + dy;
      const tz = fz + dz;
      const bId = this.world.getBlock(fx, fy, fz);
      const bMeta = this.world.getMeta(fx, fy, fz);
      snapshots.push({
        from: [fx, fy, fz],
        to: [tx, ty, tz],
        blockId: bId,
        meta: bMeta,
      });
      affectedPositions.push([fx, fy, fz], [tx, ty, tz]);
      if (bId === BlockId.OBSERVER) {
        movedObservers.push([tx, ty, tz]);
      }
      if (bId === BlockId.PISTON || bId === BlockId.STICKY_PISTON) {
        this.pistonStates.delete(posKey(fx, fy, fz));
      }
      animations.push({
        from: [fx, fy, fz],
        to: [tx, ty, tz],
        blockId: bId,
        meta: bMeta,
        durationMs: PISTON_ANIMATION_DURATION_MS,
      });
    }

    // 2. Clear breakable-on-push blocks (including partner half of doors)
    const poppedBlocks: PoppedBreakableBlock[] = [];
    for (let i = 0; i < structure.toDestroy.length; i++) {
      const [bx, by, bz] = structure.toDestroy[i];
      this.destroyBreakableBlock(bx, by, bz, affectedPositions, poppedBlocks);
    }

    // 3. Clear vacated source cells & reset cached power
    for (let i = 0; i < snapshots.length; i++) {
      const [fx, fy, fz] = snapshots[i].from;
      worldSetBlock(this.world, fx, fy, fz, BlockId.AIR, 0);
      worldSetPower(this.world, fx, fy, fz, 0);
    }

    // 4. Write moved blocks into destinations with clean power byte (recomputed by RedstoneEngine)
    for (let i = 0; i < snapshots.length; i++) {
      const snap = snapshots[i];
      const [tx, ty, tz] = snap.to;
      worldSetBlock(this.world, tx, ty, tz, snap.blockId, snap.meta);
      worldSetPower(this.world, tx, ty, tz, 0);
    }

    // 5. Place PISTON_HEAD and mark piston base EXTENDED
    const headMeta = packPistonHeadMeta(facing, isSticky);
    worldSetBlock(this.world, headX, headY, headZ, BlockId.PISTON_HEAD, headMeta);
    worldSetPower(this.world, headX, headY, headZ, 0);
    worldSetMeta(this.world, px, py, pz, setPistonExtended(meta, true));
    worldSetPower(this.world, px, py, pz, 15);

    animations.push({
      from: [px, py, pz],
      to: [headX, headY, headZ],
      blockId: BlockId.PISTON_HEAD,
      meta: headMeta,
      durationMs: PISTON_ANIMATION_DURATION_MS,
    });

    this.pistonStates.set(key, {
      lastActionTick: currentTick,
      lastExtendTick: currentTick,
      pushedBlocksOnExtend: snapshots.length > 0,
    });

    this.sound?.playPiston(true);
    if (animations.length > 0) {
      this.callbacks.onPistonMove?.(animations);
    }
    this.applyPlayerPushNudge(animations, dx, dy, dz);

    return {
      moved: true,
      affectedPositions,
      movedObservers,
      animations,
      poppedBlocks,
    };
  }

  /**
   * Retracts an extended Piston or Sticky Piston at `(px, py, pz)`.
   * Implements 1-tick Sticky Piston block-spitting when pulse duration <= 2 game ticks
   * and the extension had actually pushed at least one block.
   */
  public tryRetract(px: number, py: number, pz: number, currentTick: number): PistonActionResult {
    const empty: PistonActionResult = {
      moved: false,
      affectedPositions: [],
      movedObservers: [],
      animations: [],
    };

    const blockId = this.world.getBlock(px, py, pz);
    if (blockId !== BlockId.PISTON && blockId !== BlockId.STICKY_PISTON) return empty;
    const meta = this.world.getMeta(px, py, pz);
    if (!isPistonExtended(meta)) return empty;

    const key = posKey(px, py, pz);
    const prevState = this.pistonStates.get(key);
    if (prevState && prevState.lastActionTick >= currentTick) {
      return { ...empty, deferred: true };
    }

    const isSticky = blockId === BlockId.STICKY_PISTON;
    const facing = getPistonFacing(meta);
    const dx = DIR6_DX[facing];
    const dy = DIR6_DY[facing];
    const dz = DIR6_DZ[facing];
    const headX = px + dx;
    const headY = py + dy;
    const headZ = pz + dz;

    // Authentic 1-RT Sticky Piston block-spitting check:
    // - Pulse 1 (pushed block from +1 to +2, de-powered within <= 2 game ticks): SPIT block at +2!
    // - Pulse 2 (extended into air at +1, pushedBlocksOnExtend=false): GRAB & PULL block from +2 to +1!
    const shouldSpitBlock =
      isSticky &&
      prevState !== undefined &&
      prevState.pushedBlocksOnExtend &&
      currentTick - prevState.lastExtendTick <= PISTON_SPIT_MAX_PULSE_TICKS;

    const pullDir = oppositeDir6(facing);
    const pdx = DIR6_DX[pullDir];
    const pdy = DIR6_DY[pullDir];
    const pdz = DIR6_DZ[pullDir];

    let snapshots: BlockSnapshot[] = [];
    let toDestroy: Vec3[] = [];
    const affectedPositions: Vec3[] = [
      [px, py, pz],
      [headX, headY, headZ],
    ];
    const movedObservers: Vec3[] = [];
    const animations: PistonMoveAnimation[] = [];

    if (isSticky && !shouldSpitBlock) {
      const pullStartX = px + dx * 2;
      const pullStartY = py + dy * 2;
      const pullStartZ = pz + dz * 2;

      if (pullStartY >= MIN_Y && pullStartY <= MAX_Y) {
        const pullBlockId = this.world.getBlock(pullStartX, pullStartY, pullStartZ);
        const pullMeta = this.world.getMeta(pullStartX, pullStartY, pullStartZ);
        // Sticky pistons only pull movable, non-air, non-breakable blocks
        if (
          pullBlockId !== BlockId.AIR &&
          !BREAKABLE_ON_PUSH.has(pullBlockId) &&
          !isImmovableByPiston(pullBlockId, pullMeta, pullStartY)
        ) {
          const structure = this.resolveStructure(
            [px, py, pz],
            [pullStartX, pullStartY, pullStartZ],
            pullDir,
            [headX, headY, headZ],
          );
          if (structure.canMove) {
            toDestroy = structure.toDestroy;
            snapshots = structure.toPush.map(([fx, fy, fz]) => {
              const tx = fx + pdx;
              const ty = fy + pdy;
              const tz = fz + pdz;
              const bId = this.world.getBlock(fx, fy, fz);
              const bMeta = this.world.getMeta(fx, fy, fz);
              affectedPositions.push([fx, fy, fz], [tx, ty, tz]);
              if (bId === BlockId.OBSERVER) {
                movedObservers.push([tx, ty, tz]);
              }
              if (bId === BlockId.PISTON || bId === BlockId.STICKY_PISTON) {
                this.pistonStates.delete(posKey(fx, fy, fz));
              }
              animations.push({
                from: [fx, fy, fz],
                to: [tx, ty, tz],
                blockId: bId,
                meta: bMeta,
                durationMs: PISTON_ANIMATION_DURATION_MS,
              });
              return {
                from: [fx, fy, fz] as Vec3,
                to: [tx, ty, tz] as Vec3,
                blockId: bId,
                meta: bMeta,
              };
            });
          }
          // If pulled structure is blocked (e.g. >12 blocks or obsidian behind a slime branch),
          // the sticky piston still retracts its own head cleanly without moving the blocked group!
        }
      }
    }

    // 1. Remove PISTON_HEAD if present
    if (this.world.getBlock(headX, headY, headZ) === BlockId.PISTON_HEAD) {
      const headMeta = this.world.getMeta(headX, headY, headZ);
      animations.push({
        from: [headX, headY, headZ],
        to: [px, py, pz],
        blockId: BlockId.PISTON_HEAD,
        meta: headMeta,
        durationMs: PISTON_ANIMATION_DURATION_MS,
      });
      worldSetBlock(this.world, headX, headY, headZ, BlockId.AIR, 0);
      worldSetPower(this.world, headX, headY, headZ, 0);
    }

    // 2. Clear any breakable blocks crushed by pulled slime-attached blocks
    const poppedBlocks: PoppedBreakableBlock[] = [];
    for (let i = 0; i < toDestroy.length; i++) {
      const [bx, by, bz] = toDestroy[i];
      this.destroyBreakableBlock(bx, by, bz, affectedPositions, poppedBlocks);
    }

    // 3. Clear vacated source positions of pulled blocks
    for (let i = 0; i < snapshots.length; i++) {
      const [fx, fy, fz] = snapshots[i].from;
      worldSetBlock(this.world, fx, fy, fz, BlockId.AIR, 0);
      worldSetPower(this.world, fx, fy, fz, 0);
    }

    // 4. Write pulled blocks into destinations
    for (let i = 0; i < snapshots.length; i++) {
      const snap = snapshots[i];
      const [tx, ty, tz] = snap.to;
      worldSetBlock(this.world, tx, ty, tz, snap.blockId, snap.meta);
      worldSetPower(this.world, tx, ty, tz, 0);
    }

    // 5. Clear EXTENDED bit on piston base
    worldSetMeta(this.world, px, py, pz, setPistonExtended(meta, false));
    worldSetPower(this.world, px, py, pz, 0);

    this.pistonStates.set(key, {
      lastActionTick: currentTick,
      lastExtendTick: prevState?.lastExtendTick ?? -999,
      pushedBlocksOnExtend: false,
    });

    this.sound?.playPiston(false);
    if (animations.length > 0) {
      this.callbacks.onPistonMove?.(animations);
    }
    if (snapshots.length > 0) {
      this.applyPlayerPushNudge(animations, pdx, pdy, pdz);
    }

    return {
      moved: true,
      affectedPositions,
      movedObservers,
      animations,
      poppedBlocks,
    };
  }

  // =========================================================================
  // Minecraft-Authentic Piston & Slime Block Structure Resolver
  // =========================================================================

  /**
   * Resolves all blocks to push/pull starting at `startPos` in direction `moveDir`,
   * recursively expanding Slime Block adhesion while enforcing `PISTON_MAX_PUSH_LIMIT` (12).
   */
  public resolveStructure(
    pistonPos: Vec3,
    startPos: Vec3,
    moveDir: Dir6,
    ignoredHeadPos: Vec3 | null,
  ): ResolvedStructure {
    const toPush: Vec3[] = [];
    const toDestroy: Vec3[] = [];
    const pushSet = new Set<string>();
    const destroySet = new Set<string>();

    const mdx = DIR6_DX[moveDir];
    const mdy = DIR6_DY[moveDir];
    const mdz = DIR6_DZ[moveDir];

    const isPistonBase = (x: number, y: number, z: number): boolean =>
      x === pistonPos[0] && y === pistonPos[1] && z === pistonPos[2];

    const isIgnoredHead = (x: number, y: number, z: number): boolean =>
      ignoredHeadPos !== null &&
      x === ignoredHeadPos[0] &&
      y === ignoredHeadPos[1] &&
      z === ignoredHeadPos[2];

    const isAirOrHead = (x: number, y: number, z: number): boolean => {
      if (isIgnoredHead(x, y, z)) return true;
      return this.world.getBlock(x, y, z) === BlockId.AIR;
    };

    const isBreakable = (x: number, y: number, z: number): boolean => {
      if (isIgnoredHead(x, y, z)) return false;
      return BREAKABLE_ON_PUSH.has(this.world.getBlock(x, y, z));
    };

    const isBlockedImmovable = (x: number, y: number, z: number): boolean => {
      if (y < MIN_Y || y > MAX_Y) return true;
      if (isPistonBase(x, y, z)) return true;
      if (isIgnoredHead(x, y, z)) return false;
      return isImmovableByPiston(this.world.getBlock(x, y, z), this.world.getMeta(x, y, z), y);
    };

    const markDestroy = (x: number, y: number, z: number): void => {
      const k = posKey(x, y, z);
      if (!destroySet.has(k)) {
        destroySet.add(k);
        toDestroy.push([x, y, z]);
      }
    };

    const addBlockLine = (ox: number, oy: number, oz: number): boolean => {
      if (oy < MIN_Y || oy > MAX_Y) return false;
      if (isPistonBase(ox, oy, oz)) return false;
      if (isAirOrHead(ox, oy, oz)) return true;
      if (isBreakable(ox, oy, oz)) {
        markDestroy(ox, oy, oz);
        return true;
      }
      if (isBlockedImmovable(ox, oy, oz)) return false;

      const originKey = posKey(ox, oy, oz);
      if (pushSet.has(originKey)) return true;

      // 1. Collect contiguous blocks dragged behind `origin` by Slime / Honey Blocks (-moveDir)
      const behindChain: Vec3[] = [[ox, oy, oz]];
      let cx = ox;
      let cy = oy;
      let cz = oz;
      while (true) {
        const curStickyId = this.world.getBlock(cx, cy, cz);
        if (!isStickyPistonBlock(curStickyId)) break;

        const bx = cx - mdx;
        const by = cy - mdy;
        const bz = cz - mdz;
        if (by < MIN_Y || by > MAX_Y) break;
        if (isPistonBase(bx, by, bz) || isAirOrHead(bx, by, bz) || isBreakable(bx, by, bz)) {
          break;
        }
        const behindId = this.world.getBlock(bx, by, bz);
        // Authentic MC 1.15–1.17: Slime Blocks and Honey Blocks NEVER stick to each other!
        if (!canStickyBlocksAdhere(curStickyId, behindId)) {
          break;
        }
        if (isBlockedImmovable(bx, by, bz)) {
          // Sticky block breaks off cleanly from immovable blocks behind it
          break;
        }
        if (pushSet.has(posKey(bx, by, bz))) {
          break;
        }
        behindChain.push([bx, by, bz]);
        if (toPush.length + behindChain.length > PISTON_MAX_PUSH_LIMIT) {
          return false;
        }
        cx = bx;
        cy = by;
        cz = bz;
      }

      if (toPush.length + behindChain.length > PISTON_MAX_PUSH_LIMIT) {
        return false;
      }

      for (let i = behindChain.length - 1; i >= 0; i--) {
        const p = behindChain[i];
        const k = posKey(p[0], p[1], p[2]);
        if (!pushSet.has(k)) {
          pushSet.add(k);
          toPush.push(p);
        }
      }

      // 2. Push forward along +moveDir until air, breakable block, or already-moving block
      let dist = 1;
      while (true) {
        const nx = ox + mdx * dist;
        const ny = oy + mdy * dist;
        const nz = oz + mdz * dist;

        if (ny < MIN_Y || ny > MAX_Y) return false;
        if (isPistonBase(nx, ny, nz)) return false;

        const nk = posKey(nx, ny, nz);
        if (pushSet.has(nk)) {
          // Block ahead is already part of this moving structure
          return true;
        }
        if (isAirOrHead(nx, ny, nz)) {
          return true;
        }
        if (isBreakable(nx, ny, nz)) {
          markDestroy(nx, ny, nz);
          return true;
        }
        if (isBlockedImmovable(nx, ny, nz)) {
          return false;
        }

        if (toPush.length >= PISTON_MAX_PUSH_LIMIT) {
          return false;
        }
        pushSet.add(nk);
        toPush.push([nx, ny, nz]);
        dist++;
      }
    };

    const addBranchingBlocks = (sx: number, sy: number, sz: number): boolean => {
      const sourceStickyId = this.world.getBlock(sx, sy, sz);
      for (let d = 0; d < 6; d++) {
        const ax = sx + DIR6_DX[d];
        const ay = sy + DIR6_DY[d];
        const az = sz + DIR6_DZ[d];
        if (ay < MIN_Y || ay > MAX_Y) continue;
        if (pushSet.has(posKey(ax, ay, az))) continue;
        if (isAirOrHead(ax, ay, az) || isBreakable(ax, ay, az)) continue;
        // Sticky blocks break off cleanly when adjacent to immovable blocks or the piston base
        if (isBlockedImmovable(ax, ay, az)) continue;
        // Authentic MC 1.15–1.17: Slime Blocks and Honey Blocks NEVER adhere to each other!
        const neighborId = this.world.getBlock(ax, ay, az);
        if (!canStickyBlocksAdhere(sourceStickyId, neighborId)) continue;

        if (!addBlockLine(ax, ay, az)) {
          return false;
        }
      }
      return true;
    };

    if (!addBlockLine(startPos[0], startPos[1], startPos[2])) {
      return { canMove: false, toPush: [], toDestroy: [], moveDir };
    }

    // BFS over all collected blocks: whenever a SLIME_BLOCK or HONEY_BLOCK is included, adhere its neighbors
    for (let i = 0; i < toPush.length; i++) {
      const [bx, by, bz] = toPush[i];
      if (isStickyPistonBlock(this.world.getBlock(bx, by, bz))) {
        if (!addBranchingBlocks(bx, by, bz)) {
          return { canMove: false, toPush: [], toDestroy: [], moveDir };
        }
      }
    }

    return { canMove: true, toPush, toDestroy, moveDir };
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  private destroyBreakableBlock(
    x: number,
    y: number,
    z: number,
    affected: Vec3[],
    poppedBlocks: PoppedBreakableBlock[],
  ): void {
    const bId = this.world.getBlock(x, y, z);
    if (bId === BlockId.AIR) return;
    const bMeta = this.world.getMeta(x, y, z);
    worldSetBlock(this.world, x, y, z, BlockId.AIR, 0);
    worldSetPower(this.world, x, y, z, 0);
    affected.push([x, y, z]);
    poppedBlocks.push({ pos: [x, y, z], blockId: bId, meta: bMeta });

    // Emit drop callback for breakable items (skip intangible fluids/fire)
    if (bId !== BlockId.WATER && bId !== BlockId.LAVA && bId !== BlockId.FIRE) {
      if (this.callbacks.onBreakableBlockPopped) {
        this.callbacks.onBreakableBlockPopped(x, y, z, bId, bMeta);
      } else if (this.world.onBreakableBlockPopped) {
        this.world.onBreakableBlockPopped(x, y, z, bId, bMeta);
      }
    }

    // Keep 2-block doors clean if one half is broken by a piston (drop emitted once above)
    if (bId === BlockId.IRON_DOOR || bId === BlockId.OAK_DOOR) {
      const partnerY = isDoorUpper(bMeta) ? y - 1 : y + 1;
      if (partnerY >= MIN_Y && partnerY <= MAX_Y && this.world.getBlock(x, partnerY, z) === bId) {
        worldSetBlock(this.world, x, partnerY, z, BlockId.AIR, 0);
        worldSetPower(this.world, x, partnerY, z, 0);
        affected.push([x, partnerY, z]);
      }
    }
  }

  /**
   * Checks whether the player's AABB intersects any destination voxel of a piston move
   * and emits a clean push nudge delta so the player rides pistons smoothly without clipping.
   */
  private applyPlayerPushNudge(
    animations: readonly PistonMoveAnimation[],
    dx: number,
    dy: number,
    dz: number,
  ): void {
    if (!this.lastPlayerPos || !this.callbacks.onPlayerNudge) return;
    const [px, py, pz] = this.lastPlayerPos;
    const pMinX = px - 0.32;
    const pMaxX = px + 0.32;
    const pMinY = py;
    const pMaxY = py + 1.8;
    const pMinZ = pz - 0.32;
    const pMaxZ = pz + 0.32;

    for (let i = 0; i < animations.length; i++) {
      const [tx, ty, tz] = animations[i].to;
      const overlaps =
        pMaxX > tx &&
        pMinX < tx + 1 &&
        pMaxY > ty &&
        pMinY < ty + 1 &&
        pMaxZ > tz &&
        pMinZ < tz + 1;
      if (overlaps) {
        this.callbacks.onPlayerNudge(dx * 1.02, dy > 0 ? 1.05 : dy * 1.02, dz * 1.02);
        return;
      }
    }
  }
}
