import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: {
    middlewareMode: true,
    watch: null,
    hmr: false,
    ws: false,
  },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const HUDModule = await vite.ssrLoadModule('/src/ui/HUD.ts');
const { HudEventScope } = await vite.ssrLoadModule('/src/ui/hud/HudEventScope.ts');
const {
  getCopperItemInteractionHint,
  getItemInteractionHint,
} = await vite.ssrLoadModule('/src/ui/hud/HudInteractionHints.ts');
const {
  clampUnit,
  computeVitalsViewModel,
} = await vite.ssrLoadModule('/src/ui/hud/SurvivalStatusHud.ts');
const {
  buildStatusEffectsSignature,
  formatDurationMMSS,
  resolveReadableEffectColor,
  summarizeStatusEffects,
} = await vite.ssrLoadModule('/src/ui/hud/StatusEffectsHud.ts');
const {
  computeContainerComparatorSignal,
  getContainerShiftTargetIndices,
  getContainerSupplementalBadge,
  normalizeContainerSlots,
} = await vite.ssrLoadModule('/src/ui/hud/ContainerModal.ts');
const {
  getRecipeLockState,
  matchesCraftingFilter,
} = await vite.ssrLoadModule('/src/ui/hud/CraftingPanel.ts');
const {
  getCatalogItemSubLabel,
  matchesCatalogFilter,
  normalizeCatalogSearchQuery,
} = await vite.ssrLoadModule('/src/ui/hud/CreativeCatalogPanel.ts');
const { BlockId, getBlockDef } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');

const HUD_PUBLIC_METHODS = [
  'setCraftingProvider',
  'updateSurvivalVitals',
  'setEatProgress',
  'showDeathScreen',
  'hideDeathScreen',
  'isDeathScreenVisible',
  'setF3Open',
  'isF3Open',
  'updateStatusEffects',
  'updateArmorSlots',
  'getArmorSlots',
  'getHeldSlotIndex',
  'clearHeldSlot',
  'setFreezeProgress',
  'getFreezeProgress',
  'setWearingSnowBoots',
  'isWearingSnowBoots',
  'setSpyglassActive',
  'isSpyglassActive',
  'setCameraMode',
  'setIconDataUrls',
  'setGameMode',
  'setMiningProgress',
  'setInteractionHint',
  'setCrosshairVisible',
  'setPlayerFlags',
  'showToast',
  'showItemNameToast',
  'isInventoryOpen',
  'openInventory',
  'openBackpack',
  'isCraftingTableOpen',
  'closeInventory',
  'toggleInventory',
  'setActiveTab',
  'setCatalogFilter',
  'setCraftingFilter',
  'isContainerOpen',
  'getOpenContainerPos',
  'openContainer',
  'updateContainer',
  'closeContainer',
  'refreshSlots',
  'dispose',
];

function createFakeTarget() {
  const listeners = new Map();
  const keyOf = (type, options) => {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    return `${type}:${capture ? 'capture' : 'bubble'}`;
  };
  return {
    addEventListener(type, listener, options) {
      const key = keyOf(type, options);
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(listener);
    },
    removeEventListener(type, listener, options) {
      listeners.get(keyOf(type, options))?.delete(listener);
    },
    dispatch(type, event = {}) {
      for (const [key, set] of listeners) {
        if (!key.startsWith(`${type}:`)) continue;
        for (const listener of Array.from(set)) {
          if (typeof listener === 'function') listener(event);
          else listener.handleEvent(event);
        }
      }
    },
    count(type) {
      let total = 0;
      for (const [key, set] of listeners) {
        if (key.startsWith(`${type}:`)) total += set.size;
      }
      return total;
    },
  };
}

function vitalsState(overrides = {}) {
  return {
    health: 20,
    maxHealth: 20,
    absorption: 0,
    foodLevel: 20,
    saturation: 5,
    air: 300,
    maxAir: 300,
    fireTicks: 0,
    freezeProgress: 0,
    isFrozen: false,
    hurtFlash: 0,
    isDead: false,
    deathMessage: '',
    eatProgress: 0,
    isEating: false,
    ...overrides,
  };
}

test('HUD keeps its public prototype contract and interaction hint aliases', () => {
  assert.equal(typeof HUDModule.HUD, 'function');
  assert.equal(HUDModule.getItemInteractionHint, HUDModule.getCopperItemInteractionHint);
  assert.equal(getItemInteractionHint, getCopperItemInteractionHint);
  for (const method of HUD_PUBLIC_METHODS) {
    assert.equal(typeof HUDModule.HUD.prototype[method], 'function', `missing HUD.${method}`);
  }
});

