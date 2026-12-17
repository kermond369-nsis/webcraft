import { createServer } from 'vite';

/** Creates an isolated Vite SSR loader for TypeScript modules under Node. */
export async function loadGameModules(paths) {
  const vite = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  const modules = {};
  for (const [name, path] of Object.entries(paths)) {
    modules[name] = await vite.ssrLoadModule(path);
  }
  return { vite, modules };
}

/** Minimal programmable InputManager stub for driving PlayerController.update in Node. */
export function createTestInput() {
  const pressCounts = new Map();
  const heldKeys = new Set();
  const state = {
    active: true,
    leftDown: false,
    rightDown: false,
    sneak: false,
    jump: false,
    forward: false,
    backward: false,
    left: false,
    right: false,
    leftClicks: 0,
    rightClicks: 0,
    mouseDx: 0,
    mouseDy: 0,
    wheel: 0,
  };

  const input = {
    state,
    isGameplayActive: () => state.active,
    isPointerLocked: () => state.active,
    consumeWheelSteps() {
      const value = state.wheel;
      state.wheel = 0;
      return value;
    },
    consumeKeyPress(key) {
      const remaining = pressCounts.get(key) ?? 0;
      if (remaining <= 0) return false;
      if (remaining === 1) {
        pressCounts.delete(key);
      } else {
        pressCounts.set(key, remaining - 1);
      }
      return true;
    },
    consumeMouseDelta() {
      const delta = { dx: state.mouseDx, dy: state.mouseDy };
      state.mouseDx = 0;
      state.mouseDy = 0;
      return delta;
    },
    isKeyDown: (key) => heldKeys.has(key),
    consumeLeftClick() {
      if (state.leftClicks <= 0) return false;
      state.leftClicks -= 1;
      return true;
    },
    consumeRightClick() {
      if (state.rightClicks <= 0) return false;
      state.rightClicks -= 1;
      return true;
    },
    getMoveAxes() {
      let forward = 0;
      let right = 0;
      if (state.forward) forward += 1;
      if (state.backward) forward -= 1;
      if (state.right) right += 1;
      if (state.left) right -= 1;
      const len = Math.hypot(forward, right);
      if (len > 1) {
        forward /= len;
        right /= len;
      }
      return { forward, right };
    },
    pressKey(key) {
      pressCounts.set(key, (pressCounts.get(key) ?? 0) + 1);
      heldKeys.add(key);
    },
    releaseKey(key) {
      heldKeys.delete(key);
    },
    clickLeft() {
      state.leftClicks += 1;
    },
    clickRight() {
      state.rightClicks += 1;
    },
  };

  for (const name of ['leftDown', 'rightDown', 'sneak', 'jump', 'forward', 'backward', 'left', 'right']) {
    Object.defineProperty(input, name, {
      enumerable: true,
      get: () => state[name],
      set: (value) => {
        state[name] = value;
      },
    });
  }

  return input;
}

/** In-memory PlayerWorldAccess stub with optional callback overrides. */
export function createTestWorld(BlockId, overrides = {}) {
  const blocks = new Map();
  const metas = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  const getBlock = (x, y, z) => blocks.get(key(x, y, z)) ?? BlockId.AIR;
  const getMeta = (x, y, z) => metas.get(key(x, y, z)) ?? 0;
  const setBlock = (x, y, z, id, meta = 0) => {
    if (id === BlockId.AIR || id === 0 || id === undefined) {
      blocks.delete(key(x, y, z));
      metas.delete(key(x, y, z));
      return;
    }
    blocks.set(key(x, y, z), id);
    metas.set(key(x, y, z), meta);
  };

  const world = {
    blocks,
    metas,
    getBlock,
    getMeta,
    setBlock,
    isChunkLoaded: () => true,
    brokenBlocks: [],
    placedBlocks: [],
    spawnedDrops: [],
    interacted: [],
    usedOnBlock: [],
    usedItems: [],
    onBreakBlock: (x, y, z, prevBlockId) => {
      world.setBlock(x, y, z, BlockId.AIR, 0);
      world.brokenBlocks.push({ x, y, z, prevBlockId });
    },
    onPlaceBlock: (x, y, z, blockId, meta) => {
      world.setBlock(x, y, z, blockId, meta);
      world.placedBlocks.push({ x, y, z, blockId, meta });
      return true;
    },
    onBlockDrops: (x, y, z, drops) => {
      world.spawnedDrops.push(...drops.map((drop) => ({ ...drop })));
    },
    onInteractBlock: (x, y, z, blockId) => {
      world.interacted.push({ x, y, z, blockId });
      return true;
    },
    onUseItemOnBlock: (x, y, z, itemId, targetBlockId, hit) => {
      world.usedOnBlock.push({ x, y, z, itemId, targetBlockId, hit });
      return true;
    },
    onUseItem: (itemId, rightClicked, rightDown) => {
      world.usedItems.push({ itemId, rightClicked, rightDown });
      return true;
    },
  };

  for (const [name, value] of Object.entries(overrides)) {
    if (value !== undefined) world[name] = value;
  }
  return world;
}

