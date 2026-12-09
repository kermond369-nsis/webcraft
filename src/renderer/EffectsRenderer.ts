import * as THREE from 'three/webgpu';
import type { PistonMoveAnimation, Vec3 } from '../core/types';
import { BlockId, getBlockDef, TextureId } from '../voxel/BlockRegistry';
import { MIN_Y } from '../voxel/Chunk';
import type { VoxelMaterials } from './VoxelMaterial';

const CRACK_STAGE_COUNT = 10;
const CRACK_TEX_SIZE = 32;
const MAX_PARTICLES = 640;
const PARTICLE_GRAVITY = -19.5;
const MAX_PISTON_ANIMS = 24;
const MAX_NOTE_SPRITES = 16;
const MAX_HEART_SPRITES = 16;

export interface AtmosphereContext {
  /** Camera world Y coordinate; ramps MIN_Y + 4 (-60) -> MIN_Y (-64) into pitch-black void fog and hides sun/moon. */
  cameraY?: number;
  /** True when the camera eye voxel sits inside an opaque solid block; collapses fog to prevent X-ray vision. */
  eyesInOpaqueBlock?: boolean;
  /** True when player eyes are submerged inside Powder Snow; applies dense icy-white snow fog. */
  eyesInPowderSnow?: boolean;
  /** Blindness status effect intensity in `0..1` (overrides fog to near-black `near=1.5, far=5.5`). */
  blindness?: number;
}

export interface AtmosphereState {
  dayFactor: number;
  skyColor: THREE.Color;
  fogColor: THREE.Color;
  fogNear: number;
  fogFar: number;
}

interface EffectParticle {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  age: number;
  life: number;
  baseScale: number;
  gravityScale: number;
  drag: number;
  growOverLife: boolean;
  color: THREE.Color;
}

interface ActivePistonAnim {
  active: boolean;
  mesh: THREE.Mesh;
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
  elapsedMs: number;
  durationMs: number;
}

interface ActiveNoteSprite {
  active: boolean;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  baseX: number;
  baseY: number;
  baseZ: number;
  age: number;
  life: number;
  phase: number;
}

interface ActiveLightningBolt {
  group: THREE.Group;
  coreGeo: THREE.BufferGeometry;
  glowGeo: THREE.BufferGeometry;
  coreMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
}

interface BoltSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  scale: number;
}

/**
 * Generates a jagged 3D branching lightning polyline descending from `y + 64`
 * down to `(tx + 0.5, ty + 0.5, tz + 0.5)` with 3 secondary fork arcs.
 */
function generateLightningSegments(targetPos: Vec3): BoltSegment[] {
  const tx = targetPos[0] + 0.5;
  const ty = targetPos[1] + 0.5;
  const tz = targetPos[2] + 0.5;

  const segments: BoltSegment[] = [];
  const mainSteps = 14;
  const totalHeight = 64;

  let prevX = tx + (Math.random() - 0.5) * 9;
  let prevY = ty + totalHeight;
  let prevZ = tz + (Math.random() - 0.5) * 9;

  for (let i = 1; i <= mainSteps; i++) {
    const t = i / mainSteps;
    const isLast = i === mainSteps;
    const spread = (1 - t) * 4.4;
    const nx = isLast ? tx : tx + (Math.random() - 0.5) * spread * 2;
    const ny = isLast ? ty : ty + totalHeight * (1 - t);
    const nz = isLast ? tz : tz + (Math.random() - 0.5) * spread * 2;

    segments.push({ ax: prevX, ay: prevY, az: prevZ, bx: nx, by: ny, bz: nz, scale: 1.0 });

    // Spawn 3 dramatic jagged fork branches along mid-upper trunk
    if (i === 4 || i === 7 || i === 10) {
      let fx = nx;
      let fy = ny;
      let fz = nz;
      const dirAngle = Math.random() * Math.PI * 2;
      const dirX = Math.cos(dirAngle);
      const dirZ = Math.sin(dirAngle);
      const branchSteps = 3 + Math.floor(Math.random() * 2);
      for (let b = 1; b <= branchSteps; b++) {
        const bnx = fx + dirX * (1.8 + Math.random() * 2.2) + (Math.random() - 0.5) * 1.4;
        const bny = fy - (2.8 + Math.random() * 2.4);
        const bnz = fz + dirZ * (1.8 + Math.random() * 2.2) + (Math.random() - 0.5) * 1.4;
        segments.push({
          ax: fx,
          ay: fy,
          az: fz,
          bx: bnx,
          by: bny,
          bz: bnz,
          scale: 0.55 * (1 - (b - 1) / (branchSteps + 1)),
        });
        fx = bnx;
        fy = bny;
        fz = bnz;
      }
    }

    prevX = nx;
    prevY = ny;
    prevZ = nz;
  }

  return segments;
}

/**
 * Converts 3D lightning polyline segments into double-crossed glowing ribbon geometry
 * so the bolt has crisp 3D thickness from every viewing angle on both WebGPU & WebGL2.
 */
function buildLightningRibbonGeometry(segments: BoltSegment[], baseHalfWidth: number): THREE.BufferGeometry {
  // 2 crossed quads per segment = 8 verts, 12 indices per segment
  const positions = new Float32Array(segments.length * 8 * 3);
  const indices = new Uint32Array(segments.length * 12);

  let vCursor = 0;
  let iCursor = 0;

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    const hw = baseHalfWidth * seg.scale;

    // Quad 1: width along X axis
    const b0 = vCursor;
    positions[vCursor * 3] = seg.ax - hw; positions[vCursor * 3 + 1] = seg.ay; positions[vCursor * 3 + 2] = seg.az; vCursor++;
    positions[vCursor * 3] = seg.ax + hw; positions[vCursor * 3 + 1] = seg.ay; positions[vCursor * 3 + 2] = seg.az; vCursor++;
    positions[vCursor * 3] = seg.bx + hw; positions[vCursor * 3 + 1] = seg.by; positions[vCursor * 3 + 2] = seg.bz; vCursor++;
    positions[vCursor * 3] = seg.bx - hw; positions[vCursor * 3 + 1] = seg.by; positions[vCursor * 3 + 2] = seg.bz; vCursor++;

    indices[iCursor++] = b0; indices[iCursor++] = b0 + 1; indices[iCursor++] = b0 + 2;
    indices[iCursor++] = b0; indices[iCursor++] = b0 + 2; indices[iCursor++] = b0 + 3;

    // Quad 2: width along Z axis
    const b1 = vCursor;
    positions[vCursor * 3] = seg.ax; positions[vCursor * 3 + 1] = seg.ay; positions[vCursor * 3 + 2] = seg.az - hw; vCursor++;
    positions[vCursor * 3] = seg.ax; positions[vCursor * 3 + 1] = seg.ay; positions[vCursor * 3 + 2] = seg.az + hw; vCursor++;
    positions[vCursor * 3] = seg.bx; positions[vCursor * 3 + 1] = seg.by; positions[vCursor * 3 + 2] = seg.bz + hw; vCursor++;
    positions[vCursor * 3] = seg.bx; positions[vCursor * 3 + 1] = seg.by; positions[vCursor * 3 + 2] = seg.bz - hw; vCursor++;

    indices[iCursor++] = b1; indices[iCursor++] = b1 + 1; indices[iCursor++] = b1 + 2;
    indices[iCursor++] = b1; indices[iCursor++] = b1 + 2; indices[iCursor++] = b1 + 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

/**
 * Generates 10 progressive procedural crack-stage textures (32×32) for the
 * block-mining overlay mesh. Each stage extends branching jagged fracture lines
 * outward from the center of each block face.
 */
function buildCrackTextures(): THREE.CanvasTexture[] {
  const branches: Array<Array<[number, number]>> = [
    [[16, 16], [13, 13], [10, 11], [6, 9], [3, 5], [1, 2]],
    [[16, 16], [19, 13], [22, 10], [26, 8], [29, 4], [31, 1]],
    [[16, 16], [14, 20], [11, 23], [7, 26], [4, 29], [1, 31]],
    [[16, 16], [20, 19], [23, 22], [26, 25], [29, 28], [31, 31]],
    [[16, 16], [16, 11], [15, 7], [17, 3], [16, 0]],
    [[16, 16], [17, 21], [16, 26], [18, 30], [17, 31]],
    [[16, 16], [11, 16], [6, 17], [2, 15], [0, 16]],
    [[16, 16], [21, 16], [26, 15], [29, 17], [31, 16]],
    [[13, 13], [15, 9], [12, 5]],
    [[19, 13], [24, 13], [28, 11]],
    [[14, 20], [9, 20], [5, 22]],
    [[20, 19], [22, 24], [25, 29]],
  ];

  const textures: THREE.CanvasTexture[] = [];

  for (let stage = 0; stage < CRACK_STAGE_COUNT; stage++) {
    const canvas = document.createElement('canvas');
    canvas.width = CRACK_TEX_SIZE;
    canvas.height = CRACK_TEX_SIZE;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, CRACK_TEX_SIZE, CRACK_TEX_SIZE);

    const progress = (stage + 1) / CRACK_STAGE_COUNT;
    const activeBranches = stage < 3 ? 4 + stage : stage < 6 ? 8 : branches.length;

    const plotCrackPixel = (px: number, py: number, alpha: number, highlight = false) => {
      const ix = Math.round(px);
      const iy = Math.round(py);
      if (ix < 0 || ix >= CRACK_TEX_SIZE || iy < 0 || iy >= CRACK_TEX_SIZE) return;
      ctx.fillStyle = highlight
        ? `rgba(235, 230, 220, ${alpha.toFixed(2)})`
        : `rgba(16, 14, 12, ${alpha.toFixed(2)})`;
      ctx.fillRect(ix, iy, 1, 1);
    };

    if (stage >= 5) {
      const centerAlpha = (stage - 4) * 0.085;
      ctx.fillStyle = `rgba(14, 12, 10, ${centerAlpha.toFixed(2)})`;
      const radius = Math.floor(3 + (stage - 4) * 1.4);
      ctx.fillRect(16 - radius, 16 - radius, radius * 2, radius * 2);
    }

    for (let b = 0; b < activeBranches; b++) {
      const pts = branches[b];
      const maxSegFloat = (pts.length - 1) * Math.min(1, progress * 1.18);
      const fullSegs = Math.floor(maxSegFloat);
      const frac = maxSegFloat - fullSegs;

      for (let s = 0; s < pts.length - 1; s++) {
        if (s > fullSegs) break;
        const [x0, y0] = pts[s];
        const [x1, y1] = pts[s + 1];
        const segT = s < fullSegs ? 1 : frac;
        const ex = x0 + (x1 - x0) * segT;
        const ey = y0 + (y1 - y0) * segT;

        const steps = Math.max(1, Math.ceil(Math.hypot(ex - x0, ey - y0) * 1.6));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const x = x0 + (ex - x0) * t;
          const y = y0 + (ey - y0) * t;
          const alpha = Math.min(0.95, 0.62 + progress * 0.34);
          plotCrackPixel(x, y, alpha, false);
          if (stage >= 4 && s <= 1) {
            plotCrackPixel(x + 1, y, alpha * 0.85, false);
          }
          if (stage >= 7 && s <= 2) {
            plotCrackPixel(x, y + 1, alpha * 0.8, false);
          }
          if (s <= 2) {
            plotCrackPixel(x - 1, y - 1, alpha * 0.24, true);
          }
        }
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    textures.push(tex);
  }

  return textures;
}

/** Generates a crisp 16×16 white beamed musical-note glyph texture (tinted per pitch). */
function buildNoteTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 16, 16);

  const drawNote = (offsetX: number, offsetY: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(2 + offsetX, 10 + offsetY, 4, 4);
    ctx.fillRect(10 + offsetX, 9 + offsetY, 4, 4);
    ctx.fillRect(5 + offsetX, 3 + offsetY, 2, 8);
    ctx.fillRect(13 + offsetX, 2 + offsetY, 2, 8);
    ctx.fillRect(5 + offsetX, 3 + offsetY, 5, 2);
    ctx.fillRect(9 + offsetX, 2 + offsetY, 6, 2);
  };

  drawNote(1, 1, 'rgba(18, 16, 14, 0.65)');
  drawNote(0, 0, '#ffffff');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Generates a crisp 16×16 coral-pink pixel heart glyph texture for Phase 4 Axolotl affection effects. */
function buildHeartTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 16, 16);

  // Hand-crafted 11×10 symmetrical artisanal pixel heart centered in 16×16
  const rows: string[] = [
    '..OO...OO..',
    '.OPWO.OPOO.',
    'OPWWPOPPPPO',
    'OPWPPPPPPPO',
    'OPPPPPPPPPO',
    '.OPPPPPPPO.',
    '..OPPPPPO..',
    '...OPPPO...',
    '....OPO....',
    '.....O.....',
  ];
  const ox = 2;
  const oy = 3;
  for (let r = 0; r < rows.length; r++) {
    const line = rows[r];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '.') continue;
      if (ch === 'O') ctx.fillStyle = '#9c224c';
      else if (ch === 'P') ctx.fillStyle = '#ff6b9b';
      else if (ch === 'W') ctx.fillStyle = '#ffe6f0';
      ctx.fillRect(ox + c, oy + r, 1, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Maps a 0..24 Note Block semitone pitch to a vibrant rainbow color. */
function pitchToColor(pitch: number, target: THREE.Color): THREE.Color {
  const norm = Math.max(0, Math.min(24, pitch)) / 24;
  const hue = (0.33 + norm * 0.85) % 1.0;
  return target.setHSL(hue, 0.92, 0.58);
}

/**
 * Manages WebCraft's atmospheric sky & distance fog (including thunderstorms and
 * lightning sky flashes), celestial sun/moon discs, voxel target wireframe highlight,
 * 10-stage mining crack overlay, smooth piston block-move animations, 3D jagged
 * branching lightning bolts, floating Note Block & Axolotl heart sprites, and
 * single-draw-call instanced particle bursts (break crumbs, redstone sparks, burnout
 * smoke, wax, copper scraping, electric arcs, and Phase 4 Caves & Cliffs particles).
 */
export class EffectsRenderer {
  private readonly scene: THREE.Scene;

  // Atmosphere scratch colors (zero per-frame allocations)
  private readonly daySky = new THREE.Color(0x78bce8);
  private readonly twilightSky = new THREE.Color(0xc87f5a);
  private readonly nightSky = new THREE.Color(0x0d1424);

  private readonly dayFog = new THREE.Color(0x98cef0);
  private readonly twilightFog = new THREE.Color(0xd99268);
  private readonly nightFog = new THREE.Color(0x131c30);

  // Phase 3 Thunderstorm & Lightning Flash atmosphere palette
  private readonly stormDaySky = new THREE.Color(0x2d3746);
  private readonly stormNightSky = new THREE.Color(0x070b14);
  private readonly stormDayFog = new THREE.Color(0x3e4b5c);
  private readonly stormNightFog = new THREE.Color(0x0b111c);
  private readonly lightningFlashColor = new THREE.Color(0xdcf2ff);
  private readonly voidColor = new THREE.Color(0x040508);
  private readonly suffocateColor = new THREE.Color(0x0d0d10);
  private readonly powderSnowColor = new THREE.Color(0xdce8f2);
  private readonly blindnessColor = new THREE.Color(0x08080a);
  private readonly scratchStormSky = new THREE.Color();
  private readonly scratchStormFog = new THREE.Color();
  private lightningFlash = 0;

  private readonly currentSky = new THREE.Color(0x78bce8);
  private readonly currentFog = new THREE.Color(0x98cef0);
  private readonly sceneFog: THREE.Fog;

  // Stylized celestial group that follows the camera
  private readonly skyGroup: THREE.Group;
  private readonly sunMesh: THREE.Mesh;
  private readonly moonMesh: THREE.Mesh;
  private readonly sunMat: THREE.MeshBasicMaterial;
  private readonly moonMat: THREE.MeshBasicMaterial;
  private readonly celestialGeo: THREE.PlaneGeometry;

  // Target block highlight wireframe (slightly inflated 1.004 cube)
  private readonly targetOutline: THREE.LineSegments;
  private readonly targetGeo: THREE.EdgesGeometry;
  private readonly targetMat: THREE.LineBasicMaterial;

  // Block mining crack overlay (10 procedural crack stages on inflated 1.006 cube)
  private readonly crackTextures: THREE.CanvasTexture[];
  private readonly crackGeo: THREE.BoxGeometry;
  private readonly crackMat: THREE.MeshBasicMaterial;
  private readonly crackMesh: THREE.Mesh;
  private currentCrackStage = -1;

  // Instanced particle burst pool (single draw call for crumbs, sparks, smoke, wax, scrape, arcs)
  private readonly particleGeo: THREE.BoxGeometry;
  private readonly particleMat: THREE.MeshBasicMaterial;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: EffectParticle[] = [];
  private particleCursor = 0;
  private activeParticleCount = 0;

  // Phase 2: Textured moving piston-block mesh pool
  private tileCanvases: HTMLCanvasElement[] | null = null;
  private readonly pistonBoxGeo: THREE.BoxGeometry;
  private readonly pistonFallbackMat: THREE.MeshBasicMaterial;
  private readonly pistonTexCache = new Map<TextureId, THREE.CanvasTexture>();
  private readonly pistonMatCache = new Map<BlockId, THREE.Material | THREE.Material[]>();
  private readonly pistonPool: ActivePistonAnim[] = [];
  private pistonCursor = 0;
  private activePistonCount = 0;

  // Phase 2: Floating Note Block ♪ sprite pool
  private readonly noteTexture: THREE.CanvasTexture;
  private readonly notePool: ActiveNoteSprite[] = [];
  private noteCursor = 0;
  private activeNoteCount = 0;

  // Phase 4: Floating coral-pink Axolotl ♥ heart sprite pool
  private readonly heartTexture: THREE.CanvasTexture;
  private readonly heartPool: ActiveNoteSprite[] = [];
  private heartCursor = 0;
  private activeHeartCount = 0;

  // Phase 3: Active 3D branching lightning bolts
  private readonly lightningBolts: ActiveLightningBolt[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();

  constructor(scene: THREE.Scene, tileCanvases?: HTMLCanvasElement[]) {
    this.scene = scene;
    this.tileCanvases = tileCanvases ?? null;

    // 1. Dynamic sky background & scene fog (synced to renderDistance * 16)
    this.sceneFog = new THREE.Fog(this.currentFog.getHex(), 96, 160);
    this.scene.background = this.currentSky;
    this.scene.fog = this.sceneFog;

    // 2. Lightweight celestial sun & moon discs
    this.skyGroup = new THREE.Group();
    this.celestialGeo = new THREE.PlaneGeometry(18, 18);
    this.sunMat = new THREE.MeshBasicMaterial({
      color: 0xfff3c4,
      fog: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
    });
    this.moonMat = new THREE.MeshBasicMaterial({
      color: 0xd9e4ff,
      fog: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    this.sunMesh = new THREE.Mesh(this.celestialGeo, this.sunMat);
    this.moonMesh = new THREE.Mesh(this.celestialGeo, this.moonMat);
    this.sunMesh.frustumCulled = false;
    this.moonMesh.frustumCulled = false;
    this.sunMesh.renderOrder = -10;
    this.moonMesh.renderOrder = -10;
    this.skyGroup.add(this.sunMesh, this.moonMesh);
    this.scene.add(this.skyGroup);

    // 3. Block target wireframe highlight box (1.004 cube edges)
    const boxForEdges = new THREE.BoxGeometry(1.004, 1.004, 1.004);
    this.targetGeo = new THREE.EdgesGeometry(boxForEdges);
    boxForEdges.dispose();
    this.targetMat = new THREE.LineBasicMaterial({
      color: 0x161310,
      transparent: true,
      opacity: 0.82,
      depthTest: true,
      fog: false,
    });
    this.targetOutline = new THREE.LineSegments(this.targetGeo, this.targetMat);
    this.targetOutline.visible = false;
    this.targetOutline.renderOrder = 5;
    this.scene.add(this.targetOutline);

    // 4. Block mining crack overlay mesh (10 procedural stages)
    this.crackTextures = buildCrackTextures();
    this.crackGeo = new THREE.BoxGeometry(1.006, 1.006, 1.006);
    this.crackMat = new THREE.MeshBasicMaterial({
      map: this.crackTextures[0],
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.crackMesh = new THREE.Mesh(this.crackGeo, this.crackMat);
    this.crackMesh.visible = false;
    this.crackMesh.renderOrder = 6;
    this.scene.add(this.crackMesh);

    // 5. Pre-allocated instanced particle burst pool
    this.particleGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
    this.particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.particleMesh = new THREE.InstancedMesh(
      this.particleGeo,
      this.particleMat,
      MAX_PARTICLES,
    );
    this.particleMesh.frustumCulled = false;
    this.particleMesh.visible = false;
    this.particleMesh.count = 0;

    // Pre-initialize instanceColor attribute so WebGPU/WebGL2 pipeline never recompiles mid-game
    const white = new THREE.Color(0xffffff);
    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particleMesh.setMatrixAt(i, zeroMat);
      this.particleMesh.setColorAt(i, white);
      this.particles.push({
        active: false,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        age: 0,
        life: 0.5,
        baseScale: 1,
        gravityScale: 1,
        drag: 2.2,
        growOverLife: false,
        color: new THREE.Color(0xffffff),
      });
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.particleMesh);

    // 6. Phase 2: Pre-allocated textured moving piston-block mesh pool
    this.pistonBoxGeo = new THREE.BoxGeometry(1.002, 1.002, 1.002);
    this.pistonFallbackMat = new THREE.MeshBasicMaterial({
      color: 0x9e958a,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    for (let i = 0; i < MAX_PISTON_ANIMS; i++) {
      const mesh = new THREE.Mesh(this.pistonBoxGeo, this.pistonFallbackMat);
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      this.pistonPool.push({
        active: false,
        mesh,
        fromX: 0,
        fromY: 0,
        fromZ: 0,
        toX: 0,
        toY: 0,
        toZ: 0,
        elapsedMs: 0,
        durationMs: 125,
      });
    }

    // 7. Phase 2: Pre-allocated floating ♪ musical-note sprite pool
    this.noteTexture = buildNoteTexture();
    for (let i = 0; i < MAX_NOTE_SPRITES; i++) {
      const material = new THREE.SpriteMaterial({
        map: this.noteTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.scale.set(0.42, 0.42, 1);
      sprite.renderOrder = 8;
      this.scene.add(sprite);
      this.notePool.push({
        active: false,
        sprite,
        material,
        baseX: 0,
        baseY: 0,
        baseZ: 0,
        age: 0,
        life: 0.85,
        phase: 0,
      });
    }

    // 8. Phase 4: Pre-allocated floating coral-pink ♥ heart sprite pool (Axolotl interactions)
    this.heartTexture = buildHeartTexture();
    for (let i = 0; i < MAX_HEART_SPRITES; i++) {
      const material = new THREE.SpriteMaterial({
        map: this.heartTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.scale.set(0.38, 0.38, 1);
      sprite.renderOrder = 9;
      this.scene.add(sprite);
      this.heartPool.push({
        active: false,
        sprite,
        material,
        baseX: 0,
        baseY: 0,
        baseZ: 0,
        age: 0,
        life: 0.95,
        phase: 0,
      });
    }

    // Initialize default daytime atmosphere
    this.updateAtmosphere(1.0, 10);
  }

  /**
   * Supplies the procedural 32×32 `tileCanvases` array from `TextureAtlasBuilder`
   * so moving piston blocks render with authentic block face textures.
   */
  setTileCanvases(tileCanvases: HTMLCanvasElement[]): void {
    this.tileCanvases = tileCanvases;
  }

  private getOrCreateTileTexture(texId: TextureId): THREE.CanvasTexture | null {
    const existing = this.pistonTexCache.get(texId);
    if (existing) return existing;
    if (!this.tileCanvases || !this.tileCanvases[texId]) return null;

    const tex = new THREE.CanvasTexture(this.tileCanvases[texId]);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.pistonTexCache.set(texId, tex);
    return tex;
  }

  private getPistonBlockMaterial(blockId: BlockId): THREE.Material | THREE.Material[] {
    const cached = this.pistonMatCache.get(blockId);
    if (cached) return cached;

    if (!this.tileCanvases) {
      return this.pistonFallbackMat;
    }

    const def = getBlockDef(blockId);
    const topTex = this.getOrCreateTileTexture(def.textures.top);
    const botTex = this.getOrCreateTileTexture(def.textures.bottom);
    const sideTex = this.getOrCreateTileTexture(def.textures.side);
    const northTex = this.getOrCreateTileTexture(def.textures.north ?? def.textures.side);

    if (!topTex || !botTex || !sideTex || !northTex) {
      return this.pistonFallbackMat;
    }

    const isTranslucent = def.translucent;
    const isCutout = !def.opaque && !def.translucent;

    const makeFaceMat = (map: THREE.CanvasTexture, shade: number) =>
      new THREE.MeshBasicMaterial({
        map,
        color: new THREE.Color(shade, shade, shade),
        transparent: isTranslucent,
        opacity: isTranslucent ? 0.85 : 1.0,
        alphaTest: isCutout ? 0.5 : 0,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });

    // BoxGeometry face order: [+X, -X, +Y, -Y, +Z, -Z]
    const mats: THREE.Material[] = [
      makeFaceMat(sideTex, 0.78),
      makeFaceMat(sideTex, 0.78),
      makeFaceMat(topTex, 1.0),
      makeFaceMat(botTex, 0.6),
      makeFaceMat(sideTex, 0.88),
      makeFaceMat(northTex, 0.88),
    ];

    this.pistonMatCache.set(blockId, mats);
    return mats;
  }

  /**
   * Converts a world tick clock (`0..dayLengthTicks`, default 24000 where
   * `6000` is noon and `18000` is midnight) into a smooth `dayFactor` in `[0, 1]`
   * and celestial orbital angle in radians.
   */
  static computeDayCycle(
    worldTime: number,
    dayLengthTicks = 24000,
  ): { dayFactor: number; sunAngle: number } {
    const cycle = (((worldTime % dayLengthTicks) + dayLengthTicks) % dayLengthTicks) / dayLengthTicks;
    const sunAngle = cycle * Math.PI * 2;
    const sinElev = Math.sin(sunAngle);
    const t = Math.max(0, Math.min(1, (sinElev + 0.25) / 0.6));
    const dayFactor = t * t * (3 - 2 * t);
    return { dayFactor, sunAngle };
  }

  /**
   * Updates scene sky background, scene distance fog (`renderDistance * 16`),
   * sun/moon sky positions, thunderstorm mood darkening, brief lightning flash
   * illumination, below-bedrock Void darkening/fog, Blindness fog, camera-inside-opaque-block
   * X-ray guard, and optionally syncs `VoxelMaterials` shader uniforms.
   */
  updateAtmosphere(
    dayFactor: number,
    renderDistance: number,
    voxelMaterials?: VoxelMaterials,
    sunAngle?: number,
    stormIntensity = 0,
    atmosphereCtx?: AtmosphereContext,
  ): AtmosphereState {
    const d = Math.max(0, Math.min(1, dayFactor));
    const storm = Math.max(0, Math.min(1, stormIntensity));

    if (d < 0.42) {
      const t = d / 0.42;
      this.currentSky.copy(this.nightSky).lerp(this.twilightSky, t);
      this.currentFog.copy(this.nightFog).lerp(this.twilightFog, t);
    } else {
      const t = (d - 0.42) / 0.58;
      this.currentSky.copy(this.twilightSky).lerp(this.daySky, t);
      this.currentFog.copy(this.twilightFog).lerp(this.dayFog, t);
    }

    // Deepen sky & mist into moody storm slate during thunderstorms
    if (storm > 0.001) {
      this.scratchStormSky.copy(this.stormNightSky).lerp(this.stormDaySky, d);
      this.scratchStormFog.copy(this.stormNightFog).lerp(this.stormDayFog, d);
      this.currentSky.lerp(this.scratchStormSky, storm * 0.85);
      this.currentFog.lerp(this.scratchStormFog, storm * 0.82);
    }

    // Brief dramatic white-cyan sky & terrain flash when lightning strikes
    const flash = this.lightningFlash;
    if (flash > 0.001) {
      this.currentSky.lerp(this.lightningFlashColor, Math.min(0.82, flash * 0.78));
      this.currentFog.lerp(this.lightningFlashColor, Math.min(0.65, flash * 0.58));
    }

    const baseFogFar = Math.max(64, renderDistance * 16);
    const stormFogScale = 1 - storm * 0.25;
    let fogFar = Math.max(52, baseFogFar * stormFogScale);
    let fogNear = Math.max(18, fogFar * (0.6 - storm * 0.1));

    // Dim sun and moon behind heavy thunderstorm clouds
    let celestialFade = 1 - storm * 0.85;

    // Below-bedrock Void atmosphere: smooth ramp MIN_Y + 4 (-60) -> MIN_Y (-64) so cameraY <= -64 is pitch-black!
    const cameraY = atmosphereCtx?.cameraY;
    if (cameraY !== undefined && Number.isFinite(cameraY) && cameraY < MIN_Y + 4) {
      const rawVoid = Math.max(0, Math.min(1, (MIN_Y + 4 - cameraY) / 4));
      const voidT = rawVoid * rawVoid * (3 - 2 * rawVoid);
      this.currentSky.lerp(this.voidColor, voidT);
      this.currentFog.lerp(this.voidColor, voidT);
      fogNear = fogNear + (3.0 - fogNear) * voidT;
      fogFar = fogFar + (20.0 - fogFar) * voidT;
      celestialFade *= 1 - voidT;
    }

    // Blindness status effect: near-black claustrophobic fog (near 1.5, far 5.5)
    const blindRaw = atmosphereCtx?.blindness ?? 0;
    if (blindRaw > 0.001) {
      const blindT = Math.max(0, Math.min(1, blindRaw));
      this.currentSky.lerp(this.blindnessColor, blindT);
      this.currentFog.lerp(this.blindnessColor, blindT);
      fogNear = Math.min(fogNear, fogNear + (1.5 - fogNear) * blindT);
      fogFar = Math.min(fogFar, fogFar + (5.5 - fogFar) * blindT);
      celestialFade *= 1 - blindT;
    }

    // Eyes submerged inside Powder Snow: dense icy-white snow fog (~2m visibility, hides sun/moon)
    const inPowderSnow = atmosphereCtx?.eyesInPowderSnow === true;
    if (inPowderSnow) {
      this.currentSky.copy(this.powderSnowColor);
      this.currentFog.copy(this.powderSnowColor);
      fogNear = 0.25;
      fogFar = 2.2;
      celestialFade = 0;
    }

    // Camera-inside-opaque-block guard: collapse fog immediately so FrontSide culling cannot X-ray caves
    const inOpaque = atmosphereCtx?.eyesInOpaqueBlock === true;
    if (inOpaque) {
      this.currentSky.copy(this.suffocateColor);
      this.currentFog.copy(this.suffocateColor);
      fogNear = 0.0;
      fogFar = 0.65;
      celestialFade = 0;
    }

    this.scene.background = this.currentSky;
    this.sceneFog.color.copy(this.currentFog);
    this.sceneFog.near = fogNear;
    this.sceneFog.far = fogFar;

    const angle = sunAngle ?? (d * Math.PI * 0.5);
    const orbitRadius = Math.max(180, baseFogFar * 1.15);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    this.sunMat.opacity = 0.95 * celestialFade;
    this.moonMat.opacity = 0.85 * celestialFade;

    this.sunMesh.position.set(cosA * orbitRadius, sinA * orbitRadius, -orbitRadius * 0.28);
    this.sunMesh.lookAt(0, 0, 0);
    this.sunMesh.visible = !inOpaque && !inPowderSnow && sinA > -0.18 && celestialFade > 0.05;

    this.moonMesh.position.set(-cosA * orbitRadius, -sinA * orbitRadius, orbitRadius * 0.28);
    this.moonMesh.lookAt(0, 0, 0);
    this.moonMesh.visible = !inOpaque && !inPowderSnow && -sinA > -0.18 && celestialFade > 0.05;

    // Slightly darken daylight illumination during storm, temporarily lift during lightning flash
    const stormDay = d * (1 - storm * 0.34);
    const effectiveDay = Math.min(1, stormDay + flash * 0.55);

    if (voxelMaterials) {
      voxelMaterials.updateTimeOfDay(effectiveDay, this.currentFog, fogNear, fogFar);
    }

    return {
      dayFactor: effectiveDay,
      skyColor: this.currentSky,
      fogColor: this.currentFog,
      fogNear,
      fogFar,
    };
  }

  /** Convenience helper driving atmosphere directly from the world tick clock, storm intensity & camera context. */
  updateWorldTime(
    worldTime: number,
    renderDistance: number,
    voxelMaterials?: VoxelMaterials,
    stormIntensity = 0,
    atmosphereCtx?: AtmosphereContext,
  ): AtmosphereState {
    const { dayFactor, sunAngle } = EffectsRenderer.computeDayCycle(worldTime);
    return this.updateAtmosphere(
      dayFactor,
      renderDistance,
      voxelMaterials,
      sunAngle,
      stormIntensity,
      atmosphereCtx,
    );
  }

  /** Positions or hides the crisp target-voxel wireframe outline box. */
  setTargetBlock(pos: Vec3 | null): void {
    if (!pos) {
      this.targetOutline.visible = false;
      return;
    }
    this.targetOutline.position.set(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    this.targetOutline.visible = true;
  }

  /**
   * Positions and updates the 10-stage mining crack overlay on the targeted voxel.
   * Pass `pos = null` or `progress <= 0` to hide the overlay.
   */
  setMiningProgress(pos: Vec3 | null, progress: number): void {
    if (!pos || progress <= 0.001) {
      this.crackMesh.visible = false;
      return;
    }
    const clamped = Math.max(0, Math.min(0.999, progress));
    const stage = Math.floor(clamped * CRACK_STAGE_COUNT);
    if (stage !== this.currentCrackStage) {
      this.currentCrackStage = stage;
      this.crackMat.map = this.crackTextures[stage];
      this.crackMat.needsUpdate = true;
    }
    this.crackMesh.position.set(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    this.crackMesh.visible = true;
  }

  /**
   * Phase 2: Smoothly interpolates a block pushed or pulled by a Piston / Sticky Piston
   * from `anim.from` to `anim.to` over `anim.durationMs` (~125ms) using a pooled textured cube.
   */
  spawnPistonMove(anim: PistonMoveAnimation): void {
    if (anim.blockId === BlockId.AIR) return;

    const slot = this.pistonPool[this.pistonCursor];
    this.pistonCursor = (this.pistonCursor + 1) % MAX_PISTON_ANIMS;

    const wasActive = slot.active;
    slot.active = true;
    slot.fromX = anim.from[0] + 0.5;
    slot.fromY = anim.from[1] + 0.5;
    slot.fromZ = anim.from[2] + 0.5;
    slot.toX = anim.to[0] + 0.5;
    slot.toY = anim.to[1] + 0.5;
    slot.toZ = anim.to[2] + 0.5;
    slot.elapsedMs = 0;
    slot.durationMs = Math.max(20, anim.durationMs || 125);

    slot.mesh.material = this.getPistonBlockMaterial(anim.blockId);
    slot.mesh.position.set(slot.fromX, slot.fromY, slot.fromZ);
    slot.mesh.visible = true;

    if (!wasActive) {
      this.activePistonCount++;
    }
  }

  /**
   * Spawns a lightweight burst of tumbling voxel crumbs when a block breaks.
   */
  spawnBlockBreakBurst(pos: Vec3, colorHex: number, count = 16): void {
    const baseColor = this.scratchColor.setHex(colorHex);
    const spawnCount = Math.min(count, 32);

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.15 + Math.random() * 0.7;
      p.py = pos[1] + 0.15 + Math.random() * 0.7;
      p.pz = pos[2] + 0.15 + Math.random() * 0.7;

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.2 + Math.random() * 2.6;
      p.vx = Math.cos(angle) * speed;
      p.vy = 2.4 + Math.random() * 3.4;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 11;
      p.vry = (Math.random() - 0.5) * 11;

      p.age = 0;
      p.life = 0.36 + Math.random() * 0.32;
      p.baseScale = 0.65 + Math.random() * 0.65;
      p.gravityScale = 1.0;
      p.drag = 2.2;
      p.growOverLife = false;

      const shade = 0.78 + Math.random() * 0.38;
      p.color.setRGB(
        Math.min(1, baseColor.r * shade),
        Math.min(1, baseColor.g * shade),
        Math.min(1, baseColor.b * shade),
      );
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /** Convenience overload resolving representative color directly from `TextureAtlasResult.blockColors`. */
  spawnBlockBreak(
    pos: Vec3,
    blockId: BlockId,
    blockColors?: ReadonlyMap<BlockId, number>,
    count = 16,
  ): void {
    const colorHex = blockColors?.get(blockId) ?? 0x8b8e94;
    this.spawnBlockBreakBurst(pos, colorHex, count);
  }

  /**
   * Phase 2: Emits glowing vermilion-amber Redstone spark motes drifting upward
   * (e.g., active redstone ore, energized torch/observer pulse, powered dust).
   */
  spawnRedstoneSparks(pos: Vec3, count = 8): void {
    const spawnCount = Math.min(count, 20);
    const palette = [0xff3b20, 0xff6e38, 0xffb85c];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.15 + Math.random() * 0.7;
      p.py = pos[1] + 0.25 + Math.random() * 0.55;
      p.pz = pos[2] + 0.15 + Math.random() * 0.7;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.25 + Math.random() * 0.65;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.55 + Math.random() * 0.85;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 6;
      p.vry = (Math.random() - 0.5) * 6;

      p.age = 0;
      p.life = 0.38 + Math.random() * 0.35;
      p.baseScale = 0.42 + Math.random() * 0.32;
      p.gravityScale = -0.04;
      p.drag = 2.8;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 2: Emits buoyant dark-ash smoke puffs when a Redstone Torch triggers burnout protection.
   */
  spawnBurnoutSmoke(pos: Vec3, count = 14): void {
    const spawnCount = Math.min(count, 24);
    const palette = [0x262428, 0x3f3c44, 0x5c5862];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.3 + Math.random() * 0.4;
      p.py = pos[1] + 0.55 + Math.random() * 0.3;
      p.pz = pos[2] + 0.3 + Math.random() * 0.4;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.35 + Math.random() * 0.65;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.9 + Math.random() * 1.0;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 3;
      p.vry = (Math.random() - 0.5) * 3;

      p.age = 0;
      p.life = 0.6 + Math.random() * 0.45;
      p.baseScale = 0.72 + Math.random() * 0.55;
      p.gravityScale = -0.14;
      p.drag = 2.0;
      p.growOverLife = true;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 2: Spawns a floating pitch-colored musical note sprite (♪) plus subtle
   * harmonic sparkle motes above a triggered Note Block (`pitch` in `0..24`).
   */
  spawnNoteParticle(pos: Vec3, pitch: number): void {
    const noteCol = pitchToColor(pitch, this.scratchColor);

    // 1. Spawn floating ♪ sprite from pool
    const slot = this.notePool[this.noteCursor];
    this.noteCursor = (this.noteCursor + 1) % MAX_NOTE_SPRITES;

    const wasActive = slot.active;
    slot.active = true;
    slot.baseX = pos[0] + 0.5 + (Math.random() - 0.5) * 0.22;
    slot.baseY = pos[1] + 1.15;
    slot.baseZ = pos[2] + 0.5 + (Math.random() - 0.5) * 0.22;
    slot.age = 0;
    slot.life = 0.85;
    slot.phase = Math.random() * Math.PI * 2;

    slot.material.color.copy(noteCol);
    slot.material.opacity = 1.0;
    slot.sprite.position.set(slot.baseX, slot.baseY, slot.baseZ);
    slot.sprite.scale.set(0.42, 0.42, 1);
    slot.sprite.visible = true;

    if (!wasActive) {
      this.activeNoteCount++;
    }

    // 2. Add 4 tiny rising harmonic accent motes in matching pitch hue
    for (let i = 0; i < 4; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.3 + Math.random() * 0.4;
      p.py = pos[1] + 1.02 + Math.random() * 0.15;
      p.pz = pos[2] + 0.3 + Math.random() * 0.4;

      const angle = Math.random() * Math.PI * 2;
      p.vx = Math.cos(angle) * 0.55;
      p.vy = 1.1 + Math.random() * 0.6;
      p.vz = Math.sin(angle) * 0.55;
      p.rx = 0;
      p.ry = 0;
      p.rz = 0;
      p.vrx = 4;
      p.vry = 4;
      p.age = 0;
      p.life = 0.48 + Math.random() * 0.22;
      p.baseScale = 0.38;
      p.gravityScale = -0.05;
      p.drag = 3.0;
      p.growOverLife = false;
      p.color.copy(noteCol);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + 4);
  }

  /**
   * Phase 3: Spawns a dramatic 3D jagged branching lightning bolt descending from
   * `targetPos.y + 64` onto `targetPos`, triggers a brief sky lightning flash,
   * and bursts electric plasma sparks at the strike point.
   */
  spawnLightningBolt(targetPos: Vec3): void {
    // Cap concurrent active bolts to 4 to keep draw calls bounded
    while (this.lightningBolts.length >= 4) {
      const oldest = this.lightningBolts.shift()!;
      this.disposeLightningBolt(oldest);
    }

    const segments = generateLightningSegments(targetPos);
    const coreGeo = buildLightningRibbonGeometry(segments, 0.22);
    const glowGeo = buildLightningRibbonGeometry(segments, 0.72);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0x76e8ff,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });

    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    const glowMesh = new THREE.Mesh(glowGeo, glowMat);
    coreMesh.frustumCulled = false;
    glowMesh.frustumCulled = false;
    coreMesh.renderOrder = 12;
    glowMesh.renderOrder = 11;

    const group = new THREE.Group();
    group.add(glowMesh, coreMesh);
    this.scene.add(group);

    this.lightningBolts.push({
      group,
      coreGeo,
      glowGeo,
      coreMat,
      glowMat,
      age: 0,
      life: 0.34,
    });

    // Trigger bright atmospheric sky flash + electric strike sparks
    this.lightningFlash = 1.0;
    this.spawnElectricSparks(targetPos, 18);
  }

  private disposeLightningBolt(bolt: ActiveLightningBolt): void {
    this.scene.remove(bolt.group);
    bolt.coreGeo.dispose();
    bolt.glowGeo.dispose();
    bolt.coreMat.dispose();
    bolt.glowMat.dispose();
  }

  /**
   * Phase 3: Emits warm luminous honey-amber motes when applying Honeycomb wax to Copper.
   */
  spawnWaxParticles(pos: Vec3, count = 12): void {
    const spawnCount = Math.min(count, 24);
    const palette = [0xffd94a, 0xf5a623, 0xfff2a8];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      // Scatter lightly around the exterior faces of the waxed block
      const faceSide = i % 6;
      p.px = pos[0] + (faceSide === 0 ? -0.06 : faceSide === 1 ? 1.06 : 0.1 + Math.random() * 0.8);
      p.py = pos[1] + (faceSide === 2 ? -0.06 : faceSide === 3 ? 1.06 : 0.1 + Math.random() * 0.8);
      p.pz = pos[2] + (faceSide === 4 ? -0.06 : faceSide === 5 ? 1.06 : 0.1 + Math.random() * 0.8);

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.4 + Math.random() * 0.8;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.65 + Math.random() * 0.9;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 7;
      p.vry = (Math.random() - 0.5) * 7;

      p.age = 0;
      p.life = 0.5 + Math.random() * 0.35;
      p.baseScale = 0.48 + Math.random() * 0.32;
      p.gravityScale = -0.04;
      p.drag = 2.6;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 3: Emits crisp amber wax flakes (`wasWax=true`) or metallic turquoise-verdigris
   * patina chips (`wasWax=false`) when scraping Copper with a Copper Axe.
   */
  spawnScrapeParticles(pos: Vec3, wasWax: boolean, count = 14): void {
    const spawnCount = Math.min(count, 24);
    const palette = wasWax
      ? [0xf5bd38, 0xffe28a, 0xc98518]
      : [0x48a895, 0x74d4bc, 0x2e7568];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.1 + Math.random() * 0.8;
      p.py = pos[1] + 0.15 + Math.random() * 0.75;
      p.pz = pos[2] + 0.1 + Math.random() * 0.8;

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.1 + Math.random() * 1.9;
      p.vx = Math.cos(angle) * speed;
      p.vy = 1.6 + Math.random() * 2.2;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 12;
      p.vry = (Math.random() - 0.5) * 12;

      p.age = 0;
      p.life = 0.42 + Math.random() * 0.3;
      p.baseScale = 0.52 + Math.random() * 0.35;
      p.gravityScale = 0.78;
      p.drag = 2.4;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 3: Emits bright cyan-white electric discharge sparks around an energized
   * Lightning Rod or lightning-cleansed Copper block.
   */
  spawnElectricSparks(pos: Vec3, count = 16): void {
    const spawnCount = Math.min(count, 28);
    const palette = [0xffffff, 0x9cf4ff, 0x38c8ff];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = pos[0] + 0.25 + Math.random() * 0.5;
      p.py = pos[1] + 0.2 + Math.random() * 0.75;
      p.pz = pos[2] + 0.25 + Math.random() * 0.5;

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.5 + Math.random() * 3.2;
      p.vx = Math.cos(angle) * speed;
      p.vy = 1.4 + Math.random() * 3.4;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 16;
      p.vry = (Math.random() - 0.5) * 16;

      p.age = 0;
      p.life = 0.24 + Math.random() * 0.28;
      p.baseScale = 0.38 + Math.random() * 0.36;
      p.gravityScale = 0.28;
      p.drag = 3.6;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 4: Emits shimmering pale-lilac and quartz-white crystal resonance motes
   * rising softly around Amethyst geodes, growing buds, or mined clusters.
   */
  spawnAmethystSparkles(pos: Vec3, count = 10): void {
    const spawnCount = Math.min(Math.max(1, count), 24);
    const isBlockCoord = Number.isInteger(pos[0]) && Number.isInteger(pos[1]) && Number.isInteger(pos[2]);
    const cx = isBlockCoord ? pos[0] + 0.5 : pos[0];
    const cy = isBlockCoord ? pos[1] + 0.5 : pos[1];
    const cz = isBlockCoord ? pos[2] + 0.5 : pos[2];
    const palette = [0xffffff, 0xf2d9ff, 0xd496ff, 0xb26cf0];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = cx + (Math.random() - 0.5) * 0.85;
      p.py = cy + (Math.random() - 0.5) * 0.75;
      p.pz = cz + (Math.random() - 0.5) * 0.85;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.2 + Math.random() * 0.55;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.45 + Math.random() * 0.75;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 10;
      p.vry = (Math.random() - 0.5) * 10;

      p.age = 0;
      p.life = 0.55 + Math.random() * 0.42;
      p.baseScale = 0.3 + Math.random() * 0.26;
      p.gravityScale = -0.05;
      p.drag = 2.4;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 4: Emits warm golden bioluminescent glow-berry spores drifting gently
   * around hanging Cave Vines or freshly harvested Glow Berries.
   */
  spawnBerrySpores(pos: Vec3, count = 10): void {
    const spawnCount = Math.min(Math.max(1, count), 24);
    const isBlockCoord = Number.isInteger(pos[0]) && Number.isInteger(pos[1]) && Number.isInteger(pos[2]);
    const cx = isBlockCoord ? pos[0] + 0.5 : pos[0];
    const cy = isBlockCoord ? pos[1] + 0.5 : pos[1];
    const cz = isBlockCoord ? pos[2] + 0.5 : pos[2];
    const palette = [0xfff6b8, 0xffd854, 0xf5a623, 0xd2eb70];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = cx + (Math.random() - 0.5) * 0.8;
      p.py = cy + (Math.random() - 0.5) * 0.8;
      p.pz = cz + (Math.random() - 0.5) * 0.8;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.14 + Math.random() * 0.38;
      p.vx = Math.cos(angle) * speed;
      p.vy = -0.18 + Math.random() * 0.52;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 3.5;
      p.vry = (Math.random() - 0.5) * 3.5;

      p.age = 0;
      p.life = 0.85 + Math.random() * 0.65;
      p.baseScale = 0.28 + Math.random() * 0.22;
      p.gravityScale = -0.015;
      p.drag = 1.9;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Phase 4: Emits soft flickering golden-amber candle flames and delicate rising
   * smoke wisps atop 1–4 clustered Candles.
   */
  spawnCandleFlame(pos: Vec3, count = 1): void {
    const flameCount = Math.min(Math.max(1, count), 8);
    const isBlockCoord = Number.isInteger(pos[0]) && Number.isInteger(pos[1]) && Number.isInteger(pos[2]);
    const baseX = isBlockCoord ? pos[0] + 0.5 : pos[0];
    const baseY = isBlockCoord ? pos[1] + 0.48 : pos[1];
    const baseZ = isBlockCoord ? pos[2] + 0.5 : pos[2];

    // Cluster wick offsets matching 1–4 candle placements inside a single voxel
    const layouts: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
      [[0, 0.04, 0]],
      [[-0.14, 0.04, -0.04], [0.14, -0.02, 0.06]],
      [[-0.14, 0.04, -0.1], [0.14, -0.02, -0.04], [0.0, -0.06, 0.14]],
      [[-0.14, 0.05, -0.12], [0.14, -0.01, -0.1], [-0.12, -0.05, 0.14], [0.13, 0.01, 0.13]],
    ];
    const wickOffsets = layouts[Math.min(4, flameCount) - 1];
    const flamePalette = [0xfff8c8, 0xffca42, 0xff8e24];
    const smokePalette = [0x524e58, 0x726d7a, 0x948f9c];

    let spawned = 0;
    for (let i = 0; i < flameCount; i++) {
      const [ox, oy, oz] = wickOffsets[i % wickOffsets.length];

      // 1. Warm flickering amber flame core mote
      const fp = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      fp.active = true;
      fp.px = baseX + ox + (Math.random() - 0.5) * 0.03;
      fp.py = baseY + oy + Math.random() * 0.04;
      fp.pz = baseZ + oz + (Math.random() - 0.5) * 0.03;
      fp.vx = (Math.random() - 0.5) * 0.08;
      fp.vy = 0.24 + Math.random() * 0.24;
      fp.vz = (Math.random() - 0.5) * 0.08;
      fp.rx = Math.random() * Math.PI;
      fp.ry = Math.random() * Math.PI;
      fp.rz = 0;
      fp.vrx = (Math.random() - 0.5) * 4;
      fp.vry = (Math.random() - 0.5) * 5;
      fp.age = 0;
      fp.life = 0.22 + Math.random() * 0.16;
      fp.baseScale = 0.24 + Math.random() * 0.14;
      fp.gravityScale = -0.04;
      fp.drag = 2.4;
      fp.growOverLife = false;
      fp.color.setHex(flamePalette[i % flamePalette.length]);
      spawned++;

      // 2. Delicate rising candle smoke wisp
      if (i === 0 || Math.random() < 0.55) {
        const sp = this.particles[this.particleCursor];
        this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
        sp.active = true;
        sp.px = baseX + ox + (Math.random() - 0.5) * 0.04;
        sp.py = baseY + oy + 0.08;
        sp.pz = baseZ + oz + (Math.random() - 0.5) * 0.04;
        sp.vx = (Math.random() - 0.5) * 0.16;
        sp.vy = 0.48 + Math.random() * 0.32;
        sp.vz = (Math.random() - 0.5) * 0.16;
        sp.rx = Math.random() * Math.PI;
        sp.ry = Math.random() * Math.PI;
        sp.rz = Math.random() * Math.PI;
        sp.vrx = (Math.random() - 0.5) * 2.5;
        sp.vry = (Math.random() - 0.5) * 2.5;
        sp.age = 0;
        sp.life = 0.45 + Math.random() * 0.28;
        sp.baseScale = 0.2 + Math.random() * 0.12;
        sp.gravityScale = -0.07;
        sp.drag = 1.6;
        sp.growOverLife = true;
        sp.color.setHex(smokePalette[i % smokePalette.length]);
        spawned++;
      }
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawned);
  }

  /**
   * Phase 4: Spawns a falling translucent-cyan water droplet detaching from a
   * hanging Pointed Dripstone stalactite tip.
   */
  spawnDripDroplet(pos: Vec3): void {
    const isBlockCoord = Number.isInteger(pos[0]) && Number.isInteger(pos[1]) && Number.isInteger(pos[2]);
    const dx = isBlockCoord ? pos[0] + 0.5 : pos[0];
    const dy = isBlockCoord ? pos[1] + 0.14 : pos[1];
    const dz = isBlockCoord ? pos[2] + 0.5 : pos[2];

    // Primary falling water droplet
    const drop = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    drop.active = true;
    drop.px = dx + (Math.random() - 0.5) * 0.04;
    drop.py = dy;
    drop.pz = dz + (Math.random() - 0.5) * 0.04;
    drop.vx = (Math.random() - 0.5) * 0.05;
    drop.vy = -0.25;
    drop.vz = (Math.random() - 0.5) * 0.05;
    drop.rx = 0;
    drop.ry = Math.random() * Math.PI;
    drop.rz = 0;
    drop.vrx = 0;
    drop.vry = 2.0;
    drop.age = 0;
    drop.life = 0.85 + Math.random() * 0.35;
    drop.baseScale = 0.42;
    drop.gravityScale = 0.62;
    drop.drag = 0.15;
    drop.growOverLife = false;
    drop.color.setHex(0x52c8f5);

    // Subtle specular cyan-white water glint bead trailing the drop
    const glint = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    glint.active = true;
    glint.px = drop.px;
    glint.py = dy + 0.05;
    glint.pz = drop.pz;
    glint.vx = drop.vx;
    glint.vy = -0.12;
    glint.vz = drop.vz;
    glint.rx = 0;
    glint.ry = 0;
    glint.rz = 0;
    glint.vrx = 0;
    glint.vry = 0;
    glint.age = 0;
    glint.life = 0.34;
    glint.baseScale = 0.22;
    glint.gravityScale = 0.48;
    glint.drag = 0.2;
    glint.growOverLife = false;
    glint.color.setHex(0xc4f6ff);

    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + 2);
  }

  /**
   * Phase 4: Emits warm coral-pink floating ♥ hearts and playful aqua bubbles
   * when interacting with or releasing an Axolotl.
   */
  spawnAxolotlHearts(pos: Vec3, count = 6): void {
    const isBlockCoord = Number.isInteger(pos[0]) && Number.isInteger(pos[1]) && Number.isInteger(pos[2]);
    const cx = isBlockCoord ? pos[0] + 0.5 : pos[0];
    const cy = isBlockCoord ? pos[1] + 0.55 : pos[1] + 0.35;
    const cz = isBlockCoord ? pos[2] + 0.5 : pos[2];

    // 1. Spawn 1–3 crisp floating coral-pink heart sprites from the pooled sprite ring
    const heartCount = Math.min(3, Math.max(1, Math.ceil(count / 3)));
    for (let h = 0; h < heartCount; h++) {
      const slot = this.heartPool[this.heartCursor];
      this.heartCursor = (this.heartCursor + 1) % MAX_HEART_SPRITES;

      const wasActive = slot.active;
      slot.active = true;
      slot.baseX = cx + (Math.random() - 0.5) * 0.45;
      slot.baseY = cy + 0.1 + h * 0.12;
      slot.baseZ = cz + (Math.random() - 0.5) * 0.45;
      slot.age = 0;
      slot.life = 0.9 + Math.random() * 0.25;
      slot.phase = Math.random() * Math.PI * 2;

      slot.material.color.setHex(h % 2 === 0 ? 0xffffff : 0xffd6e6);
      slot.material.opacity = 1.0;
      slot.sprite.position.set(slot.baseX, slot.baseY, slot.baseZ);
      slot.sprite.scale.set(0.36, 0.36, 1);
      slot.sprite.visible = true;

      if (!wasActive) {
        this.activeHeartCount++;
      }
    }

    // 2. Spawn playful coral-pink & crystal-aqua buoyant water bubbles
    const bubbleCount = Math.min(Math.max(2, count), 18);
    const palette = [0xff82aa, 0xffbad0, 0x6aece0, 0xbcfef6];
    for (let i = 0; i < bubbleCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.px = cx + (Math.random() - 0.5) * 0.65;
      p.py = cy + (Math.random() - 0.5) * 0.35;
      p.pz = cz + (Math.random() - 0.5) * 0.65;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.25 + Math.random() * 0.65;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.65 + Math.random() * 0.75;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 5;
      p.vry = (Math.random() - 0.5) * 5;

      p.age = 0;
      p.life = 0.6 + Math.random() * 0.45;
      p.baseScale = 0.3 + Math.random() * 0.24;
      p.gravityScale = -0.06;
      p.drag = 2.2;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + bubbleCount);
  }

  /**
   * Emits delicate swirling colored status-effect motes around `(x, y, z)` (Bug #7 Buffs),
   * sized and placed outside the first-person eye near-plane so vision is never obstructed.
   */
  spawnStatusParticles(
    x: number,
    y: number,
    z: number,
    hexColor: number,
    count = 4,
  ): void {
    const spawnCount = Math.min(Math.max(1, count), 12);
    const baseColor = this.scratchColor.setHex(hexColor);
    const camPos = this.skyGroup.position;

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const rad = 0.58 + Math.random() * 0.28; // 0.58..0.86m ring outside camera near-plane
      let px = x + Math.cos(angle) * rad;
      // Game.ts passes y = posY + 1.0 (or posY); keep motes in waist/chest band well below eye height
      let py = y - 0.55 + Math.random() * 0.65;
      let pz = z + Math.sin(angle) * rad;

      // Extra safety against 1st-person eye occlusion if camera sits close to spawn height
      const dxCam = px - camPos.x;
      const dyCam = py - camPos.y;
      const dzCam = pz - camPos.z;
      if (dxCam * dxCam + dyCam * dyCam + dzCam * dzCam < 0.36) {
        py = Math.min(py, camPos.y - 0.55);
      }

      p.active = true;
      p.px = px;
      p.py = py;
      p.pz = pz;

      p.vx = -Math.sin(angle) * (0.24 + Math.random() * 0.22);
      p.vy = 0.26 + Math.random() * 0.28;
      p.vz = Math.cos(angle) * (0.24 + Math.random() * 0.22);

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 4;
      p.vry = (Math.random() - 0.5) * 5;

      p.age = 0;
      p.life = 0.45 + Math.random() * 0.28;
      p.baseScale = 0.08 + Math.random() * 0.04;
      p.gravityScale = -0.03;
      p.drag = 2.4;
      p.growOverLife = false;

      const shade = 0.85 + Math.random() * 0.3;
      p.color.setRGB(
        Math.min(1, baseColor.r * shade),
        Math.min(1, baseColor.g * shade),
        Math.min(1, baseColor.b * shade),
      );
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Emits crisp miniature food-eating crumbs around `(x, y, z)` (Bug #2 Survival Eating),
   * launched lower and forward/downward away from the camera near-plane.
   */
  spawnFoodCrumbs(
    x: number,
    y: number,
    z: number,
    hexColor: number,
    count = 6,
  ): void {
    const spawnCount = Math.min(Math.max(1, count), 16);
    const baseColor = this.scratchColor.setHex(hexColor);
    const camPos = this.skyGroup.position;

    // Horizontal forward vector away from camera so crumbs never fly backward into near-plane
    let fwdX = x - camPos.x;
    let fwdZ = z - camPos.z;
    const fwdLen = Math.hypot(fwdX, fwdZ);
    if (fwdLen > 1e-4) {
      fwdX /= fwdLen;
      fwdZ /= fwdLen;
    } else {
      fwdX = 0;
      fwdZ = -1;
    }
    const rightX = -fwdZ;
    const rightZ = fwdX;

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const lateral = (Math.random() - 0.5) * 0.16;
      p.active = true;
      p.px = x + fwdX * 0.14 + rightX * lateral;
      p.py = y - 0.18 + (Math.random() - 0.5) * 0.06;
      p.pz = z + fwdZ * 0.14 + rightZ * lateral;

      const fwdSpeed = 0.65 + Math.random() * 0.65;
      const sideSpeed = (Math.random() - 0.5) * 0.95;
      p.vx = fwdX * fwdSpeed + rightX * sideSpeed;
      p.vy = 0.12 + Math.random() * 0.42;
      p.vz = fwdZ * fwdSpeed + rightZ * sideSpeed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 14;
      p.vry = (Math.random() - 0.5) * 14;

      p.age = 0;
      p.life = 0.24 + Math.random() * 0.16;
      p.baseScale = 0.07 + Math.random() * 0.04;
      p.gravityScale = 1.15;
      p.drag = 1.8;
      p.growOverLife = false;

      const shade = 0.78 + Math.random() * 0.35;
      p.color.setRGB(
        Math.min(1, baseColor.r * shade),
        Math.min(1, baseColor.g * shade),
        Math.min(1, baseColor.b * shade),
      );
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Emits a dramatic radial explosion shockwave of fire embers & billowing smoke plumes
   * centered at `(x, y, z)` scaled to `radius` (TNT & blast effects).
   */
  spawnExplosion(x: number, y: number, z: number, radius = 4): void {
    const r = Math.max(1, Math.min(10, radius));
    const total = Math.min(60, Math.max(24, Math.round(r * 12)));
    const firePalette = [0xfff6c4, 0xffbd38, 0xff6e1a];
    const smokePalette = [0xebe9e6, 0x9c9895, 0x454248];

    for (let i = 0; i < total; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const isFire = i < total * 0.35;
      // Uniform spherical burst direction
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
      const dx = sinPhi * Math.cos(theta);
      const dy = u;
      const dz = sinPhi * Math.sin(theta);

      const startDist = (0.15 + Math.random() * 0.55) * r * (isFire ? 0.45 : 0.75);
      const speed = (isFire ? 3.2 : 2.1) + Math.random() * (r * 0.95);

      p.active = true;
      p.px = x + dx * startDist;
      p.py = y + dy * startDist;
      p.pz = z + dz * startDist;

      p.vx = dx * speed;
      p.vy = dy * speed + (isFire ? 1.2 : 1.6);
      p.vz = dz * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * (isFire ? 10 : 4);
      p.vry = (Math.random() - 0.5) * (isFire ? 10 : 4);

      p.age = 0;
      p.life = isFire ? 0.28 + Math.random() * 0.25 : 0.65 + Math.random() * 0.55;
      p.baseScale = isFire
        ? 0.9 + Math.random() * 0.65
        : 1.25 + Math.random() * (0.45 + r * 0.14);
      p.gravityScale = isFire ? 0.15 : -0.14;
      p.drag = isFire ? 3.2 : 2.1;
      p.growOverLife = !isFire;
      p.color.setHex(
        isFire ? firePalette[i % firePalette.length] : smokePalette[i % smokePalette.length],
      );
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + total);
  }

  /**
   * Emits buoyant rising smoke wisps at `(x, y, z)` (campfires, lit furnaces, primed TNT fuses, fire).
   */
  spawnSmoke(x: number, y: number, z: number, count = 6): void {
    const spawnCount = Math.min(Math.max(1, count), 20);
    const palette = [0x3d3b42, 0x625f69, 0x8a8692];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.12 + Math.random() * 0.28;
      p.active = true;
      p.px = x + (Math.random() - 0.5) * 0.32;
      p.py = y + Math.random() * 0.2;
      p.pz = z + (Math.random() - 0.5) * 0.32;

      p.vx = Math.cos(angle) * speed;
      p.vy = 0.72 + Math.random() * 0.68;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 2.4;
      p.vry = (Math.random() - 0.5) * 2.4;

      p.age = 0;
      p.life = 0.65 + Math.random() * 0.55;
      p.baseScale = 0.55 + Math.random() * 0.45;
      p.gravityScale = -0.11;
      p.drag = 1.6;
      p.growOverLife = true;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Emits softly drifting verdant lush-cave pollen spores around `(x, y, z)` (Spore Blossom).
   */
  spawnSporeParticles(x: number, y: number, z: number, count = 6): void {
    const spawnCount = Math.min(Math.max(1, count), 18);
    const palette = [0x8be870, 0xc2f79c, 0x5ec956, 0xd8ffb8];

    for (let i = 0; i < spawnCount; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.14 + Math.random() * 0.36;
      p.active = true;
      p.px = x + (Math.random() - 0.5) * 1.4;
      p.py = y - Math.random() * 0.6;
      p.pz = z + (Math.random() - 0.5) * 1.4;

      p.vx = Math.cos(angle) * speed;
      p.vy = -0.12 - Math.random() * 0.22;
      p.vz = Math.sin(angle) * speed;

      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 2.2;
      p.vry = (Math.random() - 0.5) * 2.2;

      p.age = 0;
      p.life = 1.15 + Math.random() * 0.85;
      p.baseScale = 0.24 + Math.random() * 0.2;
      p.gravityScale = 0.015;
      p.drag = 1.4;
      p.growOverLife = false;
      p.color.setHex(palette[i % palette.length]);
    }
    this.activeParticleCount = Math.min(MAX_PARTICLES, this.activeParticleCount + spawnCount);
  }

  /**
   * Advances instanced particle physics, piston move interpolations, 3D lightning
   * bolts & sky flash decay, floating note & heart sprites, and keeps the celestial
   * sky centered on the camera.
   */
  update(dt: number, cameraPosition?: THREE.Vector3): void {
    if (cameraPosition) {
      this.skyGroup.position.copy(cameraPosition);
    }

    const clampedDt = Math.min(0.05, Math.max(0, dt));
    const dtMs = clampedDt * 1000;

    // 0. Decay sky lightning flash & animate active 3D branching lightning bolts
    if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - clampedDt * 3.6);
    }
    if (this.lightningBolts.length > 0) {
      for (let i = this.lightningBolts.length - 1; i >= 0; i--) {
        const bolt = this.lightningBolts[i];
        bolt.age += clampedDt;
        if (bolt.age >= bolt.life) {
          this.disposeLightningBolt(bolt);
          this.lightningBolts.splice(i, 1);
          continue;
        }
        const t = bolt.age / bolt.life;
        // Double-peak electric discharge flicker then rapid fade
        const flicker = t < 0.25 ? 1.0 : t < 0.42 ? 0.55 : t < 0.58 ? 0.92 : Math.max(0, 1 - (t - 0.58) / 0.42);
        bolt.coreMat.opacity = flicker;
        bolt.glowMat.opacity = flicker * 0.52;
      }
    }

    // 1. Update active Piston block-move animations
    if (this.activePistonCount > 0) {
      let remaining = 0;
      for (let i = 0; i < MAX_PISTON_ANIMS; i++) {
        const anim = this.pistonPool[i];
        if (!anim.active) continue;

        anim.elapsedMs += dtMs;
        if (anim.elapsedMs >= anim.durationMs) {
          anim.active = false;
          anim.mesh.visible = false;
          continue;
        }

        // Smooth cubic ease-out mechanical glide
        const t = anim.elapsedMs / anim.durationMs;
        const eased = 1 - Math.pow(1 - t, 2.2);
        anim.mesh.position.set(
          anim.fromX + (anim.toX - anim.fromX) * eased,
          anim.fromY + (anim.toY - anim.fromY) * eased,
          anim.fromZ + (anim.toZ - anim.fromZ) * eased,
        );
        remaining++;
      }
      this.activePistonCount = remaining;
    }

    // 2. Update floating Note Block ♪ sprites
    if (this.activeNoteCount > 0) {
      let remainingNotes = 0;
      for (let i = 0; i < MAX_NOTE_SPRITES; i++) {
        const n = this.notePool[i];
        if (!n.active) continue;

        n.age += clampedDt;
        if (n.age >= n.life) {
          n.active = false;
          n.sprite.visible = false;
          continue;
        }

        const t = n.age / n.life;
        const rise = t * 1.15;
        const sway = Math.sin(n.age * 7.5 + n.phase) * 0.08;
        n.sprite.position.set(n.baseX + sway, n.baseY + rise, n.baseZ);
        const popScale = t < 0.15 ? 0.25 + (t / 0.15) * 0.22 : 0.47 - t * 0.12;
        n.sprite.scale.set(popScale, popScale, 1);
        n.material.opacity = t > 0.6 ? Math.max(0, 1 - (t - 0.6) / 0.4) : 1.0;
        remainingNotes++;
      }
      this.activeNoteCount = remainingNotes;
    }

    // 2b. Update Phase 4 floating Axolotl ♥ heart sprites
    if (this.activeHeartCount > 0) {
      let remainingHearts = 0;
      for (let i = 0; i < MAX_HEART_SPRITES; i++) {
        const h = this.heartPool[i];
        if (!h.active) continue;

        h.age += clampedDt;
        if (h.age >= h.life) {
          h.active = false;
          h.sprite.visible = false;
          continue;
        }

        const t = h.age / h.life;
        const rise = t * 0.95;
        const sway = Math.sin(h.age * 6.5 + h.phase) * 0.09;
        h.sprite.position.set(h.baseX + sway, h.baseY + rise, h.baseZ);
        const popScale = t < 0.16 ? 0.2 + (t / 0.16) * 0.24 : 0.44 - t * 0.1;
        h.sprite.scale.set(popScale, popScale, 1);
        h.material.opacity = t > 0.62 ? Math.max(0, 1 - (t - 0.62) / 0.38) : 1.0;
        remainingHearts++;
      }
      this.activeHeartCount = remainingHearts;
    }

    // 3. Update instanced particle burst pool (crumbs, sparks, smoke, wax, scrape, electric arcs, Phase 4 FX)
    if (this.activeParticleCount === 0) {
      return;
    }

    let writeIdx = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += clampedDt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }

      p.vy += PARTICLE_GRAVITY * p.gravityScale * clampedDt;
      const drag = Math.max(0, 1 - clampedDt * p.drag);
      p.vx *= drag;
      p.vz *= drag;

      p.px += p.vx * clampedDt;
      p.py += p.vy * clampedDt;
      p.pz += p.vz * clampedDt;

      p.rx += p.vrx * clampedDt;
      p.ry += p.vry * clampedDt;

      const lifeT = p.age / p.life;
      let scaleMod: number;
      if (p.growOverLife) {
        scaleMod = lifeT < 0.7 ? 0.8 + lifeT * 0.9 : Math.max(0.02, 1.43 * (1 - (lifeT - 0.7) / 0.3));
      } else {
        scaleMod = lifeT > 0.65 ? Math.max(0.02, 1 - (lifeT - 0.65) / 0.35) : 1;
      }
      const s = p.baseScale * scaleMod;

      this.dummy.position.set(p.px, p.py, p.pz);
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();

      this.particleMesh.setMatrixAt(writeIdx, this.dummy.matrix);
      this.particleMesh.setColorAt(writeIdx, p.color);
      writeIdx++;
    }

    this.activeParticleCount = writeIdx;
    this.particleMesh.count = writeIdx;
    this.particleMesh.visible = writeIdx > 0;

    if (writeIdx > 0) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  /** Releases all geometries, materials, lightning bolts, cached piston textures, and procedural textures. */
  dispose(): void {
    this.scene.remove(this.skyGroup);
    this.scene.remove(this.targetOutline);
    this.scene.remove(this.crackMesh);
    this.scene.remove(this.particleMesh);

    for (const bolt of this.lightningBolts) {
      this.disposeLightningBolt(bolt);
    }
    this.lightningBolts.length = 0;

    for (const slot of this.pistonPool) {
      this.scene.remove(slot.mesh);
    }
    for (const slot of this.notePool) {
      this.scene.remove(slot.sprite);
      slot.material.dispose();
    }
    for (const slot of this.heartPool) {
      this.scene.remove(slot.sprite);
      slot.material.dispose();
    }

    this.celestialGeo.dispose();
    this.sunMat.dispose();
    this.moonMat.dispose();

    this.targetGeo.dispose();
    this.targetMat.dispose();

    this.crackGeo.dispose();
    this.crackMat.dispose();
    for (const tex of this.crackTextures) {
      tex.dispose();
    }

    this.particleGeo.dispose();
    this.particleMat.dispose();

    this.pistonBoxGeo.dispose();
    this.pistonFallbackMat.dispose();
    for (const matOrArr of this.pistonMatCache.values()) {
      if (Array.isArray(matOrArr)) {
        for (const m of matOrArr) m.dispose();
      } else {
        matOrArr.dispose();
      }
    }
    this.pistonMatCache.clear();
    for (const tex of this.pistonTexCache.values()) {
      tex.dispose();
    }
    this.pistonTexCache.clear();

    this.noteTexture.dispose();
    this.heartTexture.dispose();
  }
}
