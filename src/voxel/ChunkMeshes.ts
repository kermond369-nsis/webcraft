import * as THREE from 'three';
import type { MeshBufferData, SubChunkMeshPayload } from '../core/types';
import { CHUNK_SIZE, MIN_Y, SUBCHUNK_SIZE, chunkKey } from './Chunk';
import type { ChunkMaterials } from './ChunkManager';

type Pass = keyof ChunkMaterials;
const solids = ['opaque', 'custom'] as const;
const passes = [...solids, 'translucent'] as const;

interface Section {
  sy: number;
  start: number;
  count: number;
  vertex: number;
  vertices: number;
  bounds: THREE.Box3;
}

interface Batch {
  pass: Pass;
  mesh: THREE.Mesh;
  data: MeshBufferData;
  sections: Section[];
}

interface Column {
  cx: number;
  cz: number;
  slots: Map<number, Partial<Record<Pass, THREE.Mesh>>>;
  batches: Batch[];
}

function geometry(data: MeshBufferData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 4, true));
  geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geo.setAttribute('aSurface', new THREE.BufferAttribute(data.surface, 4, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(data.colors, 4, true));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  // Terrain positions are packed XYZ without morph targets. Reuse the box center
  // instead of making Three scan the same positions again to find it.
  const positions = data.positions;
  geo.boundingBox = new THREE.Box3().setFromArray(positions);
  const sphere = new THREE.Sphere();
  const center = geo.boundingBox.getCenter(sphere.center);
  let radiusSq = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i] - center.x;
    const dy = positions[i + 1] - center.y;
    const dz = positions[i + 2] - center.z;
    radiusSq = Math.max(radiusSq, dx * dx + dy * dy + dz * dz);
  }
  sphere.radius = Math.sqrt(radiusSq);
  geo.boundingSphere = sphere;
  return geo;
}

/** Merge only like materials. Each range retains exact world bounds for conservative culling. */
function merge(parts: Array<[number, THREE.Mesh]>): { data: MeshBufferData; sections: Section[] } {
  let vertices = 0;
  let indices = 0;
  const sections: Section[] = [];
  for (const [sy, mesh] of parts) {
    const count = mesh.geometry.index!.count;
    const size = mesh.geometry.attributes.position.count;
    sections.push({
      sy, start: indices, count, vertex: vertices, vertices: size,
      bounds: mesh.geometry.boundingBox!.clone().translate(mesh.position),
    });
    vertices += size;
    indices += count;
  }
  const data: MeshBufferData = {
    positions: new Float32Array(vertices * 3),
    normals: new Int8Array(vertices * 4),
    uvs: new Float32Array(vertices * 2),
    surface: new Uint8Array(vertices * 4),
    colors: new Uint8Array(vertices * 4),
    indices: vertices <= 65535 ? new Uint16Array(indices) : new Uint32Array(indices),
  };
  for (let i = 0; i < parts.length; i++) {
    const { sy, start, vertex, count, vertices: size } = sections[i];
    const geo = parts[i][1].geometry;
    const attr = geo.attributes;
    data.positions.set(attr.position.array, vertex * 3);
    for (let j = vertex * 3 + 1; j < (vertex + size) * 3; j += 3) {
      data.positions[j] += sy * SUBCHUNK_SIZE;
    }
    data.normals.set(attr.normal.array, vertex * 4);
    data.uvs.set(attr.uv.array, vertex * 2);
    data.surface.set(attr.aSurface.array, vertex * 4);
    data.colors.set(attr.aColor.array, vertex * 4);
    const original = geo.index!.array;
    for (let j = 0; j < count; j++) data.indices[start + j] = original[j] + vertex;
  }
  return { data, sections };
}

/** Reopen a static column for editing. Never keep a second copy of all its source buffers. */
function slice(data: MeshBufferData, part: Section): MeshBufferData {
  const { sy, vertex, vertices, start, count } = part;
  const end = vertex + vertices;
  const positions = data.positions.slice(vertex * 3, end * 3);
  for (let i = 1; i < positions.length; i += 3) positions[i] -= sy * SUBCHUNK_SIZE;
  const indices = vertices <= 65535 ? new Uint16Array(count) : new Uint32Array(count);
  for (let i = 0; i < count; i++) indices[i] = data.indices[start + i] - vertex;
  return {
    positions, indices,
    normals: data.normals.slice(vertex * 4, end * 4),
    uvs: data.uvs.slice(vertex * 2, end * 2),
    surface: data.surface.slice(vertex * 4, end * 4),
    colors: data.colors.slice(vertex * 4, end * 4),
  };
}

/** Owns all terrain meshes. Transparent geometry always keeps its original sorting granularity. */
export class ChunkMeshes {
  private readonly columns = new Map<string, Column>();
  private readonly pending = new Set<Column>();
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly lastProjection = new THREE.Matrix4();
  private rangesDirty = true;
  private centerX = 0;
  private centerZ = 0;
  activeSections = 0;
  uploads = 0;

  constructor(private readonly group: THREE.Group, private readonly materials: ChunkMaterials) {}

