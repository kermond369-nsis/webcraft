/**
 * Dynamic Projectile, Primed TNT & Falling Stalactite Entity Manager for WebCraft.
 *
 * Manages 4 lightweight 3D dynamic entities at 20 TPS with smooth rAF visuals:
 * 1. **Arrows**: Parabolic gravity, block embedding (200t lifetime), `BlockId.TARGET`
 *    bullseye redstone power (`1..15`), player/Axolotl impact callbacks.
 * 2. **Snowballs**: Parabolic arc, `BlockId.TARGET` activation, knockback & snow particles.
 * 3. **Primed TNT**: 80-tick flashing fuse with hop physics -> authentic MC spherical
 *    explosion ray-march honoring `getBlastResistance` (Bedrock/Obsidian/Water/Lava shield),
 *    TNT chain ignition (`10..30t`), distance-scaled player `explosion` damage + knockback,
 *    and block-drop callbacks.
 * 4. **Falling Stalactite**: Gravity `-24 m/s²`, deals MC 1.17 `min(40, ceil(fallDist * 2))`
 *    damage on player collision, shatters into `POINTED_DRIPSTONE` item drop on landing.
 */

import * as THREE from 'three';
import type { DamageSource, Vec3 } from '../core/types';
import {
  BlockId,
  getBlastResistance,
  isBlockSolidAt,
  TextureId,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';

// =========================================================================
// World Access & Callbacks
// =========================================================================

export interface ProjectileWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta?(x: number, y: number, z: number): number;
  setBlock(x: number, y: number, z: number, blockId: BlockId | number, meta?: number): boolean;
}

export interface ProjectilePlayerContext {
  pos: Vec3;
  isDead: boolean;
}

export interface ProjectileAxolotlRef {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface ProjectileCallbacks {
  onHitTargetBlock?: (
    x: number,
    y: number,
    z: number,
    power: number,
    durationTicks?: number,
  ) => void;
  onArrowHitBlock?: (x: number, y: number, z: number, blockId: BlockId, hitPos: Vec3) => void;
  onHitPlayer?: (damage: number, source: DamageSource, knockback: Vec3) => void;
  onHitAxolotl?: (axolotlId: string, damage: number) => void;
  onSnowballImpact?: (pos: Vec3) => void;
  onTntSmoke?: (pos: Vec3) => void;
  onTntChained?: (x: number, y: number, z: number, prevMeta: number) => void;
  onExplosion?: (pos: Vec3, radius: number) => void;
  onBlockDestroyedByExplosion?: (
    x: number,
    y: number,
    z: number,
    prevBlockId: BlockId,
    prevMeta: number,
    dropChance: number,
  ) => void;
  onFallingStalactiteHitPlayer?: (fallDistance: number, height: number) => void;
  onStalactiteShatter?: (pos: Vec3, height: number) => void;
}

export interface ProjectileManagerOptions {
  buildMeshes?: boolean;
  tileCanvases?: HTMLCanvasElement[];
  callbacks?: ProjectileCallbacks;
}

// =========================================================================
// Entity Records
// =========================================================================

interface ArrowEntity {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  power: number;
  shooterIsPlayer: boolean;
  ageTicks: number;
  stuck: boolean;
  stuckTicks: number;
  mesh: THREE.Group | null;
}

interface SnowballEntity {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  shooterIsPlayer: boolean;
  ageTicks: number;
  mesh: THREE.Mesh | null;
}

interface PrimedTntEntity {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuseTicks: number;
  maxFuseTicks: number;
  onGround: boolean;
  mesh: THREE.Mesh | null;
}

interface FallingStalactiteEntity {
  id: string;
  x: number;
  y: number;
  z: number;
  vy: number;
  height: number;
  fallDistance: number;
  hitPlayerAlready: boolean;
  mesh: THREE.Group | null;
}

const ARROW_GRAVITY = -18.0;
const SNOWBALL_GRAVITY = -16.0;
const TNT_GRAVITY = -20.0;
const STALACTITE_GRAVITY = -24.0;
const ARROW_MAX_STUCK_TICKS = 200;
const MAX_PROJECTILES = 128;

/** Computes MC 1.17 Target Block redstone power (`1..15`) from impact offset to block center. */
function computeTargetPower(hitPos: Vec3, bx: number, by: number, bz: number): number {
  const dx = Math.abs(hitPos[0] - (bx + 0.5));
  const dy = Math.abs(hitPos[1] - (by + 0.5));
  const dz = Math.abs(hitPos[2] - (bz + 0.5));
  // Find the two axes tangent to the struck face (smallest two deltas or max off-center)
  const sorted = [dx, dy, dz].sort((a, b) => a - b);
  const offCenter = Math.max(sorted[0], sorted[1]); // 0 = dead center, 0.5 = edge
  const normalized = Math.max(0, Math.min(1, 1 - offCenter / 0.5));
  return Math.max(1, Math.min(15, Math.ceil(normalized * 15)));
}

// =========================================================================
// ProjectileManager
// =========================================================================

export class ProjectileManager {
  private readonly scene: THREE.Scene | null;
  private readonly group: THREE.Group;
  private readonly buildMeshes: boolean;
  private callbacks: ProjectileCallbacks;

