/**
 * 3D Dropped Item Entity (`ItemEntity`) for WebCraft (Bug #3).
 *
 * Renders authentic Minecraft-style spinning, bobbing 3D dropped items on both
 * WebGPU and WebGL2:
 * - Full blocks, slabs, stairs & solid containers render as mini 6-face textured cubes
 *   (`0.25³`) with 1 / 2 / 3 visual stack clustering (`count` 1 / 2–16 / 17+).
 * - Flat items, tools, armor, foods, potions & non-cube shapes render as 2-layer offset
 *   alpha-cutout pixel planes (`0.36²`) using `atlas.iconCanvases` (fallback `tileCanvases`).
 * - 20 TPS physics: gravity (`-16 m/s²`), air drag (`0.98`), ground friction (`0.6`),
 *   axis-separated solid voxel collision, water buoyancy & flow drift, lava/fire/cactus
 *   destruction, 5-minute despawn timer (`6000` ticks), and local cave lighting tinting.
 */

import * as THREE from 'three';
import type { SavedItemEntity, Vec3 } from '../core/types';
import {
  BlockId,
  getBlockDef,
  getMaxStackSize,
  isBlockSolidAt,
  isItemOnly,
  isSlabBlock,
  TextureId,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';

// =========================================================================
// World Access & Shared Texture/Geometry Cache
// =========================================================================

export interface ItemWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta?(x: number, y: number, z: number): number;
  getSkyLight?(x: number, y: number, z: number): number;
  getBlockLight?(x: number, y: number, z: number): number;
}

export interface ItemAtlasLike {
  tileCanvases?: HTMLCanvasElement[];
  iconCanvases?: Map<BlockId, HTMLCanvasElement>;
}

/**
 * Shared GPU geometry and CanvasTexture cache owned by `ItemEntityManager`
 * so spawning/despawning hundreds of dropped items incurs zero redundant texture uploads.
 */
export class ItemMeshAssetCache {
  public readonly cubeGeo: THREE.BoxGeometry;
  public readonly slabGeo: THREE.BoxGeometry;
  public readonly flatGeo: THREE.PlaneGeometry;

  private readonly tileCanvases: HTMLCanvasElement[] | null;
  private readonly iconCanvases: Map<BlockId, HTMLCanvasElement> | null;
  private readonly tileTexCache = new Map<TextureId, THREE.CanvasTexture>();
  private readonly iconTexCache = new Map<BlockId, THREE.CanvasTexture>();

  constructor(atlas?: ItemAtlasLike) {
    this.cubeGeo = new THREE.BoxGeometry(0.25, 0.25, 0.25);
    this.slabGeo = new THREE.BoxGeometry(0.25, 0.125, 0.25);
    this.flatGeo = new THREE.PlaneGeometry(0.36, 0.36);
    this.tileCanvases = atlas?.tileCanvases ?? null;
    this.iconCanvases = atlas?.iconCanvases ?? null;
  }

  public getTileTexture(texId: TextureId): THREE.CanvasTexture | null {
    const cached = this.tileTexCache.get(texId);
    if (cached) return cached;
    if (!this.tileCanvases || !this.tileCanvases[texId]) return null;

    const tex = new THREE.CanvasTexture(this.tileCanvases[texId]);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.tileTexCache.set(texId, tex);
    return tex;
  }

  public getIconTexture(blockId: BlockId): THREE.CanvasTexture | null {
    const cached = this.iconTexCache.get(blockId);
    if (cached) return cached;
    const canvas = this.iconCanvases?.get(blockId);
    if (!canvas) return null;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.iconTexCache.set(blockId, tex);
    return tex;
  }

  public dispose(): void {
    this.cubeGeo.dispose();
    this.slabGeo.dispose();
    this.flatGeo.dispose();
    for (const tex of this.tileTexCache.values()) {
      tex.dispose();
    }
    this.tileTexCache.clear();
    for (const tex of this.iconTexCache.values()) {
      tex.dispose();
    }
    this.iconTexCache.clear();
  }
}

// =========================================================================
// Physics & Animation Constants
// =========================================================================

