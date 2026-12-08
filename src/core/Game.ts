import type {
  AxolotlMorph,
  GameMode,
  LightningStrikeEvent,
  MobileControlsMode,
  OxidationSpeed,
  TargetBlockInfo,
  Vec3,
  WeatherType,
  WorldSaveMeta,
} from './types';
import { InputManager } from './InputManager';
import { TICK_MS, TickScheduler } from './TickScheduler';
import {
  BlockId,
  getBlockLightEmission,
  isAmethystBlock,
  isCandleBlock,
  isOpaque,
  isPowderSnow,
  isSolid,
} from '../voxel/BlockRegistry';
import { chunkKey, MAX_Y, MIN_Y, type Chunk } from '../voxel/Chunk';
import { ChunkManager } from '../voxel/ChunkManager';
import { getSpawnPoint } from '../world/WorldGenerator';
import { buildTextureAtlas, type TextureAtlasResult } from '../renderer/TextureAtlasBuilder';
import { Renderer } from '../renderer/Renderer';
import { createVoxelMaterials, type VoxelMaterials } from '../renderer/VoxelMaterial';
import { EffectsRenderer } from '../renderer/EffectsRenderer';
import { Inventory } from '../player/Inventory';
import { PlayerController, type PlayerWorldAccess } from '../player/PlayerController';
import { SaveManager } from '../storage/SaveManager';
import { getItemInteractionHint, HUD } from '../ui/HUD';
import { DebugOverlay } from '../ui/DebugOverlay';
import { MenuOverlay } from '../ui/MenuOverlay';
import { MobileControls } from '../ui/MobileControls';
import { SoundEngine } from '../audio/SoundEngine';
import { RedstoneEngine } from '../systems/redstone/RedstoneEngine';
import { CopperSystem } from '../systems/copper/CopperSystem';
import { WeatherSystem } from '../systems/copper/WeatherSystem';
import {
  CavesSystem,
  getCaveInteractionHint,
  getCaveTargetDetail,
} from '../systems/caves/CavesSystem';
import { EntityManager } from '../entities/EntityManager';
import type { Axolotl } from '../entities/Axolotl';
import {
  canCraft,
  CRAFTING_RECIPES,
  craftRecipe,
  maxCraftable,
} from '../systems/crafting/CraftingSystem';

export interface GameMountRoots {
  canvasContainer: HTMLElement;
  hudRoot: HTMLElement;
  debugRoot: HTMLElement;
  menuRoot: HTMLElement;
}

const DEFAULT_WORLD_ID = 'default';
const DEFAULT_WORLD_NAME = 'WebCraft 世界';
const DEFAULT_SEED = 20250117;
const DEFAULT_RENDER_DISTANCE = 10;
const DAY_LENGTH_TICKS = 24000;
const INITIAL_WORLD_TIME = 5000; // Crisp mid-morning daylight
const AUTOSAVE_INTERVAL_MS = 30_000;
const MAX_ACCUMULATOR_MS = 250;

const BASE_FOV = 72;
const SPYGLASS_FOV = 16;
const SPYGLASS_ZOOM_RATE = 14;

function isValidOxidationSpeed(v: unknown): v is OxidationSpeed {
  return v === 1 || v === 10 || v === 60 || v === 300;
}

function isValidMobileControlsMode(v: unknown): v is MobileControlsMode {
  return v === 'auto' || v === 'on' || v === 'off';
}

/**
 * Top-level WebCraft game orchestrator.
 *
 * Coordinates:
 * - Fixed 20 TPS simulation clock (`TickScheduler`) + requestAnimationFrame render loop
 * - Full Phase 2 Redstone Engine (`RedstoneEngine`, `PistonSystem`) with pause/speed/single-step
 * - Full Phase 3 1.17 Copper System (`CopperSystem`, `WeatherSystem`, `CraftingSystem`):
 *   4-stage oxidation with 1.17 neighbor rules, beeswax coating, Copper Axe scraping,
 *   Lightning Rod attraction/energizing/de-oxidation + Redstone Observer/Strong-Power bridge,
 *   and Spyglass smooth FOV zoom
 * - Full Phase 4 1.17 Caves & Cliffs Ecosystem (`CavesSystem`, `EntityManager`, `MobileControls`):
 *   Amethyst Geode crystal growth & chime footsteps, Cave Vines & Glow Berries, Pointed Dripstone
 *   thickness & collapse, Powder Snow sinking/freezing + Snow Boots, 1–4 stackable Candles,
 *   autonomous 3D Axolotls (4 morphs, swimming + water-seeking AI), 67-recipe Crafting, and
 *   Mobile Touch Controls (`auto | on | off`)
 * - Procedural Web Audio Synthesizer (`SoundEngine`) for Note Blocks, Redstone, Copper, Thunder,
 *   Spyglass, Amethyst chimes, Berries, Dripstone, Candles, Snow & Axolotls
 * - GPU rendering (`Renderer`, `TextureAtlasBuilder`, `VoxelMaterials`, `EffectsRenderer`)
 * - Voxel world streaming & local fast-path/batched edits (`ChunkManager`)
 * - IndexedDB persistence (`SaveManager`) including chunks, power, blockEntities, scheduledTicks,
 *   weather, oxidationSpeed, wearingSnowBoots, entities (Axolotls) & mobileControlsMode
 */
export class Game {
  private readonly roots: GameMountRoots;

  private readonly input = new InputManager();
  private readonly tickScheduler = new TickScheduler(0);
  private readonly saveManager = new SaveManager();
  private readonly inventory = new Inventory(true);
  private readonly sound = new SoundEngine();

  private renderer!: Renderer;
  private atlas!: TextureAtlasResult;
  private voxelMaterials!: VoxelMaterials;
  private effects!: EffectsRenderer;
  private chunkManager!: ChunkManager;
  private redstoneEngine!: RedstoneEngine;
  private copperSystem!: CopperSystem;
  private weatherSystem!: WeatherSystem;
  private cavesSystem!: CavesSystem;
  private entityManager!: EntityManager;
  private player!: PlayerController;
  private hud!: HUD;
  private mobileControls!: MobileControls;
  private debugOverlay!: DebugOverlay;
  private menuOverlay!: MenuOverlay;

  private worldId = DEFAULT_WORLD_ID;
  private worldName = DEFAULT_WORLD_NAME;
  private worldCreatedAt = Date.now();
  private seed = DEFAULT_SEED;
  private renderDistance = DEFAULT_RENDER_DISTANCE;
  private gameMode: GameMode = 'survival';
  private worldTime = INITIAL_WORLD_TIME;

  private spyglassActive = false;
  private currentFov = BASE_FOV;
  private wearingSnowBoots = false;
  private mobileControlsMode: MobileControlsMode = 'auto';
  private elapsedVisualSec = 0;
  private stepSoundCooldown = 0;
  private targetedAxolotl: Axolotl | null = null;

  private saveAvailable = false;
  private saveInFlight = false;
  private initialized = false;
  private disposed = false;
  private resettingWorld = false;
  private hasEnteredWorld = false;
  private suppressPauseOnUnlock = false;

  /**
   * Short-lived cache of raw chunk bytes currently being written on unload,
   * preventing a race if the player immediately re-enters an unloading chunk.
   */
  private readonly pendingUnloadWrites = new Map<string, Uint8Array>();

  /** Tracks loaded chunk keys already scanned by RedstoneEngine for active Hoppers. */
  private readonly scannedChunkKeys = new Set<string>();

  private rafId: number | null = null;
  private autosaveTimerId: number | null = null;
  private lastFrameTimeMs = 0;
  private tickAccumulatorMs = 0;

  private unsubPointerLock: (() => void) | null = null;
  private unsubKeyDown: (() => void) | null = null;

  private readonly playerWorldAccess: PlayerWorldAccess;

