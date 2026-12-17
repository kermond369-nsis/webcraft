import type { GameMode, InventorySlot } from '../../core/types';
import {
  BACKPACK_SIZE,
  HOTBAR_SIZE,
  type Inventory,
} from '../../player/Inventory';
import {
  BlockId,
  getArmorProps,
  getBlockDef,
  type BlockId as BlockIdType,
} from '../../voxel/BlockRegistry';
import {
  CraftingPanel,
  type CraftingPanelElements,
  type CraftingPanelHost,
} from './CraftingPanel';
import {
  CreativeCatalogPanel,
  type CatalogPanelElements,
  type CatalogPanelHost,
} from './CreativeCatalogPanel';
import { HudEventScope } from './HudEventScope';
import { createSlotIconElement, renderRawSlotElement } from './HudSlotView';
import type { HudTooltip } from './HudTooltip';
import type {
  CatalogFilter,
  CraftingFilter,
  CraftingProvider,
  InventoryTab,
  OpenInventoryOptions,
} from './HudTypes';

const ARMOR_SLOT_LABELS = ['头盔', '胸甲', '护腿', '靴子'] as const;
const ARMOR_SLOT_PLACEHOLDER_SVGS: readonly [string, string, string, string] = [
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13a7 7 0 0 1 14 0v5h-4v-3H9v3H5v-5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4l2 2.5h4L16 4l4 3v5l-3 1v7H7v-7l-3-1V7l4-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16h-4.5l-1.5-8-1.5 8H6V4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h5v8l2 2v3H3v-3l1-2V6zm11 0h5v8l1 2v3h-8v-3l2-2V6z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
];

export interface InventoryModalHost {
  getGameMode: () => GameMode;
  getIconDataUrls: () => ReadonlyMap<BlockIdType, string>;
  getOnArmorSlotClick: (
  ) => ((slotIdx: 0 | 1 | 2 | 3, fromInvSlotIdx?: number | null) => void) | undefined;
  getTooltip: () => HudTooltip;
  showToast: (
    message: string,
    variant?: 'info' | 'success' | 'error',
    durationMs?: number,
  ) => void;
  showItemNameToast: (name: string) => void;
  onInventoryToggle?: (open: boolean) => void;
  onRequestGameModeChange?: (mode: GameMode) => void;
  onToggleSnowBoots?: (wearing: boolean) => void;
  onWearingSnowBootsBadgeChange: (wearing: boolean) => void;
  setCrosshairVisible: (visible: boolean) => void;
  refreshSlots: (triggerSelectionToast?: boolean) => void;
  initialWearingSnowBoots: boolean;
  initialCraftingProvider: CraftingProvider | null;
}

export class InventoryModal {
  private readonly scope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly host: InventoryModalHost;

  private readonly invBackdrop: HTMLDivElement;
  private readonly backpackTabBtn: HTMLButtonElement;
  private readonly craftingTabBtn: HTMLButtonElement;
  private readonly creativeTabBtn: HTMLButtonElement;
  private readonly backpackPane: HTMLDivElement;
  private readonly craftingPane: HTMLDivElement;
  private readonly creativePane: HTMLDivElement;
  private readonly armorSlotEls: HTMLDivElement[] = [];
  private readonly armorStatsEl: HTMLSpanElement;
  private readonly snowBootsToggleBtn: HTMLButtonElement;
  private readonly snowBootsIconHost: HTMLSpanElement;
  private readonly snowBootsStatusEl: HTMLSpanElement;
  private readonly snowBootsHintEl: HTMLSpanElement;
  private readonly modalBackpackSlots: HTMLDivElement[] = [];
  private readonly modalHotbarSlots: HTMLDivElement[] = [];
  private readonly craftingPanel: CraftingPanel;
  private readonly catalogPanel: CreativeCatalogPanel;

  private inventoryOpen = false;
  private craftingTableOpen = false;
  private activeTab: InventoryTab = 'backpack';
  private heldSlotIndex: number | null = null;
  private wearingSnowBoots: boolean;
  private armorSlots: InventorySlot[] = Array.from({ length: 4 }, () => ({
    blockId: BlockId.AIR,
    count: 0,
  }));

