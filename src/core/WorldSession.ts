import {
  type MobileControlsMode,
  type OxidationSpeed,
  type Vec3,
  type WeatherType,
  type WorldSaveMeta,
} from './types';
import { type Chunk } from '../voxel/Chunk';
import { getSpawnPoint } from '../world/WorldGenerator';
import { clampRenderDistance, DEFAULT_WORLD_NAME, DEFAULT_SEED, DEFAULT_RENDER_DISTANCE } from './GameSession';
import { syncArmorEquipment } from './PlayerActions';
import { resolveSafeSpawnY } from './Respawn';
import { resumeGame } from './GameInput';
import { type Game } from './Game';

function isValidOxidationSpeed(v: unknown): v is OxidationSpeed {
  return v === 1 || v === 10 || v === 60 || v === 300;
}

function isValidMobileControlsMode(v: unknown): v is MobileControlsMode {
  return v === 'auto' || v === 'on' || v === 'off';
}

export async function loadSession(game: Game) {
  // 1. Initialize IndexedDB persistence (non-fatal fallback if restricted browser)
  let savedMeta: WorldSaveMeta | null = null;
  try {
    await game.saveManager.init();
    game.saveAvailable = true;
  } catch (err) {
    game.saveAvailable = false;
    console.warn('[WebCraft] IndexedDB unavailable, running in volatile memory mode:', err);
  }
  // Once the database opens, an unreadable record must never create a replacement world.
  if (game.saveAvailable) savedMeta = await game.saveManager.loadWorldMeta(game.worldId);

  // 2. Restore saved world metadata or initialize a fresh world
  let initialPos: Vec3;
  let initialYaw = 0;
  let initialPitch = -0.18;
  let initialWeather: WeatherType = 'clear';
  let initialOxidationSpeed: OxidationSpeed = 1;
  let initialWearingSnowBoots = false;
  let initialMobileControlsMode: MobileControlsMode = 'auto';
  const isFreshWorld = savedMeta === null;
  game.restoreClocks(savedMeta);

  if (savedMeta) {
    game.worldName = savedMeta.name || DEFAULT_WORLD_NAME;
    game.seed = savedMeta.seed;
    game.worldCreatedAt = savedMeta.createdAt || Date.now();
    game.gameMode = savedMeta.gameMode === 'creative' ? 'creative' : 'survival';
    game.renderDistance = clampRenderDistance(
      savedMeta.renderDistance ?? DEFAULT_RENDER_DISTANCE,
    );

    if (savedMeta.weather === 'thunderstorm' || savedMeta.weather === 'clear') {
      initialWeather = savedMeta.weather;
    }
    if (isValidOxidationSpeed(savedMeta.oxidationSpeed)) {
      initialOxidationSpeed = savedMeta.oxidationSpeed;
    }
    if (typeof savedMeta.wearingSnowBoots === 'boolean') {
      initialWearingSnowBoots = savedMeta.wearingSnowBoots;
    }
    if (isValidMobileControlsMode(savedMeta.mobileControlsMode)) {
      initialMobileControlsMode = savedMeta.mobileControlsMode;
    }

    if (Array.isArray(savedMeta.inventory) && savedMeta.inventory.length > 0) {
      game.inventory.deserialize(savedMeta.inventory);
    }
    game.inventory.deserializeArmor(savedMeta.armor, initialWearingSnowBoots);
    game.inventory.selectHotbar(savedMeta.hotbarIndex ?? 0);

    initialPos = [
      Number.isFinite(savedMeta.playerPos?.[0]) ? savedMeta.playerPos[0] : 0.5,
      Number.isFinite(savedMeta.playerPos?.[1]) ? savedMeta.playerPos[1] : 28,
      Number.isFinite(savedMeta.playerPos?.[2]) ? savedMeta.playerPos[2] : 0.5,
    ];
    initialYaw = Number.isFinite(savedMeta.playerYaw) ? savedMeta.playerYaw : 0;
    initialPitch = Number.isFinite(savedMeta.playerPitch) ? savedMeta.playerPitch : -0.18;
  } else {
    game.seed = DEFAULT_SEED;
    game.worldCreatedAt = Date.now();
    game.gameMode = 'survival';
    game.renderDistance = DEFAULT_RENDER_DISTANCE;
    game.inventory.applyStarterKit();
    initialPos = getSpawnPoint(game.seed);
  }

  game.wearingSnowBoots = game.inventory.getArmorStats().hasLeatherBoots;
  game.mobileControlsMode = initialMobileControlsMode;
  return { savedMeta, initialPos, initialYaw, initialPitch, initialWeather, initialOxidationSpeed, isFreshWorld };
}

