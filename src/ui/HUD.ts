import type {
  ContainerState,
  CraftingRecipe,
  GameMode,
  InventorySlot,
  Vec3,
} from '../core/types';
import {
  BACKPACK_SIZE,
  HOTBAR_SIZE,
  MAX_STACK_SIZE,
  type Inventory,
} from '../player/Inventory';
import {
  BlockId,
  getAllCatalogEntries,
  getBlockDef,
  getMaxStackSize,
  isBlockSolidAt,
  isCandleBlock,
  isItemOnly,
  isOxidizableCopper,
  isWaxedCopper,
  type BlockDef,
} from '../voxel/BlockRegistry';

export type InventoryTab = 'backpack' | 'crafting' | 'creative';
export type CatalogFilter = 'all' | 'building' | 'redstone' | 'copper' | 'caves';
export type CraftingFilter = 'all' | 'copper' | 'caves' | 'tools_smelting' | 'redstone';

export interface ContainerModalCallbacks {
  onContainerSlotsChange: (pos: Vec3, slots: InventorySlot[]) => void;
  onClose?: () => void;
}

export interface CraftingProvider {
  getRecipes: () => readonly CraftingRecipe[];
  canCraft?: (recipe: CraftingRecipe) => boolean;
  maxCraftable?: (recipe: CraftingRecipe) => number;
  /** Crafts `recipeId` up to `times` times; returns actual crafts completed. */
  craft: (recipeId: string, times?: number) => number;
}

export interface HUDOptions {
  inventory: Inventory;
  iconDataUrls?: ReadonlyMap<BlockId, string>;
  gameMode?: GameMode;
  craftingProvider?: CraftingProvider;
  wearingSnowBoots?: boolean;
  onInventoryToggle?: (open: boolean) => void;
  onRequestGameModeChange?: (mode: GameMode) => void;
  onToggleSnowBoots?: (wearing: boolean) => void;
}

interface HeldSlotRef {
  area: 'player' | 'container';
  index: number;
}

const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Returns a contextual Chinese interaction hint for Phase 3 Copper & Phase 4 Cave
 * items/tools (`SPYGLASS`, `HONEYCOMB`, `COPPER_AXE`, `FLINT_AND_STEEL`, `TORCH` on candle,
 * matching `CANDLE*` stacking, `GLOW_BERRIES` ceiling planting, `AXOLOTL_BUCKET`),
 * or `null` if not applicable.
 */
export function getCopperItemInteractionHint(
  heldItemId: BlockId | number,
  targetBlockId: BlockId | number | null,
  targetMeta = 0,
  faceNormal?: Vec3,
): string | null {
  if (heldItemId === BlockId.SPYGLASS) {
    return '长按右键 望远镜缩放 (4.5×)';
  }
  if (targetBlockId === null || targetBlockId === BlockId.AIR) {
    return null;
  }
  if (heldItemId === BlockId.HONEYCOMB && isOxidizableCopper(targetBlockId)) {
    return '右键 涂蜡防氧化';
  }
  if (heldItemId === BlockId.COPPER_AXE) {
    if (isWaxedCopper(targetBlockId)) {
      return '右键 刮除涂蜡';
    }
    if (
      isOxidizableCopper(targetBlockId) &&
      getBlockDef(targetBlockId).prevOxidationId !== undefined
    ) {
      return '右键 刮除一层氧化';
    }
  }
  // Phase 4 Candle ignition & stacking hints
  if (isCandleBlock(targetBlockId)) {
    const lit = (targetMeta & 0x04) !== 0;
    const count = (targetMeta & 0x03) + 1;
    if ((heldItemId === BlockId.FLINT_AND_STEEL || heldItemId === BlockId.TORCH) && !lit) {
      return '右键 点燃蜡烛';
    }
    if (isCandleBlock(heldItemId) && heldItemId === targetBlockId && count < 4) {
      return `右键 叠放蜡烛 (${count}→${count + 1})`;
    }
    if (lit) {
      return '右键 熄灭蜡烛';
    }
  }
  // Phase 4 Glow Berries planting & Cave Vines harvesting hints
  if (
    heldItemId === BlockId.GLOW_BERRIES &&
    faceNormal &&
    faceNormal[1] < 0 &&
    isBlockSolidAt(targetBlockId, targetMeta)
  ) {
    return '右键 倒挂种植洞穴藤蔓';
  }
  if (targetBlockId === BlockId.CAVE_VINES && (targetMeta & 0x01) !== 0) {
    return '右键 采摘发光浆果';
  }
  if (heldItemId === BlockId.AXOLOTL_BUCKET) {
    return '右键 放置美西螈';
  }
  return null;
}

/** Alias covering both Phase 3 Copper and Phase 4 Caves & Cliffs contextual item hints. */
export const getItemInteractionHint = getCopperItemInteractionHint;

/** Computes comparator redstone fullness signal (0..15) for a container's slots. */
function computeContainerComparatorSignal(slots: readonly InventorySlot[]): number {
  if (slots.length === 0) return 0;
  let total = 0;
  for (const s of slots) {
    if (s.blockId !== BlockId.AIR && s.count > 0) {
      total += s.count;
    }
  }
  if (total <= 0) return 0;
  const maxCapacity = slots.length * MAX_STACK_SIZE;
  return Math.min(15, Math.floor((total / maxCapacity) * 14) + 1);
}

/**
 * In-game HUD, Spyglass Optical Overlay, Inventory/Crafting/Catalog Modal, and Container Modal:
 * - Center crosshair + radial copper mining ring + interactive/copper tool hint prompt
 * - Spyglass 4.5× artisanal brushed-brass & verdigris optical reticle overlay
 * - Underwater translucent vignette
 * - Top-left Game Mode badge (生存 / 创造) + flight/sneak indicators
 * - Top-center notification toast
 * - Bottom 9-slot hotbar with isometric block & tool icons, stack counts, and Chinese name toast
 * - Press `E` modal:
 *   - 27-slot backpack + 9-slot hotbar swap UI + Snow Boots equipment toggle badge
 *   - `合成与冶炼` Crafting & Smelting split-view tab (铜块工艺 / 洞穴工艺 / 冶炼与工具 / 红石元件)
 *   - `创造方块图鉴` categorized catalog (`全部 / 基础建筑 / 红石机关 / 铜器建筑 / 洞穴生态`) including item-only tools
 * - Container modal: Chest (27 slots, 9×3) & Hopper (5 slots, 5×1)
 */
export class HUD {
  private readonly root: HTMLElement;
  private readonly inventory: Inventory;
  private readonly onInventoryToggle?: (open: boolean) => void;
  private readonly onRequestGameModeChange?: (mode: GameMode) => void;
  private readonly onToggleSnowBoots?: (wearing: boolean) => void;
  private readonly unsubInventory: () => void;

  private iconDataUrls: ReadonlyMap<BlockId, string>;
  private gameMode: GameMode;
  private craftingProvider: CraftingProvider | null;
  private wearingSnowBoots = false;
  private freezeProgress = 0;

  // Persistent HUD DOM elements
  private readonly underwaterOverlay: HTMLDivElement;
  private readonly freezeOverlay: HTMLDivElement;
  private readonly spyglassOverlay: HTMLDivElement;
  private readonly crosshairWrap: HTMLDivElement;
  private readonly miningRingSvg: SVGSVGElement;
  private readonly miningRingFg: SVGCircleElement;
  private readonly interactHintEl: HTMLDivElement;
  private readonly modeBadge: HTMLDivElement;
  private readonly modeBadgeText: HTMLSpanElement;
  private readonly flightBadge: HTMLDivElement;
  private readonly sneakBadge: HTMLDivElement;
  private readonly snowBootsHudBadge: HTMLDivElement;
  private readonly freezeBadge: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly itemToastEl: HTMLDivElement;
  private readonly hotbarEl: HTMLDivElement;
  private readonly hotbarSlots: HTMLDivElement[] = [];

