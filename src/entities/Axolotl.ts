/**
 * Original Procedural 3D Axolotl Entity & 20 TPS Autonomous AI for WebCraft (Phase 4).
 *
 * Features:
 * - **4 Original Morphs**:
 *   - `'leucistic'`: Sakura-pink pastel body with vivid coral-magenta luminescent gill plumes.
 *   - `'gold'`: Warm sunlit amber-gold body with glowing tangerine gill plumes.
 *   - `'cyan'`: Verdigris-aqua body with contrasting sakura-rose gill plumes.
 *   - `'wild'`: Deep-slate chestnut body with warm sandstone belly & plum-rose gill plumes.
 * - **100% Procedural Sculpted Voxel `THREE.Group`** (zero external assets):
 *   - Directional face vertex shading (`MeshBasicMaterial` + `vertexColors: true`) so
 *     Axolotls render with crisp 3D depth under WebCraft's lightless TSL voxel scene on
 *     both WebGPU and WebGL2, while subtly adapting to local voxel light levels.
 *   - Articulated head, 6 fanned luminescent external gill plumes (3 per side), 4 paddling
 *     legs with webbed feet, translucent dorsal crest, and a 2-segment S-curve ribbon tail.
 * - **20 TPS Autonomous AI**:
 *   - **In Water**: Smooth 3D swimming wander with solid-wall avoidance, neutral buoyancy,
 *     gentle vertical bobbing, and fluid tail-wave / leg-paddle / gill-sway animation.
 *   - **On Land**: Authentic 1.17 water-seeking behavior scanning within 10 blocks for the
 *     nearest `BlockId.WATER`, steering eagerly toward it, and flopping/hopping over 1-block
 *     shoreline steps to splash back in!
 */

import * as THREE from 'three';
import type { AxolotlMorph, SavedAxolotl, Vec3 } from '../core/types';
import { BlockId, isSolid } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y, type Chunk } from '../voxel/Chunk';

// =========================================================================
// World Access Interface & Morph Palettes
// =========================================================================

/**
 * Minimal world query interface required by `Axolotl` and `EntityManager`.
 * Structurally satisfied by `ChunkManager` and easily mockable in headless unit tests.
 */
export interface EntityWorldAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  isChunkLoaded?(cx: number, cz: number): boolean;
  getChunk?(cx: number, cz: number): Chunk | undefined;
  getAllLoadedChunks?(): Chunk[];
  getSkyLight?(x: number, y: number, z: number): number;
  getBlockLight?(x: number, y: number, z: number): number;
}

/** Curated original color palette for an Axolotl morph. */
export interface AxolotlPalette {
  name: string;
  body: number;
  belly: number;
  spot: number;
  fin: number;
  gill: number;
  gillTip: number;
  eye: number;
  cheek: number;
}

export const AXOLOTL_MORPHS: readonly AxolotlMorph[] = [
  'leucistic',
  'gold',
  'cyan',
  'wild',
];

export const AXOLOTL_PALETTES: Readonly<Record<AxolotlMorph, AxolotlPalette>> = {
  leucistic: {
    name: '樱粉美西螈',
    body: 0xf7b6cc,
    belly: 0xfee5ee,
    spot: 0xea8eb1,
    fin: 0xf498ba,
    gill: 0xff4c8b,
    gillTip: 0xff85b2,
    eye: 0x1d1326,
    cheek: 0xf98aa8,
  },
  gold: {
    name: '琥珀金美西螈',
    body: 0xf6c253,
    belly: 0xfde8a6,
    spot: 0xdf9524,
    fin: 0xf7ae38,
    gill: 0xff701f,
    gillTip: 0xffa352,
    eye: 0x261708,
    cheek: 0xf28d38,
  },
  cyan: {
    name: '青碧美西螈',
    body: 0x8ce8e2,
    belly: 0xd9fbf8,
    spot: 0x52c4c4,
    fin: 0x6dd6d6,
    gill: 0xff6b9e,
    gillTip: 0xffa6c4,
    eye: 0x13242b,
    cheek: 0xfa96b8,
  },
  wild: {
    name: '暮栗美西螈',
    body: 0x6e5447,
    belly: 0xa18778,
    spot: 0x4b372e,
    fin: 0x7d6153,
    gill: 0x9e5c72,
    gillTip: 0xc98299,
    eye: 0x140e0c,
    cheek: 0x8a5b58,
  },
};

/** Returns localized Chinese display name for an Axolotl morph. */
export function getAxolotlMorphDisplayName(morph: AxolotlMorph): string {
  return AXOLOTL_PALETTES[morph]?.name ?? AXOLOTL_PALETTES.leucistic.name;
}

// =========================================================================
// Physics & AI Constants
// =========================================================================