export const ITEM_HALF_EXTENT = 0.125;
export const ITEM_GRAVITY = -16.0;
export const ITEM_AIR_DRAG = 0.98;
export const ITEM_GROUND_FRICTION = 0.6;
export const ITEM_WATER_DRAG = 0.85;
export const ITEM_DESPAWN_TICKS = 6000; // 5 minutes at 20 TPS
export const ITEM_SPIN_RAD_PER_SEC = 1.8;
export const ITEM_BOB_AMP = 0.06;

const CUBE_SHAPES = new Set<string>([
  'cube',
  'slab',
  'stair',
  'piston',
  'hopper',
  'anvil',
  'composter',
  'cauldron',
  'daylight',
  'farmland',
  'bed',
  'lectern',
  'sculk_sensor',
]);

const FACE_SHADES = [0.78, 0.78, 1.0, 0.6, 0.88, 0.88] as const;

const STACK_OFFSETS: readonly Vec3[] = [
  [0, 0, 0],
  [0.06, 0.035, 0.05],
  [-0.055, 0.065, -0.045],
];

function shouldRenderAsMiniCube(blockId: BlockId): boolean {
  if (isItemOnly(blockId)) return false;
  const def = getBlockDef(blockId);
  return CUBE_SHAPES.has(def.shape);
}

// =========================================================================
// ItemEntity Class
// =========================================================================

export interface ItemEntityInit {
  id: string;
  itemId: BlockId;
  count: number;
  pos: Vec3;
  vel?: Vec3;
  ageTicks?: number;
  pickupDelayTicks?: number;
  despawnTicks?: number;
  buildMesh?: boolean;
  assets?: ItemMeshAssetCache | null;
}

export type ItemTickOutcome = 'alive' | 'expired' | 'void' | 'burned' | 'cactus';

export class ItemEntity {
  public readonly id: string;
  public readonly itemId: BlockId;
  public count: number;

  public x: number;
  public y: number;
  public z: number;
  public vx: number;
  public vy: number;
  public vz: number;

  public ageTicks: number;
  public pickupDelayTicks: number;
  public readonly despawnTicks: number;
  public readonly bobOffset: number;
  public onGround = false;
  public inWater = false;
  public destroyed = false;

  // Render-rate interpolation state
  private renderX: number;
  private renderY: number;
  private renderZ: number;
  private lastVisualTier = 0;
  private lastLightShade = -1;

  // Scene graph & disposable per-entity material clones (textures/geometries stay shared)
  public readonly mesh: THREE.Group;
  private readonly spinGroup: THREE.Group;
  private readonly clusterMeshes: THREE.Mesh[] = [];
  private readonly ownedMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly baseShades: number[] = [];
  private readonly assets: ItemMeshAssetCache | null;
  private readonly isMiniCube: boolean;
  private disposed = false;

  constructor(init: ItemEntityInit) {
    this.id = init.id;
    this.itemId = init.itemId;
    const maxStack = getMaxStackSize(init.itemId);
    this.count = Math.max(1, Math.min(maxStack, Math.floor(init.count)));

    this.x = init.pos[0];
    this.y = init.pos[1];
    this.z = init.pos[2];
    this.vx = init.vel ? init.vel[0] : 0;
    this.vy = init.vel ? init.vel[1] : 0;
    this.vz = init.vel ? init.vel[2] : 0;

    this.ageTicks = Math.max(0, Math.floor(init.ageTicks ?? 0));
    this.pickupDelayTicks = Math.max(0, Math.floor(init.pickupDelayTicks ?? 10));
    this.despawnTicks = init.despawnTicks ?? ITEM_DESPAWN_TICKS;

    // Deterministic phase offset from entity id
    let hash = 0;
    for (let i = 0; i < this.id.length; i++) {
      hash = (hash * 31 + this.id.charCodeAt(i)) | 0;
    }
    this.bobOffset = (Math.abs(hash) % 628) * 0.01;

    this.renderX = this.x;
    this.renderY = this.y;
    this.renderZ = this.z;

    this.assets = init.assets ?? null;
    this.isMiniCube = shouldRenderAsMiniCube(this.itemId);

    this.mesh = new THREE.Group();
    this.mesh.name = `item_${this.id}`;
    this.mesh.position.set(this.x, this.y + 0.16, this.z);

    this.spinGroup = new THREE.Group();
    this.mesh.add(this.spinGroup);

    if (init.buildMesh !== false && this.assets) {
      this.buildVisualMeshes();
    }
  }

