import type {
  CraftingIngredient,
  CraftingRecipe,
  GameMode,
} from '../../core/types';
import type { Inventory } from '../../player/Inventory';
import { BlockId, getBlockDef, type BlockId as BlockIdType } from '../../voxel/BlockRegistry';
import { HudEventScope } from './HudEventScope';
import { createSlotIconElement } from './HudSlotView';
import type { CraftingFilter, CraftingProvider } from './HudTypes';

type ExtendedCraftingIngredient = CraftingIngredient & {
  acceptAnyOf?: readonly number[];
  label?: string;
};

type ExtendedCraftingRecipe = CraftingRecipe & {
  requiresCraftingTable?: boolean;
  isSmeltingOnly?: boolean;
};

export interface CraftingPanelElements {
  craftNoticeEl: HTMLDivElement;
  craftFiltersEl: HTMLDivElement;
  craftListEl: HTMLDivElement;
  craftDetailEl: HTMLDivElement;
}

export interface CraftingPanelHost {
  getGameMode: () => GameMode;
  isCraftingTableOpen: () => boolean;
  getIconDataUrls: () => ReadonlyMap<BlockIdType, string>;
  showToast: (
    message: string,
    variant?: 'info' | 'success' | 'error',
    durationMs?: number,
  ) => void;
}

export function isSmeltingOnlyRecipe(recipe: CraftingRecipe): boolean {
  const ext = recipe as ExtendedCraftingRecipe;
  return ext.isSmeltingOnly === true || recipe.category === 'smelting';
}

export function requiresCraftingTableRecipe(recipe: CraftingRecipe): boolean {
  const ext = recipe as ExtendedCraftingRecipe;
  return ext.requiresCraftingTable === true;
}

export function getRecipeLockState(
  recipe: CraftingRecipe,
  gameMode: GameMode,
  craftingTableOpen: boolean,
): {
  locked: boolean;
  reason?: 'smelting' | 'crafting_table';
  badge?: string;
  detailNotice?: string;
} {
  if (gameMode === 'creative') {
    return { locked: false };
  }
  if (isSmeltingOnlyRecipe(recipe)) {
    return {
      locked: true,
      reason: 'smelting',
      badge: '需用熔炉',
      detailNotice: '需使用熔炉/高炉/烟熏炉进行冶炼（生存模式下此页仅作配方图鉴参考）',
    };
  }
  if (requiresCraftingTableRecipe(recipe) && !craftingTableOpen) {
    return {
      locked: true,
      reason: 'crafting_table',
      badge: '需要工作台',
      detailNotice: '需要工作台 — 请放置并右键点击工作台以解锁 3×3 合成配方',
    };
  }
  return { locked: false };
}

export function matchesCraftingFilter(
  recipe: CraftingRecipe,
  filter: CraftingFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'tools_smelting') {
    return recipe.category === 'smelting' || recipe.category === 'tools';
  }
  return recipe.category === filter;
}

export class CraftingPanel {
  private readonly scope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly host: CraftingPanelHost;
  private readonly elements: CraftingPanelElements;
  private craftingProvider: CraftingProvider | null;
  private activeCraftingFilter: CraftingFilter = 'all';
  private selectedRecipeId: string | null = null;
  private filtersScope: HudEventScope;
  private listScope: HudEventScope;
  private detailScope: HudEventScope;

  constructor(
    parentScope: HudEventScope,
    inventory: Inventory,
    host: CraftingPanelHost,
    elements: CraftingPanelElements,
    craftingProvider: CraftingProvider | null,
  ) {
    this.scope = parentScope.createChild();
    this.inventory = inventory;
    this.host = host;
    this.elements = elements;
    this.craftingProvider = craftingProvider;
    this.filtersScope = this.scope.createChild();
    this.listScope = this.scope.createChild();
    this.detailScope = this.scope.createChild();
  }

  public setProvider(provider: CraftingProvider): void {
    this.craftingProvider = provider;
    this.render();
  }

