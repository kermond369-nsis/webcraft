/**
 * Minecraft 1.17 Survival Vitals & Damage Engine for WebCraft.
 *
 * Implements:
 * - Health (0..20 HP / 10 hearts) + Absorption shield (gold hearts, 0..16 HP)
 * - Hunger (0..20 drumsticks), Saturation (0..20, init 5), Exhaustion (0..4.0),
 *   natural regeneration (fast at food >= 20 & sat > 0; steady at food >= 18), and starvation
 * - Underwater Oxygen (0..300 ticks / 10 bubbles) & drowning (2 HP / 20t at air <= -20)
 * - Powder Snow freezing (0..140 ticks / 7s ramp; 1 HP / 40t once frozen unless leather worn)
 * - Armor defense & toughness damage reduction formula + Resistance + Fire Resistance
 * - 10-tick invulnerability frames with MC 1.17 delta-damage upgrade, hurt tilt & red flash
 * - All MC 1.17 damage sources: fall, stalagmite, falling stalactite, freeze, drowning, void,
 *   lava, fire, in_fire, campfire, magma, cactus, lightning, suffocation, starvation, poison,
 *   wither, instant_damage, explosion, arrow
 * - 32-tick Eating & Drinking state machine (food nutrition, saturation, potion/milk effects)
 * - Death state, localized Chinese death messages, Respawn reset, and backward-compatible save IO
 */

import type {
  DamageSource,
  GameMode,
  RespawnPos,
  SavedPlayerVitals,
  StatusEffectId,
  Vec3,
} from '../core/types';
import { BlockId } from '../voxel/BlockRegistry';
import { MIN_Y } from '../voxel/Chunk';

export type { DamageSource, RespawnPos, SavedPlayerVitals };

export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard';

/** Descriptor for an edible food, drinkable potion, or Milk Bucket. */
export interface FoodUseSpec {
  itemId: number;
  nutrition: number;
  saturationMod: number;
  alwaysEdible?: boolean;
  isDrink?: boolean;
  /** True for Milk Bucket — clears all active status effects upon finishing. */
  clearsEffects?: boolean;
  /** Optional container item returned on finish (e.g. Glass Bottle or Empty Bucket). */
  returnItem?: number;
  /** Representative crumb particle color hex. */
  colorHex?: number;
  /** Consumption duration in 20 TPS ticks (default 32 = 1.6s). */
  durationTicks?: number;
  /** Status effects applied upon consumption. */
  effects?: ReadonlyArray<{
    id: StatusEffectId;
    durationTicks: number;
    amplifier: number;
    chance?: number;
  }>;
}

/** Result returned when `tickUseFood()` completes the 32-tick consumption cycle. */
export interface FoodConsumeResult {
  itemId: number;
  isDrink: boolean;
  clearsEffects: boolean;
  returnItem?: number;
  appliedEffects: Array<{
    id: StatusEffectId;
    durationTicks: number;
    amplifier: number;
  }>;
}

/** Parameters passed to `applyDamage()`. */
export interface DamageOptions {
  gameMode?: GameMode;
  armorDefense?: number;
  armorToughness?: number;
  /** Resistance multiplier (`1.0` normal, `max(0, 1 - 0.2*(amp+1))` with Resistance). */
  resistanceMult?: number;
  /** True when Fire Resistance is active. */
  fireImmune?: boolean;
  /** True when wearing any helmet (reduces `falling_stalactite` damage by 25%). */
  helmetWorn?: boolean;
  /** Stops damage at 1 HP (used for Poison and Normal-difficulty Starvation). */
  nonLethal?: boolean;
  /** Optional outward knockback impulse direction `[dx, dy, dz]`. */
  knockbackDir?: Vec3;
  /** Player world Y coordinate (used to allow Creative deep-void damage below `MIN_Y - 64`). */
  playerPosY?: number;
}

/** Per-tick environmental & equipment snapshot supplied at 20 TPS. */
export interface SurvivalTickContext {
  gameMode: GameMode;
  playerPosY: number;
  eyesInWater: boolean;
  inWater: boolean;
  inPowderSnow: boolean;
  inLava: boolean;
  inFire: boolean;
  onCampfire: boolean;
  onMagma: boolean;
  inCactus: boolean;
  eyesInOpaqueBlock: boolean;
  isSneaking: boolean;
  isRaining: boolean;
  isExposedToSky: boolean;
  armorDefense: number;
  armorToughness: number;
  /** True when wearing leather armor (prevents Powder Snow freezing). */
  preventsFreeze: boolean;
  helmetWorn?: boolean;
  waterBreathing: boolean;
  fireImmune: boolean;
  resistanceMult: number;
  /** Horizontal distance traversed since previous simulation tick (meters). */
  horizontalDistMoved?: number;
  isSprinting?: boolean;
  difficulty?: Difficulty;
}

/** Result of `applyLanding()` for fall/stalagmite damage & Slime/Bed bounce. */
export interface LandingResult {
  damage: number;
  bounceVelY: number;
}

/** Event hooks emitted by `SurvivalVitals`. */
export interface SurvivalVitalsCallbacks {
  onHurt?: (amount: number, source: DamageSource, knockback?: Vec3) => void;
  onDeath?: (source: DamageSource, deathMessage: string) => void;
  onExhaust?: (exhaustionAdded: number) => void;
  onEatTick?: (isDrink: boolean, colorHex: number) => void;
  onEatComplete?: (result: FoodConsumeResult) => void;
}