  private readonly arrows: ArrowEntity[] = [];
  private readonly snowballs: SnowballEntity[] = [];
  private readonly primedTnts: PrimedTntEntity[] = [];
  private readonly stalactites: FallingStalactiteEntity[] = [];

  // Shared GPU assets
  private readonly arrowShaftGeo: THREE.BoxGeometry | null;
  private readonly arrowTipGeo: THREE.BoxGeometry | null;
  private readonly arrowFeatherGeo: THREE.BoxGeometry | null;
  private readonly snowballGeo: THREE.BoxGeometry | null;
  private readonly tntGeo: THREE.BoxGeometry | null;
  private readonly stalactiteConeGeo: THREE.ConeGeometry | null;

  private readonly arrowShaftMat: THREE.MeshBasicMaterial | null;
  private readonly arrowTipMat: THREE.MeshBasicMaterial | null;
  private readonly arrowFeatherMat: THREE.MeshBasicMaterial | null;
  private readonly snowballMat: THREE.MeshBasicMaterial | null;
  private readonly tntNormalMat: THREE.Material | THREE.Material[] | null;
  private readonly tntFlashMat: THREE.MeshBasicMaterial | null;
  private readonly stalactiteMat: THREE.MeshBasicMaterial | null;
  private readonly ownedTextures: THREE.Texture[] = [];

  private nextId = 1;
  private disposed = false;

  constructor(
    scene: THREE.Scene | null = null,
    options: ProjectileManagerOptions = {},
  ) {
    this.scene = scene;
    this.buildMeshes = options.buildMeshes ?? scene !== null;
    this.callbacks = options.callbacks ?? {};

    this.group = new THREE.Group();
    this.group.name = 'webcraft_projectiles';
    if (this.scene) {
      this.scene.add(this.group);
    }

    if (this.buildMeshes) {
      this.arrowShaftGeo = new THREE.BoxGeometry(0.05, 0.05, 0.56);
      this.arrowTipGeo = new THREE.BoxGeometry(0.08, 0.08, 0.12);
      this.arrowFeatherGeo = new THREE.BoxGeometry(0.14, 0.14, 0.12);
      this.snowballGeo = new THREE.BoxGeometry(0.22, 0.22, 0.22);
      this.tntGeo = new THREE.BoxGeometry(0.98, 0.98, 0.98);
      this.stalactiteConeGeo = new THREE.ConeGeometry(0.26, 0.96, 4);

      this.arrowShaftMat = new THREE.MeshBasicMaterial({ color: 0x8b6238 });
      this.arrowTipMat = new THREE.MeshBasicMaterial({ color: 0xc2c8d0 });
      this.arrowFeatherMat = new THREE.MeshBasicMaterial({ color: 0xf4f1ea });
      this.snowballMat = new THREE.MeshBasicMaterial({ color: 0xeaf6ff });
      this.tntFlashMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      this.stalactiteMat = new THREE.MeshBasicMaterial({ color: 0x9b7e65 });

      this.tntNormalMat = this.buildTntMaterial(options.tileCanvases);
    } else {
      this.arrowShaftGeo = null;
      this.arrowTipGeo = null;
      this.arrowFeatherGeo = null;
      this.snowballGeo = null;
      this.tntGeo = null;
      this.stalactiteConeGeo = null;
      this.arrowShaftMat = null;
      this.arrowTipMat = null;
      this.arrowFeatherMat = null;
      this.snowballMat = null;
      this.tntNormalMat = null;
      this.tntFlashMat = null;
      this.stalactiteMat = null;
    }
  }

