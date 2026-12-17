import { type GameMode } from './types';
import { returnToMainMenuFromDeath } from './Respawn';
import { clampRenderDistance } from './GameSession';
import { type Game } from './Game';

export function resumeGame(game: Game): void {
  game.sound.unlock();
  game.hasEnteredWorld = true;
  game.menuOverlay.hide();
  if (game.hud.isInventoryOpen()) {
    game.hud.closeInventory();
  }
  if (game.hud.isContainerOpen()) {
    game.hud.closeContainer();
  }
  if (game.survivalVitals.isDead) {
    game.hud.showDeathScreen(
      game.survivalVitals.lastDeathMessage || '你死了',
      () => game.respawnPlayer(),
      () => returnToMainMenuFromDeath(game),
    );
    return;
  }
  if (!game.mobileControls.isActive()) {
    game.input.requestPointerLock();
  }
}

export function toggleInventoryModal(game: Game): void {
  if (game.menuOverlay.isVisible() || game.survivalVitals.isDead) return;
  if (game.hud.isContainerOpen()) {
    game.hud.closeContainer();
  } else if (game.hud.isInventoryOpen()) {
    game.hud.closeInventory();
  } else {
    if (game.input.isPointerLocked()) {
      game.suppressPauseOnUnlock = true;
      game.input.exitPointerLock();
    }
    openHudInventory(game, undefined, false);
  }
}

export function togglePauseMenu(game: Game): void {
  if (game.survivalVitals.isDead) return;
  if (game.hud.isContainerOpen()) {
    game.hud.closeContainer();
  } else if (game.hud.isInventoryOpen()) {
    game.hud.closeInventory();
  } else if (game.menuOverlay.isVisible() && game.hasEnteredWorld) {
    resumeGame(game);
  } else if (!game.menuOverlay.isVisible()) {
    if (game.input.isPointerLocked()) {
      game.suppressPauseOnUnlock = true;
      game.input.exitPointerLock();
    }
    game.mobileControls.setGameplayOverlayVisible(false);
    game.menuOverlay.show(true);
  }
}

export function applyRenderDistance(game: Game, distance: number): void {
  const clamped = clampRenderDistance(distance);
  game.renderDistance = clamped;
  game.chunkManager.setRenderDistance(clamped);
  game.renderer.setFarPlane(Math.max(240, clamped * 16 + 128));
  game.effects.updateWorldTime(
    game.worldTime,
    game.renderDistance,
    game.voxelMaterials,
    game.weatherSystem.getStormIntensity(),
    {
      cameraY: game.renderer.camera.position.y,
      eyesInOpaqueBlock: game.player.eyesInOpaqueBlock || game.player.cameraInOpaqueBlock,
      eyesInPowderSnow: game.player.eyesInPowderSnow,
      blindness: game.statusEffects.getModifiers(game.player.inWater).blindness,
    },
  );
}

export function applyGameMode(game: Game, mode: GameMode): void {
  game.gameMode = mode;
  game.player.setGameMode(mode);
  game.hud.setGameMode(mode);
  game.menuOverlay.setGameMode(mode);
  if (mode === 'creative' && game.survivalVitals.isDead) {
    game.respawnPlayer();
  }
  game.hud.showToast(mode === 'creative' ? '已切换至创造模式' : '已切换至生存模式', 'info', 1800);
}

