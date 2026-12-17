import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { createServer } from 'vite';
import { FakeIDBKeyRange, MemoryIndexedDB } from './storage-fixture.mjs';

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const {
  SaveManager,
  SaveManagerError,
  CHUNKS_STORE,
  WORLDS_STORE,
  formatSavedChunkKey,
} = await vite.ssrLoadModule('/src/storage/SaveManager.ts');
const {
  Chunk,
  ChunkFormatError,
  MIN_Y,
  SUBCHUNK_VOLUME,
  validateChunkRaw,
} = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');

const RealCompressionStream = globalThis.CompressionStream;
const compressionGates = [];

class GatedCompressionStream {
  constructor(format) {
    if (format !== 'gzip') throw new TypeError(`Unsupported format ${format}`);
    const gate = compressionGates.shift() ?? null;
    gate?.startedResolve();

    const chunks = [];
    let closeResolve;
    const closed = new Promise((resolve) => {
      closeResolve = resolve;
    });
    this.writable = new WritableStream({
      write(chunk) {
        chunks.push(Uint8Array.from(chunk));
      },
      close() {
        closeResolve();
      },
    });
    this.readable = new ReadableStream({
      async start(controller) {
        await closed;
        if (gate) await gate.promise;
        const input = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
        controller.enqueue(new Uint8Array(gzipSync(input)));
        controller.close();
      },
    });
  }
}

function createCompressionGate() {
  let release;
  let startedResolve;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const gate = { promise, started, release, startedResolve };
  compressionGates.push(gate);
  return gate;
}

function installGatedCompression(t) {
  globalThis.CompressionStream = GatedCompressionStream;
  t.after(() => {
    globalThis.CompressionStream = RealCompressionStream;
    compressionGates.length = 0;
  });
}

function installStorage(t, fixture = new MemoryIndexedDB()) {
  const previousIdb = globalThis.indexedDB;
  const previousRange = globalThis.IDBKeyRange;
  globalThis.indexedDB = fixture;
  globalThis.IDBKeyRange = FakeIDBKeyRange;
  t.after(() => {
    if (previousIdb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = previousIdb;
    if (previousRange === undefined) delete globalThis.IDBKeyRange;
    else globalThis.IDBKeyRange = previousRange;
  });
  return fixture;
}

async function openManager(t, fixture = new MemoryIndexedDB()) {
  const effective = fixture ?? new MemoryIndexedDB();
  installStorage(t, effective);
  const manager = new SaveManager();
  t.after(() => manager.close());
  await manager.init();
  return { manager, fixture: effective };
}

async function expectSaveError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SaveManagerError, `expected SaveManagerError, got ${error?.stack}`);
    assert.equal(error.code, code);
    return true;
  });
}

function makeMeta(overrides = {}) {
  const inventory = Array.from({ length: 36 }, () => ({ blockId: BlockId.AIR, count: 0 }));
  inventory[0] = { blockId: BlockId.STONE, count: 12 };
  return {
    id: 'world-a',
    name: 'Legacy World',
    seed: 117,
    createdAt: 1000,
    updatedAt: 1000,
    playerPos: [1.5, 50, 2.5],
    playerYaw: 0.25,
    playerPitch: -0.1,
    gameMode: 'survival',
    renderDistance: 10,
    worldTime: 6000,
    gameTick: 100,
    hotbarIndex: 0,
    inventory,
    scheduledTicks: [],
    ...overrides,
  };
}

function makeChunk(cx = 0, cz = 0, blockId = BlockId.RED_BED) {
  const chunk = new Chunk(cx, cz);
  chunk.setBlock(1, 50, 2, blockId, 0x5a);
  return chunk;
}

function makeDetailedChunk() {
  const chunk = new Chunk(3, -4);
  chunk.setBlock(0, MIN_Y, 0, BlockId.BEDROCK);
  chunk.setBlock(15, 63, 15, BlockId.CHEST, 0x7f);
  chunk.setPower(15, 63, 15, 13);
  chunk.setBlockEntity(15, 63, 15, {
    type: 'chest',
    data: { items: [{ blockId: BlockId.STONE, count: 5 }], nested: { list: [1, 2, 3] } },
  });
  chunk.setBlock(4, -21, 7, BlockId.DIRT, 3);
  chunk.setBlockEntity(4, -21, 7, { type: 'furnace', data: { burnTicks: 17 } });
  return chunk;
}

