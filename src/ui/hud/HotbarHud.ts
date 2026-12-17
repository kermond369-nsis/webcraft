import type { GameMode } from '../../core/types';
import { HOTBAR_SIZE, type Inventory } from '../../player/Inventory';
import {
  BlockId,
  getBlockDef,
  type BlockId as BlockIdType,
} from '../../voxel/BlockRegistry';
import { HudEventScope } from './HudEventScope';
import { renderRawSlotElement } from './HudSlotView';

export class HotbarHud {
  private readonly scope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly getIconDataUrls: () => ReadonlyMap<BlockIdType, string>;
  private readonly getGameMode: () => GameMode;
  private readonly hotbarWrapEl: HTMLDivElement;
  private readonly itemToastEl: HTMLDivElement;
  private readonly hotbarSlots: HTMLDivElement[] = [];
  private itemToastTimer: number | null = null;
  private lastSelectedIdx = -1;
  private lastSelectedBlockId: number = BlockId.AIR;

  constructor(
    root: HTMLElement,
    parentScope: HudEventScope,
    inventory: Inventory,
    getIconDataUrls: () => ReadonlyMap<BlockIdType, string>,
    getGameMode: () => GameMode,
    vitalsBarEl: HTMLDivElement,
  ) {
    this.scope = parentScope.createChild();
    this.inventory = inventory;
    this.getIconDataUrls = getIconDataUrls;
    this.getGameMode = getGameMode;

    this.hotbarWrapEl = document.createElement('div');
    this.hotbarWrapEl.className = 'wc-hotbar-wrap';

    this.itemToastEl = document.createElement('div');
    this.itemToastEl.className = 'wc-item-toast';

    const hotbarEl = document.createElement('div');
    hotbarEl.className = 'wc-hotbar';
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const slotEl = document.createElement('div');
      slotEl.className = 'wc-slot';
      slotEl.dataset.slotIndex = String(i);
      this.scope.bind(slotEl, 'click', () => {
        this.inventory.selectHotbar(i);
      });
      hotbarEl.appendChild(slotEl);
      this.hotbarSlots.push(slotEl);
    }

    const hintsEl = document.createElement('div');
    hintsEl.className = 'wc-hotbar-hints';
    hintsEl.textContent = 'E 背包/护甲/合成/图鉴 · Q 丢弃 · F5 视角 · F3 调试 · ESC 菜单';

    this.hotbarWrapEl.append(this.itemToastEl, vitalsBarEl, hotbarEl, hintsEl);
    root.appendChild(this.hotbarWrapEl);
  }

  public renderSlots(): void {
    const selectedIdx = this.inventory.selectedHotbarIndex;
    const iconDataUrls = this.getIconDataUrls();
    const gameMode = this.getGameMode();

    for (let i = 0; i < HOTBAR_SIZE; i++) {
      renderRawSlotElement(this.hotbarSlots[i], this.inventory.getSlot(i), {
        hotbarNumber: i + 1,
        isSelected: i === selectedIdx,
        isHeld: false,
        showCreativeInfinity: true,
        gameMode,
        iconDataUrls,
      });
    }
  }

  public finishRefresh(triggerSelectionToast = false): void {
    const selectedIdx = this.inventory.selectedHotbarIndex;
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

  public showItemNameToast(name: string): void {
    if (!name) {
      this.itemToastEl.classList.remove('visible');
      return;
    }
    this.itemToastEl.textContent = name;
    this.itemToastEl.classList.add('visible');
    if (this.itemToastTimer !== null) {
      this.scope.clearTimeout(this.itemToastTimer);
    }
    this.itemToastTimer = this.scope.scheduleTimeout(() => {
      this.itemToastEl.classList.remove('visible');
      this.itemToastTimer = null;
    }, 2200);
  }

  public setSpyglassHidden(hidden: boolean): void {
    this.hotbarWrapEl.classList.toggle('wc-spyglass-hidden', hidden);
  }

  public dispose(): void {
    this.scope.dispose();
    this.hotbarWrapEl.remove();
  }
}