  public setFilter(filter: CraftingFilter): void {
    this.activeCraftingFilter = filter;
    this.rebuildFilters();
    this.render();
  }

  public rebuildFilters(): void {
    this.filtersScope.dispose();
    this.filtersScope = this.scope.createChild();

    const filters: Array<{ id: CraftingFilter; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'building', label: '建筑' },
      { id: 'tools', label: '工具' },
      { id: 'armor', label: '护甲' },
      { id: 'food', label: '食物' },
      { id: 'brewing', label: '酿造' },
      { id: 'copper', label: '铜块' },
      { id: 'caves', label: '洞穴' },
      { id: 'redstone', label: '红石' },
      { id: 'smelting', label: '冶炼' },
    ];
    this.elements.craftFiltersEl.innerHTML = '';
    for (const f of filters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        f.id === this.activeCraftingFilter ? 'wc-filter-pill active' : 'wc-filter-pill';
      btn.textContent = f.label;
      btn.dataset.craftFilter = f.id;
      this.filtersScope.bind(btn, 'click', () => this.setFilter(f.id));
      this.elements.craftFiltersEl.appendChild(btn);
    }
  }

  public render(): void {
    this.listScope.dispose();
    this.detailScope.dispose();
    this.listScope = this.scope.createChild();
    this.detailScope = this.scope.createChild();

    this.updateCraftingContextBanner();
    this.elements.craftListEl.innerHTML = '';
    if (!this.craftingProvider) {
      this.elements.craftDetailEl.innerHTML = `<div class="wc-craft-empty">合成系统尚未加载</div>`;
      return;
    }

    const recipes = this.craftingProvider
      .getRecipes()
      .filter((r) => matchesCraftingFilter(r, this.activeCraftingFilter));

    if (recipes.length === 0) {
      this.elements.craftDetailEl.innerHTML = `<div class="wc-craft-empty">该分类暂无配方</div>`;
      return;
    }

    const scored = recipes.map((r, index) => {
      const lock = this.getRecipeLockState(r);
      const max = this.computeRecipeMaxCraftable(r);
      const craftableNow = !lock.locked && max > 0;
      const bucket = craftableNow ? 0 : !lock.locked ? 1 : 2;
      return { recipe: r, max, lock, craftableNow, bucket, index };
    });
    scored.sort((a, b) => a.bucket - b.bucket || a.index - b.index);

    const selectedEntry =
      scored.find((entry) => entry.recipe.id === this.selectedRecipeId) ?? scored[0];
    const selected = selectedEntry.recipe;
    this.selectedRecipeId = selected.id;

    const iconDataUrls = this.host.getIconDataUrls();
    for (const { recipe, max, lock, craftableNow } of scored) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'wc-craft-item';
      row.dataset.recipeId = recipe.id;
      if (recipe.id === selected.id) row.classList.add('selected');
      if (craftableNow) row.classList.add('craftable');
      if (lock.locked) row.classList.add('locked');

      const outDef = getBlockDef(recipe.output.blockId);
      const iconWrap = document.createElement('div');
      iconWrap.className = 'wc-craft-item-icon';
      iconWrap.appendChild(createSlotIconElement(outDef, iconDataUrls));

      const info = document.createElement('div');
      info.className = 'wc-craft-item-info';
      const subExtra = lock.locked
        ? ` · <span class="wc-craft-lock-tag ${lock.reason ?? ''}">${lock.badge}</span>`
        : max > 0
          ? ` · 可做 ${max}`
          : '';
      info.innerHTML = `
        <div class="wc-craft-item-name">${recipe.name}</div>
        <div class="wc-craft-item-sub">产出 ×${recipe.output.count}${subExtra}</div>
      `;

      row.append(iconWrap, info);
      this.listScope.bind(row, 'click', () => {
        this.selectedRecipeId = recipe.id;
        this.render();
      });
      this.elements.craftListEl.appendChild(row);
    }

    this.renderCraftingDetail(selected);
  }

  private getRecipeLockState(recipe: CraftingRecipe): ReturnType<typeof getRecipeLockState> {
    return getRecipeLockState(
      recipe,
      this.host.getGameMode(),
      this.host.isCraftingTableOpen(),
    );
  }

  private countIngredientAvailable(ing: CraftingIngredient): number {
    const ext = ing as ExtendedCraftingIngredient;
    if (Array.isArray(ext.acceptAnyOf) && ext.acceptAnyOf.length > 0) {
      const seen = new Set<number>();
      let total = 0;
      for (const id of ext.acceptAnyOf) {
        if (seen.has(id)) continue;
        seen.add(id);
        total += this.inventory.countItem(id);
      }
      return total;
    }
    return this.inventory.countItem(ing.blockId);
  }

  private getIngredientDisplayName(ing: CraftingIngredient): string {
    const ext = ing as ExtendedCraftingIngredient;
    if (ext.label && ext.label.trim().length > 0) {
      return ext.label.trim();
    }
    if (Array.isArray(ext.acceptAnyOf) && ext.acceptAnyOf.length > 1) {
      const set = new Set(ext.acceptAnyOf);
      if (
        set.has(BlockId.OAK_PLANKS) &&
        (set.has(BlockId.BIRCH_PLANKS) || set.has(BlockId.SPRUCE_PLANKS))
      ) {
        return '任意木板';
      }
      if (
        set.has(BlockId.OAK_LOG) &&
        (set.has(BlockId.BIRCH_LOG) || set.has(BlockId.SPRUCE_LOG))
      ) {
        return '任意原木';
      }
      return `${getBlockDef(ing.blockId).displayName} 等`;
    }
    return getBlockDef(ing.blockId).displayName;
  }

  private updateCraftingContextBanner(): void {
    this.elements.craftNoticeEl.classList.remove('table-connected', 'creative-mode');
    if (this.host.getGameMode() === 'creative') {
      this.elements.craftNoticeEl.classList.add('creative-mode');
      this.elements.craftNoticeEl.textContent =
        '创造模式 — 全部随身、工作台及冶炼配方均开放直接合成';
    } else if (this.host.isCraftingTableOpen()) {
      this.elements.craftNoticeEl.classList.add('table-connected');
      this.elements.craftNoticeEl.textContent =
        '工作台 (3×3) 已开启 — 可合成全部工作台配方 · 冶炼请使用熔炉/高炉/烟熏炉';
    } else {
      this.elements.craftNoticeEl.textContent =
        '随身合成 (2×2) — 3×3 配方需要工作台 · 冶炼配方需使用熔炉/高炉/烟熏炉';
    }
  }

  private computeRecipeMaxCraftable(recipe: CraftingRecipe): number {
    if (this.craftingProvider?.maxCraftable) {
      return this.craftingProvider.maxCraftable(recipe);
    }
    let limit = Number.POSITIVE_INFINITY;
    for (const ing of recipe.ingredients) {
      if (ing.count <= 0) continue;
      const have = this.countIngredientAvailable(ing);
      limit = Math.min(limit, Math.floor(have / ing.count));
    }
    return Number.isFinite(limit) ? Math.max(0, limit) : 0;
  }

  private renderCraftingDetail(recipe: CraftingRecipe): void {
    const iconDataUrls = this.host.getIconDataUrls();
    const outDef = getBlockDef(recipe.output.blockId);
    const maxTimes = this.computeRecipeMaxCraftable(recipe);
    const lock = this.getRecipeLockState(recipe);
    const catLabels: Record<CraftingRecipe['category'], string> = {
      building: '基础建筑',
      tools: '工具装备',
      armor: '护甲防具',
      food: '食物料理',
      brewing: '酿造药水',
      copper: '铜块工艺',
      caves: '洞穴工艺',
      redstone: '红石元件',
      smelting: '熔炉冶炼',
    };

    this.elements.craftDetailEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'wc-craft-detail-head';
    const outIconBox = document.createElement('div');
    outIconBox.className = 'wc-craft-output-box';
    outIconBox.appendChild(createSlotIconElement(outDef, iconDataUrls));

    const titleWrap = document.createElement('div');
    const lockBadgeHtml = lock.locked
      ? ` <span class="wc-craft-lock-pill ${lock.reason ?? ''}">${lock.badge}</span>`
      : '';
    titleWrap.innerHTML = `
      <div class="wc-craft-detail-title">${recipe.name}${lockBadgeHtml}</div>
      <div class="wc-craft-detail-meta">${catLabels[recipe.category]} · 每次产出 ${outDef.displayName} ×${recipe.output.count}</div>
    `;
    header.append(outIconBox, titleWrap);

    const ingList = document.createElement('div');
    ingList.className = 'wc-craft-ingredients';
    for (const ing of recipe.ingredients) {
      const ingDef = getBlockDef(ing.blockId);
      const have = this.countIngredientAvailable(ing);
      const ok = have >= ing.count;
      const row = document.createElement('div');
      row.className = ok ? 'wc-craft-ing ok' : 'wc-craft-ing missing';

      const iconHolder = document.createElement('span');
      iconHolder.className = 'wc-craft-ing-icon';
      iconHolder.appendChild(createSlotIconElement(ingDef, iconDataUrls));

      const label = document.createElement('span');
      label.className = 'wc-craft-ing-name';
      label.textContent = this.getIngredientDisplayName(ing);

      const count = document.createElement('span');
      count.className = 'wc-craft-ing-count';
      count.textContent = `${have} / ${ing.count}`;

      row.append(iconHolder, label, count);
      ingList.appendChild(row);
    }

    const actions = document.createElement('div');
    actions.className = 'wc-craft-actions';

    const craftOneBtn = document.createElement('button');
    craftOneBtn.type = 'button';
    craftOneBtn.className = 'wc-btn wc-btn-primary wc-btn-sm';
    craftOneBtn.textContent = lock.locked
      ? lock.reason === 'smelting'
        ? '需使用熔炉/高炉/烟熏炉'
        : '需要工作台'
      : '合成 ×1';
    craftOneBtn.disabled = lock.locked || maxTimes <= 0;
    this.detailScope.bind(craftOneBtn, 'click', () => {
      if (!this.craftingProvider || lock.locked) return;
      const done = this.craftingProvider.craft(recipe.id, 1);
      if (done > 0) {
        this.host.showToast(
          `已合成 ${outDef.displayName} ×${done * recipe.output.count}`,
          'success',
          1800,
        );
      }
      this.render();
    });

    const craftAllBtn = document.createElement('button');
    craftAllBtn.type = 'button';
    craftAllBtn.className = 'wc-btn wc-btn-sm';
    craftAllBtn.textContent = lock.locked
      ? '仅作图鉴参考'
      : maxTimes > 1
        ? `全部合成 (×${maxTimes})`
        : '全部合成';
    craftAllBtn.disabled = lock.locked || maxTimes <= 0;
    this.detailScope.bind(craftAllBtn, 'click', () => {
      if (!this.craftingProvider || lock.locked || maxTimes <= 0) return;
      const done = this.craftingProvider.craft(recipe.id, maxTimes);
      if (done > 0) {
        this.host.showToast(
          `已合成 ${outDef.displayName} ×${done * recipe.output.count}`,
          'success',
          1800,
        );
      }
      this.render();
    });

    actions.append(craftOneBtn, craftAllBtn);

    if (lock.locked && lock.detailNotice) {
      const notice = document.createElement('div');
      notice.className = `wc-craft-lock-banner ${lock.reason ?? ''}`;
      notice.textContent = lock.detailNotice;
      this.elements.craftDetailEl.append(header, ingList, notice, actions);
    } else {
      this.elements.craftDetailEl.append(header, ingList, actions);
    }
  }

  public dispose(): void {
    this.scope.dispose();
  }
}
