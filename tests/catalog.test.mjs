import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import { createServer } from 'vite';

// One shared Vite server keeps the catalog suite fast and independent of network/ports.
const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const registry = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
const validation = await vite.ssrLoadModule('/src/voxel/blocks/CatalogValidation.ts');
const crafting = await vite.ssrLoadModule('/src/systems/crafting/CraftingSystem.ts');

const {
  BlockId,
  TextureId,
  TEXTURE_COUNT,
  BLOCK_DEFS,
  getAllPlaceableBlocks,
  getAllCatalogEntries,
  getBlockDef,
  getMaxStackSize,
} = registry;
const {
  BLOCK_CATEGORIES,
  RECIPE_CATEGORIES,
  CatalogValidationError,
  readNumericEnumMembers,
  collectBlockCatalogIssues,
  assertValidBlockCatalog,
  collectRecipeCatalogIssues,
  assertValidRecipes,
} = validation;
const { CRAFTING_RECIPES, getRecipeById, getSmeltingResult } = crafting;

const defs = Object.values(BLOCK_DEFS).sort((a, b) => a.id - b.id);
const baseCatalogInput = {
  blockIdEnum: BlockId,
  textureIdEnum: TextureId,
  textureCount: TEXTURE_COUNT,
  defs,
};

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function hashEnum(enumObject) {
  return sha256(
    readNumericEnumMembers(enumObject)
      .map((member) => `${member.value}:${member.name}`)
      .join('\n'),
  );
}

function hashDefinitions(definitions) {
  return sha256(
    definitions
      .map(
        (def) =>
          `${def.id}:${def.name}:${def.shape}:${def.category ?? ''}:` +
          `${def.isItemOnly ? 'item' : 'block'}:${def.maxStack ?? 'default'}`,
      )
      .sort()
      .join('\n'),
  );
}

function hashRecipes(recipes) {
  return sha256(
    recipes
      .map((recipe) => {
        const ingredients = recipe.ingredients
          .map(
            (ingredient) =>
              `${ingredient.blockId}x${ingredient.count}` +
              `${ingredient.acceptAnyOf ? `[${ingredient.acceptAnyOf.join(',')}]` : ''}`,
          )
          .join('+');
        const table = recipe.requiresCraftingTable === true ? 'table' : 'pocket';
        const mode = recipe.isSmeltingOnly === true ? 'smelt' : 'craft';
        return `${recipe.id}:${recipe.category}:${table}:${mode}:${ingredients}->${recipe.output.blockId}x${recipe.output.count}`;
      })
      .sort()
      .join('\n'),
  );
}

