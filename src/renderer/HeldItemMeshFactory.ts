/**
 * Lightless WebGPU & WebGL2-Safe 3D Held-Item & Block Mesh Factory for WebCraft.
 *
 * Shared by `FirstPersonViewmodel` (Bug #5 right-hand overlay) and `PlayerAvatar`
 * (Bug #5 third-person held item socket), and safely usable for any `BlockId` (`0..435`):
 * - Standard cubes: cached 6-face `MeshBasicMaterial` shading using `tileCanvases`.
 * - Architectural & custom shapes: proportional 3D miniatures for slabs, stairs, torches,
 *   lightning rods, candles, lanterns, doors, trapdoors, plates, diodes, fences, fence gates,
 *   beds, anvils, cauldrons, campfires, hoppers, composters, daylight sensors & farmlands.
 * - Flat items & tools (`isItemOnly`): cached 16×16 pixel-extruded 3D `BufferGeometry` built
 *   synchronously from `atlas.iconCanvases` (1 draw call, genuine 3D thickness from all angles),
 *   plus a bespoke octagonal brushed-copper & amethyst 3D Spyglass tube!
 * - Zero-allocation per-frame lighting modulation via `applyLightTint(...)`.
 */

import * as THREE from 'three/webgpu';
import {
  BlockId,
  TextureId,
  getBlockDef,
  getBlockLightEmission,
  isItemOnly,
  isToolItem,
  type BlockDef,
} from '../voxel/BlockRegistry';

/** Subset of `TextureAtlasResult` needed to synthesize 3D held-item meshes. */
export interface HeldItemAtlasSource {
  tileCanvases: HTMLCanvasElement[];
  /** Optional 48×48 procedural icon canvases exposed by `TextureAtlasBuilder` (Wave 2). */
  iconCanvases?: ReadonlyMap<BlockId, HTMLCanvasElement>;
}

/** Display pose classification used by Viewmodel & PlayerAvatar to orient held items naturally. */
export type HeldItemDisplayKind = 'empty' | 'block' | 'tool' | 'spyglass' | 'flat';

/** Per-face directional shading multipliers matching `EffectsRenderer` & `VoxelMaterial`. */
const FACE_SHADES: readonly [number, number, number, number, number, number] = [
  0.78, // +X
  0.78, // -X
  1.0,  // +Y
  0.60, // -Y
  0.88, // +Z
  0.88, // -Z
];

interface ShadedMaterialUserData {
  baseR: number;
  baseG: number;
  baseB: number;
  isEmissivePart?: boolean;
}

/** Classifies how a given `BlockId` should be oriented & scaled in first- and third-person hands. */
export function classifyHeldItem(blockId: BlockId | number): HeldItemDisplayKind {
  if (blockId === BlockId.AIR) return 'empty';
  if (blockId === BlockId.SPYGLASS) return 'spyglass';

  const def = getBlockDef(blockId);
  if (
    isToolItem(blockId) ||
    blockId === BlockId.BOW ||
    blockId === BlockId.FLINT_AND_STEEL ||
    blockId === BlockId.SHIELD ||
    def.shape === 'torch' ||
    def.shape === 'rod'
  ) {
    return 'tool';
  }
  if (def.isItemOnly) {
    return 'flat';
  }
  switch (def.shape) {
    case 'cube':
    case 'slab':
    case 'stair':
    case 'plate':
    case 'button':
    case 'diode':
    case 'piston':
    case 'piston_head':
    case 'door':
    case 'trapdoor':
    case 'hopper':
    case 'fence':
    case 'fence_gate':
    case 'lantern':
    case 'bed':
    case 'campfire':
    case 'cauldron':
    case 'lectern':
    case 'anvil':
    case 'daylight':
    case 'farmland':
    case 'composter':
    case 'sculk_sensor':
    case 'candle':
    case 'azalea':
      return 'block';
    default:
      return 'flat';
  }
}

