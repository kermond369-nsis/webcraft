import { ChunkManager } from '../voxel/ChunkManager';
import { buildTextureAtlas } from '../renderer/TextureAtlasBuilder';
import { Renderer } from '../renderer/Renderer';
import { createVoxelMaterials } from '../renderer/VoxelMaterial';
import { EffectsRenderer } from '../renderer/EffectsRenderer';
import { HeldItemMeshFactory } from '../renderer/HeldItemMeshFactory';
import { FirstPersonViewmodel } from '../renderer/FirstPersonViewmodel';
import { PlayerAvatar } from '../renderer/PlayerAvatar';
import { AUTOSAVE_INTERVAL_MS, BASE_FOV } from './GameSession';
import { resolveSafeSpawnY } from './Respawn';
import { loadSession, syncLoadedChunksWithSystems, handleChunkUnload } from './WorldSession';
import { setupPlayer } from './PlayerSetup';
import { setupWorld } from './WorldSetup';
import { setupUI } from './GameUI';
import { connectInput } from './GameInput';
import { startFrames } from './GameFrame';
import { type Game } from './Game';

export async function initialize(game: Game): Promise<void> {
  const session = await loadSession(game);
  if (game.disposed) {
    game.saveManager.close();
    return;
  }
  const { savedMeta, initialPos, isFreshWorld } = session;

  // 3. Initialize Three.js WebGPURenderer (with automatic WebGL2 fallback & Pass 2 overlayScene)
  game.renderer = new Renderer({
    container: game.roots.canvasContainer,
    fov: BASE_FOV,
    near: 0.1,
    far: Math.max(240, game.renderDistance * 16 + 128),
    antialias: true,
  });
  await game.renderer.init();
  if (game.disposed) return;
  game.currentFov = BASE_FOV;

  // 4. Build procedural 32×32 Artisanal Geo-Craft texture array + 48×48 block/item icons & canvases
  game.atlas = buildTextureAtlas();
  game.voxelMaterials = createVoxelMaterials(game.atlas.textureArray);
  game.effects = new EffectsRenderer(game.renderer.scene, game.atlas.tileCanvases);
  game.heldItemFactory = new HeldItemMeshFactory(game.atlas);
  game.viewmodel = new FirstPersonViewmodel(game.renderer.overlayScene, game.heldItemFactory);
  game.playerAvatar = new PlayerAvatar(game.renderer.scene, game.heldItemFactory);

  // 5. Initialize ChunkManager with worker streaming + IndexedDB load/unload hooks
  game.chunkManager = new ChunkManager({
    scene: game.renderer.scene,
    seed: game.seed,
    materials: game.voxelMaterials,
    renderDistance: game.renderDistance,
    loadSavedChunk: (cx, cz) =>
      game.saveAvailable ? game.saveManager.loadChunkData(game.worldId, cx, cz) : null,
    onChunkUnload: (chunk) => handleChunkUnload(game, chunk),
  });

  setupPlayer(game, session);
  setupWorld(game, session);

  const initAtm = game.effects.updateWorldTime(
    game.worldTime,
    game.renderDistance,
    game.voxelMaterials,
    game.weatherSystem.getStormIntensity(),
    { cameraY: initialPos[1] + 1.62 },
  );
  game.lastDayFactor = initAtm.dayFactor;

  // 7. Pre-load 3×3 chunks around spawn before first frame and scan saved Hoppers & Workstations
  game.fluidSystem.restoreTimers(game.worldTick, savedMeta?.fluidTimers);
  game.copperSystem.restoreTimers(game.worldTick, savedMeta?.energizedRods);
  await game.chunkManager.ensureSpawnChunksLoaded(initialPos[0], initialPos[2], 1);
  if (game.disposed) return;
  syncLoadedChunksWithSystems(game);

  if (isFreshWorld) {
    const safeY = resolveSafeSpawnY(game, initialPos[0], initialPos[1], initialPos[2]);
    game.player.setPosition([initialPos[0], safeY, initialPos[2]]);
  }
  game.player.applyToCamera(game.renderer.camera, game.playerWorldAccess);

  // Trigger initial spiral chunk queue around spawn immediately
  game.chunkManager.update(game.player.posX, game.player.posZ);

  // 8. Attach InputManager to rendered canvas
  game.input.attach(game.renderer.domElement);
  setupUI(game);
  game.detachInput = connectInput(game);

  game.initialized = true;
  game.lastFrameTimeMs = performance.now();
  game.tickAccumulatorMs = 0;

  // Persist initial fresh world meta so reloads stay consistent
  if (isFreshWorld && game.saveAvailable) {
    void game.saveWorld('init');
  }

  // Start 30-second periodic autosave
  game.autosaveTimerId = window.setInterval(() => {
    void game.saveWorld('auto');
  }, AUTOSAVE_INTERVAL_MS);

  // Render one immediate frame behind the title menu and start rAF loop
  game.chunkManager.prepareFrame(game.renderer.camera);
  game.renderer.render();
  startFrames(game);
}

export function release(game: Game): void {
  if (game.disposed) return;
  game.disposed = true;

  if (game.rafId !== null) {
    cancelAnimationFrame(game.rafId);
    game.rafId = null;
  }
  if (game.autosaveTimerId !== null) {
    clearInterval(game.autosaveTimerId);
    game.autosaveTimerId = null;
  }

  game.detachInput?.();
  game.unsubInventory?.();
  game.input.dispose();
  game.sound.dispose();
  game.mobileControls?.dispose();
  game.hud?.dispose();
  game.debugOverlay?.dispose();
  game.menuOverlay?.dispose();
  game.entityManager?.dispose();
  game.itemEntityManager?.dispose();
  game.projectileManager?.dispose();
  game.viewmodel?.dispose();
  game.playerAvatar?.dispose();
  game.heldItemFactory?.dispose();
  game.chunkManager?.dispose();
  game.effects?.dispose();
  game.voxelMaterials?.dispose();
  game.atlas?.dispose();
  game.renderer?.dispose();
  game.saveManager.close();
  game.initialized = false;
}
