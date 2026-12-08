/**
 * Dynamic Weather & Lightning Attraction System for WebCraft (Phase 3).
 *
 * Responsibilities:
 * - Tracks `weather: 'clear' | 'thunderstorm'`, smooth visual `stormIntensity` (`0..1`)
 *   for sky/fog darkening, and an automatic weather cycle timer (`ticksUntilChange`).
 * - During `'thunderstorm'`, periodically triggers lightning strikes near the player
 *   (every 6–12 seconds = 120..240 game ticks) and supports manual strike triggers (`L` hotkey).
 * - **Lightning Rod Attraction (`findLightningTarget`)**:
 *   - Scans loaded chunks within `radius` (default `64` blocks) around the candidate strike
 *     center `(centerX, centerZ)` for the **highest `BlockId.LIGHTNING_ROD`** (breaking ties
 *     by shortest horizontal distance to strike center).
 *   - If found, redirects the lightning bolt squarely onto that rod!
 *   - Otherwise strikes the highest solid surface block at `(centerX, centerZ)`.
 * - Integrates cleanly with `CopperSystem.handleLightningStrike` (when attached) and emits
 *   `LightningStrikeEvent { pos, hitRod, cleansedCount }` for visual lightning bolts and
 *   thunder SFX.
 * - Supports full `getState()` / `setState()` serialization for IndexedDB persistence.
 */

import type {
  LightningStrikeEvent,
  Vec3,
  WeatherState,
  WeatherType,
} from '../../core/types';
import { BlockId, isSolid } from '../../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  subIndex,
  worldToChunkCoord,
  type Chunk,
} from '../../voxel/Chunk';
import type { CopperSystem } from './CopperSystem';

// =========================================================================
// Constants & Tuning
// =========================================================================

/** Default horizontal attraction radius of `LIGHTNING_ROD` blocks (in blocks). */
export const DEFAULT_LIGHTNING_ATTRACTION_RADIUS = 64;

/** Smooth `stormIntensity` transition speed per game tick (20 TPS -> ~4.0 seconds full fade). */
const STORM_INTENSITY_STEP_PER_TICK = 0.0125;

/** Clear weather duration range in game ticks (20 TPS -> 5 to 10 minutes). */
const MIN_CLEAR_DURATION_TICKS = 6000;
const MAX_CLEAR_DURATION_TICKS = 12000;

/** Thunderstorm duration range in game ticks (20 TPS -> 2 to 4 minutes). */
const MIN_STORM_DURATION_TICKS = 2400;
const MAX_STORM_DURATION_TICKS = 4800;

/** Interval between automatic lightning strikes during thunderstorms (6–12 seconds @ 20 TPS). */
const MIN_LIGHTNING_INTERVAL_TICKS = 120;
const MAX_LIGHTNING_INTERVAL_TICKS = 240;

/** Horizontal distance range from player for automatic thunderstorm lightning strikes. */
const MIN_AUTO_STRIKE_DIST = 8;
const MAX_AUTO_STRIKE_DIST = 40;

// =========================================================================
// Public Contracts & Interfaces
// =========================================================================

/**
 * Minimal voxel world interface required for lightning targeting.
 * Satisfied directly by `ChunkManager` and easily mockable in headless unit tests.
 */
export interface WeatherWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getChunk?(cx: number, cz: number): Chunk | undefined;
  getAllLoadedChunks?(): Chunk[];
}

/** Result returned by `findLightningTarget`. */
export interface LightningTargetResult {
  pos: Vec3;
  hitRod: boolean;
}

/** Event callbacks emitted by `WeatherSystem`. */
export interface WeatherEventCallbacks {
  /** Fired whenever a lightning bolt strikes (automatic storm strike or manual trigger). */
  onLightningStrike?: (event: LightningStrikeEvent) => void;
  /** Fired whenever weather transitions between `'clear'` and `'thunderstorm'`. */
  onWeatherChanged?: (weather: WeatherType) => void;
}