/** Creates a `BoxGeometry` with baked per-face directional vertex shading (matching `Axolotl.ts`). */
function createVertexShadedBox(
  w: number,
  h: number,
  d: number,
  hexColor: number,
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const normals = geo.getAttribute('normal');
  const count = normals.count;
  const colors = new Float32Array(count * 3);
  const base = new THREE.Color(hexColor);

  for (let i = 0; i < count; i++) {
    const nx = normals.getX(i);
    const ny = normals.getY(i);
    let shade = 0.90;
    if (ny > 0.5) shade = 1.06;
    else if (ny < -0.5) shade = 0.68;
    else if (Math.abs(nx) > 0.5) shade = 0.80;
    colors[i * 3] = Math.min(1, base.r * shade);
    colors[i * 3 + 1] = Math.min(1, base.g * shade);
    colors[i * 3 + 2] = Math.min(1, base.b * shade);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Builds a single-draw-call 3D pixel-extruded `BufferGeometry` from an RGBA canvas
 * downsampled to `grid × grid` (default `16 × 16`). Includes front face, back face,
 * and shaded perimeter edge strips for genuine Minecraft-style 3D thickness!
 */
function buildPixelExtrudedGeometry(
  sourceCanvas: HTMLCanvasElement,
  grid = 16,
  thickness = 1 / 16,
): THREE.BufferGeometry {
  let rgba: Uint8ClampedArray | null = null;
  if (typeof document !== 'undefined') {
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = grid;
    sampleCanvas.height = grid;
    const ctx = sampleCanvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, grid, grid);
      ctx.drawImage(sourceCanvas, 0, 0, grid, grid);
      rgba = ctx.getImageData(0, 0, grid, grid).data;
    }
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const halfT = thickness * 0.5;
  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    uv3: [number, number],
    shade: number,
  ): void => {
    const base = positions.length / 3;
    positions.push(...p0, ...p1, ...p2, ...p3);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    uvs.push(...uv0, ...uv1, ...uv2, ...uv3);
    colors.push(shade, shade, shade, shade, shade, shade, shade, shade, shade, shade, shade, shade);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  // Extruded 3D silhouette (prunes tiny <=2px disconnected sparkle dots like potion shimmer motes)
  if (rgba) {
    const opaque = new Uint8Array(grid * grid);
    let totalOpaque = 0;
    for (let py = 0; py < grid; py++) {
      for (let px = 0; px < grid; px++) {
        if (rgba[(py * grid + px) * 4 + 3] >= 96) {
          opaque[py * grid + px] = 1;
          totalOpaque++;
        }
      }
    }

    // 8-connected component filter: keep islands with >= 3 pixels (fallback to all if tiny icon)
    const kept = new Uint8Array(grid * grid);
    if (totalOpaque > 0) {
      const visited = new Uint8Array(grid * grid);
      const queue: number[] = [];
      let keptCount = 0;
      for (let idx = 0; idx < grid * grid; idx++) {
        if (!opaque[idx] || visited[idx]) continue;
        const comp: number[] = [];
        queue.length = 0;
        queue.push(idx);
        visited[idx] = 1;
        while (queue.length > 0) {
          const cur = queue.pop()!;
          comp.push(cur);
          const cx = cur % grid;
          const cy = (cur - cx) / grid;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= grid) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= grid) continue;
              const nIdx = ny * grid + nx;
              if (opaque[nIdx] && !visited[nIdx]) {
                visited[nIdx] = 1;
                queue.push(nIdx);
              }
            }
          }
        }
        if (comp.length >= 3) {
          for (let k = 0; k < comp.length; k++) {
            kept[comp[k]] = 1;
          }
          keptCount += comp.length;
        }
      }
      if (keptCount === 0) {
        kept.set(opaque);
      }
    }

    const isKeptCell = (x: number, y: number): boolean => {
      if (x < 0 || x >= grid || y < 0 || y >= grid) return false;
      return kept[y * grid + x] === 1;
    };

    const step = 1 / grid;
    for (let py = 0; py < grid; py++) {
      // Canvas y=0 is top (+0.5 world Y, v=1); y=grid-1 is bottom (-0.5 world Y, v=0)
      const yTop = 0.5 - py * step;
      const yBot = yTop - step;
      const vTop = 1 - py / grid;
      const vBot = 1 - (py + 1) / grid;
      const vCenter = 1 - (py + 0.5) / grid;

      // Row-merged front (+Z) & back (-Z) quads covering only kept islands (zero detached sparkles!)
      let px = 0;
      while (px < grid) {
        if (!isKeptCell(px, py)) {
          px++;
          continue;
        }
        const runStart = px;
        while (px < grid && isKeptCell(px, py)) {
          px++;
        }
        const runEnd = px;
        const xL = -0.5 + runStart * step;
        const xR = -0.5 + runEnd * step;
        const uL = runStart / grid;
        const uR = runEnd / grid;
        pushQuad(
          [xL, yBot, halfT], [xR, yBot, halfT], [xR, yTop, halfT], [xL, yTop, halfT],
          0, 0, 1,
          [uL, vBot], [uR, vBot], [uR, vTop], [uL, vTop],
          1.0,
        );
        pushQuad(
          [xR, yBot, -halfT], [xL, yBot, -halfT], [xL, yTop, -halfT], [xR, yTop, -halfT],
          0, 0, -1,
          [uR, vBot], [uL, vBot], [uL, vTop], [uR, vTop],
          0.92,
        );
      }

      // Extruded pixel perimeter walls around kept opaque cells
      for (let x = 0; x < grid; x++) {
        if (!isKeptCell(x, py)) continue;
        const xLeft = -0.5 + x * step;
        const xRight = xLeft + step;
        const uCenter = (x + 0.5) / grid;
        const uvC: [number, number] = [uCenter, vCenter];

        // Top edge (+Y)
        if (!isKeptCell(x, py - 1)) {
          pushQuad(
            [xLeft, yTop, halfT], [xRight, yTop, halfT], [xRight, yTop, -halfT], [xLeft, yTop, -halfT],
            0, 1, 0, uvC, uvC, uvC, uvC, 1.0,
          );
        }
        // Bottom edge (-Y)
        if (!isKeptCell(x, py + 1)) {
          pushQuad(
            [xLeft, yBot, -halfT], [xRight, yBot, -halfT], [xRight, yBot, halfT], [xLeft, yBot, halfT],
            0, -1, 0, uvC, uvC, uvC, uvC, 0.66,
          );
        }
        // Left edge (-X)
        if (!isKeptCell(x - 1, py)) {
          pushQuad(
            [xLeft, yBot, -halfT], [xLeft, yBot, halfT], [xLeft, yTop, halfT], [xLeft, yTop, -halfT],
            -1, 0, 0, uvC, uvC, uvC, uvC, 0.80,
          );
        }
        // Right edge (+X)
        if (!isKeptCell(x + 1, py)) {
          pushQuad(
            [xRight, yBot, halfT], [xRight, yBot, -halfT], [xRight, yTop, -halfT], [xRight, yTop, halfT],
            1, 0, 0, uvC, uvC, uvC, uvC, 0.80,
          );
        }
      }
    }
  } else {
    // Headless fallback without 2D canvas context
    pushQuad(
      [-0.5, -0.5, halfT], [0.5, -0.5, halfT], [0.5, 0.5, halfT], [-0.5, 0.5, halfT],
      0, 0, 1,
      [0, 0], [1, 0], [1, 1], [0, 1],
      1.0,
    );
    pushQuad(
      [0.5, -0.5, -halfT], [-0.5, -0.5, -halfT], [-0.5, 0.5, -halfT], [0.5, 0.5, -halfT],
      0, 0, -1,
      [1, 0], [0, 0], [0, 1], [1, 1],
      0.92,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Shared 3D held-item mesh factory caching GPU textures & geometries across
 * first-person viewmodel and third-person player avatar instances.
 */
export class HeldItemMeshFactory {
  private readonly atlas: HeldItemAtlasSource;
  private readonly tileTexCache = new Map<TextureId, THREE.CanvasTexture>();
  private readonly iconTexCache = new Map<BlockId, THREE.CanvasTexture>();
  private readonly extrudedGeoCache = new Map<BlockId, THREE.BufferGeometry>();
  private readonly boxGeoCache = new Map<string, THREE.BoxGeometry>();
  private readonly planeGeoCache = new Map<string, THREE.PlaneGeometry>();
  private readonly sharedGeometries: THREE.BufferGeometry[] = [];
  private readonly unitBoxGeo: THREE.BoxGeometry;
  private readonly slabBoxGeo: THREE.BoxGeometry;
  private readonly plateBoxGeo: THREE.BoxGeometry;
  private readonly spyglassParts: Array<{
    geo: THREE.BoxGeometry;
    px: number;
    py: number;
    pz: number;
    emissive?: boolean;
  }>;
  private disposed = false;

  constructor(atlas: HeldItemAtlasSource) {
    this.atlas = atlas;
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.slabBoxGeo = new THREE.BoxGeometry(1, 0.5, 1);
    this.plateBoxGeo = new THREE.BoxGeometry(0.92, 0.14, 0.92);
    this.sharedGeometries.push(this.unitBoxGeo, this.slabBoxGeo, this.plateBoxGeo);

    // Pre-build shared Spyglass tube geometries (brushed copper + brass bezel + amethyst lenses)
    this.spyglassParts = [
      // Rear eyepiece ferrule & lavender ocular crystal
      { geo: createVertexShadedBox(0.11, 0.11, 0.08, 0xa8552e), px: 0, py: 0, pz: 0.24 },
      { geo: createVertexShadedBox(0.08, 0.08, 0.02, 0xc78cff), px: 0, py: 0, pz: 0.285, emissive: true },
      // Inner sliding brass drawtube
      { geo: createVertexShadedBox(0.125, 0.125, 0.20, 0xd8a84e), px: 0, py: 0, pz: 0.11 },
      // Main hammered copper barrel
      { geo: createVertexShadedBox(0.155, 0.155, 0.26, 0xc96c3f), px: 0, py: 0, pz: -0.09 },
      // Decorative verdigris patina collar ring
      { geo: createVertexShadedBox(0.172, 0.172, 0.045, 0x4ca896), px: 0, py: 0, pz: -0.02 },
      // Flared polished brass objective bezel + glowing amethyst objective lens
      { geo: createVertexShadedBox(0.185, 0.185, 0.075, 0xe8be5e), px: 0, py: 0, pz: -0.24 },
      { geo: createVertexShadedBox(0.14, 0.14, 0.025, 0xd79eff), px: 0, py: 0, pz: -0.28, emissive: true },
    ];
    for (const part of this.spyglassParts) {
      this.sharedGeometries.push(part.geo);
    }
  }

  /**
   * Builds a lightweight `THREE.Group` representing `blockId` for holding in hand.
   * Geometries and textures are shared; per-instance materials are created so each
   * holder (1st-person viewmodel vs 3rd-person avatar) can apply independent light tinting.
   * Call `releaseItemMesh(group)` when swapping or disposing.
   */
  public createItemMesh(blockId: BlockId | number): THREE.Group {
    const group = new THREE.Group();
    group.name = `held_item_${blockId}`;
    if (blockId === BlockId.AIR || this.disposed) {
      return group;
    }

    // 1. Bespoke 3D Brass & Amethyst Spyglass Tube
    if (blockId === BlockId.SPYGLASS) {
      for (const part of this.spyglassParts) {
        const mat = this.makeVertexColorMat(part.emissive === true);
        const mesh = new THREE.Mesh(part.geo, mat);
        mesh.position.set(part.px, part.py, part.pz);
        mesh.frustumCulled = false;
        group.add(mesh);
      }
      return group;
    }

    const def = getBlockDef(blockId);

    // 2. Flat items, tools, weapons, armor, food, potions & sprite-like cave blocks -> 3D pixel-extruded icon
    if (
      isItemOnly(blockId) ||
      def.shape === 'cross' ||
      def.shape === 'dust' ||
      def.shape === 'vine' ||
      def.shape === 'crystal' ||
      def.shape === 'dripstone' ||
      def.shape === 'rail' ||
      def.shape === 'ladder' ||
      def.shape === 'pane' ||
      def.shape === 'lichen' ||
      def.shape === 'fire' ||
      def.shape === 'tripwire' ||
      def.shape === 'tripwire_hook' ||
      def.shape === 'brewing_stand' ||
      def.shape === 'dripleaf'
    ) {
      const mesh = this.createExtrudedItemMesh(blockId as BlockId, def);
      group.add(mesh);
      return group;
    }

    // 3. Torch / Soul Torch / Redstone Torch -> solid warm oak shaft + glowing flame tip (zero UV bleed!)
    if (def.shape === 'torch') {
      const isSoul = blockId === BlockId.SOUL_TORCH;
      const isRedstone = blockId === BlockId.REDSTONE_TORCH;
      const shaftGeo = this.getCachedBoxGeo(0.13, 0.58, 0.13, 0x875930);
      const collarGeo = this.getCachedBoxGeo(0.145, 0.06, 0.145, 0x3a2a1d);
      const flameOuterHex = isSoul ? 0x35e4eb : isRedstone ? 0xe5231b : 0xffb830;
      const flameCoreHex = isSoul ? 0xc2ffff : isRedstone ? 0xff8a65 : 0xfff5b8;
      const outerGeo = this.getCachedBoxGeo(0.16, 0.16, 0.16, flameOuterHex);
      const coreGeo = this.getCachedBoxGeo(0.09, 0.11, 0.09, flameCoreHex);

      const shaft = new THREE.Mesh(shaftGeo, this.makeVertexColorMat(false));
      shaft.position.set(0, -0.08, 0);
      shaft.frustumCulled = false;

      const collar = new THREE.Mesh(collarGeo, this.makeVertexColorMat(false));
      collar.position.set(0, 0.21, 0);
      collar.frustumCulled = false;

      const outerFlame = new THREE.Mesh(outerGeo, this.makeVertexColorMat(true));
      outerFlame.position.set(0, 0.30, 0);
      outerFlame.frustumCulled = false;

      const coreFlame = new THREE.Mesh(coreGeo, this.makeVertexColorMat(true));
      coreFlame.position.set(0, 0.36, 0);
      coreFlame.frustumCulled = false;

      group.add(shaft, collar, outerFlame, coreFlame);
      return group;
    }

    // 4. Lightning Rod -> twin-coil copper spire
    if (def.shape === 'rod') {
      const tex = this.getTileTexture(TextureId.LIGHTNING_ROD_IDLE);
      const addPart = (w: number, h: number, d: number, y: number) => {
        const m = new THREE.Mesh(this.getCachedBoxGeo(w, h, d), this.makeFaceMat(tex, 0.94, false, false, false));
        m.position.set(0, y, 0);
        m.frustumCulled = false;
        group.add(m);
      };
      addPart(0.32, 0.10, 0.32, -0.34);
      addPart(0.14, 0.62, 0.14, -0.02);
      addPart(0.28, 0.08, 0.28, -0.08);
      addPart(0.28, 0.08, 0.28, 0.12);
      addPart(0.24, 0.18, 0.24, 0.32);
      return group;
    }

    // 5. Candle -> miniature dipped wax stick + glowing golden flame
    if (def.shape === 'candle') {
      const tex = this.getTileTexture(def.textures.side);
      const wax = new THREE.Mesh(
        this.getCachedBoxGeo(0.20, 0.48, 0.20),
        this.makeFaceMat(tex, 0.96, false, false, false),
      );
      wax.position.set(0, -0.08, 0);
      wax.frustumCulled = false;
      const flameGeo = this.getCachedBoxGeo(0.08, 0.13, 0.08, 0xffd24a);
      const flame = new THREE.Mesh(flameGeo, this.makeVertexColorMat(true));
      flame.position.set(0, 0.25, 0);
      flame.frustumCulled = false;
      group.add(wax, flame);
      return group;
    }

    // 6. Lantern / Soul Lantern -> dark forged iron base, cap & handle framing luminous glass core
    if (def.shape === 'lantern') {
      const tex = this.getTileTexture(def.textures.side);
      const ironBase = new THREE.Mesh(
        this.getCachedBoxGeo(0.46, 0.08, 0.46, 0x353b45),
        this.makeVertexColorMat(false),
      );
      ironBase.position.set(0, -0.28, 0);
      ironBase.frustumCulled = false;

      const body = new THREE.Mesh(
        this.getCachedBoxGeo(0.40, 0.44, 0.40),
        this.makeFaceMat(tex, 1.0, false, false, true),
      );
      body.position.set(0, -0.02, 0);
      body.frustumCulled = false;

      const ironCap = new THREE.Mesh(
        this.getCachedBoxGeo(0.46, 0.09, 0.46, 0x353b45),
        this.makeVertexColorMat(false),
      );
      ironCap.position.set(0, 0.23, 0);
      ironCap.frustumCulled = false;

      const ironCrown = new THREE.Mesh(
        this.getCachedBoxGeo(0.28, 0.10, 0.28, 0x474f5c),
        this.makeVertexColorMat(false),
      );
      ironCrown.position.set(0, 0.32, 0);
      ironCrown.frustumCulled = false;

      const ring = new THREE.Mesh(
        this.getCachedBoxGeo(0.16, 0.12, 0.06, 0x5c6675),
        this.makeVertexColorMat(false),
      );
      ring.position.set(0, 0.42, 0);
      ring.frustumCulled = false;

      group.add(ironBase, body, ironCap, ironCrown, ring);
      return group;
    }

    // 6b. Campfire -> 4 crossed oak logs + glowing ember bed + 2 upright crossed flame planes
    if (def.shape === 'campfire') {
      const logTex = this.getTileTexture(TextureId.CAMPFIRE_LOG);
      const emberTex = this.getTileTexture(TextureId.LAVA);
      const fireTex = this.getTileTexture(TextureId.CAMPFIRE_FIRE);
      const addLog = (w: number, h: number, d: number, x: number, y: number, z: number) => {
        const m = new THREE.Mesh(
          this.getCachedBoxGeo(w, h, d),
          this.makeFaceMat(logTex, 0.92, false, false, false),
        );
        m.position.set(x, y, z);
        m.frustumCulled = false;
        group.add(m);
      };
      // Lower X logs & upper Z logs
      addLog(0.96, 0.22, 0.24, 0, -0.32, -0.28);
      addLog(0.96, 0.22, 0.24, 0, -0.32, 0.28);
      addLog(0.24, 0.22, 0.96, -0.28, -0.15, 0);
      addLog(0.24, 0.22, 0.96, 0.28, -0.15, 0);
      // Glowing ember bed in center
      const embers = new THREE.Mesh(
        this.getCachedBoxGeo(0.46, 0.16, 0.46),
        this.makeFaceMat(emberTex, 1.0, false, false, true),
      );
      embers.position.set(0, -0.30, 0);
      embers.frustumCulled = false;
      group.add(embers);
      // 2 upright crossed glowing flame sheets
      const planeGeo = this.getCachedPlaneGeo(0.76, 0.72);
      const f1 = new THREE.Mesh(planeGeo, this.makeFaceMat(fireTex, 1.0, false, true, true));
      f1.position.set(0, 0.12, 0);
      f1.rotation.y = Math.PI * 0.25;
      f1.frustumCulled = false;
      const f2 = new THREE.Mesh(planeGeo, this.makeFaceMat(fireTex, 1.0, false, true, true));
      f2.position.set(0, 0.12, 0);
      f2.rotation.y = -Math.PI * 0.25;
      f2.frustumCulled = false;
      group.add(f1, f2);
      return group;
    }

    // 7. Slab / Daylight / Stonecutter / Enchanting Table / Bed -> half-height block
    if (
      def.shape === 'slab' ||
      def.shape === 'daylight' ||
      def.shape === 'bed' ||
      def.shape === 'sculk_sensor'
    ) {
      const mats = this.buildCubeFaceMaterials(def);
      const mesh = new THREE.Mesh(this.slabBoxGeo, mats);
      mesh.position.set(0, -0.15, 0);
      mesh.frustumCulled = false;
      group.add(mesh);
      return group;
    }

    // 8. Stair -> 2-box L-shaped stair miniature
    if (def.shape === 'stair') {
      const matsA = this.buildCubeFaceMaterials(def);
      const matsB = this.buildCubeFaceMaterials(def);
      const baseMesh = new THREE.Mesh(this.slabBoxGeo, matsA);
      baseMesh.position.set(0, -0.25, 0);
      baseMesh.frustumCulled = false;
      const topStep = new THREE.Mesh(this.getCachedBoxGeo(1, 0.5, 0.5), matsB);
      topStep.position.set(0, 0.25, -0.25);
      topStep.frustumCulled = false;
      group.add(baseMesh, topStep);
      return group;
    }

    // 9. Plate / Diode / Trapdoor -> thin flat slab
    if (def.shape === 'plate' || def.shape === 'diode' || def.shape === 'trapdoor') {
      const mats = this.buildCubeFaceMaterials(def);
      const mesh = new THREE.Mesh(this.plateBoxGeo, mats);
      mesh.position.set(0, -0.22, 0);
      mesh.frustumCulled = false;
      group.add(mesh);
      return group;
    }

    // 10. Door -> thin tall miniature door panel
    if (def.shape === 'door') {
      const mats = this.buildCubeFaceMaterials(def);
      const mesh = new THREE.Mesh(this.getCachedBoxGeo(0.75, 1.0, 0.16), mats);
      mesh.frustumCulled = false;
      group.add(mesh);
      return group;
    }

    // 11. Fence / Fence Gate -> twin posts + crossbars
    if (def.shape === 'fence' || def.shape === 'fence_gate') {
      const tex = this.getTileTexture(def.textures.side);
      const addBar = (w: number, h: number, d: number, x: number, y: number) => {
        const m = new THREE.Mesh(this.getCachedBoxGeo(w, h, d), this.makeFaceMat(tex, 0.9, false, false, false));
        m.position.set(x, y, 0);
        m.frustumCulled = false;
        group.add(m);
      };
      addBar(0.22, 0.92, 0.22, -0.32, 0);
      addBar(0.22, 0.92, 0.22, 0.32, 0);
      addBar(0.68, 0.16, 0.12, 0, -0.14);
      addBar(0.68, 0.16, 0.12, 0, 0.22);
      return group;
    }

    // 12. Anvil -> 3-tier forged blacksmith silhouette
    if (def.shape === 'anvil') {
      const tex = this.getTileTexture(def.textures.side);
      const addPart = (w: number, h: number, d: number, y: number) => {
        const m = new THREE.Mesh(this.getCachedBoxGeo(w, h, d), this.makeFaceMat(tex, 0.9, false, false, false));
        m.position.set(0, y, 0);
        m.frustumCulled = false;
        group.add(m);
      };
      addPart(0.72, 0.24, 0.72, -0.36);
      addPart(0.32, 0.32, 0.48, -0.08);
      addPart(0.62, 0.36, 0.96, 0.26);
      return group;
    }

    // 13. Standard Cube / Cauldron / Composter / Hopper / Azalea / Farmland / Button / Lever
    const mats = this.buildCubeFaceMaterials(def);
    const mesh = new THREE.Mesh(this.unitBoxGeo, mats);
    if (def.shape === 'button') {
      mesh.scale.set(0.45, 0.22, 0.32);
    } else if (def.shape === 'lever') {
      mesh.scale.set(0.22, 0.65, 0.22);
    }
    mesh.frustumCulled = false;
    group.add(mesh);
    return group;
  }

  /**
   * Modulates every material inside a held-item `group` by local voxel luminance `lum` (`0.15..1.0`)
   * with optional self-emissive floor `emissiveBoost` (`0..1`). Zero heap allocations per frame.
   */
  public applyLightTint(group: THREE.Object3D, lum: number, emissiveBoost = 0): void {
    const baseLum = Math.max(0.18, Math.min(1.1, lum));
    const emLum = Math.max(baseLum, Math.max(0, Math.min(1.0, emissiveBoost)));

    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const matOrArr = mesh.material;
      if (Array.isArray(matOrArr)) {
        for (let i = 0; i < matOrArr.length; i++) {
          this.tintSingleMaterial(matOrArr[i], emLum);
        }
      } else if (matOrArr) {
        this.tintSingleMaterial(matOrArr, emLum);
      }
    });
  }

  /** Computes natural self-emissive glow boost (`0..1`) for a held block/item (e.g., Torch, Lantern, Lava Bucket). */
  public getHeldEmissiveBoost(blockId: BlockId | number): number {
    if (blockId === BlockId.AIR) return 0;
    const def = getBlockDef(blockId);
    const emit = Math.max(def.lightEmission, getBlockLightEmission(blockId, 0));
    if (emit > 0) return Math.min(1.0, 0.55 + (emit / 15) * 0.45);
    if (
      blockId === BlockId.GLOW_BERRIES ||
      blockId === BlockId.LAVA_BUCKET ||
      blockId === BlockId.CANDLE ||
      blockId === BlockId.AMETHYST_CANDLE ||
      blockId === BlockId.VERDIGRIS_CANDLE ||
      blockId === BlockId.CRIMSON_CANDLE
    ) {
      return 0.78;
    }
    return 0;
  }

  /** Disposes per-instance materials inside a group returned by `createItemMesh` (keeps shared textures/geometries). */
  public releaseItemMesh(group: THREE.Object3D): void {
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const matOrArr = mesh.material;
      if (Array.isArray(matOrArr)) {
        for (let i = 0; i < matOrArr.length; i++) {
          matOrArr[i].dispose();
        }
      } else if (matOrArr) {
        matOrArr.dispose();
      }
    });
    group.clear();
  }

  /** Disposes all shared cached GPU geometries and textures owned by this factory. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const geo of this.sharedGeometries) {
      geo.dispose();
    }
    this.sharedGeometries.length = 0;
    for (const geo of this.boxGeoCache.values()) {
      geo.dispose();
    }
    this.boxGeoCache.clear();
    for (const geo of this.planeGeoCache.values()) {
      geo.dispose();
    }
    this.planeGeoCache.clear();
    for (const geo of this.extrudedGeoCache.values()) {
      geo.dispose();
    }
    this.extrudedGeoCache.clear();
    for (const tex of this.tileTexCache.values()) {
      tex.dispose();
    }
    this.tileTexCache.clear();
    for (const tex of this.iconTexCache.values()) {
      tex.dispose();
    }
    this.iconTexCache.clear();
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private getCachedBoxGeo(w: number, h: number, d: number, shadedHex?: number): THREE.BoxGeometry {
    const key = `${w}_${h}_${d}_${shadedHex ?? ''}`;
    let geo = this.boxGeoCache.get(key);
    if (!geo) {
      geo = shadedHex !== undefined ? createVertexShadedBox(w, h, d, shadedHex) : new THREE.BoxGeometry(w, h, d);
      this.boxGeoCache.set(key, geo);
    }
    return geo;
  }

  private getCachedPlaneGeo(w: number, h: number): THREE.PlaneGeometry {
    const key = `${w}_${h}`;
    let geo = this.planeGeoCache.get(key);
    if (!geo) {
      geo = new THREE.PlaneGeometry(w, h);
      this.planeGeoCache.set(key, geo);
    }
    return geo;
  }

  private tintSingleMaterial(mat: THREE.Material, emLum: number): void {
    const basic = mat as THREE.MeshBasicMaterial;
    if (!basic.color) return;
    const ud = basic.userData as Partial<ShadedMaterialUserData>;
    const r = ud.baseR ?? 1;
    const g = ud.baseG ?? 1;
    const b = ud.baseB ?? 1;
    const k = ud.isEmissivePart ? Math.max(0.95, emLum) : emLum;
    basic.color.setRGB(Math.min(1, r * k), Math.min(1, g * k), Math.min(1, b * k));
  }

  private makeVertexColorMat(isEmissivePart = false): THREE.MeshBasicMaterial {
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    mat.userData = { baseR: 1, baseG: 1, baseB: 1, isEmissivePart } satisfies ShadedMaterialUserData;
    return mat;
  }

  private makeFaceMat(
    map: THREE.CanvasTexture | null,
    shade: number,
    isTranslucent: boolean,
    isCutout: boolean,
    isEmissivePart: boolean,
  ): THREE.MeshBasicMaterial {
    const mat = new THREE.MeshBasicMaterial({
      map: map ?? null,
      color: new THREE.Color(shade, shade, shade),
      transparent: isTranslucent,
      opacity: isTranslucent ? 0.82 : 1.0,
      alphaTest: isCutout ? 0.5 : 0,
      side: isCutout || isTranslucent ? THREE.DoubleSide : THREE.FrontSide,
    });
    mat.userData = {
      baseR: shade,
      baseG: shade,
      baseB: shade,
      isEmissivePart,
    } satisfies ShadedMaterialUserData;
    return mat;
  }

  private getTileTexture(texId: TextureId): THREE.CanvasTexture | null {
    const cached = this.tileTexCache.get(texId);
    if (cached) return cached;
    const canvas = this.atlas.tileCanvases[texId];
    if (!canvas) return null;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.tileTexCache.set(texId, tex);
    return tex;
  }

  private getIconTexture(blockId: BlockId, fallbackTexId: TextureId): {
    tex: THREE.CanvasTexture | null;
    canvas: HTMLCanvasElement | null;
  } {
    const iconCanvas = this.atlas.iconCanvases?.get(blockId) ?? null;
    if (iconCanvas) {
      let tex = this.iconTexCache.get(blockId);
      if (!tex) {
        tex = new THREE.CanvasTexture(iconCanvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        this.iconTexCache.set(blockId, tex);
      }
      return { tex, canvas: iconCanvas };
    }
    const fallbackCanvas = this.atlas.tileCanvases[fallbackTexId] ?? null;
    return { tex: this.getTileTexture(fallbackTexId), canvas: fallbackCanvas };
  }

  private createExtrudedItemMesh(blockId: BlockId, def: BlockDef): THREE.Mesh {
    const { tex, canvas } = this.getIconTexture(blockId, def.textures.side);
    let geo = this.extrudedGeoCache.get(blockId);
    if (!geo) {
      geo = canvas
        ? buildPixelExtrudedGeometry(canvas, 16, 1 / 16)
        : new THREE.BoxGeometry(0.75, 0.75, 1 / 16);
      this.extrudedGeoCache.set(blockId, geo);
    }

    const isEmissive = def.lightEmission >= 10 || blockId === BlockId.LAVA_BUCKET;
    const mat = new THREE.MeshBasicMaterial({
      map: tex ?? null,
      vertexColors: geo.getAttribute('color') !== undefined,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    mat.userData = {
      baseR: 1,
      baseG: 1,
      baseB: 1,
      isEmissivePart: isEmissive,
    } satisfies ShadedMaterialUserData;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  private buildCubeFaceMaterials(def: BlockDef): THREE.Material[] {
    const topTex = this.getTileTexture(def.textures.top);
    const botTex = this.getTileTexture(def.textures.bottom);
    const sideTex = this.getTileTexture(def.textures.side);
    const northTex = this.getTileTexture(def.textures.north ?? def.textures.side);
    const isTranslucent = def.translucent;
    const isCutout = !def.opaque && !def.translucent;
    const isEmissive = def.lightEmission >= 12;

    // BoxGeometry face order: [+X, -X, +Y, -Y, +Z, -Z]
    return [
      this.makeFaceMat(sideTex, FACE_SHADES[0], isTranslucent, isCutout, isEmissive),
      this.makeFaceMat(sideTex, FACE_SHADES[1], isTranslucent, isCutout, isEmissive),
      this.makeFaceMat(topTex, FACE_SHADES[2], isTranslucent, isCutout, isEmissive),
      this.makeFaceMat(botTex, FACE_SHADES[3], isTranslucent, isCutout, isEmissive),
      this.makeFaceMat(northTex, FACE_SHADES[4], isTranslucent, isCutout, isEmissive),
      this.makeFaceMat(sideTex, FACE_SHADES[5], isTranslucent, isCutout, isEmissive),
    ];
  }
}