test('HudEventScope unbinds listeners from children, parents, and manual cleanup', () => {
  const target = createFakeTarget();
  const parent = new HudEventScope();
  const child = parent.createChild();
  let childClicks = 0;
  let parentInputs = 0;
  let manualClicks = 0;

  child.bind(target, 'click', () => {
    childClicks++;
  });
  parent.bind(target, 'input', () => {
    parentInputs++;
  });
  const cleanup = parent.bind(target, 'click', () => {
    manualClicks++;
  });

  target.dispatch('click');
  target.dispatch('input');
  assert.equal(childClicks, 1);
  assert.equal(parentInputs, 1);
  assert.equal(manualClicks, 1);
  assert.equal(target.count('click'), 2);

  cleanup();
  target.dispatch('click');
  assert.equal(manualClicks, 1);
  assert.equal(target.count('click'), 1);

  child.dispose();
  child.dispose();
  target.dispatch('click');
  assert.equal(childClicks, 2);
  assert.equal(parentInputs, 1);
  assert.equal(target.count('click'), 0);

  parent.dispose();
  parent.dispose();
  target.dispatch('input');
  assert.equal(parentInputs, 1);
  assert.equal(target.count('input'), 0);
});

test('HudEventScope clears pending timers and refuses late bindings after disposal', () => {
  const previousWindow = globalThis.window;
  const timers = new Map();
  const cleared = [];
  let nextId = 0;
  globalThis.window = {
    setTimeout(handler) {
      const id = ++nextId;
      timers.set(id, handler);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
      cleared.push(id);
    },
  };

  try {
    const scope = new HudEventScope();
    let fired = 0;
    const timer = scope.scheduleTimeout(() => {
      fired++;
    }, 100);
    assert.equal(timer, 1);

    scope.dispose();
    assert.equal(timers.size, 0);
    assert.deepEqual(cleared, [timer]);
    assert.equal(fired, 0);

    const target = createFakeTarget();
    scope.bind(target, 'click', () => {
      fired++;
    });
    assert.equal(target.count('click'), 0);
    assert.equal(scope.scheduleTimeout(() => {}, 10), -1);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('contextual HUD hints preserve copper, candle, cave vine, and bucket behavior', () => {
  assert.equal(
    getCopperItemInteractionHint(BlockId.SPYGLASS, null),
    '长按右键 望远镜缩放 (4.5×)',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.HONEYCOMB, BlockId.COPPER_BLOCK),
    '右键 涂蜡防氧化',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.COPPER_AXE, BlockId.WAXED_COPPER_BLOCK),
    '右键 刮除涂蜡',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.COPPER_AXE, BlockId.EXPOSED_COPPER),
    '右键 刮除一层氧化',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.FLINT_AND_STEEL, BlockId.CANDLE, 0),
    '右键 点燃蜡烛',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.CANDLE, BlockId.CANDLE, 1),
    '右键 叠放蜡烛 (2→3)',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.AIR, BlockId.CANDLE, 0x04),
    '右键 熄灭蜡烛',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.AIR, BlockId.CAVE_VINES, 0x01),
    '右键 采摘发光浆果',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.GLOW_BERRIES, BlockId.STONE, 0, [0, -1, 0]),
    '右键 倒挂种植洞穴藤蔓',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.GLOW_BERRIES, BlockId.CAVE_VINES, 0, [0, -1, 0]),
    '右键 向下延伸洞穴藤蔓',
  );
  assert.equal(
    getCopperItemInteractionHint(BlockId.AXOLOTL_BUCKET, BlockId.STONE),
    '右键 放置美西螈',
  );
});

test('survival vitals model keeps thresholds, air bubbles, tone precedence, and signature stable', () => {
  const healthy = computeVitalsViewModel(vitalsState(), 0, {
    hasWither: false,
    hasPoison: false,
    hasHunger: false,
    isUnderwater: false,
  });
  assert.equal(
    healthy.signature,
    '20/20|0|0|20|0:10:0|normal|0|0|0|0',
  );
  assert.equal(healthy.showAir, false);
  assert.equal(healthy.totalHearts, 10);

  const stressed = computeVitalsViewModel(
    vitalsState({
      health: 4,
      absorption: 3,
      foodLevel: 6,
      air: 278,
      freezeProgress: 0.9,
      hurtFlash: 0.3,
    }),
    7,
    {
      hasWither: false,
      hasPoison: true,
      hasHunger: true,
      isUnderwater: true,
    },
  );
  assert.equal(stressed.armorInt, 7);
  assert.equal(stressed.lowHp, true);
  assert.equal(stressed.lowFood, true);
  assert.equal(stressed.hurtPulse, true);
  assert.equal(stressed.heartTone, 'poison');
  assert.equal(stressed.showAir, true);
  assert.equal(stressed.shownFullBubbles, 9);
  assert.equal(stressed.hasPopBubble, true);
  assert.match(stressed.signature, /\|poison\|1\|1\|1\|1$/);

  const frozen = computeVitalsViewModel(vitalsState({ isFrozen: true }), 0, {
    hasWither: false,
    hasPoison: false,
    hasHunger: false,
    isUnderwater: false,
  });
  assert.equal(frozen.heartTone, 'frozen');

  const withered = computeVitalsViewModel(vitalsState({ isFrozen: true }), 0, {
    hasWither: true,
    hasPoison: true,
    hasHunger: false,
    isUnderwater: false,
  });
  assert.equal(withered.heartTone, 'wither');

  const surfaced = computeVitalsViewModel(vitalsState({ air: 300 }), 0, {
    hasWither: false,
    hasPoison: false,
    hasHunger: false,
    isUnderwater: true,
  });
  assert.equal(surfaced.showAir, true);
  assert.equal(surfaced.shownFullBubbles, 10);
  assert.equal(surfaced.hasPopBubble, false);

  assert.equal(clampUnit(Number.NaN), 0);
  assert.equal(clampUnit(-2), 0);
  assert.equal(clampUnit(3), 1);
});

