import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Group, MeshBasicMaterial, PerspectiveCamera } from 'three';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { ChunkMeshes } = await vite.ssrLoadModule('/src/voxel/ChunkMeshes.ts');
const { createEmptyMeshBufferData, MeshBuilder } = await vite.ssrLoadModule('/src/voxel/GreedyMesher.ts');
const { ChunkRequests } = await vite.ssrLoadModule('/src/voxel/ChunkRequests.ts');

function cube(sy, visible = true) {
  const b = new MeshBuilder();
  b.emitBox(4, 1, 4, 5, 2, 5, 1, 1, 1, 1, 0, 1);
  const data = visible ? b.build() : createEmptyMeshBufferData();
  return { cx: 4, cz: -2, sy, opaque: data, custom: data, translucent: data };
}

test('distant solids batch per material, keep transparent ordering and retire one range on a local edit', (t) => {
  const group = new Group();
  const opaque = new MeshBasicMaterial();
  const custom = new MeshBasicMaterial();
  const translucent = new MeshBasicMaterial();
  const meshes = new ChunkMeshes(group, { opaque, custom, translucent });
  const disposals = new Map();
  const removed = new Set();
  group.addEventListener('childadded', ({ child }) => {
    child.addEventListener('dispose', () => {
      assert.equal(removed.has(child), false);
      removed.add(child);
    });
    const geo = child.geometry;
    const box = geo.boundingBox.clone();
    const sphere = geo.boundingSphere.clone();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    assert.ok(geo.boundingBox.equals(box));
    assert.ok(geo.boundingSphere.equals(sphere));
    disposals.set(geo, 0);
    geo.addEventListener('dispose', () => disposals.set(geo, disposals.get(geo) + 1));
  });
  t.after(() => {
    meshes.clear();
    for (const material of [opaque, custom, translucent]) material.dispose();
  });
  for (const sy of [6, 0, 4]) meshes.apply(cube(sy));
  const transparent = group.children.filter(m => m.material === translucent);
  const indices = group.children.reduce((n, m) => n + m.geometry.index.count, 0);
  meshes.compactUntil(Infinity, new Map([['4,-2,4', true]]));
  assert.equal(group.children.length, 9);
  meshes.apply(cube(4));
  transparent[2] = group.children.at(-1);
  meshes.compactUntil(Infinity);
  assert.equal(meshes.activeSections, 3);
  assert.equal(group.children.length, 5);
  assert.deepEqual(group.children.filter(m => m.material === translucent), transparent);
  assert.equal(group.children.reduce((n, m) => n + m.geometry.index.count, 0), indices);
  const merged = group.children.find(m => m.material === opaque);
  const camera = new PerspectiveCamera(40, 1, 0.1, 128);
  camera.position.set(68.5, 1.5, 2);
  meshes.prepareFrame(camera);
  assert.equal(merged.visible, true);
  assert.equal(merged.geometry.drawRange.start, cube(4).opaque.indices.length);
  assert.equal(merged.geometry.drawRange.count, cube(4).opaque.indices.length);
  camera.rotation.y = Math.PI;
  meshes.prepareFrame(camera);
  assert.equal(merged.visible, false);
  meshes.move(4, -2);
  const n = cube(0).opaque.indices.length;
  const vertices = cube(0).opaque.positions.length / 3;
  const index = merged.geometry.index;
  const version = index.version;
  let before = meshes.uploads;
  meshes.apply(cube(0, false));
  assert.equal(meshes.uploads, before);
  assert.equal(group.children.length, 4);
  assert.equal(meshes.activeSections, 2);
  assert.ok(index.version > version);
  assert.deepEqual(index.updateRanges, [{ start: 0, count: n }]);
  assert.ok(index.array.subarray(0, n).every(i => i === 0));
  assert.deepEqual([...index.array.subarray(n, 2 * n)], [...cube(4).opaque.indices].map(i => i + vertices));
  before = meshes.uploads;
  meshes.apply(cube(4));
  assert.equal(meshes.uploads - before, 3);
  assert.equal(group.children.length, 6);
  assert.ok(group.children.includes(merged));
  meshes.move(0, 0);
  meshes.compactUntil(Infinity);
  assert.equal(group.children.length, 4);
  assert.equal(meshes.activeSections, 2);
  const repacked = group.children.find(m => m.material === opaque);
  assert.notEqual(repacked, merged);
  assert.equal(repacked.geometry.index.count, 2 * n);
  const unchanged = cube(6).opaque;
  assert.deepEqual([...repacked.geometry.index.array.subarray(n)], [...unchanged.indices].map(i => i + vertices));
  assert.deepEqual(
    [...repacked.geometry.attributes.position.array.subarray(vertices * 3)],
    [...unchanged.positions].map((v, i) => (i % 3 === 1 ? v + 96 : v)),
  );
  assert.equal(repacked.geometry.attributes.aColor.normalized, true);
  meshes.prepareFrame(camera);
  assert.ok(group.children.filter(m => m.material !== translucent).every(m => !m.visible));
  meshes.disposeColumn('4,-2');
  meshes.clear();
  assert.equal(group.children.length, 0);
  assert.equal(meshes.activeSections, 0);
  assert.ok(disposals.size > 9);
  assert.equal(removed.size, disposals.size);
  assert.ok([...disposals.values()].every(count => count === 1));
});

test('deferred mounts are bounded, cancelled on reset and promoted for a spawn waiter', async () => {
  const requests = new ChunkRequests({ workerCount: 1 });
  const mounted = [];
  const start = () => requests.request(4, 0, 117, 16, () => mounted.push(4), true);
  start();
  await Promise.resolve();
  assert.equal(requests.readyCount, 1);
  requests.clear();
  requests.flushReady(10);
  assert.deepEqual(mounted, []);
  start();
  await Promise.resolve();
  await requests.wait(4, 0, start);
  assert.deepEqual(mounted, [4]);
  assert.equal(requests.size, 0);
  assert.equal(requests.readyCount, 0);
  requests.dispose();
});
