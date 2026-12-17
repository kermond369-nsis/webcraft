/** Low-level Web Audio synthesis voices shared by SoundEngine event handlers. */
export class SynthVoices {
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private longNoiseBuffer: AudioBuffer | null = null;

  public attachOutput(masterGain: GainNode | null): void {
    this.masterGain = masterGain;
  }

  public reset(): void {
    this.masterGain = null;
    this.noiseBuffer = null;
    this.longNoiseBuffer = null;
  }

  public synthHarp(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(7200, freq * 7), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.8), now + 0.42);

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.001, now);
    out.gain.linearRampToValueAtTime(0.28, now + 0.006);
    out.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    const osc1 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.28, now);
    overtoneGain.gain.exponentialRampToValueAtTime(0.02, now + 0.18);

    osc1.connect(filter);
    osc2.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(out);
    out.connect(this.masterGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.5);
    osc2.stop(now + 0.5);
  }

  public synthBass(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.max(320, freq * 4.5), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(180, freq * 1.4), now + 0.35);

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.001, now);
    out.gain.linearRampToValueAtTime(0.38, now + 0.008);
    out.gain.exponentialRampToValueAtTime(0.001, now + 0.44);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, now);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(out);
    out.connect(this.masterGain);

    osc.start(now);
    sub.start(now);
    osc.stop(now + 0.46);
    sub.stop(now + 0.46);
  }

  public synthBassDrum(ctx: AudioContext, now: number, pitch: number): void {
    if (!this.masterGain) return;
    const pitchScale = Math.pow(2, (pitch - 12) / 36);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(145 * pitchScale, now);
    osc.frequency.exponentialRampToValueAtTime(42 * pitchScale, now + 0.14);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.48, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public synthSnare(ctx: AudioContext, now: number, pitch: number): void {
    if (!this.masterGain) return;
    const pitchScale = Math.pow(2, (pitch - 12) / 24);

    // Drum shell pop
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210 * pitchScale, now);
    osc.frequency.exponentialRampToValueAtTime(110 * pitchScale, now + 0.065);
    oGain.gain.setValueAtTime(0.24, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);

    // Snare wire noise snap
    const noise = this.createNoiseSource(ctx);
    if (noise) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1850 * pitchScale, now);
      filter.Q.setValueAtTime(0.9, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.28, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.16);
    }
  }

  public synthHat(ctx: AudioContext, now: number, pitch: number): void {
    if (!this.masterGain) return;
    const pitchScale = Math.pow(2, (pitch - 12) / 24);
    const noise = this.createNoiseSource(ctx);
    if (noise) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(5200 * pitchScale, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.22, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.06);
    }

    // Glassy rim click ping
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2400 * pitchScale, now);
    oGain.gain.setValueAtTime(0.11, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  public synthBell(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const partials: Array<[number, number, number]> = [
      [1.0, 0.24, 0.72],
      [2.0, 0.11, 0.42],
      [2.76, 0.07, 0.28],
    ];
    for (const [ratio, amp, dur] of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * ratio, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  public synthCopperBell(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    // Resonant cast-bronze bell: classic bell partial series + subtle metallic FM strike shimmer
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(9000, freq * 8), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(800, freq * 2.4), now + 0.95);
    filter.connect(this.masterGain);

    // Classic European bronze bell ratios: hum (0.5), prime (1.0), minor-3rd tierce (1.183), fifth (1.506), nominal (2.0), shimmer (2.756)
    const partials: Array<[number, number, number]> = [
      [0.5, 0.12, 1.05],
      [1.0, 0.24, 0.95],
      [1.183, 0.09, 0.62],
      [1.506, 0.1, 0.56],
      [2.0, 0.13, 0.44],
      [2.756, 0.06, 0.28],
    ];
    for (const [ratio, amp, dur] of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * ratio, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      osc.connect(gain);
      gain.connect(filter);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    // Brief FM clapper metallic strike transient
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const carrier = ctx.createOscillator();
    const cGain = ctx.createGain();

    mod.type = 'sine';
    mod.frequency.setValueAtTime(freq * 3.41, now);
    modGain.gain.setValueAtTime(freq * 1.1, now);
    modGain.gain.exponentialRampToValueAtTime(1, now + 0.065);

    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(freq * 2, now);
    cGain.gain.setValueAtTime(0.001, now);
    cGain.gain.linearRampToValueAtTime(0.11, now + 0.002);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(cGain);
    cGain.connect(filter);

    mod.start(now);
    carrier.start(now);
    mod.stop(now + 0.09);
    carrier.stop(now + 0.09);
  }

  /**
   * Ethereal Phase 4 Amethyst crystal resonance voice (`'amethyst_chime'`):
   * pure glassy harmonic partials with slightly detuned crystalline chorus shimmer
   * and an airy high-frequency sparkle ping.
   */
  public synthAmethystChime(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;

    const partials: Array<[number, number, number, number]> = [
      [1.0, 0.21, 1.25, 0.0],
      [1.004, 0.12, 1.15, 0.008], // Subtle chorus beat for geode resonance shimmer
      [2.0, 0.11, 0.85, 0.0],
      [2.996, 0.075, 0.62, 0.012],
      [4.02, 0.045, 0.42, 0.018],
    ];
    for (const [ratio, amp, dur, delay] of partials) {
      const start = now + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(Math.min(12000, freq * ratio), start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(amp, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }

    // Delicate quartz crystal strike sparkle
    const spark = ctx.createOscillator();
    const sGain = ctx.createGain();
    spark.type = 'triangle';
    spark.frequency.setValueAtTime(Math.min(10000, freq * 5.02), now);
    sGain.gain.setValueAtTime(0.001, now);
    sGain.gain.linearRampToValueAtTime(0.055, now + 0.003);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    spark.connect(sGain);
    sGain.connect(this.masterGain);
    spark.start(now);
    spark.stop(now + 0.18);
  }

  public synthChime(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    // Crystalline shimmering wind chime (Snow / generic chime)
    const partials: Array<[number, number, number]> = [
      [1.0, 0.22, 0.95],
      [1.5, 0.1, 0.65],
      [3.01, 0.06, 0.4],
    ];
    for (const [ratio, amp, dur] of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * ratio, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  public synthFlute(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.54);

    // Soft breathy air overtone
    const breath = this.createNoiseSource(ctx);
    if (breath) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.min(8000, freq * 2), now);
      bp.Q.setValueAtTime(6.0, now);
      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(0.001, now);
      bGain.gain.linearRampToValueAtTime(0.05, now + 0.04);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      breath.connect(bp);
      bp.connect(bGain);
      bGain.connect(this.masterGain);
      breath.start(now);
      breath.stop(now + 0.27);
    }
  }

  public synthGuitar(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(5000, freq * 8), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(260, freq * 1.6), now + 0.45);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.58);
  }

  public synthIronXylophone(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const partials: Array<[number, number, number]> = [
      [1.0, 0.26, 0.48],
      [2.76, 0.09, 0.22],
      [5.4, 0.04, 0.12],
    ];
    for (const [ratio, amp, dur] of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(Math.min(11000, freq * ratio), now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  public synthCowBell(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const ratios = [1.0, 1.48];
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(Math.min(6000, freq * 1.4), now);
    bp.Q.setValueAtTime(2.4, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    bp.connect(gain);
    gain.connect(this.masterGain);

    for (const r of ratios) {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq * r, now);
      osc.connect(bp);
      osc.start(now);
      osc.stop(now + 0.26);
    }
  }

  public synthDidgeridoo(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const formant = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(Math.max(180, freq * 2.4), now);
    formant.frequency.linearRampToValueAtTime(Math.max(240, freq * 3.8), now + 0.26);
    formant.frequency.linearRampToValueAtTime(Math.max(160, freq * 2.0), now + 0.56);
    formant.Q.setValueAtTime(4.0, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.32, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    osc.connect(formant);
    formant.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.65);
  }

  public synthBit(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.004);
    gain.gain.setValueAtTime(0.14, now + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  public synthBanjo(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const hp = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(Math.min(6000, freq * 2.5), now);
    hp.Q.setValueAtTime(1.4, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(hp);
    hp.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public synthPling(ctx: AudioContext, now: number, freq: number): void {
    if (!this.masterGain) return;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(8000, freq * 9), now);
    lp.frequency.exponentialRampToValueAtTime(Math.max(450, freq * 2.2), now + 0.65);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.75);
    osc2.stop(now + 0.75);
  }

  public createNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
    if (!this.noiseBuffer) {
      const length = Math.max(1, Math.floor(ctx.sampleRate * 0.5));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    return src;
  }

  public createLongNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
    if (!this.longNoiseBuffer) {
      const length = Math.max(1, Math.floor(ctx.sampleRate * 1.8));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.longNoiseBuffer = buffer;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.longNoiseBuffer;
    return src;
  }
}
