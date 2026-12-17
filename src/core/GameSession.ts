import { type GameMode, type MobileControlsMode, type WorldSaveMeta } from './types';
import { InputManager } from './InputManager';
import { TICK_MS, TickScheduler } from './TickScheduler';
import { ChunkManager } from '../voxel/ChunkManager';
import { type TextureAtlasResult } from '../renderer/TextureAtlasBuilder';
import { Renderer } from '../renderer/Renderer';
import { type VoxelMaterials } from '../renderer/VoxelMaterial';
import { EffectsRenderer } from '../renderer/EffectsRenderer';
import { HeldItemMeshFactory } from '../renderer/HeldItemMeshFactory';
import { FirstPersonViewmodel } from '../renderer/FirstPersonViewmodel';
import { PlayerAvatar } from '../renderer/PlayerAvatar';
import { Inventory } from '../player/Inventory';
import { PlayerController, type PlayerWorldAccess } from '../player/PlayerController';
import { StatusEffectManager } from '../player/StatusEffects';
import { SurvivalVitals } from '../player/SurvivalVitals';
import { SaveManager } from '../storage/SaveManager';
import { HUD } from '../ui/HUD';
import { DebugOverlay } from '../ui/DebugOverlay';
import { MenuOverlay } from '../ui/MenuOverlay';
import { MobileControls } from '../ui/MobileControls';
import { SoundEngine } from '../audio/SoundEngine';
import { RedstoneEngine } from '../systems/redstone/RedstoneEngine';
import { CopperSystem } from '../systems/copper/CopperSystem';
import { WeatherSystem } from '../systems/copper/WeatherSystem';
import { CavesSystem } from '../systems/caves/CavesSystem';
import { FluidAndWorkstationSystem } from '../systems/fluids/FluidAndWorkstationSystem';
import { EntityManager } from '../entities/EntityManager';
import { ItemEntityManager } from '../entities/ItemEntityManager';
import { ProjectileManager } from '../entities/ProjectileManager';
import { type Axolotl } from '../entities/Axolotl';

export interface GameMountRoots {
  canvasContainer: HTMLElement;
  hudRoot: HTMLElement;
  debugRoot: HTMLElement;
  menuRoot: HTMLElement;
}

export const DEFAULT_WORLD_ID = 'default';
export const DEFAULT_WORLD_NAME = 'WebCraft 世界';
export const DEFAULT_SEED = 20250117;
export const DEFAULT_RENDER_DISTANCE = 10;
export const DAY_LENGTH_TICKS = 24000;
export const INITIAL_WORLD_TIME = 5000; // Crisp mid-morning daylight
export const AUTOSAVE_INTERVAL_MS = 30_000;
export const MAX_ACCUMULATOR_MS = 250;

export const BASE_FOV = 72;
export const SPYGLASS_FOV = 16;
export const SPYGLASS_ZOOM_RATE = 14;

export function clampRenderDistance(distance: number): number {
  return Math.max(6, Math.min(14, Math.round(distance)));
}

/** @internal Mutable state owned by one Game. A world reset reuses its renderer and input. */
export abstract class GameSession {
  readonly input = new InputManager();
  readonly tickScheduler = new TickScheduler(0);
  readonly saveManager = new SaveManager();
  readonly inventory = new Inventory(true);
  readonly sound = new SoundEngine();

  renderer!: Renderer;
  atlas!: TextureAtlasResult;
  voxelMaterials!: VoxelMaterials;
  effects!: EffectsRenderer;
  heldItemFactory!: HeldItemMeshFactory;
  viewmodel!: FirstPersonViewmodel;
  playerAvatar!: PlayerAvatar;
  chunkManager!: ChunkManager;
  redstoneEngine!: RedstoneEngine;
  copperSystem!: CopperSystem;
  weatherSystem!: WeatherSystem;
  cavesSystem!: CavesSystem;
  fluidSystem!: FluidAndWorkstationSystem;
  entityManager!: EntityManager;
  itemEntityManager!: ItemEntityManager;
  projectileManager!: ProjectileManager;
  survivalVitals!: SurvivalVitals;
  statusEffects!: StatusEffectManager;
  player!: PlayerController;
  hud!: HUD;
  mobileControls!: MobileControls;
  debugOverlay!: DebugOverlay;
  menuOverlay!: MenuOverlay;

  worldId = DEFAULT_WORLD_ID;
  worldName = DEFAULT_WORLD_NAME;
  worldCreatedAt = Date.now();
  seed = DEFAULT_SEED;
  renderDistance = DEFAULT_RENDER_DISTANCE;
  gameMode: GameMode = 'survival';
  worldTime = INITIAL_WORLD_TIME;
  worldTick = 0;

  spyglassActive = false;
  currentFov = BASE_FOV;
  wearingSnowBoots = false;
  mobileControlsMode: MobileControlsMode = 'auto';
  elapsedVisualSec = 0;
  stepSoundCooldown = 0;
  targetedAxolotl: Axolotl | null = null;
  bowDrawing = false;
  bowDrawSec = 0;
  lastDayFactor = 1.0;
  daylightSyncCounter = 0;
  sculkStepDistAccum = 0;
  sculkStepTickCooldown = 0;

  saveAvailable = false;
  savesInFlight = 0;
  initialized = false;
  disposed = false;
  resettingWorld = false;
  respawnPending = false;
  hasEnteredWorld = false;
  suppressPauseOnUnlock = false;

  /** Tracks loaded chunk keys already scanned by RedstoneEngine & FluidSystem. */
  readonly scannedChunkKeys = new Set<string>();

  rafId: number | null = null;
  autosaveTimerId: number | null = null;
  lastFrameTimeMs = 0;
  tickAccumulatorMs = 0;

  unsubInventory: (() => void) | null = null;
  detachInput?: () => void;
  abstract readonly playerWorldAccess: PlayerWorldAccess;

  constructor(readonly roots: GameMountRoots) {}

  restoreClocks(meta?: WorldSaveMeta | null): void {
    this.tickScheduler.deserialize(meta?.scheduledTicks ?? [], meta?.gameTick ?? 0);
    const tick = meta?.worldTick;
    this.worldTick = tick !== undefined && Number.isSafeInteger(tick) && tick >= 0
      ? tick : this.tickScheduler.getCurrentTick();
    this.worldTime = meta && Number.isFinite(meta.worldTime)
      ? ((Math.floor(meta.worldTime) % DAY_LENGTH_TICKS) + DAY_LENGTH_TICKS) % DAY_LENGTH_TICKS
      : INITIAL_WORLD_TIME;
    this.tickAccumulatorMs = 0;
    this.daylightSyncCounter = 0;
    this.sculkStepDistAccum = 0;
    this.sculkStepTickCooldown = 0;
  }

  advanceSimulation(elapsedMs: number, paused: boolean): void {
    if (paused) return;
    this.tickAccumulatorMs = Math.min(MAX_ACCUMULATOR_MS, this.tickAccumulatorMs + elapsedMs);
    while (this.tickAccumulatorMs >= TICK_MS) {
      this.stepSimulationSlot();
      this.tickAccumulatorMs -= TICK_MS;
    }
  }

  protected abstract stepSimulationSlot(): void;
}