/** Lightweight read-only HUD telemetry snapshot. */
export interface SurvivalHUDState {
  health: number;
  maxHealth: number;
  absorption: number;
  foodLevel: number;
  saturation: number;
  air: number;
  maxAir: number;
  fireTicks: number;
  freezeProgress: number;
  isFrozen: boolean;
  hurtFlash: number;
  isDead: boolean;
  deathMessage: string;
  eatProgress: number;
  isEating: boolean;
}

// =========================================================================
// Constants & MC 1.17 Damage Tables
// =========================================================================

export const MAX_HEALTH = 20;
export const MAX_ABSORPTION = 16;
export const MAX_FOOD = 20;
export const INITIAL_SATURATION = 5.0;
export const EXHAUSTION_THRESHOLD = 4.0;
export const MAX_AIR = 300;
export const MAX_FREEZE_TICKS = 140;
export const INVULN_DURATION_TICKS = 10;
export const EAT_DURATION_TICKS = 32;
export const VOID_DAMAGE_Y = MIN_Y - 4; // -68
export const CREATIVE_VOID_DAMAGE_Y = MIN_Y - 64; // -128
export const MAX_HURT_TILT_RAD = 0.14; // ~8 degrees camera roll

// Locked Wave 1 MC 1.17 block IDs for fall landing checks (safe before & after BlockRegistry expansion)
const HONEY_BLOCK_ID = 116;
const RED_BED_ID = 144;
const COBWEB_ID = 154;
const HAY_BALE_ID = 249;

const DEATH_MESSAGES: Readonly<Record<DamageSource, string>> = {
  fall: '你从高处摔死了',
  stalagmite: '你被尖锐的石笋刺穿了',
  falling_stalactite: '你被坠落的钟乳石砸扁了',
  freeze: '你在严寒中被冻死了',
  drowning: '你溺水身亡了',
  void: '你掉出了这个世界',
  lava: '你试图在岩浆里游泳',
  fire: '你被烈火吞噬了',
  in_fire: '你浴火焚身了',
  campfire: '你在营火中烧焦了',
  magma: '你发现了地板是烫的',
  cactus: '你被仙人掌戳死了',
  lightning: '你被闪电击中了',
  suffocation: '你在墙里窒息了',
  starvation: '你饿死了',
  poison: '你中毒身亡了',
  wither: '你凋零了',
  instant_damage: '你死于魔法伤害',
  explosion: '你在爆炸中被炸飞了',
  arrow: '你中箭身亡了',
};

const ARMOR_BYPASS_SOURCES = new Set<DamageSource>([
  'fall',
  'stalagmite',
  'freeze',
  'drowning',
  'void',
  'fire',
  'suffocation',
  'starvation',
  'poison',
  'wither',
  'instant_damage',
]);

const FIRE_DAMAGE_SOURCES = new Set<DamageSource>([
  'lava',
  'fire',
  'in_fire',
  'campfire',
  'magma',
]);

const RESISTANCE_BYPASS_SOURCES = new Set<DamageSource>(['void', 'starvation']);
const IFRAME_BYPASS_SOURCES = new Set<DamageSource>(['void']);