  public getPosition(): Vec3 {
    return [this.x, this.y, this.z];
  }

  /** Updates stack count (e.g. after merging or partial pickup) and refreshes 1/2/3 visual clustering. */
  public setCount(nextCount: number): void {
    const maxStack = getMaxStackSize(this.itemId);
    this.count = Math.max(0, Math.min(maxStack, Math.floor(nextCount)));
    if (this.count <= 0) {
      this.destroyed = true;
      return;
    }
    this.syncClusterVisibility();
  }

  // =========================================================================
  // 3D Mesh Construction (Mini Cube vs Flat Extruded Sprite)
  // =========================================================================

  private computeVisualTier(): number {
    if (this.count >= 17) return 3;
    if (this.count >= 2) return 2;
    return 1;
  }

  private buildVisualMeshes(): void {
    if (!this.assets) return;
    const def = getBlockDef(this.itemId);

    if (this.isMiniCube) {
      const topTex = this.assets.getTileTexture(def.textures.top);
      const botTex = this.assets.getTileTexture(def.textures.bottom);
      const sideTex = this.assets.getTileTexture(def.textures.side);
      const northTex = this.assets.getTileTexture(def.textures.north ?? def.textures.side);
      const isTranslucent = def.translucent;
      const isCutout = !def.opaque && !def.translucent;

      let matOrArray: THREE.Material | THREE.Material[];
      if (topTex && botTex && sideTex && northTex) {
        const maps = [sideTex, sideTex, topTex, botTex, sideTex, northTex];
        const mats: THREE.MeshBasicMaterial[] = [];
        for (let f = 0; f < 6; f++) {
          const shade = FACE_SHADES[f];
          const m = new THREE.MeshBasicMaterial({
            map: maps[f],
            color: new THREE.Color(shade, shade, shade),
            transparent: isTranslucent,
            opacity: isTranslucent ? 0.85 : 1.0,
            alphaTest: isCutout ? 0.5 : 0,
          });
          this.ownedMaterials.push(m);
          this.baseShades.push(shade);
          mats.push(m);
        }
        matOrArray = mats;
      } else {
        const fallback = new THREE.MeshBasicMaterial({ color: 0xb87333 });
        this.ownedMaterials.push(fallback);
        this.baseShades.push(1.0);
        matOrArray = fallback;
      }

      const geo = isSlabBlock(this.itemId) ? this.assets.slabGeo : this.assets.cubeGeo;
      for (let k = 0; k < 3; k++) {
        const m = new THREE.Mesh(geo, matOrArray);
        const [ox, oy, oz] = STACK_OFFSETS[k];
        m.position.set(ox, oy, oz);
        m.frustumCulled = true;
        this.spinGroup.add(m);
        this.clusterMeshes.push(m);
      }
    } else {
      // Flat item / custom block icon: 2-layer offset alpha-cutout planes for crisp 3D thickness
      const tex =
        this.assets.getIconTexture(this.itemId) ??
        this.assets.getTileTexture(def.textures.side);

      const mat = new THREE.MeshBasicMaterial({
        map: tex ?? undefined,
        color: new THREE.Color(1, 1, 1),
        side: THREE.DoubleSide,
        alphaTest: 0.5,
      });
      this.ownedMaterials.push(mat);
      this.baseShades.push(1.0);

      for (let k = 0; k < 3; k++) {
        const sub = new THREE.Group();
        const [ox, oy, oz] = STACK_OFFSETS[k];
        sub.position.set(ox * 0.7, oy * 0.6, oz * 0.8);

        const front = new THREE.Mesh(this.assets.flatGeo, mat);
        front.position.z = 0.011;
        const back = new THREE.Mesh(this.assets.flatGeo, mat);
        back.position.z = -0.011;
        sub.add(front, back);

        this.spinGroup.add(sub);
        // Track front & back via visibility on parent `sub` by storing a proxy or toggling group
        this.clusterMeshes.push(front, back);
      }
    }

    this.syncClusterVisibility();
  }

