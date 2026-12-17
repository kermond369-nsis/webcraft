import {
  type AxolotlMorph,
  type CameraMode,
  type DamageSource,
  type LightningStrikeEvent,
  type MobileControlsMode,
  type OxidationSpeed,
  type StatusEffectId,
  type Vec3,
  type WeatherType,
} from './types';
import { BlockId } from '../voxel/BlockRegistry';
import { ChunkManager } from '../voxel/ChunkManager';
import { Renderer } from '../renderer/Renderer';
import { FirstPersonViewmodel } from '../renderer/FirstPersonViewmodel';
import { PlayerAvatar } from '../renderer/PlayerAvatar';
import { Inventory } from '../player/Inventory';
import { PlayerController } from '../player/PlayerController';
import { StatusEffectManager } from '../player/StatusEffects';
import { SurvivalVitals } from '../player/SurvivalVitals';
import { HUD } from '../ui/HUD';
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
import { GameSession } from './GameSession';
import { stepSimulationSlot } from './Simulation';
import { triggerHandSwing, syncArmorEquipment } from './PlayerActions';
import { respawnPlayer } from './Respawn';
import { createPlayerWorldAccess } from './PlayerWorld';
import { saveWorld } from './WorldSession';
import { initialize, release } from './GameLifecycle';

export type { GameMountRoots } from './GameSession';

/** Browser entry point and public game controls. */
export class Game extends GameSession {
  readonly playerWorldAccess = createPlayerWorldAccess(this);
  private startup?: Promise<void>;

  public async init(): Promise<void> {
    if (this.disposed) return;
    this.startup ??= initialize(this).catch(error => {
      this.dispose();
      throw error;
    });
    return this.startup;
  }

  public dispose(): void {
    release(this);
  }

  protected stepSimulationSlot(): void {
    stepSimulationSlot(this);
  }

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
    triggerHandSwing(this);
    this.sound.playClick(false);
    return true;
  }

  public respawnPlayer(): void {
    respawnPlayer(this);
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
    syncArmorEquipment(this);
  }

  public isWearingSnowBoots(): boolean {
    return this.wearingSnowBoots;
  }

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

  public saveWorld(reason: 'manual' | 'auto' | 'unload' | 'init' = 'manual'): Promise<number> {
    return saveWorld(this, reason);
  }
}
