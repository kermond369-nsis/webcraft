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
  /** Index slots of rebuilt sections that now draw as degenerate triangles. */
  holes: number;
}

/** One merge input: a section range of a source buffer and its Y offset into column space. */
interface Part extends Section {
  data: MeshBufferData;
  lift: number;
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
function merge(parts: Part[]): { data: MeshBufferData; sections: Section[] } {
  let vertices = 0;
  let indices = 0;
  const sections: Section[] = [];
  for (const part of parts) {
    sections.push({
      sy: part.sy, start: indices, count: part.count, vertex: vertices, vertices: part.vertices,
      bounds: part.bounds,
    });
    vertices += part.vertices;
    indices += part.count;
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
    const part = parts[i];
    const src = part.data;
    const { start, vertex } = sections[i];
    const from = part.vertex;
    const to = from + part.vertices;
    data.positions.set(src.positions.subarray(from * 3, to * 3), vertex * 3);
    if (part.lift) {
      for (let j = vertex * 3 + 1; j < (vertex + part.vertices) * 3; j += 3) data.positions[j] += part.lift;
    }
    data.normals.set(src.normals.subarray(from * 4, to * 4), vertex * 4);
    data.uvs.set(src.uvs.subarray(from * 2, to * 2), vertex * 2);
    data.surface.set(src.surface.subarray(from * 4, to * 4), vertex * 4);
    data.colors.set(src.colors.subarray(from * 4, to * 4), vertex * 4);
    const offset = vertex - from;
    for (let j = 0; j < part.count; j++) data.indices[start + j] = src.indices[part.start + j] + offset;
  }
  return { data, sections };
}

/** A standalone section mesh as a merge input. Its attribute arrays are the worker buffers. */
function meshPart(sy: number, mesh: THREE.Mesh): Part {
  const geo = mesh.geometry;
  const attr = geo.attributes;
  const index = geo.index!;
  return {
    sy, start: 0, count: index.count, vertex: 0, vertices: attr.position.count,
    bounds: geo.boundingBox!.clone().translate(mesh.position),
    lift: sy * SUBCHUNK_SIZE,
    data: {
      positions: attr.position.array as Float32Array,
      normals: attr.normal.array as Int8Array,
      uvs: attr.uv.array as Float32Array,
      surface: attr.aSurface.array as Uint8Array,
      colors: attr.aColor.array as Uint8Array,
      indices: index.array as Uint16Array | Uint32Array,
    },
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
      if (this.far(column) && solids.some(pass => this.mergeable(column, pass))) this.pending.add(column);
    }
  }

  private batchFor(column: Column, pass: Pass): Batch | undefined {
    for (const batch of column.batches) if (batch.pass === pass) return batch;
    return undefined;
  }

  /** A pass merges when it has loose sections to absorb or a batch with retired ranges to repack. */
  private mergeable(column: Column, pass: Pass): boolean {
    const batch = this.batchFor(column, pass);
    if (batch?.holes) return true;
    let loose = 0;
    for (const slot of column.slots.values()) {
      if (slot[pass] && ++loose >= (batch ? 1 : 2)) return true;
    }
    return false;
  }

  /** Retire one section of a static batch in place. Only its index range is uploaded again. */
  private retire(batch: Batch, sy: number): void {
    const i = batch.sections.findIndex(section => section.sy === sy);
    if (i < 0) return;
    const [{ start, count, vertex }] = batch.sections.splice(i, 1);
    const index = batch.mesh.geometry.index!;
    (index.array as Uint16Array | Uint32Array).fill(vertex, start, start + count);
    index.addUpdateRange(start, count);
    index.needsUpdate = true;
    batch.holes += count;
    this.rangesDirty = true;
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
    // The other sections stay batched. Splitting the whole column made one seam repair
    // rebuild and upload every section, then merge them all again.
    for (let i = column.batches.length - 1; i >= 0; i--) {
      const batch = column.batches[i];
      this.retire(batch, sy);
      if (batch.sections.length) continue;
      this.remove(batch.mesh);
      column.batches.splice(i, 1);
    }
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
        if (!this.mergeable(column, pass)) continue;
        const batch = this.batchFor(column, pass);
        const loose: Array<[number, THREE.Mesh]> = [];
        for (const [sy, slot] of column.slots) {
          const mesh = slot[pass];
          if (mesh) loose.push([sy, mesh]);
        }
        const parts = loose.map(([sy, mesh]) => meshPart(sy, mesh));
        if (batch) {
          for (const section of batch.sections) parts.push({ ...section, data: batch.data, lift: 0 });
        }
        parts.sort((a, b) => a.sy - b.sy);
        const { data, sections } = merge(parts);
        const mesh = this.add(column, 0, data, pass);
        this.rangesDirty = true;
        if (batch) {
          this.remove(batch.mesh);
          column.batches.splice(column.batches.indexOf(batch), 1);
        }
        column.batches.push({ mesh, data, sections, pass, holes: 0 });
        for (const [sy, part] of loose) {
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