function rawWithBlockEntities(jsonText) {
  const jsonBytes = new TextEncoder().encode(jsonText);
  const raw = new Uint8Array(5 + 1 + SUBCHUNK_VOLUME * 2 + SUBCHUNK_VOLUME + 4 + jsonBytes.length);
  raw.set([0x57, 0x43, 0x4b, 1, 1]);
  raw[5] = 2;
  const view = new DataView(raw.buffer);
  const lengthOffset = 6 + SUBCHUNK_VOLUME * 2 + SUBCHUNK_VOLUME;
  view.setUint32(lengthOffset, jsonBytes.length, true);
  raw.set(jsonBytes, lengthOffset + 4);
  return raw;
}

test('WCK v1 round-trips every section field and validates empty payloads', () => {
  const chunk = makeDetailedChunk();
  const raw = chunk.serializeRaw();
  assert.doesNotThrow(() => validateChunkRaw(raw));

  const restored = Chunk.fromRaw(3, -4, raw);
  assert.equal(restored.getBlock(0, MIN_Y, 0), BlockId.BEDROCK);
  assert.equal(restored.getBlock(15, 63, 15), BlockId.CHEST);
  assert.equal(restored.getMeta(15, 63, 15), 0x7f);
  assert.equal(restored.getPower(15, 63, 15), 13);
  assert.equal(restored.getBlock(4, -21, 7), BlockId.DIRT);
  assert.equal(restored.getMeta(4, -21, 7), 3);
  assert.deepEqual(restored.getBlockEntity(15, 63, 15), {
    type: 'chest',
    data: { items: [{ blockId: BlockId.STONE, count: 5 }], nested: { list: [1, 2, 3] } },
  });
  assert.deepEqual(restored.getBlockEntity(4, -21, 7), {
    type: 'furnace',
    data: { burnTicks: 17 },
  });
  assert.equal(restored.dirtySave, false);
  assert.equal(restored.generated, true);
  assert.deepEqual(Array.from(restored.serializeRaw()), Array.from(raw));

  const empty = new Chunk(0, 0).serializeRaw();
  assert.deepEqual(Array.from(empty), [0x57, 0x43, 0x4b, 1, 0]);
  validateChunkRaw(empty);
  const restoredEmpty = Chunk.fromRaw(0, 0, empty);
  assert.equal(restoredEmpty.getBlock(0, 0, 0), BlockId.AIR);
  assert.ok(restoredEmpty.subChunks.every((section) => section === null));
});

test('invalid WCK payloads are rejected atomically with a specific reason', () => {
  const valid = makeDetailedChunk().serializeRaw();
  const expectReason = (bytes, reason) => {
    assert.throws(
      () => validateChunkRaw(bytes),
      (error) => error instanceof ChunkFormatError && error.reason === reason,
      reason,
    );
  };

  for (const length of [0, 1, 3, 4, 5, 10, valid.length - 1]) {
    expectReason(valid.slice(0, length), length <= 3 ? 'invalid-header' : 'truncated');
  }
  const badMagic = valid.slice();
  badMagic[2] = 0;
  expectReason(badMagic, 'invalid-header');
  const futureVersion = valid.slice();
  futureVersion[3] = 2;
  expectReason(futureVersion, 'unsupported-version');
  const unknownFlags = valid.slice();
  unknownFlags[5] |= 0x04;
  expectReason(unknownFlags, 'invalid-section');
  const trailing = new Uint8Array(valid.length + 1);
  trailing.set(valid);
  expectReason(trailing, 'trailing-bytes');

  assert.throws(
    () => validateChunkRaw(rawWithBlockEntities('{"not":"an array"}')),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );
  assert.throws(
    () => validateChunkRaw(rawWithBlockEntities('[[5000,{"type":"chest","data":{}}]]')),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );
  assert.throws(
    () =>
      validateChunkRaw(
        rawWithBlockEntities(
          '[[1,{"type":"chest","data":{}}],[1,{"type":"furnace","data":{}}]]',
        ),
      ),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );
  assert.throws(
    () => validateChunkRaw(rawWithBlockEntities('[[1,{"type":"","data":{}}]]')),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );
  assert.throws(
    () => validateChunkRaw(rawWithBlockEntities('[[1,{"type":"chest","data":[]}]]')),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );
  assert.throws(
    () => validateChunkRaw(rawWithBlockEntities('[[1,')),
    (error) => error instanceof ChunkFormatError && error.reason === 'invalid-block-entity',
  );

  const existing = new Chunk(3, -4);
  existing.setBlock(15, 63, 15, BlockId.CHEST, 0x7f);
  existing.dirtySave = false;
  assert.throws(() => existing.deserializeRaw(futureVersion), ChunkFormatError);
  assert.equal(existing.getBlock(15, 63, 15), BlockId.CHEST);
  assert.equal(existing.getPower(15, 63, 15), 0);
  assert.equal(existing.dirtySave, false);
});