export type LoadedSession = Awaited<ReturnType<typeof loadSession>>;

/** Scans newly streamed-in chunks once so persisted Hoppers, Furnaces & Fluids activate automatically. */
export function syncLoadedChunksWithSystems(game: Game): void {
  if (game.chunkManager.loadedChunks === game.scannedChunkKeys.size) {
    return;
  }
  const loaded = game.chunkManager.getAllLoadedChunks();
  for (let i = 0; i < loaded.length; i++) {
    const chunk = loaded[i];
    if (!game.scannedChunkKeys.has(chunk.key)) {
      game.scannedChunkKeys.add(chunk.key);
      game.copperSystem.scanChunk(chunk);
      game.redstoneEngine.scanChunk(chunk);
      game.fluidSystem.scanChunk(chunk);
    }
  }
}

function buildWorldSaveMeta(game: Game): WorldSaveMeta {
  return {
    id: game.worldId,
    name: game.worldName,
    seed: game.seed,
    createdAt: game.worldCreatedAt,
    updatedAt: Date.now(),
    playerPos: game.player.getPosition(),
    playerYaw: game.player.yaw,
    playerPitch: game.player.pitch,
    gameMode: game.gameMode,
    renderDistance: game.renderDistance,
    worldTime: game.worldTime,
    worldTick: game.worldTick,
    energizedRods: game.copperSystem.serializeTimers(),
    fluidTimers: game.fluidSystem.serializeTimers(),
    gameTick: game.tickScheduler.getCurrentTick(),
    hotbarIndex: game.inventory.selectedHotbarIndex,
    inventory: game.inventory.serialize(),
    scheduledTicks: game.tickScheduler.serialize(),
    weather: game.weatherSystem.getWeather(),
    oxidationSpeed: game.copperSystem.getOxidationSpeed(),
    wearingSnowBoots: game.wearingSnowBoots,
    entities: game.entityManager.serialize(),
    mobileControlsMode: game.mobileControlsMode,
    vitals: game.survivalVitals.serialize(),
    armor: game.inventory.serializeArmor(),
    statusEffects: game.statusEffects.serialize(),
    droppedItems: game.itemEntityManager.serialize(),
    respawnPos: game.survivalVitals.serializeRespawnPos(),
  };
}

export function handleChunkUnload(game: Game, chunk: Chunk): void {
  game.scannedChunkKeys.delete(chunk.key);
  game.redstoneEngine?.unregisterChunk(chunk.cx, chunk.cz);
  game.fluidSystem?.unregisterChunk(chunk.cx, chunk.cz);

  if (!chunk.dirtySave || !game.saveAvailable || game.resettingWorld) return;
  void game.saveManager.saveChunkData(game.worldId, chunk).catch((err) => {
    console.warn(`[WebCraft] Failed to save unloaded chunk ${chunk.key}:`, err);
    if (!game.disposed) game.hud.showToast('区块保存失败，将在下次保存时重试', 'info', 3000);
  });
}

