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

import {
  BlockId,
  getBlockDef,
  isAmethystBlock,
  isCopperBlock,
} from '../voxel/BlockRegistry';

export type NoteInstrument =
  | 'harp'
  | 'bass'
  | 'basedrum'
  | 'snare'
  | 'hat'
  | 'bell'
  | 'copper_bell'
  | 'amethyst_chime'
  | 'chime'
  | 'flute'
  | 'guitar'
  | 'iron_xylophone'
  | 'cow_bell'
  | 'didgeridoo'
  | 'bit'
  | 'banjo'
  | 'pling';

/** Exact F#4 base frequency in Hz (`440 * 2^(-3/12)`), giving F#3 at pitch=0, A4=440Hz at pitch=15, F#5 at pitch=24. */
export const NOTE_BASE_FREQ_HZ = 369.9944227116344;

/** Human-readable chromatic note labels for pitch 0..24 (F#3..F#5). */
export const NOTE_PITCH_NAMES: readonly string[] = [
  'F#3', 'G3', 'G#3', 'A3', 'A#3', 'B3',
  'C4', 'C#4', 'D4', 'D#4', 'E4', 'F4',
  'F#4', 'G4', 'G#4', 'A4', 'A#4', 'B4',
  'C5', 'C#5', 'D5', 'D#5', 'E5', 'F5',
  'F#5',
];

/** Computes exact pitch frequency in Hz for Note Block pitch `0..24`. */
export function getNoteFrequency(pitch: number): number {
  const clamped = Math.max(0, Math.min(24, Math.floor(pitch)));
  return NOTE_BASE_FREQ_HZ * Math.pow(2, (clamped - 12) / 12);
}

/** Returns the localized Chinese name for a Note Block instrument. */
export function getInstrumentDisplayName(instrument: NoteInstrument): string {
  switch (instrument) {
    case 'harp':
      return '竖琴';
    case 'bass':
      return '贝斯';
    case 'basedrum':
      return '底鼓';
    case 'snare':
      return '军鼓';
    case 'hat':
      return '踩镲';
    case 'bell':
      return '钟琴';
    case 'copper_bell':
      return '赤铜钟';
    case 'amethyst_chime':
      return '紫晶共鸣';
    case 'chime':
      return '风铃';
    case 'flute':
      return '长笛';
    case 'guitar':
      return '吉他';
    case 'iron_xylophone':
      return '铁木琴';
    case 'cow_bell':
      return '牛铃';
    case 'didgeridoo':
      return '迪吉里杜管';
    case 'bit':
      return '芯片音';
    case 'banjo':
      return '班卓琴';
    case 'pling':
      return '电钢琴';
  }
}

/**
 * Resolves the Note Block instrument from the block directly underneath `(x, y - 1, z)`.
 * Supports all Phase 1–4 blocks plus Minecraft 1.17 blocks (Gold, Clay, Packed Ice, Wool,
 * Hay Bale, Emerald, Glowstone, Iron, Pumpkin, Soul Sand, and wood/stone/glass variants).
 */