  // Inventory, Crafting & Creative Catalog Modal DOM elements
  private readonly invBackdrop: HTMLDivElement;
  private readonly backpackTabBtn: HTMLButtonElement;
  private readonly craftingTabBtn: HTMLButtonElement;
  private readonly creativeTabBtn: HTMLButtonElement;
  private readonly backpackPane: HTMLDivElement;
  private readonly craftingPane: HTMLDivElement;
  private readonly creativePane: HTMLDivElement;
  private readonly snowBootsToggleBtn: HTMLButtonElement;
  private readonly snowBootsIconHost: HTMLSpanElement;
  private readonly snowBootsStatusEl: HTMLSpanElement;
  private readonly snowBootsHintEl: HTMLSpanElement;
  private readonly modalBackpackSlots: HTMLDivElement[] = [];
  private readonly modalHotbarSlots: HTMLDivElement[] = [];
  private readonly catalogFiltersEl: HTMLDivElement;
  private readonly catalogGrid: HTMLDivElement;
  private readonly catalogNotice: HTMLDivElement;

  // Crafting tab sub-elements
  private readonly craftFiltersEl: HTMLDivElement;
  private readonly craftListEl: HTMLDivElement;
  private readonly craftDetailEl: HTMLDivElement;

  // Chest / Hopper Container Modal DOM elements
  private readonly containerBackdrop: HTMLDivElement;
  private readonly containerTitleEl: HTMLSpanElement;
  private readonly containerMetaEl: HTMLSpanElement;
  private readonly containerGridEl: HTMLDivElement;
  private readonly containerBackpackSlots: HTMLDivElement[] = [];
  private readonly containerHotbarSlots: HTMLDivElement[] = [];
  private containerSlotsEls: HTMLDivElement[] = [];

  private readonly tooltipEl: HTMLDivElement;

  private inventoryOpen = false;
  private spyglassActive = false;
  private crosshairRequestedVisible = true;
  private activeTab: InventoryTab = 'backpack';
  private activeCatalogFilter: CatalogFilter = 'all';
  private activeCraftingFilter: CraftingFilter = 'all';
  private selectedRecipeId: string | null = null;
  private heldSlotIndex: number | null = null;

  private containerState: ContainerState | null = null;
  private containerCallbacks: ContainerModalCallbacks | null = null;
  private containerHeldRef: HeldSlotRef | null = null;

  private lastSelectedIdx = -1;
  private lastSelectedBlockId: number = BlockId.AIR;
  private lastInteractHint = '';

  private itemToastTimer: number | null = null;
  private toastTimer: number | null = null;

  constructor(root: HTMLElement, options: HUDOptions) {
    this.root = root;
    this.inventory = options.inventory;
    this.iconDataUrls = options.iconDataUrls ?? new Map();
    this.gameMode = options.gameMode ?? 'survival';
    this.craftingProvider = options.craftingProvider ?? null;
    this.wearingSnowBoots = options.wearingSnowBoots ?? false;
    this.onInventoryToggle = options.onInventoryToggle;
    this.onRequestGameModeChange = options.onRequestGameModeChange;
    this.onToggleSnowBoots = options.onToggleSnowBoots;

    // 1. Underwater overlay
    this.underwaterOverlay = document.createElement('div');
    this.underwaterOverlay.className = 'wc-underwater-overlay';
    this.root.appendChild(this.underwaterOverlay);

    // 1b. Phase 4 Powder Snow crystalline frost/freeze radial vignette overlay
    this.freezeOverlay = document.createElement('div');
    this.freezeOverlay.className = 'wc-freeze-overlay';
    this.freezeOverlay.dataset.role = 'freeze-overlay';
    this.freezeOverlay.innerHTML = `
      <svg class="wc-freeze-crystals" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <radialGradient id="wc-frost-edge" cx="50%" cy="50%" r="72%">
            <stop offset="52%" stop-color="rgba(180,232,255,0)" />
            <stop offset="82%" stop-color="rgba(165,222,250,0.28)" />
            <stop offset="100%" stop-color="rgba(220,246,255,0.72)" />
          </radialGradient>
        </defs>
        <rect x="0" y="0" width="100" height="100" fill="url(#wc-frost-edge)" />
        <g stroke="rgba(232,248,255,0.68)" stroke-width="0.35" fill="none">
          <polyline points="0,12 6,8 10,2 14,0" />
          <polyline points="0,6 4,4 7,0" />
          <polyline points="100,12 94,8 90,2 86,0" />
          <polyline points="100,6 96,4 93,0" />
          <polyline points="0,88 6,92 10,98 14,100" />
          <polyline points="0,94 4,96 7,100" />
          <polyline points="100,88 94,92 90,98 86,100" />
          <polyline points="100,94 96,96 93,100" />
        </g>
      </svg>
    `;
    this.root.appendChild(this.freezeOverlay);

    // 2. Spyglass 4.5× artisanal brass & verdigris optical reticle overlay
    this.spyglassOverlay = document.createElement('div');
    this.spyglassOverlay.className = 'wc-spyglass-overlay';
    this.spyglassOverlay.innerHTML = `
      <div class="wc-spyglass-aperture">
        <div class="wc-spyglass-bezel"></div>
        <div class="wc-spyglass-verdigris-ring"></div>
        <svg class="wc-spyglass-reticle" viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="88" fill="none" stroke="rgba(223,154,87,0.42)" stroke-width="0.9" stroke-dasharray="3 5" />
          <circle cx="100" cy="100" r="42" fill="none" stroke="rgba(106,178,162,0.38)" stroke-width="0.7" />
          <line x1="16" y1="100" x2="86" y2="100" stroke="rgba(242,236,225,0.68)" stroke-width="0.9" />
          <line x1="114" y1="100" x2="184" y2="100" stroke="rgba(242,236,225,0.68)" stroke-width="0.9" />
          <line x1="100" y1="16" x2="100" y2="86" stroke="rgba(242,236,225,0.68)" stroke-width="0.9" />
          <line x1="100" y1="114" x2="100" y2="184" stroke="rgba(242,236,225,0.68)" stroke-width="0.9" />
          <line x1="56" y1="96" x2="56" y2="104" stroke="rgba(223,154,87,0.75)" stroke-width="0.9" />
          <line x1="72" y1="97.5" x2="72" y2="102.5" stroke="rgba(223,154,87,0.75)" stroke-width="0.8" />
          <line x1="128" y1="97.5" x2="128" y2="102.5" stroke="rgba(223,154,87,0.75)" stroke-width="0.8" />
          <line x1="144" y1="96" x2="144" y2="104" stroke="rgba(223,154,87,0.75)" stroke-width="0.9" />
          <line x1="96" y1="56" x2="104" y2="56" stroke="rgba(223,154,87,0.75)" stroke-width="0.9" />
          <line x1="97.5" y1="72" x2="102.5" y2="72" stroke="rgba(223,154,87,0.75)" stroke-width="0.8" />
          <line x1="97.5" y1="128" x2="102.5" y2="128" stroke="rgba(223,154,87,0.75)" stroke-width="0.8" />
          <line x1="96" y1="144" x2="104" y2="144" stroke="rgba(223,154,87,0.75)" stroke-width="0.9" />
          <circle cx="100" cy="100" r="2.2" fill="none" stroke="rgba(246,213,168,0.9)" stroke-width="1" />
        </svg>
        <div class="wc-spyglass-label">4.5× 铜制望远镜</div>
      </div>
    `;
    this.root.appendChild(this.spyglassOverlay);

    // 3. Center crosshair + mining progress SVG ring + interaction hint prompt
    this.crosshairWrap = document.createElement('div');
    this.crosshairWrap.className = 'wc-crosshair-wrap';
    this.crosshairWrap.innerHTML = `
      <div class="wc-crosshair"></div>
      <svg class="wc-mining-ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle class="wc-mining-ring-bg" cx="22" cy="22" r="${RING_RADIUS}"></circle>
        <circle class="wc-mining-ring-fg" cx="22" cy="22" r="${RING_RADIUS}"
          stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
          stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}"></circle>
      </svg>
    `;
    this.root.appendChild(this.crosshairWrap);
    this.miningRingSvg = this.crosshairWrap.querySelector('.wc-mining-ring') as SVGSVGElement;
    this.miningRingFg = this.crosshairWrap.querySelector('.wc-mining-ring-fg') as SVGCircleElement;

    this.interactHintEl = document.createElement('div');
    this.interactHintEl.className = 'wc-interact-hint';
    this.root.appendChild(this.interactHintEl);

    // 4. Top-left status badges
    const topLeft = document.createElement('div');
    topLeft.className = 'wc-hud-top-left';

    this.modeBadge = document.createElement('div');
    this.modeBadge.className = 'wc-badge survival';
    this.modeBadge.innerHTML = `<span class="wc-badge-dot"></span><span data-role="mode-label">生存</span>`;
    this.modeBadgeText = this.modeBadge.querySelector('[data-role="mode-label"]') as HTMLSpanElement;

    this.flightBadge = document.createElement('div');
    this.flightBadge.className = 'wc-badge flight hidden';
    this.flightBadge.textContent = '飞行中';

    this.sneakBadge = document.createElement('div');
    this.sneakBadge.className = 'wc-badge sneak hidden';
    this.sneakBadge.textContent = '潜行';

    this.snowBootsHudBadge = document.createElement('div');
    this.snowBootsHudBadge.className = 'wc-badge snowboots hidden';
    this.snowBootsHudBadge.textContent = '防陷雪靴';

    this.freezeBadge = document.createElement('div');
    this.freezeBadge.className = 'wc-badge freeze hidden';
    this.freezeBadge.dataset.role = 'freeze-badge';
    this.freezeBadge.textContent = '❄ 严寒 0%';

    topLeft.append(
      this.modeBadge,
      this.flightBadge,
      this.sneakBadge,
      this.snowBootsHudBadge,
      this.freezeBadge,
    );
    this.root.appendChild(topLeft);

    // 5. Top-center general toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'wc-toast';
    this.root.appendChild(this.toastEl);

    // 6. Bottom 9-slot hotbar + item name toast
    const hotbarWrap = document.createElement('div');
    hotbarWrap.className = 'wc-hotbar-wrap';

    this.itemToastEl = document.createElement('div');
    this.itemToastEl.className = 'wc-item-toast';

    this.hotbarEl = document.createElement('div');
    this.hotbarEl.className = 'wc-hotbar';
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const slotEl = document.createElement('div');
      slotEl.className = 'wc-slot';
      slotEl.dataset.slotIndex = String(i);
      slotEl.addEventListener('click', () => {
        this.inventory.selectHotbar(i);
      });
      this.hotbarEl.appendChild(slotEl);
      this.hotbarSlots.push(slotEl);
    }

