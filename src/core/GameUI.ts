import { BlockId } from '../voxel/BlockRegistry';
import { HUD } from '../ui/HUD';
import { DebugOverlay } from '../ui/DebugOverlay';
import { MenuOverlay } from '../ui/MenuOverlay';
import { MobileControls } from '../ui/MobileControls';
import { canCraft, CRAFTING_RECIPES, craftRecipe, maxCraftable } from '../systems/crafting/CraftingSystem';
import { syncArmorEquipment } from './PlayerActions';
import { returnToMainMenuFromDeath } from './Respawn';
import { handleManualSave, resetToNewWorld } from './WorldSession';
import {
  resumeGame,
  toggleInventoryModal,
  togglePauseMenu,
  applyRenderDistance,
  applyGameMode,
} from './GameInput';
import { type Game } from './Game';

export function setupUI(game: Game): void {
  game.hud = new HUD(game.roots.hudRoot, {
    inventory: game.inventory,
    iconDataUrls: game.atlas.iconDataUrls,
    gameMode: game.gameMode,
    wearingSnowBoots: game.wearingSnowBoots,
    craftingProvider: {
      getRecipes: () => CRAFTING_RECIPES,
      canCraft: (recipe) => canCraft(game.inventory.getSlots(), recipe),
      maxCraftable: (recipe) => maxCraftable(game.inventory.getSlots(), recipe),
      craft: (recipeId, times = 1) => {
        game.sound.unlock();
        const crafted = craftRecipe(game.inventory, recipeId, times);
        if (crafted > 0) {
          game.sound.playClick(true);
        }
        return crafted;
      },
    },
    onInventoryToggle: (open) => {
      if (open) {
        game.mobileControls.setGameplayOverlayVisible(false);
        return;
      }
      if (
        !game.menuOverlay.isVisible() &&
        !game.hud.isContainerOpen() &&
        !game.survivalVitals.isDead &&
        !game.mobileControls.isActive()
      ) {
        game.input.requestPointerLock();
      }
    },
    onRequestGameModeChange: (mode) => applyGameMode(game, mode),
    onToggleSnowBoots: (desiredWearing) => handleToggleSnowBootsFromUI(game, desiredWearing),
    onArmorSlotClick: (slotIdx, fromInvSlotIdx) => {
      game.sound.unlock();
      if (typeof fromInvSlotIdx === 'number' && fromInvSlotIdx >= 0) {
        const swapped = game.inventory.swapArmorWithSlot(slotIdx, fromInvSlotIdx);
        if (swapped) {
          game.hud.clearHeldSlot();
          game.sound.playClick(true);
          syncArmorEquipment(game);
        }
      } else {
        // Unequip armor piece into first open inventory slot
        const worn = game.inventory.getArmorSlot(slotIdx);
        if (worn.blockId !== BlockId.AIR && worn.count > 0) {
          const added = game.inventory.addItem(worn.blockId, 1);
          if (added > 0) {
            game.inventory.setArmorSlot(slotIdx, { blockId: BlockId.AIR, count: 0 });
            game.sound.playClick(false);
            syncArmorEquipment(game);
          } else {
            game.hud.showToast('背包已满，无法卸下护甲', 'info', 1400);
          }
        }
      }
    },
  });
  game.hud.setCrosshairVisible(false);

  game.mobileControls = new MobileControls(game.roots.hudRoot, {
    input: game.input,
    mode: game.mobileControlsMode,
    onToggleInventory: () => toggleInventoryModal(game),
    onToggleMenu: () => togglePauseMenu(game),
    onCycleCamera: () => {
      game.cycleCameraMode();
    },
    onDropItem: () => {
      game.dropHeldItem(false);
    },
    onActiveChange: (active) => {
      if (active && game.input.isPointerLocked()) {
        game.suppressPauseOnUnlock = true;
        game.input.exitPointerLock();
      }
    },
  });

  game.debugOverlay = new DebugOverlay(
    game.roots.debugRoot,
    false,
    {
      onTogglePause: () => game.toggleRedstonePause(),
      onStepTick: () => game.stepRedstoneTick(),
      onSpeedChange: (speed) => game.applyRedstoneSpeed(speed),
    },
    {
      onToggleWeather: () => game.toggleWeather(),
      onTriggerLightning: () => {
        game.triggerLightning();
      },
      onOxidationSpeedChange: (speed) => game.setOxidationSpeed(speed),
    },
  );

  game.menuOverlay = new MenuOverlay(game.roots.menuRoot, {
    renderDistance: game.renderDistance,
    gameMode: game.gameMode,
    seed: game.seed,
    redstonePaused: game.redstoneEngine.paused,
    redstoneSpeed: game.redstoneEngine.simSpeed,
    weather: game.weatherSystem.getWeather(),
    oxidationSpeed: game.copperSystem.getOxidationSpeed(),
    mobileControlsMode: game.mobileControlsMode,
    wearingSnowBoots: game.wearingSnowBoots,
    callbacks: {
      onResume: () => resumeGame(game),
      onRenderDistanceChange: (distance) => applyRenderDistance(game, distance),
      onGameModeChange: (mode) => applyGameMode(game, mode),
      onManualSave: () => handleManualSave(game),
      onNewWorld: (newSeed) => resetToNewWorld(game, newSeed),
      onRedstonePauseChange: (paused) => game.setRedstonePaused(paused),
      onRedstoneSpeedChange: (speed) => game.applyRedstoneSpeed(speed),
      onWeatherChange: (weather) => game.setWeather(weather),
      onOxidationSpeedChange: (speed) => game.setOxidationSpeed(speed),
      onTriggerLightning: () => {
        game.triggerLightning();
      },
      onMobileControlsModeChange: (mode) => game.setMobileControlsMode(mode),
      onToggleSnowBoots: () => handleToggleSnowBootsFromUI(game, !game.wearingSnowBoots),
    },
  });
  game.menuOverlay.show(false);
  game.mobileControls.setGameplayOverlayVisible(false);

  // Sync armor & survival UI initial state
  syncArmorEquipment(game);
  game.unsubInventory = game.inventory.subscribe(() => {
    syncArmorEquipment(game);
  });
  game.hud.updateSurvivalVitals(
    game.survivalVitals.getHUDState(),
    game.inventory.getArmorStats().defense,
    game.gameMode,
  );
  game.hud.updateStatusEffects(game.statusEffects.getActiveEffects());
  if (game.survivalVitals.isDead) {
    game.hud.showDeathScreen(
      game.survivalVitals.lastDeathMessage || '你死了',
      () => game.respawnPlayer(),
      () => returnToMainMenuFromDeath(game),
    );
  }
}

function handleToggleSnowBootsFromUI(game: Game, desiredWearing: boolean): void {
  game.sound.unlock();
  if (
    desiredWearing &&
    game.gameMode === 'survival' &&
    !game.inventory.hasItem(BlockId.LEATHER_BOOTS) &&
    game.inventory.getArmorSlot(3).blockId !== BlockId.LEATHER_BOOTS
  ) {
    game.hud.showToast('背包中尚未拥有防陷雪靴（可在合成台制作）', 'info', 1800);
    return;
  }
  game.setWearingSnowBoots(desiredWearing);
  game.sound.playClick(desiredWearing);
  game.hud.showToast(
    desiredWearing ? '已穿戴防陷雪靴（可在粉雪上行走）' : '已脱下防陷雪靴',
    desiredWearing ? 'success' : 'info',
    1500,
  );
}