test('status effect helpers preserve countdown, contrast, nausea, and signature bucketing', () => {
  assert.equal(formatDurationMMSS(0), '00:00');
  assert.equal(formatDurationMMSS(1), '00:01');
  assert.equal(formatDurationMMSS(20), '00:01');
  assert.equal(formatDurationMMSS(21), '00:02');
  assert.equal(formatDurationMMSS(1200), '01:00');
  assert.equal(formatDurationMMSS(72_000), '∞');
  assert.equal(formatDurationMMSS(Number.NaN), '∞');

  assert.equal(resolveReadableEffectColor('blindness', 0x000000, '#123456'), '#cfd6e3');
  assert.equal(resolveReadableEffectColor('speed', 0xffffff, '#abcdef'), '#abcdef');
  assert.equal(resolveReadableEffectColor('speed', 0x000000, '#000000'), '#928f88');

  const summary = summarizeStatusEffects([
    {
      id: 'poison',
      amplifier: 0,
      remainingTicks: 100,
      initialDurationTicks: 100,
      ambient: false,
      showParticles: true,
    },
    {
      id: 'nausea',
      amplifier: 0,
      remainingTicks: 90,
      initialDurationTicks: 100,
      ambient: false,
      showParticles: true,
    },
    {
      id: 'nausea',
      amplifier: 0,
      remainingTicks: 5,
      initialDurationTicks: 100,
      ambient: false,
      showParticles: true,
    },
  ]);
  assert.equal(summary.hasPoison, true);
  assert.equal(summary.hasWither, false);
  assert.equal(summary.hasHunger, false);
  assert.equal(summary.nausea, 0.25);

  const signature = buildStatusEffectsSignature([
    {
      id: 'speed',
      amplifier: 1,
      remainingTicks: 201,
      initialDurationTicks: 400,
      ambient: false,
      showParticles: true,
    },
    {
      id: 'poison',
      amplifier: 0,
      remainingTicks: 200,
      initialDurationTicks: 400,
      ambient: false,
      showParticles: true,
    },
  ]);
  assert.equal(signature, 'speed:1:11:0;poison:0:10:1;');
});