  constructor(
    root: HTMLElement,
    parentScope: HudEventScope,
    inventory: Inventory,
    host: InventoryModalHost,
  ) {
    this.scope = parentScope.createChild();
    this.inventory = inventory;
    this.host = host;
    this.wearingSnowBoots = host.initialWearingSnowBoots;

    this.invBackdrop = document.createElement('div');
    this.invBackdrop.className = 'wc-inventory-backdrop hidden';

    const panel = document.createElement('div');
    panel.className = 'wc-inventory-panel wc-inventory-panel-wide';
    panel.innerHTML = `
      <div class="wc-inventory-header">
        <div class="wc-tabs">
          <button type="button" class="wc-tab-btn active" data-tab="backpack">背包 (27+9)</button>
          <button type="button" class="wc-tab-btn" data-tab="crafting">合成与冶炼</button>
          <button type="button" class="wc-tab-btn" data-tab="creative">创造方块图鉴</button>
        </div>
        <button type="button" class="wc-close-btn" title="关闭 (E)" aria-label="关闭">×</button>
      </div>
      <div class="wc-inventory-body">
        <div data-pane="backpack">
          <div class="wc-equip-bar">
            <div class="wc-armor-panel" data-role="armor-panel">
              <div class="wc-armor-panel-head">
                <span class="wc-armor-panel-title">护甲装备</span>
                <span class="wc-armor-stats-pill" data-role="armor-stats">护甲 0/20</span>
              </div>
              <div class="wc-armor-slots" data-grid="armor"></div>
            </div>
            <button type="button" class="wc-snowboots-toggle" data-role="snowboots-toggle">
              <span class="wc-snowboots-icon" data-role="snowboots-icon"></span>
              <span class="wc-snowboots-info">
                <span class="wc-snowboots-title" data-role="snowboots-status">防陷雪靴 (未穿戴)</span>
                <span class="wc-snowboots-hint" data-role="snowboots-hint">点击穿戴 · 粉雪防陷防冻</span>
              </span>
            </button>
          </div>
          <div class="wc-section-label">
            <span>主背包</span>
            <span>点击交换 · Shift+点击快转或装备护甲</span>
          </div>
          <div class="wc-inv-grid" data-grid="backpack"></div>
        </div>
        <div data-pane="crafting" style="display: none;">
          <div class="wc-craft-context-notice" data-role="craft-notice"></div>
          <div class="wc-catalog-filters" data-role="craft-filters" style="margin-top: 0;"></div>
          <div class="wc-crafting-split">
            <div class="wc-crafting-list" data-role="craft-list"></div>
            <div class="wc-crafting-detail" data-role="craft-detail"></div>
          </div>
        </div>
        <div data-pane="creative" style="display: none;">
          <div class="wc-catalog-notice" data-role="catalog-notice"></div>
          <div class="wc-catalog-toolbar">
            <input type="text" class="wc-input wc-catalog-search" data-role="catalog-search" placeholder="搜索方块、工具、食物、药水..." autocomplete="off" />
          </div>
          <div class="wc-catalog-filters" data-role="catalog-filters"></div>
          <div class="wc-catalog-grid" data-grid="catalog"></div>
        </div>
      </div>
      <div class="wc-modal-hotbar-section">
        <div class="wc-section-label">
          <span>快捷栏 (1 - 9)</span>
          <span data-role="held-hint">选择槽位以整理</span>
        </div>
        <div class="wc-inv-grid" data-grid="modal-hotbar"></div>
      </div>
      <div class="wc-inventory-footer">
        <span>点击任意两格交换/合并 · Shift+点击护甲快速穿戴</span>
        <span>按 E 或 ESC 返回游戏</span>
      </div>
    `;

    this.invBackdrop.appendChild(panel);
    root.appendChild(this.invBackdrop);

    this.backpackTabBtn = panel.querySelector('[data-tab="backpack"]') as HTMLButtonElement;
    this.craftingTabBtn = panel.querySelector('[data-tab="crafting"]') as HTMLButtonElement;
    this.creativeTabBtn = panel.querySelector('[data-tab="creative"]') as HTMLButtonElement;
    this.backpackPane = panel.querySelector('[data-pane="backpack"]') as HTMLDivElement;
    this.craftingPane = panel.querySelector('[data-pane="crafting"]') as HTMLDivElement;
    this.creativePane = panel.querySelector('[data-pane="creative"]') as HTMLDivElement;
    this.armorStatsEl = panel.querySelector('[data-role="armor-stats"]') as HTMLSpanElement;
    this.snowBootsToggleBtn = panel.querySelector(
      '[data-role="snowboots-toggle"]',
    ) as HTMLButtonElement;
    this.snowBootsIconHost = panel.querySelector('[data-role="snowboots-icon"]') as HTMLSpanElement;
    this.snowBootsStatusEl = panel.querySelector(
      '[data-role="snowboots-status"]',
    ) as HTMLSpanElement;
    this.snowBootsHintEl = panel.querySelector('[data-role="snowboots-hint"]') as HTMLSpanElement;

    const armorGridEl = panel.querySelector('[data-grid="armor"]') as HTMLDivElement;
    for (let i = 0; i < 4; i++) {
      const slotIdx = i as 0 | 1 | 2 | 3;
      const el = this.createArmorSlotElement(slotIdx);
      armorGridEl.appendChild(el);
      this.armorSlotEls.push(el);
    }

    const backpackGridEl = panel.querySelector('[data-grid="backpack"]') as HTMLDivElement;
    const modalHotbarGridEl = panel.querySelector('[data-grid="modal-hotbar"]') as HTMLDivElement;
    for (let i = 0; i < BACKPACK_SIZE; i++) {
      const slotIdx = HOTBAR_SIZE + i;
      const el = this.createInteractiveSlot(slotIdx);
      backpackGridEl.appendChild(el);
      this.modalBackpackSlots.push(el);
    }
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const el = this.createInteractiveSlot(i);
      modalHotbarGridEl.appendChild(el);
      this.modalHotbarSlots.push(el);
    }

