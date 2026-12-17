import type {
  BlockCategory,
  CameraMode,
  ContainerKind,
  ContainerState,
  CraftingCategory,
  CraftingIngredient,
  CraftingRecipe,
  GameMode,
  InventorySlot,
  Vec3,
} from '../core/types';
import {
  BACKPACK_SIZE,
  HOTBAR_SIZE,
  type Inventory,
} from '../player/Inventory';
import {
  STATUS_EFFECT_DEFS,
  toRomanNumeral,
  type ActiveStatusEffect,
  type StatusEffectId,
} from '../player/StatusEffects';
import type { SurvivalHUDState } from '../player/SurvivalVitals';
import {
  BlockId,
  getAllCatalogEntries,
  getArmorProps,
  getBlockDef,
  getFoodProps,
  getFuelTicks,
  getMaxStackSize,
  getToolProps,
  isBlockSolidAt,
  isCandleBlock,
  isItemOnly,
  isOxidizableCopper,
  isPotionItem,
  isWaxedCopper,
  type BlockDef,
} from '../voxel/BlockRegistry';

export type InventoryTab = 'backpack' | 'crafting' | 'creative';
export type CatalogFilter = 'all' | BlockCategory;
export type CraftingFilter = 'all' | CraftingCategory | 'tools_smelting';

export interface OpenInventoryOptions {
  craftingTable?: boolean;
}

type ExtendedCraftingIngredient = CraftingIngredient & {
  acceptAnyOf?: readonly number[];
  label?: string;
};

type ExtendedCraftingRecipe = CraftingRecipe & {
  requiresCraftingTable?: boolean;
  isSmeltingOnly?: boolean;
};

export interface SurvivalVitalsVisualFlags {
  hasPoison?: boolean;
  hasWither?: boolean;
  hasHunger?: boolean;
  underwater?: boolean;
  nausea?: number;
  suffocating?: boolean;
}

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
  onArmorSlotClick?: (slotIdx: 0 | 1 | 2 | 3, fromInvSlotIdx?: number | null) => void;
}

interface HeldSlotRef {
  area: 'player' | 'container';
  index: number;
}

const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ARMOR_SLOT_LABELS = ['头盔', '胸甲', '护腿', '靴子'] as const;
const ARMOR_SLOT_PLACEHOLDER_SVGS: readonly [string, string, string, string] = [
  // Helmet
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13a7 7 0 0 1 14 0v5h-4v-3H9v3H5v-5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  // Chestplate
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4l2 2.5h4L16 4l4 3v5l-3 1v7H7v-7l-3-1V7l4-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  // Leggings
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16h-4.5l-1.5-8-1.5 8H6V4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  // Boots
  `<svg class="wc-armor-placeholder-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h5v8l2 2v3H3v-3l1-2V6zm11 0h5v8l1 2v3h-8v-3l2-2V6z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
];

/** High-contrast icon accent overrides for inherently dark MC status effects (#47-9). */
const DARK_EFFECT_ICON_OVERRIDES: Partial<Record<StatusEffectId, string>> = {
  blindness: '#cfd6e3',
  wither: '#dec4bc',
  nausea: '#d992c7',
  mining_fatigue: '#c7ba62',
  weakness: '#b6bfb6',
  instant_damage: '#e86862',
  night_vision: '#7f93ff',
  water_breathing: '#68a4f2',
  absorption: '#6da2f5',
};

function resolveReadableEffectColor(id: StatusEffectId, hexColor: number, fallbackCss: string): string {
  const override = DARK_EFFECT_ICON_OVERRIDES[id];
  if (override) return override;
  const r = (hexColor >> 16) & 0xff;
  const g = (hexColor >> 8) & 0xff;
  const b = hexColor & 0xff;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= 0.44) return fallbackCss;
  const t = Math.min(0.62, (0.56 - lum) * 1.15);
  const nr = Math.min(255, Math.round(r + (236 - r) * t));
  const ng = Math.min(255, Math.round(g + (230 - g) * t));
  const nb = Math.min(255, Math.round(b + (220 - b) * t));
  return `#${((nr << 16) | (ng << 8) | nb).toString(16).padStart(6, '0')}`;
}

type HeartTone = 'normal' | 'poison' | 'wither' | 'frozen' | 'absorption';
type VitalFill = 'empty' | 'half' | 'full';

function buildHeartSvg(fill: VitalFill, tone: HeartTone, jitterDelayIdx: number): string {
  const palette: Record<HeartTone, { fill: string; shade: string; hi: string }> = {
    normal: { fill: '#dc3a36', shade: '#a72220', hi: '#ff9c94' },
    poison: { fill: '#7da636', shade: '#52731d', hi: '#c1e578' },
    wither: { fill: '#3d2f2b', shade: '#221916', hi: '#6d5a54' },
    frozen: { fill: '#64ccf5', shade: '#2c8db8', hi: '#d6f5ff' },
    absorption: { fill: '#e8b63a', shade: '#b57e16', hi: '#fff1a8' },
  };
  const p = palette[tone];
  const emptyBg = '#221c18';
  const leftFill = fill === 'empty' ? emptyBg : p.fill;
  const rightFill = fill === 'full' ? p.shade : emptyBg;
  const hiDot =
    fill !== 'empty' ? `<rect x="4.5" y="5.4" width="2.1" height="1.8" rx="0.5" fill="${p.hi}" opacity="0.88"/>` : '';
  const delayStyle = jitterDelayIdx >= 0 ? ` style="animation-delay:${(jitterDelayIdx * 47) % 240}ms"` : '';
  return `<span class="wc-vital-icon wc-heart ${tone} ${fill}"${delayStyle}><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 15.9L2.5 9.6C1 8.1 1 5.4 2.6 3.9 4 2.5 6.3 2.6 7.8 4L9 5.3 10.2 4c1.5-1.4 3.8-1.5 5.2-.1 1.6 1.5 1.6 4.2.1 5.7L9 15.9z" fill="#120e0c"/><path d="M9 14.9L3.3 9.3C2.1 8.1 2.1 5.9 3.4 4.7 4.4 3.7 6.1 3.8 7.2 4.9L9 6.7V14.9z" fill="${leftFill}"/><path d="M9 14.9L14.7 9.3C15.9 8.1 15.9 5.9 14.6 4.7 13.6 3.7 11.9 3.8 10.8 4.9L9 6.7V14.9z" fill="${rightFill}"/>${hiDot}</svg></span>`;
}

function buildArmorSvg(fill: VitalFill): string {
  const emptyBg = '#231e1b';
  const leftFill = fill === 'empty' ? emptyBg : '#cfd9e3';
  const rightFill = fill === 'full' ? '#9aa9b8' : emptyBg;
  const hi =
    fill !== 'empty'
      ? `<path d="M5.2 4.5L3.3 5.8v2.2" fill="none" stroke="#f2f7fc" stroke-width="1.1" stroke-linecap="round"/>`
      : '';
  return `<span class="wc-vital-icon wc-armor ${fill}"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5.3 2.2L1.8 4.8v4.9l2.4.8V15.8h9.6V10.5l2.4-.8V4.8l-3.5-2.6-1.7 2h-4l-1.7-2z" fill="#120e0c"/><path d="M5.6 3.2L2.8 5.3v3.7l2.2.7V14.8H9V5H6.8L5.6 3.2z" fill="${leftFill}"/><path d="M12.4 3.2l2.8 2.1v3.7l-2.2.7V14.8H9V5h2.2l1.2-1.8z" fill="${rightFill}"/>${hi}</svg></span>`;
}

function buildFoodSvg(fill: VitalFill, poisonedHunger: boolean, jitterDelayIdx: number): string {
  const emptyBg = '#241e1a';
  const meatMain = poisonedHunger ? '#799f3c' : '#c96f32';
  const meatDark = poisonedHunger ? '#557526' : '#964b1d';
  const meatHi = poisonedHunger ? '#b9de74' : '#f1ab6d';
  const boneFill = fill === 'empty' ? '#3d352e' : '#eee5d3';
  const topMeat = fill === 'empty' ? emptyBg : meatMain;
  const lowMeat = fill === 'full' ? meatDark : emptyBg;
  const hi =
    fill !== 'empty'
      ? `<circle cx="5.7" cy="5.8" r="1.25" fill="${meatHi}" opacity="0.85"/>`
      : '';
  const delayStyle = jitterDelayIdx >= 0 ? ` style="animation-delay:${(jitterDelayIdx * 53) % 240}ms"` : '';
  return `<span class="wc-vital-icon wc-food ${poisonedHunger ? 'hunger-fx' : ''} ${fill}"${delayStyle}><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M11.6 10.6l3.4 3.1a1.5 1.5 0 0 1-1.9 2.3l-.5-.4a1.5 1.5 0 0 1-2.2-1.9l-.6-.5" fill="none" stroke="#120e0c" stroke-width="3.2" stroke-linecap="round"/><path d="M11.4 10.4l3.4 3.1a.9.9 0 1 1-1.2 1.3l-.8-.7a.9.9 0 1 1-1.3 1.2l-1.5-1.4" fill="none" stroke="${boneFill}" stroke-width="1.8" stroke-linecap="round"/><path d="M7.2 2.4c-2.8 0-4.9 2.1-4.9 4.9 0 2.6 2 5 5.2 6.3 1.9.8 3.9-.2 4.8-1.6.9-1.4.8-3.5-.3-5.3C10.8 4.4 9.2 2.4 7.2 2.4z" fill="#120e0c"/><path d="M7.1 3.4c-2.2 0-3.8 1.6-3.8 3.8 0 1.4.7 2.8 1.9 3.9l5.2-5.3C9.4 4.3 8.3 3.4 7.1 3.4z" fill="${topMeat}"/><path d="M5.2 11.1c.7.6 1.5 1.1 2.4 1.5 1.4.6 2.8-.1 3.5-1.2.7-1.1.6-2.7-.2-4.1-.2-.5-.4-1-.6-1.5l-5.1 5.3z" fill="${lowMeat}"/>${hi}</svg></span>`;
}