/** Fills a rectangular horizontal ground layer with one block id. */
export function fillGround(world, BlockId, y, x0, x1, z0, z1, id = BlockId.STONE, meta = 0) {
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      world.setBlock(x, y, z, id, meta);
    }
  }
}

/** Camera-like object compatible with PlayerController.applyToCamera. */
export function createTestCamera() {
  const camera = {
    position: {
      x: 0,
      y: 0,
      z: 0,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
      },
    },
    rotation: { order: 'XYZ', x: 0, y: 0, z: 0 },
  };
  return camera;
}

/** Runs `seconds` of PlayerController updates at 20 Hz (dt = 0.05, the physics step cap). */
export function stepPlayer(player, input, world, inventory, seconds, dt = 0.05) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    player.update(dt, input, inventory, world);
  }
}

export function totalsFromSlots(slots) {
  const totals = new Map();
  for (const slot of slots) {
    if (!slot || slot.blockId === 0 || slot.count <= 0) continue;
    totals.set(slot.blockId, (totals.get(slot.blockId) ?? 0) + slot.count);
  }
  return totals;
}

export function totalsFromEntries(entries) {
  const totals = new Map();
  for (const entry of entries) {
    if (!entry || entry.blockId === 0 || entry.count <= 0) continue;
    totals.set(entry.blockId, (totals.get(entry.blockId) ?? 0) + entry.count);
  }
  return totals;
}

export function mergeTotals(...maps) {
  const total = new Map();
  for (const map of maps) {
    for (const [id, count] of map) {
      total.set(id, (total.get(id) ?? 0) + count);
    }
  }
  return total;
}

export function addTotals(target, id, count) {
  target.set(id, (target.get(id) ?? 0) + count);
  return target;
}

export function assertTotalsEqual(actual, expected, message = 'totals mismatch') {
  const keys = new Set([...actual.keys(), ...expected.keys()]);
  const actualObj = {};
  const expectedObj = {};
  for (const key of keys) {
    actualObj[key] = actual.get(key) ?? 0;
    expectedObj[key] = expected.get(key) ?? 0;
  }
  const actualSorted = Object.fromEntries(Object.entries(actualObj).filter(([, count]) => count !== 0).sort(([a], [b]) => Number(a) - Number(b)));
  const expectedSorted = Object.fromEntries(Object.entries(expectedObj).filter(([, count]) => count !== 0).sort(([a], [b]) => Number(a) - Number(b)));
  const a = JSON.stringify(actualSorted);
  const b = JSON.stringify(expectedSorted);
  if (a !== b) {
    throw new Error(`${message}\nactual:   ${a}\nexpected: ${b}`);
  }
}

export function snapshotInventory(inventory) {
  return {
    slots: inventory.getSlots().map((slot) => ({ blockId: slot.blockId, count: slot.count })),
    armor: inventory.getArmorSlots().map((slot) => ({ blockId: slot.blockId, count: slot.count })),
    selected: inventory.selectedHotbarIndex,
  };
}