  private buildTntMaterial(
    tileCanvases?: HTMLCanvasElement[],
  ): THREE.Material | THREE.Material[] {
    if (
      tileCanvases &&
      tileCanvases[TextureId.TNT_SIDE] &&
      tileCanvases[TextureId.TNT_TOP] &&
      tileCanvases[TextureId.TNT_BOTTOM]
    ) {
      const makeTex = (canvas: HTMLCanvasElement) => {
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        this.ownedTextures.push(tex);
        return tex;
      };
      const side = makeTex(tileCanvases[TextureId.TNT_SIDE]);
      const top = makeTex(tileCanvases[TextureId.TNT_TOP]);
      const bottom = makeTex(tileCanvases[TextureId.TNT_BOTTOM]);
      return [
        new THREE.MeshBasicMaterial({ map: side }),
        new THREE.MeshBasicMaterial({ map: side }),
        new THREE.MeshBasicMaterial({ map: top }),
        new THREE.MeshBasicMaterial({ map: bottom }),
        new THREE.MeshBasicMaterial({ map: side }),
        new THREE.MeshBasicMaterial({ map: side }),
      ];
    }
    return new THREE.MeshBasicMaterial({ color: 0xd93829 });
  }

  public setCallbacks(callbacks: ProjectileCallbacks): void {
    this.callbacks = callbacks;
  }

  public getCount(): number {
    return (
      this.arrows.length +
      this.snowballs.length +
      this.primedTnts.length +
      this.stalactites.length
    );
  }

  // =========================================================================
  // Spawners
  // =========================================================================

  /** Per-projectile render objects are unique. Geometry and materials belong to the manager. */
  private removeMesh(mesh: THREE.Object3D): void {
    this.group.remove(mesh);
    mesh.traverse(object => object.dispose());
  }

  /** Spawns a flying 3D Arrow from `pos` with initial velocity `vel`. */
  public spawnArrow(
    pos: Vec3,
    vel: Vec3,
    power = 1.0,
    shooterIsPlayer = true,
  ): string {
    if (this.disposed) return '';
    if (this.arrows.length >= MAX_PROJECTILES) {
      const oldest = this.arrows.shift();
      if (oldest?.mesh) this.removeMesh(oldest.mesh);
    }

    const id = `arrow_${this.nextId++}`;
    let mesh: THREE.Group | null = null;
    if (
      this.buildMeshes &&
      this.arrowShaftGeo &&
      this.arrowTipGeo &&
      this.arrowFeatherGeo &&
      this.arrowShaftMat &&
      this.arrowTipMat &&
      this.arrowFeatherMat
    ) {
      mesh = new THREE.Group();
      const shaft = new THREE.Mesh(this.arrowShaftGeo, this.arrowShaftMat);
      const tip = new THREE.Mesh(this.arrowTipGeo, this.arrowTipMat);
      tip.position.z = 0.3;
      const feather = new THREE.Mesh(this.arrowFeatherGeo, this.arrowFeatherMat);
      feather.position.z = -0.26;
      mesh.add(shaft, tip, feather);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.lookAt(pos[0] + vel[0], pos[1] + vel[1], pos[2] + vel[2]);
      this.group.add(mesh);
    }

    this.arrows.push({
      id,
      x: pos[0],
      y: pos[1],
      z: pos[2],
      vx: vel[0],
      vy: vel[1],
      vz: vel[2],
      power,
      shooterIsPlayer,
      ageTicks: 0,
      stuck: false,
      stuckTicks: 0,
      mesh,
    });
    return id;
  }

