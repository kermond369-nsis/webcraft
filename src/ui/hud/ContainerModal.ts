import type {
  ContainerKind,
  ContainerState,
  GameMode,
  InventorySlot,
  Vec3,
} from '../../core/types';
import {
  BACKPACK_SIZE,
  HOTBAR_SIZE,
  type Inventory,
} from '../../player/Inventory';
import {
  BlockId,
  getFuelTicks,
  getMaxStackSize,
  isPotionItem,
  type BlockId as BlockIdType,
} from '../../voxel/BlockRegistry';
import { HudEventScope } from './HudEventScope';
import { renderRawSlotElement } from './HudSlotView';
import type { HudTooltip } from './HudTooltip';
import type { ContainerModalCallbacks } from './HudTypes';

export interface HeldSlotRef {
  area: 'player' | 'container';
  index: number;
}

export interface ContainerModalHost {
  getIconDataUrls: () => ReadonlyMap<BlockIdType, string>;
  getGameMode: () => GameMode;
  getTooltip: () => HudTooltip;
  setCrosshairVisible: (visible: boolean) => void;
}

export function isFurnaceKind(kind: ContainerKind): boolean {
  return kind === 'furnace' || kind === 'blast_furnace' || kind === 'smoker';
}

/** Computes MC 1.17 comparator fullness signal (0..15), weighting each slot by its item's maxStackSize. */
export function computeContainerComparatorSignal(slots: readonly InventorySlot[]): number {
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

export function normalizeContainerSlots(
  kind: ContainerKind,
  rawSlots: readonly InventorySlot[],
): InventorySlot[] {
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

export function getContainerShiftTargetIndices(
  kind: ContainerKind,
  blockId: BlockId,
  slotCount: number,
): number[] {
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

export function getContainerSupplementalBadge(kind: ContainerKind, title: string): string {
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

export class ContainerModal {
  private readonly scope: HudEventScope;
  private readonly playerScope: HudEventScope;
  private gridScope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly host: ContainerModalHost;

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

  private containerState: ContainerState | null = null;
  private containerCallbacks: ContainerModalCallbacks | null = null;
  private containerHeldRef: HeldSlotRef | null = null;

  constructor(
    root: HTMLElement,
    parentScope: HudEventScope,
    inventory: Inventory,
    host: ContainerModalHost,
  ) {
    this.scope = parentScope.createChild();
    this.playerScope = this.scope.createChild();
    this.gridScope = this.scope.createChild();
    this.inventory = inventory;
    this.host = host;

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
    root.appendChild(this.containerBackdrop);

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
    this.scope.bind(cCloseBtn, 'click', () => this.close());
    this.scope.bind(this.containerBackdrop, 'click', (e) => {
      if (e.target === this.containerBackdrop) {
        this.close();
      }
    });
    this.scope.bind(cPanel, 'contextmenu', (e) => e.preventDefault());
  }

  public isOpen(): boolean {
    return this.containerState !== null;
  }

  public getOpenPos(): Vec3 | null {
    return this.containerState
      ? [this.containerState.pos[0], this.containerState.pos[1], this.containerState.pos[2]]
      : null;
  }

  public open(state: ContainerState, callbacks: ContainerModalCallbacks): void {
    this.containerState = {
      kind: state.kind,
      pos: [state.pos[0], state.pos[1], state.pos[2]],
      title: state.title,
      slots: normalizeContainerSlots(state.kind, state.slots),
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
    this.host.setCrosshairVisible(false);
    this.refresh();
  }

  public update(state: ContainerState): void {
    if (!this.containerState) return;
    const [cx, cy, cz] = this.containerState.pos;
    if (state.pos[0] !== cx || state.pos[1] !== cy || state.pos[2] !== cz) {
      return;
    }
    const kindChanged = this.containerState.kind !== state.kind;
    this.containerState.kind = state.kind;
    this.containerState.title = state.title;
    this.containerState.slots = normalizeContainerSlots(state.kind, state.slots);
    this.containerState.burnTicks = state.burnTicks;
    this.containerState.burnMaxTicks = state.burnMaxTicks;
    this.containerState.cookTicks = state.cookTicks;
    this.containerState.cookMaxTicks = state.cookMaxTicks;
    this.containerState.brewTicks = state.brewTicks;
    this.containerState.fuel = state.fuel;
    if (kindChanged || this.containerSlotsEls.length !== this.containerState.slots.length) {
      this.buildContainerSlotGrid(state.kind, this.containerState.slots.length);
    }
    this.refresh();
  }

  public close(): void {
    if (!this.containerState) return;
    const cb = this.containerCallbacks;
    this.containerState = null;
    this.containerCallbacks = null;
    this.containerHeldRef = null;
    this.host.getTooltip().hideTooltip();
    this.containerBackdrop.classList.add('hidden');
    this.host.setCrosshairVisible(true);
    cb?.onClose?.();
  }

  public closeForOverlay(): void {
    if (!this.containerState) return;
    this.containerState = null;
    this.containerCallbacks = null;
    this.containerHeldRef = null;
    this.containerBackdrop.classList.add('hidden');
  }

  public refresh(): void {
    if (!this.containerState) return;
    const st = this.containerState;
    const iconDataUrls = this.host.getIconDataUrls();
    const gameMode = this.host.getGameMode();

    this.containerTitleEl.textContent = st.title;
    const sig = computeContainerComparatorSignal(st.slots);
    const badge = getContainerSupplementalBadge(st.kind, st.title);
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
      renderRawSlotElement(el, slot, {
        hotbarNumber: null,
        isSelected: false,
        isHeld,
        showCreativeInfinity: false,
        gameMode,
        iconDataUrls,
      });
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
      renderRawSlotElement(this.containerBackpackSlots[i], this.inventory.getSlot(idx), {
        hotbarNumber: null,
        isSelected: false,
        isHeld,
        showCreativeInfinity: false,
        gameMode,
        iconDataUrls,
      });
    }
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const isHeld =
        this.containerHeldRef?.area === 'player' && this.containerHeldRef.index === i;
      renderRawSlotElement(this.containerHotbarSlots[i], this.inventory.getSlot(i), {
        hotbarNumber: i + 1,
        isSelected: i === selectedIdx,
        isHeld,
        showCreativeInfinity: false,
        gameMode,
        iconDataUrls,
      });
    }
  }

  private buildContainerSlotGrid(kind: ContainerKind, count: number): void {
    this.gridScope.dispose();
    this.gridScope = this.scope.createChild();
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

  private createContainerPlayerSlot(playerSlotIdx: number): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.playerSlot = String(playerSlotIdx);

    this.playerScope.bind(el, 'click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.quickTransferPlayerToContainer(playerSlotIdx);
        return;
      }
      this.handleContainerModalSlotClick({ area: 'player', index: playerSlotIdx }, false);
    });
    this.playerScope.bind(el, 'contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.handleContainerModalSlotClick({ area: 'player', index: playerSlotIdx }, true);
    });
    this.playerScope.bind(el, 'mouseenter', (e) =>
      this.host.getTooltip().showSlotDataTooltip(
        this.inventory.getSlot(playerSlotIdx),
        e,
        false,
      ),
    );
    this.playerScope.bind(el, 'mousemove', (e) => this.host.getTooltip().moveTooltip(e));
    this.playerScope.bind(el, 'mouseleave', () => this.host.getTooltip().hideTooltip());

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

  private createContainerSlotElement(
    containerIdx: number,
    placeholderText?: string,
  ): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'wc-slot';
    el.dataset.containerSlot = String(containerIdx);
    if (placeholderText) {
      el.dataset.slotHint = placeholderText;
    }

    this.gridScope.bind(el, 'click', (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        this.quickTransferContainerToPlayer(containerIdx);
        return;
      }
      this.handleContainerModalSlotClick({ area: 'container', index: containerIdx }, false);
    });
    this.gridScope.bind(el, 'contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.handleContainerModalSlotClick({ area: 'container', index: containerIdx }, true);
    });
    this.gridScope.bind(el, 'mouseenter', (e) => {
      const slot = this.containerState?.slots[containerIdx];
      if (slot && slot.blockId !== BlockId.AIR && slot.count > 0) {
        this.host.getTooltip().showSlotDataTooltip(slot, e, false);
      } else if (placeholderText) {
        const takeOnly = this.isContainerOutputOnlySlot({ area: 'container', index: containerIdx });
        this.host.getTooltip().showPlaceholder(
          placeholderText,
          takeOnly ? '仅可取出冶炼产物 · Shift+点击快速收取' : '左键放入整组 · 右键放入 1 个',
          e,
        );
      }
    });
    this.gridScope.bind(el, 'mousemove', (e) => this.host.getTooltip().moveTooltip(e));
    this.gridScope.bind(el, 'mouseleave', () => this.host.getTooltip().hideTooltip());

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
        this.refresh();
      }
      return;
    }

    const srcRef = this.containerHeldRef;
    if (srcRef.area === target.area && srcRef.index === target.index) {
      this.containerHeldRef = null;
      this.refresh();
      return;
    }

    if (this.isContainerOutputOnlySlot(target)) {
      this.containerHeldRef = null;
      this.host.getTooltip().hideTooltip();
      this.refresh();
      return;
    }

    const srcSlot = this.getSlotByRef(srcRef);
    const dstSlot = this.getSlotByRef(target);
    if (!srcSlot || !dstSlot || srcSlot.blockId === BlockId.AIR || srcSlot.count <= 0) {
      this.containerHeldRef = null;
      this.refresh();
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
    this.host.getTooltip().hideTooltip();
    this.refresh();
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
    const targetIndices = getContainerShiftTargetIndices(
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
      this.host.getTooltip().hideTooltip();
      this.emitContainerChange();
      this.refresh();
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
      this.host.getTooltip().hideTooltip();
      this.emitContainerChange();
      this.refresh();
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

  public dispose(): void {
    this.scope.dispose();
    this.containerBackdrop.remove();
  }
}
