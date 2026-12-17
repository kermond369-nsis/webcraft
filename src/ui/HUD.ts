import type {
  CameraMode,
  ContainerState,
  GameMode,
  InventorySlot,
  Vec3,
} from '../core/types';
import type { Inventory } from '../player/Inventory';
import type { ActiveStatusEffect } from '../player/StatusEffects';
import type { SurvivalHUDState } from '../player/SurvivalVitals';
import type { BlockId } from '../voxel/BlockRegistry';
import { ContainerModal } from './hud/ContainerModal';
import { DeathScreen } from './hud/DeathScreen';
import { HotbarHud } from './hud/HotbarHud';
import { HudEventScope } from './hud/HudEventScope';
import { HudNotifications } from './hud/HudNotifications';
import { HudTooltip } from './hud/HudTooltip';
import { InventoryModal } from './hud/InventoryModal';
import { StatusEffectsHud } from './hud/StatusEffectsHud';
import { SurvivalStatusHud } from './hud/SurvivalStatusHud';
import type {
  CatalogFilter,
  ContainerModalCallbacks,
  CraftingFilter,
  CraftingProvider,
  HUDOptions,
  InventoryTab,
  OpenInventoryOptions,
  SurvivalVitalsVisualFlags,
} from './hud/HudTypes';

export type {
  InventoryTab,
  CatalogFilter,
  CraftingFilter,
  OpenInventoryOptions,
  SurvivalVitalsVisualFlags,
  ContainerModalCallbacks,
  CraftingProvider,
  HUDOptions,
} from './hud/HudTypes';
export {
  getCopperItemInteractionHint,
  getItemInteractionHint,
} from './hud/HudInteractionHints';

/**
 * In-game HUD facade. Rendering and interaction ownership live in focused
 * modules under `src/ui/hud/`, while this class preserves the existing public
 * contract used by `Game`.
 */
export class HUD {
  private readonly root: HTMLElement;
  private readonly inventory: Inventory;
  private readonly scope: HudEventScope;
  private readonly statusHud: SurvivalStatusHud;
  private readonly statusEffectsHud: StatusEffectsHud;
  private readonly notifications: HudNotifications;
  private readonly hotbar: HotbarHud;
  private readonly deathScreen: DeathScreen;
  private readonly inventoryModal: InventoryModal;
  private readonly containerModal: ContainerModal;
  private readonly tooltip: HudTooltip;
  private readonly onInventoryToggle?: (open: boolean) => void;
  private readonly onRequestGameModeChange?: (mode: GameMode) => void;
  private readonly onToggleSnowBoots?: (wearing: boolean) => void;
  public onArmorSlotClick?: (
    slotIdx: 0 | 1 | 2 | 3,
    fromInvSlotIdx?: number | null,
  ) => void;
  private readonly unsubInventory: () => void;

  private iconDataUrls: ReadonlyMap<BlockId, string>;
  private gameMode: GameMode;
  private f3Open = false;
  private disposed = false;

