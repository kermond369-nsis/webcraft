/**
 * Pure catalog integrity checks for block/item definitions and crafting recipes.
 *
 * This module intentionally imports only types from BlockRegistry so it can run
 * before the registry's id lookup tables are built, without adding a runtime cycle.
 */

import type { BlockDef } from '../BlockRegistry';

export interface CatalogIssue {
  code: string;
  path: string;
  message: string;
}

export class CatalogValidationError extends Error {
  public readonly issues: readonly CatalogIssue[];

  constructor(label: string, issues: readonly CatalogIssue[]) {
    const preview = issues
      .slice(0, 12)
      .map((issue) => `  [${issue.code}] ${issue.path}: ${issue.message}`)
      .join('\n');
    const more = issues.length > 12 ? `\n  ...and ${issues.length - 12} more` : '';
    super(`${label} validation failed with ${issues.length} issue(s):\n${preview}${more}`);
    this.name = 'CatalogValidationError';
    this.issues = issues;
  }
}

export interface NumericEnumMember {
  name: string;
  value: number;
}

export interface BlockCatalogValidationInput {
  blockIdEnum: object;
  textureIdEnum: object;
  textureCount: number;
  defs: readonly BlockDef[];
}

const STABLE_NAME = /^[a-z][a-z0-9_]*$/;
const MAX_BLOCK_ID = 0xffff;
const MAX_TEXTURE_COUNT = 256;
const VALID_STACK_SIZES = new Set([1, 16, 64]);

export const BLOCK_CATEGORIES = [
  'building',
  'redstone',
  'copper',
  'caves',
  'nature',
  'tools',
  'combat',
  'food',
  'materials',
  'brewing',
] as const;

export const RECIPE_CATEGORIES = [
  'smelting',
  'copper',
  'building',
  'tools',
  'armor',
  'food',
  'brewing',
  'redstone',
  'caves',
] as const;

const BLOCK_SHAPES = new Set([
  'cube', 'cross', 'torch', 'liquid', 'slab', 'stair', 'rod', 'dust', 'diode',
  'piston', 'piston_head', 'lever', 'button', 'plate', 'door', 'trapdoor', 'hopper',
  'crystal', 'dripstone', 'candle', 'vine', 'fence', 'fence_gate', 'pane', 'ladder',
  'rail', 'lantern', 'bed', 'campfire', 'cauldron', 'lectern', 'anvil', 'dripleaf',
  'daylight', 'brewing_stand', 'farmland', 'fire', 'lichen', 'azalea',
  'tripwire_hook', 'tripwire', 'composter', 'sculk_sensor',
]);

