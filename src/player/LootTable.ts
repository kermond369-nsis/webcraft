/**
 * Minecraft 1.17 Block Harvest Loot Table & Mining Speed Calculator for WebCraft.
 *
 * Implements:
 * - Authentic MC 1.17 harvest tool & tier validation (`minHarvestTier`: 0=hand, 1=wood/gold,
 *   2=stone/copper, 3=iron, 4=diamond)
 * - Exact survival block drops (`resolveBlockDrops`) including ores, deepslate, slabs,
 *   candles, cave vines, crops, leaves, gravel flint, bookshelf, campfire, clay, melon,
 *   glowstone, snow, amethyst cluster, glass vs tinted glass, cobweb, shears drops
 * - Accurate mining speed multipliers (`getMiningSpeedMultiplier`) with MC 1.17 wrong-tool
 *   3.33× penalty, Haste/Mining Fatigue buff scaling, underwater & mid-air penalties
 */

import {
  BlockId,
  getBlockDef,
  getToolProps,
  isCandleBlock,
  isSlabBlock,
} from '../voxel/BlockRegistry';

export interface ItemDrop {
  blockId: BlockId;
  count: number;
}

function randInt(min: number, max: number, rng: () => number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function isPickaxe(toolId: BlockId | number): boolean {
  return getToolProps(toolId)?.kind === 'pickaxe';
}

function isShears(toolId: BlockId | number): boolean {
  return toolId === BlockId.SHEARS || getToolProps(toolId)?.kind === 'shears';
}

function isShovel(toolId: BlockId | number): boolean {
  return getToolProps(toolId)?.kind === 'shovel';
}

function isSword(toolId: BlockId | number): boolean {
  return getToolProps(toolId)?.kind === 'sword';
}

function isWoolBlock(blockId: BlockId | number): boolean {
  return (
    blockId === BlockId.WHITE_WOOL ||
    blockId === BlockId.RED_WOOL ||
    blockId === BlockId.BLUE_WOOL ||
    blockId === BlockId.GREEN_WOOL ||
    blockId === BlockId.YELLOW_WOOL ||
    blockId === BlockId.BLACK_WOOL
  );
}

function isLeavesBlock(blockId: BlockId | number): boolean {
  return (
    blockId === BlockId.OAK_LEAVES ||
    blockId === BlockId.BIRCH_LEAVES ||
    blockId === BlockId.SPRUCE_LEAVES ||
    blockId === BlockId.AZALEA_LEAVES ||
    blockId === BlockId.FLOWERING_AZALEA_LEAVES
  );
}

/**
 * Returns `true` if breaking `blockId` with `heldToolId` satisfies MC 1.17 harvest tool
 * and tier requirements to yield drops (and avoid the 3.33× wrong-tool mining penalty).
 */
export function canHarvestBlock(
  blockId: BlockId | number,
  heldToolId: BlockId | number = BlockId.AIR,
): boolean {
  const def = getBlockDef(blockId);
  if (def.hardness < 0) return false;

  // Snow Block requires a shovel in MC 1.17 to drop snowballs
  if (blockId === BlockId.SNOW_BLOCK) {
    return isShovel(heldToolId);
  }

  // Cobweb requires sword or shears to harvest
  if (blockId === BlockId.COBWEB) {
    return isSword(heldToolId) || isShears(heldToolId);
  }

  const minTier = def.minHarvestTier ?? 0;
  if (minTier <= 0) {
    // Also check stone/metal blocks whose def has preferredTool='pickaxe' and hardness >= 1.0
    // when minHarvestTier wasn't explicitly set
    if (
      def.preferredTool === 'pickaxe' &&
      (blockId === BlockId.STONE ||
        blockId === BlockId.COBBLESTONE ||
        blockId === BlockId.DEEPSLATE ||
        blockId === BlockId.BRICKS ||
        blockId === BlockId.COAL_ORE ||
        blockId === BlockId.SMOOTH_BASALT ||
        blockId === BlockId.CALCITE ||
        blockId === BlockId.DRIPSTONE_BLOCK ||
        blockId === BlockId.POINTED_DRIPSTONE ||
        blockId === BlockId.AMETHYST_BLOCK ||
        blockId === BlockId.HOPPER ||
        blockId === BlockId.IRON_DOOR ||
        blockId === BlockId.IRON_TRAPDOOR ||
        blockId === BlockId.FURNACE ||
        blockId === BlockId.BLAST_FURNACE ||
        blockId === BlockId.SMOKER ||
        blockId === BlockId.DISPENSER ||
        blockId === BlockId.DROPPER ||
        blockId === BlockId.OBSERVER ||
        blockId === BlockId.ANVIL ||
        blockId === BlockId.CAULDRON ||
        blockId === BlockId.ENCHANTING_TABLE ||
        blockId === BlockId.STONECUTTER ||
        blockId === BlockId.LANTERN ||
        blockId === BlockId.SOUL_LANTERN ||
        blockId === BlockId.IRON_BARS)
    ) {
      return isPickaxe(heldToolId);
    }
    return true;
  }

  const tool = getToolProps(heldToolId);
  if (!tool) return false;
  if (def.preferredTool && tool.kind !== def.preferredTool) {
    return false;
  }
  return tool.tier >= minTier;
}

/**
 * Resolves exact Minecraft 1.17 Survival mode item drops for breaking `(blockId, meta)`
 * with `heldToolId`.
 */
export function resolveBlockDrops(
  blockId: BlockId | number,
  meta = 0,
  heldToolId: BlockId | number = BlockId.AIR,
  rng: () => number = Math.random,
): ItemDrop[] {
  const def = getBlockDef(blockId);

  // Unbreakable, fluid, fire, internal, or Silk-Touch-only blocks that drop nothing
  if (
    blockId === BlockId.AIR ||
    blockId === BlockId.BEDROCK ||
    blockId === BlockId.WATER ||
    blockId === BlockId.LAVA ||
    blockId === BlockId.FIRE ||
    blockId === BlockId.PISTON_HEAD ||
    blockId === BlockId.BUDDING_AMETHYST ||
    blockId === BlockId.SMALL_AMETHYST_BUD ||
    blockId === BlockId.MEDIUM_AMETHYST_BUD ||
    blockId === BlockId.LARGE_AMETHYST_BUD ||
    blockId === BlockId.GLASS ||
    blockId === BlockId.GLASS_PANE ||
    blockId === BlockId.ICE ||
    blockId === BlockId.PACKED_ICE ||
    blockId === BlockId.POWDER_SNOW
  ) {
    return [];
  }

  // Tinted Glass ALWAYS drops itself in MC 1.17 (even by hand!)
  if (blockId === BlockId.TINTED_GLASS) {
    return [{ blockId: BlockId.TINTED_GLASS, count: 1 }];
  }

  // Amethyst Cluster: 4 shards with any pickaxe, 2 shards by hand/other tool
  if (blockId === BlockId.AMETHYST_CLUSTER) {
    return [{ blockId: BlockId.AMETHYST_SHARD, count: isPickaxe(heldToolId) ? 4 : 2 }];
  }

  // Cave Vines: drops 1 Glow Berry only when bearing berries (`meta & 1`)
  if (blockId === BlockId.CAVE_VINES) {
    return (meta & 0x01) !== 0 ? [{ blockId: BlockId.GLOW_BERRIES, count: 1 }] : [];
  }

  // Candles: drop all stacked candles (`1..4`)
  if (isCandleBlock(blockId)) {
    return [{ blockId: blockId as BlockId, count: (meta & 0x03) + 1 }];
  }

  // Shears-only foliage & lichen
  if (blockId === BlockId.GLOW_LICHEN || blockId === BlockId.HANGING_ROOTS) {
    return isShears(heldToolId) ? [{ blockId: blockId as BlockId, count: 1 }] : [];
  }

  if (blockId === BlockId.TALL_GRASS) {
    if (isShears(heldToolId)) {
      return [{ blockId: BlockId.TALL_GRASS, count: 1 }];
    }
    return rng() < 0.125 ? [{ blockId: BlockId.WHEAT_SEEDS, count: 1 }] : [];
  }

  // Leaves: Shears -> leaf block; otherwise sapling / stick / oak apple chances
  if (isLeavesBlock(blockId)) {
    if (isShears(heldToolId)) {
      return [{ blockId: blockId as BlockId, count: 1 }];
    }
    const drops: ItemDrop[] = [];
    if (rng() < 0.08) {
      const saplingId =
        blockId === BlockId.BIRCH_LEAVES
          ? BlockId.BIRCH_SAPLING
          : blockId === BlockId.SPRUCE_LEAVES
            ? BlockId.SPRUCE_SAPLING
            : blockId === BlockId.AZALEA_LEAVES
              ? BlockId.AZALEA
              : blockId === BlockId.FLOWERING_AZALEA_LEAVES
                ? BlockId.FLOWERING_AZALEA
                : BlockId.OAK_SAPLING;
      drops.push({ blockId: saplingId, count: 1 });
    }
    if (rng() < 0.03) {
      drops.push({ blockId: BlockId.STICK, count: randInt(1, 2, rng) });
    }
    if (blockId === BlockId.OAK_LEAVES && rng() < 0.015) {
      drops.push({ blockId: BlockId.APPLE, count: 1 });
    }
    return drops;
  }

  // Cobweb: Shears -> Cobweb, Sword -> 1 String, else nothing
  if (blockId === BlockId.COBWEB) {
    if (isShears(heldToolId)) return [{ blockId: BlockId.COBWEB, count: 1 }];
    if (isSword(heldToolId)) return [{ blockId: BlockId.STRING, count: 1 }];
    return [];
  }

  // Wheat Crops: age 7 (mature) -> 1 Wheat + 1..3 Seeds; immature -> 1 Seed
  if (blockId === BlockId.WHEAT_CROPS) {
    const age = meta & 0x07;
    if (age >= 7) {
      return [
        { blockId: BlockId.WHEAT, count: 1 },
        { blockId: BlockId.WHEAT_SEEDS, count: randInt(1, 3, rng) },
      ];
    }
    return [{ blockId: BlockId.WHEAT_SEEDS, count: 1 }];
  }

  // Multi-drop & special-case blocks that don't require pickaxe tier
  if (blockId === BlockId.GRAVEL) {
    return [{ blockId: rng() < 0.1 ? BlockId.FLINT : BlockId.GRAVEL, count: 1 }];
  }
  if (blockId === BlockId.CLAY) {
    return [{ blockId: BlockId.CLAY_BALL, count: 4 }];
  }
  if (blockId === BlockId.GLOWSTONE) {
    return [{ blockId: BlockId.GLOWSTONE_DUST, count: randInt(2, 4, rng) }];
  }
  if (blockId === BlockId.MELON) {
    return [{ blockId: BlockId.MELON_SLICE, count: randInt(3, 7, rng) }];
  }
  if (blockId === BlockId.BOOKSHELF) {
    return [{ blockId: BlockId.BOOK, count: 3 }];
  }
  if (blockId === BlockId.CAMPFIRE) {
    return [{ blockId: BlockId.CHARCOAL, count: 2 }];
  }
  if (blockId === BlockId.TRIPWIRE) {
    return [{ blockId: BlockId.STRING, count: 1 }];
  }
  if (blockId === BlockId.FARMLAND) {
    return [{ blockId: BlockId.DIRT, count: 1 }];
  }
  if (blockId === BlockId.GRASS) {
    return [{ blockId: BlockId.DIRT, count: 1 }];
  }

  // Harvest check for tool-gated blocks (ores, stone, deepslate, snow, obsidian, metal)
  if (!canHarvestBlock(blockId, heldToolId)) {
    return [];
  }

  if (blockId === BlockId.SNOW_BLOCK) {
    return [{ blockId: BlockId.SNOWBALL, count: 4 }];
  }

  // MC 1.17 multi-drop ores
  if (blockId === BlockId.COPPER_ORE || blockId === BlockId.DEEPSLATE_COPPER_ORE) {
    return [{ blockId: BlockId.RAW_COPPER, count: randInt(2, 5, rng) }];
  }
  if (blockId === BlockId.LAPIS_ORE || blockId === BlockId.DEEPSLATE_LAPIS_ORE) {
    return [{ blockId: BlockId.LAPIS_LAZULI, count: randInt(4, 9, rng) }];
  }
  if (blockId === BlockId.REDSTONE_ORE || blockId === BlockId.DEEPSLATE_REDSTONE_ORE) {
    return [{ blockId: BlockId.REDSTONE_DUST, count: randInt(4, 5, rng) }];
  }
  if (blockId === BlockId.COAL_ORE || blockId === BlockId.DEEPSLATE_COAL_ORE) {
    return [{ blockId: BlockId.COAL, count: 1 }];
  }
  if (blockId === BlockId.IRON_ORE || blockId === BlockId.DEEPSLATE_IRON_ORE) {
    return [{ blockId: BlockId.RAW_IRON, count: 1 }];
  }
  if (blockId === BlockId.GOLD_ORE || blockId === BlockId.DEEPSLATE_GOLD_ORE) {
    return [{ blockId: BlockId.RAW_GOLD, count: 1 }];
  }
  if (blockId === BlockId.DIAMOND_ORE || blockId === BlockId.DEEPSLATE_DIAMOND_ORE) {
    return [{ blockId: BlockId.DIAMOND, count: 1 }];
  }
  if (blockId === BlockId.EMERALD_ORE || blockId === BlockId.DEEPSLATE_EMERALD_ORE) {
    return [{ blockId: BlockId.EMERALD, count: 1 }];
  }
  if (blockId === BlockId.STONE) {
    return [{ blockId: BlockId.COBBLESTONE, count: 1 }];
  }
  if (blockId === BlockId.DEEPSLATE) {
    return [{ blockId: BlockId.COBBLED_DEEPSLATE, count: 1 }];
  }
  if (blockId === BlockId.REDSTONE_LAMP_LIT) {
    return [{ blockId: BlockId.REDSTONE_LAMP, count: 1 }];
  }

  // Double slabs drop 2 single slabs
  if (isSlabBlock(blockId) && (meta & 0x03) === 2) {
    const dropId = def.dropId !== BlockId.AIR ? def.dropId : (blockId as BlockId);
    return [{ blockId: dropId, count: 2 }];
  }

  if (def.dropId === BlockId.AIR) {
    return [];
  }
  return [{ blockId: def.dropId, count: 1 }];
}

/**
 * Computes effective Survival mining speed multiplier for breaking `blockId` with `heldToolId`.
 * Incorporates:
 * - Matching preferred tool `speedMult` (Wood 2×, Stone 4×, Copper 5×, Iron 6×, Diamond 8×, Gold 12×, Shears 15×)
 * - MC 1.17 wrong-tool harvest penalty (`÷ 3.33`) when `!canHarvestBlock`
 * - Status effect multiplier (`miningSpeedBuffMult` from Haste / Conduit Power / Mining Fatigue)
 * - Underwater (`× 0.2`) and mid-air (`× 0.2`) penalties
 */
export function getMiningSpeedMultiplier(
  blockId: BlockId | number,
  heldToolId: BlockId | number = BlockId.AIR,
  miningSpeedBuffMult = 1.0,
  inWater = false,
  onGround = true,
): number {
  const def = getBlockDef(blockId);
  const tool = getToolProps(heldToolId);

  let speed = 1.0;
  if (tool) {
    if (def.preferredTool && tool.kind === def.preferredTool) {
      speed = tool.speedMult;
    } else if (
      tool.kind === 'shears' &&
      (isLeavesBlock(blockId) || isWoolBlock(blockId) || blockId === BlockId.COBWEB)
    ) {
      speed = isWoolBlock(blockId) ? 5.0 : 15.0;
    } else if (tool.kind === 'sword' && blockId === BlockId.COBWEB) {
      speed = 15.0;
    }
  }

  // MC 1.17 wrong-tool / insufficient-tier penalty (3.33× slower)
  if (!canHarvestBlock(blockId, heldToolId)) {
    speed /= 3.3333;
  }

  speed *= Math.max(0.005, miningSpeedBuffMult);

  if (inWater) {
    speed *= 0.2;
  }
  if (!onGround) {
    speed *= 0.2;
  }

  return Math.max(0.01, speed);
}
