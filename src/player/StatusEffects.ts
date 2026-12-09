/**
 * Minecraft 1.17 Status Effect / Buff System for WebCraft.
 *
 * Implements all 25 MC 1.17 status effects with authentic stacking/overwrite rules,
 * exact periodic heal/damage/hunger/saturation cadences, movement/mining/combat/vision
 * modifier aggregation, blended swirl particle colors, inline SVG HUD icon definitions,
 * and backward-compatible save serialization.
 */

import type { SavedStatusEffect, StatusEffectId } from '../core/types';
export type { SavedStatusEffect, StatusEffectId };

export type StatusEffectCategory = 'beneficial' | 'harmful' | 'neutral';

/** Static metadata for a status effect (localized Chinese name, color, SVG icon). */
export interface StatusEffectDef {
  id: StatusEffectId;
  displayName: string;
  category: StatusEffectCategory;
  /** 24-bit sRGB particle & badge accent color. */
  color: number;
  /** CSS hex string matching `color`. */
  cssColor: string;
  /** True for one-shot instant effects (`instant_health`, `instant_damage`). */
  instant?: boolean;
  /** Compact inline SVG inner markup (`viewBox="0 0 20 20"`) for HUD effect pills. */
  iconSvg: string;
}

/** Live runtime state of an active status effect on the player. */
export interface ActiveStatusEffect {
  id: StatusEffectId;
  /** Zero-based level (`0` = I, `1` = II, `2` = III, ...). */
  amplifier: number;
  /** Remaining duration in 20 TPS game ticks. */
  remainingTicks: number;
  /** Duration in ticks when applied/refreshed (useful for progress bars). */
  initialDurationTicks: number;
  /** Ambient beacon/conduit effect (subtler particles). */
  ambient: boolean;
  /** Whether this effect contributes swirl particles. */
  showParticles: boolean;
}

/** Options when applying a status effect via `addEffect`. */
export interface AddStatusEffectOptions {
  ambient?: boolean;
  showParticles?: boolean;
  /** When `true`, overwrites even if an existing effect has a higher amplifier. */
  force?: boolean;
}

/** Aggregated gameplay & rendering modifiers computed from currently active effects. */
export interface StatusEffectModifiers {
  /** Movement speed multiplier (includes Speed, Slowness, and Dolphin's Grace when `inWater`). */
  speedMult: number;
  /** Extra jump height in blocks from Jump Boost (`(amp + 1) * 0.5`, else `0`). */
  jumpBonusBlocks: number;
  /** Jump Boost level (`amp + 1`, else `0`) used for fall-damage reduction. */
  jumpBoostLevel: number;
  /** Mining speed multiplier (Haste, Conduit Power in water, Mining Fatigue). */
  miningSpeedMult: number;
  /** Flat melee attack damage modifier (`+3*(amp+1)` Strength, `-4*(amp+1)` Weakness). */
  attackBonus: number;
  /** Incoming damage multiplier from Resistance (`max(0, 1 - 0.2*(amp+1))`, else `1.0`). */
  damageTakenMult: number;
  /** True when Fire Resistance is active (100% immunity to fire/lava/campfire/magma). */
  fireImmune: boolean;
  /** True when Water Breathing is active or Conduit Power is active underwater. */
  waterBreathing: boolean;
  /** True when Invisibility is active (hides 3rd-person player avatar). */
  invisible: boolean;
  /** Blindness fog intensity in `0..1` (`0` inactive, `1` active, fades smoothly over last 20 ticks). */
  blindness: number;
  /** Night Vision lighting lift in `0..1` (flashes gently in last 10s / 200 ticks, `1` with Conduit Power underwater). */
  nightVision: number;
  /** True when Slow Falling is active (reduced gravity, max fall `-2 m/s`, zero fall/stalagmite damage). */
  slowFalling: boolean;
  /** Nausea warp intensity in `0..1` (ramps/fades cleanly). */
  nausea: number;
  /** Blended RGB hex particle color across active effects, or `null` if no particles active. */
  blendedParticleColor: number | null;
  /** Convenience HUD heart/bar tint flags. */
  hasPoison: boolean;
  hasWither: boolean;
  hasHunger: boolean;
  hasAbsorption: boolean;
  hasConduitPower: boolean;
}