function buildAirBubbleSvg(state: 'full' | 'pop' | 'empty'): string {
  if (state === 'empty') {
    return `<span class="wc-vital-icon wc-air empty"><svg viewBox="0 0 18 18" aria-hidden="true"></svg></span>`;
  }
  if (state === 'pop') {
    return `<span class="wc-vital-icon wc-air pop"><svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="#8de4ff" stroke-width="1.4" stroke-dasharray="3 3.2"/><path d="M9 1.6v2.2M9 14.2v2.2M1.6 9h2.2M14.2 9h2.2M3.8 3.8l1.6 1.6M12.6 12.6l1.6 1.6M14.2 3.8l-1.6 1.6M5.4 12.6l-1.6 1.6" stroke="#d9f7ff" stroke-width="1.2" stroke-linecap="round"/></svg></span>`;
  }
  return `<span class="wc-vital-icon wc-air full"><svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.4" fill="rgba(42,158,214,0.44)" stroke="#122836" stroke-width="1.4"/><circle cx="9" cy="9" r="5.5" fill="none" stroke="#88e3ff" stroke-width="1.3"/><path d="M5.8 7.8a3.6 3.6 0 0 1 2.4-2.3" fill="none" stroke="#eafbff" stroke-width="1.5" stroke-linecap="round"/><circle cx="11.8" cy="11.6" r="1" fill="#b8f0ff" opacity="0.8"/></svg></span>`;
}