  get pendingCount(): number { return this.pending.size; }

  private far(column: Column): boolean {
    return (column.cx - this.centerX) ** 2 + (column.cz - this.centerZ) ** 2 > 4;
  }

  move(cx: number, cz: number): void {
    this.centerX = cx;
    this.centerZ = cz;
    for (const column of this.columns.values()) {
      if (!column.batches.length && this.far(column)) this.pending.add(column);
    }
  }

  private add(column: Column, sy: number, data: MeshBufferData, pass: Pass): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry(data), this.materials[pass]);
    mesh.position.set(column.cx * CHUNK_SIZE, MIN_Y + sy * SUBCHUNK_SIZE, column.cz * CHUNK_SIZE);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.renderOrder = pass === 'translucent' ? 1 : 0;
    this.group.add(mesh);
    this.uploads++;
    return mesh;
  }

  private remove(mesh: THREE.Mesh): void {
    this.group.remove(mesh);
    // Three's common renderer tracks the object separately from its attributes.
    mesh.dispose();
    mesh.geometry.dispose();
  }

  apply(payload: SubChunkMeshPayload): void {
    const { cx, cz, sy } = payload;
    const key = chunkKey(cx, cz);
    let column = this.columns.get(key);
    if (!column) {
      column = { cx, cz, slots: new Map(), batches: [] };
      this.columns.set(key, column);
    }
    // Reopen once per edit burst. Subsequent local changes touch only their own section.
    for (const batch of column.batches) {
      for (const section of batch.sections) {
        if (section.sy === sy) continue;
        const slot = column.slots.get(section.sy)!;
        slot[batch.pass] = this.add(column, section.sy, slice(batch.data, section), batch.pass);
      }
      this.remove(batch.mesh);
    }
    column.batches.length = 0;
    const old = column.slots.get(sy);
    if (old) {
      for (const mesh of Object.values(old)) this.remove(mesh);
      column.slots.delete(sy);
      this.activeSections--;
    }
    const slot: Partial<Record<Pass, THREE.Mesh>> = {};
    for (const pass of passes) {
      if (payload[pass].indices.length) slot[pass] = this.add(column, sy, payload[pass], pass);
    }
    if (slot.opaque || slot.custom || slot.translucent) {
      column.slots.set(sy, slot);
      this.activeSections++;
    }
    if (this.far(column)) this.pending.add(column);
  }

  compactUntil(deadline: number, queued?: ReadonlyMap<string, unknown>): void {
    for (const column of this.pending) {
      if (performance.now() >= deadline) break;
      this.pending.delete(column);
      if (!this.far(column)) continue;
      // The last queued section re-enqueues this column. Avoid merging between edits.
      if (queued?.size && this.hasQueuedSection(column, queued)) continue;
      for (const pass of solids) {
        const parts: Array<[number, THREE.Mesh]> = [];
        for (const [sy, slot] of column.slots) {
          if (slot[pass]) parts.push([sy, slot[pass]]);
        }
        if (parts.length < 2) continue;
        parts.sort((a, b) => a[0] - b[0]);
        const { data, sections } = merge(parts);
        const mesh = this.add(column, 0, data, pass);
        this.rangesDirty = true;
        column.batches.push({ mesh, data, sections, pass });
        for (const [sy, part] of parts) {
          this.remove(part);
          delete column.slots.get(sy)![pass];
        }
      }
    }
  }

  private hasQueuedSection(column: Column, queued: ReadonlyMap<string, unknown>): boolean {
    const key = chunkKey(column.cx, column.cz);
    for (const sy of column.slots.keys()) {
      if (queued.has(`${key},${sy}`)) return true;
    }
    return false;
  }

  prepareFrame(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // A fixed camera needs a fresh range only when new batches enter the scene.
    if (!this.rangesDirty && this.lastProjection.equals(this.projection)) return;
    this.lastProjection.copy(this.projection);
    this.rangesDirty = false;
    this.frustum.setFromProjectionMatrix(this.projection, camera.coordinateSystem, camera.reversedDepth);
    for (const column of this.columns.values()) {
      for (const { mesh, sections } of column.batches) {
        let start = Infinity;
        let end = 0;
        for (const section of sections) {
          if (!this.frustum.intersectsBox(section.bounds)) continue;
          start = Math.min(start, section.start);
          end = section.start + section.count;
        }
        // A single contiguous range also draws any uncertain sections between the two ends.
        mesh.visible = end > start;
        if (mesh.visible) mesh.geometry.setDrawRange(start, end - start);
      }
    }
  }

  disposeColumn(key: string): void {
    const column = this.columns.get(key);
    if (!column) return;
    this.pending.delete(column);
    this.columns.delete(key);
    this.activeSections -= column.slots.size;
    for (const slot of column.slots.values()) {
      for (const mesh of Object.values(slot)) this.remove(mesh);
    }
    for (const batch of column.batches) this.remove(batch.mesh);
  }

  clear(): void {
    for (const key of this.columns.keys()) this.disposeColumn(key);
  }
}