/** Event hooks emitted by `StatusEffectManager` during `addEffect`, `tick`, `removeEffect`, `clearAll`. */
export interface StatusEffectCallbacks {
  onHeal?: (amount: number, source: StatusEffectId) => void;
  onDamage?: (
    amount: number,
    source: 'poison' | 'wither' | 'instant_damage',
    nonLethal: boolean,
  ) => void;
  onExhaustion?: (amount: number) => void;
  onRestoreFood?: (food: number, saturation: number) => void;
  onAbsorptionChange?: (absorptionAmount: number) => void;
  onEffectApplied?: (
    id: StatusEffectId,
    amplifier: number,
    durationTicks: number,
    beneficial: boolean,
  ) => void;
  onEffectRemoved?: (id: StatusEffectId) => void;
  onParticleEmit?: (colorHex: number) => void;
}

// =========================================================================
// Complete 25-Effect Minecraft 1.17 Registry
// =========================================================================

function toCssHex(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
}

function makeDef(
  id: StatusEffectId,
  displayName: string,
  category: StatusEffectCategory,
  color: number,
  iconSvg: string,
  instant = false,
): StatusEffectDef {
  return {
    id,
    displayName,
    category,
    color,
    cssColor: toCssHex(color),
    ...(instant ? { instant: true } : {}),
    iconSvg,
  };
}

