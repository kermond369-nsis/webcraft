import type {
  BlockCategory,
  CraftingCategory,
  CraftingRecipe,
  GameMode,
  InventorySlot,
  Vec3,
} from '../../core/types';
import type { Inventory } from '../../player/Inventory';
import type { BlockId } from '../../voxel/BlockRegistry';

export type InventoryTab = 'backpack' | 'crafting' | 'creative';
export type CatalogFilter = 'all' | BlockCategory;
export type CraftingFilter = 'all' | CraftingCategory | 'tools_smelting';

export interface OpenInventoryOptions {
  craftingTable?: boolean;
}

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