/** Configuration options for `WeatherSystem`. */
export interface WeatherSystemOptions {
  /** Initial weather state (default `'clear'`). */
  initialWeather?: WeatherType;
  /**
   * Optional `CopperSystem` reference. When provided, `triggerLightningStrike` automatically
   * invokes `copperSystem.handleLightningStrike(...)` and populates `event.cleansedCount`.
   * Leave unset if the caller invokes `copperSystem.handleLightningStrike` manually inside
   * `onLightningStrike` so strikes are never applied twice.
   */
  copperSystem?: CopperSystem;
  /** Lightning rod attraction search radius in blocks (default `64`). */
  lightningAttractionRadius?: number;
  /** Event callbacks for lightning bolts and weather transitions. */
  callbacks?: WeatherEventCallbacks;
}

// =========================================================================
// Pure Lightning Targeting & Rod Attraction Helper
// =========================================================================

/**
 * Resolves the exact 3D strike target for a lightning bolt centered at `(centerX, centerZ)`:
 *
 * 1. **Lightning Rod Attraction**:
 *    Searches all loaded chunks within horizontal Euclidean radius `radius` (default `64`)
 *    for the **highest `BlockId.LIGHTNING_ROD`** (`wy` maximized; ties broken by smallest
 *    horizontal squared distance `dx² + dz²`).
 *    Uses top-down SubChunk scanning with immediate early-exit once a SubChunk's ceiling lies
 *    strictly below the highest rod found so far.
 *
 * 2. **Fallback Surface Strike**:
 *    If no `LIGHTNING_ROD` exists within `radius`, descends column `(centerX, centerZ)` from
 *    `MAX_Y` down to `MIN_Y` and strikes the highest solid block (falling back to highest
 *    non-air block or `y = 0` in empty void columns).
 */
