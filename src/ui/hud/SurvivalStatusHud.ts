import type { CameraMode, GameMode } from '../../core/types';
import type { Inventory } from '../../player/Inventory';
import type { SurvivalHUDState } from '../../player/SurvivalVitals';
import { getFoodProps, isPotionItem } from '../../voxel/BlockRegistry';
import { HudEventScope } from './HudEventScope';
import type { SurvivalVitalsVisualFlags } from './HudTypes';

const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export type HeartTone = 'normal' | 'poison' | 'wither' | 'frozen' | 'absorption';
export type VitalFill = 'empty' | 'half' | 'full';

export interface VitalsModelFlags {
  hasWither: boolean;
  hasPoison: boolean;
  hasHunger: boolean;
  isUnderwater: boolean;
}

export interface VitalsViewModel {
  hurtAmt: number;
  hpHalf: number;
  maxHpHalf: number;
  absHalf: number;
  armorInt: number;
  foodInt: number;
  showAir: boolean;
  shownFullBubbles: number;
  hasPopBubble: boolean;
  heartTone: HeartTone;
  lowHp: boolean;
  hurtPulse: boolean;
  lowFood: boolean;
  totalHearts: number;
  signature: string;
}

export function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

export function computeVitalsViewModel(
  state: SurvivalHUDState,
  armorDefense: number,
  flags: VitalsModelFlags,
): VitalsViewModel {
  const hurtAmt = clampUnit(state.hurtFlash);
  const hpHalf = Math.max(0, Math.ceil(state.health));
  const maxHpHalf = Math.max(2, Math.ceil(state.maxHealth));
  const absHalf = Math.max(0, Math.ceil(state.absorption));
  const armorInt = Math.max(0, Math.min(20, Math.round(armorDefense)));
  const foodInt = Math.max(0, Math.min(20, Math.round(state.foodLevel)));
  const maxAir = Math.max(1, state.maxAir || 300);
  const clampedAir = Math.max(0, Math.min(maxAir, Math.round(state.air)));
  const showAir = clampedAir < maxAir || flags.isUnderwater;
  const airTicksPerBubble = maxAir / 10;
  const fullBubbles = Math.floor(clampedAir / airTicksPerBubble);
  const remAir = clampedAir - fullBubbles * airTicksPerBubble;
  const hasPopBubble = clampedAir > 0 && fullBubbles < 10 && remAir > 0 && remAir <= 8;
  const extraFullBubble = clampedAir > 0 && fullBubbles < 10 && remAir > 8 ? 1 : 0;
  const shownFullBubbles = Math.min(10, fullBubbles + extraFullBubble);

  const isFrozen = state.isFrozen || state.freezeProgress >= 0.85;
  const heartTone: HeartTone = flags.hasWither
    ? 'wither'
    : flags.hasPoison
      ? 'poison'
      : isFrozen
        ? 'frozen'
        : 'normal';
  const lowHp = hpHalf > 0 && hpHalf <= 4;
  const hurtPulse = hurtAmt > 0.25;
  const lowFood = foodInt <= 6;
  const totalHearts = Math.min(10, Math.ceil(maxHpHalf / 2));
  const signature = `${hpHalf}/${maxHpHalf}|${absHalf}|${armorInt}|${foodInt}|${showAir ? 1 : 0}:${shownFullBubbles}:${hasPopBubble ? 1 : 0}|${heartTone}|${lowHp ? 1 : 0}|${hurtPulse ? 1 : 0}|${flags.hasHunger ? 1 : 0}|${lowFood ? 1 : 0}`;

  return {
    hurtAmt,
    hpHalf,
    maxHpHalf,
    absHalf,
    armorInt,
    foodInt,
    showAir,
    shownFullBubbles,
    hasPopBubble,
    heartTone,
    lowHp,
    hurtPulse,
    lowFood,
    totalHearts,
    signature,
  };
}