  constructor(roots: GameMountRoots) {
    this.roots = roots;

    this.playerWorldAccess = {
      getBlock: (x: number, y: number, z: number): BlockId => {
        return this.chunkManager.getBlock(x, y, z);
      },
      getMeta: (x: number, y: number, z: number): number => {
        return this.chunkManager.getMeta(x, y, z);
      },
      onBreakBlock: (x: number, y: number, z: number, prevBlockId: BlockId): void => {
        this.sound.unlock();
        const prevMeta = this.chunkManager.getMeta(x, y, z);
        const changed = this.chunkManager.setBlock(x, y, z, BlockId.AIR, 0);
        if (changed) {
          // Close open container modal if the broken block is the currently inspected Chest/Hopper
          const openPos = this.hud.getOpenContainerPos();
          if (openPos && openPos[0] === x && openPos[1] === y && openPos[2] === z) {
            this.hud.closeContainer();
          }
          this.effects.spawnBlockBreak([x, y, z], prevBlockId, this.atlas.blockColors);

          // Phase 4 material-specific break audio
          if (isAmethystBlock(prevBlockId)) {
            this.sound.playAmethystChime();
          } else if (
            prevBlockId === BlockId.POINTED_DRIPSTONE ||
            prevBlockId === BlockId.DRIPSTONE_BLOCK
          ) {
            this.sound.playDripstoneBreak();
          } else if (isPowderSnow(prevBlockId) || prevBlockId === BlockId.SNOW_BLOCK) {
            this.sound.playSnowStep();
          }

          this.copperSystem.onBlockBroken(x, y, z);
          this.cavesSystem.onBlockBroken(x, y, z, prevBlockId, prevMeta);
          this.redstoneEngine.onBlockBroken(x, y, z, prevBlockId, prevMeta);
        }
      },
      onPlaceBlock: (
        x: number,
        y: number,
        z: number,
        blockId: BlockId,
        meta: number,
      ): boolean => {
        this.sound.unlock();

        // Two-block tall doors: place synchronized lower + upper halves
        if (blockId === BlockId.IRON_DOOR || blockId === BlockId.OAK_DOOR) {
          if (y + 1 > MAX_Y) return false;
          const above = this.chunkManager.getBlock(x, y + 1, z);
          if (above !== BlockId.AIR && above !== BlockId.WATER) return false;

          const lowerMeta = meta & ~0x08;
          const upperMeta = lowerMeta | 0x08;
          const lowerOk = this.chunkManager.setBlock(x, y, z, blockId, lowerMeta);
          if (!lowerOk) return false;
          this.chunkManager.setBlock(x, y + 1, z, blockId, upperMeta);
          this.redstoneEngine.onBlockPlaced(x, y, z, blockId, lowerMeta);
          this.redstoneEngine.onBlockPlaced(x, y + 1, z, blockId, upperMeta);
          return true;
        }

        const ok = this.chunkManager.setBlock(x, y, z, blockId, meta);
        if (ok) {
          this.cavesSystem.onBlockPlaced(x, y, z, blockId, meta);
          if (isAmethystBlock(blockId)) {
            this.sound.playAmethystChime(2);
          } else if (isPowderSnow(blockId) || blockId === BlockId.SNOW_BLOCK) {
            this.sound.playSnowStep();
          }
          this.redstoneEngine.onBlockPlaced(x, y, z, blockId, meta);
        }
        return ok;
      },
      onInteractBlock: (x: number, y: number, z: number, blockId: BlockId): boolean => {
        this.sound.unlock();

        // Phase 4 Cave Vines: right-click berried vine harvests 1 Glow Berry (light 14 -> 0)
        if (blockId === BlockId.CAVE_VINES) {
          const harvested = this.cavesSystem.tryHarvestGlowBerry(x, y, z);
          if (harvested) {
            this.inventory.addItem(BlockId.GLOW_BERRIES, 1);
            this.hud.showToast('采摘发光浆果 ×1', 'success', 1400);
            return true;
          }
          return false;
        }

        // Phase 4 Candles: right-click lit candle extinguishes it (light -> 0)
        if (isCandleBlock(blockId)) {
          const extinguished = this.cavesSystem.tryExtinguishCandle(x, y, z);
          if (extinguished) {
            this.hud.showToast('已熄灭蜡烛', 'info', 1200);
            return true;
          }
          return false;
        }

        const result = this.redstoneEngine.onBlockInteracted(x, y, z);
        if (result.openContainer) {
          if (this.input.isPointerLocked()) {
            this.suppressPauseOnUnlock = true;
            this.input.exitPointerLock();
          }
          this.hud.openContainer(result.openContainer, {
            onContainerSlotsChange: (pos, slots) => {
              this.redstoneEngine.setContainerSlots(pos[0], pos[1], pos[2], slots);
            },
            onClose: () => {
              if (
                !this.menuOverlay.isVisible() &&
                !this.hud.isInventoryOpen() &&
                !this.mobileControls.isActive()
              ) {
                this.input.requestPointerLock();
              }
            },
          });
        }
        return result.handled;
      },
      onUseItemOnBlock: (
        x: number,
        y: number,
        z: number,
        itemId: BlockId,
        targetBlockId: BlockId,
      ): boolean => {
        this.sound.unlock();
        if (itemId === BlockId.HONEYCOMB) {
          const applied = this.copperSystem.tryApplyWax(x, y, z);
          if (applied) {
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            this.hud.showToast('已涂蜡保护（防止氧化）', 'success', 1400);
          }
          return applied;
        }
        if (itemId === BlockId.COPPER_AXE) {
          const res = this.copperSystem.tryScrape(x, y, z);
          if (res.scraped) {
            this.hud.showToast(
              res.kind === 'wax' ? '已刮除蜡层' : '已刮除一层氧化',
              'info',
              1400,
            );
          }
          return res.scraped;
        }

        // Phase 4: Ignite candle via Flint & Steel or Torch
        if (
          (itemId === BlockId.FLINT_AND_STEEL || itemId === BlockId.TORCH) &&
          isCandleBlock(targetBlockId)
        ) {
          const lit = this.cavesSystem.tryIgniteCandle(x, y, z);
          if (lit) {
            this.hud.showToast('已点燃蜡烛', 'success', 1300);
          }
          return lit;
        }

        // Phase 4: Stack matching Candle (1 -> 2 -> 3 -> 4)
        if (isCandleBlock(itemId) && itemId === targetBlockId) {
          const added = this.cavesSystem.tryAddCandle(x, y, z, itemId);
          if (added) {
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            return true;
          }
          return false;
        }

        // Phase 4: Plant hanging Cave Vine from Glow Berries beneath solid ceiling
        if (itemId === BlockId.GLOW_BERRIES) {
          const planted = this.cavesSystem.tryPlantGlowBerry(x, y, z);
          if (planted) {
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            this.sound.playBerryPluck();
            this.effects.spawnBerrySpores([x + 0.5, y + 0.5, z + 0.5], 6);
            this.hud.showToast('已倒挂种植洞穴藤蔓', 'success', 1300);
          }
          return planted;
        }

        // Phase 4: Release Axolotl from Axolotl Bucket at placePos
        if (itemId === BlockId.AXOLOTL_BUCKET) {
          const ax = this.spawnAxolotl([x + 0.5, y + 0.15, z + 0.5]);
          this.hud.showToast(`已释放美西螈 (${ax.morph})`, 'success', 1500);
          return true;
        }

        return false;
      },
      onSpyglassChange: (active: boolean): void => {
        this.setSpyglassActive(active);
      },
    };
  }

  /** Initializes GPU renderer, textures, IndexedDB save, Redstone/Copper/Weather/Caves/Entities, spawn chunks, and UI. */
  public async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    // 1. Initialize IndexedDB persistence (non-fatal fallback if restricted browser)
    let savedMeta: WorldSaveMeta | null = null;
    try {
      await this.saveManager.init();
      this.saveAvailable = true;
      savedMeta = await this.saveManager.loadWorldMeta(this.worldId);
    } catch (err) {
      this.saveAvailable = false;
      console.warn('[WebCraft] IndexedDB unavailable, running in volatile memory mode:', err);
    }

    // 2. Restore saved world metadata or initialize a fresh world
    let initialPos: Vec3;
    let initialYaw = 0;
    let initialPitch = -0.18;
    let initialWeather: WeatherType = 'clear';
    let initialOxidationSpeed: OxidationSpeed = 1;
    let initialWearingSnowBoots = false;
    let initialMobileControlsMode: MobileControlsMode = 'auto';
    const isFreshWorld = savedMeta === null;