  constructor(root: HTMLElement, options: HUDOptions) {
    this.root = root;
    this.inventory = options.inventory;
    this.iconDataUrls = options.iconDataUrls ?? new Map();
    this.gameMode = options.gameMode ?? 'survival';
    this.onInventoryToggle = options.onInventoryToggle;
    this.onRequestGameModeChange = options.onRequestGameModeChange;
    this.onToggleSnowBoots = options.onToggleSnowBoots;
    this.onArmorSlotClick = options.onArmorSlotClick;
    this.scope = new HudEventScope();

    this.statusHud = new SurvivalStatusHud(root, this.scope, this.inventory, {
      getGameMode: () => this.gameMode,
      getWearingSnowBoots: () => this.inventoryModal?.isWearingSnowBoots() ?? false,
      onWearingSnowBootsFlag: (wearing) => this.setWearingSnowBoots(wearing),
      isModalOpen: () =>
        this.inventoryModal?.isOpen() === true || this.containerModal?.isOpen() === true,
    });

    this.statusEffectsHud = new StatusEffectsHud(root, this.scope, (summary) => {
      this.statusHud.setEffectState(
        summary.hasPoison,
        summary.hasWither,
        summary.hasHunger,
        summary.nausea,
      );
    });

    this.notifications = new HudNotifications(root, this.scope);

    this.hotbar = new HotbarHud(
      root,
      this.scope,
      this.inventory,
      () => this.iconDataUrls,
      () => this.gameMode,
      this.statusHud.getVitalsBarElement(),
    );

    this.deathScreen = new DeathScreen(root, this.scope, () => this.hideDeathScreen());

    this.inventoryModal = new InventoryModal(root, this.scope, this.inventory, {
      getGameMode: () => this.gameMode,
      getIconDataUrls: () => this.iconDataUrls,
      getOnArmorSlotClick: () => this.onArmorSlotClick,
      getTooltip: () => this.tooltip,
      showToast: (message, variant, durationMs) =>
        this.notifications.showToast(message, variant, durationMs),
      showItemNameToast: (name) => this.hotbar.showItemNameToast(name),
      onInventoryToggle: this.onInventoryToggle,
      onRequestGameModeChange: this.onRequestGameModeChange,
      onToggleSnowBoots: this.onToggleSnowBoots,
      onWearingSnowBootsBadgeChange: (wearing) =>
        this.statusHud.setWearingSnowBootsBadge(wearing),
      setCrosshairVisible: (visible) => this.statusHud.setCrosshairVisible(visible),
      refreshSlots: (triggerSelectionToast = false) =>
        this.refreshSlots(triggerSelectionToast),
      initialWearingSnowBoots: options.wearingSnowBoots ?? false,
      initialCraftingProvider: options.craftingProvider ?? null,
    });

    this.containerModal = new ContainerModal(root, this.scope, this.inventory, {
      getIconDataUrls: () => this.iconDataUrls,
      getGameMode: () => this.gameMode,
      getTooltip: () => this.tooltip,
      setCrosshairVisible: (visible) => this.statusHud.setCrosshairVisible(visible),
    });

    this.tooltip = new HudTooltip(root, () => this.gameMode);

    this.unsubInventory = this.inventory.subscribe(() => {
      if (this.disposed) return;
      this.inventoryModal.syncArmorFromInventoryIfSupported();
      this.refreshSlots(true);
      this.inventoryModal.refreshSnowBootsUI();
      if (this.containerModal.isOpen()) {
        this.containerModal.refresh();
      }
      this.inventoryModal.renderCraftingIfActive();
    });

    this.inventoryModal.syncArmorFromInventoryIfSupported();
    this.statusHud.setGameMode(this.gameMode);
    this.inventoryModal.refreshArmorSlotsUI();
    this.inventoryModal.refreshSnowBootsUI();
    this.statusHud.setFreezeProgress(0);
    this.inventoryModal.initializeContent();
    this.refreshSlots(false);
  }

  public setCraftingProvider(provider: CraftingProvider): void {
    this.inventoryModal.setCraftingProvider(provider);
  }

  public updateSurvivalVitals(
    state: SurvivalHUDState,
    armorDefense: number,
    gameMode: GameMode,
    extraFlags?: SurvivalVitalsVisualFlags,
  ): void {
    this.statusHud.updateSurvivalVitals(state, armorDefense, gameMode, extraFlags);
  }

  public setEatProgress(progress: number, isDrink = false): void {
    this.statusHud.setEatProgress(progress, isDrink);
  }

  public showDeathScreen(
    deathMessage: string,
    onRespawn: () => void,
    onMainMenu: () => void,
  ): void {
    const wasVisible = this.deathScreen.isVisible();
    this.deathScreen.show(deathMessage, onRespawn, onMainMenu);

    if (this.inventoryModal.isOpen()) {
      this.inventoryModal.closeForDeathOverlay();
    }
    if (this.containerModal.isOpen()) {
      this.containerModal.closeForOverlay();
    }
    this.tooltip.hideTooltip();
    this.setEatProgress(0, false);

    if (!wasVisible) {
      this.statusHud.setDeathScreenVisible(true);
    }
  }

  public hideDeathScreen(): void {
    if (!this.deathScreen.hide()) return;
    this.statusHud.setDeathScreenVisible(false);
  }

  public isDeathScreenVisible(): boolean {
    return this.deathScreen.isVisible();
  }

  public setF3Open(open: boolean): void {
    if (this.f3Open === open) return;
    this.f3Open = open;
    this.root.classList.toggle('wc-f3-open', open);
  }

  public isF3Open(): boolean {
    return this.f3Open;
  }

  public updateStatusEffects(effects: ReadonlyArray<ActiveStatusEffect>): void {
    this.statusEffectsHud.updateStatusEffects(effects);
  }

  public updateArmorSlots(slots: readonly InventorySlot[]): void {
    this.inventoryModal.updateArmorSlots(slots);
  }

  public getArmorSlots(): InventorySlot[] {
    return this.inventoryModal.getArmorSlots();
  }

  public getHeldSlotIndex(): number | null {
    return this.inventoryModal.getHeldSlotIndex();
  }

  public clearHeldSlot(): void {
    if (this.inventoryModal.clearHeldSlotSelection()) {
      this.refreshSlots(false);
    }
  }

  public setFreezeProgress(progress: number): void {
    this.statusHud.setFreezeProgress(progress);
  }

  public getFreezeProgress(): number {
    return this.statusHud.getFreezeProgress();
  }

  public setWearingSnowBoots(wearing: boolean): void {
    this.inventoryModal.setWearingSnowBoots(wearing);
  }

  public isWearingSnowBoots(): boolean {
    return this.inventoryModal.isWearingSnowBoots();
  }