const AXOLOTL_HALF_WIDTH = 0.27;
const AXOLOTL_HEIGHT = 0.34;
const WATER_SEEK_RADIUS = 10;
const WATER_SEEK_VERTICAL_RADIUS = 4;
const LAND_GRAVITY = 18.0;
const LAND_HOP_VELOCITY = 7.0; // Apex = 49 / 36 = 1.36 blocks, cleanly clears 1-block shoreline steps!
const SWIM_SPEED_MIN = 1.55;
const SWIM_SPEED_MAX = 2.25;
const LAND_SEEK_SPEED = 1.42;
const LAND_WANDER_SPEED = 0.58;

// =========================================================================
// Procedural Shaded Voxel Geometry Builder
// =========================================================================

/**
 * Creates a `THREE.BoxGeometry` with baked per-face directional vertex shading
 * (`+Y` brightest, `±Z` mid-bright, `±X` slightly cool/shaded, `-Y` deepest) so
 * procedural entity parts read with crisp 3D depth using lightweight `MeshBasicMaterial`.
 */
function createShadedBoxGeometry(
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
    let shade = 0.94; // ±Z front/back
    if (ny > 0.5) {
      shade = 1.07; // Top sunlit bevel
    } else if (ny < -0.5) {
      shade = 0.74; // Underside ambient shadow
    } else if (Math.abs(nx) > 0.5) {
      shade = 0.87; // Left/Right sides
    }
    colors[i * 3] = Math.min(1, base.r * shade);
    colors[i * 3 + 1] = Math.min(1, base.g * shade);
    colors[i * 3 + 2] = Math.min(1, base.b * shade);
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** Wraps an angle difference cleanly into `[-PI, +PI]`. */
function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// =========================================================================
// Axolotl Entity Class
// =========================================================================

export interface AxolotlInit {
  id: string;
  pos: Vec3;
  morph: AxolotlMorph;
  yaw?: number;
  inWater?: boolean;
  /** When `false`, skips creating Three.js meshes (optional for ultra-fast headless tests). */
  buildMesh?: boolean;
}

/**
 * Autonomous living Axolotl mob with original procedural 3D model, smooth swimming &
 * water-seeking land AI, and full save serialization.
 */
export class Axolotl {
  public readonly id: string;
  public readonly morph: AxolotlMorph;

  // Simulated 20 TPS physics state (world coordinates, bottom-center anchor)
  public x: number;
  public y: number;
  public z: number;
  public vx = 0;
  public vy = 0;
  public vz = 0;
  /** Horizontal heading in radians (`0` faces `+Z`, `+PI/2` faces `+X`). */
  public yaw: number;
  public inWater: boolean;
  public onGround = false;

  // Smooth render-interpolated state
  private renderX: number;
  private renderY: number;
  private renderZ: number;
  private renderYaw: number;
  private swimPitch = 0;

  // Autonomous AI internal timers & goals
  private targetYaw: number;
  private targetPitch = 0;
  private desiredSpeed = 1.8;
  private wanderTimer = 0.4;
  private waterTarget: Vec3 | null = null;
  private waterScanTimer = 0;
  private hopCooldown = 0;
  private stuckTicks = 0;
  private happyTimer = 0;
  private readonly animPhaseOffset: number;

  // Three.js procedural scene graph & disposable GPU resources
  public readonly mesh: THREE.Group;
  private bodyPivot: THREE.Group | null = null;
  private headPivot: THREE.Group | null = null;
  private leftGillPivot: THREE.Group | null = null;
  private rightGillPivot: THREE.Group | null = null;
  private frontLeftLeg: THREE.Group | null = null;
  private frontRightLeg: THREE.Group | null = null;
  private backLeftLeg: THREE.Group | null = null;
  private backRightLeg: THREE.Group | null = null;
  private tailPivot1: THREE.Group | null = null;
  private tailPivot2: THREE.Group | null = null;

  private bodyMat: THREE.MeshBasicMaterial | null = null;
  private finMat: THREE.MeshBasicMaterial | null = null;
  private gillMat: THREE.MeshBasicMaterial | null = null;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private disposed = false;

  constructor(init: AxolotlInit) {
    this.id = init.id;
    this.morph = AXOLOTL_PALETTES[init.morph] ? init.morph : 'leucistic';
    this.x = init.pos[0];
    this.y = init.pos[1];
    this.z = init.pos[2];
    this.yaw = init.yaw ?? 0;
    this.inWater = init.inWater ?? false;

    this.renderX = this.x;
    this.renderY = this.y;
    this.renderZ = this.z;
    this.renderYaw = this.yaw;
    this.targetYaw = this.yaw;

    // Deterministic per-entity animation phase offset from ID hash so groups swim organically out-of-phase
    let hash = 0;
    for (let i = 0; i < this.id.length; i++) {
      hash = (hash * 31 + this.id.charCodeAt(i)) | 0;
    }
    this.animPhaseOffset = (Math.abs(hash) % 628) * 0.01;

    this.mesh = new THREE.Group();
    this.mesh.name = `axolotl_${this.id}`;
    this.mesh.position.set(this.x, this.y, this.z);
    this.mesh.rotation.y = this.yaw;

    if (init.buildMesh !== false) {
      this.buildProceduralModel();
    }
  }

  public getPosition(): Vec3 {
    return [this.x, this.y, this.z];
  }

  /** Returns the currently tracked nearby water block target when seeking water on land, or `null`. */
  public getWaterTarget(): Vec3 | null {
    return this.waterTarget ? [this.waterTarget[0], this.waterTarget[1], this.waterTarget[2]] : null;
  }

  /** Triggers a brief joyful bounce & gill-flutter animation (e.g. when petted by the player). */
  public triggerHappyReaction(): void {
    this.happyTimer = 1.25;
    if (this.inWater) {
      this.vy = Math.min(2.2, this.vy + 1.1);
    } else if (this.onGround) {
      this.vy = 3.8;
      this.onGround = false;
    }
  }

  /** Serializes this Axolotl into the compact `SavedAxolotl` contract for IndexedDB persistence. */
  public toSaved(): SavedAxolotl {
    return {
      id: this.id,
      pos: [
        Math.round(this.x * 1000) / 1000,
        Math.round(this.y * 1000) / 1000,
        Math.round(this.z * 1000) / 1000,
      ],
      yaw: Math.round(this.yaw * 1000) / 1000,
      morph: this.morph,
      inWater: this.inWater,
    };
  }

  // =========================================================================
  // Procedural 3D Model Construction (Zero External Assets)
  // =========================================================================

  private addPart(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    hex: number,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ): THREE.Mesh {
    const geo = createShadedBoxGeometry(w, h, d, hex);
    this.ownedGeometries.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    if (rx !== 0 || ry !== 0 || rz !== 0) {
      m.rotation.set(rx, ry, rz);
    }
    m.frustumCulled = true;
    parent.add(m);
    return m;
  }

  private buildProceduralModel(): void {
    const pal = AXOLOTL_PALETTES[this.morph];

    const bodyMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const finMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const gillMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    });

    this.bodyMat = bodyMat;
    this.finMat = finMat;
    this.gillMat = gillMat;
    this.ownedMaterials.push(bodyMat, finMat, gillMat);

    // Root body pivot elevated cleanly so feet rest at y = 0
    const bodyPivot = new THREE.Group();
    bodyPivot.position.set(0, 0.14, 0);
    this.mesh.add(bodyPivot);
    this.bodyPivot = bodyPivot;

    // 1. Sculpted voxel torso + soft pale belly + morph spots + translucent dorsal crest
    this.addPart(bodyPivot, 0.25, 0.145, 0.37, pal.body, bodyMat, 0, 0, 0);
    this.addPart(bodyPivot, 0.21, 0.032, 0.33, pal.belly, bodyMat, 0, -0.072, 0);
    // Subtle decorative dorsal markings along back
    this.addPart(bodyPivot, 0.07, 0.016, 0.075, pal.spot, bodyMat, -0.055, 0.074, 0.06);
    this.addPart(bodyPivot, 0.06, 0.016, 0.065, pal.spot, bodyMat, 0.06, 0.074, -0.07);
    this.addPart(bodyPivot, 0.022, 0.068, 0.34, pal.fin, finMat, 0, 0.092, -0.02);

    // 2. Broad charming salamander head with snout, happy smile, glossy eyes & catchlights
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.016, 0.205);
    bodyPivot.add(headPivot);
    this.headPivot = headPivot;

    this.addPart(headPivot, 0.33, 0.165, 0.215, pal.body, bodyMat, 0, 0, 0.045);
    // Tapered rounded snout bevel + pale chin
    this.addPart(headPivot, 0.24, 0.105, 0.052, pal.body, bodyMat, 0, -0.018, 0.165);
    this.addPart(headPivot, 0.21, 0.024, 0.19, pal.belly, bodyMat, 0, -0.082, 0.05);
    // Expressive eyes + crisp white sparkle glint
    this.addPart(headPivot, 0.046, 0.046, 0.024, pal.eye, bodyMat, -0.102, 0.024, 0.15);
    this.addPart(headPivot, 0.046, 0.046, 0.024, pal.eye, bodyMat, 0.102, 0.024, 0.15);
    this.addPart(headPivot, 0.016, 0.016, 0.012, 0xffffff, gillMat, -0.092, 0.036, 0.161);
    this.addPart(headPivot, 0.016, 0.016, 0.012, 0xffffff, gillMat, 0.092, 0.036, 0.161);
    // Sweet wide axolotl smile + rosy cheek accents
    this.addPart(headPivot, 0.12, 0.014, 0.012, pal.eye, bodyMat, 0, -0.036, 0.192);
    this.addPart(headPivot, 0.038, 0.022, 0.014, pal.cheek, bodyMat, -0.132, -0.022, 0.132);
    this.addPart(headPivot, 0.038, 0.022, 0.014, pal.cheek, bodyMat, 0.132, -0.022, 0.132);

    // 3. Six fanned luminescent external gill plumes (3 per side!)
    const leftGillPivot = new THREE.Group();
    leftGillPivot.position.set(-0.162, 0.015, -0.015);
    headPivot.add(leftGillPivot);
    this.leftGillPivot = leftGillPivot;

    const rightGillPivot = new THREE.Group();
    rightGillPivot.position.set(0.162, 0.015, -0.015);
    headPivot.add(rightGillPivot);
    this.rightGillPivot = rightGillPivot;

    const plumeAngles = [-0.52, 0.0, 0.52];
    for (let side = -1; side <= 1; side += 2) {
      const pivot = side < 0 ? leftGillPivot : rightGillPivot;
      for (let p = 0; p < 3; p++) {
        const frond = new THREE.Group();
        frond.rotation.z = side * plumeAngles[p];
        frond.rotation.y = side * 0.24; // swept gracefully backward
        pivot.add(frond);

        // Main luminescent gill stalk
        this.addPart(frond, 0.135, 0.026, 0.022, pal.gill, gillMat, side * 0.068, 0, 0);
        // Feathered gill barb tips along each frond
        this.addPart(frond, 0.022, 0.058, 0.018, pal.gillTip, gillMat, side * 0.052, 0.008, -0.006);
        this.addPart(frond, 0.022, 0.068, 0.018, pal.gillTip, gillMat, side * 0.095, 0.004, -0.008);
        this.addPart(frond, 0.026, 0.052, 0.018, pal.gillTip, gillMat, side * 0.132, 0, -0.01);
      }
    }

    // 4. Four articulated legs with cute splayed webbed feet
    const buildLeg = (px: number, pz: number, side: number): THREE.Group => {
      const leg = new THREE.Group();
      leg.position.set(px, -0.035, pz);
      bodyPivot.add(leg);
      // Angled limb + foot pad
      this.addPart(leg, 0.058, 0.095, 0.058, pal.body, bodyMat, side * 0.022, -0.045, 0, 0, 0, side * 0.22);
      this.addPart(leg, 0.082, 0.026, 0.092, pal.belly, bodyMat, side * 0.036, -0.092, 0.016);
      return leg;
    };

    this.frontLeftLeg = buildLeg(-0.125, 0.115, -1);
    this.frontRightLeg = buildLeg(0.125, 0.115, 1);
    this.backLeftLeg = buildLeg(-0.125, -0.115, -1);
    this.backRightLeg = buildLeg(0.125, -0.115, 1);

    // 5. Two-segment articulated tapering tail + translucent ribbon fin
    const tailPivot1 = new THREE.Group();
    tailPivot1.position.set(0, -0.005, -0.18);
    bodyPivot.add(tailPivot1);
    this.tailPivot1 = tailPivot1;

    this.addPart(tailPivot1, 0.145, 0.095, 0.19, pal.body, bodyMat, 0, 0, -0.095);
    this.addPart(tailPivot1, 0.022, 0.195, 0.21, pal.fin, finMat, 0, 0.015, -0.095);

    const tailPivot2 = new THREE.Group();
    tailPivot2.position.set(0, 0, -0.185);
    tailPivot1.add(tailPivot2);
    this.tailPivot2 = tailPivot2;

    this.addPart(tailPivot2, 0.075, 0.058, 0.19, pal.body, bodyMat, 0, 0, -0.095);
    this.addPart(tailPivot2, 0.018, 0.175, 0.23, pal.fin, finMat, 0, 0.008, -0.105);
  }

  // =========================================================================
  // 20 TPS Autonomous AI & Physics
  // =========================================================================

  /**
   * Advances Axolotl AI and voxel collision physics by one simulation step (`dtTick` seconds,
   * typically `0.05s` at 20 TPS).
   * - **In Water**: 3D swimming wander, avoids solid blocks & surface air, gentle buoyancy.
   * - **On Land**: scans within 10 blocks for nearest `WATER`, steers directly toward it,
   *   and flops/hops over 1-block ledges to return to water!
   */
  public tick(
    dtTick: number,
    world: EntityWorldAccess,
    rng: () => number = Math.random,
  ): void {
    const dt = clamp(dtTick, 0.005, 0.2);

    if (this.happyTimer > 0) {
      this.happyTimer = Math.max(0, this.happyTimer - dt);
    }
    if (this.hopCooldown > 0) {
      this.hopCooldown = Math.max(0, this.hopCooldown - dt);
    }

    // Check immersion in water at center & lower body
    const bx = Math.floor(this.x);
    const byMid = Math.floor(this.y + 0.15);
    const byLow = Math.floor(this.y + 0.03);
    const bz = Math.floor(this.z);
    const nowInWater =
      world.getBlock(bx, byMid, bz) === BlockId.WATER ||
      world.getBlock(bx, byLow, bz) === BlockId.WATER;
    this.inWater = nowInWater;

    if (this.inWater) {
      this.tickWaterAI(dt, world, rng);
    } else {
      this.tickLandAI(dt, world, rng);
    }
  }

  /** Smooth 3D aquatic swimming AI inside cave pools & surface lakes. */
  private tickWaterAI(
    dt: number,
    world: EntityWorldAccess,
    rng: () => number,
  ): void {
    this.waterTarget = null;
    this.waterScanTimer = 0;
    this.onGround = false;
    this.wanderTimer -= dt;

    // Pick a new open-water heading periodically or when blocked
    if (this.wanderTimer <= 0) {
      this.chooseSwimHeading(world, rng);
      this.wanderTimer = 1.5 + rng() * 2.4;
      this.desiredSpeed = SWIM_SPEED_MIN + rng() * (SWIM_SPEED_MAX - SWIM_SPEED_MIN);
    }

    // Smooth steering toward target heading
    const yawDiff = wrapAngleDelta(this.targetYaw - this.yaw);
    this.yaw += clamp(yawDiff, -3.6 * dt, 3.6 * dt);
    this.swimPitch += (this.targetPitch - this.swimPitch) * clamp(4.5 * dt, 0, 1);

    const cosPitch = Math.cos(this.swimPitch);
    const desiredVx = Math.sin(this.yaw) * cosPitch * this.desiredSpeed;
    const desiredVz = Math.cos(this.yaw) * cosPitch * this.desiredSpeed;
    let desiredVy = Math.sin(this.swimPitch) * this.desiredSpeed;

    // Keep comfortably submerged below the water surface so axolotl doesn't breach endlessly
    const aboveHeadId = world.getBlock(
      Math.floor(this.x),
      Math.floor(this.y + AXOLOTL_HEIGHT + 0.08),
      Math.floor(this.z),
    );
    if (aboveHeadId === BlockId.AIR && desiredVy > -0.15) {
      desiredVy = -0.45;
      this.targetPitch = Math.min(this.targetPitch, -0.15);
    }

    // Blend smoothly toward desired swim velocity (water drag)
    const accel = clamp(5.5 * dt, 0, 1);
    this.vx += (desiredVx - this.vx) * accel;
    this.vy += (desiredVy - this.vy) * accel;
    this.vz += (desiredVz - this.vz) * accel;

    const hit = this.moveWithCollision(this.vx * dt, this.vy * dt, this.vz * dt, world);
    if (hit.hitX || hit.hitZ) {
      // Gently turn away from solid cavern wall & re-sample clear water
      this.targetYaw = this.yaw + Math.PI * (0.65 + rng() * 0.7);
      this.wanderTimer = 0.25;
      this.vx *= -0.25;
      this.vz *= -0.25;
    }
    if (hit.hitY) {
      this.targetPitch = -this.targetPitch * 0.6;
      this.vy *= -0.2;
    }
  }

  /** Probes candidate 3D directions to pick an unobstructed `WATER` swim heading. */
  private chooseSwimHeading(world: EntityWorldAccess, rng: () => number): void {
    let bestYaw = this.yaw + (rng() - 0.5) * 1.8;
    let bestPitch = (rng() - 0.5) * 0.45;
    let bestScore = -Infinity;

    for (let attempt = 0; attempt < 6; attempt++) {
      const candYaw =
        attempt === 0
          ? this.yaw + (rng() - 0.5) * 0.9
          : rng() * Math.PI * 2;
      const candPitch = (rng() - 0.5) * 0.5;
      const dx = Math.sin(candYaw) * Math.cos(candPitch);
      const dy = Math.sin(candPitch);
      const dz = Math.cos(candYaw) * Math.cos(candPitch);

      let score = 0;
      for (const dist of [1.0, 2.0, 3.0]) {
        const px = Math.floor(this.x + dx * dist);
        const py = Math.floor(this.y + 0.16 + dy * dist);
        const pz = Math.floor(this.z + dz * dist);
        if (py < MIN_Y || py > MAX_Y) {
          score -= 10;
          break;
        }
        const id = world.getBlock(px, py, pz);
        if (id === BlockId.WATER) {
          score += 4.0;
        } else if (isSolid(id)) {
          score -= 9.0;
          break;
        } else {
          // Open air above water surface: mild penalty to prefer staying submerged
          score -= 1.5;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestYaw = candYaw;
        bestPitch = candPitch;
      }
    }

    this.targetYaw = bestYaw;
    this.targetPitch = clamp(bestPitch, -0.45, 0.45);
  }

  /**
   * Land movement AI featuring authentic 1.17 water-seeking behavior:
   * - Scans within 10 blocks (`WATER_SEEK_RADIUS`) for the nearest `BlockId.WATER`.
   * - Actively steers and waddles toward it, hopping over 1-block steps if obstructed!
   * - Falls back to gentle idle wandering when no water is nearby.
   */
  private tickLandAI(
    dt: number,
    world: EntityWorldAccess,
    rng: () => number,
  ): void {
    this.swimPitch *= Math.max(0, 1 - 8 * dt);
    this.waterScanTimer -= dt;

    // Validate cached water target or scan within 10 blocks for nearest water
    const cachedStillWater =
      this.waterTarget !== null &&
      world.getBlock(this.waterTarget[0], this.waterTarget[1], this.waterTarget[2]) ===
        BlockId.WATER;

    if (!cachedStillWater || this.waterScanTimer <= 0) {
      this.waterTarget = this.findNearestWater(world, WATER_SEEK_RADIUS);
      this.waterScanTimer = 0.45;
    }

    let moveSpeed: number;
    if (this.waterTarget !== null) {
      const dx = this.waterTarget[0] + 0.5 - this.x;
      const dz = this.waterTarget[2] + 0.5 - this.z;
      this.targetYaw = Math.atan2(dx, dz);
      // Slight detour jitter if repeatedly bumping a tall corner wall
      if (this.stuckTicks > 10) {
        this.targetYaw += (this.stuckTicks % 2 === 0 ? 1 : -1) * 0.55;
      }
      moveSpeed = LAND_SEEK_SPEED;
    } else {
      this.wanderTimer -= dt;
      if (this.wanderTimer <= 0) {
        this.targetYaw = this.yaw + (rng() - 0.5) * 2.2;
        this.wanderTimer = 1.6 + rng() * 2.5;
      }
      moveSpeed = LAND_WANDER_SPEED;
    }

    // Snappy turning toward water so land water-seeking is responsive and unmistakable
    const turnRate = this.waterTarget !== null ? 6.5 : 3.2;
    const yawDiff = wrapAngleDelta(this.targetYaw - this.yaw);
    this.yaw += clamp(yawDiff, -turnRate * dt, turnRate * dt);

    const desiredVx = Math.sin(this.yaw) * moveSpeed;
    const desiredVz = Math.cos(this.yaw) * moveSpeed;
    const horizBlend = clamp(9.0 * dt, 0, 1);
    this.vx += (desiredVx - this.vx) * horizBlend;
    this.vz += (desiredVz - this.vz) * horizBlend;

    // Apply land gravity
    this.vy = Math.max(-16, this.vy - LAND_GRAVITY * dt);

    const hit = this.moveWithCollision(this.vx * dt, this.vy * dt, this.vz * dt, world);

    if (hit.hitX || hit.hitZ) {
      this.stuckTicks++;
      // Flop/hop over a 1-block step when seeking water (or wandering) if space above step is open!
      if (this.onGround && this.hopCooldown <= 0) {
        const aheadX = Math.floor(this.x + Math.sin(this.yaw) * (AXOLOTL_HALF_WIDTH + 0.35));
        const aheadZ = Math.floor(this.z + Math.cos(this.yaw) * (AXOLOTL_HALF_WIDTH + 0.35));
        const footY = Math.floor(this.y + 0.05);
        const obstacleAtFoot = isSolid(world.getBlock(aheadX, footY, aheadZ));
        const clearAboveObstacle = !isSolid(world.getBlock(aheadX, footY + 1, aheadZ));
        if (obstacleAtFoot && clearAboveObstacle) {
          this.vy = LAND_HOP_VELOCITY;
          this.onGround = false;
          this.hopCooldown = 0.35;
        }
      }
      if (this.waterTarget === null) {
        this.targetYaw = this.yaw + Math.PI * (0.5 + rng() * 0.8);
        this.wanderTimer = 1.0 + rng() * 1.5;
      }
    } else {
      this.stuckTicks = Math.max(0, this.stuckTicks - 1);
    }
  }

  /**
   * Scans voxel coordinates within `radius` blocks horizontally (and `±4` vertically)
   * around the Axolotl and returns the closest `BlockId.WATER` block coordinate, or `null`.
   */
  public findNearestWater(
    world: EntityWorldAccess,
    radius: number = WATER_SEEK_RADIUS,
  ): Vec3 | null {
    const cx = Math.floor(this.x);
    const cy = Math.floor(this.y);
    const cz = Math.floor(this.z);

    let bestDistSq = Infinity;
    let best: Vec3 | null = null;
    const maxDistSq = radius * radius + 1;

    const minY = Math.max(MIN_Y, cy - WATER_SEEK_VERTICAL_RADIUS);
    const maxY = Math.min(MAX_Y, cy + WATER_SEEK_VERTICAL_RADIUS);

    for (let dy = minY; dy <= maxY; dy++) {
      const yd = dy - cy;
      const ydSq = yd * yd * 1.5; // mildly prefer water near current elevation
      if (ydSq >= bestDistSq) continue;

      for (let dz = -radius; dz <= radius; dz++) {
        const zdSq = dz * dz;
        if (ydSq + zdSq >= bestDistSq) continue;

        for (let dx = -radius; dx <= radius; dx++) {
          const horizSq = dx * dx + zdSq;
          if (horizSq > maxDistSq) continue;
          const totalSq = horizSq + ydSq;
          if (totalSq >= bestDistSq) continue;

          const wx = cx + dx;
          const wz = cz + dz;
          if (world.getBlock(wx, dy, wz) === BlockId.WATER) {
            bestDistSq = totalSq;
            best = [wx, dy, wz];
          }
        }
      }
    }

    return best;
  }

  /** Resolves compact AABB movement axis-by-axis against solid blocks in `world`. */
  private moveWithCollision(
    dx: number,
    dy: number,
    dz: number,
    world: EntityWorldAccess,
  ): { hitX: boolean; hitY: boolean; hitZ: boolean } {
    let hitX = false;
    let hitY = false;
    let hitZ = false;

    // 1. X axis
    if (dx !== 0) {
      const nextX = this.x + dx;
      if (this.collidesSolid(nextX, this.y, this.z, world)) {
        hitX = true;
      } else {
        this.x = nextX;
      }
    }

    // 2. Z axis
    if (dz !== 0) {
      const nextZ = this.z + dz;
      if (this.collidesSolid(this.x, this.y, nextZ, world)) {
        hitZ = true;
      } else {
        this.z = nextZ;
      }
    }

    // 3. Y axis
    if (dy !== 0) {
      const nextY = clamp(this.y + dy, MIN_Y + 0.05, MAX_Y - 0.2);
      if (this.collidesSolid(this.x, nextY, this.z, world)) {
        hitY = true;
        if (dy < 0) {
          // Snap cleanly onto top of supporting solid block
          this.y = Math.floor(nextY) + 1.001;
          this.onGround = true;
        }
        this.vy = 0;
      } else {
        this.y = nextY;
        this.onGround = false;
      }
    }

    return { hitX, hitY, hitZ };
  }

  private collidesSolid(
    cx: number,
    cy: number,
    cz: number,
    world: EntityWorldAccess,
  ): boolean {
    const minX = Math.floor(cx - AXOLOTL_HALF_WIDTH);
    const maxX = Math.floor(cx + AXOLOTL_HALF_WIDTH);
    const minY = Math.floor(cy + 0.01);
    const maxY = Math.floor(cy + AXOLOTL_HEIGHT);
    const minZ = Math.floor(cz - AXOLOTL_HALF_WIDTH);
    const maxZ = Math.floor(cz + AXOLOTL_HALF_WIDTH);

    for (let by = minY; by <= maxY; by++) {
      if (by < MIN_Y || by > MAX_Y) return true;
      for (let bz = minZ; bz <= maxZ; bz++) {
        for (let bx = minX; bx <= maxX; bx++) {
          if (isSolid(world.getBlock(bx, by, bz))) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // =========================================================================
  // Smooth Per-Frame Visual Interpolation & Procedural Animation
  // =========================================================================

  /**
   * Smoothly interpolates visual transform at render framerate and animates the tail S-curve,
   * 4 paddling legs, 6 swaying luminescent gills, body waddle/pitch, and local voxel lighting.
   */
  public updateVisuals(
    dt: number,
    elapsedSec: number,
    world?: EntityWorldAccess,
  ): void {
    if (this.disposed) return;

    const alpha = clamp(dt * 16, 0.08, 1);
    this.renderX += (this.x - this.renderX) * alpha;
    this.renderY += (this.y - this.renderY) * alpha;
    this.renderZ += (this.z - this.renderZ) * alpha;
    this.renderYaw += wrapAngleDelta(this.yaw - this.renderYaw) * alpha;

    const phase = elapsedSec + this.animPhaseOffset;
    const horizSpeed = Math.hypot(this.vx, this.vz);
    const excitedBoost = this.happyTimer > 0 ? 1.8 : 1.0;

    // Subtle vertical aquatic bob when swimming
    const bobY = this.inWater ? Math.sin(phase * 3.1) * 0.032 : 0;
    this.mesh.position.set(this.renderX, this.renderY + bobY, this.renderZ);
    this.mesh.rotation.y = this.renderYaw;

    if (this.bodyPivot) {
      if (this.inWater) {
        // Pitch nose smoothly along 3D swim vector + delicate aquatic roll
        this.bodyPivot.rotation.x = -this.swimPitch * 0.85;
        this.bodyPivot.rotation.z = Math.sin(phase * 5.2) * 0.055;
      } else {
        // Charming waddle rock on land proportional to waddle speed
        const waddleAmp = clamp(horizSpeed * 0.14, 0.02, 0.18);
        this.bodyPivot.rotation.x = this.happyTimer > 0 ? -0.14 : 0.03;
        this.bodyPivot.rotation.z = Math.sin(phase * 9.5) * waddleAmp;
      }
    }

    // Head curiosity nod & gentle yaw counter-balance
    if (this.headPivot) {
      this.headPivot.rotation.x = Math.sin(phase * 2.4) * 0.06 - (this.happyTimer > 0 ? 0.12 : 0);
      this.headPivot.rotation.y = Math.sin(phase * (this.inWater ? 4.2 : 6.0)) * 0.07;
    }

    // 6 Fanned luminescent gills gentle aquatic wave / happy flutter
    const gillFreq = (this.inWater ? 3.8 : 6.2) * excitedBoost;
    const gillAmp = this.happyTimer > 0 ? 0.24 : 0.13;
    const gillWave = Math.sin(phase * gillFreq) * gillAmp;
    if (this.leftGillPivot) {
      this.leftGillPivot.rotation.y = gillWave;
      this.leftGillPivot.rotation.z = gillWave * 0.35;
    }
    if (this.rightGillPivot) {
      this.rightGillPivot.rotation.y = -gillWave;
      this.rightGillPivot.rotation.z = -gillWave * 0.35;
    }

    // 2-segment S-curve ribbon tail wave
    const tailFreq = (this.inWater ? 6.5 : 8.5) * excitedBoost;
    const tailAmp = this.inWater
      ? clamp(0.22 + horizSpeed * 0.11, 0.22, 0.44)
      : clamp(0.10 + horizSpeed * 0.14, 0.10, 0.28);
    if (this.tailPivot1) {
      this.tailPivot1.rotation.y = Math.sin(phase * tailFreq) * tailAmp;
    }
    if (this.tailPivot2) {
      // Phase-lagged second tail segment creates an organic undulating aquatic S-curve
      this.tailPivot2.rotation.y = Math.sin(phase * tailFreq - 1.15) * (tailAmp * 1.25);
    }

    // 4 Articulated legs: smooth swept-back paddling in water, lively diagonal trot on land
    const strideFreq = this.inWater ? 5.2 : 10.5;
    const strideAmp = this.inWater
      ? 0.34
      : clamp(0.15 + horizSpeed * 0.42, 0.15, 0.62);
    const legSwing = Math.sin(phase * strideFreq) * strideAmp;
    const swimSweep = this.inWater ? 0.48 : 0.0;

    if (this.frontLeftLeg) {
      this.frontLeftLeg.rotation.x = swimSweep + legSwing;
    }
    if (this.frontRightLeg) {
      this.frontRightLeg.rotation.x = swimSweep - legSwing;
    }
    if (this.backLeftLeg) {
      this.backLeftLeg.rotation.x = swimSweep - legSwing;
    }
    if (this.backRightLeg) {
      this.backRightLeg.rotation.x = swimSweep + legSwing;
    }

    // Subtle local voxel lighting adaptation (keeps Axolotls gently luminous in deep caves)
    if (world && this.bodyMat && this.finMat && this.gillMat) {
      const wx = Math.floor(this.x);
      const wy = Math.floor(this.y + 0.2);
      const wz = Math.floor(this.z);
      const sky = world.getSkyLight ? world.getSkyLight(wx, wy, wz) : 15;
      const blk = world.getBlockLight ? world.getBlockLight(wx, wy, wz) : 0;
      const lightNorm = Math.max(sky, blk) / 15;
      const bodyLum = 0.56 + 0.44 * lightNorm;
      const gillLum = 0.86 + 0.14 * lightNorm;
      this.bodyMat.color.setRGB(bodyLum, bodyLum, bodyLum);
      this.finMat.color.setRGB(bodyLum, bodyLum, bodyLum);
      this.gillMat.color.setRGB(gillLum, gillLum, gillLum);
    }
  }

  /** Releases all owned GPU geometries and materials cleanly. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    this.ownedGeometries.length = 0;
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;
    this.mesh.clear();
  }
}