test('loadChunkData returns null only for missing records and accepts legacy raw and gzip payloads', async (t) => {
  const { manager, fixture } = await openManager(t);
  assert.equal(await manager.loadChunkData('world-a', 9, 9), null);
  assert.equal(await manager.loadChunk('world-a', 9, 9), null);

  const rawChunk = makeChunk(2, -3, BlockId.DIRT);
  const gzipChunk = makeChunk(2, -2, BlockId.RED_BED);
  const rawBytes = rawChunk.serializeRaw();
  const gzipBytes = gzipSync(gzipChunk.serializeRaw());
  fixture.seedChunk({
    key: formatSavedChunkKey('world-a', 2, -3),
    worldId: 'world-a',
    cx: 2,
    cz: -3,
    encoding: 'raw',
    payload: rawBytes,
  });
  fixture.seedChunk({
    key: formatSavedChunkKey('world-a', 2, -2),
    worldId: 'world-a',
    cx: 2,
    cz: -2,
    payload: new Uint8Array(gzipBytes),
  });

  const loadedRaw = await manager.loadChunk('world-a', 2, -3);
  const loadedGzip = await manager.loadChunk('world-a', 2, -2);
  assert.equal(loadedRaw.getBlock(1, 50, 2), BlockId.DIRT);
  assert.equal(loadedRaw.getMeta(1, 50, 2), 0x5a);
  assert.equal(loadedGzip.getBlock(1, 50, 2), BlockId.RED_BED);

  loadedRaw.setBlock(1, 50, 2, BlockId.STONE, 9);
  const meta = makeMeta({ id: 'world-a' });
  assert.equal(await manager.saveDirtyChunks('world-a', [loadedRaw], meta), 1);
  const stored = fixture.rawRecord(CHUNKS_STORE, formatSavedChunkKey('world-a', 2, -3));
  assert.equal(stored.encoding, 'gzip');

  manager.close();
  const cold = new SaveManager();
  t.after(() => cold.close());
  await cold.init();
  const reread = await cold.loadChunk('world-a', 2, -3);
  assert.equal(reread.getBlock(1, 50, 2), BlockId.STONE);
  assert.equal(reread.getMeta(1, 50, 2), 9);
  assert.equal((await cold.loadWorldMeta('world-a')).seed, 117);
});

test('corrupt chunk records are rejected without deleting or overwriting stored data', async (t) => {
  const { manager, fixture } = await openManager(t);
  const key = (cx) => formatSavedChunkKey('world-a', cx, 0);
  const good = makeChunk(0, 0, BlockId.STONE).serializeRaw();
  const gzipGood = gzipSync(good);
  const cases = [
    { cx: 1, record: { key: key(1), worldId: 'world-a', cx: 1, cz: 0, encoding: 'raw', payload: new Uint8Array(3) }, code: 'corrupt-chunk' },
    { cx: 2, record: { key: key(2), worldId: 'world-a', cx: 2, cz: 0, encoding: 'gzip', payload: new Uint8Array(gzipGood.subarray(0, gzipGood.length - 4)) }, code: 'corrupt-chunk' },
    { cx: 3, record: { key: key(3), worldId: 'world-a', cx: 3, cz: 0, encoding: 'gzip', payload: new Uint8Array(gzipSync(Uint8Array.from([1, 2, 3, 4, 5]))) }, code: 'corrupt-chunk' },
    { cx: 4, record: { key: key(4), worldId: 'world-a', cx: 4, cz: 0, encoding: 'brotli', payload: new Uint8Array(good) }, code: 'corrupt-chunk' },
    { cx: 5, record: { key: key(5), worldId: 'other-world', cx: 5, cz: 0, encoding: 'raw', payload: new Uint8Array(good) }, code: 'corrupt-chunk' },
    { cx: 6, record: { key: key(6), worldId: 'world-a', cx: 7, cz: 0, encoding: 'raw', payload: new Uint8Array(good) }, code: 'corrupt-chunk' },
    { cx: 7, record: { key: key(7), worldId: 'world-a', cx: 7, cz: 0, encoding: 'raw', payload: 'not bytes' }, code: 'corrupt-chunk' },
  ];
  const future = good.slice();
  future[3] = 2;
  cases.push({ cx: 8, record: { key: key(8), worldId: 'world-a', cx: 8, cz: 0, encoding: 'raw', payload: future }, code: 'unsupported-chunk-version' });

  for (const entry of cases) {
    fixture.seedChunk(entry.record);
    await expectSaveError(manager.loadChunkData('world-a', entry.cx, 0), entry.code);
    const untouched = fixture.rawRecord(CHUNKS_STORE, key(entry.cx));
    assert.equal(untouched.key, key(entry.cx));
    assert.deepEqual(untouched.payload, entry.record.payload);
    assert.equal(untouched.encoding, entry.record.encoding);
  }

  const validKey = key(20);
  fixture.seedChunk({ key: validKey, worldId: 'world-a', cx: 20, cz: 0, encoding: 'raw', payload: new Uint8Array(good) });
  await expectSaveError(manager.saveChunkRaw('world-a', 20, 0, future), 'unsupported-chunk-version');
  await expectSaveError(manager.saveChunkRaw('world-a', 20, 0, new Uint8Array(2)), 'corrupt-chunk');
  const stillValid = await manager.loadChunk('world-a', 20, 0);
  assert.equal(stillValid.getBlock(1, 50, 2), BlockId.STONE);
});

