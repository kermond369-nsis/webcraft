/**
 * Minecraft 1.17 Item-Only Catalog Definitions (IDs 256..435):
 * - Materials, Raw Ores, Ingots, Gems & Brewing Ingredients (256..292)
 * - Full Tool & Weapon Tiers, Utility Gear, Buckets & Music Discs (300..347)
 * - Full Armor Tiers (Leather/Iron/Gold/Diamond, 350..364; Leather Boots locked at 109)
 * - Foods (380..400; Glow Berries locked at 107)
 * - Drinkable Potions (420..435)
 *
 * All entries set `isItemOnly: true` and render crisp procedural 48×48 icons without
 * consuming GPU `DataArrayTexture` layers (keeping `TEXTURE_COUNT <= 256`).
 */

import type { BlockCategory } from '../../core/types';
import {
  BlockId,
  TextureId,
  type ArmorProps,
  type BlockDef,
  type FoodProps,
  type ToolProps,
} from '../BlockRegistry';

function makeItem(
  id: BlockId,
  name: string,
  displayName: string,
  category: BlockCategory,
  fallbackTex: TextureId,
  extra: Partial<Pick<BlockDef, 'maxStack' | 'toolProps' | 'armorProps' | 'foodProps' | 'fuelTicks'>> = {},
): BlockDef {
  return {
    id,
    name,
    displayName,
    shape: 'cube',
    category,
    isItemOnly: true,
    maxStack: extra.maxStack ?? 64,
    solid: false,
    opaque: false,
    translucent: false,
    selectable: false,
    lightEmission: 0,
    lightFilter: 0,
    hardness: 0,
    dropId: BlockId.AIR,
    textures: { top: fallbackTex, bottom: fallbackTex, side: fallbackTex },
    conductive: false,
    movableByPiston: false,
    ...(extra.toolProps ? { toolProps: extra.toolProps } : {}),
    ...(extra.armorProps ? { armorProps: extra.armorProps } : {}),
    ...(extra.foodProps ? { foodProps: extra.foodProps } : {}),
    ...(extra.fuelTicks !== undefined ? { fuelTicks: extra.fuelTicks } : {}),
  };
}

function makeTool(
  id: BlockId,
  name: string,
  displayName: string,
  fallbackTex: TextureId,
  toolProps: ToolProps,
  category: BlockCategory = 'tools',
  fuelTicks?: number,
): BlockDef {
  return makeItem(id, name, displayName, category, fallbackTex, {
    maxStack: 1,
    toolProps,
    ...(fuelTicks !== undefined ? { fuelTicks } : {}),
  });
}

function makeArmor(
  id: BlockId,
  name: string,
  displayName: string,
  fallbackTex: TextureId,
  armorProps: ArmorProps,
): BlockDef {
  return makeItem(id, name, displayName, 'combat', fallbackTex, {
    maxStack: 1,
    armorProps,
  });
}

function makeFood(
  id: BlockId,
  name: string,
  displayName: string,
  fallbackTex: TextureId,
  foodProps: FoodProps,
  maxStack: number = 64,
): BlockDef {
  return makeItem(id, name, displayName, 'food', fallbackTex, {
    maxStack,
    foodProps,
  });
}

function makePotion(
  id: BlockId,
  name: string,
  displayName: string,
  effects?: FoodProps['effects'],
): BlockDef {
  return makeItem(id, name, displayName, 'brewing', TextureId.WATER, {
    maxStack: 1,
    foodProps: {
      nutrition: 0,
      saturationMod: 0,
      alwaysEdible: true,
      isDrink: true,
      returnItem: BlockId.GLASS_BOTTLE,
      ...(effects ? { effects } : {}),
    },
  });
}