    if (savedMeta) {
      this.worldName = savedMeta.name || DEFAULT_WORLD_NAME;
      this.seed = savedMeta.seed;
      this.worldCreatedAt = savedMeta.createdAt || Date.now();
      this.gameMode = savedMeta.gameMode === 'creative' ? 'creative' : 'survival';
      this.renderDistance = this.clampRenderDistance(
        savedMeta.renderDistance ?? DEFAULT_RENDER_DISTANCE,
      );
      this.worldTime = Number.isFinite(savedMeta.worldTime)
        ? savedMeta.worldTime
        : INITIAL_WORLD_TIME;
      this.tickScheduler.deserialize(savedMeta.scheduledTicks ?? [], savedMeta.gameTick ?? 0);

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
        this.inventory.deserialize(savedMeta.inventory);
      }
      this.inventory.selectHotbar(savedMeta.hotbarIndex ?? 0);

      initialPos = [
        Number.isFinite(savedMeta.playerPos?.[0]) ? savedMeta.playerPos[0] : 0.5,
        Number.isFinite(savedMeta.playerPos?.[1]) ? savedMeta.playerPos[1] : 28,
        Number.isFinite(savedMeta.playerPos?.[2]) ? savedMeta.playerPos[2] : 0.5,
      ];
      initialYaw = Number.isFinite(savedMeta.playerYaw) ? savedMeta.playerYaw : 0;
      initialPitch = Number.isFinite(savedMeta.playerPitch) ? savedMeta.playerPitch : -0.18;
    } else {
      this.seed = DEFAULT_SEED;
      this.worldCreatedAt = Date.now();
      this.gameMode = 'survival';
      this.renderDistance = DEFAULT_RENDER_DISTANCE;
      this.worldTime = INITIAL_WORLD_TIME;
      this.tickScheduler.setCurrentTick(0);
      this.inventory.applyStarterKit();
      initialPos = getSpawnPoint(this.seed);
    }

    this.wearingSnowBoots = initialWearingSnowBoots;
    this.mobileControlsMode = initialMobileControlsMode;

    // 3. Initialize Three.js WebGPURenderer (with automatic WebGL2 fallback)
    this.renderer = new Renderer({
      container: this.roots.canvasContainer,
      fov: BASE_FOV,
      near: 0.1,
      far: Math.max(240, this.renderDistance * 16 + 128),
      antialias: true,
    });
    await this.renderer.init();
    this.currentFov = BASE_FOV;

    // 4. Build procedural 32×32 Artisanal Geo-Craft texture array + 48×48 isometric block/tool icons
    this.atlas = buildTextureAtlas();
    this.voxelMaterials = createVoxelMaterials(this.atlas.textureArray);
    this.effects = new EffectsRenderer(this.renderer.scene, this.atlas.tileCanvases);

    // 5. Initialize ChunkManager with worker streaming + IndexedDB load/unload hooks
    this.chunkManager = new ChunkManager({
      scene: this.renderer.scene,
      seed: this.seed,
      materials: this.voxelMaterials,
      renderDistance: this.renderDistance,
      loadSavedChunk: (cx, cz) => this.loadSavedChunkSafe(cx, cz),
      onChunkUnload: (chunk) => this.handleChunkUnload(chunk),
    });

    // 6. Initialize PlayerController, Redstone, Copper, Weather, Caves & EntityManager
    this.player = new PlayerController({
      position: initialPos,
      yaw: initialYaw,
      pitch: initialPitch,
      gameMode: this.gameMode,
      wearingSnowBoots: this.wearingSnowBoots,
    });

    this.redstoneEngine = new RedstoneEngine(this.chunkManager, this.tickScheduler, {
      sound: this.sound,
      callbacks: {
        onPistonMove: (animations) => {
          for (let i = 0; i < animations.length; i++) {
            this.effects.spawnPistonMove(animations[i]);
          }
        },
        onPlayerNudge: (dx, dy, dz) => {
          this.player.nudge(dx, dy, dz, this.playerWorldAccess);
        },
        onRedstoneSparks: (pos) => {
          this.effects.spawnRedstoneSparks(pos);
        },
        onBurnoutSmoke: (pos) => {
          this.effects.spawnBurnoutSmoke(pos);
        },
        onNoteParticle: (pos, pitch) => {
          this.effects.spawnNoteParticle(pos, pitch);
        },
        onContainerUpdated: (state) => {
          const openPos = this.hud?.getOpenContainerPos();
          if (
            openPos &&
            openPos[0] === state.pos[0] &&
            openPos[1] === state.pos[1] &&
            openPos[2] === state.pos[2]
          ) {
            this.hud.updateContainer(state);
          }
        },
      },
    });

    this.copperSystem = new CopperSystem(this.chunkManager, {
      oxidationSpeed: initialOxidationSpeed,
      callbacks: {
        onBlockStateChanged: (x, y, z, reason) => {
          // Notify adjacent Redstone Observers of oxidation, waxing, scraping, and lightning cleansing!
          this.redstoneEngine.notifyBlockChanged(x, y, z, reason);
        },
        onWaxApplied: (pos) => {
          this.effects.spawnWaxParticles(pos);
          this.sound.playWaxApply();
        },
        onScraped: (pos, wasWax) => {
          this.effects.spawnScrapeParticles(pos, wasWax);
          this.sound.playCopperScrape(wasWax);
        },
        onLightningCleansed: (pos) => {
          this.effects.spawnElectricSparks(pos, 10);
        },
        onLightningRodEnergized: (pos, active) => {
          // Energize / de-energize native 15-strength Lightning Rod Redstone output + attached block
          this.redstoneEngine.notifyLightningRodState(pos[0], pos[1], pos[2]);
          if (active) {
            this.effects.spawnElectricSparks(pos, 22);
          }
        },
      },
    });

    this.weatherSystem = new WeatherSystem({
      initialWeather,
      copperSystem: this.copperSystem,
      callbacks: {
        onLightningStrike: (event) => {
          this.effects.spawnLightningBolt(event.pos);
          this.sound.playThunder();
          if (event.cleansedCount > 0) {
            this.sound.playOxidationCleanse();
          }
        },
        onWeatherChanged: (weather) => {
          this.menuOverlay?.setWeather(weather);
          this.hud?.showToast(
            weather === 'thunderstorm' ? '⛈ 雷暴降临（避雷针将引导落雷）' : '☀ 天空放晴',
            'info',
            2200,
          );
        },
      },
    });

    this.cavesSystem = new CavesSystem(this.chunkManager, {
      growthSpeed: initialOxidationSpeed,
      callbacks: {
        onBlockStateChanged: (x, y, z, reason) => {
          // Bridge Amethyst growth, Cave Vine growth/harvest/collapse, Dripstone sync/collapse,
          // and Candle stacking/ignition/extinguishing straight to Redstone Observers!
          this.redstoneEngine.notifyBlockChanged(x, y, z, reason);
        },
        onAmethystGrown: (pos) => {
          this.effects.spawnAmethystSparkles(pos, 10);
          this.sound.playAmethystChime();
        },
        onBerryHarvested: (pos) => {
          this.effects.spawnBerrySpores(pos, 10);
          this.sound.playBerryPluck();
        },
        onVineGrown: (pos, hasBerries) => {
          if (hasBerries) {
            this.effects.spawnBerrySpores(pos, 6);
          }
        },
        onDripstoneCollapsed: (pos) => {
          this.effects.spawnBlockBreak(
            [Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2])],
            BlockId.POINTED_DRIPSTONE,
            this.atlas.blockColors,
          );
          this.sound.playDripstoneBreak();
        },
        onCandleChanged: (pos, action) => {
          if (action === 'ignite') {
            this.effects.spawnCandleFlame(pos, 3);
            this.sound.playCandleIgnite();
          } else if (action === 'extinguish') {
            this.sound.playCandleExtinguish();
          } else {
            this.sound.playClick(true);
          }
        },
        onAmbientCandleFlame: (pos) => {
          this.effects.spawnCandleFlame(pos, 1);
        },
        onAmbientDripDroplet: (pos) => {
          this.effects.spawnDripDroplet(pos);
        },
      },
    });

    this.entityManager = new EntityManager(this.renderer.scene, {
      maxAxolotls: 16,
      autoSpawn: true,
      buildMeshes: true,
    });
    if (savedMeta?.entities && Array.isArray(savedMeta.entities)) {
      this.entityManager.deserialize(savedMeta.entities);
    }

    this.effects.updateWorldTime(
      this.worldTime,
      this.renderDistance,
      this.voxelMaterials,
      this.weatherSystem.getStormIntensity(),
    );

    // 7. Pre-load 3×3 chunks around spawn before first frame and scan saved Hoppers
    await this.chunkManager.ensureSpawnChunksLoaded(initialPos[0], initialPos[2], 1);
    this.syncLoadedChunksWithRedstone();

    if (isFreshWorld) {
      const safeY = this.resolveSafeSpawnY(initialPos[0], initialPos[1], initialPos[2]);
      this.player.setPosition([initialPos[0], safeY, initialPos[2]]);
    }
    this.player.applyToCamera(this.renderer.camera);

    // Trigger initial spiral chunk queue around spawn immediately
    this.chunkManager.update(this.player.posX, this.player.posZ);

    // 8. Attach InputManager to rendered canvas
    this.input.attach(this.renderer.domElement);
    this.renderer.domElement.addEventListener('click', this.handleCanvasClick);

    // 9. Initialize UI layers (HUD + Crafting + Frost Overlay, MobileControls, DebugOverlay, MenuOverlay)
    this.hud = new HUD(this.roots.hudRoot, {
      inventory: this.inventory,
      iconDataUrls: this.atlas.iconDataUrls,
      gameMode: this.gameMode,
      wearingSnowBoots: this.wearingSnowBoots,
      craftingProvider: {
        getRecipes: () => CRAFTING_RECIPES,
        canCraft: (recipe) => canCraft(this.inventory.getSlots(), recipe),
        maxCraftable: (recipe) => maxCraftable(this.inventory.getSlots(), recipe),
        craft: (recipeId, times = 1) => {
          this.sound.unlock();
          const crafted = craftRecipe(this.inventory, recipeId, times);
          if (crafted > 0) {
            this.sound.playClick(true);
          }
          return crafted;
        },
      },
      onInventoryToggle: (open) => {
        if (
          !open &&
          !this.menuOverlay.isVisible() &&
          !this.hud.isContainerOpen() &&
          !this.mobileControls.isActive()
        ) {
          this.input.requestPointerLock();
        }
      },
      onRequestGameModeChange: (mode) => this.applyGameMode(mode),
      onToggleSnowBoots: (desiredWearing) => this.handleToggleSnowBootsFromUI(desiredWearing),
    });
    this.hud.setCrosshairVisible(false);

    this.mobileControls = new MobileControls(this.roots.hudRoot, {
      input: this.input,
      mode: this.mobileControlsMode,
      onToggleInventory: () => this.toggleInventoryModal(),
      onToggleMenu: () => this.togglePauseMenu(),
      onActiveChange: (active) => {
        this.input.setVirtualControlsActive(active);
        if (active && this.input.isPointerLocked()) {
          this.suppressPauseOnUnlock = true;
          this.input.exitPointerLock();
        }
      },
    });
    this.input.setVirtualControlsActive(this.mobileControls.isActive());

    this.debugOverlay = new DebugOverlay(
      this.roots.debugRoot,
      false,
      {
        onTogglePause: () => this.toggleRedstonePause(),
        onStepTick: () => this.stepRedstoneTick(),
        onSpeedChange: (speed) => this.applyRedstoneSpeed(speed),
      },
      {
        onToggleWeather: () => this.toggleWeather(),
        onTriggerLightning: () => {
          this.triggerLightning();
        },
        onOxidationSpeedChange: (speed) => this.setOxidationSpeed(speed),
      },
    );

    this.menuOverlay = new MenuOverlay(this.roots.menuRoot, {
      renderDistance: this.renderDistance,
      gameMode: this.gameMode,
      seed: this.seed,
      redstonePaused: this.redstoneEngine.paused,
      redstoneSpeed: this.redstoneEngine.simSpeed,
      weather: this.weatherSystem.getWeather(),
      oxidationSpeed: this.copperSystem.getOxidationSpeed(),
      mobileControlsMode: this.mobileControlsMode,
      wearingSnowBoots: this.wearingSnowBoots,
      callbacks: {
        onResume: () => this.resumeGame(),
        onRenderDistanceChange: (distance) => this.applyRenderDistance(distance),
        onGameModeChange: (mode) => this.applyGameMode(mode),
        onManualSave: () => this.handleManualSave(),
        onNewWorld: (newSeed) => this.resetToNewWorld(newSeed),
        onRedstonePauseChange: (paused) => this.setRedstonePaused(paused),
        onRedstoneSpeedChange: (speed) => this.applyRedstoneSpeed(speed),
        onWeatherChange: (weather) => this.setWeather(weather),
        onOxidationSpeedChange: (speed) => this.setOxidationSpeed(speed),
        onTriggerLightning: () => {
          this.triggerLightning();
        },
        onMobileControlsModeChange: (mode) => this.setMobileControlsMode(mode),
        onToggleSnowBoots: () => this.handleToggleSnowBootsFromUI(!this.wearingSnowBoots),
      },
    });
    this.menuOverlay.show(false);
    this.mobileControls.setGameplayOverlayVisible(false);

    // 10. Subscribe to input & lifecycle events
    this.unsubPointerLock = this.input.onPointerLockChange(this.handlePointerLockChange);
    this.unsubKeyDown = this.input.onKeyDown(this.handleKeyDown);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('pagehide', this.handlePageUnload);
    window.addEventListener('beforeunload', this.handlePageUnload);

    this.initialized = true;
    this.lastFrameTimeMs = performance.now();
    this.tickAccumulatorMs = 0;

    // Persist initial fresh world meta so reloads stay consistent
    if (isFreshWorld && this.saveAvailable) {
      void this.saveWorld('init');
    }

    // Start 30-second periodic autosave
    this.autosaveTimerId = window.setInterval(() => {
      void this.saveWorld('auto');
    }, AUTOSAVE_INTERVAL_MS);

    // Render one immediate frame behind the title menu and start rAF loop
    this.renderer.render();
    this.rafId = requestAnimationFrame(this.loop);
  }

  // =========================================================================
  // Diagnostics & Public Subsystem Accessors
  // =========================================================================

  /** Exposes current render backend for telemetry/diagnostics. */
  public getBackendName(): 'WebGPU' | 'WebGL2' {
    return this.renderer.backendName;
  }

  /** Exposes current world seed. */
  public getSeed(): number {
    return this.seed;
  }

  /** Exposes current game tick count. */
  public getGameTick(): number {
    return this.tickScheduler.getCurrentTick();
  }

  /** Exposes the live RedstoneEngine instance. */
  public getRedstoneEngine(): RedstoneEngine {
    return this.redstoneEngine;
  }

  /** Exposes the live CopperSystem instance. */
  public getCopperSystem(): CopperSystem {
    return this.copperSystem;
  }

  /** Exposes the live WeatherSystem instance. */
  public getWeatherSystem(): WeatherSystem {
    return this.weatherSystem;
  }

  /** Exposes the live Phase 4 CavesSystem instance. */
  public getCavesSystem(): CavesSystem {
    return this.cavesSystem;
  }

  /** Exposes the live Phase 4 EntityManager (Axolotls) instance. */
  public getEntityManager(): EntityManager {
    return this.entityManager;
  }

  /** Exposes the live ChunkManager instance. */
  public getChunkManager(): ChunkManager {
    return this.chunkManager;
  }

  /** Exposes the live PlayerController instance. */
  public getPlayer(): PlayerController {
    return this.player;
  }

  /** Exposes the live SoundEngine instance. */
  public getSoundEngine(): SoundEngine {
    return this.sound;
  }

  /** Exposes the live Inventory instance. */
  public getInventory(): Inventory {
    return this.inventory;
  }

  /** Exposes the live HUD instance. */
  public getHUD(): HUD {
    return this.hud;
  }

  /** Exposes the live MobileControls instance. */
  public getMobileControls(): MobileControls {
    return this.mobileControls;
  }

  /** Exposes the live Renderer instance. */
  public getRenderer(): Renderer {
    return this.renderer;
  }

  /**
   * Spawns a 3D Axolotl at `pos` (or in front of the player when omitted) with optional
   * `morph` (`leucistic | gold | cyan | wild`) and `yaw`, emitting playful hearts & chirp SFX.
   */
  public spawnAxolotl(pos?: Vec3, morph?: AxolotlMorph, yaw?: number): Axolotl {
    let spawnPos: Vec3;
    if (pos) {
      spawnPos = pos;
    } else {
      const look = this.player.getLookDirection();
      spawnPos = [
        this.player.posX + look[0] * 2.6,
        this.player.posY + 0.3,
        this.player.posZ + look[2] * 2.6,
      ];
    }
    const ax = this.entityManager.spawnAxolotl(spawnPos, morph, yaw);
    this.effects.spawnAxolotlHearts([ax.x, ax.y + 0.45, ax.z], 8);
    this.sound.playAxolotlChirp();
    return ax;
  }

  /** Sets Mobile Touch Controls visibility mode (`'auto' | 'on' | 'off'`) and updates input routing. */
  public setMobileControlsMode(mode: MobileControlsMode): void {
    this.mobileControlsMode = mode;
    this.mobileControls.setMode(mode);
    this.menuOverlay.setMobileControlsMode(mode);
    this.input.setVirtualControlsActive(this.mobileControls.isActive());
    const labels: Record<MobileControlsMode, string> = {
      auto: '自动检测',
      on: '已开启',
      off: '已关闭',
    };
    this.hud.showToast(`移动端触控：${labels[mode]}`, 'info', 1500);
  }

  public getMobileControlsMode(): MobileControlsMode {
    return this.mobileControlsMode;
  }

  /** Sets anti-sink Snow Boots equipment state directly (syncing PlayerController, HUD & MenuOverlay). */
  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
    this.player.setWearingSnowBoots(wearing);
    this.hud.setWearingSnowBoots(wearing);
    this.menuOverlay.setWearingSnowBoots(wearing);
  }

  public isWearingSnowBoots(): boolean {
    return this.wearingSnowBoots;
  }

  /** Cleanly stops all loops, flushes save data, and releases GPU/Worker/DOM resources. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.autosaveTimerId !== null) {
      clearInterval(this.autosaveTimerId);
      this.autosaveTimerId = null;
    }

    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('pagehide', this.handlePageUnload);
    window.removeEventListener('beforeunload', this.handlePageUnload);

    if (this.initialized) {
      this.renderer.domElement.removeEventListener('click', this.handleCanvasClick);
    }

    this.unsubPointerLock?.();
    this.unsubKeyDown?.();
    this.input.dispose();
    this.sound.dispose();

    if (this.initialized) {
      this.mobileControls.dispose();
      this.hud.dispose();
      this.debugOverlay.dispose();
      this.menuOverlay.dispose();
      this.entityManager.dispose();
      this.chunkManager.dispose();
      this.effects.dispose();
      this.voxelMaterials.dispose();
      this.atlas.dispose();
      this.renderer.dispose();
    }

    this.saveManager.close();
  }

  // =========================================================================
  // Main Game Loop (Fixed 20 TPS Simulation + Variable rAF Rendering)
  // =========================================================================

  private readonly loop = (nowMs: number): void => {
    if (this.disposed) return;

    const rawFrameMs = Math.max(0.01, nowMs - this.lastFrameTimeMs);
    this.lastFrameTimeMs = nowMs;
    const dt = Math.min(0.05, rawFrameMs / 1000);

    const isPaused = this.menuOverlay.isVisible() || this.resettingWorld;
    const modalOpen = this.hud.isInventoryOpen() || this.hud.isContainerOpen();
    this.mobileControls.setGameplayOverlayVisible(!isPaused && !modalOpen);

    // 1. Fixed 20 TPS world, Redstone, Copper, Weather, Caves & Axolotl simulation clock
    if (!isPaused) {
      this.tickAccumulatorMs = Math.min(
        MAX_ACCUMULATOR_MS,
        this.tickAccumulatorMs + Math.min(MAX_ACCUMULATOR_MS, rawFrameMs),
      );
      while (this.tickAccumulatorMs >= TICK_MS) {
        this.stepSimulationSlot();
        this.tickAccumulatorMs -= TICK_MS;
      }
    }

    // 2. Intercept direct right-click on a targeted Axolotl (petting) before block interaction
    this.targetedAxolotl = null;
    if (!isPaused && !modalOpen && this.input.isGameplayActive() && !this.spyglassActive) {
      const eye = this.player.getEyePosition();
      const look = this.player.getLookDirection();
      const hitAx = this.entityManager.raycastAxolotl(eye, look, 5.0);
      if (hitAx) {
        const axDist = Math.hypot(hitAx.x - eye[0], hitAx.y + 0.25 - eye[1], hitAx.z - eye[2]);
        const blockDist = this.player.targetHit ? this.player.targetHit.distance : Infinity;
        if (axDist <= blockDist + 0.35) {
          this.targetedAxolotl = hitAx;
          const selectedId = this.inventory.getSelectedSlot().blockId;
          if (selectedId !== BlockId.SPYGLASS && this.input.consumeRightClick()) {
            this.sound.unlock();
            hitAx.triggerHappyReaction();
            this.effects.spawnAxolotlHearts([hitAx.x, hitAx.y + 0.45, hitAx.z], 8);
            this.sound.playAxolotlChirp();
            this.hud.showToast('美西螈开心地摇了摇鳃羽！', 'success', 1400);
          }
        }
      }
    }

    // 3. Player physics, Powder Snow/Vine climbing, look, raycasting, mining, Copper/Cave tools & placement
    if (!isPaused) {
      this.player.update(dt, this.input, this.inventory, this.playerWorldAccess);
      this.elapsedVisualSec += dt;
      this.entityManager.updateVisuals(dt, this.elapsedVisualSec, this.chunkManager);
      this.updateAmbientFootstepAudio(dt);
    }
    this.player.applyToCamera(this.renderer.camera);

    // Ensure spyglass overlay closes automatically when paused or inside a modal
    if ((isPaused || modalOpen) && this.spyglassActive) {
      this.setSpyglassActive(false);
    }

    // Smooth optical FOV zoom for Spyglass (72° <-> 16°)
    const targetFov = this.spyglassActive ? SPYGLASS_FOV : BASE_FOV;
    if (Math.abs(this.currentFov - targetFov) > 0.04) {
      const zoomAlpha = 1 - Math.exp(-SPYGLASS_ZOOM_RATE * dt);
      this.currentFov += (targetFov - this.currentFov) * zoomAlpha;
      if (Math.abs(this.currentFov - targetFov) <= 0.04) {
        this.currentFov = targetFov;
      }
      this.renderer.setFov(this.currentFov);
    }

    // 4. Spiral chunk streaming, unloading, amortized border re-meshing & newly loaded chunk scanning
    if (!this.resettingWorld) {
      this.chunkManager.update(this.player.posX, this.player.posZ);
      this.syncLoadedChunksWithRedstone();
    }

    // 5. Atmosphere (with storm darkening & lightning sky flashes), target outline, cracks, pistons & particles
    const weatherState = this.weatherSystem.getState();
    this.effects.updateWorldTime(
      this.worldTime,
      this.renderDistance,
      this.voxelMaterials,
      weatherState.stormIntensity,
    );
    const activeTarget = !isPaused && !modalOpen && !this.spyglassActive ? this.player.targetHit : null;
    this.effects.setTargetBlock(activeTarget ? activeTarget.blockPos : null);
    this.effects.setMiningProgress(
      !isPaused && !modalOpen ? this.player.miningTarget : null,
      !isPaused && !modalOpen ? this.player.miningProgress : 0,
    );
    this.effects.update(dt, this.renderer.camera.position);

    // 6. Inspect target block once and synchronize HUD state, frost overlay & contextual hints
    const targetInfo = this.buildTargetBlockInfo();
    this.hud.setMiningProgress(
      !isPaused && !modalOpen ? this.player.miningProgress : 0,
      activeTarget !== null,
    );
    this.hud.setPlayerFlags({
      flying: this.player.isFlying,
      sneaking: this.player.isSneaking,
      underwater: this.player.eyesInWater,
    });
    this.hud.setFreezeProgress(this.player.freezeProgress);
    const crosshairVisible =
      this.input.isGameplayActive() && !isPaused && !modalOpen && !this.spyglassActive;
    this.hud.setCrosshairVisible(crosshairVisible);

    let activeHint: string | null = null;
    if (crosshairVisible) {
      const heldId = this.inventory.getSelectedSlot().blockId;
      if (this.targetedAxolotl && heldId !== BlockId.SPYGLASS) {
        activeHint = '右键 抚摸美西螈';
      } else {
        const itemHint = getItemInteractionHint(
          heldId,
          activeTarget ? activeTarget.blockId : null,
          targetInfo?.meta ?? 0,
          activeTarget?.normal,
        );
        if (itemHint) {
          activeHint = itemHint;
        } else if (activeTarget) {
          const caveHint = getCaveInteractionHint(
            activeTarget.blockId,
            targetInfo?.meta ?? 0,
            heldId,
            activeTarget.normal[1],
          );
          if (caveHint) {
            activeHint = caveHint;
          } else if (targetInfo?.interactionHint) {
            activeHint = this.player.isSneaking
              ? 'Shift+右键 放置方块'
              : targetInfo.interactionHint;
          }
        }
      }
    }
    this.hud.setInteractionHint(activeHint);

    // 7. Render GPU frame
    this.renderer.render();

    // 8. Update F3 DebugOverlay telemetry (update() records frameTimeMs internally)
    this.debugOverlay.update(
      {
        frameTimeMs: rawFrameMs,
        renderStats: this.renderer.getRenderStats(),
        loadedChunks: this.chunkManager.loadedChunks,
        loadedSubChunks: this.chunkManager.loadedSubChunks,
        playerPos: this.player.getPosition(),
        playerYaw: this.player.yaw,
        playerPitch: this.player.pitch,
        gameMode: this.gameMode,
        worldTick: this.tickScheduler.getCurrentTick(),
        worldTime: this.worldTime,
        isFlying: this.player.isFlying,
        isSneaking: this.player.isSneaking,
        grounded: this.player.grounded,
        inWater: this.player.inWater,
        inPowderSnow: this.player.inPowderSnow,
        onCaveVine: this.player.onCaveVine,
        wearingSnowBoots: this.player.wearingSnowBoots,
        freezeProgress: this.player.freezeProgress,
        entityCount: this.entityManager.getCount(),
        targetBlock: targetInfo,
        redstoneSim: this.redstoneEngine.getSimState(),
        weatherState,
        oxidationSpeed: this.copperSystem.getOxidationSpeed(),
      },
      nowMs,
    );

    this.rafId = requestAnimationFrame(this.loop);
  };

  /**
   * Executes one 50ms simulation slot (20 Hz):
   * - Advances world daylight clock
   * - Updates player footprint presence (Pressure Plates & Redstone Ore sparks)
   * - Advances RedstoneEngine at configured speed (1x/2x/4x) unless paused
   * - Ticks CopperSystem (16-gt energized rod expiration + natural 4-stage oxidation)
   * - Ticks WeatherSystem (stormIntensity fade, weather transitions, periodic lightning strikes)
   * - Ticks CavesSystem (Amethyst bud growth, Cave Vine growth, ambient candle flames & dripstone droplets)
   * - Ticks EntityManager (Axolotl swimming/water-seeking AI & wild cave-pool spawning)
   */
  private stepSimulationSlot(): void {
    this.worldTime = (this.worldTime + 1) % DAY_LENGTH_TICKS;
    const playerPos = this.player.getPosition();

    this.redstoneEngine.updatePlayerPresence(playerPos);
    if (!this.redstoneEngine.paused) {
      this.redstoneEngine.tick();
    }

    const currentTick = this.tickScheduler.getCurrentTick();
    this.copperSystem.tick(currentTick, playerPos);
    this.weatherSystem.tick(currentTick, playerPos, this.chunkManager);
    this.cavesSystem.tick(playerPos);
    this.entityManager.tick(TICK_MS / 1000, playerPos, this.chunkManager);
  }

  /** Plays gentle procedural footsteps on Amethyst crystals and Powder Snow / Snow blocks. */
  private updateAmbientFootstepAudio(dt: number): void {
    if (this.stepSoundCooldown > 0) {
      this.stepSoundCooldown = Math.max(0, this.stepSoundCooldown - dt);
    }
    if (this.player.isFlying || this.stepSoundCooldown > 0) return;
    const horizSpeed = Math.hypot(this.player.velX, this.player.velZ);
    if (horizSpeed < 0.7) return;

    const fx = Math.floor(this.player.posX);
    const fy = Math.floor(this.player.posY - 0.15);
    const fz = Math.floor(this.player.posZ);
    const belowId = this.chunkManager.getBlock(fx, fy, fz);

    if (this.player.inPowderSnow || belowId === BlockId.SNOW_BLOCK || isPowderSnow(belowId)) {
      this.sound.playSnowStep();
      this.stepSoundCooldown = 0.42;
    } else if (this.player.grounded && isAmethystBlock(belowId)) {
      this.sound.playAmethystChime();
      this.stepSoundCooldown = 0.52;
    }
  }

  /** Scans newly streamed-in chunks once so persisted Hoppers activate automatically. */
  private syncLoadedChunksWithRedstone(): void {
    if (this.chunkManager.loadedChunks === this.scannedChunkKeys.size) {
      return;
    }
    const loaded = this.chunkManager.getAllLoadedChunks();
    for (let i = 0; i < loaded.length; i++) {
      const chunk = loaded[i];
      if (!this.scannedChunkKeys.has(chunk.key)) {
        this.scannedChunkKeys.add(chunk.key);
        this.redstoneEngine.scanChunk(chunk);
      }
    }
  }

  private buildTargetBlockInfo(): TargetBlockInfo | null {
    const hit = this.player.targetHit;
    if (!hit) return null;
    const [x, y, z] = hit.blockPos;
    const rsInfo = this.redstoneEngine.getRedstoneDebugInfo(x, y, z);
    const copperInfo = this.copperSystem.getCopperDebugInfo(hit.blockId);
    const caveDetail = getCaveTargetDetail(hit.blockId, rsInfo.meta);

    // Opaque voxels store 0 internal light; inspect the targeted face's adjacent air/water voxel
    // while preserving state-aware self-emission (GLOW_LANTERN, REDSTONE_LAMP_LIT, lit REDSTONE_TORCH,
    // energized LIGHTNING_ROD, berried CAVE_VINES, lit CANDLE*, Amethyst buds/cluster).
    const [lx, ly, lz] = isOpaque(hit.blockId) ? hit.placePos : hit.blockPos;
    const skyLight = this.chunkManager.getSkyLight(lx, ly, lz);
    const blockLight = Math.max(
      this.chunkManager.getBlockLight(lx, ly, lz),
      getBlockLightEmission(hit.blockId, rsInfo.meta),
    );

    return {
      x,
      y,
      z,
      blockId: hit.blockId,
      meta: rsInfo.meta,
      skyLight,
      blockLight,
      power: rsInfo.rawPower,
      strongPower: rsInfo.strongPower,
      weakPower: rsInfo.weakPower,
      signal: rsInfo.signal,
      faceNormal: hit.normal,
      interactionHint: rsInfo.interactionHint,
      copperStage: copperInfo?.stage,
      copperStageName: copperInfo?.stageName,
      copperWaxed: copperInfo?.waxed,
      caveDetail,
    };
  }

  // =========================================================================
  // Redstone, Copper, Weather, Caves & Spyglass Controls
  // =========================================================================

  public setRedstonePaused(paused: boolean): void {
    this.redstoneEngine.paused = paused;
    this.menuOverlay.setRedstonePaused(paused);
    this.hud.showToast(
      paused ? '红石模拟已暂停（按 . 单步推进 1 红石刻）' : '红石模拟已继续运行',
      'info',
      1800,
    );
  }

  public toggleRedstonePause(): void {
    this.setRedstonePaused(!this.redstoneEngine.paused);
  }

  public stepRedstoneTick(): void {
    this.sound.unlock();
    if (!this.redstoneEngine.paused) {
      this.redstoneEngine.paused = true;
      this.menuOverlay.setRedstonePaused(true);
    }
    this.redstoneEngine.stepRedstoneTick();
    // Keep energized Lightning Rod 16-tick countdown synchronized with stepped Redstone ticks
    this.copperSystem.tick(this.tickScheduler.getCurrentTick(), this.player.getPosition());
    this.hud.showToast(
      `单步推进 1 红石刻 (Tick #${this.tickScheduler.getCurrentTick()})`,
      'info',
      1200,
    );
  }

  public applyRedstoneSpeed(speed: 1 | 2 | 4): void {
    this.redstoneEngine.setSimSpeed(speed);
    this.menuOverlay.setRedstoneSpeed(speed);
    this.hud.showToast(`红石模拟速度：${speed}x`, 'info', 1400);
  }

  public setWeather(weather: WeatherType, immediate = false): void {
    this.weatherSystem.setWeather(weather, immediate);
    this.menuOverlay.setWeather(weather);
  }

  public toggleWeather(): void {
    const next = this.weatherSystem.toggleWeather();
    this.menuOverlay.setWeather(next);
  }

  public setOxidationSpeed(speed: OxidationSpeed): void {
    this.copperSystem.setOxidationSpeed(speed);
    this.cavesSystem.setGrowthSpeed(speed);
    this.menuOverlay.setOxidationSpeed(speed);
    this.hud.showToast(`铜氧化 & 洞穴生长倍速：${speed}x`, 'info', 1500);
  }

  /**
   * Triggers a lightning strike at `pos` (or in front of the player if omitted).
   * Automatically snaps onto the highest `LIGHTNING_ROD` within 64 blocks!
   */
  public triggerLightning(pos?: Vec3): LightningStrikeEvent {
    this.sound.unlock();
    let origin: Vec3;
    if (pos) {
      origin = pos;
    } else if (this.player.targetHit) {
      origin = this.player.targetHit.blockPos;
    } else {
      const look = this.player.getLookDirection();
      origin = [
        Math.floor(this.player.posX + look[0] * 10),
        Math.floor(this.player.posY),
        Math.floor(this.player.posZ + look[2] * 10),
      ];
    }

    const event = this.weatherSystem.triggerLightningStrike(
      origin,
      this.chunkManager,
      this.tickScheduler.getCurrentTick(),
    );

    if (event.hitRod) {
      const cleanNote = event.cleansedCount > 0 ? ` · 清除 ${event.cleansedCount} 块氧化` : '';
      this.hud.showToast(`⚡ 落雷命中避雷针 (强信号 15)${cleanNote}`, 'info', 2200);
    } else if (event.cleansedCount > 0) {
      this.hud.showToast(`⚡ 雷击清除了 ${event.cleansedCount} 块铜氧化`, 'info', 2000);
    } else {
      this.hud.showToast('⚡ 雷击落下', 'info', 1400);
    }

    return event;
  }

  public setSpyglassActive(active: boolean): void {
    if (this.spyglassActive === active) return;
    this.spyglassActive = active;
    this.hud.setSpyglassActive(active);
    this.sound.playSpyglass(active);
  }

  private handleToggleSnowBootsFromUI(desiredWearing: boolean): void {
    this.sound.unlock();
    if (
      desiredWearing &&
      this.gameMode === 'survival' &&
      !this.inventory.hasItem(BlockId.LEATHER_BOOTS)
    ) {
      this.hud.showToast('背包中尚未拥有防陷雪靴（可在合成台制作）', 'info', 1800);
      return;
    }
    this.setWearingSnowBoots(desiredWearing);
    this.sound.playClick(desiredWearing);
    this.hud.showToast(
      desiredWearing ? '已穿戴防陷雪靴（可在粉雪上行走）' : '已脱下防陷雪靴',
      desiredWearing ? 'success' : 'info',
      1500,
    );
  }

  // =========================================================================
  // UI, Input & PointerLock Orchestration
  // =========================================================================

  private resumeGame(): void {
    this.sound.unlock();
    this.hasEnteredWorld = true;
    this.menuOverlay.hide();
    if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
    }
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    }
    if (!this.mobileControls.isActive()) {
      this.input.requestPointerLock();
    }
  }

  private toggleInventoryModal(): void {
    if (this.menuOverlay.isVisible()) return;
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    } else if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
      if (!this.mobileControls.isActive()) {
        this.input.requestPointerLock();
      }
    } else {
      if (this.input.isPointerLocked()) {
        this.suppressPauseOnUnlock = true;
        this.input.exitPointerLock();
      }
      this.hud.openInventory();
    }
  }

  private togglePauseMenu(): void {
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    } else if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
      if (!this.mobileControls.isActive()) {
        this.input.requestPointerLock();
      }
    } else if (this.menuOverlay.isVisible() && this.hasEnteredWorld) {
      this.resumeGame();
    } else if (!this.menuOverlay.isVisible()) {
      if (this.input.isPointerLocked()) {
        this.suppressPauseOnUnlock = true;
        this.input.exitPointerLock();
      }
      this.menuOverlay.show(true);
    }
  }

  private applyRenderDistance(distance: number): void {
    const clamped = this.clampRenderDistance(distance);
    this.renderDistance = clamped;
    this.chunkManager.setRenderDistance(clamped);
    this.renderer.setFarPlane(Math.max(240, clamped * 16 + 128));
    this.effects.updateWorldTime(
      this.worldTime,
      this.renderDistance,
      this.voxelMaterials,
      this.weatherSystem.getStormIntensity(),
    );
  }

  private applyGameMode(mode: GameMode): void {
    this.gameMode = mode;
    this.player.setGameMode(mode);
    this.hud.setGameMode(mode);
    this.menuOverlay.setGameMode(mode);
    this.hud.showToast(mode === 'creative' ? '已切换至创造模式' : '已切换至生存模式', 'info', 1800);
  }

  private readonly handleCanvasClick = (): void => {
    this.sound.unlock();
    if (
      this.menuOverlay.isVisible() ||
      this.hud.isInventoryOpen() ||
      this.hud.isContainerOpen() ||
      this.mobileControls.isActive()
    ) {
      return;
    }
    if (!this.input.isPointerLocked()) {
      this.hasEnteredWorld = true;
      this.input.requestPointerLock();
    }
  };

  private readonly handlePointerLockChange = (locked: boolean): void => {
    if (locked) {
      this.hasEnteredWorld = true;
      this.suppressPauseOnUnlock = false;
      if (this.menuOverlay.isVisible()) {
        this.menuOverlay.hide();
      }
      if (this.hud.isInventoryOpen()) {
        this.hud.closeInventory();
      }
      if (this.hud.isContainerOpen()) {
        this.hud.closeContainer();
      }
      return;
    }

    // Pointer unlocked
    if (this.spyglassActive) {
      this.setSpyglassActive(false);
    }
    if (this.suppressPauseOnUnlock) {
      this.suppressPauseOnUnlock = false;
      return;
    }
    if (this.hud.isInventoryOpen() || this.hud.isContainerOpen() || this.mobileControls.isActive()) {
      return;
    }
    if (!this.menuOverlay.isVisible()) {
      this.menuOverlay.show(true);
    }
  };

  private readonly handleKeyDown = (code: string, e: KeyboardEvent): void => {
    this.sound.unlock();

    if (code === 'F3') {
      e.preventDefault();
      this.debugOverlay.toggle();
      return;
    }

    // Redstone simulation pause toggle (P)
    if (code === 'KeyP') {
      if (this.menuOverlay.isVisible()) return;
      e.preventDefault();
      this.toggleRedstonePause();
      return;
    }

    // Single-step 1 Redstone tick (.)
    if (code === 'Period') {
      if (this.menuOverlay.isVisible()) return;
      e.preventDefault();
      this.stepRedstoneTick();
      return;
    }

    // Manual lightning strike trigger (L)
    if (code === 'KeyL') {
      if (
        this.menuOverlay.isVisible() ||
        this.hud.isInventoryOpen() ||
        this.hud.isContainerOpen()
      ) {
        return;
      }
      e.preventDefault();
      this.triggerLightning();
      return;
    }

    if (code === 'KeyE') {
      if (this.menuOverlay.isVisible()) return;
      e.preventDefault();
      this.toggleInventoryModal();
      return;
    }

    if (code === 'Escape') {
      if (
        this.hud.isContainerOpen() ||
        this.hud.isInventoryOpen() ||
        (this.menuOverlay.isVisible() && this.hasEnteredWorld) ||
        (!this.menuOverlay.isVisible() && !this.input.isPointerLocked())
      ) {
        e.preventDefault();
        this.togglePauseMenu();
      }
    }
  };

  // =========================================================================
  // Persistence (Autosave, Manual Save, Dirty Chunk Unload, New World Reset)
  // =========================================================================

  private buildWorldSaveMeta(): WorldSaveMeta {
    return {
      id: this.worldId,
      name: this.worldName,
      seed: this.seed,
      createdAt: this.worldCreatedAt,
      updatedAt: Date.now(),
      playerPos: this.player.getPosition(),
      playerYaw: this.player.yaw,
      playerPitch: this.player.pitch,
      gameMode: this.gameMode,
      renderDistance: this.renderDistance,
      worldTime: this.worldTime,
      gameTick: this.tickScheduler.getCurrentTick(),
      hotbarIndex: this.inventory.selectedHotbarIndex,
      inventory: this.inventory.serialize(),
      scheduledTicks: this.tickScheduler.serialize(),
      weather: this.weatherSystem.getWeather(),
      oxidationSpeed: this.copperSystem.getOxidationSpeed(),
      wearingSnowBoots: this.wearingSnowBoots,
      entities: this.entityManager.serialize(),
      mobileControlsMode: this.mobileControlsMode,
    };
  }

  private async loadSavedChunkSafe(cx: number, cz: number): Promise<Uint8Array | null> {
    const key = chunkKey(cx, cz);
    const pending = this.pendingUnloadWrites.get(key);
    if (pending) {
      return pending.slice();
    }
    if (!this.saveAvailable) return null;
    try {
      return await this.saveManager.loadChunkData(this.worldId, cx, cz);
    } catch (err) {
      console.warn(`[WebCraft] Failed to load saved chunk (${cx}, ${cz}):`, err);
      return null;
    }
  }

  private handleChunkUnload(chunk: Chunk): void {
    this.scannedChunkKeys.delete(chunk.key);
    this.redstoneEngine?.unregisterChunk(chunk.cx, chunk.cz);

    if (!chunk.dirtySave || !this.saveAvailable) return;
    const raw = chunk.serializeRaw();
    chunk.dirtySave = false;

    const key = chunk.key;
    const worldId = this.worldId;
    this.pendingUnloadWrites.set(key, raw);

    void this.saveManager
      .saveChunkRaw(worldId, chunk.cx, chunk.cz, raw)
      .catch((err) => {
        console.warn(`[WebCraft] Failed to save unloaded chunk ${key}:`, err);
      })
      .finally(() => {
        if (this.pendingUnloadWrites.get(key) === raw) {
          this.pendingUnloadWrites.delete(key);
        }
      });
  }

  /** Persists world metadata (including scheduledTicks, weather, oxidationSpeed, snowBoots, Axolotls & mobileMode) and all modified chunks. */
  public async saveWorld(
    reason: 'manual' | 'auto' | 'unload' | 'init' = 'manual',
  ): Promise<number> {
    if (!this.saveAvailable || !this.initialized || this.resettingWorld) return 0;
    if (this.saveInFlight && reason === 'auto') return 0;

    this.saveInFlight = true;
    try {
      const meta = this.buildWorldSaveMeta();
      const dirtyChunks = this.chunkManager.getDirtyChunks();
      const [savedCount] = await Promise.all([
        this.saveManager.saveDirtyChunks(this.worldId, dirtyChunks),
        this.saveManager.saveWorldMeta(meta),
      ]);
      if (reason === 'auto' && savedCount > 0) {
        this.hud.showToast(`已自动存档 (${savedCount} 区块)`, 'info', 1600);
      }
      return savedCount;
    } catch (err) {
      console.warn(`[WebCraft] Save (${reason}) failed:`, err);
      if (reason === 'manual') {
        throw err;
      }
      return 0;
    } finally {
      this.saveInFlight = false;
    }
  }

  private async handleManualSave(): Promise<string> {
    if (!this.saveAvailable) {
      return '浏览器禁用 IndexedDB，无法持久存档';
    }
    const count = await this.saveWorld('manual');
    const msg = count > 0 ? `已存档 (${count} 个区块已写入)` : '世界状态已存档';
    this.hud.showToast(msg, 'success', 2000);
    return msg;
  }

  private async resetToNewWorld(newSeed: number): Promise<void> {
    if (this.resettingWorld) return;
    this.resettingWorld = true;
    try {
      if (this.spyglassActive) {
        this.setSpyglassActive(false);
      }
      if (this.hud.isContainerOpen()) {
        this.hud.closeContainer();
      }
      this.pendingUnloadWrites.clear();
      this.scannedChunkKeys.clear();
      this.redstoneEngine.reset();
      this.copperSystem.reset();
      this.weatherSystem.reset();
      this.cavesSystem.reset();
      this.entityManager.clear();
      this.setWearingSnowBoots(false);
      this.hud.setFreezeProgress(0);

      if (this.saveAvailable) {
        try {
          await this.saveManager.deleteWorld(this.worldId);
        } catch (err) {
          console.warn('[WebCraft] Failed to clear previous world in IndexedDB:', err);
        }
      }

      this.seed = newSeed;
      this.worldCreatedAt = Date.now();
      this.worldTime = INITIAL_WORLD_TIME;
      this.tickScheduler.clear();
      this.tickScheduler.setCurrentTick(0);
      this.inventory.applyStarterKit();

      const spawn = getSpawnPoint(this.seed);
      this.player.setPosition(spawn);
      this.player.setRotation(0, -0.18);

      this.chunkManager.reset(this.seed, (cx, cz) => this.loadSavedChunkSafe(cx, cz));
      await this.chunkManager.ensureSpawnChunksLoaded(spawn[0], spawn[2], 1);
      this.syncLoadedChunksWithRedstone();

      const safeY = this.resolveSafeSpawnY(spawn[0], spawn[1], spawn[2]);
      this.player.setPosition([spawn[0], safeY, spawn[2]]);
      this.player.applyToCamera(this.renderer.camera);

      this.chunkManager.update(this.player.posX, this.player.posZ);
      this.effects.updateWorldTime(
        this.worldTime,
        this.renderDistance,
        this.voxelMaterials,
        this.weatherSystem.getStormIntensity(),
      );
      this.menuOverlay.setSeed(this.seed);
      this.menuOverlay.setWeather(this.weatherSystem.getWeather());
      this.menuOverlay.setOxidationSpeed(this.copperSystem.getOxidationSpeed());
    } finally {
      this.resettingWorld = false;
    }

    if (this.saveAvailable) {
      await this.saveWorld('init');
    }

    this.hud.showToast(`已生成新世界 #${this.seed}`, 'success', 2400);
    this.resumeGame();
  }

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      void this.saveWorld('unload');
    }
  };

  private readonly handlePageUnload = (): void => {
    void this.saveWorld('unload');
  };

  // =========================================================================
  // Helpers
  // =========================================================================

  private clampRenderDistance(d: number): number {
    return Math.max(6, Math.min(14, Math.round(d)));
  }

  /**
   * Ensures a fresh-world spawn coordinate rests cleanly on dry solid terrain with
   * 2 blocks of open headroom (guards against trees overlapping the spawn column).
   */
  private resolveSafeSpawnY(x: number, preferredY: number, z: number): number {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const footY = Math.floor(preferredY);

    if (
      footY >= MIN_Y + 1 &&
      footY <= MAX_Y - 2 &&
      isSolid(this.chunkManager.getBlock(bx, footY - 1, bz)) &&
      !isSolid(this.chunkManager.getBlock(bx, footY, bz)) &&
      !isSolid(this.chunkManager.getBlock(bx, footY + 1, bz)) &&
      this.chunkManager.getBlock(bx, footY, bz) !== BlockId.WATER
    ) {
      return preferredY;
    }

    for (let y = MAX_Y - 2; y >= MIN_Y + 1; y--) {
      if (isSolid(this.chunkManager.getBlock(bx, y, bz))) {
        const above1 = this.chunkManager.getBlock(bx, y + 1, bz);
        const above2 = this.chunkManager.getBlock(bx, y + 2, bz);
        if (!isSolid(above1) && !isSolid(above2) && above1 !== BlockId.WATER) {
          return y + 1.05;
        }
      }
    }

    return preferredY;
  }
}