  /** Spawns a thrown 3D Snowball from `pos` with initial velocity `vel`. */
  public spawnSnowball(pos: Vec3, vel: Vec3, shooterIsPlayer = true): string {
    if (this.disposed) return '';
    if (this.snowballs.length >= MAX_PROJECTILES) {
      const oldest = this.snowballs.shift();
      if (oldest?.mesh) this.removeMesh(oldest.mesh);
    }

    const id = `snow_${this.nextId++}`;
    let mesh: THREE.Mesh | null = null;
    if (this.buildMeshes && this.snowballGeo && this.snowballMat) {
      mesh = new THREE.Mesh(this.snowballGeo, this.snowballMat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      this.group.add(mesh);
    }

    this.snowballs.push({
      id,
      x: pos[0],
      y: pos[1],
      z: pos[2],
      vx: vel[0],
      vy: vel[1],
      vz: vel[2],
      shooterIsPlayer,
      ageTicks: 0,
      mesh,
    });
    return id;
  }

  /** Spawns a flashing Primed TNT entity at block `(x, y, z)` with `fuseTicks` (default 80 = 4s). */
  public spawnPrimedTnt(
    x: number,
    y: number,
    z: number,
    fuseTicks = 80,
    rng: () => number = Math.random,
  ): string {
    if (this.disposed) return '';
    const id = `tnt_${this.nextId++}`;
    const px = Math.floor(x) + 0.5;
    const py = Math.floor(y);
    const pz = Math.floor(z) + 0.5;
    const angle = rng() * Math.PI * 2;
    const vx = Math.cos(angle) * 0.8;
    const vz = Math.sin(angle) * 0.8;

    let mesh: THREE.Mesh | null = null;
    if (this.buildMeshes && this.tntGeo && this.tntNormalMat) {
      mesh = new THREE.Mesh(this.tntGeo, this.tntNormalMat);
      mesh.position.set(px, py + 0.5, pz);
      this.group.add(mesh);
    }

    const dur = Math.max(1, Math.floor(fuseTicks));
    this.primedTnts.push({
      id,
      x: px,
      y: py,
      z: pz,
      vx,
      vy: 4.2,
      vz,
      fuseTicks: dur,
      maxFuseTicks: dur,
      onGround: false,
      mesh,
    });
    return id;
  }

  /** Spawns a falling Pointed Dripstone stalactite at `(x, y, z)` of vertical length `height`. */
  public spawnFallingStalactite(x: number, y: number, z: number, height = 1): string {
    if (this.disposed) return '';
    const id = `drip_${this.nextId++}`;
    const px = Math.floor(x) + 0.5;
    const py = Math.floor(y);
    const pz = Math.floor(z) + 0.5;

    let mesh: THREE.Group | null = null;
    if (this.buildMeshes && this.stalactiteConeGeo && this.stalactiteMat) {
      mesh = new THREE.Group();
      const cone = new THREE.Mesh(this.stalactiteConeGeo, this.stalactiteMat);
      cone.rotation.x = Math.PI; // Point tip downward
      cone.position.y = 0.48;
      mesh.add(cone);
      mesh.position.set(px, py, pz);
      this.group.add(mesh);
    }

    this.stalactites.push({
      id,
      x: px,
      y: py,
      z: pz,
      vy: 0,
      height: Math.max(1, Math.floor(height)),
      fallDistance: 0,
      hitPlayerAlready: false,
      mesh,
    });
    return id;
  }

  // =========================================================================
  // 20 TPS Simulation Tick
  // =========================================================================

  public tick(
    dtTick: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
    axolotls?: readonly ProjectileAxolotlRef[],
    rng: () => number = Math.random,
  ): void {
    if (this.disposed) return;
    const dt = Math.max(0.005, Math.min(0.1, dtTick));

    this.tickArrows(dt, world, player, axolotls);
    this.tickSnowballs(dt, world, player, axolotls);
    this.tickPrimedTnts(dt, world, player, rng);
    this.tickStalactites(dt, world, player);
  }

  private tickArrows(
    dt: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
    axolotls?: readonly ProjectileAxolotlRef[],
  ): void {
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      a.ageTicks++;

      if (a.stuck) {
        a.stuckTicks++;
        if (a.stuckTicks >= ARROW_MAX_STUCK_TICKS) {
          if (a.mesh) this.removeMesh(a.mesh);
          this.arrows.splice(i, 1);
        }
        continue;
      }

      if (a.y < MIN_Y - 16 || a.ageTicks > 400) {
        if (a.mesh) this.removeMesh(a.mesh);
        this.arrows.splice(i, 1);
        continue;
      }

      a.vy += ARROW_GRAVITY * dt;
      a.vx *= 0.99;
      a.vz *= 0.99;

      // Sub-step ray sweep to prevent tunneling at high speed
      const steps = Math.max(1, Math.ceil((Math.hypot(a.vx, a.vy, a.vz) * dt) / 0.35));
      const sDt = dt / steps;
      let removed = false;

      for (let s = 0; s < steps; s++) {
        a.x += a.vx * sDt;
        a.y += a.vy * sDt;
        a.z += a.vz * sDt;

        // Player AABB check
        if (player && !player.isDead && (!a.shooterIsPlayer || a.ageTicks > 6)) {
          if (this.pointHitsPlayer(a.x, a.y, a.z, player.pos)) {
            const speed = Math.hypot(a.vx, a.vy, a.vz);
            const dmg = Math.max(2, Math.ceil(speed * 0.35 * a.power));
            const inv = 1 / Math.max(0.01, speed);
            this.callbacks.onHitPlayer?.(dmg, 'arrow', [
              a.vx * inv * 4.2,
              2.8,
              a.vz * inv * 4.2,
            ]);
            if (a.mesh) this.removeMesh(a.mesh);
            this.arrows.splice(i, 1);
            removed = true;
            break;
          }
        }

        // Axolotl hit check
        if (axolotls && axolotls.length > 0) {
          const hitAx = this.findHitAxolotl(a.x, a.y, a.z, axolotls);
          if (hitAx) {
            const speed = Math.hypot(a.vx, a.vy, a.vz);
            this.callbacks.onHitAxolotl?.(hitAx.id, Math.max(2, Math.ceil(speed * 0.3 * a.power)));
            if (a.mesh) this.removeMesh(a.mesh);
            this.arrows.splice(i, 1);
            removed = true;
            break;
          }
        }

        // Block collision check
        const bx = Math.floor(a.x);
        const by = Math.floor(a.y);
        const bz = Math.floor(a.z);
        if (by >= MIN_Y && by <= MAX_Y) {
          const id = world.getBlock(bx, by, bz);
          const meta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
          if (isBlockSolidAt(id, meta)) {
            a.stuck = true;
            a.vx = 0;
            a.vy = 0;
            a.vz = 0;
            this.callbacks.onArrowHitBlock?.(bx, by, bz, id, [a.x, a.y, a.z]);
            if (id === BlockId.TARGET) {
              const sig = computeTargetPower([a.x, a.y, a.z], bx, by, bz);
              this.callbacks.onHitTargetBlock?.(bx, by, bz, sig, 20);
            }
            break;
          }
        }
      }

      if (!removed && a.mesh) {
        a.mesh.position.set(a.x, a.y, a.z);
        if (!a.stuck) {
          a.mesh.lookAt(a.x + a.vx, a.y + a.vy, a.z + a.vz);
        }
      }
    }
  }

