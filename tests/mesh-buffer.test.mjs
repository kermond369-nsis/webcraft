import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as THREE from 'three/webgpu';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { MeshBuilder, createEmptyMeshBufferData, packColorByte } =
  await vite.ssrLoadModule('/src/voxel/mesh/MeshBuffer.ts');
const { collectMeshTransferables, meshChunk } =
  await vite.ssrLoadModule('/src/voxel/GreedyMesher.ts');
const { executeChunkBuildTask } =
  await vite.ssrLoadModule('/src/workers/chunk.worker.ts');
const { WorldGenerator } = await vite.ssrLoadModule('/src/world/WorldGenerator.ts');
const { Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { computeInitialChunkLight } =
  await vite.ssrLoadModule('/src/voxel/LightingEngine.ts');
const { VoxelMaterials } = await vite.ssrLoadModule('/src/renderer/VoxelMaterial.ts');
const { createWorkerMeshAccessor } =
  await vite.ssrLoadModule('/src/voxel/mesh/WorkerMeshAccessor.ts');

function makeIndexedBuilder(vertexCount, triIndices) {
  const builder = new MeshBuilder(1);
  for (let i = 0; i < vertexCount; i++) {
    builder.pushVertex(0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  }
  builder.pushTriIndices(triIndices[0], triIndices[1], triIndices[2]);
  return builder;
}

test('MeshBuilder packs exact normalized vertex attributes and tiled UVs', () => {
  assert.equal(packColorByte(1), 100);
  assert.equal(packColorByte(2.2), 220);
  assert.equal(packColorByte(2.55), 255);

  const builder = new MeshBuilder(1);
  const invSqrt3 = 1 / Math.sqrt(3);
  builder.pushVertex(
    0.25,
    1.5,
    15.75,
    invSqrt3,
    -invSqrt3,
    invSqrt3,
    0.25,
    15.5,
    240,
    14 / 15,
    7 / 15,
    0.42,
    1,
    0.5,
    0.2,
  );
  builder.pushVertex(1, 0, 0, 0, 1, 0, 1, 0, 12, 1, 0.5, 1);
  builder.pushVertex(1, 1, 0, 0, 1, 0, 1, 1, 12, 1, 0.5, 1);
  builder.pushVertex(0, 1, 0, 0, 1, 0, 0, 1, 12, 1, 0.5, 1);
  builder.pushQuadIndices(0, false);

  const data = builder.build();
  assert.deepEqual(Object.keys(data), [
    'positions',
    'uvs',
    'normals',
    'surface',
    'colors',
    'indices',
  ]);
  assert.ok(data.positions instanceof Float32Array);
  assert.ok(data.uvs instanceof Float32Array);
  assert.ok(data.normals instanceof Int8Array);
  assert.ok(data.surface instanceof Uint8Array);
  assert.ok(data.colors instanceof Uint8Array);
  assert.ok(data.indices instanceof Uint16Array);

  assert.deepEqual([...data.positions.slice(0, 3)], [0.25, 1.5, 15.75]);
  assert.deepEqual([...data.uvs.slice(0, 2)], [0.25, 15.5]);
  assert.deepEqual([...data.normals.slice(0, 4)], [73, -73, 73, 0]);
  assert.deepEqual([...data.surface.slice(0, 4)], [240, 238, 119, 107]);
  assert.deepEqual([...data.colors.slice(0, 4)], [100, 50, 20, 0]);
  assert.deepEqual([...data.indices], [0, 1, 2, 0, 2, 3]);
  assert.equal(Math.round((data.surface[0] / 255) * 255), 240);
  assert.ok(Math.abs((data.colors[0] / 255) * 2.55 - 1) < 1e-7);

  for (let i = 0; i < 4; i++) {
    assert.equal(data.normals[i * 4 + 3], 0);
    assert.equal(data.colors[i * 4 + 3], 0);
  }
  assert.equal(
    data.positions.byteLength +
      data.uvs.byteLength +
      data.normals.byteLength +
      data.surface.byteLength +
      data.colors.byteLength,
    32 * 4,
  );
  assert.equal(data.positions.byteLength / 4, 12);
  assert.equal(data.uvs.byteLength / 4, 8);
  assert.equal(data.normals.byteLength / 4, 4);
  assert.equal(data.surface.byteLength / 4, 4);
  assert.equal(data.colors.byteLength / 4, 4);
});

test('empty and maximum-index buffers use the contracted array types', () => {
  const empty = createEmptyMeshBufferData();
  assert.deepEqual(Object.keys(empty), [
    'positions',
    'uvs',
    'normals',
    'surface',
    'colors',
    'indices',
  ]);
  assert.ok(empty.positions instanceof Float32Array);
  assert.ok(empty.uvs instanceof Float32Array);
  assert.ok(empty.normals instanceof Int8Array);
  assert.ok(empty.surface instanceof Uint8Array);
  assert.ok(empty.colors instanceof Uint8Array);
  assert.ok(empty.indices instanceof Uint16Array);
  for (const array of Object.values(empty)) assert.equal(array.byteLength, 0);

  const atU16Limit = makeIndexedBuilder(65535, [65532, 65533, 65534]).build();
  assert.ok(atU16Limit.indices instanceof Uint16Array);
  assert.deepEqual([...atU16Limit.indices], [65532, 65533, 65534]);

  const atU16ExclusiveLimit = makeIndexedBuilder(65536, [65533, 65534, 65535]).build();
  assert.ok(atU16ExclusiveLimit.indices instanceof Uint32Array);
  assert.deepEqual([...atU16ExclusiveLimit.indices], [65533, 65534, 65535]);

  const beyondU16 = makeIndexedBuilder(65537, [65534, 65535, 65536]).build();
  assert.ok(beyondU16.indices instanceof Uint32Array);
  assert.deepEqual([...beyondU16.indices], [65534, 65535, 65536]);
});

test('transfer list owns one complete buffer per live array without duplicates', () => {
  const builder = new MeshBuilder(1);
  builder.emitBox(0, 0, 0, 1, 1, 1, 1, 2, 3, 1, 1, 1);
  const payload = {
    cx: 0,
    cz: 0,
    sy: 0,
    opaque: builder.build(),
    custom: createEmptyMeshBufferData(),
    translucent: createEmptyMeshBufferData(),
  };
  const transferables = [];
  collectMeshTransferables(payload, transferables);
  assert.equal(transferables.length, 6);
  assert.equal(new Set(transferables).size, transferables.length);

  for (const key of ['positions', 'uvs', 'normals', 'surface', 'colors', 'indices']) {
    const array = payload.opaque[key];
    assert.equal(array.byteOffset, 0);
    assert.equal(array.byteLength, array.buffer.byteLength);
    assert.ok(transferables.includes(array.buffer));
  }

  const expectedLengths = Object.fromEntries(
    Object.entries(payload.opaque).map(([key, array]) => [key, array.byteLength]),
  );
  const cloned = structuredClone(payload, { transfer: transferables });
  for (const key of Object.keys(expectedLengths)) {
    assert.equal(payload.opaque[key].byteLength, 0);
    assert.equal(cloned.opaque[key].byteLength, expectedLengths[key]);
  }
});

test('chunk worker response transfers every live buffer exactly once', () => {
  const { response, transferables } = executeChunkBuildTask({
    jobId: 7,
    cx: -1,
    cz: 2,
    seed: 117,
  });
  assert.ifError(response.error);
  assert.equal(new Set(transferables).size, transferables.length);

  const expected = new Set();
  for (const subChunk of response.subChunks) {
    if (!subChunk) continue;
    for (const value of [
      subChunk.blocks.buffer,
      subChunk.meta.buffer,
      subChunk.light.buffer,
      subChunk.power?.buffer,
    ]) {
      if (value && value.byteLength > 0) expected.add(value);
    }
  }

  const nonEmptyViews = [];
  for (let sy = 0; sy < response.meshes.length; sy++) {
    for (const pass of ['opaque', 'custom', 'translucent']) {
      for (const key of ['positions', 'uvs', 'normals', 'surface', 'colors', 'indices']) {
        const view = response.meshes[sy][pass][key];
        if (view.byteLength === 0) continue;
        assert.equal(view.byteOffset, 0);
        assert.equal(view.byteLength, view.buffer.byteLength);
        expected.add(view.buffer);
        nonEmptyViews.push({ sy, pass, key, original: view, byteLength: view.byteLength });
      }
    }
  }
  assert.ok(nonEmptyViews.length > 0);
  assert.equal(transferables.length, expected.size);
  for (const buffer of expected) assert.ok(transferables.includes(buffer));

  const cloned = structuredClone(response, { transfer: transferables });
  for (const entry of nonEmptyViews) {
    assert.equal(entry.original.byteLength, 0);
    assert.equal(
      cloned.meshes[entry.sy][entry.pass][entry.key].byteLength,
      entry.byteLength,
    );
  }
  for (let sy = 0; sy < cloned.meshes.length; sy++) {
    assert.ok(cloned.meshes[sy].opaque.positions instanceof Float32Array);
    assert.ok(cloned.meshes[sy].opaque.indices instanceof Uint16Array);
  }
});

test('generated chunk meshes keep topology, non-axis normals, tiled UVs and colors', () => {
  const world = new WorldGenerator(117);
  const chunk = new Chunk(0, 0);
  world.generateChunk(chunk);
  computeInitialChunkLight(chunk);
  const accessor = createWorkerMeshAccessor(chunk, world);
  const meshes = meshChunk(chunk, accessor);
  let opaqueVertices = 0;
  let customVertices = 0;
  let translucentVertices = 0;
  let maxUv = 0;
  let sawNonAxisNormal = false;
  let maxColorByte = 0;

  for (const mesh of meshes) {
    for (const pass of ['opaque', 'custom', 'translucent']) {
      const data = mesh[pass];
      const vertices = data.positions.length / 3;
      if (vertices === 0) {
        assert.equal(data.indices.length, 0);
        assert.equal(Object.values(data).reduce((sum, array) => sum + array.byteLength, 0), 0);
        continue;
      }
      if (pass === 'opaque') opaqueVertices += vertices;
      if (pass === 'custom') customVertices += vertices;
      if (pass === 'translucent') translucentVertices += vertices;

      assert.equal(data.uvs.length, vertices * 2);
      assert.equal(data.normals.length, vertices * 4);
      assert.equal(data.surface.length, vertices * 4);
      assert.equal(data.colors.length, vertices * 4);
      assert.equal(data.indices.length % 3, 0);
      let maxIndex = -1;
      for (const index of data.indices) {
        assert.ok(index < vertices);
        if (index > maxIndex) maxIndex = index;
      }
      if (maxIndex < 65535) assert.ok(data.indices instanceof Uint16Array);
      else assert.ok(data.indices instanceof Uint32Array);

      for (let i = 0; i < vertices; i++) {
        const n0 = data.normals[i * 4];
        const n1 = data.normals[i * 4 + 1];
        const n2 = data.normals[i * 4 + 2];
        assert.equal(data.normals[i * 4 + 3], 0);
        assert.ok(n0 !== 0 || n1 !== 0 || n2 !== 0);
        if (Math.abs(n0) > 1 && Math.abs(n1) > 1 && Math.abs(n2) > 1) {
          sawNonAxisNormal = true;
        }
        assert.equal(data.colors[i * 4 + 3], 0);
        maxColorByte = Math.max(
          maxColorByte,
          data.colors[i * 4],
          data.colors[i * 4 + 1],
          data.colors[i * 4 + 2],
        );
        maxUv = Math.max(maxUv, data.uvs[i * 2], data.uvs[i * 2 + 1]);
      }

      for (let i = 0; i < data.indices.length; i += 3) {
        const a = data.indices[i];
        const b = data.indices[i + 1];
        const c = data.indices[i + 2];
        const ax = data.positions[a * 3];
        const ay = data.positions[a * 3 + 1];
        const az = data.positions[a * 3 + 2];
        const e1x = data.positions[b * 3] - ax;
        const e1y = data.positions[b * 3 + 1] - ay;
        const e1z = data.positions[b * 3 + 2] - az;
        const e2x = data.positions[c * 3] - ax;
        const e2y = data.positions[c * 3 + 1] - ay;
        const e2z = data.positions[c * 3 + 2] - az;
        const cx = e1y * e2z - e1z * e2y;
        const cy = e1z * e2x - e1x * e2z;
        const cz = e1x * e2y - e1y * e2x;
        assert.ok(Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz));
        assert.ok(Math.hypot(cx, cy, cz) > 1e-8);
        const nx =
          data.normals[a * 4] + data.normals[b * 4] + data.normals[c * 4];
        const ny =
          data.normals[a * 4 + 1] + data.normals[b * 4 + 1] + data.normals[c * 4 + 1];
        const nz =
          data.normals[a * 4 + 2] + data.normals[b * 4 + 2] + data.normals[c * 4 + 2];
        if (pass === 'opaque') {
          assert.ok(cx * nx + cy * ny + cz * nz > 0);
        }
      }
    }
  }

  assert.ok(opaqueVertices > 0);
  assert.ok(customVertices > 0);
  assert.ok(translucentVertices > 0);
  assert.ok(maxUv > 1);
  assert.ok(sawNonAxisNormal);
  assert.ok(maxColorByte > 0 && maxColorByte <= 255);
});

test('VoxelMaterial keeps opaque, cutout and translucent render states', () => {
  const texture = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 2), 4, 4, 2);
  const materials = new VoxelMaterials(texture);
  const builder = new MeshBuilder(1);
  builder.emitBox(0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1);
  const data = builder.build();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 4, true));
  geometry.setAttribute('aSurface', new THREE.BufferAttribute(data.surface, 4, true));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(data.colors, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  assert.equal(geometry.getAttribute('normal').normalized, true);
  assert.equal(geometry.getAttribute('normal').itemSize, 4);
  assert.equal(geometry.getAttribute('aSurface').normalized, true);
  assert.equal(geometry.getAttribute('aColor').normalized, true);
  assert.ok(geometry.getIndex().array instanceof Uint16Array);
  assert.equal(materials.opaqueMaterial.transparent, false);
  assert.equal(materials.opaqueMaterial.depthWrite, true);
  assert.equal(materials.opaqueMaterial.side, THREE.FrontSide);
  assert.equal(materials.customMaterial.transparent, false);
  assert.equal(materials.customMaterial.alphaTest, 0.5);
  assert.equal(materials.customMaterial.side, THREE.DoubleSide);
  assert.ok(materials.customMaterial.opacityNode);
  assert.equal(materials.translucentMaterial.transparent, true);
  assert.equal(materials.translucentMaterial.depthWrite, false);
  assert.equal(materials.translucentMaterial.side, THREE.DoubleSide);
  assert.ok(materials.translucentMaterial.opacityNode);
  geometry.dispose();
  materials.dispose();
  texture.dispose();
});
