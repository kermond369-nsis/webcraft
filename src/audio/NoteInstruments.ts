import { BlockId, getBlockDef, isAmethystBlock, isCopperBlock } from '../voxel/BlockRegistry';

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