test('world reads distinguish missing, denied and corrupt metadata and preserve optional fields', async (t) => {
  const { manager, fixture } = await openManager(t);
  assert.equal(await manager.loadWorldMeta('missing'), null);

  fixture.failNextOperation(WORLDS_STORE, 'get', new DOMException('denied', 'NotAllowedError'));
  await expectSaveError(manager.loadWorldMeta('world-a'), 'permission-denied');
  fixture.failNextOperation(CHUNKS_STORE, 'get', new Error('read failed'));
  await expectSaveError(manager.loadChunkData('world-a', 0, 0), 'read-failed');

  const corrupt = makeMeta({ id: 'corrupt-world', seed: Number.NaN });
  fixture.seedWorld(corrupt);
  await expectSaveError(manager.loadWorldMeta('corrupt-world'), 'corrupt-world');
  assert.ok(Number.isNaN(fixture.rawRecord(WORLDS_STORE, 'corrupt-world').seed));

  fixture.seedWorld(makeMeta({ id: 'bad-inventory', inventory: 'lost' }));
  await expectSaveError(manager.loadWorldMeta('bad-inventory'), 'corrupt-world');
  fixture.seedWorld(makeMeta({ id: 'bad-ticks', scheduledTicks: [{ x: 1 }] }));
  await expectSaveError(manager.loadWorldMeta('bad-ticks'), 'corrupt-world');
  fixture.seedWorld({ unrelated: true }, 'wrong-id');
  await expectSaveError(manager.loadWorldMeta('wrong-id'), 'corrupt-world');

  fixture.seedWorld(makeMeta({ id: 'valid-old', updatedAt: 5000 }));
  fixture.seedWorld(makeMeta({ id: 'valid-new', updatedAt: 9000 }));
  const originalWarn = console.warn;
  console.warn = () => {};
  let listed;
  try {
    listed = await manager.listWorlds();
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(listed.map((world) => world.id), ['valid-new', 'valid-old']);
});

test('legacy metadata round-trips snow boots, 36-slot inventory, armor, container and scheduled ticks', async (t) => {
  const { manager, fixture } = await openManager(t);
  const inventory = Array.from({ length: 36 }, (_, index) =>
    index < 3 ? { blockId: BlockId.STONE + index, count: index + 7 } : { blockId: BlockId.AIR, count: 0 },
  );
  const legacy = makeMeta({
    id: 'legacy',
    name: 'Old Snow Boots World',
    inventory,
    wearingSnowBoots: true,
    gameTick: 321,
    worldTime: 12000,
    worldTick: 654,
    scheduledTicks: [
      {
        x: 1, y: 40, z: 2, targetTick: 330, priority: -1, seqId: 4, blockId: BlockId.RED_BED,
        payload: { fluid: true, nested: { level: 7, tags: ['a', 'b'] } },
      },
    ],
    respawnPos: { pos: [8.5, 51, 8.5], bedPos: [10, 50, 11] },
    entities: [{ id: 'ax_legacy', pos: [3, 40, 4], yaw: 1.5, morph: 'blue', inWater: true }],
    droppedItems: [{ id: 'drop_legacy', itemId: BlockId.STONE, count: 4, pos: [2, 40, 2], ageTicks: 9 }],
    statusEffects: [{ id: 'speed', durationTicks: 120, amplifier: 1 }],
    vitals: {
      health: 17, maxHealth: 20, absorption: 2, foodLevel: 18,
      saturation: 4, exhaustion: 1.5, air: 250, fireTicks: 0, freezeTicks: 5,
    },
  });
  fixture.seedWorld(legacy);
  const detailed = makeDetailedChunk();
  fixture.seedChunk({
    key: formatSavedChunkKey('legacy', 3, -4),
    worldId: 'legacy',
    cx: 3,
    cz: -4,
    encoding: 'gzip',
    payload: new Uint8Array(gzipSync(detailed.serializeRaw())),
  });

  const stored = await manager.loadWorldMeta('legacy');
  assert.equal(stored.inventory.length, 36);
  assert.deepEqual(stored.inventory[2], { blockId: BlockId.STONE + 2, count: 9 });
  assert.equal(stored.armor.length, 4);
  assert.deepEqual(stored.armor[3], { blockId: BlockId.LEATHER_BOOTS, count: 1 });
  assert.equal(stored.wearingSnowBoots, true);
  assert.equal(stored.worldTick, 654);
  assert.equal(stored.scheduledTicks[0].payload.nested.level, 7);
  assert.deepEqual(stored.respawnPos, { pos: [8.5, 51, 8.5], bedPos: [10, 50, 11] });
  assert.equal(stored.entities[0].morph, 'blue');
  assert.equal(stored.droppedItems[0].count, 4);
  assert.equal(stored.statusEffects[0].id, 'speed');
  assert.equal(stored.vitals.health, 17);

  const oldContainerChunk = await manager.loadChunk('legacy', 3, -4);
  assert.equal(oldContainerChunk.getPower(15, 63, 15), 13);
  assert.equal(oldContainerChunk.getBlockEntity(15, 63, 15).type, 'chest');
  assert.deepEqual(oldContainerChunk.getBlockEntity(15, 63, 15).data.items, [
    { blockId: BlockId.STONE, count: 5 },
  ]);
  oldContainerChunk.setBlock(2, 40, 2, BlockId.GLOWSTONE, 4);
  assert.equal(await manager.saveDirtyChunks('legacy', [oldContainerChunk]), 1);

  stored.scheduledTicks[0].payload.nested.tags.push('c');
  stored.playerPos[0] = 99;
  const withArmor = makeMeta({
    id: 'legacy',
    ...stored,
    armor: [
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.AIR, count: 0 },
      { blockId: BlockId.LEATHER_BOOTS, count: 1 },
    ],
  });
  await manager.saveWorldMeta(withArmor);
  manager.close();

  const cold = new SaveManager();
  t.after(() => cold.close());
  await cold.init();
  const reloaded = await cold.loadWorldMeta('legacy');
  assert.equal(reloaded.inventory.length, 36);
  assert.equal(reloaded.armor.length, 4);
  assert.equal(reloaded.armor[3].blockId, BlockId.LEATHER_BOOTS);
  assert.equal(reloaded.wearingSnowBoots, true);
  assert.equal(reloaded.worldTick, 654);
  assert.deepEqual(reloaded.scheduledTicks[0].payload.nested.tags, ['a', 'b', 'c']);
  assert.deepEqual(reloaded.respawnPos.bedPos, [10, 50, 11]);
  assert.equal(reloaded.entities[0].id, 'ax_legacy');
  assert.equal(reloaded.vitals.freezeTicks, 5);
  const reloadedContainerChunk = await cold.loadChunk('legacy', 3, -4);
  assert.equal(reloadedContainerChunk.getBlock(2, 40, 2), BlockId.GLOWSTONE);
  assert.equal(reloadedContainerChunk.getMeta(2, 40, 2), 4);
  assert.equal(reloadedContainerChunk.getPower(15, 63, 15), 13);
  assert.equal(reloadedContainerChunk.getBlockEntity(15, 63, 15).type, 'chest');
  assert.equal(reloadedContainerChunk.getBlockEntity(4, -21, 7).type, 'furnace');
});