  private syncClusterVisibility(): void {
    const tier = this.computeVisualTier();
    if (tier === this.lastVisualTier) return;
    this.lastVisualTier = tier;

    if (this.isMiniCube) {
      for (let i = 0; i < this.clusterMeshes.length; i++) {
        this.clusterMeshes[i].visible = i < tier;
      }
    } else {
      // 2 meshes (front + back) per visual stack layer
      for (let i = 0; i < this.clusterMeshes.length; i++) {
        const layerIdx = i >> 1;
        this.clusterMeshes[i].visible = layerIdx < tier;
      }
    }
  }

  // =========================================================================
  // 20 TPS Physics Simulation
  // =========================================================================

  /**
   * Advances physics by one 20 TPS tick (`dtTick`, typically `0.05s`).
   * Handles gravity, water buoyancy, solid block collision, unstuck push-out,
   * lava/fire/cactus destruction, void & 5-minute despawn.
   */
  public tick(dtTick: number, world: ItemWorldAccess): ItemTickOutcome {
    if (this.destroyed) return 'expired';

    this.ageTicks++;
    if (this.ageTicks >= this.despawnTicks) {
      this.destroyed = true;
      return 'expired';
    }
    if (this.pickupDelayTicks > 0) {
      this.pickupDelayTicks--;
    }
    if (this.y < MIN_Y - 16) {
      this.destroyed = true;
      return 'void';
    }

    const dt = Math.max(0.005, Math.min(0.1, dtTick));
    const bx = Math.floor(this.x);
    const by = Math.floor(this.y + ITEM_HALF_EXTENT);
    const bz = Math.floor(this.z);
    const centerBlock = world.getBlock(bx, by, bz);
    const centerMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;

    // Hazard destruction: Lava, Fire, Lava Cauldron (#69-1), Cactus
    const isLavaCauldron =
      centerBlock === BlockId.CAULDRON &&
      ((centerMeta & 0x0c) === 0x08 || centerMeta === 4) &&
      this.y < by + 0.96;
    if (centerBlock === BlockId.LAVA || centerBlock === BlockId.FIRE || isLavaCauldron) {
      this.destroyed = true;
      return 'burned';
    }
    if (centerBlock === BlockId.CACTUS) {
      this.destroyed = true;
      return 'cactus';
    }

    // Unstuck push-out only if item truly intersects the block's actual solid vertical span
    const centerSpan = this.getBlockVerticalSpan(
      centerBlock,
      centerMeta,
      bx,
      by,
      bz,
      this.x,
      this.z,
      world,
    );
    if (
      centerSpan !== null &&
      this.y < by + centerSpan[1] - 0.02 &&
      this.y + ITEM_HALF_EXTENT * 2 > by + centerSpan[0] + 0.02
    ) {
      this.pushOutOfSolid(bx, by, bz, world);
    }

    this.inWater = centerBlock === BlockId.WATER;
    const inCobweb = centerBlock === BlockId.COBWEB;

    if (this.inWater) {
      // Buoyant float toward water surface (`by + 0.85` for source, lower for decaying flow)
      const flowLevel = (centerMeta & 0x08) !== 0 ? 0 : (centerMeta & 0x07);
      const surfaceOffset = Math.max(0.15, 0.85 - flowLevel * 0.09);
      const targetSurfaceY = by + surfaceOffset;
      if (this.y < targetSurfaceY) {
        this.vy = Math.min(2.2, this.vy + 10.0 * dt);
      } else {
        this.vy *= 0.7;
      }

      // Compute downstream horizontal water flow vector from neighboring WATER meta levels (#47-8)
      const [flowX, flowZ] = this.computeWaterFlowVector(bx, by, bz, centerMeta, world);
      if (flowX !== 0 || flowZ !== 0) {
        this.vx += flowX * 4.2 * dt;
        this.vz += flowZ * 4.2 * dt;
        const speed = Math.hypot(this.vx, this.vz);
        if (speed > 2.4) {
          const s = 2.4 / speed;
          this.vx *= s;
          this.vz *= s;
        }
      }

      this.vx *= ITEM_WATER_DRAG;
      this.vz *= ITEM_WATER_DRAG;
      this.onGround = false;
    } else if (inCobweb) {
      // Cobweb viscous slow-drift drag & terminal fall speed clamp (#69-3)
      this.vy = Math.max(-1.2, (this.vy + ITEM_GRAVITY * dt) * 0.25);
      this.vx *= 0.25;
      this.vz *= 0.25;
      if (Math.abs(this.vx) < 0.002) this.vx = 0;
      if (Math.abs(this.vz) < 0.002) this.vz = 0;
      this.onGround = false;
    } else {
      // Gravity & air drag
      this.vy = Math.max(-24, this.vy + ITEM_GRAVITY * dt);
      const horizDrag = this.onGround ? ITEM_GROUND_FRICTION : ITEM_AIR_DRAG;
      this.vx *= horizDrag;
      this.vz *= horizDrag;
      if (Math.abs(this.vx) < 0.005) this.vx = 0;
      if (Math.abs(this.vz) < 0.005) this.vz = 0;
    }

    this.moveWithCollision(this.vx * dt, this.vy * dt, this.vz * dt, world);
    return 'alive';
  }