  private tickSnowballs(
    dt: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
    axolotls?: readonly ProjectileAxolotlRef[],
  ): void {
    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      const s = this.snowballs[i];
      s.ageTicks++;
      if (s.y < MIN_Y - 16 || s.ageTicks > 300) {
        if (s.mesh) this.removeMesh(s.mesh);
        this.snowballs.splice(i, 1);
        continue;
      }

      s.vy += SNOWBALL_GRAVITY * dt;
      const steps = Math.max(1, Math.ceil((Math.hypot(s.vx, s.vy, s.vz) * dt) / 0.35));
      const sDt = dt / steps;
      let hit = false;

      for (let k = 0; k < steps; k++) {
        s.x += s.vx * sDt;
        s.y += s.vy * sDt;
        s.z += s.vz * sDt;

        if (player && !player.isDead && (!s.shooterIsPlayer || s.ageTicks > 6)) {
          if (this.pointHitsPlayer(s.x, s.y, s.z, player.pos)) {
            const sp = Math.max(0.01, Math.hypot(s.vx, s.vz));
            this.callbacks.onHitPlayer?.(0.01, 'arrow', [
              (s.vx / sp) * 2.4,
              1.6,
              (s.vz / sp) * 2.4,
            ]);
            this.callbacks.onSnowballImpact?.([s.x, s.y, s.z]);
            hit = true;
            break;
          }
        }

        if (axolotls && axolotls.length > 0) {
          const hitAx = this.findHitAxolotl(s.x, s.y, s.z, axolotls);
          if (hitAx) {
            this.callbacks.onSnowballImpact?.([s.x, s.y, s.z]);
            hit = true;
            break;
          }
        }

        const bx = Math.floor(s.x);
        const by = Math.floor(s.y);
        const bz = Math.floor(s.z);
        if (by >= MIN_Y && by <= MAX_Y) {
          const id = world.getBlock(bx, by, bz);
          const meta = world.getMeta ? world.getMeta(bx, by, bz) : 0;
          if (isBlockSolidAt(id, meta)) {
            this.callbacks.onSnowballImpact?.([s.x, s.y, s.z]);
            if (id === BlockId.TARGET) {
              const sig = computeTargetPower([s.x, s.y, s.z], bx, by, bz);
              this.callbacks.onHitTargetBlock?.(bx, by, bz, sig, 8);
            }
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        if (s.mesh) this.removeMesh(s.mesh);
        this.snowballs.splice(i, 1);
      } else if (s.mesh) {
        s.mesh.position.set(s.x, s.y, s.z);
      }
    }
  }

  private tickPrimedTnts(
    dt: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
    rng: () => number = Math.random,
  ): void {
    // Snapshot length so chained TNT spawned during detonation ticks next frame
    for (let i = this.primedTnts.length - 1; i >= 0; i--) {
      const t = this.primedTnts[i];
      t.fuseTicks--;

      if (t.fuseTicks % 4 === 0) {
        this.callbacks.onTntSmoke?.([t.x, t.y + 1.05, t.z]);
      }

      // Gravity & solid ground collision
      t.vy = Math.max(-24, t.vy + TNT_GRAVITY * dt);
      t.vx *= t.onGround ? 0.65 : 0.98;
      t.vz *= t.onGround ? 0.65 : 0.98;

      const nx = t.x + t.vx * dt;
      if (!this.boxHitsSolid(nx, t.y, t.z, 0.48, 0.96, world)) {
        t.x = nx;
      } else {
        t.vx = 0;
      }

      const nz = t.z + t.vz * dt;
      if (!this.boxHitsSolid(t.x, t.y, nz, 0.48, 0.96, world)) {
        t.z = nz;
      } else {
        t.vz = 0;
      }

      const ny = t.y + t.vy * dt;
      if (this.boxHitsSolid(t.x, ny, t.z, 0.48, 0.96, world)) {
        if (t.vy < 0) {
          t.y = Math.floor(ny) + 1.001;
          t.onGround = true;
        }
        t.vy = 0;
      } else {
        t.y = ny;
        t.onGround = false;
      }

      if (t.fuseTicks <= 0) {
        if (t.mesh) this.removeMesh(t.mesh);
        this.primedTnts.splice(i, 1);
        this.detonateExplosion([t.x, t.y + 0.5, t.z], 4.0, world, player, rng);
        continue;
      }

      if (t.mesh && this.tntNormalMat && this.tntFlashMat) {
        t.mesh.position.set(t.x, t.y + 0.5, t.z);
        const flashWhite = Math.floor(t.fuseTicks / 5) % 2 === 0;
        t.mesh.material = flashWhite ? this.tntFlashMat : this.tntNormalMat;
        const swell = t.fuseTicks <= 10 ? 1 + (10 - t.fuseTicks) * 0.025 : 1.0;
        t.mesh.scale.set(swell, swell, swell);
      }
    }
  }

  /**
   * Authentic MC spherical explosion ray-march (`radius = 4` for TNT):
   * - Respects `getBlastResistance(id)` (Bedrock, Obsidian, Water, Lava absorb blast rays)
   * - Chains adjacent `BlockId.TNT` with `10..30` tick fuses
   * - Deals distance-scaled `explosion` damage + radial knockback to player
   */
  public detonateExplosion(
    origin: Vec3,
    radius: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
    rng: () => number = Math.random,
  ): number {
    const [ox, oy, oz] = origin;
    const toDestroy = new Map<string, [number, number, number]>();
    const gridN = 12; // 12×12×12 shell rays (602 rays — crisp spherical cavity & blazing fast)

    for (let gx = 0; gx <= gridN; gx++) {
      for (let gy = 0; gy <= gridN; gy++) {
        for (let gz = 0; gz <= gridN; gz++) {
          if (
            gx !== 0 &&
            gx !== gridN &&
            gy !== 0 &&
            gy !== gridN &&
            gz !== 0 &&
            gz !== gridN
          ) {
            continue;
          }

          let dx = (gx / gridN) * 2 - 1;
          let dy = (gy / gridN) * 2 - 1;
          let dz = (gz / gridN) * 2 - 1;
          const len = Math.hypot(dx, dy, dz) || 1;
          dx /= len;
          dy /= len;
          dz /= len;

          let intensity = radius * (0.7 + rng() * 0.6);
          let rx = ox;
          let ry = oy;
          let rz = oz;
          const step = 0.3;

          while (intensity > 0) {
            const bx = Math.floor(rx);
            const by = Math.floor(ry);
            const bz = Math.floor(rz);
            if (by < MIN_Y || by > MAX_Y) break;

            const id = world.getBlock(bx, by, bz);
            if (id !== BlockId.AIR) {
              const res = getBlastResistance(id);
              intensity -= (res + 0.3) * 0.3;
              if (intensity > 0 && id !== BlockId.BEDROCK && id !== BlockId.WATER && id !== BlockId.LAVA) {
                const key = `${bx},${by},${bz}`;
                if (!toDestroy.has(key)) {
                  toDestroy.set(key, [bx, by, bz]);
                }
              }
            }

            rx += dx * step;
            ry += dy * step;
            rz += dz * step;
            intensity -= step * 0.75;
          }
        }
      }
    }

    let destroyedCount = 0;
    const dropChance = 1 / Math.max(1, radius);

    for (const [bx, by, bz] of toDestroy.values()) {
      const prevId = world.getBlock(bx, by, bz);
      if (prevId === BlockId.AIR || prevId === BlockId.BEDROCK) continue;
      const prevMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;

      if (world.setBlock(bx, by, bz, BlockId.AIR, 0)) {
        destroyedCount++;
        if (prevId === BlockId.TNT) {
          // Chain reaction with shorter fuse (10..30 ticks) + notify Observers (#48-6)
          this.callbacks.onTntChained?.(bx, by, bz, prevMeta);
          const chainFuse = 10 + Math.floor(rng() * 21);
          this.spawnPrimedTnt(bx, by, bz, chainFuse, rng);
        } else {
          this.callbacks.onBlockDestroyedByExplosion?.(
            bx,
            by,
            bz,
            prevId,
            prevMeta,
            dropChance,
          );
        }
      }
    }

    // Distance-scaled explosion damage & knockback to player
    if (player && !player.isDead) {
      const px = player.pos[0];
      const py = player.pos[1] + 0.9;
      const pz = player.pos[2];
      const dx = px - ox;
      const dy = py - oy;
      const dz = pz - oz;
      const dist = Math.hypot(dx, dy, dz);
      const maxRange = radius * 2;
      if (dist < maxRange) {
        const impact = 1 - dist / maxRange;
        const dmg = Math.max(1, Math.floor((impact * impact + impact) * 7 * radius * 0.35 + 1));
        const inv = 1 / Math.max(0.1, dist);
        const kbSpeed = impact * 9.5;
        this.callbacks.onHitPlayer?.(dmg, 'explosion', [
          dx * inv * kbSpeed,
          Math.max(3.5, dy * inv * kbSpeed + 4.0),
          dz * inv * kbSpeed,
        ]);
      }
    }

    this.callbacks.onExplosion?.([ox, oy, oz], radius);
    return destroyedCount;
  }

  private tickStalactites(
    dt: number,
    world: ProjectileWorldAccess,
    player?: ProjectilePlayerContext,
  ): void {
    for (let i = this.stalactites.length - 1; i >= 0; i--) {
      const st = this.stalactites[i];
      st.vy = Math.max(-32, st.vy + STALACTITE_GRAVITY * dt);
      const dy = st.vy * dt;
      const nextY = st.y + dy;
      st.fallDistance += Math.abs(dy);

      // Player collision check
      if (player && !player.isDead && !st.hitPlayerAlready) {
        const dx = Math.abs(st.x - player.pos[0]);
        const dz = Math.abs(st.z - player.pos[2]);
        if (dx < 0.55 && dz < 0.55 && nextY <= player.pos[1] + 1.8 && nextY + 0.95 >= player.pos[1]) {
          st.hitPlayerAlready = true;
          this.callbacks.onFallingStalactiteHitPlayer?.(st.fallDistance, st.height);
        }
      }

      const bx = Math.floor(st.x);
      const by = Math.floor(nextY);
      const bz = Math.floor(st.z);
      const hitFloor =
        nextY < MIN_Y ||
        (by <= MAX_Y &&
          isBlockSolidAt(
            world.getBlock(bx, by, bz),
            world.getMeta ? world.getMeta(bx, by, bz) : 0,
          ));

      if (hitFloor) {
        if (st.mesh) this.removeMesh(st.mesh);
        this.stalactites.splice(i, 1);
        this.callbacks.onStalactiteShatter?.([st.x, Math.max(MIN_Y, nextY + 0.5), st.z], st.height);
        continue;
      }

      st.y = nextY;
      if (st.mesh) {
        st.mesh.position.set(st.x, st.y, st.z);
      }
    }
  }

  // =========================================================================
  // Collision Helpers & Cleanup
  // =========================================================================

  private pointHitsPlayer(px: number, py: number, pz: number, playerPos: Vec3): boolean {
    return (
      Math.abs(px - playerPos[0]) <= 0.38 &&
      Math.abs(pz - playerPos[2]) <= 0.38 &&
      py >= playerPos[1] &&
      py <= playerPos[1] + 1.8
    );
  }

  private findHitAxolotl(
    px: number,
    py: number,
    pz: number,
    axolotls: readonly ProjectileAxolotlRef[],
  ): ProjectileAxolotlRef | null {
    for (let i = 0; i < axolotls.length; i++) {
      const ax = axolotls[i];
      if (
        Math.abs(px - ax.x) <= 0.42 &&
        Math.abs(pz - ax.z) <= 0.42 &&
        py >= ax.y - 0.05 &&
        py <= ax.y + 0.45
      ) {
        return ax;
      }
    }
    return null;
  }

  private boxHitsSolid(
    cx: number,
    cy: number,
    cz: number,
    halfXZ: number,
    height: number,
    world: ProjectileWorldAccess,
  ): boolean {
    const minX = Math.floor(cx - halfXZ);
    const maxX = Math.floor(cx + halfXZ);
    const minY = Math.floor(cy);
    const maxY = Math.floor(cy + height);
    const minZ = Math.floor(cz - halfXZ);
    const maxZ = Math.floor(cz + halfXZ);

    for (let y = minY; y <= maxY; y++) {
      if (y < MIN_Y || y > MAX_Y) continue;
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const id = world.getBlock(x, y, z);
          if (id === BlockId.AIR) continue;
          const meta = world.getMeta ? world.getMeta(x, y, z) : 0;
          if (isBlockSolidAt(id, meta)) return true;
        }
      }
    }
    return false;
  }