    const hintsEl = document.createElement('div');
    hintsEl.className = 'wc-hotbar-hints';
    hintsEl.textContent = 'E 背包/雪靴/合成/图鉴 · F3 调试 · P 暂停红石 · L 雷击 · ESC 菜单';

    hotbarWrap.append(this.itemToastEl, this.hotbarEl, hintsEl);
    this.root.appendChild(hotbarWrap);

    // 7. Inventory, Crafting & Creative Catalog Modal (Key E)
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
            <span>点击交换 · Shift+点击快速转移</span>
          </div>
          <div class="wc-inv-grid" data-grid="backpack"></div>
        </div>
        <div data-pane="crafting" style="display: none;">
          <div class="wc-catalog-filters" data-role="craft-filters" style="margin-top: 0;"></div>
          <div class="wc-crafting-split">
            <div class="wc-crafting-list" data-role="craft-list"></div>
            <div class="wc-crafting-detail" data-role="craft-detail"></div>
          </div>
        </div>
        <div data-pane="creative" style="display: none;">
          <div class="wc-catalog-notice" data-role="catalog-notice"></div>
          <div class="wc-catalog-filters" data-role="catalog-filters"></div>
          <div class="wc-catalog-grid" data-grid="catalog"></div>
        </div>
        <div>
          <div class="wc-section-label">
            <span>快捷栏 (1 - 9)</span>
            <span data-role="held-hint">选择槽位以整理</span>
          </div>
          <div class="wc-inv-grid" data-grid="modal-hotbar"></div>
        </div>
      </div>
      <div class="wc-inventory-footer">
        <span>点击任意两格交换/合并堆叠</span>
        <span>按 E 或 ESC 返回游戏</span>
      </div>
    `;

    this.invBackdrop.appendChild(panel);
    this.root.appendChild(this.invBackdrop);

    this.backpackTabBtn = panel.querySelector('[data-tab="backpack"]') as HTMLButtonElement;
    this.craftingTabBtn = panel.querySelector('[data-tab="crafting"]') as HTMLButtonElement;
    this.creativeTabBtn = panel.querySelector('[data-tab="creative"]') as HTMLButtonElement;
    this.backpackPane = panel.querySelector('[data-pane="backpack"]') as HTMLDivElement;
    this.craftingPane = panel.querySelector('[data-pane="crafting"]') as HTMLDivElement;
    this.creativePane = panel.querySelector('[data-pane="creative"]') as HTMLDivElement;
    this.snowBootsToggleBtn = panel.querySelector(
      '[data-role="snowboots-toggle"]',
    ) as HTMLButtonElement;
    this.snowBootsIconHost = panel.querySelector('[data-role="snowboots-icon"]') as HTMLSpanElement;
    this.snowBootsStatusEl = panel.querySelector(
      '[data-role="snowboots-status"]',
    ) as HTMLSpanElement;
    this.snowBootsHintEl = panel.querySelector('[data-role="snowboots-hint"]') as HTMLSpanElement;
    this.catalogFiltersEl = panel.querySelector('[data-role="catalog-filters"]') as HTMLDivElement;
    this.catalogGrid = panel.querySelector('[data-grid="catalog"]') as HTMLDivElement;
    this.catalogNotice = panel.querySelector('[data-role="catalog-notice"]') as HTMLDivElement;
    this.craftFiltersEl = panel.querySelector('[data-role="craft-filters"]') as HTMLDivElement;
    this.craftListEl = panel.querySelector('[data-role="craft-list"]') as HTMLDivElement;
    this.craftDetailEl = panel.querySelector('[data-role="craft-detail"]') as HTMLDivElement;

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

    const closeBtn = panel.querySelector('.wc-close-btn') as HTMLButtonElement;
    closeBtn.addEventListener('click', () => this.closeInventory());

    this.invBackdrop.addEventListener('click', (e) => {
      if (e.target === this.invBackdrop) {
        this.closeInventory();
      }
    });

    this.backpackTabBtn.addEventListener('click', () => this.setActiveTab('backpack'));
    this.craftingTabBtn.addEventListener('click', () => this.setActiveTab('crafting'));
    this.creativeTabBtn.addEventListener('click', () => this.setActiveTab('creative'));

    this.snowBootsToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const canEquip =
        this.gameMode === 'creative' || this.inventory.countItem(BlockId.LEATHER_BOOTS) > 0;
      if (!this.wearingSnowBoots && !canEquip) {
        this.showToast('需先拥有「防陷雪靴」（可在合成标签制作或切换创造模式）', 'info', 2400);
        return;
      }
      const next = !this.wearingSnowBoots;
      this.setWearingSnowBoots(next);
      this.onToggleSnowBoots?.(next);
    });

    // 8. Container Modal (Chest 27 slots / Hopper 5 slots)
    this.containerBackdrop = document.createElement('div');
    this.containerBackdrop.className = 'wc-inventory-backdrop hidden';

    const cPanel = document.createElement('div');
    cPanel.className = 'wc-inventory-panel wc-container-panel';
    cPanel.innerHTML = `
      <div class="wc-inventory-header">
        <div class="wc-container-heading">
          <span class="wc-container-title" data-role="container-title">储物箱</span>
          <span class="wc-container-meta" data-role="container-meta"></span>
        </div>
        <button type="button" class="wc-close-btn" data-role="container-close" title="关闭 (E/ESC)" aria-label="关闭">×</button>
      </div>
      <div class="wc-inventory-body">
        <div>
          <div class="wc-section-label">
            <span>容器槽位</span>
            <span>左键整组转移 · 右键放1个 · Shift+点击快转</span>
          </div>
          <div class="wc-inv-grid" data-grid="container-slots"></div>
        </div>
        <div>
          <div class="wc-section-label">
            <span>主背包</span>
            <span>点击选择并移入容器</span>
          </div>
          <div class="wc-inv-grid" data-grid="container-backpack"></div>
        </div>
        <div>
          <div class="wc-section-label">
            <span>快捷栏 (1 - 9)</span>
          </div>
          <div class="wc-inv-grid" data-grid="container-hotbar"></div>
        </div>
      </div>
      <div class="wc-inventory-footer">
        <span>放入或取出物品将实时通知相邻比较器与漏斗</span>
        <span>按 E 或 ESC 关闭</span>
      </div>
    `;

    this.containerBackdrop.appendChild(cPanel);
    this.root.appendChild(this.containerBackdrop);

    this.containerTitleEl = cPanel.querySelector('[data-role="container-title"]') as HTMLSpanElement;
    this.containerMetaEl = cPanel.querySelector('[data-role="container-meta"]') as HTMLSpanElement;
    this.containerGridEl = cPanel.querySelector('[data-grid="container-slots"]') as HTMLDivElement;

    const cBackpackEl = cPanel.querySelector('[data-grid="container-backpack"]') as HTMLDivElement;
    const cHotbarEl = cPanel.querySelector('[data-grid="container-hotbar"]') as HTMLDivElement;

    for (let i = 0; i < BACKPACK_SIZE; i++) {
      const el = this.createContainerPlayerSlot(HOTBAR_SIZE + i);
      cBackpackEl.appendChild(el);
      this.containerBackpackSlots.push(el);
    }
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const el = this.createContainerPlayerSlot(i);
      cHotbarEl.appendChild(el);
      this.containerHotbarSlots.push(el);
    }

    const cCloseBtn = cPanel.querySelector('[data-role="container-close"]') as HTMLButtonElement;
    cCloseBtn.addEventListener('click', () => this.closeContainer());
    this.containerBackdrop.addEventListener('click', (e) => {
      if (e.target === this.containerBackdrop) {
        this.closeContainer();
      }
    });
    cPanel.addEventListener('contextmenu', (e) => e.preventDefault());

    // 9. Floating hover tooltip
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'wc-slot-tooltip';
    this.root.appendChild(this.tooltipEl);

    // Subscribe to inventory mutations
    this.unsubInventory = this.inventory.subscribe(() => {
      this.refreshSlots(true);
      this.refreshSnowBootsUI();
      if (this.containerState) {
        this.refreshContainerModal();
      }
      if (this.inventoryOpen && this.activeTab === 'crafting') {
        this.renderCraftingTab();
      }
    });

    // Initial render
    this.setGameMode(this.gameMode);
    this.refreshSnowBootsUI();
    this.setFreezeProgress(0);
    this.rebuildCatalogFilters();
    this.rebuildCatalog();
    this.rebuildCraftingFilters();
    this.renderCraftingTab();
    this.refreshSlots(false);
  }

  public setCraftingProvider(provider: CraftingProvider): void {
    this.craftingProvider = provider;
    this.renderCraftingTab();
  }

  /**
   * Updates the translucent crystalline Powder Snow frost vignette around screen edges
   * and the subtle cold status indicator (`progress` clamped to `0..1`).
   */
  public setFreezeProgress(progress: number): void {
    const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    this.freezeProgress = clamped;

    const visible = clamped > 0.005;
    this.freezeOverlay.classList.toggle('active', visible);
    this.freezeOverlay.style.opacity = visible ? clamped.toFixed(3) : '0';
    this.freezeOverlay.style.setProperty('--wc-freeze', clamped.toFixed(3));

    if (visible) {
      const pct = Math.round(clamped * 100);
      this.freezeBadge.classList.remove('hidden');
      this.freezeBadge.classList.toggle('frozen', clamped >= 0.85);
      this.freezeBadge.textContent = clamped >= 0.85 ? `❄ 冰冻 ${pct}%` : `❄ 严寒 ${pct}%`;
    } else {
      this.freezeBadge.classList.add('hidden');
      this.freezeBadge.classList.remove('frozen');
    }
  }

  public getFreezeProgress(): number {
    return this.freezeProgress;
  }

  /** Synchronizes the Snow Boots equipment badge in the Backpack & HUD status bar. */
  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
    this.refreshSnowBootsUI();
  }

  public isWearingSnowBoots(): boolean {
    return this.wearingSnowBoots;
  }

  private refreshSnowBootsUI(): void {
    const hasBoots =
      this.gameMode === 'creative' || this.inventory.countItem(BlockId.LEATHER_BOOTS) > 0;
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
    this.snowBootsIconHost.appendChild(this.createIconElement(getBlockDef(BlockId.LEATHER_BOOTS)));

    this.snowBootsHudBadge.classList.toggle('hidden', !this.wearingSnowBoots);
  }

  /** Toggles the 4.5× brushed-brass & verdigris optical Spyglass reticle viewport mask. */
  public setSpyglassActive(active: boolean): void {
    if (this.spyglassActive === active) return;
    this.spyglassActive = active;
    this.spyglassOverlay.classList.toggle('active', active);
    this.syncCrosshairVisibility();
  }

  public isSpyglassActive(): boolean {
    return this.spyglassActive;
  }

  private syncCrosshairVisibility(): void {
    const show = this.crosshairRequestedVisible && !this.spyglassActive;
    this.crosshairWrap.classList.toggle('hidden', !show);
    if (!show) {
      this.setInteractionHint(null);
    }
  }

  private createInteractiveSlot(slotIdx: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.slotIndex = String(slotIdx);

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.heldSlotIndex = null;
        this.inventory.quickMoveSlot(slotIdx);
        this.refreshSlots(false);
        return;
      }

      if (this.heldSlotIndex === null) {
        const slot = this.inventory.getSlot(slotIdx);
        if (slot.blockId !== BlockId.AIR && slot.count > 0) {
          this.heldSlotIndex = slotIdx;
          this.refreshSlots(false);
        }
      } else if (this.heldSlotIndex === slotIdx) {
        this.heldSlotIndex = null;
        this.refreshSlots(false);
      } else {
        this.inventory.moveOrMergeSlots(this.heldSlotIndex, slotIdx);
        this.heldSlotIndex = null;
        this.refreshSlots(false);
      }
    });

    el.addEventListener('mouseenter', (e) =>
      this.showSlotDataTooltip(this.inventory.getSlot(slotIdx), e, true),
    );
    el.addEventListener('mousemove', (e) => this.moveTooltip(e));
    el.addEventListener('mouseleave', () => this.hideTooltip());

    return el;
  }

  private createContainerPlayerSlot(playerSlotIdx: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.playerSlot = String(playerSlotIdx);

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.quickTransferPlayerToContainer(playerSlotIdx);
        return;
      }
      this.handleContainerModalSlotClick({ area: 'player', index: playerSlotIdx }, false);
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.handleContainerModalSlotClick({ area: 'player', index: playerSlotIdx }, true);
    });

    el.addEventListener('mouseenter', (e) =>
      this.showSlotDataTooltip(this.inventory.getSlot(playerSlotIdx), e, false),
    );
    el.addEventListener('mousemove', (e) => this.moveTooltip(e));
    el.addEventListener('mouseleave', () => this.hideTooltip());

    return el;
  }

  private createContainerSlotElement(containerIdx: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.containerSlot = String(containerIdx);

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.quickTransferContainerToPlayer(containerIdx);
        return;
      }
      this.handleContainerModalSlotClick({ area: 'container', index: containerIdx }, false);
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.handleContainerModalSlotClick({ area: 'container', index: containerIdx }, true);
    });

    el.addEventListener('mouseenter', (e) => {
      const slot = this.containerState?.slots[containerIdx];
      if (slot) this.showSlotDataTooltip(slot, e, false);
    });
    el.addEventListener('mousemove', (e) => this.moveTooltip(e));
    el.addEventListener('mouseleave', () => this.hideTooltip());

    return el;
  }

  private getSlotByRef(ref: HeldSlotRef): InventorySlot | null {
    if (ref.area === 'player') {
      return this.inventory.getSlot(ref.index);
    }
    return this.containerState?.slots[ref.index] ?? null;
  }

  private handleContainerModalSlotClick(target: HeldSlotRef, singleItem: boolean): void {
    if (!this.containerState) return;

    if (this.containerHeldRef === null) {
      if (singleItem) return;
      const slot = this.getSlotByRef(target);
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        this.containerHeldRef = target;
        this.refreshContainerModal();
      }
      return;
    }

    const srcRef = this.containerHeldRef;
    if (srcRef.area === target.area && srcRef.index === target.index) {
      this.containerHeldRef = null;
      this.refreshContainerModal();
      return;
    }

    const srcSlot = this.getSlotByRef(srcRef);
    const dstSlot = this.getSlotByRef(target);
    if (!srcSlot || !dstSlot || srcSlot.blockId === BlockId.AIR || srcSlot.count <= 0) {
      this.containerHeldRef = null;
      this.refreshContainerModal();
      return;
    }

    const maxStack = getMaxStackSize(srcSlot.blockId);
    let containerMutated = false;

    if (singleItem) {
      const canPlaceOne =
        dstSlot.blockId === BlockId.AIR ||
        dstSlot.count <= 0 ||
        (dstSlot.blockId === srcSlot.blockId && dstSlot.count < maxStack);

      if (canPlaceOne) {
        const nextDstCount =
          dstSlot.blockId === BlockId.AIR || dstSlot.count <= 0 ? 1 : dstSlot.count + 1;
        const nextSrcCount = srcSlot.count - 1;
        const movedId = srcSlot.blockId as BlockId;

        this.writeSlotByRef(target, movedId, nextDstCount);
        this.writeSlotByRef(srcRef, nextSrcCount > 0 ? movedId : BlockId.AIR, nextSrcCount);
        containerMutated = srcRef.area === 'container' || target.area === 'container';
        if (nextSrcCount <= 0) {
          this.containerHeldRef = null;
        }
      }
    } else if (srcRef.area === 'player' && target.area === 'player') {
      this.inventory.moveOrMergeSlots(srcRef.index, target.index);
      this.containerHeldRef = null;
    } else {
      if (
        dstSlot.blockId === srcSlot.blockId &&
        dstSlot.count > 0 &&
        dstSlot.count < maxStack
      ) {
        const space = maxStack - dstSlot.count;
        const move = Math.min(space, srcSlot.count);
        const movedId = srcSlot.blockId as BlockId;
        this.writeSlotByRef(target, movedId, dstSlot.count + move);
        const left = srcSlot.count - move;
        this.writeSlotByRef(srcRef, left > 0 ? movedId : BlockId.AIR, left);
      } else {
        const prevDstId = dstSlot.blockId as BlockId;
        const prevDstCount = dstSlot.count;
        this.writeSlotByRef(target, srcSlot.blockId as BlockId, srcSlot.count);
        this.writeSlotByRef(srcRef, prevDstId, prevDstCount);
      }
      containerMutated = srcRef.area === 'container' || target.area === 'container';
      this.containerHeldRef = null;
    }

    if (containerMutated) {
      this.emitContainerChange();
    }
    this.refreshContainerModal();
  }

  private writeSlotByRef(ref: HeldSlotRef, blockId: BlockId, count: number): void {
    const maxStack = getMaxStackSize(blockId);
    const clamped = Math.max(0, Math.min(maxStack, Math.floor(count)));
    const normalizedId = clamped > 0 ? blockId : BlockId.AIR;
    if (ref.area === 'player') {
      this.inventory.setSlot(ref.index, normalizedId, clamped);
    } else if (this.containerState && this.containerState.slots[ref.index]) {
      this.containerState.slots[ref.index] = {
        blockId: normalizedId,
        count: clamped,
      };
    }
  }

  private quickTransferPlayerToContainer(playerSlotIdx: number): void {
    if (!this.containerState) return;
    const src = this.inventory.getSlot(playerSlotIdx);
    if (src.blockId === BlockId.AIR || src.count <= 0) return;

    const maxStack = getMaxStackSize(src.blockId);
    let remaining = src.count;
    const blockId = src.blockId as BlockId;
    const slots = this.containerState.slots;

    if (maxStack > 1) {
      for (let i = 0; i < slots.length && remaining > 0; i++) {
        const dst = slots[i];
        if (dst.blockId === blockId && dst.count > 0 && dst.count < maxStack) {
          const add = Math.min(maxStack - dst.count, remaining);
          dst.count += add;
          remaining -= add;
        }
      }
    }
    for (let i = 0; i < slots.length && remaining > 0; i++) {
      const dst = slots[i];
      if (dst.blockId === BlockId.AIR || dst.count <= 0) {
        const add = Math.min(maxStack, remaining);
        slots[i] = { blockId, count: add };
        remaining -= add;
      }
    }

    if (remaining !== src.count) {
      this.inventory.setSlot(playerSlotIdx, remaining > 0 ? blockId : BlockId.AIR, remaining);
      this.containerHeldRef = null;
      this.emitContainerChange();
      this.refreshContainerModal();
    }
  }

  private quickTransferContainerToPlayer(containerIdx: number): void {
    if (!this.containerState) return;
    const src = this.containerState.slots[containerIdx];
    if (!src || src.blockId === BlockId.AIR || src.count <= 0) return;

    const added = this.inventory.addItem(src.blockId as BlockId, src.count);
    if (added > 0) {
      const left = src.count - added;
      this.containerState.slots[containerIdx] = {
        blockId: left > 0 ? src.blockId : BlockId.AIR,
        count: left,
      };
      this.containerHeldRef = null;
      this.emitContainerChange();
      this.refreshContainerModal();
    }
  }

  private emitContainerChange(): void {
    if (!this.containerState || !this.containerCallbacks) return;
    const cloned = this.containerState.slots.map((s) => ({
      blockId: s.blockId,
      count: s.count,
    }));
    this.containerCallbacks.onContainerSlotsChange(
      [this.containerState.pos[0], this.containerState.pos[1], this.containerState.pos[2]],
      cloned,
    );
  }

  private showSlotDataTooltip(
    slot: InventorySlot,
    e: MouseEvent,
    allowCreativeInfinity: boolean,
  ): void {
    if (slot.blockId === BlockId.AIR || slot.count <= 0) {
      this.hideTooltip();
      return;
    }
    const def = getBlockDef(slot.blockId);
    const maxStack = getMaxStackSize(slot.blockId);
    const lightTag = def.lightEmission > 0 ? ` · 光照 ${def.lightEmission}` : '';
    const waxTag = def.waxed ? ' · 已涂蜡' : '';
    const countLabel =
      maxStack === 1
        ? '工具'
        : allowCreativeInfinity && this.gameMode === 'creative'
          ? '∞'
          : `×${slot.count}`;
    this.tooltipEl.innerHTML = `
      <div class="wc-tooltip-title">${def.displayName}</div>
      <div class="wc-tooltip-meta">${def.name} [${def.id}] · ${countLabel}${waxTag}${lightTag}</div>
    `;
    this.tooltipEl.classList.add('visible');
    this.moveTooltip(e);
  }

  private moveTooltip(e: MouseEvent): void {
    const offset = 14;
    const x = Math.min(window.innerWidth - 190, e.clientX + offset);
    const y = Math.max(10, e.clientY - 46);
    this.tooltipEl.style.left = `${x}px`;
    this.tooltipEl.style.top = `${y}px`;
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
  }

  public setIconDataUrls(icons: ReadonlyMap<BlockId, string>): void {
    this.iconDataUrls = icons;
    this.refreshSnowBootsUI();
    this.rebuildCatalog();
    this.renderCraftingTab();
    this.refreshSlots(false);
    if (this.containerState) {
      this.refreshContainerModal();
    }
  }

  public setGameMode(mode: GameMode): void {
    this.gameMode = mode;
    this.modeBadge.classList.toggle('creative', mode === 'creative');
    this.modeBadge.classList.toggle('survival', mode === 'survival');
    this.modeBadgeText.textContent = mode === 'creative' ? '创造' : '生存';
    if (mode !== 'creative') {
      this.flightBadge.classList.add('hidden');
    }
    this.refreshSnowBootsUI();
    this.updateCatalogNotice();
    this.rebuildCatalog();
    this.refreshSlots(false);
  }

  public setMiningProgress(progress: number, targeting: boolean): void {
    this.crosshairWrap.classList.toggle('targeting', targeting);
    const clamped = Math.max(0, Math.min(1, progress));
    if (clamped > 0.005) {
      this.miningRingSvg.classList.add('active');
      const offset = RING_CIRCUMFERENCE * (1 - clamped);
      this.miningRingFg.setAttribute('stroke-dashoffset', offset.toFixed(2));
    } else {
      this.miningRingSvg.classList.remove('active');
      this.miningRingFg.setAttribute('stroke-dashoffset', RING_CIRCUMFERENCE.toFixed(2));
    }
  }

  /** Displays or hides a subtle prompt below the crosshair for interactive blocks or copper/cave tools. */
  public setInteractionHint(hint: string | null | undefined): void {
    const normalized =
      !this.inventoryOpen && !this.containerState && !this.spyglassActive && hint
        ? hint.trim()
        : '';
    if (normalized === this.lastInteractHint) return;
    this.lastInteractHint = normalized;
    if (normalized) {
      this.interactHintEl.textContent = normalized;
      this.interactHintEl.classList.add('visible');
    } else {
      this.interactHintEl.classList.remove('visible');
    }
  }

  public setCrosshairVisible(visible: boolean): void {
    this.crosshairRequestedVisible = visible;
    this.syncCrosshairVisibility();
  }

  public setPlayerFlags(flags: {
    flying?: boolean;
    sneaking?: boolean;
    underwater?: boolean;
    freezeProgress?: number;
    wearingSnowBoots?: boolean;
  }): void {
    if (flags.flying !== undefined) {
      this.flightBadge.classList.toggle('hidden', !flags.flying);
    }
    if (flags.sneaking !== undefined) {
      this.sneakBadge.classList.toggle('hidden', !flags.sneaking);
    }
    if (flags.underwater !== undefined) {
      this.underwaterOverlay.classList.toggle('active', flags.underwater);
    }
    if (flags.freezeProgress !== undefined) {
      this.setFreezeProgress(flags.freezeProgress);
    }
    if (flags.wearingSnowBoots !== undefined && flags.wearingSnowBoots !== this.wearingSnowBoots) {
      this.setWearingSnowBoots(flags.wearingSnowBoots);
    }
  }

  public showToast(
    message: string,
    variant: 'info' | 'success' | 'error' = 'info',
    durationMs = 2600,
  ): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('success', 'error');
    if (variant !== 'info') {
      this.toastEl.classList.add(variant);
    }
    this.toastEl.classList.add('visible');

    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
      this.toastTimer = null;
    }, durationMs);
  }

  public showItemNameToast(name: string): void {
    if (!name) {
      this.itemToastEl.classList.remove('visible');
      return;
    }
    this.itemToastEl.textContent = name;
    this.itemToastEl.classList.add('visible');
    if (this.itemToastTimer !== null) {
      window.clearTimeout(this.itemToastTimer);
    }
    this.itemToastTimer = window.setTimeout(() => {
      this.itemToastEl.classList.remove('visible');
      this.itemToastTimer = null;
    }, 2200);
  }

  // =========================================================================
  // Inventory, Crafting & Creative Catalog Modal (Key E)
  // =========================================================================

  public isInventoryOpen(): boolean {
    return this.inventoryOpen;
  }

  public openInventory(tab?: InventoryTab): void {
    if (this.containerState) {
      this.closeContainer();
    }
    if (tab) {
      this.setActiveTab(tab);
    }
    if (!this.inventoryOpen) {
      this.inventoryOpen = true;
      this.heldSlotIndex = null;
      this.invBackdrop.classList.remove('hidden');
      this.setCrosshairVisible(false);
      this.refreshSlots(false);
      if (this.activeTab === 'crafting') {
        this.renderCraftingTab();
      }
      this.onInventoryToggle?.(true);
    }
  }

  public closeInventory(): void {
    if (this.inventoryOpen) {
      this.inventoryOpen = false;
      this.heldSlotIndex = null;
      this.hideTooltip();
      this.invBackdrop.classList.add('hidden');
      this.setCrosshairVisible(true);
      this.onInventoryToggle?.(false);
    }
  }

  public toggleInventory(): boolean {
    if (this.containerState) {
      this.closeContainer();
      return false;
    }
    if (this.inventoryOpen) {
      this.closeInventory();
    } else {
      this.openInventory(this.gameMode === 'creative' ? 'creative' : 'backpack');
    }
    return this.inventoryOpen;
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
      this.updateCatalogNotice();
    } else if (tab === 'crafting') {
      this.renderCraftingTab();
    }
    this.refreshSlots(false);
  }

  public setCatalogFilter(filter: CatalogFilter): void {
    this.activeCatalogFilter = filter;
    this.rebuildCatalogFilters();
    this.rebuildCatalog();
  }

  public setCraftingFilter(filter: CraftingFilter): void {
    this.activeCraftingFilter = filter;
    this.rebuildCraftingFilters();
    this.renderCraftingTab();
  }

  // =========================================================================
  // Crafting & Smelting Tab (`合成与冶炼`)
  // =========================================================================

  private rebuildCraftingFilters(): void {
    const filters: Array<{ id: CraftingFilter; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'copper', label: '铜块工艺' },
      { id: 'caves', label: '洞穴工艺' },
      { id: 'tools_smelting', label: '冶炼与工具' },
      { id: 'redstone', label: '红石元件' },
    ];
    this.craftFiltersEl.innerHTML = '';
    for (const f of filters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        f.id === this.activeCraftingFilter ? 'wc-filter-pill active' : 'wc-filter-pill';
      btn.textContent = f.label;
      btn.dataset.craftFilter = f.id;
      btn.addEventListener('click', () => this.setCraftingFilter(f.id));
      this.craftFiltersEl.appendChild(btn);
    }
  }

  private matchesCraftingFilter(recipe: CraftingRecipe): boolean {
    switch (this.activeCraftingFilter) {
      case 'all':
        return true;
      case 'copper':
        return recipe.category === 'copper';
      case 'caves':
        return recipe.category === 'caves';
      case 'tools_smelting':
        return recipe.category === 'smelting' || recipe.category === 'tools';
      case 'redstone':
        return recipe.category === 'redstone';
    }
  }

  private computeRecipeMaxCraftable(recipe: CraftingRecipe): number {
    if (this.craftingProvider?.maxCraftable) {
      return this.craftingProvider.maxCraftable(recipe);
    }
    let limit = Number.POSITIVE_INFINITY;
    for (const ing of recipe.ingredients) {
      if (ing.count <= 0) continue;
      const have = this.inventory.countItem(ing.blockId);
      limit = Math.min(limit, Math.floor(have / ing.count));
    }
    return Number.isFinite(limit) ? Math.max(0, limit) : 0;
  }

  private renderCraftingTab(): void {
    this.craftListEl.innerHTML = '';
    if (!this.craftingProvider) {
      this.craftDetailEl.innerHTML = `<div class="wc-craft-empty">合成系统尚未加载</div>`;
      return;
    }

    const recipes = this.craftingProvider
      .getRecipes()
      .filter((r) => this.matchesCraftingFilter(r));

    if (recipes.length === 0) {
      this.craftDetailEl.innerHTML = `<div class="wc-craft-empty">该分类暂无配方</div>`;
      return;
    }

    let selected = recipes.find((r) => r.id === this.selectedRecipeId) ?? recipes[0];
    this.selectedRecipeId = selected.id;

    // Sort craftable recipes first while keeping category order intuitive
    const scored = recipes.map((r) => ({
      recipe: r,
      max: this.computeRecipeMaxCraftable(r),
    }));

    for (const { recipe, max } of scored) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'wc-craft-item';
      if (recipe.id === selected.id) row.classList.add('selected');
      if (max > 0) row.classList.add('craftable');

      const outDef = getBlockDef(recipe.output.blockId);
      const iconWrap = document.createElement('div');
      iconWrap.className = 'wc-craft-item-icon';
      iconWrap.appendChild(this.createIconElement(outDef));

      const info = document.createElement('div');
      info.className = 'wc-craft-item-info';
      info.innerHTML = `
        <div class="wc-craft-item-name">${recipe.name}</div>
        <div class="wc-craft-item-sub">产出 ×${recipe.output.count}${max > 0 ? ` · 可做 ${max}` : ''}</div>
      `;

      row.append(iconWrap, info);
      row.addEventListener('click', () => {
        this.selectedRecipeId = recipe.id;
        this.renderCraftingTab();
      });
      this.craftListEl.appendChild(row);
    }

    this.renderCraftingDetail(selected);
  }

  private renderCraftingDetail(recipe: CraftingRecipe): void {
    const outDef = getBlockDef(recipe.output.blockId);
    const maxTimes = this.computeRecipeMaxCraftable(recipe);
    const catLabels: Record<CraftingRecipe['category'], string> = {
      copper: '铜块工艺',
      caves: '洞穴工艺',
      smelting: '熔炉冶炼',
      tools: '工具装备',
      redstone: '红石元件',
    };

    this.craftDetailEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'wc-craft-detail-head';
    const outIconBox = document.createElement('div');
    outIconBox.className = 'wc-craft-output-box';
    outIconBox.appendChild(this.createIconElement(outDef));

    const titleWrap = document.createElement('div');
    titleWrap.innerHTML = `
      <div class="wc-craft-detail-title">${recipe.name}</div>
      <div class="wc-craft-detail-meta">${catLabels[recipe.category]} · 每次产出 ${outDef.displayName} ×${recipe.output.count}</div>
    `;
    header.append(outIconBox, titleWrap);

    const ingList = document.createElement('div');
    ingList.className = 'wc-craft-ingredients';
    for (const ing of recipe.ingredients) {
      const ingDef = getBlockDef(ing.blockId);
      const have = this.inventory.countItem(ing.blockId);
      const ok = have >= ing.count;
      const row = document.createElement('div');
      row.className = ok ? 'wc-craft-ing ok' : 'wc-craft-ing missing';

      const iconHolder = document.createElement('span');
      iconHolder.className = 'wc-craft-ing-icon';
      iconHolder.appendChild(this.createIconElement(ingDef));

      const label = document.createElement('span');
      label.className = 'wc-craft-ing-name';
      label.textContent = ingDef.displayName;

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
    craftOneBtn.textContent = '合成 ×1';
    craftOneBtn.disabled = maxTimes <= 0;
    craftOneBtn.addEventListener('click', () => {
      if (!this.craftingProvider) return;
      const done = this.craftingProvider.craft(recipe.id, 1);
      if (done > 0) {
        this.showToast(
          `已合成 ${outDef.displayName} ×${done * recipe.output.count}`,
          'success',
          1800,
        );
      }
      this.renderCraftingTab();
    });

    const craftAllBtn = document.createElement('button');
    craftAllBtn.type = 'button';
    craftAllBtn.className = 'wc-btn wc-btn-sm';
    craftAllBtn.textContent = maxTimes > 1 ? `全部合成 (×${maxTimes})` : '全部合成';
    craftAllBtn.disabled = maxTimes <= 0;
    craftAllBtn.addEventListener('click', () => {
      if (!this.craftingProvider || maxTimes <= 0) return;
      const done = this.craftingProvider.craft(recipe.id, maxTimes);
      if (done > 0) {
        this.showToast(
          `已合成 ${outDef.displayName} ×${done * recipe.output.count}`,
          'success',
          1800,
        );
      }
      this.renderCraftingTab();
    });

    actions.append(craftOneBtn, craftAllBtn);
    this.craftDetailEl.append(header, ingList, actions);
  }

  // =========================================================================
  // Container Modal (Chest 27 slots / Hopper 5 slots)
  // =========================================================================

  public isContainerOpen(): boolean {
    return this.containerState !== null;
  }

  public getOpenContainerPos(): Vec3 | null {
    return this.containerState
      ? [this.containerState.pos[0], this.containerState.pos[1], this.containerState.pos[2]]
      : null;
  }

  public openContainer(state: ContainerState, callbacks: ContainerModalCallbacks): void {
    if (this.inventoryOpen) {
      this.inventoryOpen = false;
      this.invBackdrop.classList.add('hidden');
    }
    this.containerState = {
      kind: state.kind,
      pos: [state.pos[0], state.pos[1], state.pos[2]],
      title: state.title,
      slots: state.slots.map((s) => ({ blockId: s.blockId, count: s.count })),
    };
    this.containerCallbacks = callbacks;
    this.containerHeldRef = null;

    this.buildContainerSlotGrid(state.kind, this.containerState.slots.length);
    this.containerBackdrop.classList.remove('hidden');
    this.setCrosshairVisible(false);
    this.refreshContainerModal();
  }

  public updateContainer(state: ContainerState): void {
    if (!this.containerState) return;
    const [cx, cy, cz] = this.containerState.pos;
    if (state.pos[0] !== cx || state.pos[1] !== cy || state.pos[2] !== cz) {
      return;
    }
    this.containerState.title = state.title;
    this.containerState.slots = state.slots.map((s) => ({
      blockId: s.blockId,
      count: s.count,
    }));
    if (this.containerSlotsEls.length !== this.containerState.slots.length) {
      this.buildContainerSlotGrid(state.kind, this.containerState.slots.length);
    }
    this.refreshContainerModal();
  }

  public closeContainer(): void {
    if (!this.containerState) return;
    const cb = this.containerCallbacks;
    this.containerState = null;
    this.containerCallbacks = null;
    this.containerHeldRef = null;
    this.hideTooltip();
    this.containerBackdrop.classList.add('hidden');
    this.setCrosshairVisible(true);
    cb?.onClose?.();
  }

  private buildContainerSlotGrid(kind: ContainerState['kind'], count: number): void {
    this.containerGridEl.innerHTML = '';
    this.containerGridEl.classList.toggle('wc-hopper-grid', kind === 'hopper');
    this.containerSlotsEls = [];
    for (let i = 0; i < count; i++) {
      const el = this.createContainerSlotElement(i);
      this.containerGridEl.appendChild(el);
      this.containerSlotsEls.push(el);
    }
  }

  private refreshContainerModal(): void {
    if (!this.containerState) return;

    this.containerTitleEl.textContent = this.containerState.title;
    const sig = computeContainerComparatorSignal(this.containerState.slots);
    const kindLabel = this.containerState.kind === 'hopper' ? '5格漏斗' : '27格储物箱';
    this.containerMetaEl.textContent = `${kindLabel} · 比较器信号 ${sig}/15`;

    for (let i = 0; i < this.containerSlotsEls.length; i++) {
      const slot = this.containerState.slots[i] ?? { blockId: BlockId.AIR, count: 0 };
      const isHeld =
        this.containerHeldRef?.area === 'container' && this.containerHeldRef.index === i;
      this.renderRawSlotElement(this.containerSlotsEls[i], slot, null, false, isHeld, false);
    }

    const selectedIdx = this.inventory.selectedHotbarIndex;
    for (let i = 0; i < BACKPACK_SIZE; i++) {
      const idx = HOTBAR_SIZE + i;
      const isHeld =
        this.containerHeldRef?.area === 'player' && this.containerHeldRef.index === idx;
      this.renderRawSlotElement(
        this.containerBackpackSlots[i],
        this.inventory.getSlot(idx),
        null,
        false,
        isHeld,
        false,
      );
    }
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const isHeld =
        this.containerHeldRef?.area === 'player' && this.containerHeldRef.index === i;
      this.renderRawSlotElement(
        this.containerHotbarSlots[i],
        this.inventory.getSlot(i),
        i + 1,
        i === selectedIdx,
        isHeld,
        false,
      );
    }
  }

  // =========================================================================
  // Creative Catalog Filtering & Rendering
  // =========================================================================

  private updateCatalogNotice(): void {
    if (this.gameMode === 'creative') {
      this.catalogNotice.innerHTML = `
        <span>创造模式已启用 — 点击任意方块或工具即可获取至快捷栏</span>
      `;
    } else {
      this.catalogNotice.innerHTML = `
        <span>当前为生存模式，切换至创造模式可无限获取图鉴方块与工具</span>
        <button type="button" class="wc-btn wc-btn-sm" data-role="switch-creative">切换创造</button>
      `;
      const btn = this.catalogNotice.querySelector(
        '[data-role="switch-creative"]',
      ) as HTMLButtonElement | null;
      btn?.addEventListener('click', () => {
        this.onRequestGameModeChange?.('creative');
      });
    }
  }

  private rebuildCatalogFilters(): void {
    const tabs: Array<{ id: CatalogFilter; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'building', label: '基础建筑' },
      { id: 'redstone', label: '红石机关' },
      { id: 'copper', label: '铜器建筑' },
      { id: 'caves', label: '洞穴生态' },
    ];

    this.catalogFiltersEl.innerHTML = '';
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        t.id === this.activeCatalogFilter ? 'wc-filter-pill active' : 'wc-filter-pill';
      btn.textContent = t.label;
      btn.dataset.filter = t.id;
      btn.addEventListener('click', () => this.setCatalogFilter(t.id));
      this.catalogFiltersEl.appendChild(btn);
    }
  }

  private matchesCatalogFilter(def: BlockDef): boolean {
    if (def.hiddenFromCatalog) return false;
    switch (this.activeCatalogFilter) {
      case 'all':
        return true;
      case 'building':
        return def.category === 'building' || def.category === 'nature' || !def.category;
      case 'redstone':
        return def.category === 'redstone';
      case 'copper':
        return def.category === 'copper';
      case 'caves':
        return def.category === 'caves';
    }
  }

  private rebuildCatalog(): void {
    this.catalogGrid.innerHTML = '';
    const entries = getAllCatalogEntries().filter((def) => this.matchesCatalogFilter(def));
    const isCreative = this.gameMode === 'creative';

    for (const def of entries) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = isCreative ? 'wc-catalog-card' : 'wc-catalog-card locked';
      card.appendChild(this.createIconElement(def));

      const nameEl = document.createElement('span');
      nameEl.className = 'wc-catalog-name';
      nameEl.textContent = def.displayName;

      const subEl = document.createElement('span');
      subEl.className = 'wc-catalog-sub';
      if (isItemOnly(def.id)) {
        if (def.id === BlockId.LEATHER_BOOTS) {
          subEl.textContent = '防陷装备';
        } else if (def.id === BlockId.AXOLOTL_BUCKET) {
          subEl.textContent = '生物水桶';
        } else {
          subEl.textContent = getMaxStackSize(def.id) === 1 ? '工具' : '材料';
        }
      } else if (def.waxed) {
        subEl.textContent = '涂蜡';
      } else if (def.category === 'copper') {
        subEl.textContent = '铜器';
      } else if (def.category === 'caves') {
        subEl.textContent = def.lightEmission > 0 ? `洞穴 · 光${def.lightEmission}` : '洞穴';
      } else if (def.category === 'redstone') {
        subEl.textContent = '红石';
      } else if (def.lightEmission > 0) {
        subEl.textContent = `光照 ${def.lightEmission}`;
      } else {
        subEl.textContent = `#${def.id}`;
      }

      card.append(nameEl, subEl);
      card.addEventListener('click', () => {
        if (this.gameMode !== 'creative') {
          this.showToast('请先切换至创造模式以从图鉴无限获取方块与工具', 'info', 2200);
          return;
        }
        const targetSlot = this.heldSlotIndex !== null ? this.heldSlotIndex : undefined;
        const granted = getMaxStackSize(def.id);
        this.inventory.giveCreativeBlock(def.id, targetSlot);
        this.heldSlotIndex = null;
        this.showItemNameToast(granted > 1 ? `${def.displayName} ×${granted}` : def.displayName);
      });

      this.catalogGrid.appendChild(card);
    }
  }

  private createIconElement(def: BlockDef): HTMLElement {
    const url = this.iconDataUrls.get(def.id);
    if (url) {
      const img = document.createElement('img');
      img.className = 'wc-slot-icon';
      img.src = url;
      img.alt = def.displayName;
      img.draggable = false;
      return img;
    }
    const fallback = document.createElement('div');
    fallback.className = 'wc-slot-fallback';
    fallback.textContent = def.displayName.slice(0, 2);
    return fallback;
  }

  private renderRawSlotElement(
    el: HTMLDivElement,
    slot: InventorySlot,
    hotbarNumber: number | null,
    isSelected: boolean,
    isHeld: boolean,
    showCreativeInfinity: boolean,
  ): void {
    el.classList.toggle('selected', isSelected);
    el.classList.toggle('held-source', isHeld);
    el.innerHTML = '';

    if (hotbarNumber !== null) {
      const numEl = document.createElement('span');
      numEl.className = 'wc-slot-num';
      numEl.textContent = String(hotbarNumber);
      el.appendChild(numEl);
    }

    if (slot.blockId !== BlockId.AIR && slot.count > 0) {
      const def = getBlockDef(slot.blockId);
      const maxStack = getMaxStackSize(slot.blockId);
      el.appendChild(this.createIconElement(def));

      if (maxStack > 1) {
        if (showCreativeInfinity && this.gameMode === 'creative') {
          const countEl = document.createElement('span');
          countEl.className = 'wc-slot-count';
          countEl.textContent = '∞';
          el.appendChild(countEl);
        } else if (slot.count > 1) {
          const countEl = document.createElement('span');
          countEl.className = 'wc-slot-count';
          countEl.textContent = String(slot.count);
          el.appendChild(countEl);
        }
      }
    }
  }

  public refreshSlots(triggerSelectionToast = false): void {
    const selectedIdx = this.inventory.selectedHotbarIndex;

    // Bottom HUD hotbar
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      this.renderRawSlotElement(
        this.hotbarSlots[i],
        this.inventory.getSlot(i),
        i + 1,
        i === selectedIdx,
        false,
        true,
      );
    }

    // Inventory modal grids (only update when open)
    if (this.inventoryOpen) {
      for (let i = 0; i < HOTBAR_SIZE; i++) {
        this.renderRawSlotElement(
          this.modalHotbarSlots[i],
          this.inventory.getSlot(i),
          i + 1,
          i === selectedIdx,
          this.heldSlotIndex === i,
          true,
        );
      }
      for (let i = 0; i < BACKPACK_SIZE; i++) {
        const idx = HOTBAR_SIZE + i;
        this.renderRawSlotElement(
          this.modalBackpackSlots[i],
          this.inventory.getSlot(idx),
          null,
          false,
          this.heldSlotIndex === idx,
          true,
        );
      }
    }

    const activeSlot = this.inventory.getSelectedSlot();
    if (
      triggerSelectionToast &&
      (selectedIdx !== this.lastSelectedIdx ||
        activeSlot.blockId !== this.lastSelectedBlockId)
    ) {
      if (activeSlot.blockId !== BlockId.AIR && activeSlot.count > 0) {
        this.showItemNameToast(getBlockDef(activeSlot.blockId).displayName);
      } else {
        this.showItemNameToast('');
      }
    }
    this.lastSelectedIdx = selectedIdx;
    this.lastSelectedBlockId = activeSlot.blockId;
  }

  public dispose(): void {
    this.unsubInventory();
    if (this.itemToastTimer !== null) window.clearTimeout(this.itemToastTimer);
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.root.innerHTML = '';
  }
}