test('raw encoding fallback remains readable when gzip compression is unavailable', async (t) => {
  const { manager, fixture } = await openManager(t);
  const previous = globalThis.CompressionStream;
  globalThis.CompressionStream = undefined;
  t.after(() => {
    globalThis.CompressionStream = previous;
  });
  const worldId = 'world-raw';
  const chunk = makeChunk(0, 0, BlockId.DIRT);
  await manager.saveChunkData(worldId, chunk);
  const stored = fixture.rawRecord(CHUNKS_STORE, formatSavedChunkKey(worldId, 0, 0));
  assert.equal(stored.encoding, 'raw');
  const loaded = await manager.loadChunk(worldId, 0, 0);
  assert.equal(loaded.getBlock(1, 50, 2), BlockId.DIRT);
});

test('S1: an old autosave compression cannot overwrite a newer manual save snapshot', async (t) => {
  const { manager, fixture } = await openManager(t);
  installGatedCompression(t);
  const worldId = 'world-s1';
  const chunk = makeChunk(0, 0, BlockId.RED_BED);

  const oldGate = createCompressionGate();
  const autoSave = manager.saveDirtyChunks(worldId, [chunk], makeMeta({ id: worldId, gameTick: 10 }));
  await oldGate.started;
  await nextTurn();
  assert.equal(chunk.dirtySave, false, 'dirty is cleared while the snapshot is in flight');

  chunk.setBlock(1, 50, 2, BlockId.STONE, 0);
  assert.equal(chunk.dirtySave, true);
  let manualDone = false;
  const manualSave = manager
    .saveDirtyChunks(worldId, [chunk], makeMeta({ id: worldId, gameTick: 20 }))
    .then(() => {
      manualDone = true;
    });
  await nextTurn();
  assert.equal(manualDone, false, 'the second write waits for the serialized queue');

  const pending = await manager.loadChunk(worldId, 0, 0);
  assert.equal(pending.getBlock(1, 50, 2), BlockId.STONE, 'reads prefer the newest pending snapshot');

  oldGate.release();
  await Promise.all([autoSave, manualSave]);
  const finalRaw = await manager.loadChunkData(worldId, 0, 0);
  const finalChunk = Chunk.fromRaw(0, 0, finalRaw);
  assert.equal(finalChunk.getBlock(1, 50, 2), BlockId.STONE);
  assert.equal(fixture.rawRecord(WORLDS_STORE, worldId).gameTick, 20);
});