  /**
   * Computes normalized horizontal downstream flow direction `[fx, fz]` inside a `WATER` voxel
   * from surrounding water level gradients (`meta & 7` decay `0..7`, `meta & 8` falling).
   */
  private computeWaterFlowVector(
    bx: number,
    by: number,
    bz: number,
    centerMeta: number,
    world: ItemWorldAccess,
  ): [number, number] {
    const getEffHeight = (id: BlockId, meta: number): number => {
      if (id !== BlockId.WATER) return -1;
      if ((meta & 0x08) !== 0) return 8; // Falling column behaves as max head height
      return 8 - (meta & 0x07); // 8 = source (highest), 1 = farthest flow (lowest)
    };

    const centerH = getEffHeight(BlockId.WATER, centerMeta);
    let fx = 0;
    let fz = 0;
    const dirs: readonly [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    for (let i = 0; i < dirs.length; i++) {
      const [dx, dz] = dirs[i];
      const nx = bx + dx;
      const nz = bz + dz;
      const nId = world.getBlock(nx, by, nz);
      const nMeta = world.getMeta ? world.getMeta(nx, by, nz) : 0;

      if (nId === BlockId.WATER) {
        const nH = getEffHeight(nId, nMeta);
        const diff = centerH - nH; // Positive when neighbor is lower -> flow toward (dx, dz)
        if (diff !== 0) {
          fx += dx * diff;
          fz += dz * diff;
        }
      } else if (!isBlockSolidAt(nId, nMeta) && by - 1 >= MIN_Y) {
        // Drop-off edge into lower water column pulls items cleanly over ledges
        const belowId = world.getBlock(nx, by - 1, nz);
        if (belowId === BlockId.WATER) {
          const belowMeta = world.getMeta ? world.getMeta(nx, by - 1, nz) : 0;
          const bH = getEffHeight(belowId, belowMeta);
          const diff = centerH - (bH - 8);
          fx += dx * diff;
          fz += dz * diff;
        }
      }
    }

    const len = Math.hypot(fx, fz);
    if (len < 1e-4) return [0, 0];
    return [fx / len, fz / len];
  }

  /**
   * Returns `[minLocalY, maxLocalY]` within `[0..1]` for a solid block's collision height
   * (honoring partial-height MC 1.17 blocks so dropped items rest accurately on slabs,
   * trapdoors, beds, daylight detectors, farmland, soul sand, moss carpets, etc.),
   * or `null` if the block is non-solid.
   */
  private getBlockVerticalSpan(
    id: BlockId,
    meta: number,
    bx: number,
    by: number,
    bz: number,
    itemX: number,
    itemZ: number,
    world: ItemWorldAccess,
  ): [number, number] | null {
    if (id === BlockId.AIR) return null;

    // Pressure plates are non-solid to ItemEntities so items rest on the supporting block & trigger them
    if (
      id === BlockId.PRESSURE_PLATE ||
      id === BlockId.OAK_PRESSURE_PLATE ||
      id === BlockId.LIGHT_WEIGHTED_PRESSURE_PLATE ||
      id === BlockId.HEAVY_WEIGHTED_PRESSURE_PLATE
    ) {
      return null;
    }

    // Moss Carpet (1/16 height) is non-solid in BlockRegistry but items rest cleanly on top
    if (id === BlockId.MOSS_CARPET) {
      return [0, 1 / 16];
    }

    if (!isBlockSolidAt(id, meta)) {
      return null;
    }

    // Half & double slabs
    if (isSlabBlock(id)) {
      const kind = meta & 0x03;
      if (kind === 0) return [0, 0.5]; // Bottom slab
      if (kind === 1) return [0.5, 1.0]; // Top slab
      return [0, 1.0]; // Double slab
    }

    // Closed Trapdoors (`3/16` thickness at bottom or top)
    if (id === BlockId.IRON_TRAPDOOR || id === BlockId.OAK_TRAPDOOR) {
      const isTop = (meta & 0x08) !== 0;
      return isTop ? [13 / 16, 1.0] : [0, 3 / 16];
    }

    switch (id) {
      case BlockId.DAYLIGHT_DETECTOR:
        return [0, 6 / 16];
      case BlockId.RED_BED:
        return [0, 9 / 16];
      case BlockId.FARMLAND:
        return [0, 15 / 16];
      case BlockId.SOUL_SAND:
        return [0, 14 / 16];
      case BlockId.SCULK_SENSOR:
        return [0, 0.5];
      case BlockId.ENCHANTING_TABLE:
        return [0, 0.75];
      case BlockId.BIG_DRIPLEAF: {
        // Stem segments beneath another Big Dripleaf have no solid canopy
        if (by + 1 <= MAX_Y && world.getBlock(bx, by + 1, bz) === BlockId.BIG_DRIPLEAF) {
          return null;
        }
        return [0, 15 / 16];
      }
      case BlockId.CAULDRON: {
        const lx = itemX - bx;
        const lz = itemZ - bz;
        if (lx > 0.14 && lx < 0.86 && lz > 0.14 && lz < 0.86) {
          return [0, 0.25];
        }
        return [0, 1.0];
      }
      case BlockId.COMPOSTER: {
        const lx = itemX - bx;
        const lz = itemZ - bz;
        if (lx > 0.14 && lx < 0.86 && lz > 0.14 && lz < 0.86) {
          const lvl = Math.min(7, meta & 0x0f);
          return [0, (2 + lvl * 1.85) / 16];
        }
        return [0, 1.0];
      }
      default:
        return [0, 1.0];
    }
  }

  private pushOutOfSolid(bx: number, by: number, bz: number, world: ItemWorldAccess): void {
    const dirs: readonly [number, number, number][] = [
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0, -1, 0],
    ];
    for (const [dx, dy, dz] of dirs) {
      const nx = bx + dx;
      const ny = by + dy;
      const nz = bz + dz;
      if (ny < MIN_Y || ny > MAX_Y) continue;
      const nb = world.getBlock(nx, ny, nz);
      const nm = world.getMeta ? world.getMeta(nx, ny, nz) : 0;
      if (!isBlockSolidAt(nb, nm)) {
        this.vx += dx * 1.4;
        this.vy += dy * 1.8;
        this.vz += dz * 1.4;
        this.x += dx * 0.16;
        this.y += dy * 0.16;
        this.z += dz * 0.16;
        return;
      }
    }
    this.y += 0.25;
  }