export function connectInput(game: Game): () => void {
  const handleCanvasClick = (): void => {
    game.sound.unlock();
    if (
      game.menuOverlay.isVisible() ||
      game.hud.isInventoryOpen() ||
      game.hud.isContainerOpen() ||
      game.survivalVitals.isDead ||
      game.mobileControls.isActive()
    ) {
      return;
    }
    if (!game.input.isPointerLocked()) {
      game.hasEnteredWorld = true;
      game.input.requestPointerLock();
    }
  };

  const handlePointerLockChange = (locked: boolean): void => {
    if (locked) {
      game.hasEnteredWorld = true;
      game.suppressPauseOnUnlock = false;
      if (game.menuOverlay.isVisible()) {
        game.menuOverlay.hide();
      }
      if (game.hud.isInventoryOpen()) {
        game.hud.closeInventory();
      }
      if (game.hud.isContainerOpen()) {
        game.hud.closeContainer();
      }
      return;
    }

    // Pointer unlocked
    if (game.spyglassActive) {
      game.setSpyglassActive(false);
    }
    if (game.suppressPauseOnUnlock) {
      game.suppressPauseOnUnlock = false;
      return;
    }
    if (
      game.survivalVitals.isDead ||
      game.hud.isInventoryOpen() ||
      game.hud.isContainerOpen() ||
      game.mobileControls.isActive()
    ) {
      return;
    }
    if (!game.menuOverlay.isVisible()) {
      game.menuOverlay.show(true);
    }
  };

  const handleKeyDown = (code: string, e: KeyboardEvent): void => {
    game.sound.unlock();

    if (code === 'F3') {
      e.preventDefault();
      game.debugOverlay.toggle();
      syncF3HudState(game);
      return;
    }

    // Bug #5: F5 camera perspective cycle (never refreshes browser)
    if (code === 'F5') {
      e.preventDefault();
      if (
        !game.menuOverlay.isVisible() &&
        !game.hud.isInventoryOpen() &&
        !game.hud.isContainerOpen() &&
        !game.survivalVitals.isDead
      ) {
        game.cycleCameraMode();
      }
      return;
    }

    // Bug #3: Q / Ctrl+Q drop 1 / full stack as 3D ItemEntity
    if (code === 'KeyQ') {
      if (
        game.menuOverlay.isVisible() ||
        game.hud.isInventoryOpen() ||
        game.hud.isContainerOpen() ||
        game.survivalVitals.isDead
      ) {
        return;
      }
      e.preventDefault();
      game.dropHeldItem(e.ctrlKey || e.metaKey);
      return;
    }

    // Redstone simulation pause toggle (P)
    if (code === 'KeyP') {
      if (game.menuOverlay.isVisible()) return;
      e.preventDefault();
      game.toggleRedstonePause();
      return;
    }

    // Single-step 1 Redstone tick (.)
    if (code === 'Period') {
      if (game.menuOverlay.isVisible()) return;
      e.preventDefault();
      game.stepRedstoneTick();
      return;
    }

    // Manual lightning strike trigger (L)
    if (code === 'KeyL') {
      if (
        game.menuOverlay.isVisible() ||
        game.hud.isInventoryOpen() ||
        game.hud.isContainerOpen() ||
        game.survivalVitals.isDead
      ) {
        return;
      }
      e.preventDefault();
      game.triggerLightning();
      return;
    }

    if (code === 'KeyE') {
      if (game.menuOverlay.isVisible() || game.survivalVitals.isDead) return;
      e.preventDefault();
      toggleInventoryModal(game);
      return;
    }

    if (code === 'Escape') {
      if (game.survivalVitals.isDead) return;
      if (
        game.hud.isContainerOpen() ||
        game.hud.isInventoryOpen() ||
        (game.menuOverlay.isVisible() && game.hasEnteredWorld) ||
        (!game.menuOverlay.isVisible() && !game.input.isPointerLocked())
      ) {
        e.preventDefault();
        togglePauseMenu(game);
      }
    }
  };

  const handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      void game.saveWorld('unload');
    }
  };

  const handlePageUnload = (): void => {
    void game.saveWorld('unload');
  };

  const canvas = game.renderer.domElement;
  canvas.addEventListener('click', handleCanvasClick);
  const unlock = game.input.onPointerLockChange(handlePointerLockChange);
  const keyDown = game.input.onKeyDown(handleKeyDown);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', handlePageUnload);
  window.addEventListener('beforeunload', handlePageUnload);
  return () => {
    unlock();
    keyDown();
    canvas.removeEventListener('click', handleCanvasClick);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pagehide', handlePageUnload);
    window.removeEventListener('beforeunload', handlePageUnload);
  };
}

export function openHudInventory(
  game: Game,
  tab: 'backpack' | 'crafting' | 'creative' | undefined,
  craftingTable: boolean,
): void {
  game.hud.openBackpack(tab, { craftingTable });
}

export function syncF3HudState(game: Game): void {
  game.hud.setF3Open(game.debugOverlay.isVisible());
}