test('container helpers preserve slot sizes, shift routing, badges, and comparator fullness', () => {
  const raw = [{ blockId: BlockId.STONE, count: 4 }];
  const furnace = normalizeContainerSlots('furnace', raw);
  assert.equal(furnace.length, 3);
  assert.deepEqual(furnace[1], { blockId: BlockId.AIR, count: 0 });
  furnace[0].count = 99;
  assert.equal(raw[0].count, 4);

  assert.equal(normalizeContainerSlots('chest', []).length, 27);
  assert.equal(normalizeContainerSlots('hopper', []).length, 5);
  assert.equal(normalizeContainerSlots('dispenser', []).length, 9);
  assert.equal(normalizeContainerSlots('brewing_stand', []).length, 5);
  assert.equal(normalizeContainerSlots('barrel', Array(30).fill(raw[0])).length, 30);

  assert.deepEqual(getContainerShiftTargetIndices('furnace', BlockId.COAL, 3), [1, 0]);
  assert.deepEqual(getContainerShiftTargetIndices('furnace', BlockId.STONE, 3), [0]);
  assert.deepEqual(getContainerShiftTargetIndices('brewing_stand', BlockId.BLAZE_POWDER, 5), [4, 0]);
  assert.deepEqual(getContainerShiftTargetIndices('brewing_stand', BlockId.POTION_HEALING, 5), [1, 2, 3]);
  assert.deepEqual(getContainerShiftTargetIndices('brewing_stand', BlockId.GLASS_BOTTLE, 5), [1, 2, 3]);
  assert.deepEqual(getContainerShiftTargetIndices('hopper', BlockId.STONE, 5), [0, 1, 2, 3, 4]);

  assert.equal(getContainerSupplementalBadge('blast_furnace', '高炉'), '矿石 2×');
  assert.equal(getContainerSupplementalBadge('smoker', '烟熏炉'), '食物 2×');
  assert.equal(getContainerSupplementalBadge('dispenser', '发射器'), '3×3 阵列');
  assert.equal(getContainerSupplementalBadge('chest', '储物箱'), '27格');
  assert.equal(getContainerSupplementalBadge('chest', '27格储物箱'), '');
  assert.equal(getContainerSupplementalBadge('hopper', '漏斗'), '5格');

  const empty = Array.from({ length: 27 }, () => ({ blockId: BlockId.AIR, count: 0 }));
  assert.equal(computeContainerComparatorSignal(empty), 0);

  const oneFull = empty.map((slot) => ({ ...slot }));
  oneFull[0] = { blockId: BlockId.STONE, count: 64 };
  assert.equal(computeContainerComparatorSignal(oneFull), 1);

  const halfFull = Array.from({ length: 27 }, () => ({ blockId: BlockId.STONE, count: 32 }));
  assert.equal(computeContainerComparatorSignal(halfFull), 8);

  const completelyFull = Array.from({ length: 27 }, () => ({
    blockId: BlockId.STONE,
    count: 64,
  }));
  assert.equal(computeContainerComparatorSignal(completelyFull), 15);
});

test('crafting lock and filter helpers keep station gating and category grouping', () => {
  const normal = { id: 'normal', category: 'building' };
  const smelting = { id: 'smelting', category: 'smelting' };
  const tableRecipe = {
    id: 'table',
    category: 'tools',
    requiresCraftingTable: true,
  };

  assert.deepEqual(getRecipeLockState(normal, 'survival', false), { locked: false });
  assert.equal(getRecipeLockState(smelting, 'survival', true).reason, 'smelting');
  assert.equal(getRecipeLockState(tableRecipe, 'survival', false).reason, 'crafting_table');
  assert.deepEqual(getRecipeLockState(tableRecipe, 'survival', true), { locked: false });
  assert.deepEqual(getRecipeLockState(smelting, 'creative', false), { locked: false });
  assert.deepEqual(getRecipeLockState(tableRecipe, 'creative', false), { locked: false });

  assert.equal(matchesCraftingFilter(normal, 'all'), true);
  assert.equal(matchesCraftingFilter(smelting, 'smelting'), true);
  assert.equal(matchesCraftingFilter(tableRecipe, 'tools_smelting'), true);
  assert.equal(matchesCraftingFilter(smelting, 'tools_smelting'), true);
  assert.equal(matchesCraftingFilter(normal, 'copper'), false);
});

test('creative catalog helpers preserve filter boundaries, search, and item subtitles', () => {
  const building = {
    id: 1,
    name: 'stone_bricks',
    displayName: '石砖',
    category: undefined,
    hiddenFromCatalog: false,
  };
  const redstone = {
    id: 2,
    name: 'redstone_dust',
    displayName: '红石粉',
    category: 'redstone',
    hiddenFromCatalog: false,
  };
  const hidden = {
    id: 3,
    name: 'hidden_item',
    displayName: '隐藏',
    category: 'building',
    hiddenFromCatalog: true,
  };

  assert.equal(matchesCatalogFilter(building, 'building', ''), true);
  assert.equal(matchesCatalogFilter(building, 'all', ''), true);
  assert.equal(matchesCatalogFilter(redstone, 'building', ''), false);
  assert.equal(matchesCatalogFilter(redstone, 'redstone', ''), true);
  assert.equal(matchesCatalogFilter(hidden, 'all', ''), false);
  assert.equal(matchesCatalogFilter(building, 'all', '石'), true);
  assert.equal(matchesCatalogFilter(building, 'all', 'stone'), true);
  assert.equal(matchesCatalogFilter(building, 'all', '1'), true);
  assert.equal(matchesCatalogFilter(building, 'all', '10'), false);
  assert.equal(normalizeCatalogSearchQuery('  Stone_Bricks  '), 'stone_bricks');

  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.COPPER_AXE)),
    '工具 · 5×',
  );
  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.GLOW_BERRIES)),
    '饱食 +2',
  );
  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.AXOLOTL_BUCKET)),
    '生物水桶',
  );
  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.HONEYCOMB)),
    '材料',
  );
  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.COPPER_BLOCK)),
    '铜器',
  );
  assert.equal(
    getCatalogItemSubLabel(getBlockDef(BlockId.WAXED_COPPER_BLOCK)),
    '涂蜡',
  );
});
