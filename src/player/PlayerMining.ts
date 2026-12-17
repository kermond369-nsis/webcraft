/**
 * Player block mining: creative instant break, survival hardness/tool-speed
 * progress, drop resolution through LootTable, and full-inventory protection
 * when the world has no dropped-item callback.
 */

import type { InputManager } from '../core/InputManager';
import type { GameMode, InventorySlot, Vec3 } from '../core/types';
import { BlockId, getBlockDef, getMaxStackSize } from '../voxel/BlockRegistry';
import type { RaycastHit } from '../voxel/Raycaster';
import type { Inventory } from './Inventory';
import {
  getMiningSpeedMultiplier as computeLootMiningSpeed,
  resolveBlockDrops,
  type ItemDrop,
} from './LootTable';
import {
  CREATIVE_BREAK_COOLDOWN,
  SURVIVAL_REBREAK_COOLDOWN,
} from './PlayerConstants';
import type { PlayerModifiers, PlayerWorldAccess } from './PlayerController';

export interface PlayerMiningHost {
  gameMode: GameMode;
  targetHit: RaycastHit | null;
  miningTarget: Vec3 | null;
  miningProgress: number;
  miningElapsed: number;
  mineCooldown: number;
  eyesInWater: boolean;
  grounded: boolean;
  getModifiers(): Readonly<PlayerModifiers>;
}

export function resetMiningState(host: PlayerMiningHost): void {
  host.miningElapsed = 0;
  host.miningProgress = 0;
  host.miningTarget = null;
}

/**
 * Pure capacity check mirroring `Inventory.addItem`: can all resolved block drops be
 * inserted (stacking onto partial stacks first, then empty slots) without loss?
 */
function dropsFitInInventory(slots: readonly InventorySlot[], drops: readonly ItemDrop[]): boolean {
  const sim = slots.map((slot) => ({ blockId: slot.blockId, count: slot.count }));

  for (const drop of drops) {
    if (drop.blockId === BlockId.AIR || drop.count <= 0) continue;
    const maxStack = getMaxStackSize(drop.blockId);
    let remaining = Math.floor(drop.count);

    if (maxStack > 1) {
      for (let i = 0; i < sim.length && remaining > 0; i++) {
        if (sim[i].blockId === drop.blockId && sim[i].count > 0 && sim[i].count < maxStack) {
          const add = Math.min(maxStack - sim[i].count, remaining);
          sim[i].count += add;
          remaining -= add;
        }
      }
    }
    for (let i = 0; i < sim.length && remaining > 0; i++) {
      if (sim[i].blockId === BlockId.AIR || sim[i].count <= 0) {
        const add = Math.min(maxStack, remaining);
        sim[i].blockId = drop.blockId;
        sim[i].count = add;
        remaining -= add;
      }
    }
    if (remaining > 0) return false;
  }
  return true;
}

/**
 * Breaks `(bx, by, bz)` and emits resolved survival drops.
 * Returns `false` without breaking when there is no `onBlockDrops` handler and the
 * inventory cannot hold every drop — the caller keeps mining instead of destroying items.
 */
function breakBlockAndEmitDrops(
  bx: number,
  by: number,
  bz: number,
  brokenBlockId: BlockId,
  brokenMeta: number,
  heldToolId: number,
  inventory: Inventory,
  world: PlayerWorldAccess,
): boolean {
  const drops = resolveBlockDrops(brokenBlockId, brokenMeta, heldToolId);
  if (!world.onBlockDrops && drops.length > 0 && !dropsFitInInventory(inventory.getSlots(), drops)) {
    return false;
  }

  world.onBreakBlock?.(bx, by, bz, brokenBlockId);
  if (drops.length === 0) return true;

  if (world.onBlockDrops) {
    world.onBlockDrops(bx, by, bz, drops);
    return true;
  }
  for (let i = 0; i < drops.length; i++) {
    inventory.addItem(drops[i].blockId, drops[i].count);
  }
  return true;
}

/**
 * Handles left-click / left-hold mining for one frame. Right-click handling lives
 * in PlayerItemUse.
 */
export function updatePlayerMining(
  host: PlayerMiningHost,
  dt: number,
  input: InputManager,
  inventory: Inventory,
  world: PlayerWorldAccess,
  emitHandSwing: (world: PlayerWorldAccess) => void,
): void {
  if (host.mineCooldown > 0) host.mineCooldown = Math.max(0, host.mineCooldown - dt);

  const leftClicked = input.consumeLeftClick();
  const selected = inventory.getSelectedSlot();

  // Swing arm even on air punch
  if (leftClicked) {
    emitHandSwing(world);
  }

  // --- Mining (Left-click / Left-hold) ---
  if ((input.leftDown || leftClicked) && host.targetHit) {
    const hit = host.targetHit;
    const [bx, by, bz] = hit.blockPos;
    const def = getBlockDef(hit.blockId);

    if (host.gameMode === 'creative') {
      resetMiningState(host);
      if (leftClicked || host.mineCooldown <= 0) {
        world.onBreakBlock?.(bx, by, bz, hit.blockId);
        emitHandSwing(world);
        host.mineCooldown = CREATIVE_BREAK_COOLDOWN;
      }
    } else {
      if (def.hardness < 0) {
        resetMiningState(host);
      } else if (def.hardness === 0) {
        resetMiningState(host);
        if (leftClicked || host.mineCooldown <= 0) {
          const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
          const broke = breakBlockAndEmitDrops(
            bx,
            by,
            bz,
            hit.blockId,
            prevMeta,
            selected.blockId,
            inventory,
            world,
          );
          if (broke) {
            emitHandSwing(world);
            host.mineCooldown = SURVIVAL_REBREAK_COOLDOWN;
          }
        }
      } else if (host.mineCooldown <= 0) {
        const sameTarget =
          host.miningTarget !== null &&
          host.miningTarget[0] === bx &&
          host.miningTarget[1] === by &&
          host.miningTarget[2] === bz;

        if (!sameTarget) {
          host.miningTarget = [bx, by, bz];
          host.miningElapsed = 0;
          host.miningProgress = 0;
        }

        // Pass eyesInWater (NOT inWater) so ankle-deep water does not trigger 5x underwater slowdown
        const speedMult = computeLootMiningSpeed(
          hit.blockId,
          selected.blockId,
          host.getModifiers().miningSpeedMult,
          host.eyesInWater,
          host.grounded,
        );
        // Authentic MC 1.17 mining duration formula: breakTime = (hardness * 1.5) / speedMult
        const breakDuration = def.hardness * 1.5;
        host.miningElapsed += dt * speedMult;
        host.miningProgress = Math.min(1, host.miningElapsed / breakDuration);

        if (host.miningElapsed >= breakDuration) {
          const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
          const broke = breakBlockAndEmitDrops(
            bx,
            by,
            bz,
            hit.blockId,
            prevMeta,
            selected.blockId,
            inventory,
            world,
          );
          if (broke) {
            emitHandSwing(world);
            resetMiningState(host);
            host.mineCooldown = SURVIVAL_REBREAK_COOLDOWN;
          }
        }
      }
    }
  } else {
    resetMiningState(host);
    if (!input.leftDown) {
      host.mineCooldown = 0;
    }
  }
}