test('queued snapshots are deep copies and pending buffers are isolated from mutations', async (t) => {
  const { manager, fixture } = await openManager(t);
  installGatedCompression(t);
  const worldId = 'world-snapshot';
  const chunk = makeChunk(0, 0, BlockId.RED_BED);
  const meta = makeMeta({
    id: worldId,
    worldTick: 77,
    playerPos: [4.5, 50, 6.5],
    scheduledTicks: [
      { x: 0, y: 40, z: 0, targetTick: 200, priority: 0, seqId: 1, blockId: BlockId.STONE, payload: { nested: { level: 3 }, list: [1, 2] } },
    ],
  });

  const gate = createCompressionGate();
  const saving = manager.saveDirtyChunks(worldId, [chunk], meta);
  await gate.started;

  meta.inventory[0].count = 1;
  meta.playerPos[0] = 999;
  meta.scheduledTicks[0].targetTick = 1;
  meta.scheduledTicks[0].payload.nested.level = 0;
  meta.scheduledTicks[0].payload.list.push(99);
  meta.worldTick = 0;
  chunk.setBlock(1, 50, 2, BlockId.STONE, 0);

  const pendingBytes = await manager.loadChunkData(worldId, 0, 0);
  assert.equal(Chunk.fromRaw(0, 0, pendingBytes).getBlock(1, 50, 2), BlockId.RED_BED);
  pendingBytes.fill(0);
  const pendingAgain = await manager.loadChunkData(worldId, 0, 0);
  assert.equal(Chunk.fromRaw(0, 0, pendingAgain).getBlock(1, 50, 2), BlockId.RED_BED);

  gate.release();
  await saving;
  assert.equal(chunk.dirtySave, true, 'an edit during compression remains dirty');
  const storedMeta = fixture.rawRecord(WORLDS_STORE, worldId);
  assert.equal(storedMeta.inventory[0].count, 12);
  assert.deepEqual(storedMeta.playerPos, [4.5, 50, 6.5]);
  assert.equal(storedMeta.scheduledTicks[0].targetTick, 200);
  assert.equal(storedMeta.scheduledTicks[0].payload.nested.level, 3);
  assert.deepEqual(storedMeta.scheduledTicks[0].payload.list, [1, 2]);
  assert.equal(storedMeta.worldTick, 77);
  assert.equal(storedMeta.updatedAt >= 1000, true);
  const storedChunk = Chunk.fromRaw(0, 0, await manager.loadChunkData(worldId, 0, 0));
  assert.equal(storedChunk.getBlock(1, 50, 2), BlockId.RED_BED);
});

