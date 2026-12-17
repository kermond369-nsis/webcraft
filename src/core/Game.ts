import type {
  AxolotlMorph,
  CameraMode,
  DamageSource,
  GameMode,
  LightningStrikeEvent,
  MobileControlsMode,
  OxidationSpeed,
  StatusEffectId,
  TargetBlockInfo,
  Vec3,
  WeatherType,
  WorldSaveMeta,
} from './types';
import { InputManager } from './InputManager';
import { TICK_MS, TickScheduler } from './TickScheduler';
import {
  BlockId,
  getBlockDef,
  getBlockLightEmission,
  getFoodProps,
  getToolProps,
  isAmethystBlock,
  isArmorItem,
  isCandleBlock,
  isFoodOrDrink,
  isMusicDisc,
  isOpaque,
  isPowderSnow,
  isSolid,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y, worldToChunkCoord, type Chunk } from '../voxel/Chunk';
import { ChunkManager } from '../voxel/ChunkManager';
import { getSpawnPoint } from '../world/WorldGenerator';
import { buildTextureAtlas, type TextureAtlasResult } from '../renderer/TextureAtlasBuilder';
import { Renderer } from '../renderer/Renderer';
import { createVoxelMaterials, type VoxelMaterials } from '../renderer/VoxelMaterial';
import { EffectsRenderer } from '../renderer/EffectsRenderer';
import { HeldItemMeshFactory } from '../renderer/HeldItemMeshFactory';
import {
  FirstPersonViewmodel,
  type ViewmodelUseAction,
} from '../renderer/FirstPersonViewmodel';
import { PlayerAvatar } from '../renderer/PlayerAvatar';
import { Inventory } from '../player/Inventory';
import { PlayerController, type PlayerWorldAccess } from '../player/PlayerController';
import { resolveBlockDrops } from '../player/LootTable';
import { StatusEffectManager } from '../player/StatusEffects';
import { SurvivalVitals, type FoodUseSpec } from '../player/SurvivalVitals';
import { SaveManager } from '../storage/SaveManager';
import { getItemInteractionHint, HUD } from '../ui/HUD';
import { DebugOverlay } from '../ui/DebugOverlay';
import { MenuOverlay } from '../ui/MenuOverlay';
import { MobileControls } from '../ui/MobileControls';
import { SoundEngine } from '../audio/SoundEngine';
import { RedstoneEngine, type DispenserFireResult } from '../systems/redstone/RedstoneEngine';
import { DIR6_DX, DIR6_DY, DIR6_DZ, type Dir6 } from '../systems/redstone/RedstoneBits';
import { CopperSystem } from '../systems/copper/CopperSystem';
import { WeatherSystem } from '../systems/copper/WeatherSystem';
import {
  CavesSystem,
  getCaveInteractionHint,
  getCaveTargetDetail,
} from '../systems/caves/CavesSystem';
import {
  FluidAndWorkstationSystem,
  type WorkstationInteractionResult,
} from '../systems/fluids/FluidAndWorkstationSystem';
import { EntityManager } from '../entities/EntityManager';
import { ItemEntityManager } from '../entities/ItemEntityManager';
import { ProjectileManager } from '../entities/ProjectileManager';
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
 * - Full Minecraft 1.17 Survival Vitals & Damage (`SurvivalVitals`), 25 Status Effects
 *   (`StatusEffectManager`), 4-slot Armor, Eating/Drinking, Beds, Death & Respawn
 * - 3D Dropped Items (`ItemEntityManager`), Loot Table, Container Spill, Hopper Pickup,
 *   and Dynamic Projectiles (`ProjectileManager`: Arrows, Snowballs, Primed TNT, Falling Stalactites)
 * - First-Person Viewmodel (`FirstPersonViewmodel`), F5 Third-Person Camera & Articulated
 *   3D Player Avatar (`PlayerAvatar`, `HeldItemMeshFactory`)
 * - Full Redstone Engine (`RedstoneEngine`, `PistonSystem`), Fluids & Workstations
 *   (`FluidAndWorkstationSystem`), Copper (`CopperSystem`, `WeatherSystem`),
 *   Caves & Cliffs (`CavesSystem`), Axolotls (`EntityManager`), and 278-recipe Crafting
 * - GPU rendering (`Renderer`, `TextureAtlasBuilder`, `VoxelMaterials`, `EffectsRenderer`)
 *   with Void Fog, Blindness, Night Vision, and Camera-in-Block X-Ray guards
 * - Backward-compatible IndexedDB persistence (`SaveManager`)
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
  private heldItemFactory!: HeldItemMeshFactory;
  private viewmodel!: FirstPersonViewmodel;
  private playerAvatar!: PlayerAvatar;
  private chunkManager!: ChunkManager;
  private redstoneEngine!: RedstoneEngine;
  private copperSystem!: CopperSystem;
  private weatherSystem!: WeatherSystem;
  private cavesSystem!: CavesSystem;
  private fluidSystem!: FluidAndWorkstationSystem;
  private entityManager!: EntityManager;
  private itemEntityManager!: ItemEntityManager;
  private projectileManager!: ProjectileManager;
  private survivalVitals!: SurvivalVitals;
  private statusEffects!: StatusEffectManager;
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
  private worldTick = 0;

  private spyglassActive = false;
  private currentFov = BASE_FOV;
  private wearingSnowBoots = false;
  private mobileControlsMode: MobileControlsMode = 'auto';
  private elapsedVisualSec = 0;
  private stepSoundCooldown = 0;
  private targetedAxolotl: Axolotl | null = null;
  private bowDrawing = false;
  private bowDrawSec = 0;
  private lastDayFactor = 1.0;
  private daylightSyncCounter = 0;
  private sculkStepDistAccum = 0;
  private sculkStepTickCooldown = 0;

  private saveAvailable = false;
  private savesInFlight = 0;
  private initialized = false;
  private disposed = false;
  private resettingWorld = false;
  private respawnPending = false;
  private hasEnteredWorld = false;
  private suppressPauseOnUnlock = false;

  /** Tracks loaded chunk keys already scanned by RedstoneEngine & FluidSystem. */
  private readonly scannedChunkKeys = new Set<string>();

  private rafId: number | null = null;
  private autosaveTimerId: number | null = null;
  private lastFrameTimeMs = 0;
  private tickAccumulatorMs = 0;

  private unsubPointerLock: (() => void) | null = null;
  private unsubKeyDown: (() => void) | null = null;
  private unsubInventory: (() => void) | null = null;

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
      isChunkLoaded: (cx: number, cz: number): boolean => {
        return this.chunkManager.isChunkLoaded(cx, cz);
      },
      onHandSwing: (): void => {
        this.triggerHandSwing();
      },
      onLanded: (fallDistance: number, landedBlockId: BlockId, landedMeta: number) => {
        if (!this.survivalVitals || !this.statusEffects) return;
        const mods = this.statusEffects.getModifiers(this.player.inWater);
        const armor = this.inventory.getArmorStats();
        const res = this.survivalVitals.applyLanding(
          fallDistance,
          landedBlockId,
          landedMeta,
          mods.jumpBoostLevel,
          mods.slowFalling,
          {
            gameMode: this.gameMode,
            armorDefense: armor.defense,
            armorToughness: armor.toughness,
            resistanceMult: mods.damageTakenMult,
            fireImmune: mods.fireImmune,
            helmetWorn: armor.hasHelmet,
            isSneaking: this.player.isSneaking,
            playerPosY: this.player.posY,
          },
        );
        if (fallDistance >= 2.0) {
          this.redstoneEngine.emitVibration(
            Math.floor(this.player.posX),
            Math.floor(this.player.posY),
            Math.floor(this.player.posZ),
            5,
          );
        }
        if (res.bounceVelY > 0) {
          this.sound.playSplash(0.45);
          return { bounceVelY: res.bounceVelY };
        }
        return undefined;
      },
      onBlockDrops: (bx: number, by: number, bz: number, drops): void => {
        for (let i = 0; i < drops.length; i++) {
          const d = drops[i];
          if (d.blockId !== BlockId.AIR && d.count > 0) {
            this.itemEntityManager.spawnBlockDrop(d.blockId, d.count, [bx, by, bz]);
          }
        }
      },
      onBreakBlock: (x: number, y: number, z: number, prevBlockId: BlockId): void => {
        this.sound.unlock();
        const prevMeta = this.chunkManager.getMeta(x, y, z);

        // Spill container/jukebox/lectern contents BEFORE block entity is cleared!
        const spilled = this.redstoneEngine.getContainerSlotsForSpill(x, y, z);
        if (spilled.length > 0) {
          for (let i = 0; i < spilled.length; i++) {
            this.itemEntityManager.spawnBlockDrop(spilled[i].blockId, spilled[i].count, [x, y, z]);
          }
        }

        const changed = this.chunkManager.setBlock(x, y, z, BlockId.AIR, 0);
        if (changed) {
          // Close open container modal if the broken block is the currently inspected container
          const openPos = this.hud.getOpenContainerPos();
          if (openPos && openPos[0] === x && openPos[1] === y && openPos[2] === z) {
            this.hud.closeContainer();
          }
          this.effects.spawnBlockBreak([x, y, z], prevBlockId, this.atlas.blockColors);

          // Material-specific break audio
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

          if (this.gameMode === 'survival') {
            this.survivalVitals.addExhaustion(0.005);
          }

          this.copperSystem.onBlockBroken(x, y, z);
          this.cavesSystem.onBlockBroken(x, y, z, prevBlockId, prevMeta);
          this.fluidSystem.onBlockBroken(x, y, z, prevBlockId);
          this.redstoneEngine.onBlockBroken(x, y, z, prevBlockId, prevMeta);
          this.redstoneEngine.emitVibration(x, y, z, 12);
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
          this.redstoneEngine.emitVibration(x, y, z, 13);
          return true;
        }

        const ok = this.chunkManager.setBlock(x, y, z, blockId, meta);
        if (ok) {
          this.cavesSystem.onBlockPlaced(x, y, z, blockId, meta);
          this.fluidSystem.onBlockPlaced(x, y, z, blockId, meta);
          if (isAmethystBlock(blockId)) {
            this.sound.playAmethystChime(2);
          } else if (isPowderSnow(blockId) || blockId === BlockId.SNOW_BLOCK) {
            this.sound.playSnowStep();
          } else if (blockId === BlockId.ANVIL) {
            this.sound.playAnvil();
          }
          this.redstoneEngine.onBlockPlaced(x, y, z, blockId, meta);
          this.redstoneEngine.emitVibration(x, y, z, 13);
        }
        return ok;
      },
      onInteractBlock: (x: number, y: number, z: number, blockId: BlockId): boolean => {
        this.sound.unlock();
        const heldId = this.inventory.getSelectedSlot().blockId as BlockId;

        // Crafting Table -> open Crafting modal with 3x3 Crafting Table unlocked (#45-2)
        if (blockId === BlockId.CRAFTING_TABLE) {
          if (this.input.isPointerLocked()) {
            this.suppressPauseOnUnlock = true;
            this.input.exitPointerLock();
          }
          this.sound.playClick(true);
          this.openHudInventory('crafting', true);
          return true;
        }

        // Stonecutter / Enchanting Table -> open Crafting modal
        if (blockId === BlockId.STONECUTTER || blockId === BlockId.ENCHANTING_TABLE) {
          if (this.input.isPointerLocked()) {
            this.suppressPauseOnUnlock = true;
            this.input.exitPointerLock();
          }
          this.sound.playClick(true);
          this.openHudInventory('crafting', true);
          return true;
        }

        // Anvil -> chime & open Crafting/Equipment panel
        if (blockId === BlockId.ANVIL) {
          this.sound.playAnvil();
          if (this.input.isPointerLocked()) {
            this.suppressPauseOnUnlock = true;
            this.input.exitPointerLock();
          }
          this.openHudInventory('crafting', true);
          this.hud.showToast('铁砧已就绪', 'info', 1400);
          return true;
        }

        // Red Bed -> set respawn point & sleep through night/thunderstorm to dawn (0) (#45-10)
        if (blockId === BlockId.RED_BED) {
          this.survivalVitals.setRespawnPos([x + 0.5, y + 0.65, z + 0.5], [x, y, z]);
          const isNight = this.worldTime >= 12541 && this.worldTime <= 23458;
          const isStorm = this.weatherSystem.getWeather() === 'thunderstorm';
          if (isNight || isStorm) {
            this.worldTime = 0;
            if (isStorm) {
              this.setWeather('clear', true);
            }
            this.hud.showToast('重生点已设置 · 一夜安眠，黎明已至！', 'success', 2200);
          } else {
            this.hud.showToast('已设置床重生点（夜晚或雷暴时可入睡）', 'info', 1800);
          }
          this.sound.playClick(true);
          return true;
        }

        // Phase 4 Cave Vines: right-click berried vine harvests 1 Glow Berry
        if (blockId === BlockId.CAVE_VINES) {
          const harvested = this.cavesSystem.tryHarvestGlowBerry(x, y, z);
          if (harvested) {
            this.itemEntityManager.spawnBlockDrop(BlockId.GLOW_BERRIES, 1, [x, y, z]);
            this.hud.showToast('采摘发光浆果 ×1', 'success', 1400);
            return true;
          }
          return false;
        }

        // Phase 4 Candles: right-click lit candle extinguishes it
        if (isCandleBlock(blockId)) {
          const extinguished = this.cavesSystem.tryExtinguishCandle(x, y, z);
          if (extinguished) {
            this.hud.showToast('已熄灭蜡烛', 'info', 1200);
            return true;
          }
          return false;
        }

        // Cauldron, Composter, Jukebox, Lectern interactions
        if (blockId === BlockId.CAULDRON) {
          const res = this.fluidSystem.interactCauldron(x, y, z, heldId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
        }
        if (blockId === BlockId.COMPOSTER) {
          const res = this.fluidSystem.interactComposter(x, y, z, heldId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
        }
        if (blockId === BlockId.JUKEBOX) {
          const res = this.fluidSystem.interactJukebox(x, y, z, heldId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
        }
        if (blockId === BlockId.LECTERN) {
          const res = this.fluidSystem.interactLectern(x, y, z, heldId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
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
            const fluidExt = this.fluidSystem as FluidAndWorkstationSystem & {
              interactCampfire?: (
                cx: number,
                cy: number,
                cz: number,
                item: BlockId,
              ) => WorkstationInteractionResult;
            };
            if (typeof fluidExt.interactCampfire === 'function') {
              const res = fluidExt.interactCampfire(x, y, z, heldId);
              return this.applyWorkstationInteractionResult(res, [x, y, z]);
            }
          }
          return false;
        }

        // Redstone interactive blocks & all 10 storage/workstation containers
        const result = this.redstoneEngine.onBlockInteracted(x, y, z);
        if (result.openContainer) {
          const openKind = result.openContainer.kind;
          const isTrapped = openKind === 'trapped_chest';
          if (isTrapped) {
            this.redstoneEngine.setTrappedChestOpen(x, y, z, true);
          }
          if (openKind === 'chest' || openKind === 'trapped_chest' || openKind === 'barrel') {
            this.sound.playChestOpen();
          }

          if (this.input.isPointerLocked()) {
            this.suppressPauseOnUnlock = true;
            this.input.exitPointerLock();
          }

          this.hud.openContainer(result.openContainer, {
            onContainerSlotsChange: (pos, slots) => {
              this.redstoneEngine.setContainerSlots(pos[0], pos[1], pos[2], slots);
              this.fluidSystem.notifyWorkstationChanged(pos[0], pos[1], pos[2]);
            },
            onClose: () => {
              if (isTrapped) {
                this.redstoneEngine.setTrappedChestOpen(x, y, z, false);
              }
              if (openKind === 'chest' || openKind === 'trapped_chest' || openKind === 'barrel') {
                this.sound.playChestClose();
              }
              if (
                !this.menuOverlay.isVisible() &&
                !this.hud.isInventoryOpen() &&
                !this.survivalVitals.isDead &&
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
        hit,
      ): boolean => {
        this.sound.unlock();

        // Honeycomb waxing & Copper Axe scraping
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
        if (getToolProps(itemId)?.kind === 'axe') {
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

        // Flint & Steel: ignite TNT, relight Campfire, light Candle, or place Fire
        if (itemId === BlockId.FLINT_AND_STEEL) {
          if (targetBlockId === BlockId.TNT) {
            this.chunkManager.setBlock(x, y, z, BlockId.AIR, 0);
            this.redstoneEngine.onBlockBroken(x, y, z, BlockId.TNT, 0);
            this.projectileManager.spawnPrimedTnt(x, y, z, 80);
            this.sound.playFuse();
            this.hud.showToast('已点燃 TNT！快退后！', 'info', 1400);
            return true;
          }
          if (targetBlockId === BlockId.CAMPFIRE) {
            const meta = this.chunkManager.getMeta(x, y, z);
            if ((meta & 0x04) !== 0) {
              this.chunkManager.setMeta(x, y, z, meta & ~0x04);
              this.sound.playCandleIgnite();
              this.hud.showToast('已重新点燃营火', 'success', 1300);
              return true;
            }
          }
          if (isCandleBlock(targetBlockId)) {
            const lit = this.cavesSystem.tryIgniteCandle(x, y, z);
            if (lit) {
              this.hud.showToast('已点燃蜡烛', 'success', 1300);
            }
            return lit;
          }
          if (hit) {
            const [px, py, pz] = hit.placePos;
            if (py >= MIN_Y && py <= MAX_Y && this.chunkManager.getBlock(px, py, pz) === BlockId.AIR) {
              this.chunkManager.setBlock(px, py, pz, BlockId.FIRE, 0);
              this.fluidSystem.onBlockPlaced(px, py, pz, BlockId.FIRE, 0);
              this.redstoneEngine.onBlockPlaced(px, py, pz, BlockId.FIRE, 0);
              this.sound.playCandleIgnite();
              return true;
            }
          }
          return false;
        }

        // Torch lighting Candles
        if (itemId === BlockId.TORCH && isCandleBlock(targetBlockId)) {
          const lit = this.cavesSystem.tryIgniteCandle(x, y, z);
          if (lit) {
            this.hud.showToast('已点燃蜡烛', 'success', 1300);
          }
          return lit;
        }

        // Stack matching Candle (1 -> 2 -> 3 -> 4)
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

        // Plant hanging Cave Vine from Glow Berries beneath solid ceiling
        if (itemId === BlockId.GLOW_BERRIES && hit && hit.normal[1] < 0) {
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

        // Release Axolotl from Axolotl Bucket
        if (itemId === BlockId.AXOLOTL_BUCKET) {
          const ax = this.spawnAxolotl([x + 0.5, y + 0.15, z + 0.5]);
          this.hud.showToast(`已释放美西螈 (${ax.morph})`, 'success', 1500);
          return true;
        }

        // Bone Meal growth & lush moss spreading
        if (itemId === BlockId.BONE_MEAL) {
          const res = this.fluidSystem.applyBoneMeal(x, y, z);
          if (res.applied) {
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            if (res.message) {
              this.hud.showToast(res.message, 'success', 1400);
            }
            return true;
          }
          return false;
        }

        // Hoes: till Grass/Dirt -> Farmland or Rooted Dirt -> Dirt + Hanging Roots
        if (getToolProps(itemId)?.kind === 'hoe') {
          return this.fluidSystem.interactFarmlandTill(x, y, z);
        }

        // Buckets: Cauldron interaction or world fluid placement/scooping
        if (
          itemId === BlockId.BUCKET ||
          itemId === BlockId.WATER_BUCKET ||
          itemId === BlockId.LAVA_BUCKET ||
          itemId === BlockId.POWDER_SNOW_BUCKET
        ) {
          if (targetBlockId === BlockId.CAULDRON) {
            const cRes = this.fluidSystem.interactCauldron(x, y, z, itemId);
            if (cRes.handled) {
              return this.applyWorkstationInteractionResult(cRes, [x, y, z]);
            }
          }
          if (hit) {
            const bRes = this.fluidSystem.interactBucket([x, y, z], hit.placePos, itemId);
            return this.applyWorkstationInteractionResult(bRes, hit.placePos);
          }
          return false;
        }

        // Wheat Seeds on Farmland
        if (itemId === BlockId.WHEAT_SEEDS && targetBlockId === BlockId.FARMLAND) {
          if (y + 1 <= MAX_Y && this.chunkManager.getBlock(x, y + 1, z) === BlockId.AIR) {
            this.chunkManager.setBlock(x, y + 1, z, BlockId.WHEAT_CROPS, 0);
            this.fluidSystem.onBlockPlaced(x, y + 1, z, BlockId.WHEAT_CROPS, 0);
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            this.sound.playClick(true);
            return true;
          }
          return false;
        }

        // String -> Tripwire placement
        if (itemId === BlockId.STRING && hit) {
          const [px, py, pz] = hit.placePos;
          if (py >= MIN_Y && py <= MAX_Y && this.chunkManager.getBlock(px, py, pz) === BlockId.AIR) {
            this.chunkManager.setBlock(px, py, pz, BlockId.TRIPWIRE, 0);
            this.redstoneEngine.onBlockPlaced(px, py, pz, BlockId.TRIPWIRE, 0);
            if (this.gameMode === 'survival') {
              this.inventory.consumeSelected(1);
            }
            this.sound.playClick(false);
            return true;
          }
          return false;
        }

        // Book on Lectern & Music Disc on Jukebox
        if (itemId === BlockId.BOOK && targetBlockId === BlockId.LECTERN) {
          const res = this.fluidSystem.interactLectern(x, y, z, itemId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
        }
        if (isMusicDisc(itemId) && targetBlockId === BlockId.JUKEBOX) {
          const res = this.fluidSystem.interactJukebox(x, y, z, itemId);
          return this.applyWorkstationInteractionResult(res, [x, y, z]);
        }

        return false;
      },
      onUseItem: (itemId: BlockId, rightClicked: boolean, rightDown: boolean): boolean => {
        this.sound.unlock();

        // Quick-equip armor on right-click
        if (rightClicked && isArmorItem(itemId)) {
          if (this.inventory.tryEquipArmorFromSlot(this.inventory.selectedHotbarIndex)) {
            this.syncArmorEquipment();
            this.sound.playClick(true);
            this.hud.showToast(`已装备 ${getBlockDef(itemId).displayName}`, 'success', 1300);
            return true;
          }
        }

        // Snowball throw on right-click
        if (rightClicked && itemId === BlockId.SNOWBALL) {
          if (this.gameMode === 'survival') {
            this.inventory.consumeSelected(1);
          }
          const eye = this.player.getEyePosition();
          const look = this.player.getLookDirection();
          this.projectileManager.spawnSnowball(
            [eye[0] + look[0] * 0.5, eye[1] - 0.1 + look[1] * 0.5, eye[2] + look[2] * 0.5],
            [look[0] * 22, look[1] * 22 + 1.5, look[2] * 22],
            true,
          );
          this.sound.playBowShoot();
          this.triggerHandSwing();
          return true;
        }

        // Bow drawing (release handled in main loop)
        if (itemId === BlockId.BOW) {
          if (rightDown) {
            const hasAmmo =
              this.gameMode === 'creative' || this.inventory.hasItem(BlockId.ARROW);
            if (hasAmmo) {
              this.bowDrawing = true;
              return true;
            }
            if (rightClicked) {
              this.hud.showToast('背包中没有箭矢！', 'info', 1400);
            }
          }
          return false;
        }

        // Edible foods, drinkable potions, and Milk Bucket (32-tick hold)
        if (isFoodOrDrink(itemId) && rightDown) {
          const spec = this.buildFoodUseSpec(itemId);
          if (spec && this.survivalVitals.startUseFood(spec, this.gameMode)) {
            return true;
          }
        }

        return false;
      },
      onSpyglassChange: (active: boolean): void => {
        this.setSpyglassActive(active && this.player.getCameraMode() === 'first');
      },
    };
  }

  /** Initializes GPU renderer, textures, IndexedDB save, all MC 1.17 subsystems, spawn chunks, and UI. */
  public async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    // 1. Initialize IndexedDB persistence (non-fatal fallback if restricted browser)
    let savedMeta: WorldSaveMeta | null = null;
    try {
      await this.saveManager.init();
      this.saveAvailable = true;
    } catch (err) {
      this.saveAvailable = false;
      console.warn('[WebCraft] IndexedDB unavailable, running in volatile memory mode:', err);
    }
    // Once the database opens, an unreadable record must never create a replacement world.
    if (this.saveAvailable) savedMeta = await this.saveManager.loadWorldMeta(this.worldId);

    // 2. Restore saved world metadata or initialize a fresh world
    let initialPos: Vec3;
    let initialYaw = 0;
    let initialPitch = -0.18;
    let initialWeather: WeatherType = 'clear';
    let initialOxidationSpeed: OxidationSpeed = 1;
    let initialWearingSnowBoots = false;
    let initialMobileControlsMode: MobileControlsMode = 'auto';
    const isFreshWorld = savedMeta === null;
    this.restoreClocks(savedMeta);

    if (savedMeta) {
      this.worldName = savedMeta.name || DEFAULT_WORLD_NAME;
      this.seed = savedMeta.seed;
      this.worldCreatedAt = savedMeta.createdAt || Date.now();
      this.gameMode = savedMeta.gameMode === 'creative' ? 'creative' : 'survival';
      this.renderDistance = this.clampRenderDistance(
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
        this.inventory.deserialize(savedMeta.inventory);
      }
      this.inventory.deserializeArmor(savedMeta.armor, initialWearingSnowBoots);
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
      this.inventory.applyStarterKit();
      initialPos = getSpawnPoint(this.seed);
    }

    this.wearingSnowBoots = this.inventory.getArmorStats().hasLeatherBoots;
    this.mobileControlsMode = initialMobileControlsMode;

    // 3. Initialize Three.js WebGPURenderer (with automatic WebGL2 fallback & Pass 2 overlayScene)
    this.renderer = new Renderer({
      container: this.roots.canvasContainer,
      fov: BASE_FOV,
      near: 0.1,
      far: Math.max(240, this.renderDistance * 16 + 128),
      antialias: true,
    });
    await this.renderer.init();
    this.currentFov = BASE_FOV;

    // 4. Build procedural 32×32 Artisanal Geo-Craft texture array + 48×48 block/item icons & canvases
    this.atlas = buildTextureAtlas();
    this.voxelMaterials = createVoxelMaterials(this.atlas.textureArray);
    this.effects = new EffectsRenderer(this.renderer.scene, this.atlas.tileCanvases);
    this.heldItemFactory = new HeldItemMeshFactory(this.atlas);
    this.viewmodel = new FirstPersonViewmodel(this.renderer.overlayScene, this.heldItemFactory);
    this.playerAvatar = new PlayerAvatar(this.renderer.scene, this.heldItemFactory);

    // 5. Initialize ChunkManager with worker streaming + IndexedDB load/unload hooks
    this.chunkManager = new ChunkManager({
      scene: this.renderer.scene,
      seed: this.seed,
      materials: this.voxelMaterials,
      renderDistance: this.renderDistance,
      loadSavedChunk: (cx, cz) =>
        this.saveAvailable ? this.saveManager.loadChunkData(this.worldId, cx, cz) : null,
      onChunkUnload: (chunk) => this.handleChunkUnload(chunk),
    });

    // 6. Initialize Survival Vitals, Status Effects, PlayerController, ItemEntities, Projectiles & Systems
    this.survivalVitals = new SurvivalVitals({
      onHurt: (_amount, _source, knockback) => {
        this.sound.playHurt();
        this.playerAvatar?.setHurtFlash(1.0);
        if (knockback) {
          this.player.applyKnockback(knockback[0], knockback[1], knockback[2]);
        }
        this.redstoneEngine?.emitVibration(
          Math.floor(this.player.posX),
          Math.floor(this.player.posY),
          Math.floor(this.player.posZ),
          7,
        );
      },
      onDeath: (source, deathMessage) => {
        this.handlePlayerDeath(source, deathMessage);
      },
      onEatTick: (isDrink, colorHex) => {
        if (isDrink) {
          this.sound.playDrink();
        } else {
          this.sound.playEat();
          const eye = this.player.getEyePosition();
          const look = this.player.getLookDirection();
          this.effects.spawnFoodCrumbs(
            eye[0] + look[0] * 0.45,
            eye[1] - 0.2,
            eye[2] + look[2] * 0.45,
            colorHex,
            5,
          );
        }
      },
      onEatComplete: (result) => {
        if (this.gameMode === 'survival') {
          this.inventory.consumeSelected(1);
        }
        if (result.returnItem !== undefined) {
          const added = this.inventory.addItem(result.returnItem, 1);
          if (added <= 0) {
            this.itemEntityManager.spawnBlockDrop(result.returnItem, 1, this.player.getPosition());
          }
        }
        if (result.clearsEffects) {
          this.statusEffects.clearAll();
          this.hud.showToast('饮用牛奶：已清除所有状态效果', 'info', 1600);
        } else if (result.itemId === BlockId.HONEY_BOTTLE) {
          if (this.statusEffects.removeEffect('poison')) {
            this.hud.showToast('饮用蜂蜜瓶：已解除中毒效果', 'success', 1500);
          }
        }
        for (let i = 0; i < result.appliedEffects.length; i++) {
          const eff = result.appliedEffects[i];
          this.statusEffects.addEffect(eff.id, eff.durationTicks, eff.amplifier);
        }
        if (result.isDrink) {
          this.sound.playDrink();
        } else {
          this.sound.playBurp();
        }
      },
    });
    this.survivalVitals.deserialize(savedMeta?.vitals, savedMeta?.respawnPos);

    this.statusEffects = new StatusEffectManager({
      onHeal: (amount) => {
        this.survivalVitals.heal(amount);
      },
      onDamage: (amount, source, nonLethal) => {
        const mods = this.statusEffects.getModifiers(this.player.inWater);
        this.survivalVitals.applyDamage(amount, source, {
          gameMode: this.gameMode,
          nonLethal,
          resistanceMult: mods.damageTakenMult,
          playerPosY: this.player.posY,
        });
      },
      onExhaustion: (amount) => {
        if (this.gameMode === 'survival') {
          this.survivalVitals.addExhaustion(amount);
        }
      },
      onRestoreFood: (food, sat) => {
        this.survivalVitals.restoreFood(food, sat);
      },
      onAbsorptionChange: (amount) => {
        this.survivalVitals.setAbsorption(amount);
      },
      onEffectApplied: (_id, _amp, _dur, beneficial) => {
        this.sound.playEffectApply(beneficial);
      },
      onParticleEmit: (colorHex) => {
        this.effects.spawnStatusParticles(
          this.player.posX,
          this.player.posY + 1.0,
          this.player.posZ,
          colorHex,
          3,
        );
      },
    });
    this.statusEffects.deserialize(savedMeta?.statusEffects);

    this.player = new PlayerController({
      position: initialPos,
      yaw: initialYaw,
      pitch: initialPitch,
      gameMode: this.gameMode,
      wearingSnowBoots: this.wearingSnowBoots,
    });

    this.itemEntityManager = new ItemEntityManager(this.renderer.scene, this.atlas, {
      buildMeshes: true,
    });
    if (savedMeta?.droppedItems) {
      this.itemEntityManager.deserialize(savedMeta.droppedItems);
    }

    this.projectileManager = new ProjectileManager(this.renderer.scene, {
      buildMeshes: true,
      tileCanvases: this.atlas.tileCanvases,
      callbacks: {
        onHitTargetBlock: (x, y, z, power, durationTicks = 20) => {
          this.redstoneEngine.triggerTargetBlock(x, y, z, power, durationTicks);
          this.sound.playArrowHit();
          this.hud.showToast(`🎯 命中标靶方块（信号强度 ${power}）`, 'success', 1500);
        },
        onArrowHitBlock: () => {
          this.sound.playArrowHit();
        },
        onHitPlayer: (damage, source, knockback) => {
          const mods = this.statusEffects.getModifiers(this.player.inWater);
          const armor = this.inventory.getArmorStats();
          this.survivalVitals.applyDamage(damage, source, {
            gameMode: this.gameMode,
            armorDefense: armor.defense,
            armorToughness: armor.toughness,
            resistanceMult: mods.damageTakenMult,
            fireImmune: mods.fireImmune,
            helmetWorn: armor.hasHelmet,
            knockbackDir: knockback,
            playerPosY: this.player.posY,
          });
        },
        onSnowballImpact: (pos) => {
          this.effects.spawnBlockBreakBurst(pos, 0xeaf6ff, 8);
          this.sound.playSnowStep();
        },
        onTntSmoke: (pos) => {
          this.effects.spawnSmoke(pos[0], pos[1], pos[2], 3);
        },
        onTntChained: (x, y, z, prevMeta) => {
          this.redstoneEngine.onBlockBroken(x, y, z, BlockId.TNT, prevMeta);
        },
        onExplosion: (pos, radius) => {
          this.effects.spawnExplosion(pos[0], pos[1], pos[2], radius);
          this.sound.playExplosion();
          this.redstoneEngine.emitVibration(
            Math.floor(pos[0]),
            Math.floor(pos[1]),
            Math.floor(pos[2]),
            15,
          );
        },
        onBlockDestroyedByExplosion: (bx, by, bz, prevId, prevMeta, dropChance) => {
          const spilled = this.redstoneEngine.getContainerSlotsForSpill(bx, by, bz);
          for (let i = 0; i < spilled.length; i++) {
            this.itemEntityManager.spawnBlockDrop(spilled[i].blockId, spilled[i].count, [bx, by, bz]);
          }
          this.copperSystem.onBlockBroken(bx, by, bz);
          this.cavesSystem.onBlockBroken(bx, by, bz, prevId, prevMeta);
          this.fluidSystem.onBlockBroken(bx, by, bz, prevId);
          this.redstoneEngine.onBlockBroken(bx, by, bz, prevId, prevMeta);
          if (Math.random() < dropChance) {
            const drops = resolveBlockDrops(prevId, prevMeta, BlockId.DIAMOND_PICKAXE);
            for (let i = 0; i < drops.length; i++) {
              this.itemEntityManager.spawnBlockDrop(drops[i].blockId, drops[i].count, [bx, by, bz]);
            }
          }
        },
        onFallingStalactiteHitPlayer: (fallDistance) => {
          const mods = this.statusEffects.getModifiers(this.player.inWater);
          const armor = this.inventory.getArmorStats();
          this.survivalVitals.applyFallingStalactite(fallDistance, {
            gameMode: this.gameMode,
            armorDefense: armor.defense,
            armorToughness: armor.toughness,
            resistanceMult: mods.damageTakenMult,
            helmetWorn: armor.hasHelmet,
            playerPosY: this.player.posY,
          });
        },
        onStalactiteShatter: (pos, height) => {
          this.sound.playDripstoneBreak();
          this.effects.spawnBlockBreak(
            [Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2])],
            BlockId.POINTED_DRIPSTONE,
            this.atlas.blockColors,
          );
          this.itemEntityManager.spawnBlockDrop(BlockId.POINTED_DRIPSTONE, height, [
            Math.floor(pos[0]),
            Math.floor(pos[1]),
            Math.floor(pos[2]),
          ]);
        },
      },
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
        onIgniteTnt: (x, y, z) => {
          this.projectileManager.spawnPrimedTnt(x, y, z, 80);
          this.sound.playFuse();
        },
        onDispenserFire: (x, y, z, dir6, kind, _slotIdx, itemId): DispenserFireResult | void => {
          return this.handleDispenserOrDropperFire(x, y, z, dir6, kind, itemId);
        },
        onPullItemEntity: (x, y, z, maxCount, acceptFilter) => {
          return this.itemEntityManager.pullItemInBox(
            x,
            y + 0.5,
            z,
            x + 1,
            y + 2.0,
            z + 1,
            maxCount,
            acceptFilter,
          );
        },
        onBreakableBlockPopped: (x, y, z, blockId, meta) => {
          const drops = resolveBlockDrops(blockId, meta, BlockId.AIR);
          for (let i = 0; i < drops.length; i++) {
            const d = drops[i];
            if (d.blockId !== BlockId.AIR && d.count > 0) {
              this.itemEntityManager.spawnBlockDrop(d.blockId, d.count, [x, y, z]);
            }
          }
        },
        onSculkVibration: (sensorPos) => {
          this.effects.spawnElectricSparks(sensorPos, 6);
          this.sound.playAmethystChime(4);
        },
      },
    });

    this.fluidSystem = new FluidAndWorkstationSystem(this.chunkManager, {
      sound: this.sound,
      growthSpeed: initialOxidationSpeed,
      callbacks: {
        onBlockStateChanged: (x, y, z, reason) => {
          this.redstoneEngine.notifyBlockChanged(x, y, z, reason);
        },
        onContainerChanged: (x, y, z) => {
          this.redstoneEngine.notifyContainerChanged(x, y, z);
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
        onSpawnDrop: (x, y, z, blockId, count) => {
          this.itemEntityManager.spawnBlockDrop(blockId, count, [x, y, z]);
        },
        onIgniteTnt: (x, y, z) => {
          this.projectileManager.spawnPrimedTnt(x, y, z, 80);
          this.sound.playFuse();
        },
        onLecternPulse: (x, y, z) => {
          this.redstoneEngine.pulseLectern(x, y, z);
        },
        isBlockPowered: (x, y, z) => this.redstoneEngine.isBlockPowered(x, y, z),
        onSpawnSmoke: (pos, count) => {
          this.effects.spawnSmoke(pos[0], pos[1], pos[2], count ?? 5);
        },
        onSpawnParticles: (pos, kind) => {
          if (kind === 'bonemeal' || kind === 'compost') {
            this.effects.spawnSporeParticles(pos[0], pos[1], pos[2], 8);
          } else if (kind === 'brew') {
            this.effects.spawnStatusParticles(pos[0], pos[1], pos[2], 0xb26cf0, 6);
          } else if (kind === 'splash') {
            this.effects.spawnDripDroplet(pos);
          } else if (kind === 'fizz') {
            this.effects.spawnSmoke(pos[0], pos[1], pos[2], 7);
          }
        },
      },
    });

    this.copperSystem = new CopperSystem(this.chunkManager, {
      oxidationSpeed: initialOxidationSpeed,
      callbacks: {
        onBlockStateChanged: (x, y, z, reason) => {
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
          // Survival lightning damage if player stands within 3.5 blocks of strike
          const mods = this.statusEffects.getModifiers(this.player.inWater);
          const armor = this.inventory.getArmorStats();
          this.survivalVitals.applyLightningStrike(this.player.getPosition(), event.pos, {
            gameMode: this.gameMode,
            armorDefense: armor.defense,
            armorToughness: armor.toughness,
            resistanceMult: mods.damageTakenMult,
            fireImmune: mods.fireImmune,
            playerPosY: this.player.posY,
          });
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
        onSpawnDrop: (x, y, z, blockId, count) => {
          this.itemEntityManager.spawnBlockDrop(blockId, count, [x, y, z]);
        },
        onSpawnFallingStalactite: (x, y, z) => {
          this.projectileManager.spawnFallingStalactite(x, y, z, 1);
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

    const initAtm = this.effects.updateWorldTime(
      this.worldTime,
      this.renderDistance,
      this.voxelMaterials,
      this.weatherSystem.getStormIntensity(),
      { cameraY: initialPos[1] + 1.62 },
    );
    this.lastDayFactor = initAtm.dayFactor;

    // 7. Pre-load 3×3 chunks around spawn before first frame and scan saved Hoppers & Workstations
    this.fluidSystem.restoreTimers(this.worldTick, savedMeta?.fluidTimers);
    this.copperSystem.restoreTimers(this.worldTick, savedMeta?.energizedRods);
    await this.chunkManager.ensureSpawnChunksLoaded(initialPos[0], initialPos[2], 1);
    this.syncLoadedChunksWithSystems();

    if (isFreshWorld) {
      const safeY = this.resolveSafeSpawnY(initialPos[0], initialPos[1], initialPos[2]);
      this.player.setPosition([initialPos[0], safeY, initialPos[2]]);
    }
    this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);

    // Trigger initial spiral chunk queue around spawn immediately
    this.chunkManager.update(this.player.posX, this.player.posZ);

    // 8. Attach InputManager to rendered canvas
    this.input.attach(this.renderer.domElement);
    this.renderer.domElement.addEventListener('click', this.handleCanvasClick);

    // 9. Initialize UI layers (HUD + Survival Vitals + Status Effects + Armor, MobileControls, DebugOverlay, MenuOverlay)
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
          !this.survivalVitals.isDead &&
          !this.mobileControls.isActive()
        ) {
          this.input.requestPointerLock();
        }
      },
      onRequestGameModeChange: (mode) => this.applyGameMode(mode),
      onToggleSnowBoots: (desiredWearing) => this.handleToggleSnowBootsFromUI(desiredWearing),
      onArmorSlotClick: (slotIdx, fromInvSlotIdx) => {
        this.sound.unlock();
        if (typeof fromInvSlotIdx === 'number' && fromInvSlotIdx >= 0) {
          const swapped = this.inventory.swapArmorWithSlot(slotIdx, fromInvSlotIdx);
          if (swapped) {
            this.hud.clearHeldSlot();
            this.sound.playClick(true);
            this.syncArmorEquipment();
          }
        } else {
          // Unequip armor piece into first open inventory slot
          const worn = this.inventory.getArmorSlot(slotIdx);
          if (worn.blockId !== BlockId.AIR && worn.count > 0) {
            const added = this.inventory.addItem(worn.blockId, 1);
            if (added > 0) {
              this.inventory.setArmorSlot(slotIdx, { blockId: BlockId.AIR, count: 0 });
              this.sound.playClick(false);
              this.syncArmorEquipment();
            } else {
              this.hud.showToast('背包已满，无法卸下护甲', 'info', 1400);
            }
          }
        }
      },
    });
    this.hud.setCrosshairVisible(false);

    this.mobileControls = new MobileControls(this.roots.hudRoot, {
      input: this.input,
      mode: this.mobileControlsMode,
      onToggleInventory: () => this.toggleInventoryModal(),
      onToggleMenu: () => this.togglePauseMenu(),
      onCycleCamera: () => {
        this.cycleCameraMode();
      },
      onDropItem: () => {
        this.dropHeldItem(false);
      },
      onActiveChange: (active) => {
        if (active && this.input.isPointerLocked()) {
          this.suppressPauseOnUnlock = true;
          this.input.exitPointerLock();
        }
      },
    });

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

    // Sync armor & survival UI initial state
    this.syncArmorEquipment();
    this.unsubInventory = this.inventory.subscribe(() => {
      this.syncArmorEquipment();
    });
    this.hud.updateSurvivalVitals(
      this.survivalVitals.getHUDState(),
      this.inventory.getArmorStats().defense,
      this.gameMode,
    );
    this.hud.updateStatusEffects(this.statusEffects.getActiveEffects());
    if (this.survivalVitals.isDead) {
      this.hud.showDeathScreen(
        this.survivalVitals.lastDeathMessage || '你死了',
        () => this.respawnPlayer(),
        () => this.returnToMainMenuFromDeath(),
      );
    }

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
    this.chunkManager.prepareFrame(this.renderer.camera);
    this.renderer.render();
    this.rafId = requestAnimationFrame(this.loop);
  }

  // =========================================================================
  // Diagnostics, Public Subsystem Accessors & Verification Handles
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

  public getWorldTick(): number {
    return this.worldTick;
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

  /** Exposes the live CavesSystem instance. */
  public getCavesSystem(): CavesSystem {
    return this.cavesSystem;
  }

  /** Exposes the live FluidAndWorkstationSystem instance. */
  public getFluidSystem(): FluidAndWorkstationSystem {
    return this.fluidSystem;
  }

  /** Exposes the live EntityManager (Axolotls) instance. */
  public getEntityManager(): EntityManager {
    return this.entityManager;
  }

  /** Exposes the live ItemEntityManager (3D dropped items) instance. */
  public getItemEntityManager(): ItemEntityManager {
    return this.itemEntityManager;
  }

  /** Exposes the live ProjectileManager (Arrows/Snowballs/TNT/Stalactites) instance. */
  public getProjectileManager(): ProjectileManager {
    return this.projectileManager;
  }

  /** Exposes the live SurvivalVitals instance. */
  public getSurvivalVitals(): SurvivalVitals {
    return this.survivalVitals;
  }

  /** Exposes the live StatusEffectManager instance. */
  public getStatusEffects(): StatusEffectManager {
    return this.statusEffects;
  }

  /** Exposes the live FirstPersonViewmodel instance. */
  public getViewmodel(): FirstPersonViewmodel {
    return this.viewmodel;
  }

  /** Exposes the live 3rd-person PlayerAvatar instance. */
  public getPlayerAvatar(): PlayerAvatar {
    return this.playerAvatar;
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

  /** Applies a status effect directly (testing/debug & gameplay helper). */
  public applyStatusEffect(
    id: StatusEffectId,
    durationTicks = 600,
    amplifier = 0,
  ): boolean {
    const applied = this.statusEffects.addEffect(id, durationTicks, amplifier);
    this.hud?.updateStatusEffects(this.statusEffects.getActiveEffects());
    return applied;
  }

  /** Inflicts damage directly onto the player (honors armor/resistance/creative/i-frames). */
  public damagePlayer(amount: number, source: DamageSource = 'fall'): number {
    const mods = this.statusEffects.getModifiers(this.player.inWater);
    const armor = this.inventory.getArmorStats();
    return this.survivalVitals.applyDamage(amount, source, {
      gameMode: this.gameMode,
      armorDefense: armor.defense,
      armorToughness: armor.toughness,
      resistanceMult: mods.damageTakenMult,
      fireImmune: mods.fireImmune,
      helmetWorn: armor.hasHelmet,
      playerPosY: this.player.posY,
    });
  }

  /** Adds `count` of `blockId` to player inventory (testing/debug helper). */
  public giveItem(blockId: BlockId | number, count = 1): number {
    return this.inventory.addItem(blockId as BlockId, count);
  }

  /** Sets camera perspective mode (`'first' | 'third_back' | 'third_front'`). */
  public setCameraMode(mode: CameraMode): CameraMode {
    this.player.setCameraMode(mode);
    this.hud?.setCameraMode(mode);
    if (mode !== 'first' && this.spyglassActive) {
      this.setSpyglassActive(false);
    }
    this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);
    return mode;
  }

  /** Cycles camera perspective (`first -> third_back -> third_front -> first`, bound to F5). */
  public cycleCameraMode(): CameraMode {
    const mode = this.player.cycleCameraMode();
    this.hud?.setCameraMode(mode);
    if (mode !== 'first' && this.spyglassActive) {
      this.setSpyglassActive(false);
    }
    const labels: Record<CameraMode, string> = {
      first: '第一人称视角',
      third_back: '第三人称（背面）',
      third_front: '第三人称（正面）',
    };
    this.hud?.showToast(`视角切换：${labels[mode]}`, 'info', 1200);
    return mode;
  }

  /** Teleports the player cleanly and syncs camera & chunk streaming. */
  public teleportPlayer(x: number, y: number, z: number): void {
    this.player.setPosition([x, y, z]);
    this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);
    this.chunkManager.update(x, z);
  }

  /** Drops 1 item (`Q`) or full selected stack (`Ctrl+Q`) as a 3D `ItemEntity`. */
  public dropHeldItem(fullStack = false): boolean {
    if (this.survivalVitals.isDead) return false;
    const slot = this.inventory.getSelectedSlot();
    if (slot.blockId === BlockId.AIR || slot.count <= 0) return false;

    const dropCount = fullStack ? slot.count : 1;
    const removed = this.inventory.consumeFromSelected(dropCount);
    if (!removed) return false;

    const eye = this.player.getEyePosition();
    const look = this.player.getLookDirection();
    this.itemEntityManager.spawnPlayerDrop(removed.blockId, removed.count, eye, look);
    this.triggerHandSwing();
    this.sound.playClick(false);
    return true;
  }

  /** Respawns the player after death at their Bed respawn point (if intact) or safe world spawn. */
  public respawnPlayer(): void {
    if (this.respawnPending || this.resettingWorld || this.disposed) return;
    this.sound.unlock();

    const savedRespawn = this.survivalVitals.getRespawnPos();
    const anchor = savedRespawn?.bedPos ?? savedRespawn?.pos;
    if (anchor && !this.ensureRespawnChunk(anchor)) return;

    let targetPos = savedRespawn?.pos;
    if (savedRespawn?.bedPos) {
      const [bx, by, bz] = savedRespawn.bedPos;
      if (this.chunkManager.getBlock(bx, by, bz) !== BlockId.RED_BED) {
        this.survivalVitals.setRespawnPos(null);
        targetPos = undefined;
        this.hud.showToast('床已被破坏，已返回初始重生点', 'info', 2000);
      }
    }

    if (!targetPos) {
      const spawn = getSpawnPoint(this.seed);
      if (!this.ensureRespawnChunk(spawn)) return;
      const safeY = this.resolveSafeSpawnY(spawn[0], spawn[1], spawn[2]);
      targetPos = [spawn[0], safeY, spawn[2]];
    }

    this.hud.hideDeathScreen();
    this.survivalVitals.respawn();
    this.statusEffects.clearAll();
    this.bowDrawing = false;
    this.bowDrawSec = 0;
    this.player.setPosition(targetPos);
    this.player.setRotation(0, -0.18);
    this.player.setModifiers({ isDead: false, hurtTilt: 0 });
    this.playerAvatar?.setHurtFlash(0);
    this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);
    this.syncArmorEquipment();

    this.hud.updateSurvivalVitals(
      this.survivalVitals.getHUDState(),
      this.inventory.getArmorStats().defense,
      this.gameMode,
    );
    this.hud.updateStatusEffects([]);

    if (!this.menuOverlay.isVisible() && !this.mobileControls.isActive()) {
      this.input.requestPointerLock();
    }
  }

  // An unloaded bed reads as air. Resume the same checks once its terrain is available.
  private ensureRespawnChunk([x, , z]: Vec3): boolean {
    const cx = worldToChunkCoord(x);
    const cz = worldToChunkCoord(z);
    if (this.chunkManager.isChunkLoaded(cx, cz)) return true;

    this.respawnPending = true;
    const loading = this.chunkManager.ensureSpawnChunksLoaded(x, z).catch((err) => {
      console.warn('[WebCraft] Failed to load respawn area:', err);
    });
    void loading.then(() => {
      this.respawnPending = false;
      if (this.disposed || this.resettingWorld) return;
      if (this.chunkManager.isChunkLoaded(cx, cz)) {
        this.respawnPlayer();
        return;
      }
      this.hud.showDeathScreen(
        '重生点加载失败，请重试',
        () => this.respawnPlayer(),
        () => this.returnToMainMenuFromDeath(),
      );
    });
    return false;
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

  /** Sets anti-sink Snow Boots equipment state directly (safely synced with armor slot 3, #49-6). */
  public setWearingSnowBoots(wearing: boolean): void {
    const curBoots = this.inventory.getArmorSlot(3);
    if (wearing) {
      if (curBoots.blockId !== BlockId.LEATHER_BOOTS) {
        // Prefer swapping directly with Leather Boots already in inventory (preserves any worn boots!)
        let swapped = false;
        const slots = this.inventory.getSlots();
        for (let i = 0; i < slots.length; i++) {
          if (slots[i].blockId === BlockId.LEATHER_BOOTS && slots[i].count > 0) {
            swapped = this.inventory.swapArmorWithSlot(3, i);
            break;
          }
        }
        if (!swapped) {
          // Non-inventory equip (Creative/API): NEVER overwrite existing non-Leather boots!
          if (curBoots.blockId !== BlockId.AIR && curBoots.count > 0) {
            if (!this.inventory.canAccept(curBoots.blockId, 1)) {
              this.hud?.showToast('背包已满，无法替换当前装备的靴子', 'info', 1600);
              return;
            }
            this.inventory.addItem(curBoots.blockId, 1);
          }
          this.inventory.setArmorSlot(3, { blockId: BlockId.LEATHER_BOOTS, count: 1 });
        }
      }
    } else if (curBoots.blockId === BlockId.LEATHER_BOOTS && curBoots.count > 0) {
      // NEVER delete Leather Boots if inventory is full!
      if (!this.inventory.canAccept(BlockId.LEATHER_BOOTS, 1)) {
        this.hud?.showToast('背包已满，无法脱下防陷雪靴', 'info', 1600);
        return;
      }
      const added = this.inventory.addItem(BlockId.LEATHER_BOOTS, 1);
      if (added <= 0) {
        this.hud?.showToast('背包已满，无法脱下防陷雪靴', 'info', 1600);
        return;
      }
      this.inventory.setArmorSlot(3, { blockId: BlockId.AIR, count: 0 });
    }
    this.syncArmorEquipment();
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
    this.unsubInventory?.();
    this.input.dispose();
    this.sound.dispose();

    if (this.initialized) {
      this.mobileControls.dispose();
      this.hud.dispose();
      this.debugOverlay.dispose();
      this.menuOverlay.dispose();
      this.entityManager.dispose();
      this.itemEntityManager.dispose();
      this.projectileManager.dispose();
      this.viewmodel.dispose();
      this.playerAvatar.dispose();
      this.heldItemFactory.dispose();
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

    const isDead = this.survivalVitals.isDead;
    const isPaused = this.menuOverlay.isVisible() || this.resettingWorld || this.respawnPending;
    const modalOpen = this.hud.isInventoryOpen() || this.hud.isContainerOpen();
    this.mobileControls.setGameplayOverlayVisible(!isPaused && !modalOpen && !isDead);

    // 1. Fixed 20 TPS simulation clock
    this.advanceSimulation(rawFrameMs, isPaused);

    // 2. Intercept direct right-click on a targeted Axolotl (petting -> Regeneration I!)
    this.targetedAxolotl = null;
    if (!isPaused && !modalOpen && !isDead && this.input.isGameplayActive() && !this.spyglassActive) {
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
            this.statusEffects.addEffect('regeneration', 100, 0);
            this.statusEffects.removeEffect('mining_fatigue');
            this.hud.showToast('美西螈开心地摇了摇鳃羽！（生命恢复 I）', 'success', 1600);
          }
        }
      }
    }

    // 3. Synchronize Status Effects, Armor & Vitals modifiers into PlayerController
    const effectMods = this.statusEffects.getModifiers(this.player.inWater);
    const armorStats = this.inventory.getArmorStats();
    const heldId = this.inventory.getSelectedSlot().blockId as BlockId;

    // Cancel eating/bow cleanly if player released RMB, switched item, opened modal, or died
    if (
      isPaused ||
      modalOpen ||
      isDead ||
      !this.input.rightDown ||
      this.survivalVitals.getActiveUseSpec()?.itemId !== heldId
    ) {
      this.survivalVitals.cancelUseFood();
    }

    if (this.bowDrawing) {
      if (isPaused || modalOpen || isDead || heldId !== BlockId.BOW) {
        this.bowDrawing = false;
        this.bowDrawSec = 0;
      } else if (this.input.rightDown) {
        this.bowDrawSec = Math.min(1.2, this.bowDrawSec + dt);
      } else {
        // Released Bow -> shoot Arrow!
        this.firePlayerArrow(Math.min(1, this.bowDrawSec / 0.9));
        this.bowDrawing = false;
        this.bowDrawSec = 0;
      }
    }

    this.player.setModifiers({
      speedMult: effectMods.speedMult,
      jumpBonusBlocks: effectMods.jumpBonusBlocks,
      miningSpeedMult: effectMods.miningSpeedMult,
      slowFalling: effectMods.slowFalling,
      dolphinsGrace: this.statusEffects.hasEffect('dolphins_grace'),
      usingItem: this.survivalVitals.isUsingFood() || this.bowDrawing,
      canSprint: this.survivalVitals.canSprint() && effectMods.blindness <= 0,
      isDead,
      hurtTilt: this.survivalVitals.hurtTilt,
      preventsFreeze: armorStats.preventsFreeze,
    });

    // 4. Player physics, visuals, entity interpolation & camera placement
    if (!isPaused) {
      this.survivalVitals.updateVisuals(dt);
      this.player.update(dt, this.input, this.inventory, this.playerWorldAccess);
      this.elapsedVisualSec += dt;
      this.entityManager.updateVisuals(dt, this.elapsedVisualSec, this.chunkManager);
      this.itemEntityManager.updateVisuals(
        dt,
        this.elapsedVisualSec,
        this.chunkManager,
        this.lastDayFactor,
      );
      this.updateAmbientFootstepAudio(dt);
    }
    this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);

    // Ensure Spyglass zoom/overlay closes when paused, in modal, dead, or in 3rd-person
    const spyglassZoom = !isPaused && !modalOpen && !isDead && this.player.isSpyglassZoomActive();
    this.setSpyglassActive(spyglassZoom);

    // Smooth optical FOV zoom for Spyglass (72° <-> 16°)
    const targetFov = spyglassZoom ? SPYGLASS_FOV : BASE_FOV;
    if (Math.abs(this.currentFov - targetFov) > 0.04) {
      const zoomAlpha = 1 - Math.exp(-SPYGLASS_ZOOM_RATE * dt);
      this.currentFov += (targetFov - this.currentFov) * zoomAlpha;
      if (Math.abs(this.currentFov - targetFov) <= 0.04) {
        this.currentFov = targetFov;
      }
      this.renderer.setFov(this.currentFov);
    }

    // 5. Spiral chunk streaming, unloading & scanning for Redstone/Fluid workstations
    if (!this.resettingWorld && !this.respawnPending) {
      this.chunkManager.update(this.player.posX, this.player.posZ);
      this.syncLoadedChunksWithSystems();
    }

    // 6. Atmosphere (Void Fog, Blindness, Camera-in-Block Guard, Storm, Night Vision) & Effects
    this.voxelMaterials.setNightVision(effectMods.nightVision);
    const weatherState = this.weatherSystem.getState();
    const atm = this.effects.updateWorldTime(
      this.worldTime,
      this.renderDistance,
      this.voxelMaterials,
      weatherState.stormIntensity,
      {
        cameraY: this.renderer.camera.position.y,
        eyesInOpaqueBlock: this.player.eyesInOpaqueBlock || this.player.cameraInOpaqueBlock,
        eyesInPowderSnow: this.getPlayerEyesInPowderSnow(),
        blindness: effectMods.blindness,
      },
    );
    this.lastDayFactor = atm.dayFactor;

    const activeTarget =
      !isPaused && !modalOpen && !isDead && !this.spyglassActive ? this.player.targetHit : null;
    this.effects.setTargetBlock(activeTarget ? activeTarget.blockPos : null);
    this.effects.setMiningProgress(
      !isPaused && !modalOpen && !isDead ? this.player.miningTarget : null,
      !isPaused && !modalOpen && !isDead ? this.player.miningProgress : 0,
    );
    this.effects.update(dt, this.renderer.camera.position);

    // 7. First-Person Viewmodel & Third-Person Articulated Player Avatar
    const eyePos = this.player.getEyePosition();
    const ex = Math.floor(eyePos[0]);
    const ey = Math.max(MIN_Y, Math.min(MAX_Y, Math.floor(eyePos[1])));
    const ez = Math.floor(eyePos[2]);
    const eyeSkyLight = this.chunkManager.getSkyLight(ex, ey, ez);
    const eyeBlockLight = this.chunkManager.getBlockLight(ex, ey, ez);
    const lookDelta = this.player.consumeLookDelta();

    let useAction: ViewmodelUseAction = 'none';
    let useProgress = 0;
    const activeFood = this.survivalVitals.getActiveUseSpec();
    if (activeFood) {
      useAction = activeFood.isDrink ? 'drink' : 'eat';
      useProgress = this.survivalVitals.getUseProgress();
    } else if (this.bowDrawing) {
      useAction = 'bow';
      useProgress = Math.min(1, this.bowDrawSec / 0.9);
    } else if (this.player.isSpyglassActive) {
      useAction = 'spyglass';
      useProgress = 1;
    }

    const camMode = this.player.getCameraMode();
    this.viewmodel.setUseState(useAction, useProgress);
    this.viewmodel.update({
      dt,
      cameraMode: camMode,
      heldItemId: heldId,
      selectedSlotIndex: this.inventory.selectedHotbarIndex,
      horizSpeed: this.player.horizSpeed,
      grounded: this.player.grounded,
      isFlying: this.player.isFlying,
      isSprinting: this.player.isSprinting,
      isSneaking: this.player.isSneaking,
      isMining: !isPaused && !modalOpen && !isDead && this.player.miningProgress > 0,
      currentFov: this.currentFov,
      spyglassActive: this.player.isSpyglassActive,
      lookDeltaYaw: lookDelta.dYaw,
      lookDeltaPitch: lookDelta.dPitch,
      skyLight: eyeSkyLight,
      blockLight: eyeBlockLight,
      dayFactor: atm.dayFactor,
      nightVision: effectMods.nightVision,
    });
    this.renderer.setOverlayVisible(this.viewmodel.isVisible() && !isDead);

    this.playerAvatar.update({
      dt,
      cameraMode: camMode,
      posX: this.player.posX,
      posY: this.player.posY,
      posZ: this.player.posZ,
      velX: this.player.velX,
      velY: this.player.velY,
      velZ: this.player.velZ,
      yaw: this.player.yaw,
      pitch: this.player.pitch,
      grounded: this.player.grounded,
      isFlying: this.player.isFlying,
      isSneaking: this.player.isSneaking,
      isSprinting: this.player.isSprinting,
      inWater: this.player.inWater,
      isMining: !isPaused && !modalOpen && !isDead && this.player.miningProgress > 0,
      heldItemId: heldId,
      spyglassActive: this.player.isSpyglassActive,
      useAction,
      useProgress,
      invisible: effectMods.invisible,
      skyLight: eyeSkyLight,
      blockLight: eyeBlockLight,
      dayFactor: atm.dayFactor,
      nightVision: effectMods.nightVision,
    });

    // 8. Synchronize HUD state, Survival Vitals bars, Status Effects, Overlays & Contextual Hints
    this.syncF3HudState();
    const targetInfo = this.buildTargetBlockInfo();
    const vitalsHud = this.survivalVitals.getHUDState();
    this.hud.updateSurvivalVitals(vitalsHud, armorStats.defense, this.gameMode, {
      hasPoison: effectMods.hasPoison,
      hasWither: effectMods.hasWither,
      hasHunger: effectMods.hasHunger,
      underwater: this.player.eyesInWater,
      nausea: effectMods.nausea,
      suffocating: this.player.eyesInOpaqueBlock && this.gameMode === 'survival',
    });
    this.hud.updateStatusEffects(this.statusEffects.getActiveEffects());
    this.hud.setMiningProgress(
      !isPaused && !modalOpen && !isDead ? this.player.miningProgress : 0,
      activeTarget !== null,
    );
    this.hud.setPlayerFlags({
      flying: this.player.isFlying,
      sneaking: this.player.isSneaking,
      underwater: this.player.cameraInWater,
      onFire: this.survivalVitals.fireTicks > 0 && this.gameMode === 'survival',
      nausea: effectMods.nausea,
      suffocating: this.player.eyesInOpaqueBlock && this.gameMode === 'survival',
      cameraMode: camMode,
    });
    const combinedFreeze =
      this.gameMode === 'survival'
        ? Math.max(this.player.freezeProgress, vitalsHud.freezeProgress)
        : this.player.freezeProgress;
    this.hud.setFreezeProgress(combinedFreeze);

    const crosshairVisible =
      this.input.isGameplayActive() &&
      !isPaused &&
      !modalOpen &&
      !isDead &&
      !this.spyglassActive &&
      camMode !== 'third_front';
    this.hud.setCrosshairVisible(crosshairVisible);

    let activeHint: string | null = null;
    if (crosshairVisible) {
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

    // 9. Render GPU frame (Pass 1 World + Pass 2 Overlay Viewmodel)
    this.chunkManager.prepareFrame(this.renderer.camera);
    this.renderer.render();

    // 10. Update F3 DebugOverlay telemetry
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
        worldTick: this.worldTick,
        redstoneTick: this.getGameTick(),
        worldTime: this.worldTime,
        isFlying: this.player.isFlying,
        isSneaking: this.player.isSneaking,
        grounded: this.player.grounded,
        inWater: this.player.inWater,
        inPowderSnow: this.player.inPowderSnow,
        onCaveVine: this.player.onCaveVine,
        wearingSnowBoots: this.player.wearingSnowBoots,
        freezeProgress: combinedFreeze,
        entityCount: this.entityManager.getCount(),
        cameraMode: camMode,
        health: vitalsHud.health,
        maxHealth: vitalsHud.maxHealth,
        food: vitalsHud.foodLevel,
        air: vitalsHud.air,
        armor: armorStats.defense,
        activeEffectsCount: this.statusEffects.getCount(),
        itemEntityCount: this.itemEntityManager.getCount(),
        projectileCount: this.projectileManager.getCount(),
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
   * Executes one 50ms fixed simulation slot (20 Hz).
   */
  private restoreClocks(meta?: WorldSaveMeta | null): void {
    this.tickScheduler.deserialize(meta?.scheduledTicks ?? [], meta?.gameTick ?? 0);
    const tick = meta?.worldTick;
    this.worldTick = tick !== undefined && Number.isSafeInteger(tick) && tick >= 0
      ? tick : this.getGameTick();
    this.worldTime = meta && Number.isFinite(meta.worldTime)
      ? ((Math.floor(meta.worldTime) % DAY_LENGTH_TICKS) + DAY_LENGTH_TICKS) % DAY_LENGTH_TICKS
      : INITIAL_WORLD_TIME;
    this.tickAccumulatorMs = 0;
    this.daylightSyncCounter = 0;
    this.sculkStepDistAccum = 0;
    this.sculkStepTickCooldown = 0;
  }

  private advanceSimulation(elapsedMs: number, paused: boolean): void {
    if (paused) return;
    this.tickAccumulatorMs = Math.min(MAX_ACCUMULATOR_MS, this.tickAccumulatorMs + elapsedMs);
    while (this.tickAccumulatorMs >= TICK_MS) {
      this.stepSimulationSlot();
      this.tickAccumulatorMs -= TICK_MS;
    }
  }

  private stepSimulationSlot(): void {
    this.worldTick++;
    this.worldTime = (this.worldTime + 1) % DAY_LENGTH_TICKS;
    const playerPos = this.player.getPosition();
    const isStorming = this.weatherSystem.getWeather() === 'thunderstorm';

    // 1. Redstone presence (Pressure Plates, Detector Rails, Tripwires, Redstone Ore) & tick
    this.redstoneEngine.updatePlayerPresence(playerPos, (a, b, c, d, e, f) =>
      this.itemEntityManager.countEntitiesInBox(a, b, c, d, e, f),
    );

    this.daylightSyncCounter++;
    if (this.daylightSyncCounter >= 20) {
      this.daylightSyncCounter = 0;
      this.redstoneEngine.updateDaylightDetectors(this.worldTime, isStorming);
    }

    if (!this.redstoneEngine.paused) {
      this.redstoneEngine.tick();
    }

    const currentTick = this.worldTick;

    // 2. World systems: Copper, Weather, Caves, Fluids/Workstations/Farming
    this.copperSystem.tick(currentTick, playerPos);
    this.weatherSystem.tick(currentTick, playerPos, this.chunkManager);
    this.cavesSystem.tick(playerPos);
    this.fluidSystem.tick(currentTick, playerPos, { isRaining: isStorming });

    // 3. Entities: Axolotls, 3D ItemEntities (physics + merging + magnetic pickup), Projectiles
    const dtTick = TICK_MS / 1000;
    this.entityManager.tick(dtTick, playerPos, this.chunkManager);
    this.itemEntityManager.tick(dtTick, this.chunkManager, {
      pos: playerPos,
      isDead: this.survivalVitals.isDead,
      inventory: this.inventory,
      onPickup: () => {
        this.sound.playItemPickup();
      },
      onBurned: (pos) => {
        this.sound.playFizz();
        this.effects.spawnSmoke(pos[0], pos[1], pos[2], 5);
      },
    });
    this.projectileManager.tick(
      dtTick,
      this.chunkManager,
      { pos: playerPos, isDead: this.survivalVitals.isDead },
      this.entityManager.getAll(),
    );

    // 4. Status Effects & Survival Vitals (20 TPS)
    const mods = this.statusEffects.getModifiers(this.player.inWater);
    const armor = this.inventory.getArmorStats();
    const movedDist = this.player.consumeMovedHorizDist();
    const jumped = this.player.consumeJumped();
    if (jumped && this.gameMode === 'survival' && !this.survivalVitals.isDead) {
      this.survivalVitals.addExhaustion(this.player.isSprinting ? 0.2 : 0.05);
    }

    // Sculk Sensor footstep vibration emission (~10t / 1.8m walked, dampened by Wool or Sneaking, #48-3)
    if (this.sculkStepTickCooldown > 0) {
      this.sculkStepTickCooldown--;
    }
    if (
      !this.survivalVitals.isDead &&
      this.player.grounded &&
      !this.player.isSneaking &&
      !this.player.isFlying &&
      movedDist > 0
    ) {
      this.sculkStepDistAccum += movedDist;
      if (this.sculkStepDistAccum >= 1.8 && this.sculkStepTickCooldown <= 0) {
        this.sculkStepDistAccum = 0;
        this.sculkStepTickCooldown = 10;
        const stepX = Math.floor(playerPos[0]);
        const stepY = Math.floor(playerPos[1]);
        const stepZ = Math.floor(playerPos[2]);
        const belowId = this.chunkManager.getBlock(
          stepX,
          Math.max(MIN_Y, Math.floor(playerPos[1] - 0.15)),
          stepZ,
        );
        const onWool =
          belowId >= BlockId.WHITE_WOOL && belowId <= BlockId.BLACK_WOOL;
        if (!onWool) {
          this.redstoneEngine.emitVibration(stepX, stepY, stepZ, 1);
        }
      }
    } else if (!this.player.grounded || this.player.isSneaking) {
      this.sculkStepDistAccum = 0;
    }

    const px = Math.floor(playerPos[0]);
    const py = Math.max(MIN_Y, Math.min(MAX_Y, Math.floor(playerPos[1] + 1.0)));
    const pz = Math.floor(playerPos[2]);
    const exposedToSky = this.chunkManager.getSkyLight(px, py, pz) >= 15;

    this.statusEffects.tick(this.player.inWater);
    this.survivalVitals.tick({
      gameMode: this.gameMode,
      playerPosY: this.player.posY,
      eyesInWater: this.player.eyesInWater,
      inWater: this.player.inWater,
      inPowderSnow: this.player.inPowderSnow,
      inLava: this.player.inLava,
      inFire: this.player.inFire,
      onCampfire: this.player.onCampfire,
      onMagma: this.player.onMagmaBlock,
      inCactus: this.player.touchingCactus,
      eyesInOpaqueBlock: this.player.eyesInOpaqueBlock,
      isSneaking: this.player.isSneaking,
      isRaining: isStorming,
      isExposedToSky: exposedToSky,
      armorDefense: armor.defense,
      armorToughness: armor.toughness,
      preventsFreeze: armor.preventsFreeze,
      helmetWorn: armor.hasHelmet,
      waterBreathing: mods.waterBreathing,
      fireImmune: mods.fireImmune,
      resistanceMult: mods.damageTakenMult,
      horizontalDistMoved: movedDist,
      isSprinting: this.player.isSprinting,
    });

    if (this.survivalVitals.isUsingFood()) {
      this.survivalVitals.tickUseFood();
    }
  }

  // =========================================================================
  // Internal Action & Lifecycle Helpers
  // =========================================================================

  private triggerHandSwing(): void {
    this.viewmodel?.triggerSwing();
    this.playerAvatar?.triggerSwing();
  }

  private syncArmorEquipment(): void {
    const armorSlots = this.inventory.getArmorSlots();
    const stats = this.inventory.getArmorStats();
    this.wearingSnowBoots = stats.hasLeatherBoots;
    this.player?.setWearingSnowBoots(stats.hasLeatherBoots);
    this.hud?.setWearingSnowBoots(stats.hasLeatherBoots);
    this.hud?.updateArmorSlots(armorSlots);
    this.menuOverlay?.setWearingSnowBoots(stats.hasLeatherBoots);
    this.playerAvatar?.setArmorSlots(armorSlots);
    this.playerAvatar?.setWearingSnowBoots(stats.hasLeatherBoots);
  }

  private buildFoodUseSpec(itemId: BlockId): FoodUseSpec | null {
    const props = getFoodProps(itemId);
    if (!props) return null;
    return {
      itemId,
      nutrition: props.nutrition,
      saturationMod: props.saturationMod,
      alwaysEdible: props.alwaysEdible,
      isDrink: props.isDrink,
      clearsEffects: itemId === BlockId.MILK_BUCKET,
      returnItem: props.returnItem,
      colorHex: this.atlas.blockColors.get(itemId) ?? 0xd89c52,
      effects: props.effects,
    };
  }

  private firePlayerArrow(charge: number): void {
    if (this.gameMode === 'survival') {
      if (!this.inventory.consumeIngredients([{ blockId: BlockId.ARROW, count: 1 }])) return;
    }
    const clamped = Math.max(0.15, Math.min(1.0, charge));
    const speed = 12 + clamped * 26;
    const power = 0.5 + clamped * 1.0;
    const eye = this.player.getEyePosition();
    const look = this.player.getLookDirection();
    this.projectileManager.spawnArrow(
      [eye[0] + look[0] * 0.55, eye[1] - 0.1 + look[1] * 0.55, eye[2] + look[2] * 0.55],
      [look[0] * speed, look[1] * speed + 1.2, look[2] * speed],
      power,
      true,
    );
    this.sound.playBowShoot();
    this.triggerHandSwing();
  }

  private handlePlayerDeath(_source: DamageSource, deathMessage: string): void {
    if (this.spyglassActive) {
      this.setSpyglassActive(false);
    }
    this.bowDrawing = false;
    this.bowDrawSec = 0;

    if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
    }
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    }
    if (this.input.isPointerLocked()) {
      this.suppressPauseOnUnlock = true;
      this.input.exitPointerLock();
    }
    this.mobileControls.setGameplayOverlayVisible(false);

    // Drop all 36 inventory + 4 armor slots as scattered 3D ItemEntities
    const dropped = this.inventory.drainAllSlotsAndArmor();
    if (dropped.length > 0) {
      this.itemEntityManager.spawnDeathDrops(dropped, this.player.getPosition());
    }
    this.syncArmorEquipment();

    this.statusEffects.clearAll();
    this.sound.playDeath();
    this.hud.showDeathScreen(
      deathMessage,
      () => this.respawnPlayer(),
      () => this.returnToMainMenuFromDeath(),
    );
  }

  private returnToMainMenuFromDeath(): void {
    this.hud.hideDeathScreen();
    this.menuOverlay.show(true);
  }

  private applyWorkstationInteractionResult(
    res: WorkstationInteractionResult,
    dropPos: Vec3,
  ): boolean {
    if (!res.handled) return false;
    const extRes = res as WorkstationInteractionResult & {
      consumedItem?: boolean;
      message?: string;
    };
    const consumeCount = res.consumeHeldCount ?? (extRes.consumedItem ? 1 : 0);

    if (res.replaceHeldItem !== undefined) {
      const idx = this.inventory.selectedHotbarIndex;
      const cur = this.inventory.getSlot(idx);
      if (this.gameMode === 'survival') {
        if (cur.count <= 1) {
          this.inventory.setSlot(idx, res.replaceHeldItem, 1);
        } else {
          this.inventory.consumeSelected(1);
          const added = this.inventory.addItem(res.replaceHeldItem, 1);
          if (added <= 0) {
            this.itemEntityManager.spawnBlockDrop(res.replaceHeldItem, 1, dropPos);
          }
        }
      }
    } else if (consumeCount > 0 && this.gameMode === 'survival') {
      this.inventory.consumeSelected(consumeCount);
    }

    if (res.giveItem) {
      const added = this.inventory.addItem(res.giveItem.blockId, res.giveItem.count);
      const leftover = res.giveItem.count - added;
      if (leftover > 0) {
        this.itemEntityManager.spawnBlockDrop(res.giveItem.blockId, leftover, dropPos);
      }
    }
    const toastMsg = res.toast ?? extRes.message;
    if (toastMsg) {
      this.hud.showToast(toastMsg, 'info', 1600);
    }
    return true;
  }

  private handleDispenserOrDropperFire(
    x: number,
    y: number,
    z: number,
    dir6: Dir6,
    kind: 'dispenser' | 'dropper',
    itemId: BlockId,
  ): DispenserFireResult | void {
    const dx = DIR6_DX[dir6];
    const dy = DIR6_DY[dir6];
    const dz = DIR6_DZ[dir6];
    const fx = x + dx;
    const fy = y + dy;
    const fz = z + dz;
    const spawnPos: Vec3 = [x + 0.5 + dx * 0.72, y + 0.5 + dy * 0.72, z + 0.5 + dz * 0.72];

    if (kind === 'dropper') {
      this.itemEntityManager.spawnItem(itemId, 1, spawnPos, [dx * 4.2, dy * 4.2 + 1.2, dz * 4.2], 10);
      this.sound.playClick(false);
      return;
    }

    // Dispenser specialized actions
    if (itemId === BlockId.ARROW) {
      this.projectileManager.spawnArrow(spawnPos, [dx * 24, dy * 24 + 1.2, dz * 24], 1.0, false);
      this.sound.playBowShoot();
      return;
    }
    if (itemId === BlockId.SNOWBALL) {
      this.projectileManager.spawnSnowball(spawnPos, [dx * 20, dy * 20 + 1.2, dz * 20], false);
      this.sound.playBowShoot();
      return;
    }
    if (itemId === BlockId.TNT) {
      this.projectileManager.spawnPrimedTnt(fx, fy, fz, 80);
      this.sound.playFuse();
      return;
    }
    if (itemId === BlockId.FLINT_AND_STEEL) {
      const frontId = this.chunkManager.getBlock(fx, fy, fz);
      if (frontId === BlockId.TNT) {
        const frontMeta = this.chunkManager.getMeta(fx, fy, fz);
        this.chunkManager.setBlock(fx, fy, fz, BlockId.AIR, 0);
        this.redstoneEngine.onBlockBroken(fx, fy, fz, BlockId.TNT, frontMeta);
        this.projectileManager.spawnPrimedTnt(fx, fy, fz, 80);
        this.sound.playFuse();
      } else if (isCandleBlock(frontId)) {
        this.cavesSystem.tryIgniteCandle(fx, fy, fz);
      } else if (frontId === BlockId.AIR && fy >= MIN_Y && fy <= MAX_Y) {
        this.chunkManager.setBlock(fx, fy, fz, BlockId.FIRE, 0);
        this.fluidSystem.onBlockPlaced(fx, fy, fz, BlockId.FIRE, 0);
        this.redstoneEngine.onBlockPlaced(fx, fy, fz, BlockId.FIRE, 0);
        this.sound.playCandleIgnite();
      }
      return { keepItem: true };
    }
    if (
      itemId === BlockId.BUCKET ||
      itemId === BlockId.WATER_BUCKET ||
      itemId === BlockId.LAVA_BUCKET ||
      itemId === BlockId.POWDER_SNOW_BUCKET
    ) {
      const bRes = this.fluidSystem.interactBucket([fx, fy, fz], [fx, fy, fz], itemId);
      if (bRes.handled) {
        if (bRes.replaceHeldItem !== undefined) {
          return { replacementItemId: bRes.replaceHeldItem };
        }
        if (bRes.giveItem) {
          return { replacementItemId: bRes.giveItem.blockId };
        }
      }
      return { keepItem: true };
    }
    if (itemId === BlockId.BONE_MEAL) {
      const bm = this.fluidSystem.applyBoneMeal(fx, fy, fz);
      if (!bm.applied) return { keepItem: true };
      return;
    }

    // Default Dispenser fallback: eject item entity forward
    this.itemEntityManager.spawnItem(itemId, 1, spawnPos, [dx * 4.8, dy * 4.8 + 1.2, dz * 4.8], 10);
    this.sound.playClick(false);
  }

  /** Plays gentle procedural footsteps on Amethyst crystals and Powder Snow / Snow blocks. */
  private updateAmbientFootstepAudio(dt: number): void {
    if (this.stepSoundCooldown > 0) {
      this.stepSoundCooldown = Math.max(0, this.stepSoundCooldown - dt);
    }
    if (this.player.isFlying || this.survivalVitals.isDead || this.stepSoundCooldown > 0) return;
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

  /** Scans newly streamed-in chunks once so persisted Hoppers, Furnaces & Fluids activate automatically. */
  private syncLoadedChunksWithSystems(): void {
    if (this.chunkManager.loadedChunks === this.scannedChunkKeys.size) {
      return;
    }
    const loaded = this.chunkManager.getAllLoadedChunks();
    for (let i = 0; i < loaded.length; i++) {
      const chunk = loaded[i];
      if (!this.scannedChunkKeys.has(chunk.key)) {
        this.scannedChunkKeys.add(chunk.key);
        this.copperSystem.scanChunk(chunk);
        this.redstoneEngine.scanChunk(chunk);
        this.fluidSystem.scanChunk(chunk);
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
    this.fluidSystem.setGrowthSpeed(speed);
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
      this.worldTick,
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
    const effective = active && this.player.getCameraMode() === 'first' && !this.survivalVitals.isDead;
    if (this.spyglassActive === effective) return;
    this.spyglassActive = effective;
    this.hud.setSpyglassActive(effective);
    this.sound.playSpyglass(effective);
  }

  private handleToggleSnowBootsFromUI(desiredWearing: boolean): void {
    this.sound.unlock();
    if (
      desiredWearing &&
      this.gameMode === 'survival' &&
      !this.inventory.hasItem(BlockId.LEATHER_BOOTS) &&
      this.inventory.getArmorSlot(3).blockId !== BlockId.LEATHER_BOOTS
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
    if (this.survivalVitals.isDead) {
      this.hud.showDeathScreen(
        this.survivalVitals.lastDeathMessage || '你死了',
        () => this.respawnPlayer(),
        () => this.returnToMainMenuFromDeath(),
      );
      return;
    }
    if (!this.mobileControls.isActive()) {
      this.input.requestPointerLock();
    }
  }

  private toggleInventoryModal(): void {
    if (this.menuOverlay.isVisible() || this.survivalVitals.isDead) return;
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    } else if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
    } else {
      if (this.input.isPointerLocked()) {
        this.suppressPauseOnUnlock = true;
        this.input.exitPointerLock();
      }
      this.openHudInventory(undefined, false);
    }
  }

  private togglePauseMenu(): void {
    if (this.survivalVitals.isDead) return;
    if (this.hud.isContainerOpen()) {
      this.hud.closeContainer();
    } else if (this.hud.isInventoryOpen()) {
      this.hud.closeInventory();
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
      {
        cameraY: this.renderer.camera.position.y,
        eyesInOpaqueBlock: this.player.eyesInOpaqueBlock || this.player.cameraInOpaqueBlock,
        eyesInPowderSnow: this.getPlayerEyesInPowderSnow(),
        blindness: this.statusEffects.getModifiers(this.player.inWater).blindness,
      },
    );
  }

  private applyGameMode(mode: GameMode): void {
    this.gameMode = mode;
    this.player.setGameMode(mode);
    this.hud.setGameMode(mode);
    this.menuOverlay.setGameMode(mode);
    if (mode === 'creative' && this.survivalVitals.isDead) {
      this.respawnPlayer();
    }
    this.hud.showToast(mode === 'creative' ? '已切换至创造模式' : '已切换至生存模式', 'info', 1800);
  }

  private readonly handleCanvasClick = (): void => {
    this.sound.unlock();
    if (
      this.menuOverlay.isVisible() ||
      this.hud.isInventoryOpen() ||
      this.hud.isContainerOpen() ||
      this.survivalVitals.isDead ||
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
    if (
      this.survivalVitals.isDead ||
      this.hud.isInventoryOpen() ||
      this.hud.isContainerOpen() ||
      this.mobileControls.isActive()
    ) {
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
      this.syncF3HudState();
      return;
    }

    // Bug #5: F5 camera perspective cycle (never refreshes browser)
    if (code === 'F5') {
      e.preventDefault();
      if (
        !this.menuOverlay.isVisible() &&
        !this.hud.isInventoryOpen() &&
        !this.hud.isContainerOpen() &&
        !this.survivalVitals.isDead
      ) {
        this.cycleCameraMode();
      }
      return;
    }

    // Bug #3: Q / Ctrl+Q drop 1 / full stack as 3D ItemEntity
    if (code === 'KeyQ') {
      if (
        this.menuOverlay.isVisible() ||
        this.hud.isInventoryOpen() ||
        this.hud.isContainerOpen() ||
        this.survivalVitals.isDead
      ) {
        return;
      }
      e.preventDefault();
      this.dropHeldItem(e.ctrlKey || e.metaKey);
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
        this.hud.isContainerOpen() ||
        this.survivalVitals.isDead
      ) {
        return;
      }
      e.preventDefault();
      this.triggerLightning();
      return;
    }

    if (code === 'KeyE') {
      if (this.menuOverlay.isVisible() || this.survivalVitals.isDead) return;
      e.preventDefault();
      this.toggleInventoryModal();
      return;
    }

    if (code === 'Escape') {
      if (this.survivalVitals.isDead) return;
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
      worldTick: this.worldTick,
      energizedRods: this.copperSystem.serializeTimers(),
      fluidTimers: this.fluidSystem.serializeTimers(),
      gameTick: this.tickScheduler.getCurrentTick(),
      hotbarIndex: this.inventory.selectedHotbarIndex,
      inventory: this.inventory.serialize(),
      scheduledTicks: this.tickScheduler.serialize(),
      weather: this.weatherSystem.getWeather(),
      oxidationSpeed: this.copperSystem.getOxidationSpeed(),
      wearingSnowBoots: this.wearingSnowBoots,
      entities: this.entityManager.serialize(),
      mobileControlsMode: this.mobileControlsMode,
      vitals: this.survivalVitals.serialize(),
      armor: this.inventory.serializeArmor(),
      statusEffects: this.statusEffects.serialize(),
      droppedItems: this.itemEntityManager.serialize(),
      respawnPos: this.survivalVitals.serializeRespawnPos(),
    };
  }

  private handleChunkUnload(chunk: Chunk): void {
    this.scannedChunkKeys.delete(chunk.key);
    this.redstoneEngine?.unregisterChunk(chunk.cx, chunk.cz);
    this.fluidSystem?.unregisterChunk(chunk.cx, chunk.cz);

    if (!chunk.dirtySave || !this.saveAvailable || this.resettingWorld) return;
    void this.saveManager.saveChunkData(this.worldId, chunk).catch((err) => {
      console.warn(`[WebCraft] Failed to save unloaded chunk ${chunk.key}:`, err);
      if (!this.disposed) this.hud.showToast('区块保存失败，将在下次保存时重试', 'info', 3000);
    });
  }

  /** Persists world metadata (including vitals, armor, status effects, dropped items & chunks). */
  public async saveWorld(
    reason: 'manual' | 'auto' | 'unload' | 'init' = 'manual',
  ): Promise<number> {
    if (!this.saveAvailable || !this.initialized || this.resettingWorld) return 0;
    if (this.savesInFlight && reason === 'auto') return 0;

    this.savesInFlight++;
    try {
      const meta = this.buildWorldSaveMeta();
      const dirtyChunks = this.chunkManager.getDirtyChunks();
      const savedCount = await this.saveManager.saveDirtyChunks(this.worldId, dirtyChunks, meta);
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
      this.savesInFlight--;
    }
  }

  private async handleManualSave(): Promise<string> {
    if (this.resettingWorld) return '正在重建世界，请稍后存档';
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
      // Leave the current game intact if deletion fails. The world ID is reused.
      if (this.saveAvailable) {
        await this.saveManager.deleteWorld(this.worldId);
      }

      if (this.spyglassActive) {
        this.setSpyglassActive(false);
      }
      if (this.hud.isContainerOpen()) {
        this.hud.closeContainer();
      }
      this.hud.hideDeathScreen();
      this.scannedChunkKeys.clear();
      this.redstoneEngine.reset();
      this.copperSystem.reset();
      this.weatherSystem.reset();
      this.cavesSystem.reset();
      this.fluidSystem.reset();
      this.entityManager.clear();
      this.itemEntityManager.clear();
      this.projectileManager.clear();
      this.survivalVitals.respawn();
      this.survivalVitals.setRespawnPos(null);
      this.statusEffects.clearAll();
      this.bowDrawing = false;
      this.bowDrawSec = 0;
      this.hud.setFreezeProgress(0);
      this.player.setCameraMode('first');
      this.hud.setCameraMode('first');

      this.seed = newSeed;
      this.worldCreatedAt = Date.now();
      this.restoreClocks();
      this.inventory.applyStarterKit();
      this.syncArmorEquipment();

      const spawn = getSpawnPoint(this.seed);
      this.player.setPosition(spawn);
      this.player.setRotation(0, -0.18);

      this.chunkManager.reset(this.seed);
      await this.chunkManager.ensureSpawnChunksLoaded(spawn[0], spawn[2], 1);
      this.syncLoadedChunksWithSystems();

      const safeY = this.resolveSafeSpawnY(spawn[0], spawn[1], spawn[2]);
      this.player.setPosition([spawn[0], safeY, spawn[2]]);
      this.player.applyToCamera(this.renderer.camera, this.playerWorldAccess);

      this.chunkManager.update(this.player.posX, this.player.posZ);
      this.effects.updateWorldTime(
        this.worldTime,
        this.renderDistance,
        this.voxelMaterials,
        this.weatherSystem.getStormIntensity(),
        { cameraY: this.renderer.camera.position.y },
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
   * Opens the Backpack / Crafting modal, passing `{ craftingTable }` cleanly to
   * `HUD.openBackpack` (or `HUD.openInventory` if aliased) for Survival 2×2 vs 3×3 gating (#45-2).
   */
  private openHudInventory(
    tab: 'backpack' | 'crafting' | 'creative' | undefined,
    craftingTable: boolean,
  ): void {
    const hudExt = this.hud as HUD & {
      openBackpack?: (
        t?: 'backpack' | 'crafting' | 'creative',
        opts?: { craftingTable?: boolean },
      ) => void;
      openInventory: (
        t?: 'backpack' | 'crafting' | 'creative',
        opts?: { craftingTable?: boolean },
      ) => void;
    };
    if (typeof hudExt.openBackpack === 'function') {
      hudExt.openBackpack(tab, { craftingTable });
    } else {
      hudExt.openInventory(tab, { craftingTable });
    }
  }

  /** Synchronizes HUD F3 layout offset whenever the F3 DebugOverlay opens or closes (#49-3). */
  private syncF3HudState(): void {
    const hudExt = this.hud as HUD & { setF3Open?: (open: boolean) => void };
    hudExt.setF3Open?.(this.debugOverlay.isVisible());
  }

  /** Reads `PlayerController.eyesInPowderSnow` (with voxel fallback) for white snow fog (#45-9). */
  private getPlayerEyesInPowderSnow(): boolean {
    const p = this.player as PlayerController & { eyesInPowderSnow?: boolean };
    if (typeof p.eyesInPowderSnow === 'boolean') {
      return p.eyesInPowderSnow;
    }
    const eye = this.player.getEyePosition();
    const ey = Math.floor(eye[1]);
    if (ey < MIN_Y || ey > MAX_Y) return false;
    return (
      this.chunkManager.getBlock(Math.floor(eye[0]), ey, Math.floor(eye[2])) ===
      BlockId.POWDER_SNOW
    );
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