  /**
   * Tests whether the item AABB at `(px, py, pz)` intersects any solid voxel's actual vertical span.
   * Returns the highest supporting top Y coordinate among intersecting solid voxels, or `null` if clear.
   */
  private findCollisionSupportY(
    px: number,
    py: number,
    pz: number,
    world: ItemWorldAccess,
  ): number | null {
    const r = ITEM_HALF_EXTENT;
    const itemMinY = py;
    const itemMaxY = py + r * 2;
    const minX = Math.floor(px - r);
    const maxX = Math.floor(px + r);
    const minY = Math.floor(itemMinY);
    const maxY = Math.floor(itemMaxY);
    const minZ = Math.floor(pz - r);
    const maxZ = Math.floor(pz + r);

    let highestTopY: number | null = null;

    for (let y = minY; y <= maxY; y++) {
      if (y < MIN_Y || y > MAX_Y) continue;
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const id = world.getBlock(x, y, z);
          if (id === BlockId.AIR) continue;
          const meta = world.getMeta ? world.getMeta(x, y, z) : 0;
          const span = this.getBlockVerticalSpan(id, meta, x, y, z, px, pz, world);
          if (span === null) continue;

          const boxMinY = y + span[0];
          const boxMaxY = y + span[1];
          if (itemMaxY > boxMinY + 1e-4 && itemMinY < boxMaxY - 1e-4) {
            if (highestTopY === null || boxMaxY > highestTopY) {
              highestTopY = boxMaxY;
            }
          }
        }
      }
    }
    return highestTopY;
  }

  private moveWithCollision(dx: number, dy: number, dz: number, world: ItemWorldAccess): void {
    // X axis
    if (dx !== 0) {
      const nx = this.x + dx;
      if (this.findCollisionSupportY(nx, this.y, this.z, world) !== null) {
        this.vx = 0;
      } else {
        this.x = nx;
      }
    }

    // Z axis
    if (dz !== 0) {
      const nz = this.z + dz;
      if (this.findCollisionSupportY(this.x, this.y, nz, world) !== null) {
        this.vz = 0;
      } else {
        this.z = nz;
      }
    }

    // Y axis
    if (dy !== 0) {
      const ny = this.y + dy;
      const supportTopY = this.findCollisionSupportY(this.x, ny, this.z, world);
      if (supportTopY !== null) {
        if (dy < 0) {
          this.y = supportTopY + 0.001;
          this.onGround = true;
        }
        this.vy = 0;
      } else {
        this.y = ny;
        this.onGround = false;
      }
    }
  }

  // =========================================================================
  // Frame-Rate Interpolation, Spinning, Bobbing & Cave Lighting
  // =========================================================================

  public updateVisuals(
    dt: number,
    elapsedSec: number,
    world?: ItemWorldAccess,
    dayFactor = 1.0,
  ): void {
    if (this.disposed || this.destroyed) return;

    const alpha = 1 - Math.exp(-18 * Math.min(0.1, dt));
    this.renderX += (this.x - this.renderX) * alpha;
    this.renderY += (this.y - this.renderY) * alpha;
    this.renderZ += (this.z - this.renderZ) * alpha;

    const bob = Math.sin(elapsedSec * 3.0 + this.bobOffset) * ITEM_BOB_AMP;
    this.mesh.position.set(this.renderX, this.renderY + 0.16 + bob, this.renderZ);
    this.spinGroup.rotation.y = elapsedSec * ITEM_SPIN_RAD_PER_SEC + this.bobOffset;

    // Sample local voxel light so dropped items blend naturally in dark caves
    if (world && world.getSkyLight && world.getBlockLight && this.ownedMaterials.length > 0) {
      const lx = Math.floor(this.x);
      const ly = Math.floor(this.y + 0.25);
      const lz = Math.floor(this.z);
      const sky = (world.getSkyLight(lx, ly, lz) / 15) * (0.22 + 0.78 * dayFactor);
      const blk = world.getBlockLight(lx, ly, lz) / 15;
      const lum = Math.max(0.16, Math.min(1.0, Math.max(sky, blk * 1.15) + 0.08));

      if (Math.abs(lum - this.lastLightShade) > 0.02) {
        this.lastLightShade = lum;
        for (let i = 0; i < this.ownedMaterials.length; i++) {
          const s = this.baseShades[i] * lum;
          this.ownedMaterials[i].color.setRGB(s, s, s);
        }
      }
    }
  }

  // =========================================================================
  // Persistence & Cleanup
  // =========================================================================

  public toSaved(): SavedItemEntity {
    return {
      id: this.id,
      itemId: this.itemId,
      count: this.count,
      pos: [
        Math.round(this.x * 1000) / 1000,
        Math.round(this.y * 1000) / 1000,
        Math.round(this.z * 1000) / 1000,
      ],
      vel: [
        Math.round(this.vx * 1000) / 1000,
        Math.round(this.vy * 1000) / 1000,
        Math.round(this.vz * 1000) / 1000,
      ],
      ageTicks: this.ageTicks,
      pickupDelayTicks: this.pickupDelayTicks,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;
  }
}