export function resolveNoteInstrument(blockBelowId: BlockId | number): NoteInstrument {
  if (isAmethystBlock(blockBelowId)) {
    return 'amethyst_chime';
  }

  if (
    isCopperBlock(blockBelowId) ||
    blockBelowId === BlockId.LIGHTNING_ROD ||
    blockBelowId === BlockId.COPPER_ORE ||
    blockBelowId === BlockId.DEEPSLATE_COPPER_ORE ||
    blockBelowId === 173 // RAW_COPPER_BLOCK
  ) {
    return 'copper_bell';
  }

  // Exact numeric ID mappings for MC 1.17 Note Block instruments (safe before & after BlockRegistry expansion)
  switch (blockBelowId) {
    // MC 1.17 signature Note Block instrument blocks
    case 166: // GOLD_BLOCK
      return 'bell';
    case 212: // CLAY
      return 'flute';
    case 195: // PACKED_ICE
      return 'chime';
    case 218: // WHITE_WOOL
    case 219: // RED_WOOL
    case 220: // BLUE_WOOL
    case 221: // GREEN_WOOL
    case 222: // YELLOW_WOOL
    case 223: // BLACK_WOOL
      return 'guitar';
    case 165: // IRON_BLOCK
      return 'iron_xylophone';
    case 215: // SOUL_SAND
      return 'cow_bell';
    case 250: // PUMPKIN
    case 251: // JACK_O_LANTERN
      return 'didgeridoo';
    case 168: // EMERALD_BLOCK
      return 'bit';
    case 249: // HAY_BALE
      return 'banjo';
    case 216: // GLOWSTONE
      return 'pling';

    // Wood family -> Bass
    case BlockId.OAK_LOG:
    case BlockId.OAK_PLANKS:
    case BlockId.OAK_DOOR:
    case BlockId.OAK_BUTTON:
    case BlockId.CHEST:
    case BlockId.NOTE_BLOCK:
    case 117: // TRAPPED_CHEST
    case 118: // OAK_PRESSURE_PLATE
    case 121: // OAK_TRAPDOOR
    case 122: // OAK_FENCE_GATE
    case 125: // LECTERN
    case 126: // COMPOSTER
    case 127: // BARREL
    case 128: // JUKEBOX
    case 140: // CRAFTING_TABLE
    case 149: // BOOKSHELF
    case 200: // BIRCH_LOG
    case 201: // BIRCH_PLANKS
    case 203: // SPRUCE_LOG
    case 204: // SPRUCE_PLANKS
    case 224: // OAK_SLAB
    case 228: // OAK_STAIRS
    case 232: // OAK_FENCE
    case 239: // CAMPFIRE
      return 'bass';

    // Stone / Ore / Masonry / Deep Cave family -> Bass Drum
    case BlockId.STONE:
    case BlockId.COBBLESTONE:
    case BlockId.DEEPSLATE:
    case BlockId.BEDROCK:
    case BlockId.OBSIDIAN:
    case BlockId.BRICKS:
    case BlockId.COAL_ORE:
    case BlockId.IRON_ORE:
    case BlockId.REDSTONE_ORE:
    case BlockId.DEEPSLATE_REDSTONE_ORE:
    case BlockId.OBSERVER:
    case BlockId.PISTON:
    case BlockId.STICKY_PISTON:
    case BlockId.SMOOTH_BASALT:
    case BlockId.CALCITE:
    case BlockId.DRIPSTONE_BLOCK:
    case BlockId.POINTED_DRIPSTONE:
    case 112: // DISPENSER
    case 113: // DROPPER
    case 133: // CAULDRON
    case 141: // FURNACE
    case 142: // BLAST_FURNACE
    case 143: // SMOKER
    case 145: // ANVIL
    case 147: // STONECUTTER
    case 148: // ENCHANTING_TABLE
    case 152: // MAGMA_BLOCK
    case 155: // GOLD_ORE
    case 156: // DEEPSLATE_GOLD_ORE
    case 157: // DIAMOND_ORE
    case 158: // DEEPSLATE_DIAMOND_ORE
    case 159: // LAPIS_ORE
    case 160: // DEEPSLATE_LAPIS_ORE
    case 161: // EMERALD_ORE
    case 162: // DEEPSLATE_EMERALD_ORE
    case 163: // DEEPSLATE_COAL_ORE
    case 164: // DEEPSLATE_IRON_ORE
    case 170: // COAL_BLOCK
    case 171: // RAW_IRON_BLOCK
    case 172: // RAW_GOLD_BLOCK
    case 174: // TUFF
    case 175: // COBBLED_DEEPSLATE
    case 176: // POLISHED_DEEPSLATE
    case 177: // DEEPSLATE_BRICKS
    case 178: // DEEPSLATE_TILES
    case 206: // STONE_BRICKS
    case 207: // SMOOTH_STONE
    case 208: // SANDSTONE
    case 209: // GRANITE
    case 210: // DIORITE
    case 211: // ANDESITE
    case 213: // TERRACOTTA
    case 214: // NETHERRACK
    case 217: // QUARTZ_BLOCK
    case 225: // COBBLESTONE_SLAB
    case 226: // STONE_BRICK_SLAB
    case 227: // DEEPSLATE_BRICK_SLAB
    case 229: // COBBLESTONE_STAIRS
    case 230: // STONE_BRICK_STAIRS
    case 231: // DEEPSLATE_BRICK_STAIRS
      return 'basedrum';

    case BlockId.SAND:
    case BlockId.GRAVEL:
      return 'snare';

    case BlockId.GLASS:
    case BlockId.SLIME_BLOCK:
    case 179: // TINTED_GLASS
    case 194: // ICE
    case 233: // GLASS_PANE
      return 'hat';

    case BlockId.SNOW_BLOCK:
    case BlockId.POWDER_SNOW:
      return 'chime';

    case BlockId.GLOW_LANTERN:
    case BlockId.REDSTONE_BLOCK:
    case BlockId.REDSTONE_LAMP:
    case BlockId.REDSTONE_LAMP_LIT:
    case BlockId.IRON_DOOR:
    case BlockId.IRON_TRAPDOOR:
    case BlockId.HOPPER:
    case 236: // LANTERN
    case 237: // SOUL_LANTERN
      return 'bell';

    default: {
      const def = getBlockDef(blockBelowId);
      const n = def.name;
      if (n.includes('amethyst') || n.includes('crystal')) {
        return 'amethyst_chime';
      }
      if (n.includes('copper') || n.includes('lightning')) {
        return 'copper_bell';
      }
      if (n === 'gold_block') return 'bell';
      if (n === 'clay') return 'flute';
      if (n === 'packed_ice') return 'chime';
      if (n.endsWith('_wool') || n === 'wool') return 'guitar';
      if (n === 'iron_block') return 'iron_xylophone';
      if (n === 'soul_sand') return 'cow_bell';
      if (n.includes('pumpkin') || n === 'jack_o_lantern') return 'didgeridoo';
      if (n === 'emerald_block') return 'bit';
      if (n === 'hay_bale' || n === 'hay_block') return 'banjo';
      if (n === 'glowstone') return 'pling';
      if (n.includes('bone')) return 'iron_xylophone';
      if (n.includes('glass') || n === 'ice') return 'hat';
      if (n.includes('log') || n.includes('planks') || n.includes('wood')) return 'bass';
      if (n.includes('stone') || n.includes('deepslate') || n.includes('ore')) return 'basedrum';
      return 'harp';
    }
  }
}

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
  private noiseBuffer: AudioBuffer | null = null;
  private longNoiseBuffer: AudioBuffer | null = null;

  private volume = 0.65;
  private muted = false;
  private disposed = false;

  // Lightweight per-category timestamp throttle to prevent distortion from rapid clocks
  private readonly lastPlayMs = new Map<string, number>();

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

    switch (instrument) {
      case 'harp':
        this.synthHarp(ctx, now, freq);
        break;
      case 'bass':
        this.synthBass(ctx, now, freq * 0.5);
        break;
      case 'basedrum':
        this.synthBassDrum(ctx, now, clampedPitch);
        break;
      case 'snare':
        this.synthSnare(ctx, now, clampedPitch);
        break;
      case 'hat':
        this.synthHat(ctx, now, clampedPitch);
        break;
      case 'bell':
        this.synthBell(ctx, now, freq * 2);
        break;
      case 'copper_bell':
        this.synthCopperBell(ctx, now, freq * 1.5);
        break;
      case 'amethyst_chime':
        this.synthAmethystChime(ctx, now, freq * 2);
        break;
      case 'chime':
        this.synthChime(ctx, now, freq * 2);
        break;
      case 'flute':
        this.synthFlute(ctx, now, freq * 2);
        break;
      case 'guitar':
        this.synthGuitar(ctx, now, freq * 0.5);
        break;
      case 'iron_xylophone':
        this.synthIronXylophone(ctx, now, freq);
        break;
      case 'cow_bell':
        this.synthCowBell(ctx, now, freq);
        break;
      case 'didgeridoo':
        this.synthDidgeridoo(ctx, now, freq * 0.5);
        break;
      case 'bit':
        this.synthBit(ctx, now, freq);
        break;
      case 'banjo':
        this.synthBanjo(ctx, now, freq);
        break;
      case 'pling':
        this.synthPling(ctx, now, freq);
        break;
    }
  }

  /**
   * Crisp mechanical switch click for levers, buttons, pressure plates, repeaters, and comparators.
   */
  public playClick(high: boolean = true): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('click', 25)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.042);

    // Crisp transient tick from filtered noise
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.026);
    }
  }

  /**
   * Mechanical pneumatic thump & brass gear slide for Pistons and Sticky Pistons.
   */
  public playPiston(extending: boolean): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('piston', 35)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    oscGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);

    // Filtered brass-gear sliding air burst
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.13);
    }
  }

  /**
   * Sizzling steam hiss emitted when a Redstone Torch triggers burnout protection.
   */
  public playTorchBurnout(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('burnout', 80)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.28);
  }

  /**
   * Metallic latch clank (iron door / iron trapdoor) or warm hollow wood latch (oak door).
   */
  public playDoor(isIron: boolean, open: boolean): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('door', 35)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
        gain.connect(this.masterGain);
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
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.1);
    }

    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.06);
    }
  }

  /**
   * Dramatic lightning crack followed by a deep low-pass filtered rolling thunder rumble (~1.6s).
   */
  public playThunder(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('thunder', 180)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;

    // 1. Sharp overhead lightning discharge crack (high-energy transient snap)
    const crackNoise = this.createNoiseSource(ctx);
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
      cGain.connect(this.masterGain);
      crackNoise.start(now);
      crackNoise.stop(now + 0.21);
    }

    // 2. Deep rolling atmospheric thunder rumble (~1.6s)
    const rumbleNoise = this.createLongNoiseSource(ctx);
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
      rGain.connect(this.masterGain);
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
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.88);
  }

  /**
   * Soft warm organic honeycomb coating chime when waxing a Copper block.
   */
  public playWaxApply(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('wax', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.21);
    }

    // Subtle soft wax brush whisper
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.14);
    }
  }

  /**
   * Crisp Copper Axe scrape sound: wax-peel zip when stripping wax, or metallic patina chisel scrape.
   */
  public playCopperScrape(wasWax: boolean): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('scrape', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;

    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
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
      g.connect(this.masterGain);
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
        g.connect(this.masterGain);
        osc.start(now + 0.01);
        osc.stop(now + 0.18);
      }
    }
  }

  /**
   * Bright ascending electric-bronze shimmer chord when lightning cleanses copper oxidation.
   */
  public playOxidationCleanse(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('cleanse', 80)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);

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
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('spyglass', 50)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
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
    pGain.connect(this.masterGain);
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
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('amethyst_chime', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const clampedOffset = Math.max(-12, Math.min(18, pitchOffset));
    const baseFreq = 1046.5 * Math.pow(2, clampedOffset / 12);
    this.synthAmethystChime(ctx, now, baseFreq);
  }

  /**
   * Soft organic juicy berry snap + gentle marimba pop when harvesting Glow Berries.
   */
  public playBerryPluck(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('berry_pluck', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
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
    sGain.connect(this.masterGain);
    spark.start(now + 0.025);
    spark.stop(now + 0.19);
  }

  /**
   * Crisp karst-limestone fracture crack followed by staggered hollow dripstone clatter.
   */
  public playDripstoneBreak(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('dripstone_break', 60)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;

    // 1. Sharp mineral snap burst
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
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
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.1);
    }
  }

  /**
   * Flint-and-steel metallic spark click followed by a warm candle-wick ignition whoosh.
   */
  public playCandleIgnite(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('candle_ignite', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    stGain.connect(this.masterGain);
    strike.start(now);
    strike.stop(now + 0.032);

    // 2. Soft warm wick flame catch whoosh
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now + 0.012);
      noise.stop(now + 0.19);
    }
  }

  /**
   * Gentle airy puff and brief warm wick sizzle when extinguishing a Candle.
   */
  public playCandleExtinguish(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('candle_extinguish', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.2);
  }

  /**
   * Playful two-syllable aquatic chirp & water bubble bloop for Axolotl interaction/spawning.
   */
  public playAxolotlChirp(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('axolotl_chirp', 75)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    cGain.connect(this.masterGain);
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
    bGain.connect(this.masterGain);
    bloop.start(t2);
    bloop.stop(t2 + 0.1);
  }

  /**
   * Soft muffled granular crunch when stepping through Snow or Powder Snow.
   */
  public playSnowStep(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('snow_step', 160)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.125);
  }

  // =========================================================================
  // Survival, Item, Status Effect, Combat & Workstation Procedural SFX
  // =========================================================================

  /** Punchy organic damage thud & impact snap when the player takes damage. */
  public playHurt(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('hurt', 80)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);

    // 2. Crisp hit transient smack
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.095);
    }
  }

  /** Dramatic low descending impact & ominous resonant fade on player death. */
  public playDeath(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('death', 250)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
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
    sGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.46);
  }

  /** Crisp rhythmic bite crunch played periodically while eating food. */
  public playEat(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('eat', 100)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const pitchJitter = 0.85 + Math.random() * 0.3;

    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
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
    pGain.connect(this.masterGain);
    pop.start(now);
    pop.stop(now + 0.065);
  }

  /** Classic brief resonant burp played upon finishing eating a food item. */
  public playBurp(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('burp', 180)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.27);
  }

  /** Smooth liquid gulp/glug played while drinking potions or Milk Bucket. */
  public playDrink(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('drink', 110)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /** Iconic bright ascending pop when collecting a dropped ItemEntity into inventory. */
  public playItemPickup(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('item_pickup', 35)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  /** Shimmering ascending chord for beneficial buffs or dark descending pulse for debuffs. */
  public playEffectApply(beneficial: boolean): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle(`effect:${beneficial ? 'good' : 'bad'}`, 90)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + (beneficial ? 0.36 : 0.24));
    }
  }

  /** Massive cinematic TNT explosion with sub-bass pressure wave and broadband debris rumble. */
  public playExplosion(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('explosion', 120)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    sGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.8);

    // 2. Sharp initial blast crack
    const crack = this.createNoiseSource(ctx);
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
      cGain.connect(this.masterGain);
      crack.start(now);
      crack.stop(now + 0.24);
    }

    // 3. Long deep lowpass explosion rumble
    const rumble = this.createLongNoiseSource(ctx);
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
      rGain.connect(this.masterGain);
      rumble.start(now);
      rumble.stop(now + 1.36);
    }
  }

  /** Sizzling gunpowder TNT fuse hiss. */
  public playFuse(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('fuse', 120)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.47);
  }

  /** Elastic bowstring release twang + aerodynamic arrow whoosh. */
  public playBowShoot(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('bow_shoot', 70)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    // 2. Aerodynamic arrow zip
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
      noise.start(now);
      noise.stop(now + 0.19);
    }
  }

  /** Woody arrow impact thud + crisp metallic target-hit ping. */
  public playArrowHit(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('arrow_hit', 45)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    tGain.connect(this.masterGain);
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
    dGain.connect(this.masterGain);
    ding.start(now + 0.01);
    ding.stop(now + 0.18);
  }

  /** Water entry splash scaled by `intensity` (`0.2..2.0`, default `1.0`). */
  public playSplash(intensity: number = 1.0): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('splash', 90)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const scale = Math.max(0.2, Math.min(2.0, Number.isFinite(intensity) ? intensity : 1.0));

    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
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
      bGain.connect(this.masterGain);
      bloop.start(t0);
      bloop.stop(t0 + 0.06);
    }
  }

  /** Hot steam hiss for Lava + Water cooling, fire extinguishing, or Sponge drying. */
  public playFizz(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('fizz', 75)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.36);
  }

  /** Warm hearth fire/campfire crackle pop. */
  public playFireCrack(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('fire_crack', 120)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const noise = this.createNoiseSource(ctx);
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
      nGain.connect(this.masterGain);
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
    lGain.connect(this.masterGain);
    low.start(now);
    low.stop(now + 0.16);
  }

  /** Heavy ringing blacksmith cast-iron Anvil clang. */
  public playAnvil(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('anvil', 120)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  /** Percolating alchemy bubble glugs + bright crystalline potion-brew chime. */
  public playBrew(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('brew', 140)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);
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
    cGain.connect(this.masterGain);
    chime.start(now + 0.28);
    chime.stop(now + 0.58);
  }

  /** Warm wooden lid creak when opening a Chest or Barrel. */
  public playChestOpen(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('chest_open', 60)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  /** Hollow wooden lid thud & brass latch snap when closing a Chest or Barrel. */
  public playChestClose(): void {
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('chest_close', 60)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
    gain.connect(this.masterGain);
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
    lGain.connect(this.masterGain);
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
    if (this.muted || this.disposed) return;
    if (!this.allowThrottle('disc_melody', 600)) return;

    const ctx = this.getRunningContext();
    if (!ctx || !this.masterGain) return;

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
      gain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    }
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
      this.noiseBuffer = null;
      this.longNoiseBuffer = null;
    }
  }

  // =========================================================================
  // Internal Synthesis Voices
  // =========================================================================

  private synthHarp(ctx: AudioContext, now: number, freq: number): void {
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

  private synthBass(ctx: AudioContext, now: number, freq: number): void {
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

  private synthBassDrum(ctx: AudioContext, now: number, pitch: number): void {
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

  private synthSnare(ctx: AudioContext, now: number, pitch: number): void {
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

  private synthHat(ctx: AudioContext, now: number, pitch: number): void {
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

  private synthBell(ctx: AudioContext, now: number, freq: number): void {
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

  private synthCopperBell(ctx: AudioContext, now: number, freq: number): void {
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
  private synthAmethystChime(ctx: AudioContext, now: number, freq: number): void {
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

  private synthChime(ctx: AudioContext, now: number, freq: number): void {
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

  private synthFlute(ctx: AudioContext, now: number, freq: number): void {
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

  private synthGuitar(ctx: AudioContext, now: number, freq: number): void {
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

  private synthIronXylophone(ctx: AudioContext, now: number, freq: number): void {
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

  private synthCowBell(ctx: AudioContext, now: number, freq: number): void {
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

  private synthDidgeridoo(ctx: AudioContext, now: number, freq: number): void {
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

  private synthBit(ctx: AudioContext, now: number, freq: number): void {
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

  private synthBanjo(ctx: AudioContext, now: number, freq: number): void {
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

  private synthPling(ctx: AudioContext, now: number, freq: number): void {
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

  private createNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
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

  private createLongNoiseSource(ctx: AudioContext): AudioBufferSourceNode | null {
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
