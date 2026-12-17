import type { GameMode } from '../../core/types';
import type { Inventory } from '../../player/Inventory';
import {
  BlockId,
  getAllCatalogEntries,
  getArmorProps,
  getFoodProps,
  getMaxStackSize,
  getToolProps,
  isItemOnly,
  isPotionItem,
  type BlockDef,
} from '../../voxel/BlockRegistry';
import { HudEventScope } from './HudEventScope';
import { createSlotIconElement } from './HudSlotView';
import type { CatalogFilter } from './HudTypes';

export interface CatalogPanelElements {
  catalogNotice: HTMLDivElement;
  catalogSearchEl: HTMLInputElement;
  catalogFiltersEl: HTMLDivElement;
  catalogGrid: HTMLDivElement;
}

export interface CatalogPanelHost {
  getGameMode: () => GameMode;
  getIconDataUrls: () => ReadonlyMap<BlockId, string>;
  getHeldSlotIndex: () => number | null;
  clearHeldSlotAfterGrant: () => void;
  showToast: (
    message: string,
    variant?: 'info' | 'success' | 'error',
    durationMs?: number,
  ) => void;
  showItemNameToast: (name: string) => void;
  onRequestGameModeChange?: (mode: GameMode) => void;
}

export function normalizeCatalogSearchQuery(value: string): string {
  return value.trim().toLowerCase();
}

export function matchesCatalogFilter(
  def: BlockDef,
  filter: CatalogFilter,
  catalogSearchQuery: string,
): boolean {
  if (def.hiddenFromCatalog) return false;
  if (filter !== 'all') {
    if (filter === 'building') {
      if (def.category !== 'building' && def.category !== undefined) return false;
    } else if (def.category !== filter) {
      return false;
    }
  }
  if (catalogSearchQuery) {
    const hit =
      def.displayName.toLowerCase().includes(catalogSearchQuery) ||
      def.name.toLowerCase().includes(catalogSearchQuery) ||
      String(def.id) === catalogSearchQuery;
    if (!hit) return false;
  }
  return true;
}

export function getCatalogItemSubLabel(def: BlockDef): string {
  const armor = getArmorProps(def.id);
  const tool = getToolProps(def.id);
  const food = getFoodProps(def.id);

  if (armor) {
    return `护甲 +${armor.defense}`;
  }
  if (tool) {
    return `工具 · ${tool.speedMult}×`;
  }
  if (isPotionItem(def.id)) {
    return '药水';
  }
  if (food) {
    return food.isDrink ? '饮品' : `饱食 +${food.nutrition}`;
  }
  if (isItemOnly(def.id)) {
    if (def.id === BlockId.AXOLOTL_BUCKET) {
      return '生物水桶';
    }
    if (def.category === 'brewing') {
      return '酿造材料';
    }
    return getMaxStackSize(def.id) === 1 ? '装备' : '材料';
  }
  if (def.waxed) {
    return '涂蜡';
  }
  if (def.category === 'copper') {
    return '铜器';
  }
  if (def.category === 'caves') {
    return def.lightEmission > 0 ? `洞穴 · 光${def.lightEmission}` : '洞穴';
  }
  if (def.category === 'redstone') {
    return '红石';
  }
  if (def.category === 'nature') {
    return def.lightEmission > 0 ? `自然 · 光${def.lightEmission}` : '自然';
  }
  if (def.lightEmission > 0) {
    return `光照 ${def.lightEmission}`;
  }
  return `#${def.id}`;
}

export class CreativeCatalogPanel {
  private readonly scope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly host: CatalogPanelHost;
  private readonly elements: CatalogPanelElements;
  private activeCatalogFilter: CatalogFilter = 'all';
  private catalogSearchQuery = '';
  private noticeScope: HudEventScope;
  private filtersScope: HudEventScope;
  private cardsScope: HudEventScope;

  constructor(
    parentScope: HudEventScope,
    inventory: Inventory,
    host: CatalogPanelHost,
    elements: CatalogPanelElements,
  ) {
    this.scope = parentScope.createChild();
    this.inventory = inventory;
    this.host = host;
    this.elements = elements;
    this.noticeScope = this.scope.createChild();
    this.filtersScope = this.scope.createChild();
    this.cardsScope = this.scope.createChild();

    this.scope.bind(this.elements.catalogSearchEl, 'input', () => {
      this.catalogSearchQuery = normalizeCatalogSearchQuery(this.elements.catalogSearchEl.value);
      this.rebuildCatalog();
    });
    this.scope.bind(this.elements.catalogSearchEl, 'keydown', (e) => {
      if (e.code !== 'Escape') {
        e.stopPropagation();
      }
    });
  }