export function buildHeartSvg(fill: VitalFill, tone: HeartTone, jitterDelayIdx: number): string {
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

export function buildArmorSvg(fill: VitalFill): string {
  const emptyBg = '#231e1b';
  const leftFill = fill === 'empty' ? emptyBg : '#cfd9e3';
  const rightFill = fill === 'full' ? '#9aa9b8' : emptyBg;
  const hi =
    fill !== 'empty'
      ? `<path d="M5.2 4.5L3.3 5.8v2.2" fill="none" stroke="#f2f7fc" stroke-width="1.1" stroke-linecap="round"/>`
      : '';
  return `<span class="wc-vital-icon wc-armor ${fill}"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5.3 2.2L1.8 4.8v4.9l2.4.8V15.8h9.6V10.5l2.4-.8V4.8l-3.5-2.6-1.7 2h-4l-1.7-2z" fill="#120e0c"/><path d="M5.6 3.2L2.8 5.3v3.7l2.2.7V14.8H9V5H6.8L5.6 3.2z" fill="${leftFill}"/><path d="M12.4 3.2l2.8 2.1v3.7l-2.2.7V14.8H9V5h2.2l1.2-1.8z" fill="${rightFill}"/>${hi}</svg></span>`;
}

export function buildFoodSvg(
  fill: VitalFill,
  poisonedHunger: boolean,
  jitterDelayIdx: number,
): string {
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

export function buildAirBubbleSvg(state: 'full' | 'pop' | 'empty'): string {
  if (state === 'empty') {
    return `<span class="wc-vital-icon wc-air empty"><svg viewBox="0 0 18 18" aria-hidden="true"></svg></span>`;
  }
  if (state === 'pop') {
    return `<span class="wc-vital-icon wc-air pop"><svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="#8de4ff" stroke-width="1.4" stroke-dasharray="3 3.2"/><path d="M9 1.6v2.2M9 14.2v2.2M1.6 9h2.2M14.2 9h2.2M3.8 3.8l1.6 1.6M12.6 12.6l1.6 1.6M14.2 3.8l-1.6 1.6M5.4 12.6l-1.6 1.6" stroke="#d9f7ff" stroke-width="1.2" stroke-linecap="round"/></svg></span>`;
  }
  return `<span class="wc-vital-icon wc-air full"><svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.4" fill="rgba(42,158,214,0.44)" stroke="#122836" stroke-width="1.4"/><circle cx="9" cy="9" r="5.5" fill="none" stroke="#88e3ff" stroke-width="1.3"/><path d="M5.8 7.8a3.6 3.6 0 0 1 2.4-2.3" fill="none" stroke="#eafbff" stroke-width="1.5" stroke-linecap="round"/><circle cx="11.8" cy="11.6" r="1" fill="#b8f0ff" opacity="0.8"/></svg></span>`;
}

export interface SurvivalStatusHost {
  getGameMode: () => GameMode;
  getWearingSnowBoots: () => boolean;
  onWearingSnowBootsFlag: (wearing: boolean) => void;
  isModalOpen: () => boolean;
}

export class SurvivalStatusHud {
  private readonly scope: HudEventScope;
  private readonly inventory: Inventory;
  private readonly host: SurvivalStatusHost;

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
  private readonly topLeftEl: HTMLDivElement;
  private readonly modeBadge: HTMLDivElement;
  private readonly modeBadgeText: HTMLSpanElement;
  private readonly flightBadge: HTMLDivElement;
  private readonly sneakBadge: HTMLDivElement;
  private readonly snowBootsHudBadge: HTMLDivElement;
  private readonly freezeBadge: HTMLDivElement;

  private readonly vitalsBarEl: HTMLDivElement;
  private readonly armorRowEl: HTMLDivElement;
  private readonly absorptionRowEl: HTMLDivElement;
  private readonly healthRowEl: HTMLDivElement;
  private readonly airRowEl: HTMLDivElement;
  private readonly hungerRowEl: HTMLDivElement;

  private freezeProgress = 0;
  private deathScreenVisible = false;
  private spyglassActive = false;
  private crosshairRequestedVisible = true;
  private cameraMode: CameraMode = 'first';

  private isUnderwater = false;
  private isSuffocating = false;
  private flagOnFire = false;
  private flagNausea = 0;
  private effectHasPoison = false;
  private effectHasWither = false;
  private effectHasHunger = false;
  private effectNausea = 0;
  private lastVitalsSignature = '';
  private lastVitalsState: SurvivalHUDState | null = null;
  private lastArmorDefense = 0;
  private lastInteractHint = '';

  constructor(
    root: HTMLElement,
    parentScope: HudEventScope,
    inventory: Inventory,
    host: SurvivalStatusHost,
  ) {
    this.scope = parentScope.createChild();
    this.inventory = inventory;
    this.host = host;

    this.underwaterOverlay = document.createElement('div');
    this.underwaterOverlay.className = 'wc-underwater-overlay';
    root.appendChild(this.underwaterOverlay);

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
    root.appendChild(this.freezeOverlay);

    this.hurtOverlay = document.createElement('div');
    this.hurtOverlay.className = 'wc-hurt-overlay';
    this.hurtOverlay.dataset.role = 'hurt-overlay';
    root.appendChild(this.hurtOverlay);

    this.nauseaOverlay = document.createElement('div');
    this.nauseaOverlay.className = 'wc-nausea-overlay';
    this.nauseaOverlay.dataset.role = 'nausea-overlay';
    root.appendChild(this.nauseaOverlay);

    this.fireOverlay = document.createElement('div');
    this.fireOverlay.className = 'wc-fire-overlay';
    this.fireOverlay.dataset.role = 'fire-overlay';
    this.fireOverlay.innerHTML = `
      <svg class="wc-fire-flames-svg" viewBox="0 0 200 44" preserveAspectRatio="none" aria-hidden="true">
        <path class="wc-fire-layer-back" d="M0 44V26c6-10 12-4 17-14 5 10 12 4 17 12 6-14 14-18 20-4 6-12 12-6 18 4 6-16 14-12 20-2 7-14 14-16 20-3 6-11 13-15 19-2 6-12 14-8 19 3 6-14 13-16 19-4 5-10 12-8 17 2 5-8 10-12 14-2v24z"/>
        <path class="wc-fire-layer-front" d="M0 44V32c5-8 10-12 15-4 6-10 11-14 18-3 5-12 13-10 18 1 6-10 13-14 19-2 5-12 13-10 19 1 6-12 13-14 19-2 6-9 12-13 18-1 6-11 13-12 19 0 5-11 12-13 18-2 5-8 11-11 17-1 4-7 10-9 20 0v13z"/>
      </svg>
    `;
    root.appendChild(this.fireOverlay);

    this.suffocationOverlay = document.createElement('div');
    this.suffocationOverlay.className = 'wc-suffocation-overlay';
    this.suffocationOverlay.dataset.role = 'suffocation-overlay';
    root.appendChild(this.suffocationOverlay);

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
    root.appendChild(this.spyglassOverlay);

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
    root.appendChild(this.crosshairWrap);
    this.miningRingSvg = this.crosshairWrap.querySelector('.wc-mining-ring') as SVGSVGElement;
    this.miningRingFg = this.crosshairWrap.querySelector('.wc-mining-ring-fg') as SVGCircleElement;

    this.eatProgressEl = document.createElement('div');
    this.eatProgressEl.className = 'wc-eat-progress';
    this.eatProgressEl.dataset.role = 'eat-progress';
    this.eatProgressEl.innerHTML = `
      <div class="wc-eat-bar-track"><div class="wc-eat-bar-fill" data-role="eat-fill"></div></div>
      <span class="wc-eat-label" data-role="eat-label">进食中</span>
    `;
    root.appendChild(this.eatProgressEl);
    this.eatProgressFillEl = this.eatProgressEl.querySelector('[data-role="eat-fill"]') as HTMLDivElement;
    this.eatProgressLabelEl = this.eatProgressEl.querySelector('[data-role="eat-label"]') as HTMLSpanElement;

    this.interactHintEl = document.createElement('div');
    this.interactHintEl.className = 'wc-interact-hint';
    root.appendChild(this.interactHintEl);

    const topLeft = document.createElement('div');
    topLeft.className = 'wc-hud-top-left';
    this.topLeftEl = topLeft;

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
    root.appendChild(topLeft);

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
  }

  public getVitalsBarElement(): HTMLDivElement {
    return this.vitalsBarEl;
  }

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

    const hurtAmt = clampUnit(state.hurtFlash);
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

    if (gameMode === 'survival' && Math.abs(state.freezeProgress - this.freezeProgress) > 0.004) {
      this.setFreezeProgress(state.freezeProgress);
    }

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

    const hasWither = extraFlags?.hasWither ?? this.effectHasWither;
    const hasPoison = extraFlags?.hasPoison ?? this.effectHasPoison;
    const hasHunger = extraFlags?.hasHunger ?? this.effectHasHunger;
    const model = computeVitalsViewModel(state, armorDefense, {
      hasWither,
      hasPoison,
      hasHunger,
      isUnderwater: this.isUnderwater,
    });
    if (model.signature === this.lastVitalsSignature) return;
    this.lastVitalsSignature = model.signature;

    const showArmor = model.armorInt > 0;
    this.armorRowEl.classList.toggle('hidden', !showArmor);
    if (showArmor) {
      let armorHtml = '';
      for (let i = 0; i < 10; i++) {
        const threshold = (i + 1) * 2;
        const fill: VitalFill =
          model.armorInt >= threshold ? 'full' : model.armorInt === threshold - 1 ? 'half' : 'empty';
        armorHtml += buildArmorSvg(fill);
      }
      this.armorRowEl.innerHTML = armorHtml;
    }

    const showAbsorption = model.absHalf > 0;
    this.absorptionRowEl.classList.toggle('hidden', !showAbsorption);
    if (showAbsorption) {
      const absSlots = Math.min(10, Math.ceil(model.absHalf / 2));
      let absHtml = '';
      for (let i = 0; i < absSlots; i++) {
        const threshold = (i + 1) * 2;
        const fill: VitalFill =
          model.absHalf >= threshold ? 'full' : model.absHalf === threshold - 1 ? 'half' : 'empty';
        absHtml += buildHeartSvg(fill, 'absorption', model.lowHp ? i : -1);
      }
      this.absorptionRowEl.innerHTML = absHtml;
    }

    this.healthRowEl.classList.toggle('low-jitter', model.lowHp);
    this.healthRowEl.classList.toggle('hurt-flash', model.hurtPulse);
    let healthHtml = '';
    for (let i = 0; i < model.totalHearts; i++) {
      const threshold = (i + 1) * 2;
      const fill: VitalFill =
        model.hpHalf >= threshold ? 'full' : model.hpHalf === threshold - 1 ? 'half' : 'empty';
      healthHtml += buildHeartSvg(fill, model.heartTone, model.lowHp ? i : -1);
    }
    this.healthRowEl.innerHTML = healthHtml;

    this.airRowEl.classList.toggle('hidden', !model.showAir);
    if (model.showAir) {
      let airHtml = '';
      for (let i = 9; i >= 0; i--) {
        if (i < model.shownFullBubbles) {
          airHtml += buildAirBubbleSvg('full');
        } else if (i === model.shownFullBubbles && model.hasPopBubble) {
          airHtml += buildAirBubbleSvg('pop');
        } else {
          airHtml += buildAirBubbleSvg('empty');
        }
      }
      this.airRowEl.innerHTML = airHtml;
    }

    this.hungerRowEl.classList.toggle('low-jitter', model.lowFood);
    let foodHtml = '';
    for (let i = 9; i >= 0; i--) {
      const threshold = (i + 1) * 2;
      const fill: VitalFill =
        model.foodInt >= threshold ? 'full' : model.foodInt === threshold - 1 ? 'half' : 'empty';
      foodHtml += buildFoodSvg(fill, hasHunger, model.lowFood ? i : -1);
    }
    this.hungerRowEl.innerHTML = foodHtml;
  }

  public setEffectState(
    hasPoison: boolean,
    hasWither: boolean,
    hasHunger: boolean,
    nausea: number,
  ): void {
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
      this.updateSurvivalVitals(this.lastVitalsState, this.lastArmorDefense, this.host.getGameMode());
    }
  }

  public setEatProgress(progress: number, isDrink = false): void {
    const clamped = clampUnit(progress);
    const active =
      clamped > 0.005 &&
      !this.host.isModalOpen() &&
      !this.deathScreenVisible &&
      !this.spyglassActive;
    this.eatProgressEl.classList.toggle('visible', active);
    this.eatProgressEl.classList.toggle('drink', isDrink);
    if (active) {
      this.eatProgressFillEl.style.width = `${(clamped * 100).toFixed(1)}%`;
      this.eatProgressLabelEl.textContent = isDrink ? '饮用中' : '进食中';
    }
  }

  public setDeathScreenVisible(visible: boolean): void {
    this.deathScreenVisible = visible;
    if (visible) {
      this.vitalsBarEl.classList.add('hidden');
    } else {
      this.lastVitalsSignature = '';
    }
    this.syncCrosshairVisibility();
  }

  public setFreezeProgress(progress: number): void {
    const clamped = clampUnit(progress);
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

  public setWearingSnowBootsBadge(wearing: boolean): void {
    this.snowBootsHudBadge.classList.toggle('hidden', !wearing);
  }

  public setSpyglassActive(active: boolean): void {
    this.spyglassActive = active;
    this.spyglassOverlay.classList.toggle('active', active);
  }

  public isSpyglassActive(): boolean {
    return this.spyglassActive;
  }

  public setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    this.cameraMode = mode;
    this.syncCrosshairVisibility();
  }

  public syncCrosshairVisibility(): void {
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

  public setInteractionHint(hint: string | null | undefined): void {
    const normalized =
      !this.host.isModalOpen() &&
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
    if (
      flags.wearingSnowBoots !== undefined &&
      flags.wearingSnowBoots !== this.host.getWearingSnowBoots()
    ) {
      this.host.onWearingSnowBootsFlag(flags.wearingSnowBoots);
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

  public setGameMode(mode: GameMode): void {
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
  }

  private syncNauseaOverlay(intensity: number): void {
    const clamped = clampUnit(intensity);
    const active = clamped > 0.01 && !this.deathScreenVisible;
    this.nauseaOverlay.classList.toggle('active', active);
    this.nauseaOverlay.style.opacity = active ? (clamped * 0.85).toFixed(3) : '0';
  }

  public dispose(): void {
    this.scope.dispose();
    this.underwaterOverlay.remove();
    this.freezeOverlay.remove();
    this.hurtOverlay.remove();
    this.nauseaOverlay.remove();
    this.fireOverlay.remove();
    this.suffocationOverlay.remove();
    this.spyglassOverlay.remove();
    this.crosshairWrap.remove();
    this.eatProgressEl.remove();
    this.interactHintEl.remove();
    this.topLeftEl.remove();
    this.vitalsBarEl.remove();
  }
}