    const craftingElements: CraftingPanelElements = {
      craftNoticeEl: panel.querySelector('[data-role="craft-notice"]') as HTMLDivElement,
      craftFiltersEl: panel.querySelector('[data-role="craft-filters"]') as HTMLDivElement,
      craftListEl: panel.querySelector('[data-role="craft-list"]') as HTMLDivElement,
      craftDetailEl: panel.querySelector('[data-role="craft-detail"]') as HTMLDivElement,
    };
    const craftingHost: CraftingPanelHost = {
      getGameMode: () => this.host.getGameMode(),
      isCraftingTableOpen: () => this.craftingTableOpen,
      getIconDataUrls: () => this.host.getIconDataUrls(),
      showToast: (message, variant, durationMs) =>
        this.host.showToast(message, variant, durationMs),
    };
    this.craftingPanel = new CraftingPanel(
      this.scope,
      this.inventory,
      craftingHost,
      craftingElements,
      host.initialCraftingProvider,
    );

    const catalogElements: CatalogPanelElements = {
      catalogNotice: panel.querySelector('[data-role="catalog-notice"]') as HTMLDivElement,
      catalogSearchEl: panel.querySelector('[data-role="catalog-search"]') as HTMLInputElement,
      catalogFiltersEl: panel.querySelector('[data-role="catalog-filters"]') as HTMLDivElement,
      catalogGrid: panel.querySelector('[data-grid="catalog"]') as HTMLDivElement,
    };
    const catalogHost: CatalogPanelHost = {
      getGameMode: () => this.host.getGameMode(),
      getIconDataUrls: () => this.host.getIconDataUrls(),
      getHeldSlotIndex: () => this.heldSlotIndex,
      clearHeldSlotAfterGrant: () => {
        this.heldSlotIndex = null;
      },
      showToast: (message, variant, durationMs) =>
        this.host.showToast(message, variant, durationMs),
      showItemNameToast: (name) => this.host.showItemNameToast(name),
      onRequestGameModeChange: this.host.onRequestGameModeChange,
    };
    this.catalogPanel = new CreativeCatalogPanel(
      this.scope,
      this.inventory,
      catalogHost,
      catalogElements,
    );

