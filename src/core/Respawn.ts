import { type DamageSource, type Vec3 } from './types';
import { BlockId, isSolid } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y, worldToChunkCoord } from '../voxel/Chunk';
import { getSpawnPoint } from '../world/WorldGenerator';
import { syncArmorEquipment } from './PlayerActions';
import { type Game } from './Game';

/** Respawns the player after death at their Bed respawn point (if intact) or safe world spawn. */
export function respawnPlayer(game: Game): void {
  if (game.respawnPending || game.resettingWorld || game.disposed) return;
  game.sound.unlock();

  const savedRespawn = game.survivalVitals.getRespawnPos();
  const anchor = savedRespawn?.bedPos ?? savedRespawn?.pos;
  if (anchor && !ensureRespawnChunk(game, anchor)) return;

  let targetPos = savedRespawn?.pos;
  if (savedRespawn?.bedPos) {
    const [bx, by, bz] = savedRespawn.bedPos;
    if (game.chunkManager.getBlock(bx, by, bz) !== BlockId.RED_BED) {
      game.survivalVitals.setRespawnPos(null);
      targetPos = undefined;
      game.hud.showToast('床已被破坏，已返回初始重生点', 'info', 2000);
    }
  }

  if (!targetPos) {
    const spawn = getSpawnPoint(game.seed);
    if (!ensureRespawnChunk(game, spawn)) return;
    const safeY = resolveSafeSpawnY(game, spawn[0], spawn[1], spawn[2]);
    targetPos = [spawn[0], safeY, spawn[2]];
  }

  game.hud.hideDeathScreen();
  game.survivalVitals.respawn();
  game.statusEffects.clearAll();
  game.bowDrawing = false;
  game.bowDrawSec = 0;
  game.player.setPosition(targetPos);
  game.player.setRotation(0, -0.18);
  game.player.setModifiers({ isDead: false, hurtTilt: 0 });
  game.playerAvatar?.setHurtFlash(0);
  game.player.applyToCamera(game.renderer.camera, game.playerWorldAccess);
  syncArmorEquipment(game);

  game.hud.updateSurvivalVitals(
    game.survivalVitals.getHUDState(),
    game.inventory.getArmorStats().defense,
    game.gameMode,
  );
  game.hud.updateStatusEffects([]);

  if (!game.menuOverlay.isVisible() && !game.mobileControls.isActive()) {
    game.input.requestPointerLock();
  }
}

// An unloaded bed reads as air. Resume the same checks once its terrain is available.
export function ensureRespawnChunk(game: Game, [x, , z]: Vec3): boolean {
  const cx = worldToChunkCoord(x);
  const cz = worldToChunkCoord(z);
  if (game.chunkManager.isChunkLoaded(cx, cz)) return true;

  game.respawnPending = true;
  const loading = game.chunkManager.ensureSpawnChunksLoaded(x, z).catch((err) => {
    console.warn('[WebCraft] Failed to load respawn area:', err);
  });
  void loading.then(() => {
    game.respawnPending = false;
    if (game.disposed || game.resettingWorld) return;
    if (game.chunkManager.isChunkLoaded(cx, cz)) {
      game.respawnPlayer();
      return;
    }
    game.hud.showDeathScreen(
      '重生点加载失败，请重试',
      () => game.respawnPlayer(),
      () => returnToMainMenuFromDeath(game),
    );
  });
  return false;
}

export function handlePlayerDeath(game: Game, _source: DamageSource, deathMessage: string): void {
  if (game.spyglassActive) {
    game.setSpyglassActive(false);
  }
  game.bowDrawing = false;
  game.bowDrawSec = 0;

  if (game.hud.isInventoryOpen()) {
    game.hud.closeInventory();
  }
  if (game.hud.isContainerOpen()) {
    game.hud.closeContainer();
  }
  if (game.input.isPointerLocked()) {
    game.suppressPauseOnUnlock = true;
    game.input.exitPointerLock();
  }
  game.mobileControls.setGameplayOverlayVisible(false);

  // Drop all 36 inventory + 4 armor slots as scattered 3D ItemEntities
  const dropped = game.inventory.drainAllSlotsAndArmor();
  if (dropped.length > 0) {
    game.itemEntityManager.spawnDeathDrops(dropped, game.player.getPosition());
  }
  syncArmorEquipment(game);

  game.statusEffects.clearAll();
  game.sound.playDeath();
  game.hud.showDeathScreen(
    deathMessage,
    () => game.respawnPlayer(),
    () => returnToMainMenuFromDeath(game),
  );
}

export function returnToMainMenuFromDeath(game: Game): void {
  game.hud.hideDeathScreen();
  game.menuOverlay.show(true);
}

/**
 * Ensures a fresh-world spawn coordinate rests cleanly on dry solid terrain with
 * 2 blocks of open headroom (guards against trees overlapping the spawn column).
 */
export function resolveSafeSpawnY(game: Game, x: number, preferredY: number, z: number): number {
  const bx = Math.floor(x);
  const bz = Math.floor(z);
  const footY = Math.floor(preferredY);

  if (
    footY >= MIN_Y + 1 &&
    footY <= MAX_Y - 2 &&
    isSolid(game.chunkManager.getBlock(bx, footY - 1, bz)) &&
    !isSolid(game.chunkManager.getBlock(bx, footY, bz)) &&
    !isSolid(game.chunkManager.getBlock(bx, footY + 1, bz)) &&
    game.chunkManager.getBlock(bx, footY, bz) !== BlockId.WATER
  ) {
    return preferredY;
  }

  for (let y = MAX_Y - 2; y >= MIN_Y + 1; y--) {
    if (isSolid(game.chunkManager.getBlock(bx, y, bz))) {
      const above1 = game.chunkManager.getBlock(bx, y + 1, bz);
      const above2 = game.chunkManager.getBlock(bx, y + 2, bz);
      if (!isSolid(above1) && !isSolid(above2) && above1 !== BlockId.WATER) {
        return y + 1.05;
      }
    }
  }

  return preferredY;
}
