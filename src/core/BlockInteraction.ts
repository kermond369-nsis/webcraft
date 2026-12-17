import { BlockId, getToolProps, isCandleBlock } from '../voxel/BlockRegistry';
import { type PlayerWorldAccess } from '../player/PlayerController';
import { FluidAndWorkstationSystem, type WorkstationInteractionResult } from '../systems/fluids/FluidAndWorkstationSystem';
import { applyWorkstationInteractionResult } from './PlayerActions';
import { openHudInventory } from './GameInput';
import { type Game } from './Game';

export function createBlockInteraction(game: Game): NonNullable<PlayerWorldAccess['onInteractBlock']> {
  return (x: number, y: number, z: number, blockId: BlockId): boolean => {
    game.sound.unlock();
    const heldId = game.inventory.getSelectedSlot().blockId as BlockId;

    // Crafting Table -> open Crafting modal with 3x3 Crafting Table unlocked (#45-2)
    if (blockId === BlockId.CRAFTING_TABLE) {
      if (game.input.isPointerLocked()) {
        game.suppressPauseOnUnlock = true;
        game.input.exitPointerLock();
      }
      game.sound.playClick(true);
      openHudInventory(game, 'crafting', true);
      return true;
    }

    // Stonecutter / Enchanting Table -> open Crafting modal
    if (blockId === BlockId.STONECUTTER || blockId === BlockId.ENCHANTING_TABLE) {
      if (game.input.isPointerLocked()) {
        game.suppressPauseOnUnlock = true;
        game.input.exitPointerLock();
      }
      game.sound.playClick(true);
      openHudInventory(game, 'crafting', true);
      return true;
    }

    // Anvil -> chime & open Crafting/Equipment panel
    if (blockId === BlockId.ANVIL) {
      game.sound.playAnvil();
      if (game.input.isPointerLocked()) {
        game.suppressPauseOnUnlock = true;
        game.input.exitPointerLock();
      }
      openHudInventory(game, 'crafting', true);
      game.hud.showToast('铁砧已就绪', 'info', 1400);
      return true;
    }

    // Red Bed -> set respawn point & sleep through night/thunderstorm to dawn (0) (#45-10)
    if (blockId === BlockId.RED_BED) {
      game.survivalVitals.setRespawnPos([x + 0.5, y + 0.65, z + 0.5], [x, y, z]);
      const isNight = game.worldTime >= 12541 && game.worldTime <= 23458;
      const isStorm = game.weatherSystem.getWeather() === 'thunderstorm';
      if (isNight || isStorm) {
        game.worldTime = 0;
        if (isStorm) {
          game.setWeather('clear', true);
        }
        game.hud.showToast('重生点已设置 · 一夜安眠，黎明已至！', 'success', 2200);
      } else {
        game.hud.showToast('已设置床重生点（夜晚或雷暴时可入睡）', 'info', 1800);
      }
      game.sound.playClick(true);
      return true;
    }

    // Phase 4 Cave Vines: right-click berried vine harvests 1 Glow Berry
    if (blockId === BlockId.CAVE_VINES) {
      const harvested = game.cavesSystem.tryHarvestGlowBerry(x, y, z);
      if (harvested) {
        game.itemEntityManager.spawnBlockDrop(BlockId.GLOW_BERRIES, 1, [x, y, z]);
        game.hud.showToast('采摘发光浆果 ×1', 'success', 1400);
        return true;
      }
      return false;
    }

    // Phase 4 Candles: right-click lit candle extinguishes it
    if (isCandleBlock(blockId)) {
      const extinguished = game.cavesSystem.tryExtinguishCandle(x, y, z);
      if (extinguished) {
        game.hud.showToast('已熄灭蜡烛', 'info', 1200);
        return true;
      }
      return false;
    }

    // Cauldron, Composter, Jukebox, Lectern interactions
    if (blockId === BlockId.CAULDRON) {
      const res = game.fluidSystem.interactCauldron(x, y, z, heldId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }
    if (blockId === BlockId.COMPOSTER) {
      const res = game.fluidSystem.interactComposter(x, y, z, heldId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }
    if (blockId === BlockId.JUKEBOX) {
      const res = game.fluidSystem.interactJukebox(x, y, z, heldId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }
    if (blockId === BlockId.LECTERN) {
      const res = game.fluidSystem.interactLectern(x, y, z, heldId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }
    if (blockId === BlockId.CAMPFIRE) {
      // Preserve Flint & Steel fallthrough to onUseItemOnBlock for relighting extinguished campfires
      if (heldId === BlockId.FLINT_AND_STEEL) {
        return false;
      }
      const isShovel = getToolProps(heldId)?.kind === 'shovel';
      const isCampfireFood =
        heldId === BlockId.RAW_BEEF ||
        heldId === BlockId.RAW_PORKCHOP ||
        heldId === BlockId.RAW_CHICKEN ||
        heldId === BlockId.POTATO;
      if (isShovel || isCampfireFood) {
        const fluidExt = game.fluidSystem as FluidAndWorkstationSystem & {
          interactCampfire?: (
            cx: number,
            cy: number,
            cz: number,
            item: BlockId,
          ) => WorkstationInteractionResult;
        };
        if (typeof fluidExt.interactCampfire === 'function') {
          const res = fluidExt.interactCampfire(x, y, z, heldId);
          return applyWorkstationInteractionResult(game, res, [x, y, z]);
        }
      }
      return false;
    }

    // Redstone interactive blocks & all 10 storage/workstation containers
    const result = game.redstoneEngine.onBlockInteracted(x, y, z);
    if (result.openContainer) {
      const openKind = result.openContainer.kind;
      const isTrapped = openKind === 'trapped_chest';
      if (isTrapped) {
        game.redstoneEngine.setTrappedChestOpen(x, y, z, true);
      }
      if (openKind === 'chest' || openKind === 'trapped_chest' || openKind === 'barrel') {
        game.sound.playChestOpen();
      }

      if (game.input.isPointerLocked()) {
        game.suppressPauseOnUnlock = true;
        game.input.exitPointerLock();
      }

      game.mobileControls.setGameplayOverlayVisible(false);
      game.hud.openContainer(result.openContainer, {
        onContainerSlotsChange: (pos, slots) => {
          game.redstoneEngine.setContainerSlots(pos[0], pos[1], pos[2], slots);
          game.fluidSystem.notifyWorkstationChanged(pos[0], pos[1], pos[2]);
        },
        onClose: () => {
          if (isTrapped) {
            game.redstoneEngine.setTrappedChestOpen(x, y, z, false);
          }
          if (openKind === 'chest' || openKind === 'trapped_chest' || openKind === 'barrel') {
            game.sound.playChestClose();
          }
          if (
            !game.menuOverlay.isVisible() &&
            !game.hud.isInventoryOpen() &&
            !game.survivalVitals.isDead &&
            !game.mobileControls.isActive()
          ) {
            game.input.requestPointerLock();
          }
        },
      });
    }
    return result.handled;
  };
}