test('failed world and multi-chunk transaction rolls back everything, restores dirty flags, and retries', async (t) => {
  const { manager, fixture } = await openManager(t);
  const worldId = 'world-retry';
  const first = makeChunk(0, 0, BlockId.RED_BED);
  const second = makeChunk(1, 0, BlockId.DIRT);
  const baseMeta = makeMeta({ id: worldId, gameTick: 10, worldTick: 100 });
  assert.equal(await manager.saveDirtyChunks(worldId, [first, second], baseMeta), 2);

  first.setBlock(1, 50, 2, BlockId.STONE, 1);
  second.setBlock(1, 50, 2, BlockId.CHEST, 2);
  const updatedMeta = makeMeta({ id: worldId, gameTick: 50, worldTick: 200, playerPos: [7, 51, 8] });
  fixture.failNextOperation(CHUNKS_STORE, 'put', new Error('simulated disk full'));
  await expectSaveError(
    manager.saveDirtyChunks(worldId, [first, second], updatedMeta),
    'write-failed',
  );

  assert.equal(first.dirtySave, true);
  assert.equal(second.dirtySave, true);
  assert.equal(fixture.rawRecord(WORLDS_STORE, worldId).gameTick, 10);
  assert.deepEqual(fixture.rawRecord(WORLDS_STORE, worldId).playerPos, [1.5, 50, 2.5]);
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.STONE, 'pending retains newest edits');
  assert.equal((await manager.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.CHEST);

  // A separate reader has no pending overlay and proves the aborted transaction committed nothing.
  const rawReader = new SaveManager();
  t.after(() => rawReader.close());
  await rawReader.init();
  assert.equal((await rawReader.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.RED_BED);
  assert.equal((await rawReader.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
  assert.equal((await rawReader.loadWorldMeta(worldId)).gameTick, 10);

  // Saving metadata retries the failed pending chunk snapshots in the same transaction.
  await manager.saveWorldMeta(updatedMeta);
  assert.equal(fixture.rawRecord(WORLDS_STORE, worldId).gameTick, 50);
  assert.equal((await rawReader.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.STONE);
  assert.equal((await rawReader.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.CHEST);
  assert.equal((await rawReader.loadWorldMeta(worldId)).gameTick, 50);
});

test('a failed chunk write preserves its snapshot for cross-coordinate retry and later writes continue', async (t) => {
  const { manager, fixture } = await openManager(t);
  installGatedCompression(t);
  const worldId = 'world-cross';
  const chunkA = makeChunk(0, 0, BlockId.RED_BED);
  const gateA = createCompressionGate();
  const first = manager.saveChunkData(worldId, chunkA);
  await gateA.started;
  fixture.failNextOperation(CHUNKS_STORE, 'put', new Error('transient write failure'));
  const failed = assert.rejects(first, (error) => error instanceof SaveManagerError && error.code === 'write-failed');
  await nextTurn();
  gateA.release();
  await failed;
  assert.equal(chunkA.dirtySave, true);

  const chunkB = makeChunk(1, 0, BlockId.DIRT);
  const gateB = createCompressionGate();
  const saveB = manager.saveChunkData(worldId, chunkB);
  await gateB.started;
  const chunkC = makeChunk(2, 0, BlockId.STONE);
  const gateC = createCompressionGate();
  const saveC = manager.saveChunkData(worldId, chunkC);
  await nextTurn();
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.RED_BED);
  assert.equal((await manager.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
  gateB.release();
  gateC.release();
  await Promise.all([saveB, saveC]);
  for (const [cx, block] of [[0, BlockId.RED_BED], [1, BlockId.DIRT], [2, BlockId.STONE]]) {
    const loaded = await manager.loadChunk(worldId, cx, 0);
    assert.equal(loaded.getBlock(1, 50, 2), block);
  }
  const keys = fixture.rawRecords(CHUNKS_STORE).map((record) => record.key).sort();
  assert.deepEqual(keys, [
    formatSavedChunkKey(worldId, 0, 0),
    formatSavedChunkKey(worldId, 1, 0),
    formatSavedChunkKey(worldId, 2, 0),
  ]);
});

test('same and cross-coordinate writes finish in queue order and old tasks clear only their own pending record', async (t) => {
  const { manager } = await openManager(t);
  installGatedCompression(t);
  const worldId = 'world-order';
  const rawA1 = makeChunk(0, 0, BlockId.RED_BED).serializeRaw();
  const rawA2 = makeChunk(0, 0, BlockId.STONE).serializeRaw();
  const rawB = makeChunk(1, 0, BlockId.DIRT).serializeRaw();
  const rawA3 = makeChunk(0, 0, BlockId.CHEST).serializeRaw();

  const gate1 = createCompressionGate();
  const gate2 = createCompressionGate();
  const first = manager.saveChunkRaw(worldId, 0, 0, rawA1);
  await gate1.started;
  const second = manager.saveChunkRaw(worldId, 1, 0, rawB);
  const third = manager.saveChunkRaw(worldId, 0, 0, rawA2);
  const fourth = manager.saveChunkRaw(worldId, 0, 0, rawA3);
  await nextTurn();

  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.CHEST);
  assert.equal((await manager.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
  gate1.release();
  await first;
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.CHEST, 'old completion cannot clear newer pending A');
  assert.equal((await manager.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
  gate2.release();
  await Promise.all([second, third, fourth]);
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.CHEST);
  assert.equal((await manager.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
});

test('delete failures keep the old world usable and queued delete plus re-entry keeps only the new save', async (t) => {
  const { manager, fixture } = await openManager(t);
  const worldId = 'world-delete';
  const oldChunk = makeChunk(0, 0, BlockId.RED_BED);
  await manager.saveDirtyChunks(worldId, [oldChunk], makeMeta({ id: worldId }));
  fixture.failNextOperation(WORLDS_STORE, 'delete', new Error('delete blocked'));
  await expectSaveError(manager.deleteWorld(worldId), 'delete-failed');
  assert.equal((await manager.loadWorldMeta(worldId)).seed, 117);
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.RED_BED);
  await manager.deleteWorld(worldId);
  assert.equal(await manager.loadWorldMeta(worldId), null);
  assert.equal(await manager.loadChunkData(worldId, 0, 0), null);

  installGatedCompression(t);
  const revisitId = 'world-revisit';
  const prior = makeChunk(0, 0, BlockId.RED_BED);
  const gate = createCompressionGate();
  const priorSave = manager.saveDirtyChunks(revisitId, [prior], makeMeta({ id: revisitId }));
  await gate.started;
  const deletion = manager.deleteWorld(revisitId);
  const newRaw = makeChunk(0, 0, BlockId.STONE).serializeRaw();
  const reentry = manager.saveChunkRaw(revisitId, 0, 0, newRaw);
  gate.release();
  await Promise.all([priorSave, deletion, reentry]);
  assert.equal(await manager.loadWorldMeta(revisitId), null);
  const finalChunk = await manager.loadChunk(revisitId, 0, 0);
  assert.equal(finalChunk.getBlock(1, 50, 2), BlockId.STONE);
});

test('unloaded chunk revisit reads failed pending edits and a later cold open reads the retried commit', async (t) => {
  const { manager, fixture } = await openManager(t);
  installGatedCompression(t);
  const worldId = 'world-unload';
  const initial = makeChunk(0, 0, BlockId.RED_BED);
  await manager.saveDirtyChunks(worldId, [initial], makeMeta({ id: worldId, gameTick: 1 }));

  const edited = makeChunk(0, 0, BlockId.STONE);
  const gate = createCompressionGate();
  fixture.failNextOperation(CHUNKS_STORE, 'put', new Error('unload write interrupted'));
  const unloadSave = manager.saveChunkData(worldId, edited);
  await gate.started;
  const failed = assert.rejects(unloadSave, (error) => error instanceof SaveManagerError && error.code === 'write-failed');
  // Re-entering the same coordinate before the failed unload settles still sees the newest edit.
  const revisited = await manager.loadChunk(worldId, 0, 0);
  assert.equal(revisited.getBlock(1, 50, 2), BlockId.STONE);
  gate.release();
  await failed;
  assert.equal(edited.dirtySave, true);
  assert.equal((await manager.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.STONE);

  // A later unrelated save retries the pending failed snapshot and commits the newest edits on disk.
  const other = makeChunk(1, 0, BlockId.DIRT);
  await manager.saveChunkData(worldId, other);
  manager.close();
  const cold = new SaveManager();
  t.after(() => cold.close());
  await cold.init();
  assert.equal((await cold.loadChunk(worldId, 0, 0)).getBlock(1, 50, 2), BlockId.STONE);
  assert.equal((await cold.loadChunk(worldId, 1, 0)).getBlock(1, 50, 2), BlockId.DIRT);
});

test('open denial is typed and a subsequent init can recover', async (t) => {
  const fixture = new MemoryIndexedDB();
  installStorage(t, fixture);
  fixture.failNextOpen(new DOMException('blocked', 'SecurityError'));
  const manager = new SaveManager();
  t.after(() => manager.close());
  await expectSaveError(manager.init(), 'permission-denied');
  await manager.init();
  assert.equal(manager.isInitialized(), true);
  assert.equal(await manager.loadWorldMeta('world-a'), null);
});