  public setSpyglassActive(active: boolean): void {
    if (this.statusHud.isSpyglassActive() === active) return;
    this.statusHud.setSpyglassActive(active);
    this.hotbar.setSpyglassHidden(active);
    if (active) {
      this.setEatProgress(0, false);
    }
    this.statusHud.syncCrosshairVisibility();
  }

  public isSpyglassActive(): boolean {
    return this.statusHud.isSpyglassActive();
  }

  public setCameraMode(mode: CameraMode): void {
    this.statusHud.setCameraMode(mode);
  }

  public setIconDataUrls(icons: ReadonlyMap<BlockId, string>): void {
    this.iconDataUrls = icons;
    this.inventoryModal.onIconsChanged();
    this.refreshSlots(false);
    if (this.containerModal.isOpen()) {
      this.containerModal.refresh();
    }
  }

  public setGameMode(mode: GameMode): void {
    this.gameMode = mode;
    this.statusHud.setGameMode(mode);
    this.inventoryModal.onGameModeChanged();
    this.refreshSlots(false);
  }

  public setMiningProgress(progress: number, targeting: boolean): void {
    this.statusHud.setMiningProgress(progress, targeting);
  }

  public setInteractionHint(hint: string | null | undefined): void {
    this.statusHud.setInteractionHint(hint);
  }

  public setCrosshairVisible(visible: boolean): void {
    this.statusHud.setCrosshairVisible(visible);
  }

  public setPlayerFlags(flags: {
    flying?: boolean;
    sneaking?: boolean;
    underwater?: boolean;
    freezeProgress?: number;
    wearingSnowBoots?: boolean;
    onFire?: boolean;
    nausea?: number;
    suffocating?: boolean;
    cameraMode?: CameraMode;
  }): void {
    this.statusHud.setPlayerFlags(flags);
  }

  public showToast(
    message: string,
    variant: 'info' | 'success' | 'error' = 'info',
    durationMs = 2600,
  ): void {
    this.notifications.showToast(message, variant, durationMs);
  }

  public showItemNameToast(name: string): void {
    this.hotbar.showItemNameToast(name);
  }

  public isInventoryOpen(): boolean {
    return this.inventoryModal.isOpen();
  }

  public openInventory(tab?: InventoryTab, opts?: OpenInventoryOptions): void {
    if (this.deathScreen.isVisible()) return;
    if (this.containerModal.isOpen()) {
      this.closeContainer();
    }
    this.inventoryModal.open(tab, opts);
  }

  public openBackpack(tab?: InventoryTab, opts?: OpenInventoryOptions): void {
    this.openInventory(tab, opts);
  }

  public isCraftingTableOpen(): boolean {
    return this.inventoryModal.isCraftingTableOpen();
  }

  public closeInventory(): void {
    this.inventoryModal.close();
  }

  public toggleInventory(): boolean {
    if (this.deathScreen.isVisible()) return false;
    if (this.containerModal.isOpen()) {
      this.closeContainer();
      return false;
    }
    if (this.inventoryModal.isOpen()) {
      this.closeInventory();
    } else {
      this.openInventory(this.gameMode === 'creative' ? 'creative' : 'backpack', {
        craftingTable: false,
      });
    }
    return this.inventoryModal.isOpen();
  }

  public setActiveTab(tab: InventoryTab): void {
    this.inventoryModal.setActiveTab(tab);
  }

  public setCatalogFilter(filter: CatalogFilter): void {
    this.inventoryModal.setCatalogFilter(filter);
  }

  public setCraftingFilter(filter: CraftingFilter): void {
    this.inventoryModal.setCraftingFilter(filter);
  }

  public isContainerOpen(): boolean {
    return this.containerModal.isOpen();
  }

  public getOpenContainerPos(): Vec3 | null {
    return this.containerModal.getOpenPos();
  }

  public openContainer(state: ContainerState, callbacks: ContainerModalCallbacks): void {
    if (this.deathScreen.isVisible()) return;
    if (this.inventoryModal.isOpen()) {
      this.inventoryModal.closeForContainerOverlay();
    }
    this.containerModal.open(state, callbacks);
  }

  public updateContainer(state: ContainerState): void {
    this.containerModal.update(state);
  }

  public closeContainer(): void {
    this.containerModal.close();
  }

  public refreshSlots(triggerSelectionToast = false): void {
    this.hotbar.renderSlots();
    this.inventoryModal.refreshSlotsIfOpen();
    this.hotbar.finishRefresh(triggerSelectionToast);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubInventory();
    this.hotbar.dispose();
    this.notifications.dispose();
    this.statusEffectsHud.dispose();
    this.inventoryModal.dispose();
    this.containerModal.dispose();
    this.deathScreen.dispose();
    this.tooltip.dispose();
    this.statusHud.dispose();
    this.scope.dispose();
    this.root.innerHTML = '';
  }
}
