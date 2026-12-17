import type { NoteInstrument } from './NoteInstruments';
import type { SynthVoices } from './SynthVoices';

export const NOTE_INSTRUMENTS: readonly NoteInstrument[] = [
  'harp',
  'bass',
  'basedrum',
  'snare',
  'hat',
  'bell',
  'copper_bell',
  'amethyst_chime',
  'chime',
  'flute',
  'guitar',
  'iron_xylophone',
  'cow_bell',
  'didgeridoo',
  'bit',
  'banjo',
  'pling',
];

export function playNoteInstrument(
  voices: SynthVoices,
  ctx: AudioContext,
  now: number,
  pitch: number,
  freq: number,
  instrument: NoteInstrument,
): void {
  switch (instrument) {
    case 'harp':
      voices.synthHarp(ctx, now, freq);
      break;
    case 'bass':
      voices.synthBass(ctx, now, freq * 0.5);
      break;
    case 'basedrum':
      voices.synthBassDrum(ctx, now, pitch);
      break;
    case 'snare':
      voices.synthSnare(ctx, now, pitch);
      break;
    case 'hat':
      voices.synthHat(ctx, now, pitch);
      break;
    case 'bell':
      voices.synthBell(ctx, now, freq * 2);
      break;
    case 'copper_bell':
      voices.synthCopperBell(ctx, now, freq * 1.5);
      break;
    case 'amethyst_chime':
      voices.synthAmethystChime(ctx, now, freq * 2);
      break;
    case 'chime':
      voices.synthChime(ctx, now, freq * 2);
      break;
    case 'flute':
      voices.synthFlute(ctx, now, freq * 2);
      break;
    case 'guitar':
      voices.synthGuitar(ctx, now, freq * 0.5);
      break;
    case 'iron_xylophone':
      voices.synthIronXylophone(ctx, now, freq);
      break;
    case 'cow_bell':
      voices.synthCowBell(ctx, now, freq);
      break;
    case 'didgeridoo':
      voices.synthDidgeridoo(ctx, now, freq * 0.5);
      break;
    case 'bit':
      voices.synthBit(ctx, now, freq);
      break;
    case 'banjo':
      voices.synthBanjo(ctx, now, freq);
      break;
    case 'pling':
      voices.synthPling(ctx, now, freq);
      break;
  }
}