function formatDurationMMSS(remainingTicks: number): string {
  if (!Number.isFinite(remainingTicks) || remainingTicks >= 72_000) {
    return '∞';
  }
  const totalSec = Math.max(0, Math.ceil(remainingTicks / 20));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function isFurnaceKind(kind: ContainerKind): boolean {
  return kind === 'furnace' || kind === 'blast_furnace' || kind === 'smoker';
}

/**
 * Returns a contextual Chinese interaction hint for Phase 3 Copper & Phase 4 Cave
 * items/tools (`SPYGLASS`, `HONEYCOMB`, any Axe, `FLINT_AND_STEEL`, `TORCH` on candle,
 * matching `CANDLE*` stacking, `GLOW_BERRIES` ceiling planting / vine extending, `AXOLOTL_BUCKET`),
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
  if (getToolProps(heldItemId)?.kind === 'axe') {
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
  // Phase 4 Cave Vines harvesting & Glow Berries planting / extending hints
  if (targetBlockId === BlockId.CAVE_VINES && (targetMeta & 0x01) !== 0) {
    return '右键 采摘发光浆果';
  }
  if (
    heldItemId === BlockId.GLOW_BERRIES &&
    faceNormal &&
    faceNormal[1] < 0 &&
    (isBlockSolidAt(targetBlockId, targetMeta) || targetBlockId === BlockId.CAVE_VINES)
  ) {
    return targetBlockId === BlockId.CAVE_VINES
      ? '右键 向下延伸洞穴藤蔓'
      : '右键 倒挂种植洞穴藤蔓';
  }
  if (heldItemId === BlockId.AXOLOTL_BUCKET) {
    return '右键 放置美西螈';
  }
  return null;
}

/** Alias covering both Phase 3 Copper and Phase 4 Caves & Cliffs contextual item hints. */
export const getItemInteractionHint = getCopperItemInteractionHint;

/** Computes MC 1.17 comparator fullness signal (0..15), weighting each slot by its item's maxStackSize. */
function computeContainerComparatorSignal(slots: readonly InventorySlot[]): number {
  if (slots.length === 0) return 0;
  let fractionSum = 0;
  let occupied = 0;
  for (const s of slots) {
    if (s.blockId !== BlockId.AIR && s.count > 0) {
      const maxStack = Math.max(1, getMaxStackSize(s.blockId));
      fractionSum += Math.min(maxStack, s.count) / maxStack;
      occupied++;
    }
  }
  if (occupied <= 0) return 0;
  return Math.max(0, Math.min(15, Math.floor(1 + (fractionSum / slots.length) * 14)));
}

/**
 * In-game HUD, Survival Vitals, Status Effects, Overlays, Death Screen,
 * Inventory/Armor/Crafting/Catalog Modal, and Expanded Container Modals:
 * - Full-screen vignettes: Underwater, Powder Snow Frost, Hurt Flash, Nausea Swirl, Fire Flames, Suffocation
 * - Spyglass 4.5× artisanal brushed-brass & verdigris optical reticle overlay
 * - Center crosshair + radial copper mining ring + eating/drinking progress bar + interaction hint
 * - Top-left Game Mode badge (生存 / 创造) + flight/sneak/snowboots/freeze indicators
 * - Top-right Status Effects / Buffs badge stack (all 25 MC 1.17 effects with SVG icons & MM:SS countdown)
 * - Top-center notification toast
 * - Bottom Survival Vitals bars directly above hotbar (Armor, Absorption, Health, Oxygen, Hunger)
 * - Bottom 9-slot hotbar with isometric block & tool icons, stack counts, and Chinese name toast
 * - Dramatic crimson-charcoal Death & Respawn overlay (`你死了！`)
 * - Press `E` modal:
 *   - 4-slot Armor equipment panel (头盔 / 胸甲 / 护腿 / 靴子) + Snow Boots quick badge + 27-slot backpack + 9-slot hotbar
 *   - `合成与冶炼` Crafting & Smelting split-view tab covering all 9 MC 1.17 recipe categories
 *   - `创造方块图鉴` categorized catalog covering all 10 `BlockCategory` values + instant search
 * - Container modals: Chest / Trapped Chest / Barrel (27), Hopper (5), Dispenser / Dropper (3×3),
 *   Furnace / Blast Furnace / Smoker (live burn flame + cook arrow), Brewing Stand (blaze fuel + brew progress)
 */
export class HUD {
  private readonly root: HTMLElement;
  private readonly inventory: Inventory;
  private readonly onInventoryToggle?: (open: boolean) => void;
  private readonly onRequestGameModeChange?: (mode: GameMode) => void;
  private readonly onToggleSnowBoots?: (wearing: boolean) => void;
  public onArmorSlotClick?: (slotIdx: 0 | 1 | 2 | 3, fromInvSlotIdx?: number | null) => void;
  private readonly unsubInventory: () => void;

  private iconDataUrls: ReadonlyMap<BlockId, string>;
  private gameMode: GameMode;
  private cameraMode: CameraMode = 'first';
  private craftingProvider: CraftingProvider | null;
  private wearingSnowBoots = false;
  private freezeProgress = 0;

  // Persistent HUD DOM elements & Full-screen overlays
  private readonly underwaterOverlay: HTMLDivElement;
  private readonly freezeOverlay: HTMLDivElement;
  private readonly hurtOverlay: HTMLDivElement;
  private readonly nauseaOverlay: HTMLDivElement;
  private readonly fireOverlay: HTMLDivElement;
  private readonly suffocationOverlay: HTMLDivElement;
  private readonly spyglassOverlay: HTMLDivElement;
  private readonly crosshairWrap: HTMLDivElement;
  private readonly miningRingSvg: SVGSVGElement;
  private readonly miningRingFg: SVGCircleElement;
  private readonly eatProgressEl: HTMLDivElement;
  private readonly eatProgressFillEl: HTMLDivElement;
  private readonly eatProgressLabelEl: HTMLSpanElement;
  private readonly interactHintEl: HTMLDivElement;
  private readonly modeBadge: HTMLDivElement;
  private readonly modeBadgeText: HTMLSpanElement;
  private readonly flightBadge: HTMLDivElement;
  private readonly sneakBadge: HTMLDivElement;
  private readonly snowBootsHudBadge: HTMLDivElement;
  private readonly freezeBadge: HTMLDivElement;
  private readonly statusEffectsEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly itemToastEl: HTMLDivElement;

  // Survival Vitals HUD (directly above hotbar)
  private readonly hotbarWrapEl: HTMLDivElement;
  private readonly vitalsBarEl: HTMLDivElement;
  private readonly armorRowEl: HTMLDivElement;
  private readonly absorptionRowEl: HTMLDivElement;
  private readonly healthRowEl: HTMLDivElement;
  private readonly airRowEl: HTMLDivElement;
  private readonly hungerRowEl: HTMLDivElement;

  private readonly hotbarEl: HTMLDivElement;
  private readonly hotbarSlots: HTMLDivElement[] = [];

  // Death & Respawn Modal Overlay
  private readonly deathBackdrop: HTMLDivElement;
  private readonly deathCauseEl: HTMLDivElement;
  private readonly deathRespawnBtn: HTMLButtonElement;
  private readonly deathMenuBtn: HTMLButtonElement;
  private deathScreenVisible = false;
  private deathOnRespawn: (() => void) | null = null;
  private deathOnMainMenu: (() => void) | null = null;

  // Inventory, Armor, Crafting & Creative Catalog Modal DOM elements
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
  private readonly catalogFiltersEl: HTMLDivElement;
  private readonly catalogSearchEl: HTMLInputElement;
  private readonly catalogGrid: HTMLDivElement;
  private readonly catalogNotice: HTMLDivElement;

  // Crafting tab sub-elements
  private readonly craftNoticeEl: HTMLDivElement;
  private readonly craftFiltersEl: HTMLDivElement;
  private readonly craftListEl: HTMLDivElement;
  private readonly craftDetailEl: HTMLDivElement;

  // Expanded Container Modal DOM elements
  private readonly containerBackdrop: HTMLDivElement;
  private readonly containerTitleEl: HTMLSpanElement;
  private readonly containerMetaEl: HTMLSpanElement;
  private readonly containerSectionHintEl: HTMLSpanElement;
  private readonly containerGridEl: HTMLDivElement;
  private readonly containerBackpackSlots: HTMLDivElement[] = [];
  private readonly containerHotbarSlots: HTMLDivElement[] = [];
  private containerSlotsEls: HTMLDivElement[] = [];
  private furnaceFlameFillEl: HTMLDivElement | null = null;
  private furnaceArrowFillEl: HTMLDivElement | null = null;
  private furnaceProgressTextEl: HTMLSpanElement | null = null;
  private brewingFuelFillEl: HTMLDivElement | null = null;
  private brewingArrowFillEl: HTMLDivElement | null = null;
  private brewingProgressTextEl: HTMLSpanElement | null = null;

  private readonly tooltipEl: HTMLDivElement;

  private inventoryOpen = false;
  private craftingTableOpen = false;
  private f3Open = false;
  private spyglassActive = false;
  private crosshairRequestedVisible = true;
  private activeTab: InventoryTab = 'backpack';
  private activeCatalogFilter: CatalogFilter = 'all';
  private catalogSearchQuery = '';
  private activeCraftingFilter: CraftingFilter = 'all';
  private selectedRecipeId: string | null = null;
  private heldSlotIndex: number | null = null;

  // Armor state mirror (synced via updateArmorSlots or optional Inventory armor methods)
  private armorSlots: InventorySlot[] = Array.from({ length: 4 }, () => ({
    blockId: BlockId.AIR,
    count: 0,
  }));

  // Cached vitals / status effect flags for zero-thrash DOM updates
  private isUnderwater = false;
  private isSuffocating = false;
  private flagOnFire = false;
  private flagNausea = 0;
  private effectHasPoison = false;
  private effectHasWither = false;
  private effectHasHunger = false;
  private effectNausea = 0;
  private lastVitalsSignature = '';
  private lastEffectsSignature = '';
  private lastVitalsState: SurvivalHUDState | null = null;
  private lastArmorDefense = 0;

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
    this.onArmorSlotClick = options.onArmorSlotClick;

    // 1. Full-screen environmental & survival overlays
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

    // 1c. Red radial Hurt Flash overlay
    this.hurtOverlay = document.createElement('div');
    this.hurtOverlay.className = 'wc-hurt-overlay';
    this.hurtOverlay.dataset.role = 'hurt-overlay';
    this.root.appendChild(this.hurtOverlay);

    // 1d. Swirling Nausea vignette overlay
    this.nauseaOverlay = document.createElement('div');
    this.nauseaOverlay.className = 'wc-nausea-overlay';
    this.nauseaOverlay.dataset.role = 'nausea-overlay';
    this.root.appendChild(this.nauseaOverlay);

    // 1e. Animated Fire Flame edge overlay
    this.fireOverlay = document.createElement('div');
    this.fireOverlay.className = 'wc-fire-overlay';
    this.fireOverlay.dataset.role = 'fire-overlay';
    this.fireOverlay.innerHTML = `
      <svg class="wc-fire-flames-svg" viewBox="0 0 200 44" preserveAspectRatio="none" aria-hidden="true">
        <path class="wc-fire-layer-back" d="M0 44V26c6-10 12-4 17-14 5 10 12 4 17 12 6-14 14-18 20-4 6-12 12-6 18 4 6-16 14-12 20-2 7-14 14-16 20-3 6-11 13-15 19-2 6-12 14-8 19 3 6-14 13-16 19-4 5-10 12-8 17 2 5-8 10-12 14-2v24z"/>
        <path class="wc-fire-layer-front" d="M0 44V32c5-8 10-12 15-4 6-10 11-14 18-3 5-12 13-10 18 1 6-10 13-14 19-2 5-12 13-10 19 1 6-12 13-14 19-2 6-9 12-13 18-1 6-11 13-12 19 0 5-11 12-13 18-2 5-8 11-11 17-1 4-7 10-9 20 0v13z"/>
      </svg>
    `;
    this.root.appendChild(this.fireOverlay);

    // 1f. Suffocation dark edge overlay
    this.suffocationOverlay = document.createElement('div');
    this.suffocationOverlay.className = 'wc-suffocation-overlay';
    this.suffocationOverlay.dataset.role = 'suffocation-overlay';
    this.root.appendChild(this.suffocationOverlay);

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

    // 3. Center crosshair + mining progress SVG ring + eating progress bar + interaction hint prompt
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

    this.eatProgressEl = document.createElement('div');
    this.eatProgressEl.className = 'wc-eat-progress';
    this.eatProgressEl.dataset.role = 'eat-progress';
    this.eatProgressEl.innerHTML = `
      <div class="wc-eat-bar-track"><div class="wc-eat-bar-fill" data-role="eat-fill"></div></div>
      <span class="wc-eat-label" data-role="eat-label">进食中</span>
    `;
    this.root.appendChild(this.eatProgressEl);
    this.eatProgressFillEl = this.eatProgressEl.querySelector('[data-role="eat-fill"]') as HTMLDivElement;
    this.eatProgressLabelEl = this.eatProgressEl.querySelector('[data-role="eat-label"]') as HTMLSpanElement;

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

    // 4b. Top-right Status Effects / Buffs HUD stack (positioned below F3 toggle)
    this.statusEffectsEl = document.createElement('div');
    this.statusEffectsEl.className = 'wc-status-effects hidden';
    this.statusEffectsEl.dataset.role = 'status-effects';
    this.root.appendChild(this.statusEffectsEl);

    // 5. Top-center general toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'wc-toast';
    this.root.appendChild(this.toastEl);

    // 6. Bottom Survival Vitals bars + 9-slot hotbar + item name toast
    this.hotbarWrapEl = document.createElement('div');
    this.hotbarWrapEl.className = 'wc-hotbar-wrap';

    this.itemToastEl = document.createElement('div');
    this.itemToastEl.className = 'wc-item-toast';

    // Survival Vitals bar directly above hotbar
    this.vitalsBarEl = document.createElement('div');
    this.vitalsBarEl.className = 'wc-vitals-bar hidden';
    this.vitalsBarEl.dataset.role = 'survival-vitals';
    this.vitalsBarEl.innerHTML = `
      <div class="wc-vitals-col wc-vitals-left">
        <div class="wc-vitals-row wc-vitals-armor hidden" data-role="vitals-armor"></div>
        <div class="wc-vitals-row wc-vitals-absorption hidden" data-role="vitals-absorption"></div>
        <div class="wc-vitals-row wc-vitals-health" data-role="vitals-health"></div>
      </div>
      <div class="wc-vitals-col wc-vitals-right">
        <div class="wc-vitals-row wc-vitals-air hidden" data-role="vitals-air"></div>
        <div class="wc-vitals-row wc-vitals-hunger" data-role="vitals-hunger"></div>
      </div>
    `;
    this.armorRowEl = this.vitalsBarEl.querySelector('[data-role="vitals-armor"]') as HTMLDivElement;
    this.absorptionRowEl = this.vitalsBarEl.querySelector(
      '[data-role="vitals-absorption"]',
    ) as HTMLDivElement;
    this.healthRowEl = this.vitalsBarEl.querySelector('[data-role="vitals-health"]') as HTMLDivElement;
    this.airRowEl = this.vitalsBarEl.querySelector('[data-role="vitals-air"]') as HTMLDivElement;
    this.hungerRowEl = this.vitalsBarEl.querySelector('[data-role="vitals-hunger"]') as HTMLDivElement;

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
    hintsEl.textContent = 'E 背包/护甲/合成/图鉴 · Q 丢弃 · F5 视角 · F3 调试 · ESC 菜单';

    this.hotbarWrapEl.append(this.itemToastEl, this.vitalsBarEl, this.hotbarEl, hintsEl);
    this.root.appendChild(this.hotbarWrapEl);

    // 6b. Death & Respawn Modal Overlay
    this.deathBackdrop = document.createElement('div');
    this.deathBackdrop.className = 'wc-death-backdrop hidden';
    this.deathBackdrop.dataset.role = 'death-screen';
    this.deathBackdrop.innerHTML = `
      <div class="wc-death-card">
        <div class="wc-death-emblem" aria-hidden="true">
          <svg viewBox="0 0 36 36">
            <path d="M18 31.5L5.2 19C2.2 16 2.2 10.6 5.4 7.6 8.2 4.8 12.8 5 15.6 7.8L18 10.4l2.4-2.6c2.8-2.8 7.4-3 10.2-.2 3.2 3 3.2 8.4.2 11.4L18 31.5z" fill="rgba(180,38,38,0.28)" stroke="#e55a54" stroke-width="2"/>
            <path d="M18 10.4l-2.5 5.6 3.5 3-2.5 5.5 1.5 6" fill="none" stroke="#160c0c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <h2 class="wc-death-title">你死了！</h2>
        <div class="wc-death-cause" data-role="death-cause">你阵亡了</div>
        <div class="wc-death-actions">
          <button type="button" class="wc-btn wc-btn-respawn" data-role="death-respawn">重生</button>
          <button type="button" class="wc-btn wc-btn-death-menu" data-role="death-menu">返回主菜单</button>
        </div>
      </div>
    `;
    this.root.appendChild(this.deathBackdrop);
    this.deathCauseEl = this.deathBackdrop.querySelector('[data-role="death-cause"]') as HTMLDivElement;
    this.deathRespawnBtn = this.deathBackdrop.querySelector(
      '[data-role="death-respawn"]',
    ) as HTMLButtonElement;
    this.deathMenuBtn = this.deathBackdrop.querySelector(
      '[data-role="death-menu"]',
    ) as HTMLButtonElement;

    this.deathRespawnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.deathRespawnBtn.disabled = true;
      this.deathRespawnBtn.textContent = '重生中…';
      this.deathOnRespawn?.();
    });
    this.deathMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cb = this.deathOnMainMenu;
      this.hideDeathScreen();
      cb?.();
    });

    // 7. Inventory, Armor, Crafting & Creative Catalog Modal (Key E)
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
    this.root.appendChild(this.invBackdrop);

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
    this.catalogFiltersEl = panel.querySelector('[data-role="catalog-filters"]') as HTMLDivElement;
    this.catalogSearchEl = panel.querySelector('[data-role="catalog-search"]') as HTMLInputElement;
    this.catalogGrid = panel.querySelector('[data-grid="catalog"]') as HTMLDivElement;
    this.catalogNotice = panel.querySelector('[data-role="catalog-notice"]') as HTMLDivElement;
    this.craftNoticeEl = panel.querySelector('[data-role="craft-notice"]') as HTMLDivElement;
    this.craftFiltersEl = panel.querySelector('[data-role="craft-filters"]') as HTMLDivElement;
    this.craftListEl = panel.querySelector('[data-role="craft-list"]') as HTMLDivElement;
    this.craftDetailEl = panel.querySelector('[data-role="craft-detail"]') as HTMLDivElement;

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

    this.catalogSearchEl.addEventListener('input', () => {
      this.catalogSearchQuery = this.catalogSearchEl.value.trim().toLowerCase();
      this.rebuildCatalog();
    });
    this.catalogSearchEl.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape') {
        e.stopPropagation();
      }
    });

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
        this.gameMode === 'creative' ||
        this.inventory.countItem(BlockId.LEATHER_BOOTS) > 0 ||
        this.armorSlots[3]?.blockId === BlockId.LEATHER_BOOTS;
      if (!this.wearingSnowBoots && !canEquip) {
        this.showToast('需先拥有「防陷雪靴」（可在合成标签制作或切换创造模式）', 'info', 2400);
        return;
      }
      const next = !this.wearingSnowBoots;
      this.setWearingSnowBoots(next);
      this.onToggleSnowBoots?.(next);
    });

    // 8. Expanded Container & Workstation Modal (Chest/Barrel/Hopper/Dispenser/Dropper/Furnaces/Brewing)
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
            <span data-role="container-section-hint">左键整组转移 · 右键放1个 · Shift+点击快转</span>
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
    this.containerSectionHintEl = cPanel.querySelector(
      '[data-role="container-section-hint"]',
    ) as HTMLSpanElement;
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
      this.syncArmorFromInventoryIfSupported();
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
    this.syncArmorFromInventoryIfSupported();
    this.setGameMode(this.gameMode);
    this.refreshArmorSlotsUI();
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

  // =========================================================================
  // Bug #2: Survival Vitals HUD, Eating Indicator, Overlays & Death Screen
  // =========================================================================

  /**
   * Updates all Survival Vitals bars above the hotbar (Armor, Gold Absorption,
   * Health, Oxygen/Air, Hunger), plus hurt flash, fire flame edge, frost sync,
   * and eating/drinking progress indicator. Hidden automatically in Creative mode.
   */
  public updateSurvivalVitals(
    state: SurvivalHUDState,
    armorDefense: number,
    gameMode: GameMode,
    extraFlags?: SurvivalVitalsVisualFlags,
  ): void {
    this.lastVitalsState = state;
    this.lastArmorDefense = armorDefense;

    const showBars = gameMode === 'survival' && !state.isDead && !this.deathScreenVisible;
    this.vitalsBarEl.classList.toggle('hidden', !showBars);

    // Full-screen survival overlays (active whenever hurt/on-fire/nausea/suffocating)
    const hurtAmt = Number.isFinite(state.hurtFlash)
      ? Math.max(0, Math.min(1, state.hurtFlash))
      : 0;
    this.hurtOverlay.classList.toggle('active', hurtAmt > 0.01);
    this.hurtOverlay.style.opacity = hurtAmt > 0.01 ? hurtAmt.toFixed(3) : '0';

    const onFire = (gameMode === 'survival' && state.fireTicks > 0 && !state.isDead) || this.flagOnFire;
    this.fireOverlay.classList.toggle('active', onFire);

    if (extraFlags?.underwater !== undefined) {
      this.isUnderwater = extraFlags.underwater;
    }
    if (extraFlags?.suffocating !== undefined) {
      this.isSuffocating = extraFlags.suffocating;
      this.suffocationOverlay.classList.toggle('active', this.isSuffocating);
    }
    if (extraFlags?.nausea !== undefined) {
      this.syncNauseaOverlay(Math.max(extraFlags.nausea, this.effectNausea, this.flagNausea));
    }

    // Sync Powder Snow frost overlay if survival vitals tracks higher freezeProgress
    if (gameMode === 'survival' && Math.abs(state.freezeProgress - this.freezeProgress) > 0.004) {
      this.setFreezeProgress(state.freezeProgress);
    }

    // Eating / Drinking progress indicator near crosshair
    if (state.isEating && state.eatProgress > 0.005 && !state.isDead && !this.deathScreenVisible) {
      const heldId = this.inventory.getSelectedSlot().blockId;
      const foodProps = getFoodProps(heldId);
      const isDrink = foodProps?.isDrink === true || isPotionItem(heldId);
      this.setEatProgress(state.eatProgress, isDrink);
    } else {
      this.setEatProgress(0, false);
    }

    if (!showBars) {
      this.lastVitalsSignature = 'hidden';
      return;
    }

    const hpHalf = Math.max(0, Math.ceil(state.health));
    const maxHpHalf = Math.max(2, Math.ceil(state.maxHealth));
    const absHalf = Math.max(0, Math.ceil(state.absorption));
    const armorInt = Math.max(0, Math.min(20, Math.round(armorDefense)));
    const foodInt = Math.max(0, Math.min(20, Math.round(state.foodLevel)));
    const maxAir = Math.max(1, state.maxAir || 300);
    const clampedAir = Math.max(0, Math.min(maxAir, Math.round(state.air)));
    const showAir = clampedAir < maxAir || this.isUnderwater;
    const airTicksPerBubble = maxAir / 10;
    const fullBubbles = Math.floor(clampedAir / airTicksPerBubble);
    const remAir = clampedAir - fullBubbles * airTicksPerBubble;
    const hasPopBubble = clampedAir > 0 && fullBubbles < 10 && remAir > 0 && remAir <= 8;
    const extraFullBubble = clampedAir > 0 && fullBubbles < 10 && remAir > 8 ? 1 : 0;
    const shownFullBubbles = Math.min(10, fullBubbles + extraFullBubble);

    const hasWither = extraFlags?.hasWither ?? this.effectHasWither;
    const hasPoison = extraFlags?.hasPoison ?? this.effectHasPoison;
    const hasHunger = extraFlags?.hasHunger ?? this.effectHasHunger;
    const isFrozen = state.isFrozen || state.freezeProgress >= 0.85;

    const heartTone: HeartTone = hasWither
      ? 'wither'
      : hasPoison
        ? 'poison'
        : isFrozen
          ? 'frozen'
          : 'normal';
    const lowHp = hpHalf > 0 && hpHalf <= 4;
    const hurtPulse = hurtAmt > 0.25;
    const lowFood = foodInt <= 6;

    const sig = `${hpHalf}/${maxHpHalf}|${absHalf}|${armorInt}|${foodInt}|${showAir ? 1 : 0}:${shownFullBubbles}:${hasPopBubble ? 1 : 0}|${heartTone}|${lowHp ? 1 : 0}|${hurtPulse ? 1 : 0}|${hasHunger ? 1 : 0}|${lowFood ? 1 : 0}`;
    if (sig === this.lastVitalsSignature) return;
    this.lastVitalsSignature = sig;

    // 1. Left-top: Armor bar (10 icons = 20 defense, shown when armorDefense > 0)
    const showArmor = armorInt > 0;
    this.armorRowEl.classList.toggle('hidden', !showArmor);
    if (showArmor) {
      let armorHtml = '';
      for (let i = 0; i < 10; i++) {
        const threshold = (i + 1) * 2;
        const fill: VitalFill =
          armorInt >= threshold ? 'full' : armorInt === threshold - 1 ? 'half' : 'empty';
        armorHtml += buildArmorSvg(fill);
      }
      this.armorRowEl.innerHTML = armorHtml;
    }

    // 2. Left-middle: Gold Absorption Hearts (when absorption > 0)
    const showAbsorption = absHalf > 0;
    this.absorptionRowEl.classList.toggle('hidden', !showAbsorption);
    if (showAbsorption) {
      const absSlots = Math.min(10, Math.ceil(absHalf / 2));
      let absHtml = '';
      for (let i = 0; i < absSlots; i++) {
        const threshold = (i + 1) * 2;
        const fill: VitalFill =
          absHalf >= threshold ? 'full' : absHalf === threshold - 1 ? 'half' : 'empty';
        absHtml += buildHeartSvg(fill, 'absorption', lowHp ? i : -1);
      }
      this.absorptionRowEl.innerHTML = absHtml;
    }

    // 3. Left-bottom: Health bar (10 hearts = 20 HP)
    this.healthRowEl.classList.toggle('low-jitter', lowHp);
    this.healthRowEl.classList.toggle('hurt-flash', hurtPulse);
    const totalHearts = Math.min(10, Math.ceil(maxHpHalf / 2));
    let healthHtml = '';
    for (let i = 0; i < totalHearts; i++) {
      const threshold = (i + 1) * 2;
      const fill: VitalFill =
        hpHalf >= threshold ? 'full' : hpHalf === threshold - 1 ? 'half' : 'empty';
      healthHtml += buildHeartSvg(fill, heartTone, lowHp ? i : -1);
    }
    this.healthRowEl.innerHTML = healthHtml;

    // 4. Right-top: Oxygen / Air bubbles (10 bubbles = 300 ticks, right-to-left)
    this.airRowEl.classList.toggle('hidden', !showAir);
    if (showAir) {
      let airHtml = '';
      for (let i = 9; i >= 0; i--) {
        if (i < shownFullBubbles) {
          airHtml += buildAirBubbleSvg('full');
        } else if (i === shownFullBubbles && hasPopBubble) {
          airHtml += buildAirBubbleSvg('pop');
        } else {
          airHtml += buildAirBubbleSvg('empty');
        }
      }
      this.airRowEl.innerHTML = airHtml;
    }

    // 5. Right-bottom: Hunger drumsticks (10 drumsticks = 20 food, right-to-left)
    this.hungerRowEl.classList.toggle('low-jitter', lowFood);
    let foodHtml = '';
    for (let i = 9; i >= 0; i--) {
      const threshold = (i + 1) * 2;
      const fill: VitalFill =
        foodInt >= threshold ? 'full' : foodInt === threshold - 1 ? 'half' : 'empty';
      foodHtml += buildFoodSvg(fill, hasHunger, lowFood ? i : -1);
    }
    this.hungerRowEl.innerHTML = foodHtml;
  }

  /** Updates the subtle eating/drinking progress bar beneath the crosshair (`progress` in `0..1`). */
  public setEatProgress(progress: number, isDrink = false): void {
    const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    const active =
      clamped > 0.005 &&
      !this.inventoryOpen &&
      !this.containerState &&
      !this.deathScreenVisible &&
      !this.spyglassActive;
    this.eatProgressEl.classList.toggle('visible', active);
    this.eatProgressEl.classList.toggle('drink', isDrink);
    if (active) {
      this.eatProgressFillEl.style.width = `${(clamped * 100).toFixed(1)}%`;
      this.eatProgressLabelEl.textContent = isDrink ? '饮用中' : '进食中';
    }
  }

  /** Shows the crimson-charcoal Minecraft-style Death & Respawn overlay. */
  public showDeathScreen(
    deathMessage: string,
    onRespawn: () => void,
    onMainMenu: () => void,
  ): void {
    this.deathOnRespawn = onRespawn;
    this.deathOnMainMenu = onMainMenu;
    this.deathRespawnBtn.disabled = false;
    this.deathRespawnBtn.textContent = '重生';
    this.deathCauseEl.textContent = deathMessage || '你死了';

    if (this.inventoryOpen) {
      this.inventoryOpen = false;
      this.craftingTableOpen = false;
      this.heldSlotIndex = null;
      this.invBackdrop.classList.add('hidden');
    }
    if (this.containerState) {
      this.containerState = null;
      this.containerCallbacks = null;
      this.containerHeldRef = null;
      this.containerBackdrop.classList.add('hidden');
    }
    this.hideTooltip();
    this.setEatProgress(0, false);

    if (!this.deathScreenVisible) {
      this.deathScreenVisible = true;
      this.deathBackdrop.classList.remove('hidden');
      this.vitalsBarEl.classList.add('hidden');
      this.syncCrosshairVisibility();
    }
  }

  /** Hides the Death & Respawn overlay cleanly. */
  public hideDeathScreen(): void {
    if (!this.deathScreenVisible) return;
    this.deathScreenVisible = false;
    this.deathOnRespawn = null;
    this.deathOnMainMenu = null;
    this.deathBackdrop.classList.add('hidden');
    this.lastVitalsSignature = '';
    this.syncCrosshairVisibility();
  }

  public isDeathScreenVisible(): boolean {
    return this.deathScreenVisible;
  }

  /**
   * Synchronizes F3 Debug Overlay visibility state on `#hud-root` so top-right
   * Status Effect Buff badges offset cleanly left of `.wc-debug-col` with zero overlap.
   */
  public setF3Open(open: boolean): void {
    if (this.f3Open === open) return;
    this.f3Open = open;
    this.root.classList.toggle('wc-f3-open', open);
  }

  public isF3Open(): boolean {
    return this.f3Open;
  }

  // =========================================================================
  // Bug #7: Status Effects / Buffs HUD (Top-Right Stack)
  // =========================================================================

  /**
   * Renders the top-right Status Effects / Buffs stack below the F3 toggle button.
   * Each active effect displays its SVG icon, Chinese name, Roman numeral level,
   * live `MM:SS` countdown, color-coded beneficial/harmful accent, and expiry pulse (`<= 200` ticks).
   */
  public updateStatusEffects(effects: ReadonlyArray<ActiveStatusEffect>): void {
    let hasPoison = false;
    let hasWither = false;
    let hasHunger = false;
    let nausea = 0;

    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i];
      if (eff.id === 'poison') hasPoison = true;
      else if (eff.id === 'wither') hasWither = true;
      else if (eff.id === 'hunger') hasHunger = true;
      else if (eff.id === 'nausea') {
        const elapsed = Math.max(0, eff.initialDurationTicks - eff.remainingTicks);
        const fadeIn = Math.min(1, (elapsed + 1) / 20);
        const fadeOut = Math.min(1, eff.remainingTicks / 20);
        nausea = Math.min(fadeIn, fadeOut);
      }
    }

    const flagsChanged =
      hasPoison !== this.effectHasPoison ||
      hasWither !== this.effectHasWither ||
      hasHunger !== this.effectHasHunger;

    this.effectHasPoison = hasPoison;
    this.effectHasWither = hasWither;
    this.effectHasHunger = hasHunger;
    this.effectNausea = nausea;
    this.syncNauseaOverlay(Math.max(this.effectNausea, this.flagNausea));

    if (flagsChanged && this.lastVitalsState) {
      this.updateSurvivalVitals(this.lastVitalsState, this.lastArmorDefense, this.gameMode);
    }

    if (effects.length === 0) {
      if (this.lastEffectsSignature !== '') {
        this.lastEffectsSignature = '';
        this.statusEffectsEl.innerHTML = '';
        this.statusEffectsEl.classList.add('hidden');
      }
      return;
    }

    // Build compact signature at 1-second granularity + progress bucket to avoid redundant DOM churn
    let sig = '';
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      const sec = Math.max(0, Math.ceil(e.remainingTicks / 20));
      const expiring = e.remainingTicks <= 200 ? 1 : 0;
      sig += `${e.id}:${e.amplifier}:${sec}:${expiring};`;
    }
    if (sig === this.lastEffectsSignature) return;
    this.lastEffectsSignature = sig;

    let html = '';
    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i];
      const def = STATUS_EFFECT_DEFS[eff.id];
      if (!def) continue;
      const isHarmful = def.category === 'harmful';
      const expiring = eff.remainingTicks <= 200;
      const roman = toRomanNumeral(eff.amplifier + 1);
      const timeStr = formatDurationMMSS(eff.remainingTicks);
      const pct =
        eff.initialDurationTicks > 0
          ? Math.max(0, Math.min(100, (eff.remainingTicks / eff.initialDurationTicks) * 100))
          : 100;
      const iconColor = resolveReadableEffectColor(eff.id, def.color, def.cssColor);

      html += `
        <div class="wc-effect-badge ${isHarmful ? 'harmful' : 'beneficial'}${expiring ? ' expiring' : ''}" data-effect-id="${eff.id}" style="--wc-eff-color: ${iconColor}; --wc-eff-raw-color: ${def.cssColor};">
          <div class="wc-effect-icon">
            <svg viewBox="0 0 20 20" aria-hidden="true">${def.iconSvg}</svg>
          </div>
          <div class="wc-effect-info">
            <div class="wc-effect-name">${def.displayName} <span class="wc-effect-level">${roman}</span></div>
            <div class="wc-effect-time">${timeStr}</div>
          </div>
          <div class="wc-effect-progress"><span style="width:${pct.toFixed(1)}%"></span></div>
        </div>
      `;
    }

    this.statusEffectsEl.innerHTML = html;
    this.statusEffectsEl.classList.remove('hidden');
  }

  private syncNauseaOverlay(intensity: number): void {
    const clamped = Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 0;
    const active = clamped > 0.01 && !this.deathScreenVisible;
    this.nauseaOverlay.classList.toggle('active', active);
    this.nauseaOverlay.style.opacity = active ? (clamped * 0.85).toFixed(3) : '0';
  }

  // =========================================================================
  // 4-Slot Armor Panel (Backpack Tab)
  // =========================================================================

  /** Updates the 4 displayed armor slots (`[0=helmet, 1=chestplate, 2=leggings, 3=boots]`). */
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

  public getArmorSlots(): InventorySlot[] {
    return this.armorSlots.map((s) => ({ blockId: s.blockId, count: s.count }));
  }

  /** Returns the currently highlighted Backpack/Hotbar slot index, or `null` if none selected. */
  public getHeldSlotIndex(): number | null {
    return this.heldSlotIndex;
  }

  /** Clears any active slot selection highlight in the Backpack modal. */
  public clearHeldSlot(): void {
    if (this.heldSlotIndex !== null) {
      this.heldSlotIndex = null;
      this.refreshSlots(false);
    }
  }

  /** Safely mirrors armor slots from `Inventory` if Wave 2 armor accessors are present. */
  private syncArmorFromInventoryIfSupported(): void {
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

  private createArmorSlotElement(slotIdx: 0 | 1 | 2 | 3): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot wc-armor-slot';
    el.dataset.armorSlot = String(slotIdx);
    el.title = ARMOR_SLOT_LABELS[slotIdx];

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const fromInvIdx = this.heldSlotIndex;
      if (this.onArmorSlotClick) {
        this.onArmorSlotClick(slotIdx, fromInvIdx);
        this.heldSlotIndex = null;
        this.hideTooltip();
        this.refreshSlots(false);
        this.refreshArmorSlotsUI();
        return;
      }

      // Direct fallback if Inventory supports Wave 2 armor methods
      const maybeArmorInv = this.inventory as unknown as {
        swapArmorWithSlot?: (armorIdx: 0 | 1 | 2 | 3, invIdx: number) => boolean;
        getArmorSlot?: (armorIdx: 0 | 1 | 2 | 3) => InventorySlot;
        setArmorSlot?: (armorIdx: 0 | 1 | 2 | 3, slot: InventorySlot) => void;
      };
      if (fromInvIdx !== null && typeof maybeArmorInv.swapArmorWithSlot === 'function') {
        maybeArmorInv.swapArmorWithSlot(slotIdx, fromInvIdx);
        this.heldSlotIndex = null;
        this.hideTooltip();
        this.syncArmorFromInventoryIfSupported();
        this.refreshSlots(false);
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
            this.hideTooltip();
            this.syncArmorFromInventoryIfSupported();
          }
        }
      }
    });

    el.addEventListener('mouseenter', (e) => {
      const slot = this.armorSlots[slotIdx];
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        this.showSlotDataTooltip(slot, e, false);
      } else {
        this.tooltipEl.innerHTML = `
          <div class="wc-tooltip-title">${ARMOR_SLOT_LABELS[slotIdx]}槽位</div>
          <div class="wc-tooltip-meta">选中背包护甲后点击穿戴 · 点击已穿戴装备卸下</div>
        `;
        this.tooltipEl.classList.add('visible');
        this.moveTooltip(e);
      }
    });
    el.addEventListener('mousemove', (e) => this.moveTooltip(e));
    el.addEventListener('mouseleave', () => this.hideTooltip());

    return el;
  }

  private refreshArmorSlotsUI(): void {
    let totalDefense = 0;
    let totalToughness = 0;

    for (let i = 0; i < 4; i++) {
      const el = this.armorSlotEls[i];
      if (!el) continue;
      const slot = this.armorSlots[i];
      el.innerHTML = '';

      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        el.classList.add('equipped');
        const def = getBlockDef(slot.blockId);
        el.appendChild(this.createIconElement(def));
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
      this.gameMode === 'creative' ||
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
    this.snowBootsIconHost.appendChild(this.createIconElement(getBlockDef(BlockId.LEATHER_BOOTS)));

    this.snowBootsHudBadge.classList.toggle('hidden', !this.wearingSnowBoots);
  }

  /** Toggles the 4.5× brushed-brass & verdigris optical Spyglass reticle viewport mask. */
  public setSpyglassActive(active: boolean): void {
    if (this.spyglassActive === active) return;
    this.spyglassActive = active;
    this.spyglassOverlay.classList.toggle('active', active);
    this.hotbarWrapEl.classList.toggle('wc-spyglass-hidden', active);
    if (active) {
      this.setEatProgress(0, false);
    }
    this.syncCrosshairVisibility();
  }

  public isSpyglassActive(): boolean {
    return this.spyglassActive;
  }

  /** Sets the active F5 camera perspective (hides crosshair automatically in `'third_front'`). */
  public setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    this.cameraMode = mode;
    this.syncCrosshairVisibility();
  }

  private syncCrosshairVisibility(): void {
    const show =
      this.crosshairRequestedVisible &&
      !this.spyglassActive &&
      !this.deathScreenVisible &&
      this.cameraMode !== 'third_front';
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
        const slot = this.inventory.getSlot(slotIdx);
        const armorProps = slot.count > 0 ? getArmorProps(slot.blockId) : undefined;
        if (armorProps) {
          if (this.onArmorSlotClick) {
            this.onArmorSlotClick(armorProps.slot, slotIdx);
          } else {
            const maybeArmorInv = this.inventory as unknown as {
              swapArmorWithSlot?: (armorIdx: 0 | 1 | 2 | 3, invIdx: number) => boolean;
            };
            maybeArmorInv.swapArmorWithSlot?.(armorProps.slot, slotIdx);
            this.syncArmorFromInventoryIfSupported();
          }
          this.hideTooltip();
          this.refreshSlots(false);
          this.refreshArmorSlotsUI();
          return;
        }
        this.inventory.quickMoveSlot(slotIdx);
        this.hideTooltip();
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
        this.hideTooltip();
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

  private isContainerOutputOnlySlot(ref: HeldSlotRef): boolean {
    return (
      ref.area === 'container' &&
      ref.index === 2 &&
      this.containerState !== null &&
      isFurnaceKind(this.containerState.kind)
    );
  }

  private createContainerSlotElement(containerIdx: number, placeholderText?: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.containerSlot = String(containerIdx);
    if (placeholderText) {
      el.dataset.slotHint = placeholderText;
    }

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
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        this.showSlotDataTooltip(slot, e, false);
      } else if (placeholderText) {
        const takeOnly = this.isContainerOutputOnlySlot({ area: 'container', index: containerIdx });
        this.tooltipEl.innerHTML = `
          <div class="wc-tooltip-title">${placeholderText}</div>
          <div class="wc-tooltip-meta">${takeOnly ? '仅可取出冶炼产物 · Shift+点击快速收取' : '左键放入整组 · 右键放入 1 个'}</div>
        `;
        this.tooltipEl.classList.add('visible');
        this.moveTooltip(e);
      }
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

    // #45-3: Furnace / Blast Furnace / Smoker output slot (index 2) is strictly take-only
    if (this.isContainerOutputOnlySlot(target)) {
      this.containerHeldRef = null;
      this.hideTooltip();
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
        containerMutated = srcRef.area === 'container' || target.area === 'container';
        this.containerHeldRef = null;
      } else if (
        this.isContainerOutputOnlySlot(srcRef) &&
        dstSlot.blockId !== BlockId.AIR &&
        dstSlot.count > 0
      ) {
        // Never swap a non-matching occupied slot back into Furnace output slot 2
        this.containerHeldRef = null;
      } else {
        const prevDstId = dstSlot.blockId as BlockId;
        const prevDstCount = dstSlot.count;
        this.writeSlotByRef(target, srcSlot.blockId as BlockId, srcSlot.count);
        this.writeSlotByRef(srcRef, prevDstId, prevDstCount);
        containerMutated = srcRef.area === 'container' || target.area === 'container';
        this.containerHeldRef = null;
      }
    }

    if (containerMutated) {
      this.emitContainerChange();
    }
    this.hideTooltip();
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

  private getContainerShiftTargetIndices(kind: ContainerKind, blockId: BlockId, slotCount: number): number[] {
    if (isFurnaceKind(kind)) {
      const isFuel = getFuelTicks(blockId) > 0;
      return isFuel ? [1, 0] : [0];
    }
    if (kind === 'brewing_stand') {
      if (blockId === BlockId.BLAZE_POWDER) {
        return [4, 0];
      }
      if (isPotionItem(blockId) || blockId === BlockId.GLASS_BOTTLE) {
        return [1, 2, 3];
      }
      return [0];
    }
    const indices: number[] = [];
    for (let i = 0; i < slotCount; i++) {
      indices.push(i);
    }
    return indices;
  }

  private quickTransferPlayerToContainer(playerSlotIdx: number): void {
    if (!this.containerState) return;
    const src = this.inventory.getSlot(playerSlotIdx);
    if (src.blockId === BlockId.AIR || src.count <= 0) return;

    const maxStack = getMaxStackSize(src.blockId);
    let remaining = src.count;
    const blockId = src.blockId as BlockId;
    const slots = this.containerState.slots;
    const targetIndices = this.getContainerShiftTargetIndices(
      this.containerState.kind,
      blockId,
      slots.length,
    );

    if (maxStack > 1) {
      for (const i of targetIndices) {
        if (remaining <= 0) break;
        const dst = slots[i];
        if (!dst) continue;
        if (dst.blockId === blockId && dst.count > 0 && dst.count < maxStack) {
          const add = Math.min(maxStack - dst.count, remaining);
          dst.count += add;
          remaining -= add;
        }
      }
    }
    for (const i of targetIndices) {
      if (remaining <= 0) break;
      const dst = slots[i];
      if (!dst) continue;
      if (dst.blockId === BlockId.AIR || dst.count <= 0) {
        const add = Math.min(maxStack, remaining);
        slots[i] = { blockId, count: add };
        remaining -= add;
      }
    }

    if (remaining !== src.count) {
      this.inventory.setSlot(playerSlotIdx, remaining > 0 ? blockId : BlockId.AIR, remaining);
      this.containerHeldRef = null;
      this.hideTooltip();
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
      this.hideTooltip();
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
    const armor = getArmorProps(slot.blockId);
    const tool = getToolProps(slot.blockId);
    const food = getFoodProps(slot.blockId);
    const fuelTicks = getFuelTicks(slot.blockId);

    const tags: string[] = [];
    if (armor) {
      tags.push(`护甲 +${armor.defense}`);
      if (armor.toughness > 0) tags.push(`韧性 +${armor.toughness}`);
      if (armor.preventsFreeze) tags.push('抗寒');
    } else if (tool) {
      tags.push(`攻击 ${tool.attackDamage}`);
      tags.push(`挖掘 ${tool.speedMult}×`);
    } else if (food) {
      if (food.isDrink) {
        tags.push(isPotionItem(slot.blockId) ? '药水饮品' : '饮品');
      } else {
        tags.push(`饱食 +${food.nutrition}`);
      }
    }
    if (def.waxed) tags.push('已涂蜡');
    if (def.lightEmission > 0) tags.push(`光照 ${def.lightEmission}`);
    if (fuelTicks > 0) tags.push(`燃料 ${(fuelTicks / 200).toFixed(1)}项`);

    const countLabel =
      maxStack === 1
        ? armor
          ? '护甲'
          : isPotionItem(slot.blockId)
            ? '药水'
            : '装备'
        : allowCreativeInfinity && this.gameMode === 'creative'
          ? '∞'
          : `×${slot.count}`;
    const extraMeta = tags.length > 0 ? ` · ${tags.join(' · ')}` : '';
    this.tooltipEl.innerHTML = `
      <div class="wc-tooltip-title">${def.displayName}</div>
      <div class="wc-tooltip-meta">${def.name} [${def.id}] · ${countLabel}${extraMeta}</div>
    `;
    this.tooltipEl.classList.add('visible');
    this.moveTooltip(e);
  }

  private moveTooltip(e: MouseEvent): void {
    const offset = 14;
    const x = Math.min(window.innerWidth - 220, e.clientX + offset);
    const y = Math.max(10, e.clientY - 46);
    this.tooltipEl.style.left = `${x}px`;
    this.tooltipEl.style.top = `${y}px`;
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
  }

  public setIconDataUrls(icons: ReadonlyMap<BlockId, string>): void {
    this.iconDataUrls = icons;
    this.refreshArmorSlotsUI();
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
    if (mode === 'creative') {
      this.vitalsBarEl.classList.add('hidden');
      this.lastVitalsSignature = 'hidden';
    } else if (this.lastVitalsState) {
      this.updateSurvivalVitals(this.lastVitalsState, this.lastArmorDefense, mode);
    }
    this.refreshSnowBootsUI();
    this.updateCatalogNotice();
    this.rebuildCatalog();
    this.renderCraftingTab();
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
      !this.inventoryOpen &&
      !this.containerState &&
      !this.spyglassActive &&
      !this.deathScreenVisible &&
      hint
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
    onFire?: boolean;
    nausea?: number;
    suffocating?: boolean;
    cameraMode?: CameraMode;
  }): void {
    if (flags.flying !== undefined) {
      this.flightBadge.classList.toggle('hidden', !flags.flying);
    }
    if (flags.sneaking !== undefined) {
      this.sneakBadge.classList.toggle('hidden', !flags.sneaking);
    }
    if (flags.underwater !== undefined) {
      this.isUnderwater = flags.underwater;
      this.underwaterOverlay.classList.toggle('active', flags.underwater);
    }
    if (flags.freezeProgress !== undefined) {
      this.setFreezeProgress(flags.freezeProgress);
    }
    if (flags.wearingSnowBoots !== undefined && flags.wearingSnowBoots !== this.wearingSnowBoots) {
      this.setWearingSnowBoots(flags.wearingSnowBoots);
    }
    if (flags.onFire !== undefined) {
      this.flagOnFire = flags.onFire;
      this.fireOverlay.classList.toggle('active', flags.onFire);
    }
    if (flags.nausea !== undefined) {
      this.flagNausea = flags.nausea;
      this.syncNauseaOverlay(Math.max(this.flagNausea, this.effectNausea));
    }
    if (flags.suffocating !== undefined) {
      this.isSuffocating = flags.suffocating;
      this.suffocationOverlay.classList.toggle('active', flags.suffocating);
    }
    if (flags.cameraMode !== undefined) {
      this.setCameraMode(flags.cameraMode);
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
  // Inventory, Armor, Crafting & Creative Catalog Modal (Key E)
  // =========================================================================

  public isInventoryOpen(): boolean {
    return this.inventoryOpen;
  }

  public openInventory(tab?: InventoryTab, opts?: OpenInventoryOptions): void {
    if (this.deathScreenVisible) return;
    if (this.containerState) {
      this.closeContainer();
    }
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
      this.setCrosshairVisible(false);
      this.refreshSlots(false);
      if (this.activeTab === 'crafting') {
        this.renderCraftingTab();
      }
      this.onInventoryToggle?.(true);
    } else if (this.activeTab === 'crafting') {
      this.renderCraftingTab();
    }
  }

  /** Alias for `openInventory(tab, opts)` supporting Crafting Table RMB gating (`craftingTable: true`). */
  public openBackpack(tab?: InventoryTab, opts?: OpenInventoryOptions): void {
    this.openInventory(tab, opts);
  }

  public isCraftingTableOpen(): boolean {
    return this.craftingTableOpen;
  }

  public closeInventory(): void {
    if (this.inventoryOpen) {
      this.inventoryOpen = false;
      this.craftingTableOpen = false;
      this.heldSlotIndex = null;
      this.hideTooltip();
      this.invBackdrop.classList.add('hidden');
      this.setCrosshairVisible(true);
      this.onInventoryToggle?.(false);
    }
  }

  public toggleInventory(): boolean {
    if (this.deathScreenVisible) return false;
    if (this.containerState) {
      this.closeContainer();
      return false;
    }
    if (this.inventoryOpen) {
      this.closeInventory();
    } else {
      this.openInventory(this.gameMode === 'creative' ? 'creative' : 'backpack', {
        craftingTable: false,
      });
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

  private isSmeltingOnlyRecipe(recipe: CraftingRecipe): boolean {
    const ext = recipe as ExtendedCraftingRecipe;
    return ext.isSmeltingOnly === true || recipe.category === 'smelting';
  }

  private requiresCraftingTableRecipe(recipe: CraftingRecipe): boolean {
    const ext = recipe as ExtendedCraftingRecipe;
    return ext.requiresCraftingTable === true;
  }

  private getRecipeLockState(recipe: CraftingRecipe): {
    locked: boolean;
    reason?: 'smelting' | 'crafting_table';
    badge?: string;
    detailNotice?: string;
  } {
    if (this.gameMode === 'creative') {
      return { locked: false };
    }
    if (this.isSmeltingOnlyRecipe(recipe)) {
      return {
        locked: true,
        reason: 'smelting',
        badge: '需用熔炉',
        detailNotice: '需使用熔炉/高炉/烟熏炉进行冶炼（生存模式下此页仅作配方图鉴参考）',
      };
    }
    if (this.requiresCraftingTableRecipe(recipe) && !this.craftingTableOpen) {
      return {
        locked: true,
        reason: 'crafting_table',
        badge: '需要工作台',
        detailNotice: '需要工作台 — 请放置并右键点击工作台以解锁 3×3 合成配方',
      };
    }
    return { locked: false };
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
      if (set.has(BlockId.OAK_PLANKS) && (set.has(BlockId.BIRCH_PLANKS) || set.has(BlockId.SPRUCE_PLANKS))) {
        return '任意木板';
      }
      if (set.has(BlockId.OAK_LOG) && (set.has(BlockId.BIRCH_LOG) || set.has(BlockId.SPRUCE_LOG))) {
        return '任意原木';
      }
      return `${getBlockDef(ing.blockId).displayName} 等`;
    }
    return getBlockDef(ing.blockId).displayName;
  }

  private updateCraftingContextBanner(): void {
    this.craftNoticeEl.classList.remove('table-connected', 'creative-mode');
    if (this.gameMode === 'creative') {
      this.craftNoticeEl.classList.add('creative-mode');
      this.craftNoticeEl.textContent = '创造模式 — 全部随身、工作台及冶炼配方均开放直接合成';
    } else if (this.craftingTableOpen) {
      this.craftNoticeEl.classList.add('table-connected');
      this.craftNoticeEl.textContent = '工作台 (3×3) 已开启 — 可合成全部工作台配方 · 冶炼请使用熔炉/高炉/烟熏炉';
    } else {
      this.craftNoticeEl.textContent = '随身合成 (2×2) — 3×3 配方需要工作台 · 冶炼配方需使用熔炉/高炉/烟熏炉';
    }
  }

  private rebuildCraftingFilters(): void {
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
    if (this.activeCraftingFilter === 'all') return true;
    if (this.activeCraftingFilter === 'tools_smelting') {
      return recipe.category === 'smelting' || recipe.category === 'tools';
    }
    return recipe.category === this.activeCraftingFilter;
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

  private renderCraftingTab(): void {
    this.updateCraftingContextBanner();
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

    // #49-11: Actually sort craftable recipes first, then unlocked recipes, then station-locked recipes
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
      iconWrap.appendChild(this.createIconElement(outDef));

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

    this.craftDetailEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'wc-craft-detail-head';
    const outIconBox = document.createElement('div');
    outIconBox.className = 'wc-craft-output-box';
    outIconBox.appendChild(this.createIconElement(outDef));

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
      iconHolder.appendChild(this.createIconElement(ingDef));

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
    craftOneBtn.addEventListener('click', () => {
      if (!this.craftingProvider || lock.locked) return;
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
    craftAllBtn.textContent = lock.locked
      ? '仅作图鉴参考'
      : maxTimes > 1
        ? `全部合成 (×${maxTimes})`
        : '全部合成';
    craftAllBtn.disabled = lock.locked || maxTimes <= 0;
    craftAllBtn.addEventListener('click', () => {
      if (!this.craftingProvider || lock.locked || maxTimes <= 0) return;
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

    if (lock.locked && lock.detailNotice) {
      const notice = document.createElement('div');
      notice.className = `wc-craft-lock-banner ${lock.reason ?? ''}`;
      notice.textContent = lock.detailNotice;
      this.craftDetailEl.append(header, ingList, notice, actions);
    } else {
      this.craftDetailEl.append(header, ingList, actions);
    }
  }

  // =========================================================================
  // Expanded Container & Workstation Modals (All 10 ContainerKinds)
  // =========================================================================

  public isContainerOpen(): boolean {
    return this.containerState !== null;
  }

  public getOpenContainerPos(): Vec3 | null {
    return this.containerState
      ? [this.containerState.pos[0], this.containerState.pos[1], this.containerState.pos[2]]
      : null;
  }

  private normalizeContainerSlots(kind: ContainerKind, rawSlots: readonly InventorySlot[]): InventorySlot[] {
    const minLen = isFurnaceKind(kind)
      ? 3
      : kind === 'brewing_stand'
        ? 5
        : kind === 'dispenser' || kind === 'dropper'
          ? 9
          : kind === 'hopper'
            ? 5
            : Math.max(27, rawSlots.length);
    const len = Math.max(minLen, rawSlots.length);
    const out: InventorySlot[] = [];
    for (let i = 0; i < len; i++) {
      const s = rawSlots[i];
      out.push(s ? { blockId: s.blockId, count: s.count } : { blockId: BlockId.AIR, count: 0 });
    }
    return out;
  }

  public openContainer(state: ContainerState, callbacks: ContainerModalCallbacks): void {
    if (this.deathScreenVisible) return;
    if (this.inventoryOpen) {
      this.inventoryOpen = false;
      this.invBackdrop.classList.add('hidden');
    }
    this.containerState = {
      kind: state.kind,
      pos: [state.pos[0], state.pos[1], state.pos[2]],
      title: state.title,
      slots: this.normalizeContainerSlots(state.kind, state.slots),
      burnTicks: state.burnTicks,
      burnMaxTicks: state.burnMaxTicks,
      cookTicks: state.cookTicks,
      cookMaxTicks: state.cookMaxTicks,
      brewTicks: state.brewTicks,
      fuel: state.fuel,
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
    const kindChanged = this.containerState.kind !== state.kind;
    this.containerState.kind = state.kind;
    this.containerState.title = state.title;
    this.containerState.slots = this.normalizeContainerSlots(state.kind, state.slots);
    this.containerState.burnTicks = state.burnTicks;
    this.containerState.burnMaxTicks = state.burnMaxTicks;
    this.containerState.cookTicks = state.cookTicks;
    this.containerState.cookMaxTicks = state.cookMaxTicks;
    this.containerState.brewTicks = state.brewTicks;
    this.containerState.fuel = state.fuel;
    if (kindChanged || this.containerSlotsEls.length !== this.containerState.slots.length) {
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

  private buildContainerSlotGrid(kind: ContainerKind, count: number): void {
    this.containerGridEl.innerHTML = '';
    this.containerGridEl.classList.remove(
      'wc-hopper-grid',
      'wc-dispenser-grid',
      'wc-workstation-host',
    );
    this.containerSlotsEls = [];
    this.furnaceFlameFillEl = null;
    this.furnaceArrowFillEl = null;
    this.furnaceProgressTextEl = null;
    this.brewingFuelFillEl = null;
    this.brewingArrowFillEl = null;
    this.brewingProgressTextEl = null;

    if (isFurnaceKind(kind)) {
      this.containerGridEl.classList.add('wc-workstation-host');
      const layout = document.createElement('div');
      layout.className = 'wc-furnace-layout';

      const leftCol = document.createElement('div');
      leftCol.className = 'wc-furnace-left';

      const inputSlot = this.createContainerSlotElement(0, '原料');
      const fuelSlot = this.createContainerSlotElement(1, '燃料');
      const outputSlot = this.createContainerSlotElement(2, '产物');
      outputSlot.classList.add('wc-furnace-output-slot');

      const flameWrap = document.createElement('div');
      flameWrap.className = 'wc-furnace-flame';
      flameWrap.title = '燃烧进度';
      flameWrap.innerHTML = `
        <svg class="wc-furnace-flame-bg" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2c2.2 3.4 6.5 6 6.5 11.4a6.5 6.5 0 1 1-13 0c0-3.1 1.7-5.8 3.6-7.7.3 2 1.6 3 2.3 3 1.2-1.9 1-4.3.6-6.7z"/>
        </svg>
        <div class="wc-furnace-flame-fill" data-role="furnace-flame-fill">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2c2.2 3.4 6.5 6 6.5 11.4a6.5 6.5 0 1 1-13 0c0-3.1 1.7-5.8 3.6-7.7.3 2 1.6 3 2.3 3 1.2-1.9 1-4.3.6-6.7z"/>
          </svg>
        </div>
      `;
      this.furnaceFlameFillEl = flameWrap.querySelector(
        '[data-role="furnace-flame-fill"]',
      ) as HTMLDivElement;

      leftCol.append(inputSlot, flameWrap, fuelSlot);

      const midCol = document.createElement('div');
      midCol.className = 'wc-furnace-mid';
      midCol.innerHTML = `
        <div class="wc-furnace-arrow" title="冶炼进度">
          <svg class="wc-furnace-arrow-bg" viewBox="0 0 56 24" aria-hidden="true">
            <path d="M2 8h34V3l18 9-18 9v-5H2z"/>
          </svg>
          <div class="wc-furnace-arrow-fill" data-role="furnace-arrow-fill">
            <svg viewBox="0 0 56 24" aria-hidden="true">
              <path d="M2 8h34V3l18 9-18 9v-5H2z"/>
            </svg>
          </div>
        </div>
        <span class="wc-workstation-pct" data-role="furnace-pct">待机</span>
      `;
      this.furnaceArrowFillEl = midCol.querySelector(
        '[data-role="furnace-arrow-fill"]',
      ) as HTMLDivElement;
      this.furnaceProgressTextEl = midCol.querySelector(
        '[data-role="furnace-pct"]',
      ) as HTMLSpanElement;

      const rightCol = document.createElement('div');
      rightCol.className = 'wc-furnace-right';
      rightCol.appendChild(outputSlot);

      layout.append(leftCol, midCol, rightCol);
      this.containerGridEl.appendChild(layout);
      this.containerSlotsEls = [inputSlot, fuelSlot, outputSlot];
      return;
    }

    if (kind === 'brewing_stand') {
      this.containerGridEl.classList.add('wc-workstation-host');
      const layout = document.createElement('div');
      layout.className = 'wc-brewing-layout';

      const ingSlot = this.createContainerSlotElement(0, '酿造原料');
      const bottle1 = this.createContainerSlotElement(1, '药水瓶 1');
      const bottle2 = this.createContainerSlotElement(2, '药水瓶 2');
      const bottle3 = this.createContainerSlotElement(3, '药水瓶 3');
      const blazeSlot = this.createContainerSlotElement(4, '烈焰粉燃料');
      bottle2.classList.add('wc-brewing-bottle-center');

      const fuelCol = document.createElement('div');
      fuelCol.className = 'wc-brewing-fuel-col';
      const fuelMeta = document.createElement('div');
      fuelMeta.className = 'wc-brewing-fuel-gauge';
      fuelMeta.innerHTML = `
        <span class="wc-brewing-fuel-label">烈焰能量</span>
        <div class="wc-brewing-fuel-track"><div class="wc-brewing-fuel-fill" data-role="brew-fuel-fill"></div></div>
      `;
      this.brewingFuelFillEl = fuelMeta.querySelector(
        '[data-role="brew-fuel-fill"]',
      ) as HTMLDivElement;
      fuelCol.append(blazeSlot, fuelMeta);

      const mainCol = document.createElement('div');
      mainCol.className = 'wc-brewing-main';

      const topRow = document.createElement('div');
      topRow.className = 'wc-brewing-top';
      topRow.appendChild(ingSlot);

      const pipesRow = document.createElement('div');
      pipesRow.className = 'wc-brewing-pipes';
      pipesRow.innerHTML = `
        <svg class="wc-brewing-tubes-svg" viewBox="0 0 180 38" aria-hidden="true">
          <path d="M90 0v18M90 18H30v20M90 18h60v20M90 18v20" fill="none" stroke="rgba(184,115,51,0.52)" stroke-width="2.2" stroke-linecap="round"/>
        </svg>
        <div class="wc-brewing-progress-indicator" title="酿造进度">
          <div class="wc-brewing-arrow">
            <div class="wc-brewing-arrow-fill" data-role="brew-arrow-fill"></div>
          </div>
          <span class="wc-workstation-pct" data-role="brew-pct">待机</span>
        </div>
      `;
      this.brewingArrowFillEl = pipesRow.querySelector(
        '[data-role="brew-arrow-fill"]',
      ) as HTMLDivElement;
      this.brewingProgressTextEl = pipesRow.querySelector(
        '[data-role="brew-pct"]',
      ) as HTMLSpanElement;

      const bottlesRow = document.createElement('div');
      bottlesRow.className = 'wc-brewing-bottles';
      bottlesRow.append(bottle1, bottle2, bottle3);

      mainCol.append(topRow, pipesRow, bottlesRow);
      layout.append(fuelCol, mainCol);
      this.containerGridEl.appendChild(layout);
      this.containerSlotsEls = [ingSlot, bottle1, bottle2, bottle3, blazeSlot];
      return;
    }

    if (kind === 'hopper') {
      this.containerGridEl.classList.add('wc-hopper-grid');
    } else if (kind === 'dispenser' || kind === 'dropper') {
      this.containerGridEl.classList.add('wc-dispenser-grid');
    }

    for (let i = 0; i < count; i++) {
      const el = this.createContainerSlotElement(i);
      this.containerGridEl.appendChild(el);
      this.containerSlotsEls.push(el);
    }
  }

  private getContainerSupplementalBadge(kind: ContainerKind, title: string): string {
    switch (kind) {
      case 'blast_furnace':
        return '矿石 2×';
      case 'smoker':
        return '食物 2×';
      case 'dispenser':
      case 'dropper':
        return '3×3 阵列';
      case 'chest':
      case 'trapped_chest':
      case 'barrel':
        return title.includes('格') ? '' : '27格';
      case 'hopper':
        return title.includes('格') ? '' : '5格';
      case 'furnace':
      case 'brewing_stand':
        return '';
    }
  }

  private refreshContainerModal(): void {
    if (!this.containerState) return;

    const st = this.containerState;
    this.containerTitleEl.textContent = st.title;
    const sig = computeContainerComparatorSignal(st.slots);
    const badge = this.getContainerSupplementalBadge(st.kind, st.title);
    const badgePrefix = badge ? `${badge} · ` : '';

    if (isFurnaceKind(st.kind)) {
      const burnMax = Math.max(1, st.burnMaxTicks ?? 200);
      const burnTicks = Math.max(0, st.burnTicks ?? 0);
      const burnRatio = Math.max(0, Math.min(1, burnTicks / burnMax));
      const cookMax = Math.max(1, st.cookMaxTicks ?? (st.kind === 'furnace' ? 200 : 100));
      const cookTicks = Math.max(0, st.cookTicks ?? 0);
      const cookRatio = Math.max(0, Math.min(1, cookTicks / cookMax));
      const burning = burnTicks > 0;

      if (this.furnaceFlameFillEl) {
        this.furnaceFlameFillEl.style.height = `${(burnRatio * 100).toFixed(1)}%`;
        this.furnaceFlameFillEl.parentElement?.classList.toggle('burning', burning);
      }
      if (this.furnaceArrowFillEl) {
        this.furnaceArrowFillEl.style.width = `${(cookRatio * 100).toFixed(1)}%`;
        this.furnaceArrowFillEl.parentElement?.classList.toggle('cooking', cookTicks > 0);
      }
      if (this.furnaceProgressTextEl) {
        this.furnaceProgressTextEl.textContent =
          cookTicks > 0 ? `冶炼 ${Math.round(cookRatio * 100)}%` : burning ? '燃烧中' : '待机';
      }
      this.containerSectionHintEl.textContent = '上槽放原料 · 下槽放燃料 · 右槽仅可取产物';
      this.containerMetaEl.textContent = `${badgePrefix}${burning ? '燃烧中' : '未点火'} · 比较器信号 ${sig}/15`;
    } else if (st.kind === 'brewing_stand') {
      const fuel = Math.max(0, Math.min(20, Math.round(st.fuel ?? 0)));
      const fuelRatio = fuel / 20;
      const brewTicks = Math.max(0, st.brewTicks ?? 0);
      const brewing = brewTicks > 0;
      const brewRatio = brewing ? Math.max(0, Math.min(1, (400 - brewTicks) / 400)) : 0;

      if (this.brewingFuelFillEl) {
        this.brewingFuelFillEl.style.width = `${(fuelRatio * 100).toFixed(1)}%`;
      }
      if (this.brewingArrowFillEl) {
        this.brewingArrowFillEl.style.height = `${(brewRatio * 100).toFixed(1)}%`;
        this.brewingArrowFillEl.parentElement?.classList.toggle('brewing', brewing);
      }
      if (this.brewingProgressTextEl) {
        this.brewingProgressTextEl.textContent = brewing
          ? `酿造 ${Math.round(brewRatio * 100)}%`
          : `能量 ${fuel}/20`;
      }
      this.containerSectionHintEl.textContent = '左槽烈焰粉 · 顶槽原料 · 底部3格药水瓶';
      this.containerMetaEl.textContent = `烈焰能量 ${fuel}/20 · 比较器信号 ${sig}/15`;
    } else {
      this.containerSectionHintEl.textContent = '左键整组转移 · 右键放1个 · Shift+点击快转';
      this.containerMetaEl.textContent = `${badgePrefix}比较器信号 ${sig}/15`;
    }

    for (let i = 0; i < this.containerSlotsEls.length; i++) {
      const slot = st.slots[i] ?? { blockId: BlockId.AIR, count: 0 };
      const isHeld =
        this.containerHeldRef?.area === 'container' && this.containerHeldRef.index === i;
      const el = this.containerSlotsEls[i];
      this.renderRawSlotElement(el, slot, null, false, isHeld, false);
      if ((slot.blockId === BlockId.AIR || slot.count <= 0) && el.dataset.slotHint) {
        const hintEl = document.createElement('span');
        hintEl.className = 'wc-workstation-slot-hint';
        hintEl.textContent = el.dataset.slotHint;
        el.appendChild(hintEl);
      }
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
  // Creative Catalog Filtering & Rendering (All 10 BlockCategory Values)
  // =========================================================================

  private updateCatalogNotice(): void {
    const totalCount = getAllCatalogEntries().filter((def) => !def.hiddenFromCatalog).length;
    if (this.gameMode === 'creative') {
      this.catalogNotice.innerHTML = `
        <span>创造模式已启用 — 点击任意方块或物品即可获取至快捷栏 (共 ${totalCount} 项)</span>
      `;
    } else {
      this.catalogNotice.innerHTML = `
        <span>当前为生存模式，切换至创造模式可无限获取全部 ${totalCount} 项方块与物品</span>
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
    if (this.activeCatalogFilter !== 'all') {
      if (this.activeCatalogFilter === 'building') {
        if (def.category !== 'building' && def.category !== undefined) return false;
      } else if (def.category !== this.activeCatalogFilter) {
        return false;
      }
    }
    if (this.catalogSearchQuery) {
      const q = this.catalogSearchQuery;
      const hit =
        def.displayName.toLowerCase().includes(q) ||
        def.name.toLowerCase().includes(q) ||
        String(def.id) === q;
      if (!hit) return false;
    }
    return true;
  }

  private rebuildCatalog(): void {
    this.catalogGrid.innerHTML = '';
    const entries = getAllCatalogEntries().filter((def) => this.matchesCatalogFilter(def));
    const isCreative = this.gameMode === 'creative';

    if (entries.length === 0) {
      this.catalogGrid.innerHTML = `<div class="wc-catalog-empty">未找到匹配的方块或物品</div>`;
      return;
    }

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
      const armor = getArmorProps(def.id);
      const tool = getToolProps(def.id);
      const food = getFoodProps(def.id);

      if (armor) {
        subEl.textContent = `护甲 +${armor.defense}`;
      } else if (tool) {
        subEl.textContent = `工具 · ${tool.speedMult}×`;
      } else if (isPotionItem(def.id)) {
        subEl.textContent = '药水';
      } else if (food) {
        subEl.textContent = food.isDrink ? '饮品' : `饱食 +${food.nutrition}`;
      } else if (isItemOnly(def.id)) {
        if (def.id === BlockId.AXOLOTL_BUCKET) {
          subEl.textContent = '生物水桶';
        } else if (def.category === 'brewing') {
          subEl.textContent = '酿造材料';
        } else {
          subEl.textContent = getMaxStackSize(def.id) === 1 ? '装备' : '材料';
        }
      } else if (def.waxed) {
        subEl.textContent = '涂蜡';
      } else if (def.category === 'copper') {
        subEl.textContent = '铜器';
      } else if (def.category === 'caves') {
        subEl.textContent = def.lightEmission > 0 ? `洞穴 · 光${def.lightEmission}` : '洞穴';
      } else if (def.category === 'redstone') {
        subEl.textContent = '红石';
      } else if (def.category === 'nature') {
        subEl.textContent = def.lightEmission > 0 ? `自然 · 光${def.lightEmission}` : '自然';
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