/** Persists world metadata (including vitals, armor, status effects, dropped items & chunks). */
export async function saveWorld(
  game: Game,
  reason: 'manual' | 'auto' | 'unload' | 'init' = 'manual',
): Promise<number> {
  if (!game.saveAvailable || !game.initialized || game.resettingWorld) return 0;
  if (game.savesInFlight && reason === 'auto') return 0;

  game.savesInFlight++;
  try {
    const meta = buildWorldSaveMeta(game);
    const dirtyChunks = game.chunkManager.getDirtyChunks();
    const savedCount = await game.saveManager.saveDirtyChunks(game.worldId, dirtyChunks, meta);
    if (reason === 'auto' && savedCount > 0) {
      game.hud.showToast(`已自动存档 (${savedCount} 区块)`, 'info', 1600);
    }
    return savedCount;
  } catch (err) {
    console.warn(`[WebCraft] Save (${reason}) failed:`, err);
    if (reason === 'manual') {
      throw err;
    }
    return 0;
  } finally {
    game.savesInFlight--;
  }
}

export async function handleManualSave(game: Game): Promise<string> {
  if (game.resettingWorld) return '正在重建世界，请稍后存档';
  if (!game.saveAvailable) {
    return '浏览器禁用 IndexedDB，无法持久存档';
  }
  const count = await game.saveWorld('manual');
  const msg = count > 0 ? `已存档 (${count} 个区块已写入)` : '世界状态已存档';
  game.hud.showToast(msg, 'success', 2000);
  return msg;
}

export async function resetToNewWorld(game: Game, newSeed: number): Promise<void> {
  if (game.disposed || game.resettingWorld) return;
  game.resettingWorld = true;
  try {
    // Leave the current game intact if deletion fails. The world ID is reused.
    if (game.saveAvailable) {
      await game.saveManager.deleteWorld(game.worldId);
      if (game.disposed) return;
    }

    if (game.spyglassActive) {
      game.setSpyglassActive(false);
    }
    if (game.hud.isContainerOpen()) {
      game.hud.closeContainer();
    }
    game.hud.hideDeathScreen();
    game.scannedChunkKeys.clear();
    game.redstoneEngine.reset();
    game.copperSystem.reset();
    game.weatherSystem.reset();
    game.cavesSystem.reset();
    game.fluidSystem.reset();
    game.entityManager.clear();
    game.itemEntityManager.clear();
    game.projectileManager.clear();
    game.survivalVitals.respawn();
    game.survivalVitals.setRespawnPos(null);
    game.statusEffects.clearAll();
    game.bowDrawing = false;
    game.bowDrawSec = 0;
    game.hud.setFreezeProgress(0);
    game.player.setCameraMode('first');
    game.hud.setCameraMode('first');

    game.seed = newSeed;
    game.worldCreatedAt = Date.now();
    game.restoreClocks();
    game.inventory.applyStarterKit();
    syncArmorEquipment(game);

    const spawn = getSpawnPoint(game.seed);
    game.player.setPosition(spawn);
    game.player.setRotation(0, -0.18);

    game.chunkManager.reset(game.seed);
    await game.chunkManager.ensureSpawnChunksLoaded(spawn[0], spawn[2], 1);
    if (game.disposed) return;
    syncLoadedChunksWithSystems(game);

    const safeY = resolveSafeSpawnY(game, spawn[0], spawn[1], spawn[2]);
    game.player.setPosition([spawn[0], safeY, spawn[2]]);
    game.player.applyToCamera(game.renderer.camera, game.playerWorldAccess);

    game.chunkManager.update(game.player.posX, game.player.posZ);
    game.effects.updateWorldTime(
      game.worldTime,
      game.renderDistance,
      game.voxelMaterials,
      game.weatherSystem.getStormIntensity(),
      { cameraY: game.renderer.camera.position.y },
    );
    game.menuOverlay.setSeed(game.seed);
    game.menuOverlay.setWeather(game.weatherSystem.getWeather());
    game.menuOverlay.setOxidationSpeed(game.copperSystem.getOxidationSpeed());
  } finally {
    game.resettingWorld = false;
  }

  if (game.saveAvailable) {
    await game.saveWorld('init');
  }

  if (game.disposed) return;
  game.hud.showToast(`已生成新世界 #${game.seed}`, 'success', 2400);
  resumeGame(game);
}