const PREFERRED_TOOLS = new Set(['pickaxe', 'axe', 'shovel', 'hoe', 'shears', 'sword']);
const ARMOR_MATERIALS = new Set(['leather', 'iron', 'gold', 'diamond']);
const BLOCK_CATEGORY_SET = new Set<string>(BLOCK_CATEGORIES);
const RECIPE_CATEGORY_SET = new Set<string>(RECIPE_CATEGORIES);
const REQUIRED_TEXTURE_FACES = ['top', 'bottom', 'side'] as const;
const OPTIONAL_TEXTURE_FACES = ['north', 'south', 'east', 'west'] as const;
const REQUIRED_BOOLEAN_FIELDS = [
  'solid',
  'opaque',
  'translucent',
  'selectable',
  'conductive',
  'movableByPiston',
] as const;
const COPPER_LINK_FIELDS = [
  'nextOxidationId',
  'prevOxidationId',
  'waxedVariantId',
  'unwaxedVariantId',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function addIssue(
  issues: CatalogIssue[],
  code: string,
  path: string,
  message: string,
): void {
  issues.push({ code, path, message });
}

/** Returns the named members of a numeric TypeScript enum, ignoring reverse-map keys. */
export function readNumericEnumMembers(enumObject: object): NumericEnumMember[] {
  const members: NumericEnumMember[] = [];
  for (const [name, value] of Object.entries(enumObject as Record<string, unknown>)) {
    if (/^\d+$/.test(name) || typeof value !== 'number') continue;
    members.push({ name, value });
  }
  return members.sort((a, b) => a.value - b.value || a.name.localeCompare(b.name));
}

function validateNumericEnums(
  input: BlockCatalogValidationInput,
  issues: CatalogIssue[],
): {
  blockMembers: NumericEnumMember[];
  blockIds: Map<number, string>;
  textureMembers: NumericEnumMember[];
} {
  const blockMembers = readNumericEnumMembers(input.blockIdEnum);
  const blockIds = new Map<number, string>();
  if (blockMembers.length === 0) {
    addIssue(issues, 'invalid-block-id', 'BlockId', 'enum has no numeric members');
  }
  for (const member of blockMembers) {
    const path = `BlockId.${member.name}`;
    if (!isInteger(member.value) || member.value < 0 || member.value > MAX_BLOCK_ID) {
      addIssue(issues, 'invalid-block-id', path, `must be an integer in 0..${MAX_BLOCK_ID}`);
      continue;
    }
    const existing = blockIds.get(member.value);
    if (existing !== undefined) {
      addIssue(
        issues,
        'duplicate-block-id',
        path,
        `value ${member.value} is already used by BlockId.${existing}`,
      );
      continue;
    }
    blockIds.set(member.value, member.name);
  }
  if (blockIds.get(0) !== 'AIR') {
    addIssue(issues, 'invalid-block-id', 'BlockId.AIR', 'AIR must retain persistent id 0');
  }

  if (
    !isInteger(input.textureCount) ||
    input.textureCount < 1 ||
    input.textureCount > MAX_TEXTURE_COUNT
  ) {
    addIssue(
      issues,
      'invalid-texture-count',
      'TEXTURE_COUNT',
      `must be an integer in 1..${MAX_TEXTURE_COUNT}`,
    );
  }
  const textureMembers = readNumericEnumMembers(input.textureIdEnum);
  const seenTextures = new Map<number, string>();
  if (textureMembers.length === 0) {
    addIssue(issues, 'invalid-texture-id', 'TextureId', 'enum has no numeric members');
  }
  for (const member of textureMembers) {
    const path = `TextureId.${member.name}`;
    if (
      !isInteger(member.value) ||
      member.value < 0 ||
      member.value >= input.textureCount ||
      member.value >= MAX_TEXTURE_COUNT
    ) {
      addIssue(
        issues,
        'invalid-texture-id',
        path,
        `layer ${String(member.value)} is outside 0..${input.textureCount - 1}`,
      );
      continue;
    }
    const existing = seenTextures.get(member.value);
    if (existing !== undefined) {
      addIssue(
        issues,
        'duplicate-texture-id',
        path,
        `layer ${member.value} is already used by TextureId.${existing}`,
      );
      continue;
    }
    seenTextures.set(member.value, member.name);
  }
  return { blockMembers, blockIds, textureMembers };
}

function validateTextures(
  raw: Record<string, unknown>,
  path: string,
  textureCount: number,
  issues: CatalogIssue[],
): void {
  if (!isRecord(raw.textures)) {
    addIssue(issues, 'invalid-texture-face', `${path}.textures`, 'must be an object');
    return;
  }
  const validLayer = (value: unknown): boolean =>
    isInteger(value) && value >= 0 && value < textureCount && value < MAX_TEXTURE_COUNT;
  for (const face of REQUIRED_TEXTURE_FACES) {
    const value = raw.textures[face];
    if (!validLayer(value)) {
      addIssue(
        issues,
        'invalid-texture-face',
        `${path}.textures.${face}`,
        `must be a texture layer in 0..${textureCount - 1}`,
      );
    }
  }
  for (const face of OPTIONAL_TEXTURE_FACES) {
    const value = raw.textures[face];
    if (value !== undefined && !validLayer(value)) {
      addIssue(
        issues,
        'invalid-texture-face',
        `${path}.textures.${face}`,
        `must be a texture layer in 0..${textureCount - 1}`,
      );
    }
  }
}

function validateToolAndArmorProps(
  raw: Record<string, unknown>,
  path: string,
  issues: CatalogIssue[],
): void {
  if (raw.toolProps !== undefined) {
    if (!isRecord(raw.toolProps)) {
      addIssue(issues, 'invalid-tool-props', `${path}.toolProps`, 'must be an object');
    } else {
      const tool = raw.toolProps;
      if (typeof tool.kind !== 'string' || !PREFERRED_TOOLS.has(tool.kind)) {
        addIssue(issues, 'invalid-tool-props', `${path}.toolProps.kind`, 'unknown tool kind');
      }
      if (!isInteger(tool.tier) || tool.tier < 1 || tool.tier > 4) {
        addIssue(issues, 'invalid-tool-props', `${path}.toolProps.tier`, 'tier must be 1..4');
      }
      if (!isFiniteNumber(tool.speedMult) || tool.speedMult <= 0) {
        addIssue(issues, 'invalid-tool-props', `${path}.toolProps.speedMult`, 'must be positive');
      }
      if (!isFiniteNumber(tool.attackDamage) || tool.attackDamage < 0) {
        addIssue(issues, 'invalid-tool-props', `${path}.toolProps.attackDamage`, 'must be non-negative');
      }
    }
    if (raw.maxStack !== 1) {
      addIssue(issues, 'invalid-max-stack', `${path}.maxStack`, 'tools must stack to 1');
    }
  }
  if (raw.armorProps !== undefined) {
    if (!isRecord(raw.armorProps)) {
      addIssue(issues, 'invalid-armor-props', `${path}.armorProps`, 'must be an object');
    } else {
      const armor = raw.armorProps;
      if (!isInteger(armor.slot) || armor.slot < 0 || armor.slot > 3) {
        addIssue(issues, 'invalid-armor-props', `${path}.armorProps.slot`, 'slot must be 0..3');
      }
      if (!isFiniteNumber(armor.defense) || armor.defense < 0) {
        addIssue(issues, 'invalid-armor-props', `${path}.armorProps.defense`, 'must be non-negative');
      }
      if (!isFiniteNumber(armor.toughness) || armor.toughness < 0) {
        addIssue(issues, 'invalid-armor-props', `${path}.armorProps.toughness`, 'must be non-negative');
      }
      if (typeof armor.material !== 'string' || !ARMOR_MATERIALS.has(armor.material)) {
        addIssue(issues, 'invalid-armor-props', `${path}.armorProps.material`, 'unknown armor material');
      }
      if (armor.preventsFreeze !== undefined && typeof armor.preventsFreeze !== 'boolean') {
        addIssue(issues, 'invalid-armor-props', `${path}.armorProps.preventsFreeze`, 'must be boolean');
      }
    }
    if (raw.maxStack !== 1) {
      addIssue(issues, 'invalid-max-stack', `${path}.maxStack`, 'armor must stack to 1');
    }
  }
}

function validateCopperGraph(
  defsById: Map<number, Record<string, unknown>>,
  blockIds: Map<number, string>,
  issues: CatalogIssue[],
): void {
  for (const [id, raw] of defsById) {
    const path = `DEF_LIST[${String(raw.name ?? id)}]`;
    for (const field of COPPER_LINK_FIELDS) {
      const linkedId = raw[field];
      if (linkedId === undefined) continue;
      if (!isInteger(linkedId) || !blockIds.has(linkedId)) {
        addIssue(issues, 'invalid-copper-link', `${path}.${field}`, `unknown BlockId ${String(linkedId)}`);
      }
    }
    if (raw.oxidationStage === undefined) continue;
    const stage = raw.oxidationStage;
    if (!isInteger(stage) || stage < 0 || stage > 3) {
      addIssue(issues, 'invalid-copper-link', `${path}.oxidationStage`, 'stage must be 0..3');
      continue;
    }
    const waxed = raw.waxed;
    if (typeof waxed !== 'boolean') {
      addIssue(issues, 'invalid-copper-link', `${path}.waxed`, 'copper definitions need boolean waxed');
      continue;
    }
    if (!waxed) {
      if (stage < 3 && raw.nextOxidationId === undefined) {
        addIssue(issues, 'invalid-copper-link', `${path}.nextOxidationId`, 'missing next oxidation stage');
      }
      if (stage === 3 && raw.nextOxidationId !== undefined) {
        addIssue(issues, 'invalid-copper-link', `${path}.nextOxidationId`, 'final stage cannot oxidize further');
      }
      if (stage > 0 && raw.prevOxidationId === undefined) {
        addIssue(issues, 'invalid-copper-link', `${path}.prevOxidationId`, 'missing previous oxidation stage');
      }
      if (stage === 0 && raw.prevOxidationId !== undefined) {
        addIssue(issues, 'invalid-copper-link', `${path}.prevOxidationId`, 'first stage has no previous stage');
      }
      const waxedId = raw.waxedVariantId;
      const target = isInteger(waxedId) ? defsById.get(waxedId) : undefined;
      if (target === undefined || target.waxed !== true || target.unwaxedVariantId !== id) {
        addIssue(issues, 'invalid-copper-link', `${path}.waxedVariantId`, 'waxed counterpart link is not reciprocal');
      }
    } else {
      const unwaxedId = raw.unwaxedVariantId;
      const target = isInteger(unwaxedId) ? defsById.get(unwaxedId) : undefined;
      if (target === undefined || target.waxed !== false || target.waxedVariantId !== id) {
        addIssue(issues, 'invalid-copper-link', `${path}.unwaxedVariantId`, 'unwaxed counterpart link is not reciprocal');
      }
    }
  }
}

/** Collects every block/item/registry invariant violation without throwing on the first one. */
export function collectBlockCatalogIssues(input: BlockCatalogValidationInput): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const { blockMembers, blockIds } = validateNumericEnums(input, issues);
  const rawDefs: readonly unknown[] = Array.isArray(input.defs) ? input.defs : [];
  if (!Array.isArray(input.defs)) {
    addIssue(issues, 'invalid-definition', 'DEF_LIST', 'must be an array');
  }

  const seenIds = new Map<number, string>();
  const seenNames = new Map<string, number>();
  const defsById = new Map<number, Record<string, unknown>>();

  for (let index = 0; index < rawDefs.length; index++) {
    const entry = rawDefs[index];
    if (!isRecord(entry)) {
      addIssue(issues, 'invalid-definition', `DEF_LIST[${index}]`, 'definition must be an object');
      continue;
    }
    const raw = entry;
    const label = typeof raw.name === 'string' ? raw.name : `#${index}`;
    const path = `DEF_LIST[${index}](${label})`;
    const rawId = raw.id;
    let idValid = false;
    if (!isInteger(rawId) || rawId < 0 || rawId > MAX_BLOCK_ID) {
      addIssue(issues, 'invalid-block-id', `${path}.id`, `must be an integer in 0..${MAX_BLOCK_ID}`);
    } else {
      idValid = true;
      if (!blockIds.has(rawId)) {
        addIssue(issues, 'unknown-definition-id', `${path}.id`, `id ${rawId} is not a BlockId enum member`);
      }
      if (seenIds.has(rawId)) {
        addIssue(
          issues,
          'duplicate-definition-id',
          `${path}.id`,
          `id ${rawId} is duplicated by DEF_LIST[${seenIds.get(rawId)}]`,
        );
      } else {
        seenIds.set(rawId, String(index));
        defsById.set(rawId, raw);
      }
    }

    if (typeof raw.name !== 'string' || !STABLE_NAME.test(raw.name)) {
      addIssue(issues, 'invalid-definition-name', `${path}.name`, 'must be stable lowercase ASCII with underscores');
    } else if (seenNames.has(raw.name)) {
      addIssue(
        issues,
        'duplicate-definition-name',
        `${path}.name`,
        `name ${raw.name} is already used by DEF_LIST[${seenNames.get(raw.name)}]`,
      );
    } else {
      seenNames.set(raw.name, index);
    }

    if (typeof raw.displayName !== 'string' || raw.displayName.trim().length === 0) {
      addIssue(issues, 'invalid-display-name', `${path}.displayName`, 'must be a non-empty string');
    }
    if (typeof raw.shape !== 'string' || !BLOCK_SHAPES.has(raw.shape)) {
      addIssue(issues, 'invalid-shape', `${path}.shape`, `unknown shape ${String(raw.shape)}`);
    }
    if (typeof raw.category !== 'string' || !BLOCK_CATEGORY_SET.has(raw.category)) {
      addIssue(issues, 'invalid-category', `${path}.category`, `unknown category ${String(raw.category)}`);
    }

    for (const field of REQUIRED_BOOLEAN_FIELDS) {
      if (typeof raw[field] !== 'boolean') {
        addIssue(issues, 'invalid-boolean-property', `${path}.${field}`, 'must be boolean');
      }
    }
    for (const field of ['hiddenFromCatalog', 'isItemOnly'] as const) {
      if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
        addIssue(issues, 'invalid-boolean-property', `${path}.${field}`, 'must be boolean');
      }
    }

    if (
      raw.maxStack !== undefined &&
      (!isInteger(raw.maxStack) || !VALID_STACK_SIZES.has(raw.maxStack))
    ) {
      addIssue(issues, 'invalid-max-stack', `${path}.maxStack`, 'must be 1, 16, or 64');
    }
    if (
      raw.preferredTool !== undefined &&
      (typeof raw.preferredTool !== 'string' || !PREFERRED_TOOLS.has(raw.preferredTool))
    ) {
      addIssue(issues, 'invalid-preferred-tool', `${path}.preferredTool`, 'unknown preferred tool');
    }
    if (
      raw.minHarvestTier !== undefined &&
      (!isInteger(raw.minHarvestTier) || raw.minHarvestTier < 0 || raw.minHarvestTier > 4)
    ) {
      addIssue(issues, 'invalid-harvest-tier', `${path}.minHarvestTier`, 'must be an integer in 0..4');
    } else if (
      isInteger(raw.minHarvestTier) &&
      raw.minHarvestTier > 0 &&
      raw.preferredTool === undefined
    ) {
      addIssue(issues, 'invalid-harvest-tier', `${path}.minHarvestTier`, 'tier > 0 requires preferredTool');
    }
    for (const field of ['lightEmission', 'lightFilter'] as const) {
      if (!isInteger(raw[field]) || raw[field] < 0 || raw[field] > 15) {
        addIssue(issues, 'invalid-light-level', `${path}.${field}`, 'must be an integer in 0..15');
      }
    }
    if (!isFiniteNumber(raw.hardness) || raw.hardness < -1) {
      addIssue(issues, 'invalid-hardness', `${path}.hardness`, 'must be finite and at least -1');
    }
    if (
      raw.blastResistance !== undefined &&
      (!isFiniteNumber(raw.blastResistance) || raw.blastResistance < 0)
    ) {
      addIssue(issues, 'invalid-blast-resistance', `${path}.blastResistance`, 'must be finite and non-negative');
    }
    if (
      raw.fuelTicks !== undefined &&
      (!isInteger(raw.fuelTicks) || raw.fuelTicks < 0)
    ) {
      addIssue(issues, 'invalid-fuel-ticks', `${path}.fuelTicks`, 'must be a non-negative integer');
    }

    validateTextures(raw, path, input.textureCount, issues);
    validateToolAndArmorProps(raw, path, issues);

    if (!isInteger(raw.dropId) || !blockIds.has(raw.dropId)) {
      addIssue(issues, 'invalid-drop-reference', `${path}.dropId`, `unknown BlockId ${String(raw.dropId)}`);
    }
    if (raw.foodProps !== undefined) {
      if (!isRecord(raw.foodProps)) {
        addIssue(issues, 'invalid-food-return', `${path}.foodProps`, 'must be an object');
      } else if (
        raw.foodProps.returnItem !== undefined &&
        (!isInteger(raw.foodProps.returnItem) || !blockIds.has(raw.foodProps.returnItem))
      ) {
        addIssue(
          issues,
          'invalid-food-return',
          `${path}.foodProps.returnItem`,
          `unknown BlockId ${String(raw.foodProps.returnItem)}`,
        );
      }
    }

    if (raw.isItemOnly === true) {
      const invalidItemFlags =
        raw.solid !== false ||
        raw.opaque !== false ||
        raw.translucent !== false ||
        raw.selectable !== false ||
        raw.conductive !== false ||
        raw.movableByPiston !== false ||
        raw.hardness !== 0 ||
        raw.dropId !== 0;
      if (invalidItemFlags) {
        addIssue(
          issues,
          'invalid-item-only-flags',
          path,
          'item-only entries must be non-placeable, non-solid, zero-hardness and drop AIR',
        );
      }
    }
    if (!idValid) continue;
  }

  for (const member of blockMembers) {
    if (!seenIds.has(member.value)) {
      addIssue(
        issues,
        'missing-definition',
        `BlockId.${member.name}`,
        `no DEF_LIST entry defines id ${member.value}`,
      );
    }
  }
  validateCopperGraph(defsById, blockIds, issues);
  return issues;
}