export function findLightningTarget(
  centerX: number,
  centerZ: number,
  world: WeatherWorldAccess,
  radius: number = DEFAULT_LIGHTNING_ATTRACTION_RADIUS,
): LightningTargetResult {
  const cx0 = Math.floor(centerX);
  const cz0 = Math.floor(centerZ);
  const r = Math.max(0, Math.floor(radius));
  const rSq = r * r;

  let bestRodPos: Vec3 | null = null;
  let bestRodY = MIN_Y - 1;
  let bestRodDistSq = Infinity;

  const scanChunkForRod = (chunk: Chunk): void => {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;

    // Quick AABB rejection of chunk against circle of radius `r` around `(cx0, cz0)`
    const nearX = Math.max(baseX, Math.min(cx0, baseX + CHUNK_SIZE - 1));
    const nearZ = Math.max(baseZ, Math.min(cz0, baseZ + CHUNK_SIZE - 1));
    const cdx = nearX - cx0;
    const cdz = nearZ - cz0;
    if (cdx * cdx + cdz * cdz > rSq) return;

    // Scan SubChunks strictly top-down so lower SubChunks are skipped once a higher rod is known
    for (let sy = SUBCHUNK_COUNT - 1; sy >= 0; sy--) {
      const subMaxY = MIN_Y + sy * SUBCHUNK_SIZE + (SUBCHUNK_SIZE - 1);
      if (subMaxY < bestRodY) break;

      const sub = chunk.subChunks[sy];
      if (sub === null || sub.nonEmptyCount === 0) continue;

      const blocks = sub.blocks;
      const baseY = MIN_Y + sy * SUBCHUNK_SIZE;

      for (let ly = SUBCHUNK_SIZE - 1; ly >= 0; ly--) {
        const wy = baseY + ly;
        if (wy < bestRodY) break;

        for (let lz = 0; lz < SUBCHUNK_SIZE; lz++) {
          const wz = baseZ + lz;
          const dz = wz - cz0;
          const dzSq = dz * dz;
          if (dzSq > rSq) continue;

          for (let lx = 0; lx < SUBCHUNK_SIZE; lx++) {
            if (blocks[subIndex(lx, ly, lz)] !== BlockId.LIGHTNING_ROD) continue;

            const wx = baseX + lx;
            const dx = wx - cx0;
            const distSq = dx * dx + dzSq;
            if (distSq > rSq) continue;

            if (wy > bestRodY || (wy === bestRodY && distSq < bestRodDistSq)) {
              bestRodY = wy;
              bestRodDistSq = distSq;
              bestRodPos = [wx, wy, wz];
            }
          }
        }
      }
    }
  };

  if (world.getChunk) {
    const minChunkX = worldToChunkCoord(cx0 - r);
    const maxChunkX = worldToChunkCoord(cx0 + r);
    const minChunkZ = worldToChunkCoord(cz0 - r);
    const maxChunkZ = worldToChunkCoord(cz0 + r);

    for (let cz = minChunkZ; cz <= maxChunkZ; cz++) {
      for (let cx = minChunkX; cx <= maxChunkX; cx++) {
        const chunk = world.getChunk(cx, cz);
        if (chunk) {
          scanChunkForRod(chunk);
        }
      }
    }
  } else if (world.getAllLoadedChunks) {
    const chunks = world.getAllLoadedChunks();
    for (let i = 0; i < chunks.length; i++) {
      scanChunkForRod(chunks[i]);
    }
  } else {
    // Fallback top-down scan for lightweight coordinate-map unit-test mocks without Chunk objects.
    // Stops immediately after finishing the highest Y plane containing at least one rod!
    for (let wy = MAX_Y; wy >= MIN_Y; wy--) {
      for (let dz = -r; dz <= r; dz++) {
        const dzSq = dz * dz;
        const maxDx = Math.floor(Math.sqrt(rSq - dzSq));
        const wz = cz0 + dz;
        for (let dx = -maxDx; dx <= maxDx; dx++) {
          const wx = cx0 + dx;
          if (world.getBlock(wx, wy, wz) !== BlockId.LIGHTNING_ROD) continue;
          const distSq = dx * dx + dzSq;
          if (wy > bestRodY || (wy === bestRodY && distSq < bestRodDistSq)) {
            bestRodY = wy;
            bestRodDistSq = distSq;
            bestRodPos = [wx, wy, wz];
          }
        }
      }
      if (bestRodPos !== null) break;
    }
  }

  if (bestRodPos !== null) {
    return { pos: bestRodPos, hitRod: true };
  }

  // No Lightning Rod within attraction radius: strike highest solid surface block at (cx0, cz0)
  let fallbackNonAirY: number | null = null;
  for (let wy = MAX_Y; wy >= MIN_Y; wy--) {
    const id = world.getBlock(cx0, wy, cz0);
    if (id === BlockId.AIR) continue;
    if (fallbackNonAirY === null) fallbackNonAirY = wy;
    if (isSolid(id)) {
      return { pos: [cx0, wy, cz0], hitRod: false };
    }
  }

  return { pos: [cx0, fallbackNonAirY ?? 0, cz0], hitRod: false };
}