  public clear(): void {
    for (const a of this.arrows) if (a.mesh) this.removeMesh(a.mesh);
    for (const s of this.snowballs) if (s.mesh) this.removeMesh(s.mesh);
    for (const t of this.primedTnts) if (t.mesh) this.removeMesh(t.mesh);
    for (const st of this.stalactites) if (st.mesh) this.removeMesh(st.mesh);
    this.arrows.length = 0;
    this.snowballs.length = 0;
    this.primedTnts.length = 0;
    this.stalactites.length = 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();

    this.arrowShaftGeo?.dispose();
    this.arrowTipGeo?.dispose();
    this.arrowFeatherGeo?.dispose();
    this.snowballGeo?.dispose();
    this.tntGeo?.dispose();
    this.stalactiteConeGeo?.dispose();

    this.arrowShaftMat?.dispose();
    this.arrowTipMat?.dispose();
    this.arrowFeatherMat?.dispose();
    this.snowballMat?.dispose();
    this.tntFlashMat?.dispose();
    this.stalactiteMat?.dispose();
    if (Array.isArray(this.tntNormalMat)) {
      for (const m of this.tntNormalMat) m.dispose();
    } else {
      this.tntNormalMat?.dispose();
    }
    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.length = 0;

    if (this.scene) {
      this.scene.remove(this.group);
    }
  }
}