  public initialize(): void {
    this.updateCatalogNotice();
    this.rebuildFilters();
    this.rebuildCatalog();
  }

  public setFilter(filter: CatalogFilter): void {
    this.activeCatalogFilter = filter;
    this.rebuildFilters();
    this.rebuildCatalog();
  }

  public onGameModeChanged(): void {
    this.updateCatalogNotice();
    this.rebuildCatalog();
  }

  public updateCatalogNotice(): void {
    this.noticeScope.dispose();
    this.noticeScope = this.scope.createChild();

    const totalCount = getAllCatalogEntries().filter((def) => !def.hiddenFromCatalog).length;
    if (this.host.getGameMode() === 'creative') {
      this.elements.catalogNotice.innerHTML = `
        <span>创造模式已启用 — 点击任意方块或物品即可获取至快捷栏 (共 ${totalCount} 项)</span>
      `;
    } else {
      this.elements.catalogNotice.innerHTML = `
        <span>当前为生存模式，切换至创造模式可无限获取全部 ${totalCount} 项方块与物品</span>
        <button type="button" class="wc-btn wc-btn-sm" data-role="switch-creative">切换创造</button>
      `;
      const btn = this.elements.catalogNotice.querySelector(
        '[data-role="switch-creative"]',
      ) as HTMLButtonElement | null;
      if (btn) {
        this.noticeScope.bind(btn, 'click', () => {
          this.host.onRequestGameModeChange?.('creative');
        });
      }
    }
  }

  public rebuildFilters(): void {
    this.filtersScope.dispose();
    this.filtersScope = this.scope.createChild();

    const tabs: Array<{ id: CatalogFilter; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'building', label: '建筑' },
      { id: 'nature', label: '自然地形' },
      { id: 'redstone', label: '红石机关' },
      { id: 'copper', label: '铜器' },
      { id: 'caves', label: '洞穴' },
      { id: 'tools', label: '工具' },
      { id: 'combat', label: '护甲战斗' },
      { id: 'food', label: '食物' },
      { id: 'brewing', label: '酿造药水' },
      { id: 'materials', label: '材料' },
    ];

    this.elements.catalogFiltersEl.innerHTML = '';
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        t.id === this.activeCatalogFilter ? 'wc-filter-pill active' : 'wc-filter-pill';
      btn.textContent = t.label;
      btn.dataset.filter = t.id;
      this.filtersScope.bind(btn, 'click', () => this.setFilter(t.id));
      this.elements.catalogFiltersEl.appendChild(btn);
    }
  }

  private matchesCatalogFilter(def: BlockDef): boolean {
    return matchesCatalogFilter(def, this.activeCatalogFilter, this.catalogSearchQuery);
  }

  public rebuildCatalog(): void {
    this.cardsScope.dispose();
    this.cardsScope = this.scope.createChild();

    this.elements.catalogGrid.innerHTML = '';
    const entries = getAllCatalogEntries().filter((def) => this.matchesCatalogFilter(def));
    const isCreative = this.host.getGameMode() === 'creative';
    const iconDataUrls = this.host.getIconDataUrls();

    if (entries.length === 0) {
      this.elements.catalogGrid.innerHTML = `<div class="wc-catalog-empty">未找到匹配的方块或物品</div>`;
      return;
    }

    for (const def of entries) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = isCreative ? 'wc-catalog-card' : 'wc-catalog-card locked';
      card.appendChild(createSlotIconElement(def, iconDataUrls));

      const nameEl = document.createElement('span');
      nameEl.className = 'wc-catalog-name';
      nameEl.textContent = def.displayName;

      const subEl = document.createElement('span');
      subEl.className = 'wc-catalog-sub';
      subEl.textContent = getCatalogItemSubLabel(def);

      card.append(nameEl, subEl);
      this.cardsScope.bind(card, 'click', () => {
        if (this.host.getGameMode() !== 'creative') {
          this.host.showToast('请先切换至创造模式以从图鉴无限获取方块与工具', 'info', 2200);
          return;
        }
        const heldSlotIndex = this.host.getHeldSlotIndex();
        const targetSlot = heldSlotIndex !== null ? heldSlotIndex : undefined;
        const granted = getMaxStackSize(def.id);
        this.inventory.giveCreativeBlock(def.id, targetSlot);
        this.host.clearHeldSlotAfterGrant();
        this.host.showItemNameToast(
          granted > 1 ? `${def.displayName} ×${granted}` : def.displayName,
        );
      });

      this.elements.catalogGrid.appendChild(card);
    }
  }

  public dispose(): void {
    this.scope.dispose();
  }
}