/** Returns the localized Chinese death message for a `DamageSource`. */
export function getDeathMessage(source: DamageSource): string {
  return DEATH_MESSAGES[source] ?? '你死了';
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// =========================================================================
// SurvivalVitals Class
// =========================================================================

/**
 * Authoritative Minecraft 1.17 player survival vitals, damage mitigation,
 * food/eating, drowning, freezing, fire, fall/stalagmite, and death/respawn engine.
 */
export class SurvivalVitals {
  public health: number = MAX_HEALTH;
  public maxHealth: number = MAX_HEALTH;
  public absorption: number = 0;

  public foodLevel: number = MAX_FOOD;
  public saturation: number = INITIAL_SATURATION;
  public exhaustion: number = 0;

  /** Underwater breath ticks (`0..300`, dips to `-20` between drowning hits). */
  public air: number = MAX_AIR;
  /** Remaining burning ticks (`> 0` deals 1 HP every 20 ticks). */
  public fireTicks: number = 0;
  /** Powder Snow freezing ticks (`0..140`; at `140` deals 1 HP every 40 ticks). */
  public freezeTicks: number = 0;

  /** Remaining invulnerability ticks (`0..10`). */
  public invulnTicks: number = 0;
  public lastDamageAmount: number = 0;

  /** Camera roll tilt in radians triggered on damage (decays smoothly toward 0). */
  public hurtTilt: number = 0;
  /** Red screen edge hurt vignette intensity in `0..1` (decays smoothly toward 0). */
  public hurtFlash: number = 0;

  public isDead: boolean = false;
  public lastDeathCause: DamageSource | null = null;
  public lastDeathMessage: string = '';
  public respawnPos: RespawnPos | null = null;

  // Periodic damage & regeneration counters
  private foodTickTimer = 0;
  private freezeDamageTimer = 0;
  private fireDamageTimer = 0;
  private lavaDamageTimer = 0;
  private contactFireTimer = 0;
  private cactusDamageTimer = 0;
  private suffocationTimer = 0;
  private voidDamageTimer = 0;
  private hurtTiltSign = 1;

  // 32-tick Eating / Drinking state machine
  private activeFoodSpec: FoodUseSpec | null = null;
  private foodUseTicks = 0;

  private callbacks: SurvivalVitalsCallbacks;

  constructor(callbacks: SurvivalVitalsCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public setCallbacks(callbacks: SurvivalVitalsCallbacks): void {
    this.callbacks = callbacks;
  }

  /** Returns normalized Powder Snow freeze progress in `0..1` (matches HUD frost vignette). */
  public getFreezeProgress(): number {
    return clamp(this.freezeTicks / MAX_FREEZE_TICKS, 0, 1);
  }

  /** Returns `true` if the player has enough hunger (`> 6`) to sprint. */
  public canSprint(): boolean {
    return !this.isDead && this.foodLevel > 6;
  }

  public isUsingFood(): boolean {
    return this.activeFoodSpec !== null;
  }

  public getActiveUseSpec(): FoodUseSpec | null {
    return this.activeFoodSpec;
  }

  /** Returns eating/drinking progress in `0..1`, or `0` when idle. */
  public getUseProgress(): number {
    if (!this.activeFoodSpec) return 0;
    const dur = Math.max(1, this.activeFoodSpec.durationTicks ?? EAT_DURATION_TICKS);
    return clamp(this.foodUseTicks / dur, 0, 1);
  }

  /** Returns a compact HUD state snapshot for rendering survival bars and overlays. */
  public getHUDState(): SurvivalHUDState {
    return {
      health: this.health,
      maxHealth: this.maxHealth,
      absorption: this.absorption,
      foodLevel: this.foodLevel,
      saturation: this.saturation,
      air: Math.max(0, this.air),
      maxAir: MAX_AIR,
      fireTicks: this.fireTicks,
      freezeProgress: this.getFreezeProgress(),
      isFrozen: this.freezeTicks >= MAX_FREEZE_TICKS,
      hurtFlash: this.hurtFlash,
      isDead: this.isDead,
      deathMessage: this.lastDeathMessage,
      eatProgress: this.getUseProgress(),
      isEating: this.activeFoodSpec !== null,
    };
  }

  // =========================================================================
  // Health, Absorption, Hunger & Exhaustion Mutators
  // =========================================================================

  /** Restores up to `amount` HP (capped at `maxHealth`, ignored while dead). */
  public heal(amount: number): number {
    if (this.isDead || amount <= 0) return 0;
    const prev = this.health;
    this.health = Math.min(this.maxHealth, this.health + amount);
    return this.health - prev;
  }

  /** Sets the active gold Absorption shield HP (`0..16`). */
  public setAbsorption(amount: number): void {
    this.absorption = clamp(Number.isFinite(amount) ? amount : 0, 0, MAX_ABSORPTION);
  }

  /** Directly restores food & saturation (used by foods and Saturation status effect). */
  public restoreFood(nutrition: number, saturationBonus: number): void {
    if (this.isDead) return;
    if (nutrition > 0) {
      this.foodLevel = clamp(this.foodLevel + nutrition, 0, MAX_FOOD);
    }
    if (saturationBonus > 0) {
      this.saturation = clamp(this.saturation + saturationBonus, 0, this.foodLevel);
    }
  }

  /**
   * Adds exhaustion (`0..4.0` roll-over into `-1` saturation, then `-1` foodLevel).
   * Matches MC 1.17 Java exhaustion mechanics.
   */
  public addExhaustion(amount: number): void {
    if (this.isDead || amount <= 0) return;
    this.exhaustion = Math.min(40, this.exhaustion + amount);
    this.callbacks.onExhaust?.(amount);

    while (this.exhaustion >= EXHAUSTION_THRESHOLD) {
      this.exhaustion -= EXHAUSTION_THRESHOLD;
      if (this.saturation > 0) {
        this.saturation = Math.max(0, this.saturation - 1);
      } else if (this.foodLevel > 0) {
        this.foodLevel = Math.max(0, this.foodLevel - 1);
      }
    }
  }

  /** Sets the player's respawn anchor (accepts `RespawnPos` or plain `Vec3` + optional `bedPos`). */
  public setRespawnPos(pos: RespawnPos | Vec3 | null, bedPos?: Vec3): void {
    if (!pos) {
      this.respawnPos = null;
      return;
    }
    if (Array.isArray(pos)) {
      this.respawnPos = {
        pos: [pos[0], pos[1], pos[2]],
        ...(bedPos ? { bedPos: [bedPos[0], bedPos[1], bedPos[2]] } : {}),
      };
      return;
    }
    this.respawnPos = {
      pos: [pos.pos[0], pos.pos[1], pos.pos[2]],
      ...(pos.bedPos ? { bedPos: [pos.bedPos[0], pos.bedPos[1], pos.bedPos[2]] } : {}),
    };
  }

  public getRespawnPos(): RespawnPos | null {
    if (!this.respawnPos) return null;
    return {
      pos: [this.respawnPos.pos[0], this.respawnPos.pos[1], this.respawnPos.pos[2]],
      ...(this.respawnPos.bedPos
        ? {
            bedPos: [
              this.respawnPos.bedPos[0],
              this.respawnPos.bedPos[1],
              this.respawnPos.bedPos[2],
            ],
          }
        : {}),
    };
  }

  public serializeRespawnPos(): RespawnPos | undefined {
    return this.getRespawnPos() ?? undefined;
  }

  // =========================================================================
  // Damage Pipeline (MC 1.17 Armor, Toughness, Resistance, Absorption, i-Frames)
  // =========================================================================

  /**
   * Applies damage from `source` honoring Creative immunity (except deep void),
   * Fire Resistance, 10-tick i-frames with delta-damage upgrade, Armor defense + toughness,
   * Resistance, Absorption shield, non-lethal floor, hurt tilt/flash, and death transition.
   *
   * @returns Total HP removed (absorption + health), or `0` if blocked/immune.
   */
  public applyDamage(
    amount: number,
    source: DamageSource,
    opts: DamageOptions = {},
  ): number {
    if (this.isDead || !Number.isFinite(amount) || amount <= 0) {
      return 0;
    }

    // 1. Creative mode immunity (only deep void below MIN_Y - 64 bypasses Creative)
    if (opts.gameMode === 'creative') {
      const deepVoid =
        source === 'void' &&
        (opts.playerPosY === undefined || opts.playerPosY < CREATIVE_VOID_DAMAGE_Y);
      if (!deepVoid) {
        return 0;
      }
    }

    // 2. Fire Resistance negates all fire/lava/campfire/magma damage
    if (opts.fireImmune && FIRE_DAMAGE_SOURCES.has(source)) {
      return 0;
    }

    // 3. Invulnerability frames (10 ticks; higher incoming damage applies only the delta)
    const bypassesIframes = IFRAME_BYPASS_SOURCES.has(source);
    let rawDamage = amount;
    let isUpgradeHit = false;

    if (!bypassesIframes && this.invulnTicks > 0) {
      if (amount <= this.lastDamageAmount) {
        return 0;
      }
      rawDamage = amount - this.lastDamageAmount;
      this.lastDamageAmount = amount;
      isUpgradeHit = true;
    } else if (!bypassesIframes) {
      this.lastDamageAmount = amount;
      this.invulnTicks = INVULN_DURATION_TICKS;
    }

    // 4. Falling stalactite helmet reduction (-25% in MC 1.17)
    let dmg = rawDamage;
    if (source === 'falling_stalactite' && opts.helmetWorn) {
      dmg *= 0.75;
    }

    // 5. Armor defense & toughness reduction (MC 1.17 exact formula)
    if (!ARMOR_BYPASS_SOURCES.has(source)) {
      const def = Math.max(0, opts.armorDefense ?? 0);
      const tough = Math.max(0, opts.armorToughness ?? 0);
      if (def > 0) {
        const effDef = Math.max(def / 5, def - (4 * dmg) / (tough + 8));
        dmg *= 1 - Math.min(20, effDef) / 25;
      }
    }

    // 6. Resistance status effect multiplier
    if (!RESISTANCE_BYPASS_SOURCES.has(source)) {
      const resMult = clamp(opts.resistanceMult ?? 1.0, 0, 1);
      dmg *= resMult;
    }

    if (dmg <= 0) return 0;

    // 7. Non-lethal clamp (Poison & Normal-difficulty Starvation stop at 1 HP)
    if (opts.nonLethal && this.health <= 1 && this.absorption <= 0) {
      return 0;
    }

    // 8. Absorption shield absorbs damage first (except void & starvation)
    let absorbed = 0;
    let remaining = dmg;
    if (this.absorption > 0 && source !== 'void' && source !== 'starvation') {
      absorbed = Math.min(this.absorption, remaining);
      this.absorption = Math.max(0, this.absorption - absorbed);
      remaining -= absorbed;
    }

    // 9. Deduct from health
    const prevHealth = this.health;
    if (opts.nonLethal) {
      this.health = Math.max(1, this.health - remaining);
    } else {
      this.health = Math.max(0, this.health - remaining);
    }
    const healthLost = prevHealth - this.health;
    const totalApplied = absorbed + healthLost;

    if (totalApplied <= 0) return 0;

    // 10. Hunger exhaustion on damage (0.1 in MC 1.17)
    if (opts.gameMode !== 'creative') {
      this.addExhaustion(0.1);
    }

    // 11. Hurt camera tilt, red flash & knockback callback
    if (!isUpgradeHit) {
      this.hurtTiltSign = -this.hurtTiltSign;
      this.hurtTilt = this.hurtTiltSign * MAX_HURT_TILT_RAD;
      this.hurtFlash = 1.0;
    }

    let knockback: Vec3 | undefined;
    if (opts.knockbackDir) {
      knockback = [opts.knockbackDir[0], opts.knockbackDir[1], opts.knockbackDir[2]];
    } else if (
      source === 'cactus' ||
      source === 'lightning' ||
      source === 'explosion' ||
      source === 'arrow'
    ) {
      knockback = [0, 3.2, 0];
    }

    this.callbacks.onHurt?.(totalApplied, source, knockback);

    // 12. Death transition
    if (this.health <= 0) {
      this.isDead = true;
      this.health = 0;
      this.absorption = 0;
      this.fireTicks = 0;
      this.cancelUseFood();
      this.lastDeathCause = source;
      this.lastDeathMessage = getDeathMessage(source);
      this.callbacks.onDeath?.(source, this.lastDeathMessage);
    }

    return totalApplied;
  }

  // =========================================================================
  // Fall, Stalagmite, Falling Stalactite & Lightning Helpers
  // =========================================================================

  /**
   * Computes and applies MC 1.17 landing damage for fall height `fallDistance`,
   * handling Water/Powder Snow/Cobweb negation, Slime Block bounce, Hay Bale/Honey/Bed
   * reduction, Jump Boost reduction, Slow Falling immunity, and Pointed Dripstone stalagmites.
   */
  public applyLanding(
    fallDistance: number,
    landedBlockId: number,
    landedMeta: number,
    jumpBoostLevel = 0,
    slowFalling = false,
    opts: DamageOptions & { isSneaking?: boolean } = {},
  ): LandingResult {
    if (this.isDead || slowFalling || fallDistance <= 1.0) {
      return { damage: 0, bounceVelY: 0 };
    }

    // Soft blocks completely negate fall damage
    if (
      landedBlockId === BlockId.WATER ||
      landedBlockId === BlockId.POWDER_SNOW ||
      landedBlockId === COBWEB_ID
    ) {
      return { damage: 0, bounceVelY: 0 };
    }

    // Slime Block negates fall damage & bounces unless sneaking
    if (landedBlockId === BlockId.SLIME_BLOCK) {
      if (opts.isSneaking) {
        // Sneaking on Slime suppresses bounce and takes normal fall damage
      } else {
        const bounce = Math.min(18, Math.sqrt(2 * 28 * fallDistance) * 0.78);
        return { damage: 0, bounceVelY: bounce };
      }
    }

    // MC 1.17 Stalagmite (`POINTED_DRIPSTONE` pointing up: `(meta & 1) === 1`): double fall damage!
    if (landedBlockId === BlockId.POINTED_DRIPSTONE && (landedMeta & 0x01) === 1) {
      const rawStalagmite = Math.max(2, Math.ceil((fallDistance - 2) * 2));
      const dmg = this.applyDamage(rawStalagmite, 'stalagmite', opts);
      return { damage: dmg, bounceVelY: 0 };
    }

    // Standard MC 1.17 fall formula: ceil(fallDistance - 3 - jumpBoostLevel)
    const excessFall = fallDistance - 3 - Math.max(0, jumpBoostLevel);
    if (excessFall <= 1e-4) {
      return { damage: 0, bounceVelY: 0 };
    }
    let rawFall = Math.ceil(excessFall);

    let bounceVelY = 0;
    if (landedBlockId === HAY_BALE_ID || landedBlockId === HONEY_BLOCK_ID) {
      rawFall = Math.max(1, Math.floor(rawFall * 0.2)); // 80% reduction
    } else if (landedBlockId === RED_BED_ID) {
      rawFall = Math.max(1, Math.floor(rawFall * 0.5)); // 50% reduction + light bounce
      if (!opts.isSneaking) {
        bounceVelY = Math.min(8, Math.sqrt(2 * 28 * fallDistance) * 0.45);
      }
    }

    const applied = this.applyDamage(rawFall, 'fall', opts);
    return { damage: applied, bounceVelY };
  }

  /** Applies MC 1.17 falling stalactite damage (`min(40, ceil(fallDist * 2))`, -25% with helmet). */
  public applyFallingStalactite(fallDistance: number, opts: DamageOptions = {}): number {
    if (fallDistance <= 0.5) return 0;
    const raw = Math.min(40, Math.ceil(fallDistance * 2));
    return this.applyDamage(raw, 'falling_stalactite', opts);
  }

  /**
   * Checks proximity to a lightning bolt strike (`<= 3.5` blocks) and applies
   * MC 1.17 lightning damage (`5 HP`) + ignites the player (`fireTicks = 160`).
   */
  public applyLightningStrike(
    playerPos: Vec3,
    strikePos: Vec3,
    opts: DamageOptions = {},
  ): number {
    const dx = playerPos[0] - (strikePos[0] + 0.5);
    const dy = playerPos[1] + 0.9 - (strikePos[1] + 0.5);
    const dz = playerPos[2] - (strikePos[2] + 0.5);
    const dist = Math.hypot(dx, dy, dz);
    if (dist > 3.5) return 0;

    if (opts.gameMode !== 'creative') {
      this.fireTicks = Math.max(this.fireTicks, 160);
    }
    const norm = Math.max(0.01, Math.hypot(dx, dz));
    return this.applyDamage(5, 'lightning', {
      ...opts,
      knockbackDir: [(dx / norm) * 4.5, 3.6, (dz / norm) * 4.5],
    });
  }

  // =========================================================================
  // 20 TPS Survival Simulation Tick & Render-Rate Visual Decay
  // =========================================================================

  /** Smoothly decays `hurtTilt` and `hurtFlash` at frame rate (`dt` in seconds). */
  public updateVisuals(dt: number): void {
    const clampedDt = clamp(dt, 0, 0.1);
    if (Math.abs(this.hurtTilt) > 1e-4) {
      this.hurtTilt *= Math.exp(-10 * clampedDt);
      if (Math.abs(this.hurtTilt) <= 1e-4) this.hurtTilt = 0;
    }
    if (this.hurtFlash > 1e-4) {
      this.hurtFlash = Math.max(0, this.hurtFlash - clampedDt * 2.8);
    }
  }

  /**
   * Advances all Survival vitals by 1 fixed simulation tick (20 TPS):
   * - i-frames countdown
   * - Void, drowning, freezing, fire/lava/campfire/magma, cactus, suffocation
   * - Movement exhaustion, natural regeneration, and starvation
   */
  public tick(ctx: SurvivalTickContext): void {
    // Tick down i-frames
    if (this.invulnTicks > 0) {
      this.invulnTicks--;
      if (this.invulnTicks === 0) {
        this.lastDamageAmount = 0;
      }
    }

    // Fallback decay for headless tick-only callers that do not call `updateVisuals(dt)`
    if (Math.abs(this.hurtTilt) > 1e-4) {
      this.hurtTilt *= 0.65;
      if (Math.abs(this.hurtTilt) <= 1e-4) this.hurtTilt = 0;
    }
    if (this.hurtFlash > 1e-4) {
      this.hurtFlash = Math.max(0, this.hurtFlash - 0.14);
    }

    if (this.isDead) return;

    const dmgOpts: DamageOptions = {
      gameMode: ctx.gameMode,
      armorDefense: ctx.armorDefense,
      armorToughness: ctx.armorToughness,
      resistanceMult: ctx.resistanceMult,
      fireImmune: ctx.fireImmune,
      helmetWorn: ctx.helmetWorn,
      playerPosY: ctx.playerPosY,
    };

    // 1. Void damage (active below MIN_Y - 4 in Survival, below MIN_Y - 64 in Creative)
    const voidLimit =
      ctx.gameMode === 'creative' ? CREATIVE_VOID_DAMAGE_Y : VOID_DAMAGE_Y;
    if (ctx.playerPosY < voidLimit) {
      if (this.voidDamageTimer === 0) {
        this.applyDamage(4, 'void', dmgOpts);
      }
      this.voidDamageTimer = (this.voidDamageTimer + 1) % 10;
      if (this.isDead) return;
    } else {
      this.voidDamageTimer = 0;
    }

    // Creative mode skips survival hazards, hunger, oxygen, and fire
    if (ctx.gameMode === 'creative') {
      this.air = MAX_AIR;
      this.fireTicks = 0;
      this.freezeTicks = Math.max(0, this.freezeTicks - 2);
      this.resetHazardTimers();
      return;
    }

    // 2. Movement exhaustion (sprint 0.1/m, swim 0.01/m)
    const moved = ctx.horizontalDistMoved ?? 0;
    if (moved > 0) {
      if (ctx.inWater) {
        this.addExhaustion(0.01 * moved);
      } else if (ctx.isSprinting) {
        this.addExhaustion(0.1 * moved);
      }
    }

    // 3. Underwater oxygen (300 ticks) & drowning (2 HP / 20t at air <= -20)
    if (ctx.eyesInWater && !ctx.waterBreathing) {
      this.air -= 1;
      if (this.air <= -20) {
        this.air = 0;
        this.applyDamage(2, 'drowning', dmgOpts);
        if (this.isDead) return;
      }
    } else {
      this.air = Math.min(MAX_AIR, this.air + 4);
    }

    // 4. Powder Snow freezing (140 ticks ramp; 1 HP / 40t once frozen)
    if (ctx.inPowderSnow && !ctx.preventsFreeze) {
      this.freezeTicks = Math.min(MAX_FREEZE_TICKS, this.freezeTicks + 1);
      if (this.freezeTicks >= MAX_FREEZE_TICKS) {
        this.freezeDamageTimer++;
        if (this.freezeDamageTimer >= 40) {
          this.freezeDamageTimer = 0;
          this.applyDamage(1, 'freeze', dmgOpts);
          if (this.isDead) return;
        }
      }
    } else {
      this.freezeTicks = Math.max(0, this.freezeTicks - 2);
      this.freezeDamageTimer = 0;
    }

    // 5. Extinguish burning in Water, Powder Snow, or open Rain
    if (ctx.inWater || ctx.inPowderSnow || (ctx.isRaining && ctx.isExposedToSky)) {
      this.fireTicks = 0;
      this.fireDamageTimer = 0;
    }

    // 6. Lava contact (4 HP / 10t + 15s burning)
    if (ctx.inLava) {
      this.fireTicks = Math.max(this.fireTicks, 300);
      if (this.lavaDamageTimer === 0) {
        this.applyDamage(4, 'lava', dmgOpts);
        if (this.isDead) return;
      }
      this.lavaDamageTimer = (this.lavaDamageTimer + 1) % 10;
    } else {
      this.lavaDamageTimer = 0;
    }

    // 7. In-Fire, Campfire, and Magma Block contact (1 HP / 10t)
    const magmaActive = ctx.onMagma && !ctx.isSneaking;
    if (ctx.inFire || ctx.onCampfire || magmaActive) {
      if (ctx.inFire) {
        this.fireTicks = Math.max(this.fireTicks, 160);
      }
      if (this.contactFireTimer === 0) {
        const src: DamageSource = ctx.inFire
          ? 'in_fire'
          : ctx.onCampfire
            ? 'campfire'
            : 'magma';
        this.applyDamage(1, src, dmgOpts);
        if (this.isDead) return;
      }
      this.contactFireTimer = (this.contactFireTimer + 1) % 10;
    } else {
      this.contactFireTimer = 0;
    }

    // 8. Ongoing burning tick (1 HP / 20t while fireTicks > 0)
    if (this.fireTicks > 0) {
      this.fireTicks--;
      this.fireDamageTimer++;
      if (this.fireDamageTimer >= 20) {
        this.fireDamageTimer = 0;
        this.applyDamage(1, 'fire', dmgOpts);
        if (this.isDead) return;
      }
    } else {
      this.fireDamageTimer = 0;
    }

    // 9. Cactus contact (1 HP / 10t)
    if (ctx.inCactus) {
      if (this.cactusDamageTimer === 0) {
        this.applyDamage(1, 'cactus', dmgOpts);
        if (this.isDead) return;
      }
      this.cactusDamageTimer = (this.cactusDamageTimer + 1) % 10;
    } else {
      this.cactusDamageTimer = 0;
    }

    // 10. Suffocation inside opaque full solid block (1 HP / 10t)
    if (ctx.eyesInOpaqueBlock) {
      if (this.suffocationTimer === 0) {
        this.applyDamage(1, 'suffocation', dmgOpts);
        if (this.isDead) return;
      }
      this.suffocationTimer = (this.suffocationTimer + 1) % 10;
    } else {
      this.suffocationTimer = 0;
    }

    // 11. MC 1.17 Natural Regeneration & Starvation
    const difficulty = ctx.difficulty ?? 'normal';
    if (difficulty === 'peaceful') {
      this.foodLevel = MAX_FOOD;
      this.saturation = Math.max(this.saturation, INITIAL_SATURATION);
      this.foodTickTimer++;
      if (this.foodTickTimer >= 20) {
        this.foodTickTimer = 0;
        this.heal(1);
      }
    } else if (
      this.foodLevel >= MAX_FOOD &&
      this.saturation > 0 &&
      this.health < this.maxHealth
    ) {
      // Fast regeneration: +1 HP every 10 ticks (0.5s), adding 6.0 exhaustion
      this.foodTickTimer++;
      if (this.foodTickTimer >= 10) {
        this.foodTickTimer = 0;
        this.heal(1);
        this.addExhaustion(6.0);
      }
    } else if (this.foodLevel >= 18 && this.health < this.maxHealth) {
      // Standard regeneration: +1 HP every 80 ticks (4s), adding 6.0 exhaustion
      this.foodTickTimer++;
      if (this.foodTickTimer >= 80) {
        this.foodTickTimer = 0;
        this.heal(1);
        this.addExhaustion(6.0);
      }
    } else if (this.foodLevel <= 0) {
      // Starvation: 1 HP every 80 ticks (stops at 1 HP in Normal, 10 HP in Easy, lethal in Hard)
      this.foodTickTimer++;
      if (this.foodTickTimer >= 80) {
        this.foodTickTimer = 0;
        const minHp = difficulty === 'hard' ? 0 : difficulty === 'easy' ? 10 : 1;
        if (this.health > minHp) {
          this.applyDamage(1, 'starvation', {
            ...dmgOpts,
            nonLethal: difficulty !== 'hard',
          });
        }
      }
    } else {
      this.foodTickTimer = 0;
    }
  }

  // =========================================================================
  // 32-Tick Eating & Drinking State Machine
  // =========================================================================

  /**
   * Begins eating/drinking `spec` (held right-click).
   * Returns `true` if started or already consuming the same item.
   */
  public startUseFood(spec: FoodUseSpec, gameMode: GameMode = 'survival'): boolean {
    if (this.isDead) return false;
    const canEat =
      spec.alwaysEdible === true ||
      spec.isDrink === true ||
      spec.clearsEffects === true ||
      gameMode === 'creative' ||
      this.foodLevel < MAX_FOOD;

    if (!canEat) return false;

    if (this.activeFoodSpec && this.activeFoodSpec.itemId === spec.itemId) {
      return true;
    }

    this.activeFoodSpec = spec;
    this.foodUseTicks = 0;
    return true;
  }

  /**
   * Advances active food/potion consumption by 1 game tick (20 TPS).
   * Emits `onEatTick` every 4 ticks and returns `FoodConsumeResult` upon reaching `durationTicks` (32t).
   */
  public tickUseFood(rng: () => number = Math.random): FoodConsumeResult | null {
    const spec = this.activeFoodSpec;
    if (!spec || this.isDead) {
      this.cancelUseFood();
      return null;
    }

    const duration = Math.max(1, spec.durationTicks ?? EAT_DURATION_TICKS);
    this.foodUseTicks++;

    if (this.foodUseTicks < duration) {
      if (this.foodUseTicks >= 4 && this.foodUseTicks % 4 === 0) {
        this.callbacks.onEatTick?.(spec.isDrink === true, spec.colorHex ?? 0xd89c52);
      }
      return null;
    }

    // Consumption finished!
    if (spec.nutrition > 0) {
      this.foodLevel = clamp(this.foodLevel + spec.nutrition, 0, MAX_FOOD);
      const satGain = spec.nutrition * spec.saturationMod * 2;
      this.saturation = clamp(this.saturation + satGain, 0, this.foodLevel);
    }

    const appliedEffects: FoodConsumeResult['appliedEffects'] = [];
    if (spec.effects && spec.effects.length > 0) {
      for (let i = 0; i < spec.effects.length; i++) {
        const eff = spec.effects[i];
        const chance = eff.chance ?? 1.0;
        if (chance >= 1.0 || rng() < chance) {
          appliedEffects.push({
            id: eff.id,
            durationTicks: eff.durationTicks,
            amplifier: eff.amplifier,
          });
        }
      }
    }

    const result: FoodConsumeResult = {
      itemId: spec.itemId,
      isDrink: spec.isDrink === true,
      clearsEffects: spec.clearsEffects === true,
      ...(spec.returnItem !== undefined ? { returnItem: spec.returnItem } : {}),
      appliedEffects,
    };

    this.activeFoodSpec = null;
    this.foodUseTicks = 0;
    this.callbacks.onEatComplete?.(result);
    return result;
  }

  /** Aborts any in-progress eating/drinking animation (e.g. player released RMB or switched slots). */
  public cancelUseFood(): void {
    this.activeFoodSpec = null;
    this.foodUseTicks = 0;
  }

  // =========================================================================
  // Respawn & Save Persistence
  // =========================================================================

  /** Resets vitals to full health/hunger/air after death and clears death/hazard state. */
  public respawn(): void {
    this.health = this.maxHealth;
    this.absorption = 0;
    this.foodLevel = MAX_FOOD;
    this.saturation = INITIAL_SATURATION;
    this.exhaustion = 0;
    this.air = MAX_AIR;
    this.fireTicks = 0;
    this.freezeTicks = 0;
    this.invulnTicks = 20; // Brief 1s respawn spawn-protection grace
    this.lastDamageAmount = 0;
    this.hurtTilt = 0;
    this.hurtFlash = 0;
    this.isDead = false;
    this.lastDeathCause = null;
    this.lastDeathMessage = '';
    this.cancelUseFood();
    this.resetHazardTimers();
  }

  private resetHazardTimers(): void {
    this.foodTickTimer = 0;
    this.freezeDamageTimer = 0;
    this.fireDamageTimer = 0;
    this.lavaDamageTimer = 0;
    this.contactFireTimer = 0;
    this.cactusDamageTimer = 0;
    this.suffocationTimer = 0;
    this.voidDamageTimer = 0;
  }

  /** Serializes live vitals for `WorldSaveMeta.vitals`. */
  public serialize(): SavedPlayerVitals {
    return {
      health: Math.round(this.health * 100) / 100,
      maxHealth: this.maxHealth,
      absorption: Math.round(this.absorption * 100) / 100,
      foodLevel: this.foodLevel,
      saturation: Math.round(this.saturation * 100) / 100,
      exhaustion: Math.round(this.exhaustion * 1000) / 1000,
      air: Math.max(0, Math.round(this.air)),
      fireTicks: Math.max(0, Math.round(this.fireTicks)),
      freezeTicks: Math.max(0, Math.round(this.freezeTicks)),
    };
  }

  /**
   * Restores persisted vitals and optional `RespawnPos` safely.
   * Missing/old Phase 1–4 saves without `vitals` hydrate cleanly to full MC 1.17 defaults
   * (`20 HP, 20 food, 5 sat, 300 air`).
   */
  public deserialize(
    saved: Partial<SavedPlayerVitals> | null | undefined,
    savedRespawnPos?: RespawnPos | Vec3 | null,
  ): void {
    this.resetHazardTimers();
    this.cancelUseFood();
    this.invulnTicks = 0;
    this.lastDamageAmount = 0;
    this.hurtTilt = 0;
    this.hurtFlash = 0;
    this.lastDeathCause = null;
    this.lastDeathMessage = '';

    // Restore optional RespawnPos (canonical WorldSaveMeta.respawnPos or legacy Vec3)
    this.respawnPos = null;
    if (savedRespawnPos) {
      if (
        Array.isArray(savedRespawnPos) &&
        savedRespawnPos.length >= 3 &&
        Number.isFinite(savedRespawnPos[0]) &&
        Number.isFinite(savedRespawnPos[1]) &&
        Number.isFinite(savedRespawnPos[2])
      ) {
        this.respawnPos = { pos: [savedRespawnPos[0], savedRespawnPos[1], savedRespawnPos[2]] };
      } else if (
        !Array.isArray(savedRespawnPos) &&
        Array.isArray(savedRespawnPos.pos) &&
        savedRespawnPos.pos.length >= 3 &&
        Number.isFinite(savedRespawnPos.pos[0]) &&
        Number.isFinite(savedRespawnPos.pos[1]) &&
        Number.isFinite(savedRespawnPos.pos[2])
      ) {
        const bed = savedRespawnPos.bedPos;
        const validBed =
          Array.isArray(bed) &&
          bed.length >= 3 &&
          Number.isFinite(bed[0]) &&
          Number.isFinite(bed[1]) &&
          Number.isFinite(bed[2]);
        this.respawnPos = {
          pos: [savedRespawnPos.pos[0], savedRespawnPos.pos[1], savedRespawnPos.pos[2]],
          ...(validBed ? { bedPos: [bed[0], bed[1], bed[2]] } : {}),
        };
      }
    }

    if (!saved) {
      this.maxHealth = MAX_HEALTH;
      this.health = MAX_HEALTH;
      this.absorption = 0;
      this.foodLevel = MAX_FOOD;
      this.saturation = INITIAL_SATURATION;
      this.exhaustion = 0;
      this.air = MAX_AIR;
      this.fireTicks = 0;
      this.freezeTicks = 0;
      this.isDead = false;
      return;
    }

    this.maxHealth =
      Number.isFinite(saved.maxHealth) && (saved.maxHealth as number) > 0
        ? Math.min(40, saved.maxHealth as number)
        : MAX_HEALTH;
    this.health = Number.isFinite(saved.health)
      ? clamp(saved.health as number, 0, this.maxHealth)
      : this.maxHealth;
    this.absorption = Number.isFinite(saved.absorption)
      ? clamp(saved.absorption as number, 0, MAX_ABSORPTION)
      : 0;
    this.foodLevel = Number.isFinite(saved.foodLevel)
      ? clamp(Math.floor(saved.foodLevel as number), 0, MAX_FOOD)
      : MAX_FOOD;
    this.saturation = Number.isFinite(saved.saturation)
      ? clamp(saved.saturation as number, 0, this.foodLevel)
      : Math.min(this.foodLevel, INITIAL_SATURATION);
    this.exhaustion = Number.isFinite(saved.exhaustion)
      ? clamp(saved.exhaustion as number, 0, 40)
      : 0;
    this.air = Number.isFinite(saved.air)
      ? clamp(Math.floor(saved.air as number), 0, MAX_AIR)
      : MAX_AIR;
    this.fireTicks = Number.isFinite(saved.fireTicks)
      ? Math.max(0, Math.floor(saved.fireTicks as number))
      : 0;
    this.freezeTicks = Number.isFinite(saved.freezeTicks)
      ? clamp(Math.floor(saved.freezeTicks as number), 0, MAX_FREEZE_TICKS)
      : 0;

    this.isDead = this.health <= 0;
    if (this.isDead) {
      this.lastDeathMessage = '你死了';
    }
  }
}
