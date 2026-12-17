/**
 * Procedural Web Audio Synthesis Engine for WebCraft.
 *
 * Features:
 * - Lazy `AudioContext` initialization on first user gesture (100% graceful no-op in headless/Node).
 * - Authentic 25-semitone Note Block synthesis (F#3..F#5: `369.994 * 2^((pitch - 12) / 12)`)
 *   with distinct timbres selected from the block directly beneath the Note Block:
 *   Harp, Bass, Bass Drum, Snare, Hi-Hat/Click, Bell, and Chime (including Phase 3 Copper/Amethyst hooks).
 * - Crisp procedural Redstone & mechanical SFX: lever/button click, piston pneumatic extend/retract,
 *   redstone torch burnout hiss, and iron/oak door & trapdoor clanks.
 */

import { getNoteFrequency, type NoteInstrument } from './NoteInstruments';
import { playNoteInstrument } from './SoundEvents';
import { SoundSfx } from './SoundSfx';
import { SynthVoices } from './SynthVoices';

export * from './NoteInstruments';
export { NOTE_INSTRUMENTS } from './SoundEvents';

/** Browser AudioContext constructor resolution (including legacy WebKit prefix). */
type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Procedural Web Audio Synthesizer for Note Blocks and Redstone mechanical SFX.
 * Safe to instantiate and invoke in headless/Node environments (cleanly no-ops).
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly voices = new SynthVoices();
  private readonly sfx: SoundSfx;

  private volume = 0.65;
  private muted = false;
  private disposed = false;

  // Lightweight per-category timestamp throttle to prevent distortion from rapid clocks
  private readonly lastPlayMs = new Map<string, number>();

  constructor() {
    const host = this;
    this.sfx = new SoundSfx({
      get muted() {
        return host.muted;
      },
      get disposed() {
        return host.disposed;
      },
      get masterGain() {
        return host.masterGain;
      },
      get voices() {
        return host.voices;
      },
      getRunningContext: () => host.getRunningContext(),
      allowThrottle: (key, minIntervalMs) => host.allowThrottle(key, minIntervalMs),
      createNoiseSource: (ctx) => host.createNoiseSource(ctx),
      createLongNoiseSource: (ctx) => host.createLongNoiseSource(ctx),
    });
  }

  /** Lazily creates and/or resumes the AudioContext on a user gesture. */
  public unlock(): boolean {
    if (this.disposed) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Autoplay restriction before user interaction; silently ignore until next gesture
      });
    }
    return true;
  }

  public isAvailable(): boolean {
    return getAudioContextCtor() !== null;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.volume,
        this.ctx.currentTime,
        0.01,
      );
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.01);
    }
  }

  /**
   * Plays a procedural Note Block tone at `pitch` (0..24, F#3..F#5) using the given instrument.
   */
  public playNote(pitch: number, instrument: NoteInstrument = 'harp'): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle(`note:${instrument}:${pitch}`, 25)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const clampedPitch = Math.max(0, Math.min(24, Math.floor(pitch)));
    const freq = getNoteFrequency(clampedPitch);
    const now = ctx.currentTime;

    playNoteInstrument(this.voices, ctx, now, clampedPitch, freq, instrument);
  }

  public playClick(high: boolean = true): void {
    this.sfx.playClick(high);
  }

  public playPiston(extending: boolean): void {
    this.sfx.playPiston(extending);
  }

  public playTorchBurnout(): void {
    this.sfx.playTorchBurnout();
  }

  public playDoor(isIron: boolean, open: boolean): void {
    this.sfx.playDoor(isIron, open);
  }

  public playThunder(): void {
    this.sfx.playThunder();
  }

  public playWaxApply(): void {
    this.sfx.playWaxApply();
  }

  public playCopperScrape(wasWax: boolean): void {
    this.sfx.playCopperScrape(wasWax);
  }

  public playOxidationCleanse(): void {
    this.sfx.playOxidationCleanse();
  }

  public playSpyglass(open: boolean): void {
    this.sfx.playSpyglass(open);
  }

  public playAmethystChime(pitchOffset: number = 0): void {
    this.sfx.playAmethystChime(pitchOffset);
  }

  public playBerryPluck(): void {
    this.sfx.playBerryPluck();
  }

  public playDripstoneBreak(): void {
    this.sfx.playDripstoneBreak();
  }

  public playCandleIgnite(): void {
    this.sfx.playCandleIgnite();
  }

  public playCandleExtinguish(): void {
    this.sfx.playCandleExtinguish();
  }

  public playAxolotlChirp(): void {
    this.sfx.playAxolotlChirp();
  }

  public playSnowStep(): void {
    this.sfx.playSnowStep();
  }

  public playHurt(): void {
    this.sfx.playHurt();
  }

  public playDeath(): void {
    this.sfx.playDeath();
  }

  public playEat(): void {
    this.sfx.playEat();
  }

  public playBurp(): void {
    this.sfx.playBurp();
  }

  public playDrink(): void {
    this.sfx.playDrink();
  }

  public playItemPickup(): void {
    this.sfx.playItemPickup();
  }

  public playEffectApply(beneficial: boolean): void {
    this.sfx.playEffectApply(beneficial);
  }

  public playExplosion(): void {
    this.sfx.playExplosion();
  }

  public playFuse(): void {
    this.sfx.playFuse();
  }

  public playBowShoot(): void {
    this.sfx.playBowShoot();
  }

  public playArrowHit(): void {
    this.sfx.playArrowHit();
  }

  public playSplash(intensity: number = 1.0): void {
    this.sfx.playSplash(intensity);
  }

  public playFizz(): void {
    this.sfx.playFizz();
  }

  public playFireCrack(): void {
    this.sfx.playFireCrack();
  }

  public playAnvil(): void {
    this.sfx.playAnvil();
  }

  public playBrew(): void {
    this.sfx.playBrew();
  }

  public playChestOpen(): void {
    this.sfx.playChestOpen();
  }

  public playChestClose(): void {
    this.sfx.playChestClose();
  }

  public playDiscMelody(discIndex: number): void {
    this.sfx.playDiscMelody(discIndex);
  }

  /** Closes the underlying AudioContext and releases audio resources. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lastPlayMs.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
    }
    this.voices.reset();
  }

  private createNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
    return this.voices.createNoiseSource(ctx);
  }

  private createLongNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
    return this.voices.createLongNoiseSource(ctx);
  }

  // =========================================================================
  // AudioContext Helpers
  // =========================================================================

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-12, ctx.currentTime);
      compressor.knee.setValueAtTime(18, ctx.currentTime);
      compressor.ratio.setValueAtTime(6, ctx.currentTime);
      compressor.attack.setValueAtTime(0.004, ctx.currentTime);
      compressor.release.setValueAtTime(0.12, ctx.currentTime);

      const master = ctx.createGain();
      master.gain.setValueAtTime(this.muted ? 0 : this.volume, ctx.currentTime);
      master.connect(compressor);
      compressor.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = master;
      this.voices.attachOutput(master);
      return ctx;
    } catch {
      return null;
    }
  }

  private getRunningContext(): AudioContext | null {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  private allowThrottle(key: string, minIntervalMs: number): boolean {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prev = this.lastPlayMs.get(key);
    if (prev !== undefined && now - prev < minIntervalMs) {
      return false;
    }
    this.lastPlayMs.set(key, now);
    return true;
  }
}