export function assertValidBlockCatalog(input: BlockCatalogValidationInput): void {
  const issues = collectBlockCatalogIssues(input);
  if (issues.length > 0) {
    throw new CatalogValidationError('Block catalog', issues);
  }
}

function stackSizeFor(defsById: Map<number, Record<string, unknown>>, id: number): number {
  const def = defsById.get(id);
  return isInteger(def?.maxStack) ? def.maxStack : 64;
}

/** Collects recipe ID, ingredient, output and stack-size violations. */
export function collectRecipeCatalogIssues(
  recipes: readonly unknown[],
  defs: readonly BlockDef[],
): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const defsById = new Map<number, Record<string, unknown>>();
  for (const def of defs) {
    if (isRecord(def) && isInteger(def.id)) defsById.set(def.id, def);
  }
  const rawRecipes: readonly unknown[] = Array.isArray(recipes) ? recipes : [];
  if (!Array.isArray(recipes)) {
    addIssue(issues, 'invalid-recipe', 'recipes', 'must be an array');
  }

  const seenIds = new Map<string, number>();
  for (let index = 0; index < rawRecipes.length; index++) {
    const entry = rawRecipes[index];
    if (!isRecord(entry)) {
      addIssue(issues, 'invalid-recipe', `recipes[${index}]`, 'recipe must be an object');
      continue;
    }
    const raw = entry;
    const label = typeof raw.id === 'string' ? raw.id : `#${index}`;
    const path = `recipes[${index}](${label})`;
    if (typeof raw.id !== 'string' || !STABLE_NAME.test(raw.id)) {
      addIssue(issues, 'invalid-recipe-id', `${path}.id`, 'recipe id must be stable lowercase ASCII with underscores');
    } else if (seenIds.has(raw.id)) {
      addIssue(
        issues,
        'duplicate-recipe-id',
        `${path}.id`,
        `recipe id ${raw.id} is already used by recipes[${seenIds.get(raw.id)}]`,
      );
    } else {
      seenIds.set(raw.id, index);
    }
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
      addIssue(issues, 'invalid-recipe-name', `${path}.name`, 'must be a non-empty string');
    }
    if (typeof raw.category !== 'string' || !RECIPE_CATEGORY_SET.has(raw.category)) {
      addIssue(issues, 'invalid-recipe-category', `${path}.category`, `unknown recipe category ${String(raw.category)}`);
    }
    for (const field of ['requiresCraftingTable', 'isSmeltingOnly'] as const) {
      if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
        addIssue(issues, 'invalid-recipe-flag', `${path}.${field}`, 'must be boolean');
      }
    }
    if (raw.category === 'smelting' && raw.isSmeltingOnly !== true) {
      addIssue(issues, 'invalid-recipe-flag', `${path}.isSmeltingOnly`, 'smelting recipes must be smelting-only');
    }
    if (raw.category !== 'smelting' && raw.isSmeltingOnly === true) {
      addIssue(issues, 'invalid-recipe-flag', `${path}.isSmeltingOnly`, 'only smelting recipes may be smelting-only');
    }
    if (raw.isSmeltingOnly === true && raw.requiresCraftingTable === true) {
      addIssue(
        issues,
        'invalid-recipe-flag',
        `${path}.requiresCraftingTable`,
        'smelting-only recipes cannot require a crafting table',
      );
    }

    if (!Array.isArray(raw.ingredients) || raw.ingredients.length === 0 || raw.ingredients.length > 9) {
      addIssue(
        issues,
        'invalid-ingredients',
        `${path}.ingredients`,
        'must contain 1..9 ingredient entries',
      );
    } else {
      for (let ingredientIndex = 0; ingredientIndex < raw.ingredients.length; ingredientIndex++) {
        const ingredient = raw.ingredients[ingredientIndex];
        const ingredientPath = `${path}.ingredients[${ingredientIndex}]`;
        if (!isRecord(ingredient)) {
          addIssue(issues, 'invalid-ingredient', ingredientPath, 'ingredient must be an object');
          continue;
        }
        const blockId = ingredient.blockId;
        const primaryValid =
          isInteger(blockId) && blockId !== 0 && defsById.has(blockId);
        if (!primaryValid) {
          addIssue(
            issues,
            'unknown-ingredient-id',
            `${ingredientPath}.blockId`,
            `unknown or non-placeable ingredient BlockId ${String(blockId)}`,
          );
        }
        if (!isInteger(ingredient.count) || ingredient.count <= 0 || ingredient.count > 64) {
          addIssue(
            issues,
            'invalid-ingredient-count',
            `${ingredientPath}.count`,
            'ingredient count must be an integer in 1..64',
          );
        }
        if (ingredient.acceptAnyOf !== undefined) {
          if (!Array.isArray(ingredient.acceptAnyOf) || ingredient.acceptAnyOf.length === 0) {
            addIssue(
              issues,
              'invalid-ingredient-tag',
              `${ingredientPath}.acceptAnyOf`,
              'must be a non-empty array of BlockIds',
            );
          } else {
            const seenTagIds = new Set<number>();
            for (let tagIndex = 0; tagIndex < ingredient.acceptAnyOf.length; tagIndex++) {
              const tagId = ingredient.acceptAnyOf[tagIndex];
              if (!isInteger(tagId) || tagId === 0 || !defsById.has(tagId)) {
                addIssue(
                  issues,
                  'unknown-ingredient-id',
                  `${ingredientPath}.acceptAnyOf[${tagIndex}]`,
                  `unknown or non-placeable tagged BlockId ${String(tagId)}`,
                );
                continue;
              }
              if (seenTagIds.has(tagId)) {
                addIssue(
                  issues,
                  'invalid-ingredient-tag',
                  `${ingredientPath}.acceptAnyOf[${tagIndex}]`,
                  `duplicate tagged BlockId ${tagId}`,
                );
              }
              seenTagIds.add(tagId);
            }
            // getAcceptedBlockIds prepends blockId when omitted, so either form is valid.
          }
        }
      }
    }

    if (!isRecord(raw.output)) {
      addIssue(issues, 'invalid-output', `${path}.output`, 'output must be an object');
      continue;
    }
    const output = raw.output;
    const outputId = output.blockId;
    const outputDefValid =
      isInteger(outputId) && outputId !== 0 && defsById.has(outputId);
    if (!outputDefValid) {
      addIssue(
        issues,
        'unknown-output-id',
        `${path}.output.blockId`,
        `unknown or AIR output BlockId ${String(outputId)}`,
      );
    }
    if (!isInteger(output.count) || output.count <= 0) {
      addIssue(
        issues,
        'invalid-output-count',
        `${path}.output.count`,
        'output count must be a positive integer',
      );
    } else if (outputDefValid && output.count > stackSizeFor(defsById, outputId)) {
      addIssue(
        issues,
        'output-exceeds-stack',
        `${path}.output.count`,
        `output count ${output.count} exceeds stack size ${stackSizeFor(defsById, outputId)}`,
      );
    }
  }
  return issues;
}

export function assertValidRecipes(
  recipes: readonly unknown[],
  defs: readonly BlockDef[],
): void {
  const issues = collectRecipeCatalogIssues(recipes, defs);
  if (issues.length > 0) {
    throw new CatalogValidationError('Recipe catalog', issues);
  }
}
