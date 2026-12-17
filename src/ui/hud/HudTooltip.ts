import type { GameMode, InventorySlot } from '../../core/types';
import {
  BlockId,
  getArmorProps,
  getBlockDef,
  getFoodProps,
  getFuelTicks,
  getMaxStackSize,
  getToolProps,
  isPotionItem,
} from '../../voxel/BlockRegistry';

export class HudTooltip {
  private readonly tooltipEl: HTMLDivElement;
  private readonly getGameMode: () => GameMode;

  constructor(
    root: HTMLElement,
    getGameMode: () => GameMode,
  ) {
    this.getGameMode = getGameMode;
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'wc-slot-tooltip';
    root.appendChild(this.tooltipEl);
  }

  public showSlotDataTooltip(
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
        : allowCreativeInfinity && this.getGameMode() === 'creative'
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

  public showPlaceholder(title: string, meta: string, e: MouseEvent): void {
    this.tooltipEl.innerHTML = `
      <div class="wc-tooltip-title">${title}</div>
      <div class="wc-tooltip-meta">${meta}</div>
    `;
    this.tooltipEl.classList.add('visible');
    this.moveTooltip(e);
  }

  public moveTooltip(e: MouseEvent): void {
    const offset = 14;
    const x = Math.min(window.innerWidth - 220, e.clientX + offset);
    const y = Math.max(10, e.clientY - 46);
    this.tooltipEl.style.left = `${x}px`;
    this.tooltipEl.style.top = `${y}px`;
  }

  public hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
  }

  public dispose(): void {
    this.tooltipEl.remove();
  }
}
