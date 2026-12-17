import {
  STATUS_EFFECT_DEFS,
  toRomanNumeral,
  type ActiveStatusEffect,
  type StatusEffectId,
} from '../../player/StatusEffects';
import { HudEventScope } from './HudEventScope';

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

export function resolveReadableEffectColor(
  id: StatusEffectId,
  hexColor: number,
  fallbackCss: string,
): string {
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

export function formatDurationMMSS(remainingTicks: number): string {
  if (!Number.isFinite(remainingTicks) || remainingTicks >= 72_000) {
    return '∞';
  }
  const totalSec = Math.max(0, Math.ceil(remainingTicks / 20));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface StatusEffectSummary {
  hasPoison: boolean;
  hasWither: boolean;
  hasHunger: boolean;
  nausea: number;
}

export function summarizeStatusEffects(
  effects: ReadonlyArray<ActiveStatusEffect>,
): StatusEffectSummary {
  let hasPoison = false;
  let hasWither = false;
  let hasHunger = false;
  let nausea = 0;

  for (const eff of effects) {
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
  return { hasPoison, hasWither, hasHunger, nausea };
}

export function buildStatusEffectsSignature(effects: ReadonlyArray<ActiveStatusEffect>): string {
  let sig = '';
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i];
    const sec = Math.max(0, Math.ceil(e.remainingTicks / 20));
    const expiring = e.remainingTicks <= 200 ? 1 : 0;
    sig += `${e.id}:${e.amplifier}:${sec}:${expiring};`;
  }
  return sig;
}

export class StatusEffectsHud {
  private readonly scope: HudEventScope;
  private readonly statusEffectsEl: HTMLDivElement;
  private readonly onSummaryChanged: (summary: StatusEffectSummary) => void;
  private lastEffectsSignature = '';

  constructor(
    root: HTMLElement,
    parentScope: HudEventScope,
    onSummaryChanged: (summary: StatusEffectSummary) => void,
  ) {
    this.scope = parentScope.createChild();
    this.onSummaryChanged = onSummaryChanged;
    this.statusEffectsEl = document.createElement('div');
    this.statusEffectsEl.className = 'wc-status-effects hidden';
    this.statusEffectsEl.dataset.role = 'status-effects';
    root.appendChild(this.statusEffectsEl);
  }

  public updateStatusEffects(effects: ReadonlyArray<ActiveStatusEffect>): void {
    const summary = summarizeStatusEffects(effects);
    this.onSummaryChanged(summary);

    if (effects.length === 0) {
      if (this.lastEffectsSignature !== '') {
        this.lastEffectsSignature = '';
        this.statusEffectsEl.innerHTML = '';
        this.statusEffectsEl.classList.add('hidden');
      }
      return;
    }

    const sig = buildStatusEffectsSignature(effects);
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

  public dispose(): void {
    this.scope.dispose();
    this.statusEffectsEl.remove();
  }
}