test('current block/item registry and persistent IDs pass every catalog invariant', () => {
  assert.deepEqual(collectBlockCatalogIssues(baseCatalogInput), []);
  assert.doesNotThrow(() => assertValidBlockCatalog(baseCatalogInput));

  // Changing any existing persistent ID/name requires an intentional baseline update here.
  assert.equal(readNumericEnumMembers(BlockId).length, 369);
  assert.equal(readNumericEnumMembers(TextureId).length, 238);
  assert.equal(hashEnum(BlockId), '5291578d844f5e06b17ec61ed21fb49c1bb3c68c47fbc35c3ca3e062991b74d6');
  assert.equal(hashEnum(TextureId), '203f24da89ae4931307e1e4998fbe4fa5c742a20b218650717e3180766cb6846');
  assert.equal(hashDefinitions(defs), 'c6e75d4a84c02b1a1c82380ebcaf4308d9234f90148b0d5a272b89e1b34b9586');

  // Locked save/gameplay IDs called out by existing storage and gameplay code.
  assert.equal(BlockId.AIR, 0);
  assert.equal(BlockId.STONE, 3);
  assert.equal(BlockId.REDSTONE_DUST, 22);
  assert.equal(BlockId.COPPER_BLOCK, 46);
  assert.equal(BlockId.CANDLE, 92);
  assert.equal(BlockId.RAW_COPPER, 100);
  assert.equal(BlockId.LEATHER_BOOTS, 109);
  assert.equal(BlockId.RED_BED, 144);
  assert.equal(BlockId.BIRCH_LOG, 200);
  assert.equal(BlockId.STICK, 256);
  assert.equal(BlockId.IRON_PICKAXE, 310);
  assert.equal(BlockId.DIAMOND_PICKAXE, 320);
  assert.equal(BlockId.AWKWARD_POTION, 421);
  assert.equal(BlockId.POTION_SLOWNESS, 435);
  assert.equal(TextureId.GRASS_TOP, 0);
  assert.equal(TextureId.MELON_SIDE, 240);
  assert.equal(TEXTURE_COUNT, 241);

  assert.equal(defs.length, 369);
  assert.equal(getAllPlaceableBlocks().length, 220);
  assert.equal(getAllCatalogEntries().length, 360);
  assert.equal(defs.filter((def) => def.isItemOnly === true).length, 140);
  assert.equal(defs.filter((def) => def.hiddenFromCatalog === true).length, 9);

  assert.equal(getMaxStackSize(BlockId.DIAMOND_PICKAXE), 1);
  assert.equal(getMaxStackSize(BlockId.DIAMOND_HELMET), 1);
  assert.equal(getMaxStackSize(BlockId.POTION_HEALING), 1);
  assert.equal(getMaxStackSize(BlockId.SNOWBALL), 16);
  assert.equal(getMaxStackSize(BlockId.BUCKET), 16);
  assert.equal(getMaxStackSize(BlockId.HONEY_BOTTLE), 16);
  assert.equal(getMaxStackSize(BlockId.RED_BED), 1);
  assert.equal(getMaxStackSize(BlockId.STONE), 64);
  assert.equal(getBlockDef(65535), getBlockDef(BlockId.AIR));
});

test('placeable and creative catalog membership follows category and visibility rules', () => {
  const placeableIds = new Set(getAllPlaceableBlocks().map((def) => def.id));
  const catalogIds = new Set(getAllCatalogEntries().map((def) => def.id));
  const excludedBlocks = new Set([
    BlockId.AIR,
    BlockId.BEDROCK,
    BlockId.WATER,
    BlockId.LAVA,
    BlockId.FIRE,
  ]);

  for (const def of defs) {
    const visible = def.hiddenFromCatalog !== true;
    const isBlock = def.isItemOnly !== true;
    assert.equal(placeableIds.has(def.id), visible && isBlock && !excludedBlocks.has(def.id), def.name);
    assert.equal(catalogIds.has(def.id), visible && !excludedBlocks.has(def.id), def.name);
    assert.ok(BLOCK_CATEGORIES.includes(def.category), def.name);
    if (def.isItemOnly === true) {
      assert.equal(placeableIds.has(def.id), false, def.name);
    }
  }
  assert.equal(getAllCatalogEntries().length, getAllPlaceableBlocks().length + 140);

  const expectedDefinitions = {
    building: 64,
    redstone: 46,
    copper: 42,
    caves: 45,
    nature: 42,
    tools: 27,
    combat: 24,
    food: 22,
    materials: 30,
    brewing: 27,
  };
  const expectedPlaceable = {
    building: 64,
    redstone: 43,
    copper: 36,
    caves: 40,
    nature: 36,
    tools: 0,
    combat: 0,
    food: 0,
    materials: 0,
    brewing: 1,
  };
  for (const category of BLOCK_CATEGORIES) {
    assert.equal(defs.filter((def) => def.category === category).length, expectedDefinitions[category]);
    assert.equal(
      getAllPlaceableBlocks().filter((def) => def.category === category).length,
      expectedPlaceable[category],
    );
  }
});

