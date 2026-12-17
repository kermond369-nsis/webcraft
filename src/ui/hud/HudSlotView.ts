import type { GameMode, InventorySlot } from '../../core/types';
import { BlockId, getBlockDef, getMaxStackSize, type BlockDef } from '../../voxel/BlockRegistry';

export interface RawSlotRenderOptions {
  hotbarNumber: number | null;
  isSelected: boolean;
  isHeld: boolean;
  showCreativeInfinity: boolean;
  gameMode: GameMode;
  iconDataUrls: ReadonlyMap<BlockId, string>;
}

export function createSlotIconElement(
  def: BlockDef,
  iconDataUrls: ReadonlyMap<BlockId, string>,
): HTMLElement {
  const url = iconDataUrls.get(def.id);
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

export function renderRawSlotElement(
  el: HTMLDivElement,
  slot: InventorySlot,
  options: RawSlotRenderOptions,
): void {
  el.classList.toggle('selected', options.isSelected);
  el.classList.toggle('held-source', options.isHeld);
  el.innerHTML = '';

  if (options.hotbarNumber !== null) {
    const numEl = document.createElement('span');
    numEl.className = 'wc-slot-num';
    numEl.textContent = String(options.hotbarNumber);
    el.appendChild(numEl);
  }

  if (slot.blockId !== BlockId.AIR && slot.count > 0) {
    const def = getBlockDef(slot.blockId);
    const maxStack = getMaxStackSize(slot.blockId);
    el.appendChild(createSlotIconElement(def, options.iconDataUrls));

    if (maxStack > 1) {
      if (options.showCreativeInfinity && options.gameMode === 'creative') {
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
