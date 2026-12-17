/**
 * Source-of-truth catalog statistics for README updates.
 *
 * Usage:
 *   node scripts/catalog-report.mjs          # Markdown tables
 *   node scripts/catalog-report.mjs --json   # machine-readable JSON
 *   node scripts/catalog-report.mjs --check  # validate and print a compact summary
 */

import { createServer } from 'vite';

const jsonMode = process.argv.includes('--json');
const checkMode = process.argv.includes('--check');

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

try {
  const registry = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');
  const validation = await vite.ssrLoadModule('/src/voxel/blocks/CatalogValidation.ts');
  const crafting = await vite.ssrLoadModule('/src/systems/crafting/CraftingSystem.ts');

  const defs = Object.values(registry.BLOCK_DEFS).sort((a, b) => a.id - b.id);
  validation.assertValidRecipes(crafting.CRAFTING_RECIPES, defs);

  if (checkMode) {
    console.log(
      `OK catalog: ${defs.length} block/item definitions, ` +
        `${registry.TEXTURE_COUNT} texture layers, ` +
        `${crafting.CRAFTING_RECIPES.length} recipes.`,
    );
  } else {
    const blockMembers = validation.readNumericEnumMembers(registry.BlockId);
    const textureMembers = validation.readNumericEnumMembers(registry.TextureId);
    const placeable = registry.getAllPlaceableBlocks();
    const catalog = registry.getAllCatalogEntries();
    const itemOnly = defs.filter((def) => def.isItemOnly === true);
    const hidden = defs.filter((def) => def.hiddenFromCatalog === true);
    const blockDefs = defs.filter((def) => def.isItemOnly !== true);

    const usedTextureLayers = new Set();
    for (const def of defs) {
      for (const value of Object.values(def.textures)) {
        if (typeof value === 'number') usedTextureLayers.add(value);
      }
    }

    const blockIdSet = new Set(blockMembers.map((member) => member.value));
    const textureIdSet = new Set(textureMembers.map((member) => member.value));
    const missingBlockIds = [];
    for (let id = 0; id <= Math.max(...blockIdSet); id++) {
      if (!blockIdSet.has(id)) missingBlockIds.push(id);
    }
    const missingTextureIds = [];
    for (let id = 0; id < registry.TEXTURE_COUNT; id++) {
      if (!textureIdSet.has(id)) missingTextureIds.push(id);
    }

    const categoryRows = validation.BLOCK_CATEGORIES.map((category) => {
      const inCategory = defs.filter((def) => def.category === category);
      return {
        category,
        definitions: inCategory.length,
        blocks: inCategory.filter((def) => def.isItemOnly !== true).length,
        itemOnly: inCategory.filter((def) => def.isItemOnly === true).length,
        hidden: inCategory.filter((def) => def.hiddenFromCatalog === true).length,
        placeable: inCategory.filter((def) => placeable.includes(def)).length,
        catalog: inCategory.filter((def) => catalog.includes(def)).length,
      };
    });

    const recipeCategoryRows = validation.RECIPE_CATEGORIES.map((category) => ({
      category,
      recipes: crafting.CRAFTING_RECIPES.filter((recipe) => recipe.category === category).length,
    }));
    const smeltingInputs = defs.filter(
      (def) => crafting.getSmeltingResult(def.id, 'furnace') !== null,
    ).length;

    const summary = {
      textureLayersDeclared: registry.TEXTURE_COUNT,
      textureIdsNamed: textureMembers.length,
      textureLayersSpared: registry.TEXTURE_COUNT - textureMembers.length,
      textureLayersReferencedByDefs: usedTextureLayers.size,
      blockIdMembers: blockMembers.length,
      blockDefEntries: defs.length,
      worldBlockDefinitions: blockDefs.length,
      placeableBlocks: placeable.length,
      creativeCatalogEntries: catalog.length,
      itemOnlyEntries: itemOnly.length,
      hiddenEntries: hidden.length,
      recipes: crafting.CRAFTING_RECIPES.length,
      smeltingOnlyRecipes: crafting.CRAFTING_RECIPES.filter((recipe) => recipe.isSmeltingOnly === true).length,
      furnaceSmeltingInputs: smeltingInputs,
    };

    const report = {
      summary,
      blockCategories: categoryRows,
      recipeCategories: recipeCategoryRows,
    };

    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const lines = [];
      lines.push('# WebCraft Catalog Statistics');
      lines.push('');
      lines.push('Generated from source by `node scripts/catalog-report.mjs`.');
      lines.push('');
      lines.push('## Summary');
      lines.push('');
      lines.push('| Metric | Count |');
      lines.push('|---|---:|');
      lines.push(`| Declared GPU texture layers (\`TEXTURE_COUNT\`) | ${summary.textureLayersDeclared} |`);
      lines.push(`| Named \`TextureId\` members | ${summary.textureIdsNamed} |`);
      lines.push(`| Unnamed spare texture layers | ${summary.textureLayersSpared} |`);
      lines.push(`| Unique texture layers referenced by definitions | ${summary.textureLayersReferencedByDefs} |`);
      lines.push(`| \`BlockId\` enum members | ${summary.blockIdMembers} |`);
      lines.push(`| Block/item definitions | ${summary.blockDefEntries} |`);
      lines.push(`| World block definitions (includes AIR and hidden states) | ${summary.worldBlockDefinitions} |`);
      lines.push(`| Placeable blocks (\`getAllPlaceableBlocks\`) | ${summary.placeableBlocks} |`);
      lines.push(`| Creative catalog entries (\`getAllCatalogEntries\`) | ${summary.creativeCatalogEntries} |`);
      lines.push(`| Item-only definitions | ${summary.itemOnlyEntries} |`);
      lines.push(`| Hidden definitions | ${summary.hiddenEntries} |`);
      lines.push(`| Crafting/smelting recipes | ${summary.recipes} |`);
      lines.push(`| Smelting-only recipes | ${summary.smeltingOnlyRecipes} |`);
      lines.push(`| Furnace smelting inputs | ${summary.furnaceSmeltingInputs} |`);
      lines.push('');
      lines.push(`BlockId range: ${blockMembers[0].value}..${blockMembers.at(-1).value}; unused IDs in that range: ${missingBlockIds.length}.`);
      lines.push(`TextureId range: ${textureMembers[0].value}..${textureMembers.at(-1).value}; spare layers: ${missingTextureIds.join(', ') || 'none'}.`);
      lines.push('');
      lines.push('## Block Categories');
      lines.push('');
      lines.push('| Category | Definitions | Blocks | Item-only | Hidden | Placeable | Creative catalog |');
      lines.push('|---|---:|---:|---:|---:|---:|---:|');
      for (const row of categoryRows) {
        lines.push(
          `| \`${row.category}\` | ${row.definitions} | ${row.blocks} | ${row.itemOnly} | ${row.hidden} | ${row.placeable} | ${row.catalog} |`,
        );
      }
      const total = (key) => categoryRows.reduce((sum, row) => sum + row[key], 0);
      lines.push(
        `| **Total** | **${total('definitions')}** | **${total('blocks')}** | **${total('itemOnly')}** | **${total('hidden')}** | **${total('placeable')}** | **${total('catalog')}** |`,
      );
      lines.push('');
      lines.push('## Recipe Categories');
      lines.push('');
      lines.push('| Category | Recipes |');
      lines.push('|---|---:|');
      for (const row of recipeCategoryRows) {
        lines.push(`| \`${row.category}\` | ${row.recipes} |`);
      }
      lines.push(`| **Total** | **${crafting.CRAFTING_RECIPES.length}** |`);
      lines.push('');
      console.log(lines.join('\n'));
    }
  }
} finally {
  await vite.close();
}
