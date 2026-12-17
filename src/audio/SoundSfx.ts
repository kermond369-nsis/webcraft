/** Sound-effect synthesis voices. Public event mapping and context lifecycle stay in SoundEngine. */
import type { SynthVoices } from './SynthVoices';

export interface SoundSfxHost {
  readonly muted: boolean;
  readonly disposed: boolean;
  readonly masterGain: GainNode | null;
  readonly voices: SynthVoices;
  getRunningContext(): AudioContext | null;
  allowThrottle(key: string, minIntervalMs: number): boolean;
  createNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null;
  createLongNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null;
}

export class SoundSfx {
  constructor(private readonly host: SoundSfxHost) {}

  public playClick(high: boolean = true): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('click', 25)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // Short resonant wood/brass tap
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const f0 = high ? 680 : 480;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.45, now + 0.032);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);

    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.042);

    // Crisp transient tick from filtered noise
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(high ? 2400 : 1700, now);
      filter.Q.setValueAtTime(2.5, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.14, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.026);
    }
  }

  /**
   * Mechanical pneumatic thump & brass gear slide for Pistons and Sticky Pistons.
   */
  public playPiston(extending: boolean): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('piston', 35)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // Pneumatic body thump
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(extending ? 128 : 92, now);
    osc.frequency.exponentialRampToValueAtTime(extending ? 58 : 44, now + 0.12);

    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.32, now + 0.008);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.135);

    osc.connect(oscGain);
    oscGain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);

    // Filtered brass-gear sliding air burst
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(extending ? 950 : 480, now);
      filter.frequency.exponentialRampToValueAtTime(extending ? 380 : 920, now + 0.11);
      filter.Q.setValueAtTime(1.8, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.18, now + 0.015);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.125);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.13);
    }
  }

  /**
   * Sizzling steam hiss emitted when a Redstone Torch triggers burnout protection.
   */
  public playTorchBurnout(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('burnout', 80)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (!noise) return;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2100, now);
    hp.frequency.exponentialRampToValueAtTime(3400, now + 0.24);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.host.masterGain);
    noise.start(now);
    noise.stop(now + 0.28);
  }

  /**
   * Metallic latch clank (iron door / iron trapdoor) or warm hollow wood latch (oak door).
   */
  public playDoor(isIron: boolean, open: boolean): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('door', 35)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    if (isIron) {
      // Metallic dual-harmonic clank
      const base = open ? 340 : 275;
      const ratios = [1, 1.58, 2.32];
      for (let i = 0; i < ratios.length; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = i === 0 ? 'square' : 'triangle';
        osc.frequency.setValueAtTime(base * ratios[i], now);
        osc.frequency.exponentialRampToValueAtTime(base * ratios[i] * 0.88, now + 0.09);

        const amp = 0.12 / (i + 1);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(amp, now + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

        osc.connect(gain);
        gain.connect(this.host.masterGain);
        osc.start(now);
        osc.stop(now + 0.1);
      }
    } else {
      // Warm hollow oak wood swing & latch knock
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(open ? 210 : 165, now);
      osc.frequency.exponentialRampToValueAtTime(open ? 140 : 105, now + 0.085);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.26, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(now);
      osc.stop(now + 0.1);
    }

    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(isIron ? 1900 : 750, now);
      bp.Q.setValueAtTime(isIron ? 3.2 : 1.4, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.14, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.06);
    }
  }

  /**
   * Dramatic lightning crack followed by a deep low-pass filtered rolling thunder rumble (~1.6s).
   */
  public playThunder(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('thunder', 180)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Sharp overhead lightning discharge crack (high-energy transient snap)
    const crackNoise = this.host.createNoiseSource(ctx);
    if (crackNoise) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(2800, now);
      hp.frequency.exponentialRampToValueAtTime(620, now + 0.14);
      hp.Q.setValueAtTime(0.8, now);

      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(0.001, now);
      cGain.gain.linearRampToValueAtTime(0.55, now + 0.004);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

      crackNoise.connect(hp);
      hp.connect(cGain);
      cGain.connect(this.host.masterGain);
      crackNoise.start(now);
      crackNoise.stop(now + 0.21);
    }

    // 2. Deep rolling atmospheric thunder rumble (~1.6s)
    const rumbleNoise = this.host.createLongNoiseSource(ctx);
    if (rumbleNoise) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(420, now);
      lp.frequency.exponentialRampToValueAtTime(140, now + 0.45);
      lp.frequency.linearRampToValueAtTime(210, now + 0.72);
      lp.frequency.exponentialRampToValueAtTime(52, now + 1.62);

      const rGain = ctx.createGain();
      rGain.gain.setValueAtTime(0.001, now);
      rGain.gain.linearRampToValueAtTime(0.42, now + 0.03);
      rGain.gain.linearRampToValueAtTime(0.32, now + 0.38);
      rGain.gain.linearRampToValueAtTime(0.4, now + 0.58);
      rGain.gain.exponentialRampToValueAtTime(0.001, now + 1.65);

      rumbleNoise.connect(lp);
      lp.connect(rGain);
      rGain.connect(this.host.masterGain);
      rumbleNoise.start(now);
      rumbleNoise.stop(now + 1.68);
    }

    // 3. Sub-bass pressure shockwave
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(72, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + 0.75);

    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.34, now + 0.015);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

    sub.connect(subGain);
    subGain.connect(this.host.masterGain);
    sub.start(now);
    sub.stop(now + 0.88);
  }

  /**
   * Soft warm organic honeycomb coating chime when waxing a Copper block.
   */
  public playWaxApply(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('wax', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.032;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      osc.frequency.exponentialRampToValueAtTime(notes[i] * 1.03, start + 0.14);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.14 / (i * 0.35 + 1), start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.19);

      osc.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(start);
      osc.stop(start + 0.21);
    }

    // Subtle soft wax brush whisper
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'bandpass';
      lp.frequency.setValueAtTime(1150, now);
      lp.Q.setValueAtTime(1.5, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.08, now + 0.02);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

      noise.connect(lp);
      lp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.14);
    }
  }

  /**
   * Crisp Copper Axe scrape sound: wax-peel zip when stripping wax, or metallic patina chisel scrape.
   */
  public playCopperScrape(wasWax: boolean): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('scrape', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      if (wasWax) {
        bp.frequency.setValueAtTime(1050, now);
        bp.frequency.exponentialRampToValueAtTime(2400, now + 0.11);
        bp.Q.setValueAtTime(2.2, now);
      } else {
        bp.frequency.setValueAtTime(1900, now);
        bp.frequency.exponentialRampToValueAtTime(4300, now + 0.13);
        bp.Q.setValueAtTime(4.0, now);
      }

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(wasWax ? 0.18 : 0.22, now + 0.008);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.145);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.16);
    }

    if (wasWax) {
      // Soft tactile amber pop
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.08);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.16, now + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(g);
      g.connect(this.host.masterGain);
      osc.start(now);
      osc.stop(now + 0.1);
    } else {
      // Metallic bronze chisel harmonic ping
      const partials = [880, 1420];
      for (let i = 0; i < partials.length; i++) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(partials[i], now + 0.01);
        osc.frequency.exponentialRampToValueAtTime(partials[i] * 1.12, now + 0.13);
        g.gain.setValueAtTime(0.001, now + 0.01);
        g.gain.linearRampToValueAtTime(0.11 / (i + 1), now + 0.018);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
        osc.connect(g);
        g.connect(this.host.masterGain);
        osc.start(now + 0.01);
        osc.stop(now + 0.18);
      }
    }
  }

  /**
   * Bright ascending electric-bronze shimmer chord when lightning cleanses copper oxidation.
   */
  public playOxidationCleanse(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('cleanse', 80)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const chord = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < chord.length; i++) {
      const start = now + i * 0.038;
      const osc = ctx.createOscillator();
      const overtone = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(chord[i], start);
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(chord[i] * 2.01, start);

      const ovGain = ctx.createGain();
      ovGain.gain.setValueAtTime(0.25, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.15, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.52);

      osc.connect(gain);
      overtone.connect(ovGain);
      ovGain.connect(gain);
      gain.connect(this.host.masterGain);

      osc.start(start);
      overtone.start(start);
      osc.stop(start + 0.55);
      overtone.stop(start + 0.55);
    }
  }

  /**
   * Tactile brass telescopic Spyglass click (ascending when opening zoom, descending when closing).
   */
  public playSpyglass(open: boolean): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('spyglass', 50)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // Two-stage telescopic brass barrel slide & lock detent
    const fStart = open ? 520 : 840;
    const fEnd = open ? 890 : 440;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(fStart, now);
    osc.frequency.exponentialRampToValueAtTime(fEnd, now + 0.068);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.09);

    // Crisp metallic lens stop ping
    const pingStart = now + 0.048;
    const ping = ctx.createOscillator();
    const pGain = ctx.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(open ? 1480 : 960, pingStart);
    pGain.gain.setValueAtTime(0.001, pingStart);
    pGain.gain.linearRampToValueAtTime(0.12, pingStart + 0.004);
    pGain.gain.exponentialRampToValueAtTime(0.001, pingStart + 0.065);
    ping.connect(pGain);
    pGain.connect(this.host.masterGain);
    ping.start(pingStart);
    ping.stop(pingStart + 0.07);
  }

  // =========================================================================
  // Phase 4: 1.17 Caves & Cliffs Procedural SFX
  // =========================================================================

  /**
   * Shimmering resonant harmonic crystal chime for Amethyst bud growth, steps, and placement.
   * `pitchOffset` shifts pitch in semitones (default `0`, centered around crystalline C6).
   */
  public playAmethystChime(pitchOffset: number = 0): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('amethyst_chime', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const clampedOffset = Math.max(-12, Math.min(18, pitchOffset));
    const baseFreq = 1046.5 * Math.pow(2, clampedOffset / 12);
    this.host.voices.synthAmethystChime(ctx, now, baseFreq);
  }

  /**
   * Soft organic juicy berry snap + gentle marimba pop when harvesting Glow Berries.
   */
  public playBerryPluck(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('berry_pluck', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Elastic stem pluck pop (rapid upward pitch bend)
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.055);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.11);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.125);

    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);

    // 2. Subtle sweet harmonic glow sparkle
    const spark = ctx.createOscillator();
    const sGain = ctx.createGain();
    spark.type = 'triangle';
    spark.frequency.setValueAtTime(1318.5, now + 0.025);
    sGain.gain.setValueAtTime(0.001, now + 0.025);
    sGain.gain.linearRampToValueAtTime(0.11, now + 0.036);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    spark.connect(sGain);
    sGain.connect(this.host.masterGain);
    spark.start(now + 0.025);
    spark.stop(now + 0.19);
  }

  /**
   * Crisp karst-limestone fracture crack followed by staggered hollow dripstone clatter.
   */
  public playDripstoneBreak(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('dripstone_break', 60)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Sharp mineral snap burst
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1650, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + 0.16);
      bp.Q.setValueAtTime(1.6, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.32, now + 0.005);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.19);
    }

    // 2. Three staggered hollow calcite/travertine shard pings
    const clatter: Array<[number, number, number]> = [
      [0.0, 420, 0.2],
      [0.045, 590, 0.15],
      [0.098, 340, 0.13],
    ];
    for (const [delay, freq, amp] of clatter) {
      const t0 = now + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.62, t0 + 0.085);

      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.095);

      osc.connect(g);
      g.connect(this.host.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.1);
    }
  }

  /**
   * Flint-and-steel metallic spark click followed by a warm candle-wick ignition whoosh.
   */
  public playCandleIgnite(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('candle_ignite', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Crisp metallic flint strike click
    const strike = ctx.createOscillator();
    const stGain = ctx.createGain();
    strike.type = 'square';
    strike.frequency.setValueAtTime(2450, now);
    strike.frequency.exponentialRampToValueAtTime(1180, now + 0.024);
    stGain.gain.setValueAtTime(0.001, now);
    stGain.gain.linearRampToValueAtTime(0.11, now + 0.002);
    stGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    strike.connect(stGain);
    stGain.connect(this.host.masterGain);
    strike.start(now);
    strike.stop(now + 0.032);

    // 2. Soft warm wick flame catch whoosh
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(720, now + 0.012);
      bp.frequency.exponentialRampToValueAtTime(2100, now + 0.12);
      bp.Q.setValueAtTime(1.1, now + 0.012);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now + 0.012);
      nGain.gain.linearRampToValueAtTime(0.22, now + 0.032);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now + 0.012);
      noise.stop(now + 0.19);
    }
  }

  /**
   * Gentle airy puff and brief warm wick sizzle when extinguishing a Candle.
   */
  public playCandleExtinguish(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('candle_extinguish', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (!noise) return;

    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2400, now);
    hp.frequency.exponentialRampToValueAtTime(950, now + 0.17);
    hp.Q.setValueAtTime(1.5, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.host.masterGain);
    noise.start(now);
    noise.stop(now + 0.2);
  }

  /**
   * Playful two-syllable aquatic chirp & water bubble bloop for Axolotl interaction/spawning.
   */
  public playAxolotlChirp(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('axolotl_chirp', 75)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Charming rising aquatic squeak-trill
    const chirp = ctx.createOscillator();
    const cGain = ctx.createGain();
    chirp.type = 'sine';
    chirp.frequency.setValueAtTime(760, now);
    chirp.frequency.exponentialRampToValueAtTime(1280, now + 0.065);
    chirp.frequency.exponentialRampToValueAtTime(1040, now + 0.115);

    cGain.gain.setValueAtTime(0.001, now);
    cGain.gain.linearRampToValueAtTime(0.2, now + 0.012);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    chirp.connect(cGain);
    cGain.connect(this.host.masterGain);
    chirp.start(now);
    chirp.stop(now + 0.14);

    // 2. Second playful high bubble bloop
    const t2 = now + 0.085;
    const bloop = ctx.createOscillator();
    const bGain = ctx.createGain();
    bloop.type = 'triangle';
    bloop.frequency.setValueAtTime(940, t2);
    bloop.frequency.exponentialRampToValueAtTime(1520, t2 + 0.07);

    bGain.gain.setValueAtTime(0.001, t2);
    bGain.gain.linearRampToValueAtTime(0.14, t2 + 0.01);
    bGain.gain.exponentialRampToValueAtTime(0.001, t2 + 0.09);

    bloop.connect(bGain);
    bGain.connect(this.host.masterGain);
    bloop.start(t2);
    bloop.stop(t2 + 0.1);
  }

  /**
   * Soft muffled granular crunch when stepping through Snow or Powder Snow.
   */
  public playSnowStep(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('snow_step', 160)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (!noise) return;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1350, now);
    filter.frequency.exponentialRampToValueAtTime(780, now + 0.095);
    filter.Q.setValueAtTime(0.95, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.host.masterGain);
    noise.start(now);
    noise.stop(now + 0.125);
  }

  // =========================================================================
  // Survival, Item, Status Effect, Combat & Workstation Procedural SFX
  // =========================================================================

  /** Punchy organic damage thud & impact snap when the player takes damage. */
  public playHurt(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('hurt', 80)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const jitter = 0.92 + Math.random() * 0.16;

    // 1. Low-mid body impact thump
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(195 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(72 * jitter, now + 0.13);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(640, now);
    lp.frequency.exponentialRampToValueAtTime(180, now + 0.13);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.36, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);

    // 2. Crisp hit transient smack
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1150 * jitter, now);
      bp.Q.setValueAtTime(1.2, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.28, now + 0.004);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.095);
    }
  }

  /** Dramatic low descending impact & ominous resonant fade on player death. */
  public playDeath(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('death', 250)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Heavy descending impact groan
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.55);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(95, now + 0.55);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.38, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.65);

    // 2. Sub-bass body collapse thud
    const sub = ctx.createOscillator();
    const sGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, now);
    sub.frequency.exponentialRampToValueAtTime(30, now + 0.38);
    sGain.gain.setValueAtTime(0.001, now);
    sGain.gain.linearRampToValueAtTime(0.36, now + 0.01);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    sub.connect(sGain);
    sGain.connect(this.host.masterGain);
    sub.start(now);
    sub.stop(now + 0.46);
  }

  /** Crisp rhythmic bite crunch played periodically while eating food. */
  public playEat(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('eat', 100)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const pitchJitter = 0.85 + Math.random() * 0.3;

    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1450 * pitchJitter, now);
      bp.frequency.exponentialRampToValueAtTime(680 * pitchJitter, now + 0.075);
      bp.Q.setValueAtTime(1.5, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.24, now + 0.006);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.095);
    }

    const pop = ctx.createOscillator();
    const pGain = ctx.createGain();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(280 * pitchJitter, now);
    pop.frequency.exponentialRampToValueAtTime(140 * pitchJitter, now + 0.05);
    pGain.gain.setValueAtTime(0.001, now);
    pGain.gain.linearRampToValueAtTime(0.14, now + 0.005);
    pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    pop.connect(pGain);
    pGain.connect(this.host.masterGain);
    pop.start(now);
    pop.stop(now + 0.065);
  }

  /** Classic brief resonant burp played upon finishing eating a food item. */
  public playBurp(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('burp', 180)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const formant = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(118, now);
    osc.frequency.exponentialRampToValueAtTime(84, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.23);

    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(460, now);
    formant.frequency.exponentialRampToValueAtTime(290, now + 0.22);
    formant.Q.setValueAtTime(3.2, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.025);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    osc.connect(formant);
    formant.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.27);
  }

  /** Smooth liquid gulp/glug played while drinking potions or Milk Bucket. */
  public playDrink(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('drink', 110)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const jitter = 0.9 + Math.random() * 0.2;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(260 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(540 * jitter, now + 0.055);
    osc.frequency.exponentialRampToValueAtTime(320 * jitter, now + 0.11);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.2, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /** Iconic bright ascending pop when collecting a dropped ItemEntity into inventory. */
  public playItemPickup(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('item_pickup', 35)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const pitch = 0.88 + Math.random() * 0.26;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(1480 * pitch, now + 0.055);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  /** Shimmering ascending chord for beneficial buffs or dark descending pulse for debuffs. */
  public playEffectApply(beneficial: boolean): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle(`effect:${beneficial ? 'good' : 'bad'}`, 90)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const notes = beneficial ? [523.25, 659.25, 783.99, 1046.5] : [311.13, 277.18, 220.0];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.042;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = beneficial ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(notes[i], start);
      if (!beneficial) {
        osc.frequency.exponentialRampToValueAtTime(notes[i] * 0.9, start + 0.18);
      }

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(beneficial ? 0.15 : 0.18, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + (beneficial ? 0.34 : 0.22));

      osc.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(start);
      osc.stop(start + (beneficial ? 0.36 : 0.24));
    }
  }

  /** Massive cinematic TNT explosion with sub-bass pressure wave and broadband debris rumble. */
  public playExplosion(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('explosion', 120)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Sub-bass shockwave punch
    const sub = ctx.createOscillator();
    const sGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(115, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + 0.65);

    sGain.gain.setValueAtTime(0.001, now);
    sGain.gain.linearRampToValueAtTime(0.52, now + 0.008);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.78);

    sub.connect(sGain);
    sGain.connect(this.host.masterGain);
    sub.start(now);
    sub.stop(now + 0.8);

    // 2. Sharp initial blast crack
    const crack = this.host.createNoiseSource(ctx);
    if (crack) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1600, now);
      bp.frequency.exponentialRampToValueAtTime(340, now + 0.18);
      bp.Q.setValueAtTime(0.7, now);

      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(0.001, now);
      cGain.gain.linearRampToValueAtTime(0.48, now + 0.004);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

      crack.connect(bp);
      bp.connect(cGain);
      cGain.connect(this.host.masterGain);
      crack.start(now);
      crack.stop(now + 0.24);
    }

    // 3. Long deep lowpass explosion rumble
    const rumble = this.host.createLongNoiseSource(ctx);
    if (rumble) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(560, now);
      lp.frequency.exponentialRampToValueAtTime(75, now + 1.25);

      const rGain = ctx.createGain();
      rGain.gain.setValueAtTime(0.001, now);
      rGain.gain.linearRampToValueAtTime(0.46, now + 0.02);
      rGain.gain.exponentialRampToValueAtTime(0.001, now + 1.32);

      rumble.connect(lp);
      lp.connect(rGain);
      rGain.connect(this.host.masterGain);
      rumble.start(now);
      rumble.stop(now + 1.36);
    }
  }

  /** Sizzling gunpowder TNT fuse hiss. */
  public playFuse(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('fuse', 120)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (!noise) return;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2800, now);
    hp.frequency.linearRampToValueAtTime(4200, now + 0.42);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.host.masterGain);
    noise.start(now);
    noise.stop(now + 0.47);
  }

  /** Elastic bowstring release twang + aerodynamic arrow whoosh. */
  public playBowShoot(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('bow_shoot', 70)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    // 1. Bowstring elastic twang
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(145, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    // 2. Aerodynamic arrow zip
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2600, now);
      bp.frequency.exponentialRampToValueAtTime(850, now + 0.16);
      bp.Q.setValueAtTime(1.6, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.2, now + 0.01);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.19);
    }
  }

  /** Woody arrow impact thud + crisp metallic target-hit ping. */
  public playArrowHit(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('arrow_hit', 45)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;

    const thud = ctx.createOscillator();
    const tGain = ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(240, now);
    thud.frequency.exponentialRampToValueAtTime(95, now + 0.075);
    tGain.gain.setValueAtTime(0.001, now);
    tGain.gain.linearRampToValueAtTime(0.26, now + 0.004);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    thud.connect(tGain);
    tGain.connect(this.host.masterGain);
    thud.start(now);
    thud.stop(now + 0.09);

    const ding = ctx.createOscillator();
    const dGain = ctx.createGain();
    ding.type = 'sine';
    ding.frequency.setValueAtTime(1318.5, now + 0.01);
    dGain.gain.setValueAtTime(0.001, now + 0.01);
    dGain.gain.linearRampToValueAtTime(0.14, now + 0.018);
    dGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    ding.connect(dGain);
    dGain.connect(this.host.masterGain);
    ding.start(now + 0.01);
    ding.stop(now + 0.18);
  }

  /** Water entry splash scaled by `intensity` (`0.2..2.0`, default `1.0`). */
  public playSplash(intensity: number = 1.0): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('splash', 90)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const scale = Math.max(0.2, Math.min(2.0, Number.isFinite(intensity) ? intensity : 1.0));

    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(900 + scale * 450, now);
      bp.frequency.exponentialRampToValueAtTime(340, now + 0.28);
      bp.Q.setValueAtTime(0.85, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(Math.min(0.38, 0.22 * scale), now + 0.015);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.34);
    }

    // Playful secondary water droplets
    const drops = [0.05, 0.12];
    for (let i = 0; i < drops.length; i++) {
      const t0 = now + drops[i];
      const bloop = ctx.createOscillator();
      const bGain = ctx.createGain();
      bloop.type = 'sine';
      bloop.frequency.setValueAtTime(420 + i * 180, t0);
      bloop.frequency.exponentialRampToValueAtTime(860 + i * 240, t0 + 0.045);
      bGain.gain.setValueAtTime(0.001, t0);
      bGain.gain.linearRampToValueAtTime(0.09 * Math.min(1.2, scale), t0 + 0.006);
      bGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.055);
      bloop.connect(bGain);
      bGain.connect(this.host.masterGain);
      bloop.start(t0);
      bloop.stop(t0 + 0.06);
    }
  }

  /** Hot steam hiss for Lava + Water cooling, fire extinguishing, or Sponge drying. */
  public playFizz(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('fizz', 75)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (!noise) return;

    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(3400, now);
    hp.frequency.exponentialRampToValueAtTime(1400, now + 0.32);
    hp.Q.setValueAtTime(1.1, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.host.masterGain);
    noise.start(now);
    noise.stop(now + 0.36);
  }

  /** Warm hearth fire/campfire crackle pop. */
  public playFireCrack(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('fire_crack', 120)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.host.createNoiseSource(ctx);
    if (noise) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1800 + Math.random() * 1400, now);
      bp.Q.setValueAtTime(3.0, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.18, now + 0.004);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.host.masterGain);
      noise.start(now);
      noise.stop(now + 0.055);
    }

    const low = ctx.createOscillator();
    const lGain = ctx.createGain();
    low.type = 'sine';
    low.frequency.setValueAtTime(115, now);
    low.frequency.exponentialRampToValueAtTime(62, now + 0.14);
    lGain.gain.setValueAtTime(0.001, now);
    lGain.gain.linearRampToValueAtTime(0.09, now + 0.02);
    lGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    low.connect(lGain);
    lGain.connect(this.host.masterGain);
    low.start(now);
    low.stop(now + 0.16);
  }

  /** Heavy ringing blacksmith cast-iron Anvil clang. */
  public playAnvil(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('anvil', 120)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const base = 520;
    const partials: Array<[number, number, number]> = [
      [1.0, 0.24, 0.68],
      [1.47, 0.16, 0.52],
      [2.11, 0.12, 0.36],
      [3.18, 0.08, 0.24],
    ];

    for (const [ratio, amp, dur] of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = ratio < 1.5 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(base * ratio, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  /** Percolating alchemy bubble glugs + bright crystalline potion-brew chime. */
  public playBrew(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('brew', 140)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const bubbles = [0.0, 0.08, 0.16, 0.25];
    for (let i = 0; i < bubbles.length; i++) {
      const t0 = now + bubbles[i];
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const f0 = 320 + i * 75;
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.9, t0 + 0.065);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.15, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.08);
      osc.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.09);
    }

    // Completion glass shimmer
    const chime = ctx.createOscillator();
    const cGain = ctx.createGain();
    chime.type = 'triangle';
    chime.frequency.setValueAtTime(1174.66, now + 0.28);
    cGain.gain.setValueAtTime(0.001, now + 0.28);
    cGain.gain.linearRampToValueAtTime(0.14, now + 0.295);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    chime.connect(cGain);
    cGain.connect(this.host.masterGain);
    chime.start(now + 0.28);
    chime.stop(now + 0.58);
  }

  /** Warm wooden lid creak when opening a Chest or Barrel. */
  public playChestOpen(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('chest_open', 60)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(245, now + 0.14);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  /** Hollow wooden lid thud & brass latch snap when closing a Chest or Barrel. */
  public playChestClose(): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('chest_close', 60)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(88, now + 0.11);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(750, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.host.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);

    // Subtle brass clasp click
    const latch = ctx.createOscillator();
    const lGain = ctx.createGain();
    latch.type = 'square';
    latch.frequency.setValueAtTime(1180, now + 0.045);
    latch.frequency.exponentialRampToValueAtTime(720, now + 0.075);
    lGain.gain.setValueAtTime(0.001, now + 0.045);
    lGain.gain.linearRampToValueAtTime(0.07, now + 0.05);
    lGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    latch.connect(lGain);
    lGain.connect(this.host.masterGain);
    latch.start(now + 0.045);
    latch.stop(now + 0.09);
  }

  /**
   * Plays a short original procedural Jukebox music-disc motif (non-blocking Web Audio scheduling):
   * - `0`: Cat (warm nostalgic pentatonic synth)
   * - `1`: Blocks (upbeat retro square/triangle groove)
   * - `2`: Pigstep (moody syncopated bass & brass synth)
   */
  public playDiscMelody(discIndex: number): void {
    if (this.host.muted || this.host.disposed) return;
    if (!this.host.allowThrottle('disc_melody', 600)) return;

    const ctx = this.host.getRunningContext();
    if (!ctx || !this.host.masterGain) return;

    const now = ctx.currentTime;
    const idx = ((Math.floor(discIndex) % 3) + 3) % 3;

    // [semitoneOffsetFromC4, stepOffsetSec, durationSec]
    const melodies: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
      // 0: Cat — warm bright nostalgic phrase
      [
        [0, 0.0, 0.24],
        [4, 0.24, 0.24],
        [7, 0.48, 0.24],
        [12, 0.72, 0.36],
        [11, 1.12, 0.24],
        [7, 1.36, 0.24],
        [9, 1.6, 0.32],
        [7, 1.96, 0.48],
      ],
      // 1: Blocks — bouncy upbeat chiptune groove
      [
        [5, 0.0, 0.18],
        [9, 0.2, 0.18],
        [12, 0.4, 0.18],
        [14, 0.6, 0.26],
        [12, 0.9, 0.18],
        [9, 1.1, 0.18],
        [7, 1.3, 0.26],
        [5, 1.6, 0.42],
      ],
      // 2: Pigstep — moody syncopated minor-groove riff
      [
        [-3, 0.0, 0.22],
        [0, 0.26, 0.16],
        [4, 0.44, 0.26],
        [3, 0.76, 0.22],
        [0, 1.02, 0.2],
        [-3, 1.26, 0.24],
        [-5, 1.54, 0.22],
        [-3, 1.82, 0.48],
      ],
    ];

    const notes = melodies[idx];
    const oscType: OscillatorType = idx === 0 ? 'triangle' : idx === 1 ? 'square' : 'sawtooth';

    for (let i = 0; i < notes.length; i++) {
      const [semi, offset, dur] = notes[i];
      const t0 = now + offset;
      const freq = 261.6256 * Math.pow(2, semi / 12);

      const osc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = oscType;
      osc.frequency.setValueAtTime(freq, t0);

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(idx === 2 ? 1200 : 2400, t0);

      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(idx === 1 ? 0.12 : 0.16, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

      osc.connect(lp);
      lp.connect(gain);
      gain.connect(this.host.masterGain);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    }
  }

}