function randomRangeInt(min: number, max: number, rng: () => number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

// =========================================================================
// WeatherSystem Class
// =========================================================================

/**
 * Simulates clear/thunderstorm weather cycles, smooth sky darkening (`stormIntensity`),
 * periodic thunderstorm lightning strikes, and Lightning Rod attraction.
 */
export class WeatherSystem {
  private weather: WeatherType;
  private stormIntensity: number;
  private ticksUntilChange: number;
  private ticksUntilNextLightning: number;
  private readonly lightningAttractionRadius: number;

  private copperSystem?: CopperSystem;
  private callbacks: WeatherEventCallbacks;
  private lastStrike: LightningStrikeEvent | null = null;

  constructor(options: WeatherSystemOptions = {}) {
    this.weather = options.initialWeather === 'thunderstorm' ? 'thunderstorm' : 'clear';
    this.stormIntensity = this.weather === 'thunderstorm' ? 1 : 0;
    this.ticksUntilChange = this.rollWeatherDuration(this.weather, Math.random);
    this.ticksUntilNextLightning = randomRangeInt(
      MIN_LIGHTNING_INTERVAL_TICKS,
      MAX_LIGHTNING_INTERVAL_TICKS,
      Math.random,
    );
    this.lightningAttractionRadius =
      options.lightningAttractionRadius ?? DEFAULT_LIGHTNING_ATTRACTION_RADIUS;
    this.copperSystem = options.copperSystem;
    this.callbacks = options.callbacks ?? {};
  }

  public setCallbacks(callbacks: WeatherEventCallbacks): void {
    this.callbacks = callbacks;
  }

  public setCopperSystem(copperSystem?: CopperSystem): void {
    this.copperSystem = copperSystem;
  }

  public getWeather(): WeatherType {
    return this.weather;
  }

  public getStormIntensity(): number {
    return this.stormIntensity;
  }

  public getTicksUntilChange(): number {
    return this.ticksUntilChange;
  }

  public getLastStrike(): LightningStrikeEvent | null {
    return this.lastStrike;
  }

  /**
   * Switches active weather state (`'clear'` or `'thunderstorm'`).
   * Pass `immediate = true` (e.g. when restoring a save) to snap `stormIntensity` immediately
   * rather than smoothly fading over ~4 seconds.
   */
  public setWeather(
    weather: WeatherType,
    immediate: boolean = false,
    rng: () => number = Math.random,
  ): void {
    const normalized: WeatherType = weather === 'thunderstorm' ? 'thunderstorm' : 'clear';
    const changed = normalized !== this.weather;
    this.weather = normalized;
    this.ticksUntilChange = this.rollWeatherDuration(normalized, rng);

    if (normalized === 'thunderstorm') {
      this.ticksUntilNextLightning = randomRangeInt(
        MIN_LIGHTNING_INTERVAL_TICKS,
        MAX_LIGHTNING_INTERVAL_TICKS,
        rng,
      );
    }

    if (immediate) {
      this.stormIntensity = normalized === 'thunderstorm' ? 1 : 0;
    }

    if (changed) {
      this.callbacks.onWeatherChanged?.(normalized);
    }
  }

  /** Toggles between `'clear'` and `'thunderstorm'` and returns the new weather state. */
  public toggleWeather(): WeatherType {
    const next: WeatherType = this.weather === 'thunderstorm' ? 'clear' : 'thunderstorm';
    this.setWeather(next, false);
    return next;
  }

  /** Returns a serializable snapshot for IndexedDB persistence & F3 DebugOverlay. */
  public getState(): WeatherState {
    return {
      weather: this.weather,
      stormIntensity: this.stormIntensity,
      ticksUntilChange: this.ticksUntilChange,
    };
  }

  /** Restores weather state from IndexedDB save metadata or debug controls. */
  public setState(state: Partial<WeatherState>): void {
    if (state.weather !== undefined) {
      const normalized: WeatherType =
        state.weather === 'thunderstorm' ? 'thunderstorm' : 'clear';
      const changed = normalized !== this.weather;
      this.weather = normalized;
      if (state.stormIntensity === undefined) {
        this.stormIntensity = normalized === 'thunderstorm' ? 1 : 0;
      }
      if (changed) {
        this.callbacks.onWeatherChanged?.(normalized);
      }
    }
    if (state.stormIntensity !== undefined && Number.isFinite(state.stormIntensity)) {
      this.stormIntensity = Math.max(0, Math.min(1, state.stormIntensity));
    }
    if (state.ticksUntilChange !== undefined && Number.isFinite(state.ticksUntilChange)) {
      this.ticksUntilChange = Math.max(1, Math.floor(state.ticksUntilChange));
    } else if (state.weather !== undefined) {
      this.ticksUntilChange = this.rollWeatherDuration(this.weather, Math.random);
    }
  }

  /** Resets weather to clear skies for a brand new world. */
  public reset(): void {
    this.weather = 'clear';
    this.stormIntensity = 0;
    this.ticksUntilChange = this.rollWeatherDuration('clear', Math.random);
    this.ticksUntilNextLightning = randomRangeInt(
      MIN_LIGHTNING_INTERVAL_TICKS,
      MAX_LIGHTNING_INTERVAL_TICKS,
      Math.random,
    );
    this.lastStrike = null;
  }

  // =========================================================================
  // 20 TPS Simulation Tick & Lightning Triggering
  // =========================================================================

  /**
   * Advances weather simulation by one 20 TPS game tick:
   * - Smoothly interpolates `stormIntensity` toward `1.0` (thunderstorm) or `0.0` (clear).
   * - Counts down automatic weather transitions (`ticksUntilChange`).
   * - During `'thunderstorm'`, fires periodic lightning strikes near `playerPos` every 6–12s.
   *
   * Returns a `LightningStrikeEvent` if lightning struck on this tick, otherwise `null`.
   */
  public tick(
    currentTick: number,
    playerPos?: Vec3,
    world?: WeatherWorldAccess,
    rng: () => number = Math.random,
  ): LightningStrikeEvent | null {
    // 1. Smooth atmospheric transition
    const targetIntensity = this.weather === 'thunderstorm' ? 1 : 0;
    if (this.stormIntensity < targetIntensity) {
      this.stormIntensity = Math.min(1, this.stormIntensity + STORM_INTENSITY_STEP_PER_TICK);
    } else if (this.stormIntensity > targetIntensity) {
      this.stormIntensity = Math.max(0, this.stormIntensity - STORM_INTENSITY_STEP_PER_TICK);
    }

    // 2. Automatic weather cycle timer
    this.ticksUntilChange--;
    if (this.ticksUntilChange <= 0) {
      const nextWeather: WeatherType =
        this.weather === 'thunderstorm' ? 'clear' : 'thunderstorm';
      this.setWeather(nextWeather, false, rng);
    }

    // 3. Periodic thunderstorm lightning strikes near the player
    if (this.weather === 'thunderstorm' && playerPos && world) {
      this.ticksUntilNextLightning--;
      if (this.ticksUntilNextLightning <= 0) {
        this.ticksUntilNextLightning = randomRangeInt(
          MIN_LIGHTNING_INTERVAL_TICKS,
          MAX_LIGHTNING_INTERVAL_TICKS,
          rng,
        );
        const angle = rng() * Math.PI * 2;
        const dist =
          MIN_AUTO_STRIKE_DIST + rng() * (MAX_AUTO_STRIKE_DIST - MIN_AUTO_STRIKE_DIST);
        const origin: Vec3 = [
          Math.floor(playerPos[0] + Math.cos(angle) * dist),
          Math.floor(playerPos[1]),
          Math.floor(playerPos[2] + Math.sin(angle) * dist),
        ];
        return this.triggerLightningStrike(origin, world, currentTick, undefined, rng);
      }
    }

    return null;
  }

  /**
   * Resolves a lightning strike near `originPos` (used both by automatic thunderstorm strikes
   * and manual `L` hotkey / QA triggers).
   *
   * Automatically redirects to the highest `LIGHTNING_ROD` within `radius` (default 64 blocks).
   * If a `CopperSystem` was attached, energizes the rod (if hit) and performs de-oxidation walks,
   * reporting exact `cleansedCount` in the emitted `LightningStrikeEvent`.
   */
  public triggerLightningStrike(
    originPos: Vec3,
    world: WeatherWorldAccess,
    currentTick?: number,
    radius: number = this.lightningAttractionRadius,
    rng: () => number = Math.random,
  ): LightningStrikeEvent {
    const target = findLightningTarget(originPos[0], originPos[2], world, radius);
    let cleansedCount = 0;

    if (this.copperSystem) {
      const result = this.copperSystem.handleLightningStrike(
        target.pos[0],
        target.pos[1],
        target.pos[2],
        currentTick,
        rng,
      );
      cleansedCount = result.cleansedCount;
    }

    const event: LightningStrikeEvent = {
      pos: target.pos,
      hitRod: target.hitRod,
      cleansedCount,
    };

    this.lastStrike = event;
    this.callbacks.onLightningStrike?.(event);
    return event;
  }

  private rollWeatherDuration(weather: WeatherType, rng: () => number): number {
    return weather === 'thunderstorm'
      ? randomRangeInt(MIN_STORM_DURATION_TICKS, MAX_STORM_DURATION_TICKS, rng)
      : randomRangeInt(MIN_CLEAR_DURATION_TICKS, MAX_CLEAR_DURATION_TICKS, rng);
  }
}