export const STATUS_EFFECT_DEFS: Readonly<Record<StatusEffectId, StatusEffectDef>> = {
  speed: makeDef(
    'speed',
    '迅捷',
    'beneficial',
    0x7cafc6,
    '<path d="M3 13l5-5 3 2 5-6M13 4h3v3M3 16h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  slowness: makeDef(
    'slowness',
    '缓慢',
    'harmful',
    0x5a6c81,
    '<circle cx="10" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 4v3M7 4h6M10 9v3l2 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  ),
  haste: makeDef(
    'haste',
    '急迫',
    'beneficial',
    0xd9c043,
    '<path d="M4 16l6-6M9 5l6 6M11 4c2.5 0 5 2.5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  mining_fatigue: makeDef(
    'mining_fatigue',
    '挖掘疲劳',
    'harmful',
    0x4a4217,
    '<path d="M4 16l6-6M9 5l6 6M14 14l3 3M17 14l-3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  ),
  strength: makeDef(
    'strength',
    '力量',
    'beneficial',
    0x932423,
    '<path d="M4 16l9-9M11 4l5 5M6 12l2 2M14 4l2 2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  instant_health: makeDef(
    'instant_health',
    '瞬间治疗',
    'beneficial',
    0xf82423,
    '<path d="M10 16.5C6 13.4 3.5 10.9 3.5 7.8a3.3 3.3 0 0 1 6.5-.9 3.3 3.3 0 0 1 6.5.9c0 3.1-2.5 5.6-6.5 8.7z" fill="currentColor"/><path d="M10 7.5v4M8 9.5h4" stroke="#161412" stroke-width="1.5" stroke-linecap="round"/>',
    true,
  ),
  instant_damage: makeDef(
    'instant_damage',
    '瞬间伤害',
    'harmful',
    0x430a09,
    '<path d="M10 16.5C6 13.4 3.5 10.9 3.5 7.8a3.3 3.3 0 0 1 6.5-.9 3.3 3.3 0 0 1 6.5.9c0 3.1-2.5 5.6-6.5 8.7z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7.5 8l5 5M12.5 8l-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    true,
  ),
  jump_boost: makeDef(
    'jump_boost',
    '跳跃提升',
    'beneficial',
    0x22ff4c,
    '<path d="M10 16V5M5.5 9.5L10 5l4.5 4.5M5 16h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  nausea: makeDef(
    'nausea',
    '反胃',
    'harmful',
    0x551d4a,
    '<path d="M10 10a1.5 1.5 0 1 0 1.5 1.5A3 3 0 1 0 7 10a4.8 4.8 0 1 0 7.8-3.6A6.5 6.5 0 1 0 4 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  ),
  regeneration: makeDef(
    'regeneration',
    '生命恢复',
    'beneficial',
    0xcd5cab,
    '<path d="M10 16.5C6 13.4 3.5 10.9 3.5 7.8a3.3 3.3 0 0 1 6.5-.9 3.3 3.3 0 0 1 6.5.9c0 3.1-2.5 5.6-6.5 8.7z" fill="currentColor"/>',
  ),
  resistance: makeDef(
    'resistance',
    '抗性提升',
    'beneficial',
    0x99453a,
    '<path d="M10 3l6 2.5V10c0 3.6-2.5 6-6 7.5C6.5 16 4 13.6 4 10V5.5L10 3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  ),
  fire_resistance: makeDef(
    'fire_resistance',
    '防火',
    'beneficial',
    0xe49a3a,
    '<path d="M10 3c1.5 2.6 4.5 4.2 4.5 8a4.5 4.5 0 1 1-9 0c0-2.1 1.2-4 2.5-5.3.2 1.4 1.1 2 1.6 2C10.5 6.3 10.3 4.6 10 3z" fill="currentColor"/>',
  ),
  water_breathing: makeDef(
    'water_breathing',
    '水下呼吸',
    'beneficial',
    0x2e5299,
    '<circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/>',
  ),
  invisibility: makeDef(
    'invisibility',
    '隐身',
    'beneficial',
    0x7f8392,
    '<path d="M2.5 10s3-4.5 7.5-4.5 7.5 4.5 7.5 4.5-3 4.5-7.5 4.5S2.5 10 2.5 10z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.2 1.8"/><circle cx="10" cy="10" r="2" fill="currentColor"/>',
  ),
  blindness: makeDef(
    'blindness',
    '失明',
    'harmful',
    0x1f1f23,
    '<path d="M2.5 10s3-4.5 7.5-4.5 7.5 4.5 7.5 4.5-3 4.5-7.5 4.5S2.5 10 2.5 10zM4 4l12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  ),
  night_vision: makeDef(
    'night_vision',
    '夜视',
    'beneficial',
    0x1f1fa1,
    '<path d="M2.5 10s3-4.5 7.5-4.5 7.5 4.5 7.5 4.5-3 4.5-7.5 4.5S2.5 10 2.5 10z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="10" cy="10" r="2.6" fill="currentColor"/>',
  ),
  hunger: makeDef(
    'hunger',
    '饥饿',
    'harmful',
    0x587653,
    '<path d="M13 4.5a3.5 3.5 0 0 1 2.5 5.9l-4.5 4.5-2.8-2.8 4.8-7.6zM6.5 13.5L4 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  weakness: makeDef(
    'weakness',
    '虚弱',
    'harmful',
    0x484d48,
    '<path d="M4 16l5-5M11 9l5-5M7 8l6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  ),
  poison: makeDef(
    'poison',
    '中毒',
    'harmful',
    0x4e9331,
    '<path d="M10 3.5c-2.5 3.4-5 6.2-5 9a5 5 0 0 0 10 0c0-2.8-2.5-5.6-5-9z" fill="currentColor"/><circle cx="8.5" cy="12" r="1.1" fill="#161412"/><circle cx="11.5" cy="12" r="1.1" fill="#161412"/>',
  ),
  wither: makeDef(
    'wither',
    '凋零',
    'harmful',
    0x352a27,
    '<circle cx="10" cy="9" r="5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8.3" cy="8.5" r="1" fill="currentColor"/><circle cx="11.7" cy="8.5" r="1" fill="currentColor"/><path d="M8 14v2.5M10 14v2.5M12 14v2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  ),
  absorption: makeDef(
    'absorption',
    '伤害吸收',
    'beneficial',
    0x2552a5,
    '<path d="M10 16.5C6 13.4 3.5 10.9 3.5 7.8a3.3 3.3 0 0 1 6.5-.9 3.3 3.3 0 0 1 6.5.9c0 3.1-2.5 5.6-6.5 8.7z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 6.5l1.3 2.5 2.7.4-2 1.9.5 2.7-2.5-1.3-2.5 1.3.5-2.7-2-1.9 2.7-.4z" fill="currentColor"/>',
  ),
  saturation: makeDef(
    'saturation',
    '饱和',
    'beneficial',
    0xf82423,
    '<path d="M13 4.5a3.5 3.5 0 0 1 2.5 5.9l-4.5 4.5-2.8-2.8 4.8-7.6z" fill="currentColor"/><path d="M6.5 13.5L4 16" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  ),
  slow_falling: makeDef(
    'slow_falling',
    '缓降',
    'beneficial',
    0xf7f8e0,
    '<path d="M15.5 4.5C11 4.5 6.5 8 4.5 15.5c3.5-.5 7.5-2.5 10-6.5l-3.5-1 4.5-3.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  ),
  conduit_power: makeDef(
    'conduit_power',
    '潮涌能量',
    'beneficial',
    0x1dc2d1,
    '<circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="10" cy="10" r="2.5" fill="currentColor"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  ),
  dolphins_grace: makeDef(
    'dolphins_grace',
    '海豚的恩惠',
    'beneficial',
    0x88a3be,
    '<path d="M3 13c2.5-4.5 7-7 12.5-5.5-1.5 1.5-2 3-1 4.5-3.5 0-6.5 1.5-8.5 3.5L3 13z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  ),
};

export const ALL_STATUS_EFFECT_IDS: readonly StatusEffectId[] = Object.keys(
  STATUS_EFFECT_DEFS,
) as StatusEffectId[];

const VALID_EFFECT_SET = new Set<string>(ALL_STATUS_EFFECT_IDS);

export function isValidStatusEffectId(value: unknown): value is StatusEffectId {
  return typeof value === 'string' && VALID_EFFECT_SET.has(value);
}

export function getStatusEffectDef(id: StatusEffectId): StatusEffectDef {
  return STATUS_EFFECT_DEFS[id];
}

const ROMAN_NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'] as const;

/** Formats 1-based effect level (`amplifier + 1`) as Roman numerals (`I..X`, else decimal). */
export function toRomanNumeral(level: number): string {
  const n = Math.max(1, Math.floor(level));
  if (n < ROMAN_NUMERALS.length) {
    return ROMAN_NUMERALS[n];
  }
  return String(n);
}

/** Formats remaining duration in 20 TPS ticks as `M:SS` (e.g. `2:00`, `0:08`). */
export function formatEffectDuration(remainingTicks: number): string {
  if (!Number.isFinite(remainingTicks) || remainingTicks >= 72_000) {
    return '∞';
  }
  const totalSec = Math.max(0, Math.ceil(remainingTicks / 20));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

// =========================================================================
// StatusEffectManager
// =========================================================================

const PARTICLE_EMIT_INTERVAL_TICKS = 8;

/**
 * Manages active Minecraft 1.17 status effects on the player:
 * - MC 1.17 overwrite/refresh rules
 * - 20 TPS periodic ticking (Regeneration, Poison, Wither, Hunger, Saturation, swirl particles)
 * - Modifier aggregation (`getModifiers(inWater)`)
 * - Save serialization / deserialization
 */
export class StatusEffectManager {
  private readonly effects = new Map<StatusEffectId, ActiveStatusEffect>();
  private callbacks: StatusEffectCallbacks;
  private particleTickCounter = 0;

  constructor(callbacks: StatusEffectCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public setCallbacks(callbacks: StatusEffectCallbacks): void {
    this.callbacks = callbacks;
  }

  public hasEffect(id: StatusEffectId): boolean {
    return this.effects.has(id);
  }

  public getEffect(id: StatusEffectId): ActiveStatusEffect | undefined {
    return this.effects.get(id);
  }

  /** Returns zero-based amplifier if active, or `-1` when the effect is absent. */
  public getAmplifier(id: StatusEffectId): number {
    return this.effects.get(id)?.amplifier ?? -1;
  }

  public getCount(): number {
    return this.effects.size;
  }

  /**
   * Returns a snapshot list of active effects sorted beneficial-first, then longest duration first
   * (matching Minecraft's top-right HUD grouping).
   */
  public getActiveEffects(): ActiveStatusEffect[] {
    const list: ActiveStatusEffect[] = [];
    for (const eff of this.effects.values()) {
      list.push({ ...eff });
    }
    list.sort((a, b) => {
      const catA = STATUS_EFFECT_DEFS[a.id].category === 'harmful' ? 1 : 0;
      const catB = STATUS_EFFECT_DEFS[b.id].category === 'harmful' ? 1 : 0;
      if (catA !== catB) return catA - catB;
      return b.remainingTicks - a.remainingTicks;
    });
    return list;
  }

  /**
   * Applies or refreshes a status effect following exact MC 1.17 stacking rules:
   * - Instant effects (`instant_health`, `instant_damage`) execute immediately and are not persisted.
   * - Higher amplifier replaces lower amplifier.
   * - Equal amplifier refreshes duration only when `durationTicks > current.remainingTicks`.
   * - Lower amplifier does not overwrite higher amplifier (unless `opts.force` is true).
   *
   * @returns `true` if the effect was applied, upgraded, or refreshed.
   */
  public addEffect(
    id: StatusEffectId,
    durationTicks: number,
    amplifier = 0,
    opts: AddStatusEffectOptions = {},
  ): boolean {
    if (!isValidStatusEffectId(id)) return false;

    const def = STATUS_EFFECT_DEFS[id];
    const amp = Math.max(0, Math.min(255, Math.floor(amplifier)));
    const dur = Math.max(1, Math.floor(durationTicks));

    // One-shot instant effects execute immediately
    if (def.instant) {
      if (id === 'instant_health') {
        const healAmt = 4 * (1 << Math.min(amp, 6));
        this.callbacks.onHeal?.(healAmt, 'instant_health');
      } else if (id === 'instant_damage') {
        const dmgAmt = 6 * (1 << Math.min(amp, 6));
        this.callbacks.onDamage?.(dmgAmt, 'instant_damage', false);
      }
      this.callbacks.onEffectApplied?.(id, amp, 1, def.category !== 'harmful');
      return true;
    }

    const existing = this.effects.get(id);
    if (existing && !opts.force) {
      if (amp < existing.amplifier) {
        return false;
      }
      if (amp === existing.amplifier && dur <= existing.remainingTicks) {
        return false;
      }
    }

    const entry: ActiveStatusEffect = {
      id,
      amplifier: amp,
      remainingTicks: dur,
      initialDurationTicks: dur,
      ambient: opts.ambient ?? false,
      showParticles: opts.showParticles ?? true,
    };
    this.effects.set(id, entry);

    if (id === 'absorption') {
      // MC 1.17: Absorption grants 4 * (amp + 1) gold absorption HP (2 hearts per level)
      const absorptionHp = Math.min(16, 4 * (amp + 1));
      this.callbacks.onAbsorptionChange?.(absorptionHp);
    }

    this.callbacks.onEffectApplied?.(id, amp, dur, def.category !== 'harmful');
    return true;
  }

  /** Removes a single status effect by ID. Returns `true` if it was active. */
  public removeEffect(id: StatusEffectId): boolean {
    if (!this.effects.delete(id)) return false;
    if (id === 'absorption') {
      this.callbacks.onAbsorptionChange?.(0);
    }
    this.callbacks.onEffectRemoved?.(id);
    return true;
  }

  /** Removes all active status effects (e.g. drinking Milk Bucket or on player death/respawn). */
  public clearAll(): void {
    if (this.effects.size === 0) return;
    const hadAbsorption = this.effects.has('absorption');
    const removedIds = Array.from(this.effects.keys());
    this.effects.clear();
    if (hadAbsorption) {
      this.callbacks.onAbsorptionChange?.(0);
    }
    for (let i = 0; i < removedIds.length; i++) {
      this.callbacks.onEffectRemoved?.(removedIds[i]);
    }
  }

  /**
   * Advances all active status effects by 1 game tick (20 TPS), triggering periodic
   * Regeneration, Poison, Wither, Hunger, Saturation, expiry cleanup, and swirl particles.
   */
  public tick(inWater = false, overrideCallbacks?: StatusEffectCallbacks): void {
    if (this.effects.size === 0) return;

    const cb = overrideCallbacks ?? this.callbacks;
    const expired: StatusEffectId[] = [];

    for (const eff of this.effects.values()) {
      const amp = eff.amplifier;
      const rem = eff.remainingTicks;

      switch (eff.id) {
        case 'regeneration': {
          const interval = Math.max(1, 50 >> Math.min(amp, 5));
          if (rem % interval === 0) {
            cb.onHeal?.(1, 'regeneration');
          }
          break;
        }
        case 'poison': {
          const interval = Math.max(1, 25 >> Math.min(amp, 4));
          if (rem % interval === 0) {
            cb.onDamage?.(1, 'poison', true);
          }
          break;
        }
        case 'wither': {
          const interval = Math.max(1, 40 >> Math.min(amp, 5));
          if (rem % interval === 0) {
            cb.onDamage?.(1, 'wither', false);
          }
          break;
        }
        case 'hunger': {
          cb.onExhaustion?.(0.005 * (amp + 1));
          break;
        }
        case 'saturation': {
          cb.onRestoreFood?.(amp + 1, 2 * (amp + 1));
          break;
        }
        default:
          break;
      }

      eff.remainingTicks = rem - 1;
      if (eff.remainingTicks <= 0) {
        expired.push(eff.id);
      }
    }

    for (let i = 0; i < expired.length; i++) {
      const id = expired[i];
      this.effects.delete(id);
      if (id === 'absorption') {
        cb.onAbsorptionChange?.(0);
      }
      cb.onEffectRemoved?.(id);
    }

    // Periodic blended status swirl particles
    if (this.effects.size > 0) {
      this.particleTickCounter++;
      if (this.particleTickCounter >= PARTICLE_EMIT_INTERVAL_TICKS) {
        this.particleTickCounter = 0;
        const color = this.computeBlendedParticleColor(inWater);
        if (color !== null) {
          cb.onParticleEmit?.(color);
        }
      }
    }
  }

  /**
   * Computes all live gameplay & rendering modifiers from active effects.
   * Pass `inWater = true` so aquatic effects (`dolphins_grace`, `conduit_power`) engage accurately.
   */
  public getModifiers(inWater = false): StatusEffectModifiers {
    let speedMult = 1.0;
    const speed = this.effects.get('speed');
    if (speed) {
      speedMult *= 1 + 0.2 * (speed.amplifier + 1);
    }
    const slowness = this.effects.get('slowness');
    if (slowness) {
      speedMult *= Math.max(0, 1 - 0.15 * (slowness.amplifier + 1));
    }
    if (inWater && this.effects.has('dolphins_grace')) {
      speedMult *= 2.4;
    }
    speedMult = Math.max(0, speedMult);

    const jump = this.effects.get('jump_boost');
    const jumpBoostLevel = jump ? jump.amplifier + 1 : 0;
    const jumpBonusBlocks = jumpBoostLevel * 0.5;

    const haste = this.effects.get('haste');
    const conduit = this.effects.get('conduit_power');
    const conduitActive = inWater && conduit !== undefined;
    const effectiveHasteLevel = Math.max(
      haste ? haste.amplifier + 1 : 0,
      conduitActive && conduit ? conduit.amplifier + 1 : 0,
    );

    let miningSpeedMult = 1.0;
    if (effectiveHasteLevel > 0) {
      miningSpeedMult *= 1 + 0.2 * effectiveHasteLevel;
    }
    const fatigue = this.effects.get('mining_fatigue');
    if (fatigue) {
      miningSpeedMult *= Math.pow(0.3, Math.min(4, fatigue.amplifier + 1));
    }

    let attackBonus = 0;
    const strength = this.effects.get('strength');
    if (strength) {
      attackBonus += 3 * (strength.amplifier + 1);
    }
    const weakness = this.effects.get('weakness');
    if (weakness) {
      attackBonus -= 4 * (weakness.amplifier + 1);
    }

    const resistance = this.effects.get('resistance');
    const damageTakenMult = resistance
      ? Math.max(0, 1 - 0.2 * (resistance.amplifier + 1))
      : 1.0;

    const fireImmune = this.effects.has('fire_resistance');
    const waterBreathing = this.effects.has('water_breathing') || conduitActive;
    const invisible = this.effects.has('invisibility');
    const slowFalling = this.effects.has('slow_falling');

    const blindEff = this.effects.get('blindness');
    const blindness = blindEff ? Math.min(1, Math.max(0.15, blindEff.remainingTicks / 20)) : 0;

    let nightVision = 0;
    if (conduitActive) {
      nightVision = 1.0;
    } else {
      const nvEff = this.effects.get('night_vision');
      if (nvEff) {
        if (nvEff.remainingTicks > 200) {
          nightVision = 1.0;
        } else {
          // Authentic MC 1.17 final-10-second gentle flashing warning
          const phase = (nvEff.remainingTicks / 10) * Math.PI;
          nightVision = 0.65 + 0.35 * Math.sin(phase);
        }
      }
    }

    const nauseaEff = this.effects.get('nausea');
    let nausea = 0;
    if (nauseaEff) {
      const elapsed = nauseaEff.initialDurationTicks - nauseaEff.remainingTicks;
      const fadeIn = Math.min(1, (elapsed + 1) / 20);
      const fadeOut = Math.min(1, nauseaEff.remainingTicks / 20);
      nausea = Math.min(fadeIn, fadeOut);
    }

    return {
      speedMult,
      jumpBonusBlocks,
      jumpBoostLevel,
      miningSpeedMult,
      attackBonus,
      damageTakenMult,
      fireImmune,
      waterBreathing,
      invisible,
      blindness,
      nightVision,
      slowFalling,
      nausea,
      blendedParticleColor: this.computeBlendedParticleColor(inWater),
      hasPoison: this.effects.has('poison'),
      hasWither: this.effects.has('wither'),
      hasHunger: this.effects.has('hunger'),
      hasAbsorption: this.effects.has('absorption'),
      hasConduitPower: conduitActive,
    };
  }

  /** Computes MC-style amplifier-weighted RGB particle color average across active effects. */
  public computeBlendedParticleColor(_inWater = false): number | null {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let totalWeight = 0;

    for (const eff of this.effects.values()) {
      if (!eff.showParticles) continue;
      const col = STATUS_EFFECT_DEFS[eff.id].color;
      const weight = eff.amplifier + 1;
      rSum += ((col >> 16) & 0xff) * weight;
      gSum += ((col >> 8) & 0xff) * weight;
      bSum += (col & 0xff) * weight;
      totalWeight += weight;
    }

    if (totalWeight === 0) return null;
    const r = Math.round(rSum / totalWeight) & 0xff;
    const g = Math.round(gSum / totalWeight) & 0xff;
    const b = Math.round(bSum / totalWeight) & 0xff;
    return (r << 16) | (g << 8) | b;
  }

  /** Serializes active effects for `WorldSaveMeta.statusEffects` (canonical `durationTicks` field). */
  public serialize(): SavedStatusEffect[] {
    const out: SavedStatusEffect[] = [];
    for (const eff of this.effects.values()) {
      if (eff.remainingTicks > 0) {
        out.push({
          id: eff.id,
          durationTicks: eff.remainingTicks,
          amplifier: eff.amplifier,
        });
      }
    }
    return out;
  }

  /** Restores persisted effects safely (accepts `durationTicks` and legacy `remainingTicks` fallback). */
  public deserialize(
    saved: readonly (SavedStatusEffect | { id: StatusEffectId; amplifier: number; remainingTicks?: number; durationTicks?: number })[] | null | undefined,
  ): void {
    this.effects.clear();
    this.particleTickCounter = 0;
    if (!Array.isArray(saved)) return;

    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i] as
        | (Partial<SavedStatusEffect> & { remainingTicks?: number })
        | null
        | undefined;
      const id = entry?.id;
      if (!entry || !isValidStatusEffectId(id)) continue;
      const def = STATUS_EFFECT_DEFS[id];
      if (def.instant) continue;
      const rawTicks = entry.durationTicks ?? entry.remainingTicks;
      const rem = Math.floor(Number(rawTicks));
      if (!Number.isFinite(rem) || rem <= 0) continue;
      const amp = Number.isFinite(entry.amplifier)
        ? Math.max(0, Math.min(255, Math.floor(Number(entry.amplifier))))
        : 0;

      this.effects.set(id, {
        id,
        amplifier: amp,
        remainingTicks: rem,
        initialDurationTicks: rem,
        ambient: false,
        showParticles: true,
      });
    }
  }
}