test('block catalog validation rejects duplicates, illegal references, stack and texture faults', () => {
  const broken = structuredClone(defs);
  const byId = new Map(broken.map((def) => [def.id, def]));

  broken.push(structuredClone(byId.get(BlockId.STONE)));
  byId.get(BlockId.DIRT).textures.top = -1;
  byId.get(BlockId.DIRT).textures.north = TEXTURE_COUNT;
  byId.get(BlockId.DIRT).maxStack = 37;
  byId.get(BlockId.STONE_PICKAXE).maxStack = 64;
  byId.get(BlockId.DIAMOND_SWORD).dropId = 9999;
  byId.get(BlockId.APPLE).foodProps = {
    ...(byId.get(BlockId.APPLE).foodProps ?? {}),
    returnItem: 9999,
  };
  byId.get(BlockId.OAK_PLANKS).category = 'unknown_category';
  byId.get(BlockId.DIRT).shape = 'unknown_shape';
  byId.get(BlockId.COPPER_BLOCK).waxedVariantId = 9999;
  byId.get(BlockId.DIAMOND_PICKAXE).selectable = true;
  byId.get(BlockId.GRASS).lightEmission = 16;
  byId.get(BlockId.STONE).hardness = Number.NaN;
  byId.get(BlockId.OAK_DOOR).textures.east = TEXTURE_COUNT;

  const wideId = structuredClone(defs[0]);
  wideId.id = 70000;
  wideId.name = 'wide_id';
  broken.push(wideId);
  const unknownId = structuredClone(defs[0]);
  unknownId.id = 65000;
  unknownId.name = 'unlisted_id';
  broken.push(unknownId);

  const issues = collectBlockCatalogIssues({ ...baseCatalogInput, defs: broken });
  const codes = new Set(issues.map((issue) => issue.code));
  for (const expected of [
    'duplicate-definition-id',
    'duplicate-definition-name',
    'invalid-texture-face',
    'invalid-max-stack',
    'invalid-drop-reference',
    'invalid-food-return',
    'invalid-category',
    'invalid-shape',
    'invalid-copper-link',
    'invalid-item-only-flags',
    'invalid-light-level',
    'invalid-hardness',
    'invalid-block-id',
    'unknown-definition-id',
  ]) {
    assert.ok(codes.has(expected), `expected ${expected}, got ${Array.from(codes).join(', ')}`);
  }

  assert.throws(
    () => assertValidBlockCatalog({ ...baseCatalogInput, defs: broken }),
    (error) =>
      error instanceof CatalogValidationError &&
      error.name === 'CatalogValidationError' &&
      error.issues.length === issues.length &&
      error.message.includes('validation failed'),
  );

  const missingIssues = collectBlockCatalogIssues({
    ...baseCatalogInput,
    defs: defs.filter((def) => def.id !== BlockId.GRASS),
  });
  assert.ok(missingIssues.some((issue) => issue.code === 'missing-definition'));

  const enumIssues = collectBlockCatalogIssues({
    ...baseCatalogInput,
    blockIdEnum: { ...BlockId, DUPLICATE_STONE: BlockId.STONE },
    textureIdEnum: { ...TextureId, DUPLICATE_STONE_TEX: TextureId.STONE },
    textureCount: 257,
  });
  const enumCodes = new Set(enumIssues.map((issue) => issue.code));
  assert.ok(enumCodes.has('duplicate-block-id'));
  assert.ok(enumCodes.has('duplicate-texture-id'));
  assert.ok(enumCodes.has('invalid-texture-count'));
});

test('all current recipes pass ID, ingredient, output, stack and category checks', () => {
  assert.deepEqual(collectRecipeCatalogIssues(CRAFTING_RECIPES, defs), []);
  assert.doesNotThrow(() => assertValidRecipes(CRAFTING_RECIPES, defs));
  assert.equal(CRAFTING_RECIPES.length, 273);
  assert.equal(new Set(CRAFTING_RECIPES.map((recipe) => recipe.id)).size, 273);

  // Intentional recipe changes update this baseline; accidental ID/ingredient/output drift fails.
  assert.equal(
    hashRecipes(CRAFTING_RECIPES),
    '6fdfb48d7ed3d375ea669283660a3d65270f39c0ecdc0cd6d681b2167f53abe2',
  );

  const expectedRecipeCounts = {
    smelting: 21,
    copper: 45,
    building: 57,
    tools: 39,
    armor: 16,
    food: 9,
    brewing: 21,
    redstone: 46,
    caves: 19,
  };
  for (const category of RECIPE_CATEGORIES) {
    const count = CRAFTING_RECIPES.filter((recipe) => recipe.category === category).length;
    assert.equal(count, expectedRecipeCounts[category], category);
  }
  for (const recipe of CRAFTING_RECIPES) {
    assert.equal(getRecipeById(recipe.id), recipe);
  }
});