    const closeBtn = panel.querySelector('.wc-close-btn') as HTMLButtonElement;
    this.scope.bind(closeBtn, 'click', () => this.close());
    this.scope.bind(this.invBackdrop, 'click', (e) => {
      if (e.target === this.invBackdrop) {
        this.close();
      }
    });
    this.scope.bind(this.backpackTabBtn, 'click', () => this.setActiveTab('backpack'));
    this.scope.bind(this.craftingTabBtn, 'click', () => this.setActiveTab('crafting'));
    this.scope.bind(this.creativeTabBtn, 'click', () => this.setActiveTab('creative'));
    this.scope.bind(this.snowBootsToggleBtn, 'click', (e) => {
      e.stopPropagation();
      const canEquip =
        this.host.getGameMode() === 'creative' ||
        this.inventory.countItem(BlockId.LEATHER_BOOTS) > 0 ||
        this.armorSlots[3]?.blockId === BlockId.LEATHER_BOOTS;
      if (!this.wearingSnowBoots && !canEquip) {
        this.host.showToast(
          '需先拥有「防陷雪靴」（可在合成标签制作或切换创造模式）',
          'info',
          2400,
        );
        return;
      }
      const next = !this.wearingSnowBoots;
      this.setWearingSnowBoots(next);
      this.host.onToggleSnowBoots?.(next);
    });
  }

  public initializeContent(): void {
    this.catalogPanel.initialize();
    this.craftingPanel.rebuildFilters();
    this.craftingPanel.render();
  }

  public isOpen(): boolean {
    return this.inventoryOpen;
  }

  public getActiveTab(): InventoryTab {
    return this.activeTab;
  }

  public isCraftingTableOpen(): boolean {
    return this.craftingTableOpen;
  }

  public open(tab?: InventoryTab, opts?: OpenInventoryOptions): void {
    const nextCraftingTable = opts?.craftingTable === true;
    const wasOpen = this.inventoryOpen;
    this.craftingTableOpen = nextCraftingTable;

    if (tab) {
      this.setActiveTab(tab);
    }
    if (!wasOpen) {
      this.inventoryOpen = true;
      this.heldSlotIndex = null;
      this.syncArmorFromInventoryIfSupported();
      this.refreshArmorSlotsUI();
      this.invBackdrop.classList.remove('hidden');
      this.host.setCrosshairVisible(false);
      this.host.refreshSlots(false);
      if (this.activeTab === 'crafting') {
        this.craftingPanel.render();
      }
      this.host.onInventoryToggle?.(true);
    } else if (this.activeTab === 'crafting') {
      this.craftingPanel.render();
    }
  }

  public close(): void {
    if (!this.inventoryOpen) return;
    this.inventoryOpen = false;
    this.craftingTableOpen = false;
    this.heldSlotIndex = null;
    this.host.getTooltip().hideTooltip();
    this.invBackdrop.classList.add('hidden');
    this.host.setCrosshairVisible(true);
    this.host.onInventoryToggle?.(false);
  }

  public closeForContainerOverlay(): void {
    if (!this.inventoryOpen) return;
    this.inventoryOpen = false;
    this.invBackdrop.classList.add('hidden');
  }

  public closeForDeathOverlay(): void {
    if (!this.inventoryOpen) return;
    this.inventoryOpen = false;
    this.craftingTableOpen = false;
    this.heldSlotIndex = null;
    this.invBackdrop.classList.add('hidden');
  }

  public setActiveTab(tab: InventoryTab): void {
    this.activeTab = tab;
    this.heldSlotIndex = null;
    this.backpackTabBtn.classList.toggle('active', tab === 'backpack');
    this.craftingTabBtn.classList.toggle('active', tab === 'crafting');
    this.creativeTabBtn.classList.toggle('active', tab === 'creative');
    this.backpackPane.style.display = tab === 'backpack' ? '' : 'none';
    this.craftingPane.style.display = tab === 'crafting' ? '' : 'none';
    this.creativePane.style.display = tab === 'creative' ? '' : 'none';
    if (tab === 'creative') {
      this.catalogPanel.updateCatalogNotice();
    } else if (tab === 'crafting') {
      this.craftingPanel.render();
    }
    this.host.refreshSlots(false);
  }

  public setCatalogFilter(filter: CatalogFilter): void {
    this.catalogPanel.setFilter(filter);
  }

  public setCraftingFilter(filter: CraftingFilter): void {
    this.craftingPanel.setFilter(filter);
  }

  public setCraftingProvider(provider: CraftingProvider): void {
    this.craftingPanel.setProvider(provider);
  }

  public getHeldSlotIndex(): number | null {
    return this.heldSlotIndex;
  }

  public clearHeldSlotSelection(): boolean {
    if (this.heldSlotIndex === null) return false;
    this.heldSlotIndex = null;
    return true;
  }

  public getArmorSlots(): InventorySlot[] {
    return this.armorSlots.map((s) => ({ blockId: s.blockId, count: s.count }));
  }

  public updateArmorSlots(slots: readonly InventorySlot[]): void {
    for (let i = 0; i < 4; i++) {
      const src = slots[i];
      if (src && src.blockId !== BlockId.AIR && src.count > 0) {
        this.armorSlots[i] = { blockId: src.blockId, count: src.count };
      } else {
        this.armorSlots[i] = { blockId: BlockId.AIR, count: 0 };
      }
    }
    this.refreshArmorSlotsUI();
  }

  public syncArmorFromInventoryIfSupported(): void {
    const maybeArmorInv = this.inventory as unknown as {
      getArmorSlot?: (idx: 0 | 1 | 2 | 3) => InventorySlot;
    };
    if (typeof maybeArmorInv.getArmorSlot === 'function') {
      for (let i = 0; i < 4; i++) {
        const s = maybeArmorInv.getArmorSlot(i as 0 | 1 | 2 | 3);
        this.armorSlots[i] = s
          ? { blockId: s.blockId, count: s.count }
          : { blockId: BlockId.AIR, count: 0 };
      }
      this.refreshArmorSlotsUI();
    }
  }

  public refreshArmorSlotsUI(): void {
    let totalDefense = 0;
    let totalToughness = 0;
    const iconDataUrls = this.host.getIconDataUrls();

    for (let i = 0; i < 4; i++) {
      const el = this.armorSlotEls[i];
      if (!el) continue;
      const slot = this.armorSlots[i];
      el.innerHTML = '';

      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        el.classList.add('equipped');
        const def = getBlockDef(slot.blockId);
        el.appendChild(createSlotIconElement(def, iconDataUrls));
        const props = getArmorProps(slot.blockId);
        if (props) {
          totalDefense += props.defense;
          totalToughness += props.toughness;
        }
      } else {
        el.classList.remove('equipped');
        el.innerHTML = `${ARMOR_SLOT_PLACEHOLDER_SVGS[i]}<span class="wc-armor-slot-tag">${ARMOR_SLOT_LABELS[i]}</span>`;
      }
    }

    const toughNote = totalToughness > 0 ? ` · 韧性 ${totalToughness}` : '';
    this.armorStatsEl.textContent = `护甲 ${Math.min(20, totalDefense)}/20${toughNote}`;
  }

  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
    this.refreshSnowBootsUI();
  }

  public isWearingSnowBoots(): boolean {
    return this.wearingSnowBoots;
  }

  public refreshSnowBootsUI(): void {
    const hasBoots =
      this.host.getGameMode() === 'creative' ||
      this.inventory.countItem(BlockId.LEATHER_BOOTS) > 0 ||
      this.armorSlots[3]?.blockId === BlockId.LEATHER_BOOTS;
    this.snowBootsToggleBtn.classList.toggle('equipped', this.wearingSnowBoots);
    this.snowBootsToggleBtn.classList.toggle('unavailable', !this.wearingSnowBoots && !hasBoots);

    this.snowBootsStatusEl.textContent = this.wearingSnowBoots
      ? '防陷雪靴 (已穿戴)'
      : '防陷雪靴 (未穿戴)';

    if (this.wearingSnowBoots) {
      this.snowBootsHintEl.textContent = '已启用粉雪防陷与抗寒 · 点击脱下';
    } else if (hasBoots) {
      this.snowBootsHintEl.textContent = '点击穿戴 · 可在粉雪行走防冻';
    } else {
      this.snowBootsHintEl.textContent = '需背包拥有防陷雪靴或创造模式';
    }

    this.snowBootsIconHost.innerHTML = '';
    this.snowBootsIconHost.appendChild(
      createSlotIconElement(getBlockDef(BlockId.LEATHER_BOOTS), this.host.getIconDataUrls()),
    );
    this.host.onWearingSnowBootsBadgeChange(this.wearingSnowBoots);
  }

  public onGameModeChanged(): void {
    this.refreshSnowBootsUI();
    this.catalogPanel.onGameModeChanged();
    this.craftingPanel.render();
  }

  public onIconsChanged(): void {
    this.refreshArmorSlotsUI();
    this.refreshSnowBootsUI();
    this.catalogPanel.rebuildCatalog();
    this.craftingPanel.render();
  }

  public renderCraftingIfActive(): void {
    if (this.inventoryOpen && this.activeTab === 'crafting') {
      this.craftingPanel.render();
    }
  }

  public refreshSlotsIfOpen(): void {
    if (!this.inventoryOpen) return;
    const selectedIdx = this.inventory.selectedHotbarIndex;
    const iconDataUrls = this.host.getIconDataUrls();
    const gameMode = this.host.getGameMode();
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      renderRawSlotElement(this.modalHotbarSlots[i], this.inventory.getSlot(i), {
        hotbarNumber: i + 1,
        isSelected: i === selectedIdx,
        isHeld: this.heldSlotIndex === i,
        showCreativeInfinity: true,
        gameMode,
        iconDataUrls,
      });
    }
    for (let i = 0; i < BACKPACK_SIZE; i++) {
      const idx = HOTBAR_SIZE + i;
      renderRawSlotElement(this.modalBackpackSlots[i], this.inventory.getSlot(idx), {
        hotbarNumber: null,
        isSelected: false,
        isHeld: this.heldSlotIndex === idx,
        showCreativeInfinity: true,
        gameMode,
        iconDataUrls,
      });
    }
  }

  private createArmorSlotElement(slotIdx: 0 | 1 | 2 | 3): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot wc-armor-slot';
    el.dataset.armorSlot = String(slotIdx);
    el.title = ARMOR_SLOT_LABELS[slotIdx];

    this.scope.bind(el, 'click', (e) => {
      e.stopPropagation();
      const fromInvIdx = this.heldSlotIndex;
      const onArmorSlotClick = this.host.getOnArmorSlotClick();
      if (onArmorSlotClick) {
        onArmorSlotClick(slotIdx, fromInvIdx);
        this.heldSlotIndex = null;
        this.host.getTooltip().hideTooltip();
        this.host.refreshSlots(false);
        this.refreshArmorSlotsUI();
        return;
      }

      const maybeArmorInv = this.inventory as unknown as {
        swapArmorWithSlot?: (armorIdx: 0 | 1 | 2 | 3, invIdx: number) => boolean;
        getArmorSlot?: (armorIdx: 0 | 1 | 2 | 3) => InventorySlot;
        setArmorSlot?: (armorIdx: 0 | 1 | 2 | 3, slot: InventorySlot) => void;
      };
      if (fromInvIdx !== null && typeof maybeArmorInv.swapArmorWithSlot === 'function') {
        maybeArmorInv.swapArmorWithSlot(slotIdx, fromInvIdx);
        this.heldSlotIndex = null;
        this.host.getTooltip().hideTooltip();
        this.syncArmorFromInventoryIfSupported();
        this.host.refreshSlots(false);
      } else if (
        fromInvIdx === null &&
        typeof maybeArmorInv.getArmorSlot === 'function' &&
        typeof maybeArmorInv.setArmorSlot === 'function'
      ) {
        const cur = maybeArmorInv.getArmorSlot(slotIdx);
        if (cur && cur.blockId !== BlockId.AIR && cur.count > 0) {
          const added = this.inventory.addItem(cur.blockId as BlockId, cur.count);
          if (added > 0) {
            maybeArmorInv.setArmorSlot(slotIdx, { blockId: BlockId.AIR, count: 0 });
            this.host.getTooltip().hideTooltip();
            this.syncArmorFromInventoryIfSupported();
          }
        }
      }
    });

    this.scope.bind(el, 'mouseenter', (e) => {
      const slot = this.armorSlots[slotIdx];
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        this.host.getTooltip().showSlotDataTooltip(slot, e, false);
      } else {
        this.host.getTooltip().showPlaceholder(
          `${ARMOR_SLOT_LABELS[slotIdx]}槽位`,
          '选中背包护甲后点击穿戴 · 点击已穿戴装备卸下',
          e,
        );
      }
    });
    this.scope.bind(el, 'mousemove', (e) => this.host.getTooltip().moveTooltip(e));
    this.scope.bind(el, 'mouseleave', () => this.host.getTooltip().hideTooltip());

    return el;
  }

  private createInteractiveSlot(slotIdx: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.slotIndex = String(slotIdx);

    this.scope.bind(el, 'click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.heldSlotIndex = null;
        const slot = this.inventory.getSlot(slotIdx);
        const armorProps = slot.count > 0 ? getArmorProps(slot.blockId) : undefined;
        if (armorProps) {
          const onArmorSlotClick = this.host.getOnArmorSlotClick();
          if (onArmorSlotClick) {
            onArmorSlotClick(armorProps.slot, slotIdx);
          } else {
            const maybeArmorInv = this.inventory as unknown as {
              swapArmorWithSlot?: (armorIdx: 0 | 1 | 2 | 3, invIdx: number) => boolean;
            };
            maybeArmorInv.swapArmorWithSlot?.(armorProps.slot, slotIdx);
            this.syncArmorFromInventoryIfSupported();
          }
          this.host.getTooltip().hideTooltip();
          this.host.refreshSlots(false);
          this.refreshArmorSlotsUI();
          return;
        }
        this.inventory.quickMoveSlot(slotIdx);
        this.host.getTooltip().hideTooltip();
        this.host.refreshSlots(false);
        return;
      }

      if (this.heldSlotIndex === null) {
        const slot = this.inventory.getSlot(slotIdx);
        if (slot.blockId !== BlockId.AIR && slot.count > 0) {
          this.heldSlotIndex = slotIdx;
          this.host.refreshSlots(false);
        }
      } else if (this.heldSlotIndex === slotIdx) {
        this.heldSlotIndex = null;
        this.host.refreshSlots(false);
      } else {
        this.inventory.moveOrMergeSlots(this.heldSlotIndex, slotIdx);
        this.heldSlotIndex = null;
        this.host.getTooltip().hideTooltip();
        this.host.refreshSlots(false);
      }
    });

    this.scope.bind(el, 'mouseenter', (e) =>
      this.host.getTooltip().showSlotDataTooltip(this.inventory.getSlot(slotIdx), e, true),
    );
    this.scope.bind(el, 'mousemove', (e) => this.host.getTooltip().moveTooltip(e));
    this.scope.bind(el, 'mouseleave', () => this.host.getTooltip().hideTooltip());

    return el;
  }

  public dispose(): void {
    this.scope.dispose();
    this.invBackdrop.remove();
  }
}