export function buildItemCatalogDefs(): BlockDef[] {
  return [
    // =========================================================================
    // Materials, Ores, Ingots, Gems & Brewing Ingredients (256..292)
    // =========================================================================
    makeItem(BlockId.STICK, 'stick', '木棍', 'materials', TextureId.OAK_PLANKS, { fuelTicks: 100 }),
    makeItem(BlockId.COAL, 'coal', '煤炭', 'materials', TextureId.COAL_BLOCK, { fuelTicks: 1600 }),
    makeItem(BlockId.CHARCOAL, 'charcoal', '木炭', 'materials', TextureId.COAL_BLOCK, { fuelTicks: 1600 }),
    makeItem(BlockId.RAW_IRON, 'raw_iron', '粗铁', 'materials', TextureId.RAW_IRON_BLOCK),
    makeItem(BlockId.RAW_GOLD, 'raw_gold', '粗金', 'materials', TextureId.RAW_GOLD_BLOCK),
    makeItem(BlockId.IRON_INGOT, 'iron_ingot', '铁锭', 'materials', TextureId.IRON_BLOCK),
    makeItem(BlockId.GOLD_INGOT, 'gold_ingot', '金锭', 'materials', TextureId.GOLD_BLOCK),
    makeItem(BlockId.DIAMOND, 'diamond', '钻石', 'materials', TextureId.DIAMOND_BLOCK),
    makeItem(BlockId.EMERALD, 'emerald', '绿宝石', 'materials', TextureId.EMERALD_BLOCK),
    makeItem(BlockId.LAPIS_LAZULI, 'lapis_lazuli', '青金石', 'materials', TextureId.LAPIS_BLOCK),
    makeItem(BlockId.QUARTZ, 'quartz', '下界石英', 'materials', TextureId.QUARTZ_BLOCK),
    makeItem(BlockId.FLINT, 'flint', '燧石', 'materials', TextureId.GRAVEL),
    makeItem(BlockId.STRING, 'string', '线', 'materials', TextureId.COBWEB),
    makeItem(BlockId.FEATHER, 'feather', '羽毛', 'materials', TextureId.WHITE_WOOL),
    makeItem(BlockId.LEATHER, 'leather', '皮革', 'materials', TextureId.DIRT),
    makeItem(BlockId.CLAY_BALL, 'clay_ball', '黏土球', 'materials', TextureId.CLAY),
    makeItem(BlockId.BRICK_ITEM, 'brick', '红砖', 'materials', TextureId.BRICKS),
    makeItem(BlockId.PAPER, 'paper', '纸', 'materials', TextureId.WHITE_WOOL),
    makeItem(BlockId.BOOK, 'book', '书', 'materials', TextureId.BOOKSHELF),
    makeItem(BlockId.SLIMEBALL, 'slimeball', '粘液球', 'materials', TextureId.SLIME_BLOCK),
    makeItem(BlockId.BONE, 'bone', '骨头', 'materials', TextureId.CALCITE),
    makeItem(BlockId.BONE_MEAL, 'bone_meal', '骨粉', 'materials', TextureId.CALCITE),
    makeItem(BlockId.GUNPOWDER, 'gunpowder', '火药', 'materials', TextureId.GRAVEL),
    makeItem(BlockId.GLOWSTONE_DUST, 'glowstone_dust', '荧石粉', 'materials', TextureId.GLOWSTONE),
    makeItem(BlockId.GLOW_INK_SAC, 'glow_ink_sac', '荧光墨囊', 'materials', TextureId.GLOW_LICHEN),
    makeItem(BlockId.SUGAR, 'sugar', '糖', 'brewing', TextureId.SNOW_BLOCK),
    makeItem(BlockId.GLASS_BOTTLE, 'glass_bottle', '玻璃瓶', 'brewing', TextureId.GLASS),
    makeItem(BlockId.NETHER_WART, 'nether_wart', '下界疣', 'brewing', TextureId.RED_WOOL),
    makeItem(BlockId.BLAZE_POWDER, 'blaze_powder', '烈焰粉', 'brewing', TextureId.LAVA),
    makeItem(BlockId.GHAST_TEAR, 'ghast_tear', '恶魂之泪', 'brewing', TextureId.SNOW_BLOCK),
    makeItem(BlockId.MAGMA_CREAM, 'magma_cream', '岩浆膏', 'brewing', TextureId.MAGMA_BLOCK),
    makeItem(BlockId.GLISTERING_MELON, 'glistering_melon_slice', '闪烁的西瓜片', 'brewing', TextureId.MELON_SIDE),
    makeItem(BlockId.FERMENTED_SPIDER_EYE, 'fermented_spider_eye', '发酵蛛眼', 'brewing', TextureId.RED_WOOL),
    makeItem(BlockId.PHANTOM_MEMBRANE, 'phantom_membrane', '幻翼膜', 'brewing', TextureId.CALCITE),
    makeItem(BlockId.PUFFERFISH, 'pufferfish', '河豚', 'brewing', TextureId.YELLOW_WOOL, {
      foodProps: {
        nutrition: 1,
        saturationMod: 0.1,
        effects: [
          { id: 'hunger', durationTicks: 300, amplifier: 2 },
          { id: 'nausea', durationTicks: 300, amplifier: 0 },
          { id: 'poison', durationTicks: 1200, amplifier: 3 },
        ],
      },
    }),
    makeItem(BlockId.WHEAT_SEEDS, 'wheat_seeds', '小麦种子', 'materials', TextureId.WHEAT_STAGE_0),
    makeItem(BlockId.WHEAT, 'wheat', '小麦', 'materials', TextureId.HAY_BALE_SIDE),

    // =========================================================================
    // Full Tool & Weapon Tiers (300..324)
    // =========================================================================
    // Wood (tier 1, speed 2.0, fuel 200)
    makeTool(BlockId.WOODEN_PICKAXE, 'wooden_pickaxe', '木镐', TextureId.OAK_PLANKS, { kind: 'pickaxe', tier: 1, speedMult: 2.0, attackDamage: 2 }, 'tools', 200),
    makeTool(BlockId.WOODEN_AXE, 'wooden_axe', '木斧', TextureId.OAK_PLANKS, { kind: 'axe', tier: 1, speedMult: 2.0, attackDamage: 7 }, 'tools', 200),
    makeTool(BlockId.WOODEN_SHOVEL, 'wooden_shovel', '木锹', TextureId.OAK_PLANKS, { kind: 'shovel', tier: 1, speedMult: 2.0, attackDamage: 2.5 }, 'tools', 200),
    makeTool(BlockId.WOODEN_SWORD, 'wooden_sword', '木剑', TextureId.OAK_PLANKS, { kind: 'sword', tier: 1, speedMult: 1.5, attackDamage: 4 }, 'combat', 200),
    makeTool(BlockId.WOODEN_HOE, 'wooden_hoe', '木锄', TextureId.OAK_PLANKS, { kind: 'hoe', tier: 1, speedMult: 2.0, attackDamage: 1 }, 'tools', 200),

    // Stone (tier 2, speed 4.0)
    makeTool(BlockId.STONE_PICKAXE, 'stone_pickaxe', '石镐', TextureId.COBBLESTONE, { kind: 'pickaxe', tier: 2, speedMult: 4.0, attackDamage: 3 }),
    makeTool(BlockId.STONE_AXE, 'stone_axe', '石斧', TextureId.COBBLESTONE, { kind: 'axe', tier: 2, speedMult: 4.0, attackDamage: 9 }),
    makeTool(BlockId.STONE_SHOVEL, 'stone_shovel', '石锹', TextureId.COBBLESTONE, { kind: 'shovel', tier: 2, speedMult: 4.0, attackDamage: 3.5 }),
    makeTool(BlockId.STONE_SWORD, 'stone_sword', '石剑', TextureId.COBBLESTONE, { kind: 'sword', tier: 2, speedMult: 1.5, attackDamage: 5 }, 'combat'),
    makeTool(BlockId.STONE_HOE, 'stone_hoe', '石锄', TextureId.COBBLESTONE, { kind: 'hoe', tier: 2, speedMult: 4.0, attackDamage: 1 }),

    // Iron (tier 3, speed 6.0)
    makeTool(BlockId.IRON_PICKAXE, 'iron_pickaxe', '铁镐', TextureId.IRON_BLOCK, { kind: 'pickaxe', tier: 3, speedMult: 6.0, attackDamage: 4 }),
    makeTool(BlockId.IRON_AXE, 'iron_axe', '铁斧', TextureId.IRON_BLOCK, { kind: 'axe', tier: 3, speedMult: 6.0, attackDamage: 9 }),
    makeTool(BlockId.IRON_SHOVEL, 'iron_shovel', '铁锹', TextureId.IRON_BLOCK, { kind: 'shovel', tier: 3, speedMult: 6.0, attackDamage: 4.5 }),
    makeTool(BlockId.IRON_SWORD, 'iron_sword', '铁剑', TextureId.IRON_BLOCK, { kind: 'sword', tier: 3, speedMult: 1.5, attackDamage: 6 }, 'combat'),
    makeTool(BlockId.IRON_HOE, 'iron_hoe', '铁锄', TextureId.IRON_BLOCK, { kind: 'hoe', tier: 3, speedMult: 6.0, attackDamage: 1 }),

    // Gold (tier 1 harvest level, speed 12.0!)
    makeTool(BlockId.GOLDEN_PICKAXE, 'golden_pickaxe', '金镐', TextureId.GOLD_BLOCK, { kind: 'pickaxe', tier: 1, speedMult: 12.0, attackDamage: 2 }),
    makeTool(BlockId.GOLDEN_AXE, 'golden_axe', '金斧', TextureId.GOLD_BLOCK, { kind: 'axe', tier: 1, speedMult: 12.0, attackDamage: 7 }),
    makeTool(BlockId.GOLDEN_SHOVEL, 'golden_shovel', '金锹', TextureId.GOLD_BLOCK, { kind: 'shovel', tier: 1, speedMult: 12.0, attackDamage: 2.5 }),
    makeTool(BlockId.GOLDEN_SWORD, 'golden_sword', '金剑', TextureId.GOLD_BLOCK, { kind: 'sword', tier: 1, speedMult: 1.5, attackDamage: 4 }, 'combat'),
    makeTool(BlockId.GOLDEN_HOE, 'golden_hoe', '金锄', TextureId.GOLD_BLOCK, { kind: 'hoe', tier: 1, speedMult: 12.0, attackDamage: 1 }),

    // Diamond (tier 4, speed 8.0)
    makeTool(BlockId.DIAMOND_PICKAXE, 'diamond_pickaxe', '钻石镐', TextureId.DIAMOND_BLOCK, { kind: 'pickaxe', tier: 4, speedMult: 8.0, attackDamage: 5 }),
    makeTool(BlockId.DIAMOND_AXE, 'diamond_axe', '钻石斧', TextureId.DIAMOND_BLOCK, { kind: 'axe', tier: 4, speedMult: 8.0, attackDamage: 9 }),
    makeTool(BlockId.DIAMOND_SHOVEL, 'diamond_shovel', '钻石锹', TextureId.DIAMOND_BLOCK, { kind: 'shovel', tier: 4, speedMult: 8.0, attackDamage: 5.5 }),
    makeTool(BlockId.DIAMOND_SWORD, 'diamond_sword', '钻石剑', TextureId.DIAMOND_BLOCK, { kind: 'sword', tier: 4, speedMult: 1.5, attackDamage: 7 }, 'combat'),
    makeTool(BlockId.DIAMOND_HOE, 'diamond_hoe', '钻石锄', TextureId.DIAMOND_BLOCK, { kind: 'hoe', tier: 4, speedMult: 8.0, attackDamage: 1 }),

    // =========================================================================
    // Utility Tools, Ranged Weapons, Buckets & Music Discs (325..347)
    // =========================================================================
    makeTool(BlockId.SHEARS, 'shears', '剪刀', TextureId.IRON_BLOCK, { kind: 'shears', tier: 1, speedMult: 15.0, attackDamage: 1 }),
    makeItem(BlockId.BOW, 'bow', '弓', 'combat', TextureId.OAK_PLANKS, { maxStack: 1 }),
    makeItem(BlockId.ARROW, 'arrow', '箭', 'combat', TextureId.OAK_PLANKS, { maxStack: 64 }),
    makeItem(BlockId.SNOWBALL, 'snowball', '雪球', 'combat', TextureId.SNOW_BLOCK, { maxStack: 16 }),
    makeItem(BlockId.CLOCK, 'clock', '时钟', 'tools', TextureId.GOLD_BLOCK, { maxStack: 64 }),
    makeItem(BlockId.COMPASS, 'compass', '指南针', 'tools', TextureId.IRON_BLOCK, { maxStack: 64 }),
    makeItem(BlockId.SHIELD, 'shield', '盾牌', 'combat', TextureId.OAK_PLANKS, { maxStack: 1 }),

    makeItem(BlockId.BUCKET, 'bucket', '铁桶', 'tools', TextureId.IRON_BLOCK, { maxStack: 16 }),
    makeItem(BlockId.WATER_BUCKET, 'water_bucket', '水桶', 'tools', TextureId.WATER, { maxStack: 1 }),
    makeItem(BlockId.LAVA_BUCKET, 'lava_bucket', '岩浆桶', 'tools', TextureId.LAVA, { maxStack: 1, fuelTicks: 20000 }),
    makeItem(BlockId.POWDER_SNOW_BUCKET, 'powder_snow_bucket', '细雪桶', 'tools', TextureId.POWDER_SNOW, { maxStack: 1 }),
    makeItem(BlockId.MILK_BUCKET, 'milk_bucket', '奶桶', 'food', TextureId.SNOW_BLOCK, {
      maxStack: 1,
      foodProps: {
        nutrition: 0,
        saturationMod: 0,
        alwaysEdible: true,
        isDrink: true,
        returnItem: BlockId.BUCKET,
      },
    }),

    makeItem(BlockId.MUSIC_DISC_CAT, 'music_disc_cat', '音乐唱片 - Cat', 'materials', TextureId.GREEN_WOOL, { maxStack: 1 }),
    makeItem(BlockId.MUSIC_DISC_BLOCKS, 'music_disc_blocks', '音乐唱片 - Blocks', 'materials', TextureId.RED_WOOL, { maxStack: 1 }),
    makeItem(BlockId.MUSIC_DISC_PIGSTEP, 'music_disc_pigstep', '音乐唱片 - Pigstep', 'materials', TextureId.GOLD_BLOCK, { maxStack: 1 }),

    // =========================================================================
    // Full Armor Tiers (350..364; LEATHER_BOOTS locked at 109)
    // =========================================================================
    makeArmor(BlockId.LEATHER_HELMET, 'leather_helmet', '皮革头盔', TextureId.DIRT, { slot: 0, defense: 1, toughness: 0, material: 'leather', preventsFreeze: true }),
    makeArmor(BlockId.LEATHER_CHESTPLATE, 'leather_chestplate', '皮革胸甲', TextureId.DIRT, { slot: 1, defense: 3, toughness: 0, material: 'leather', preventsFreeze: true }),
    makeArmor(BlockId.LEATHER_LEGGINGS, 'leather_leggings', '皮革护腿', TextureId.DIRT, { slot: 2, defense: 2, toughness: 0, material: 'leather', preventsFreeze: true }),

    makeArmor(BlockId.IRON_HELMET, 'iron_helmet', '铁头盔', TextureId.IRON_BLOCK, { slot: 0, defense: 2, toughness: 0, material: 'iron' }),
    makeArmor(BlockId.IRON_CHESTPLATE, 'iron_chestplate', '铁胸甲', TextureId.IRON_BLOCK, { slot: 1, defense: 6, toughness: 0, material: 'iron' }),
    makeArmor(BlockId.IRON_LEGGINGS, 'iron_leggings', '铁护腿', TextureId.IRON_BLOCK, { slot: 2, defense: 5, toughness: 0, material: 'iron' }),
    makeArmor(BlockId.IRON_BOOTS, 'iron_boots', '铁靴子', TextureId.IRON_BLOCK, { slot: 3, defense: 2, toughness: 0, material: 'iron' }),

    makeArmor(BlockId.GOLDEN_HELMET, 'golden_helmet', '金头盔', TextureId.GOLD_BLOCK, { slot: 0, defense: 2, toughness: 0, material: 'gold' }),
    makeArmor(BlockId.GOLDEN_CHESTPLATE, 'golden_chestplate', '金胸甲', TextureId.GOLD_BLOCK, { slot: 1, defense: 5, toughness: 0, material: 'gold' }),
    makeArmor(BlockId.GOLDEN_LEGGINGS, 'golden_leggings', '金护腿', TextureId.GOLD_BLOCK, { slot: 2, defense: 3, toughness: 0, material: 'gold' }),
    makeArmor(BlockId.GOLDEN_BOOTS, 'golden_boots', '金靴子', TextureId.GOLD_BLOCK, { slot: 3, defense: 1, toughness: 0, material: 'gold' }),

    makeArmor(BlockId.DIAMOND_HELMET, 'diamond_helmet', '钻石头盔', TextureId.DIAMOND_BLOCK, { slot: 0, defense: 3, toughness: 2, material: 'diamond' }),
    makeArmor(BlockId.DIAMOND_CHESTPLATE, 'diamond_chestplate', '钻石胸甲', TextureId.DIAMOND_BLOCK, { slot: 1, defense: 8, toughness: 2, material: 'diamond' }),
    makeArmor(BlockId.DIAMOND_LEGGINGS, 'diamond_leggings', '钻石护腿', TextureId.DIAMOND_BLOCK, { slot: 2, defense: 6, toughness: 2, material: 'diamond' }),
    makeArmor(BlockId.DIAMOND_BOOTS, 'diamond_boots', '钻石靴子', TextureId.DIAMOND_BLOCK, { slot: 3, defense: 3, toughness: 2, material: 'diamond' }),

    // =========================================================================
    // Foods (380..400; GLOW_BERRIES locked at 107)
    // =========================================================================
    makeFood(BlockId.APPLE, 'apple', '苹果', TextureId.RED_WOOL, { nutrition: 4, saturationMod: 0.3 }),
    makeFood(BlockId.GOLDEN_APPLE, 'golden_apple', '金苹果', TextureId.GOLD_BLOCK, {
      nutrition: 4,
      saturationMod: 1.2,
      alwaysEdible: true,
      effects: [
        { id: 'regeneration', durationTicks: 100, amplifier: 1 },
        { id: 'absorption', durationTicks: 2400, amplifier: 0 },
      ],
    }),
    makeFood(BlockId.ENCHANTED_GOLDEN_APPLE, 'enchanted_golden_apple', '附魔金苹果', TextureId.GOLD_BLOCK, {
      nutrition: 4,
      saturationMod: 1.2,
      alwaysEdible: true,
      effects: [
        { id: 'regeneration', durationTicks: 400, amplifier: 1 },
        { id: 'absorption', durationTicks: 2400, amplifier: 3 },
        { id: 'resistance', durationTicks: 6000, amplifier: 0 },
        { id: 'fire_resistance', durationTicks: 6000, amplifier: 0 },
      ],
    }),
    makeFood(BlockId.BREAD, 'bread', '面包', TextureId.HAY_BALE_SIDE, { nutrition: 5, saturationMod: 0.6 }),
    makeFood(BlockId.CARROT, 'carrot', '胡萝卜', TextureId.PUMPKIN_SIDE, { nutrition: 3, saturationMod: 0.6 }),
    makeFood(BlockId.GOLDEN_CARROT, 'golden_carrot', '金胡萝卜', TextureId.GOLD_BLOCK, { nutrition: 6, saturationMod: 1.2 }),
    makeFood(BlockId.POTATO, 'potato', '马铃薯', TextureId.SAND, { nutrition: 1, saturationMod: 0.3 }),
    makeFood(BlockId.BAKED_POTATO, 'baked_potato', '烤马铃薯', TextureId.HAY_BALE_SIDE, { nutrition: 5, saturationMod: 0.6 }),
    makeFood(BlockId.MELON_SLICE, 'melon_slice', '西瓜片', TextureId.MELON_SIDE, { nutrition: 2, saturationMod: 0.3 }),
    makeFood(BlockId.SWEET_BERRIES, 'sweet_berries', '甜浆果', TextureId.RED_WOOL, { nutrition: 2, saturationMod: 0.2 }),
    makeFood(BlockId.RAW_BEEF, 'raw_beef', '生牛肉', TextureId.RED_WOOL, { nutrition: 3, saturationMod: 0.3 }),
    makeFood(BlockId.COOKED_BEEF, 'cooked_beef', '熟牛排', TextureId.DIRT, { nutrition: 8, saturationMod: 0.8 }),
    makeFood(BlockId.RAW_PORKCHOP, 'raw_porkchop', '生猪排', TextureId.RED_WOOL, { nutrition: 3, saturationMod: 0.3 }),
    makeFood(BlockId.COOKED_PORKCHOP, 'cooked_porkchop', '熟猪排', TextureId.HAY_BALE_SIDE, { nutrition: 8, saturationMod: 0.8 }),
    makeFood(BlockId.RAW_CHICKEN, 'raw_chicken', '生鸡肉', TextureId.SAND, {
      nutrition: 2,
      saturationMod: 0.3,
      effects: [{ id: 'hunger', durationTicks: 600, amplifier: 0, chance: 0.3 }],
    }),
    makeFood(BlockId.COOKED_CHICKEN, 'cooked_chicken', '熟鸡肉', TextureId.HAY_BALE_SIDE, { nutrition: 6, saturationMod: 0.6 }),
    makeFood(BlockId.COOKIE, 'cookie', '曲奇', TextureId.OAK_PLANKS, { nutrition: 2, saturationMod: 0.2 }),
    makeFood(BlockId.PUMPKIN_PIE, 'pumpkin_pie', '南瓜派', TextureId.PUMPKIN_SIDE, { nutrition: 8, saturationMod: 0.3 }),
    makeFood(BlockId.HONEY_BOTTLE, 'honey_bottle', '蜂蜜瓶', TextureId.HONEY_BLOCK, {
      nutrition: 6,
      saturationMod: 0.1,
      alwaysEdible: true,
      isDrink: true,
      returnItem: BlockId.GLASS_BOTTLE,
    }, 16),
    makeFood(BlockId.ROTTEN_FLESH, 'rotten_flesh', '腐肉', TextureId.DIRT, {
      nutrition: 4,
      saturationMod: 0.1,
      effects: [{ id: 'hunger', durationTicks: 600, amplifier: 0, chance: 0.8 }],
    }),
    makeFood(BlockId.SPIDER_EYE, 'spider_eye', '蜘蛛眼', TextureId.RED_WOOL, {
      nutrition: 2,
      saturationMod: 0.8,
      effects: [{ id: 'poison', durationTicks: 100, amplifier: 0, chance: 1.0 }],
    }),

    // =========================================================================
    // Drinkable Potions (420..435)
    // =========================================================================
    makePotion(BlockId.WATER_BOTTLE, 'water_bottle', '水瓶'),
    makePotion(BlockId.AWKWARD_POTION, 'awkward_potion', '粗制药水'),
    makePotion(BlockId.POTION_HEALING, 'potion_healing', '治疗药水', [
      { id: 'instant_health', durationTicks: 1, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_REGENERATION, 'potion_regeneration', '再生药水', [
      { id: 'regeneration', durationTicks: 900, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_SWIFTNESS, 'potion_swiftness', '迅捷药水', [
      { id: 'speed', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_LEAPING, 'potion_leaping', '跳跃药水', [
      { id: 'jump_boost', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_STRENGTH, 'potion_strength', '力量药水', [
      { id: 'strength', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_FIRE_RESISTANCE, 'potion_fire_resistance', '抗火药水', [
      { id: 'fire_resistance', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_WATER_BREATHING, 'potion_water_breathing', '水肺药水', [
      { id: 'water_breathing', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_NIGHT_VISION, 'potion_night_vision', '夜视药水', [
      { id: 'night_vision', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_SLOW_FALLING, 'potion_slow_falling', '缓降药水', [
      { id: 'slow_falling', durationTicks: 1800, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_INVISIBILITY, 'potion_invisibility', '隐身药水', [
      { id: 'invisibility', durationTicks: 3600, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_TURTLE_MASTER, 'potion_turtle_master', '神龟药水', [
      { id: 'slowness', durationTicks: 400, amplifier: 3 },
      { id: 'resistance', durationTicks: 400, amplifier: 2 },
    ]),
    makePotion(BlockId.POTION_POISON, 'potion_poison', '剧毒药水', [
      { id: 'poison', durationTicks: 900, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_WEAKNESS, 'potion_weakness', '虚弱药水', [
      { id: 'weakness', durationTicks: 1800, amplifier: 0 },
    ]),
    makePotion(BlockId.POTION_SLOWNESS, 'potion_slowness', '迟缓药水', [
      { id: 'slowness', durationTicks: 1800, amplifier: 0 },
    ]),
  ];
}