test('recipe validator rejects duplicate IDs, bad references, invalid counts and over-stacking', () => {
  const broken = structuredClone(CRAFTING_RECIPES);
  const byId = new Map(broken.map((recipe) => [recipe.id, recipe]));
  broken.push(structuredClone(CRAFTING_RECIPES[0]));
  byId.get('craft_diamond_pickaxe').output.count = 2;
  byId.get('craft_torch_coal').output.blockId = BlockId.AIR;
  byId.get('craft_bread').output.count = 0;
  byId.get('craft_cookie').ingredients[0].count = 0;
  byId.get('craft_golden_apple').ingredients[0].blockId = 9999;
  byId.get('craft_sticks_oak').ingredients[0].acceptAnyOf = [];
  byId.get('craft_redstone_torch').ingredients[1].acceptAnyOf.push(9999);
  byId.get('craft_piston').ingredients = [];
  byId.get('craft_lever').category = 'unknown_category';
  byId.get('smelt_glass').requiresCraftingTable = true;
  byId.get('craft_oak_button').id = 'Bad-ID!';
  broken.push(null);

  const issues = collectRecipeCatalogIssues(broken, defs);
  const codes = new Set(issues.map((issue) => issue.code));
  for (const expected of [
    'invalid-recipe',
    'duplicate-recipe-id',
    'invalid-recipe-id',
    'invalid-recipe-category',
    'invalid-recipe-flag',
    'invalid-ingredients',
    'unknown-ingredient-id',
    'invalid-ingredient-count',
    'invalid-ingredient-tag',
    'unknown-output-id',
    'invalid-output-count',
    'output-exceeds-stack',
  ]) {
    assert.ok(codes.has(expected), `expected ${expected}, got ${Array.from(codes).join(', ')}`);
  }
  assert.throws(
    () => assertValidRecipes(broken, defs),
    (error) =>
      error instanceof CatalogValidationError &&
      error.issues.length === issues.length &&
      error.issues.some((issue) => issue.path.includes('craft_diamond_pickaxe')),
  );
});

test('furnace, blast furnace and smoker tables reference valid IDs and match smelting recipes', () => {
  const smeltingRecipes = CRAFTING_RECIPES.filter((recipe) => recipe.category === 'smelting');
  assert.equal(smeltingRecipes.length, 21);

  let furnaceInputs = 0;
  for (const def of defs) {
    const result = getSmeltingResult(def.id, 'furnace');
    if (result !== null) furnaceInputs++;
    for (const kind of ['furnace', 'blast_furnace', 'smoker']) {
      const candidate = getSmeltingResult(def.id, kind);
      if (candidate === null) continue;
      assert.ok(result !== null);
      assert.equal(candidate.outputId, result.outputId);
      assert.equal(candidate.count, result.count);
      assert.ok(Number.isInteger(candidate.outputId) && candidate.outputId !== BlockId.AIR);
      assert.ok(candidate.outputId in BLOCK_DEFS);
      assert.ok(Number.isInteger(candidate.count) && candidate.count > 0);
      assert.ok(candidate.count <= getMaxStackSize(candidate.outputId));
    }
  }
  assert.equal(furnaceInputs, 34);

  for (const recipe of smeltingRecipes) {
    assert.equal(recipe.isSmeltingOnly, true);
    assert.equal(recipe.requiresCraftingTable, false);
    for (const ingredient of recipe.ingredients) {
      const result = getSmeltingResult(ingredient.blockId, 'furnace');
      assert.ok(result !== null, recipe.id);
      assert.equal(result.outputId, recipe.output.blockId, recipe.id);
      assert.equal(result.count, recipe.output.count, recipe.id);
    }
  }
});
