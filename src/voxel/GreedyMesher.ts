/**
 * 3-Pass SubChunk Greedy Mesher + Phase 2 Redstone & Custom Geometry Builder for WebCraft.
 *
 * Operates on a single 16×16×16 `SubChunk` (emitting vertices in SubChunk-local
 * coordinates `0..16` for tight frustum culling and float precision), returning
 * a Transferable-ready `SubChunkMeshPayload` with 3 passes:
 *
 * 1. **Opaque Pass (`opaque`) — 6-Face Greedy Meshing**:
 *    - Pre-caches an 18×18×18 padded neighborhood (`blocks18`, `light18`) so every
 *      face-cull, AO corner, and smooth-light lookup hits L1 cache with zero Map lookups.
 *    - Supports both static opaque cubes and directional meta-driven opaque cubes
 *      (`OBSERVER` 6-dir front eye / pulsing back emitter, `CHEST` 4-dir front panel).
 *    - Computes 4-corner voxel Ambient Occlusion (`0..3` -> `0.42, 0.65, 0.84, 1.0`),
 *      4-corner averaged smooth sky & block lighting (`0..15`), maximal `W × H` greedy
 *      quad merging with tiled UVs `(0..W, 0..H)`, and **AO diagonal quad flip**.
 *
 * 2. **Custom Pass (`custom`) — Cutout, Non-Cube & Redstone Component Geometry**:
 *    - Phase 1: `TORCH` (upright & wall-tilted), `OAK_LEAVES`, `GLASS`.
 *    - Phase 2 Redstone: `REDSTONE_DUST` (signal-tinted 0..15 via `aColor` + N/E/S/W
 *      side/up climbing traces), `REDSTONE_TORCH` (lit/unlit floor & wall), `LEVER`
 *      (6-mount base + ON/OFF angled handle), `STONE_BUTTON`/`OAK_BUTTON` (6-mount
 *      pressed/unpressed), `PRESSURE_PLATE` (up/pressed), `REPEATER` (4-dir base,
 *      4-delay movable pin, lit/unlit, side-lock crossbar), `COMPARATOR` (4-dir base,
 *      compare/subtract pins), `PISTON`/`STICKY_PISTON` (6-dir retracted cube & extended
 *      0.75 recessed base), `PISTON_HEAD` (6-dir T-plate + shaft rod), `IRON_DOOR` /
 *      `OAK_DOOR` (4-dir hinged upper/lower leaves, open/closed), `IRON_TRAPDOOR`
 *      (bottom/top hatch, open/closed), `HOPPER` (hollow rim basin + middle funnel +
 *      5-dir output spout).
 *    - Phase 3 Copper: `slab` (bottom/top/double Cut Copper Slabs), `stair` (8-mode
 *      disjoint Cut Copper Stairs), `rod` (6-dir Twin-Coil Brass Lightning Rod).
 *    - Phase 4 Caves & Cliffs: `crystal` (6-dir multi-spire 3D hexagonal Amethyst Buds &
 *      Clusters), `vine` (double-sided crossed hanging Cave Vines with golden Glow Berries),
 *      `dripstone` (up/down tapered hexagonal stalactite/stalagmite columns across all 5
 *      thickness modes), `candle` (1–4 non-overlapping artisanal wax cylinders + glowing flames).
 *
 * 3. **Translucent Pass (`translucent`) — Water & Slime Block**:
 *    - `WATER`: lowered `0.875` top surface when non-water is above, culled against
 *      adjacent water/opaque cubes, greedy-merged flat top surfaces.
 *    - `SLIME_BLOCK`: translucent outer emerald shell (culled against adjacent slime
 *      & opaque cubes) + suspended inner gel core.
 *
 * Vertex attribute contract (matching `src/renderer/VoxelMaterial.ts`):
 * - `positions`: Float32Array (3 floats/vert: x, y, z)
 * - `uvs`:       Float32Array (2 floats/vert: u in 0..W, v in 0..H; v=0 bottom, v=H top)
 * - `normals`:   Int8Array (4 components, normalized `normal`: xyz * 127, w = 0)
 * - `surface`:   Uint8Array (4 components, normalized `aSurface`: layer, sky, block, ao)
 * - `colors`:    Uint8Array (4 components, normalized `aColor`: RGB * 100, w = 0)
 * - `indices`:   Uint16Array when max index < 65535, otherwise Uint32Array
 */

import type { MeshBufferData, SubChunkMeshPayload } from '../core/types';
import {
  BlockDef,
  BlockId,
  getBlockDef,
  getBlockFaceTexture,
  getBlockLightEmission,
  TextureId,
} from './BlockRegistry';
import { Chunk, SUBCHUNK_COUNT } from './Chunk';
import { registerExtraBlockShapes } from './ExtraBlockShapes';
import {
  AO_CURVE,
  FACES,
  MeshBuilder,
  createEmptyMeshBufferData,
  type FaceConfig,
} from './mesh/MeshBuffer';
import type {
  CustomBlockContext,
  CustomShapeBuilder,
  DirectionalOpaqueFaceResolver,
  DirectionalOpaqueFaceResult,
  TranslucentBlockBuilder,
  TranslucentBlockContext,
  WorldMeshAccessor,
} from './mesh/MeshContracts';
import {
  FACE_TO_DIR6,
  OPPOSITE_DIR,
  fastIsOpaque,
  getCustomBlockBuilder,
  getCustomShapeBuilder,
  getTranslucentBlockBuilder,
  LUT_SIZE,
  registerCustomBlockBuilder,
  registerCustomShape,
  registerDirectionalOpaqueBlock,
  registerTranslucentBlock,
  resetBlockLuts,
  ensureBlockLuts as ensureRegistryLuts,
} from './mesh/MeshRegistry';
import { fillNeighborhoodCache } from './mesh/Neighborhood';
import { buildOpaquePass } from './mesh/OpaqueMesher';
import { buildCustomPass } from './mesh/CustomMesher';
import { buildTranslucentPass } from './mesh/TranslucentMesher';

export {
  AO_CURVE,
  FACES,
  MeshBuilder,
  createEmptyMeshBufferData,
  FACE_TO_DIR6,
  OPPOSITE_DIR,
  fastIsOpaque,
  LUT_SIZE,
  registerCustomBlockBuilder,
  registerCustomShape,
  registerDirectionalOpaqueBlock,
  registerTranslucentBlock,
  resetBlockLuts,
};
export type { FaceConfig };
export type {
  CustomBlockContext,
  CustomShapeBuilder,
  DirectionalOpaqueFaceResolver,
  DirectionalOpaqueFaceResult,
  TranslucentBlockBuilder,
  TranslucentBlockContext,
  WorldMeshAccessor,
} from './mesh/MeshContracts';

function ensureBlockLuts(): void {
  ensureRegistryLuts(registerExtraBlockShapes);
}

// ===========================================================================
// Oriented Geometry Helpers for Redstone & Custom Blocks
// ===========================================================================

/**
 * Emits a box oriented along 6-dir `dir` (`0=N, 1=E, 2=S, 3=W, 4=U, 5=D`) where
 * `w ∈ [wStart..wEnd]` runs from back (0) to front (1) along `dir`, and
 * `(u, v)` span the perpendicular cross-section.
 */
export function emitOriented6DirBox(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  dir: number,
  wStart: number,
  wEnd: number,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  frontTex: number,
  backTex: number,
  sideTex: number,
  skyNorm: number,
  blkNorm: number,
  aoVal: number,
  u0 = 0,
  v0 = 0,
  u1 = 1,
  v1 = 1,
  r = 1,
  g = 1,
  b = 1,
): void {
  switch (dir) {
    case 0: // North (-Z)
      builder.emitBoxFaces(
        lx + uMin, ly + vMin, lz + (1 - wEnd),
        lx + uMax, ly + vMax, lz + (1 - wStart),
        sideTex, sideTex, sideTex, sideTex, backTex, frontTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 1: // East (+X)
      builder.emitBoxFaces(
        lx + wStart, ly + vMin, lz + uMin,
        lx + wEnd, ly + vMax, lz + uMax,
        frontTex, backTex, sideTex, sideTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 2: // South (+Z)
      builder.emitBoxFaces(
        lx + uMin, ly + vMin, lz + wStart,
        lx + uMax, ly + vMax, lz + wEnd,
        sideTex, sideTex, sideTex, sideTex, frontTex, backTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 3: // West (-X)
      builder.emitBoxFaces(
        lx + (1 - wEnd), ly + vMin, lz + uMin,
        lx + (1 - wStart), ly + vMax, lz + uMax,
        backTex, frontTex, sideTex, sideTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + vMin, r, g, b,
      );
      return;
    case 4: // Up (+Y)
      builder.emitBoxFaces(
        lx + uMin, ly + wStart, lz + vMin,
        lx + uMax, ly + wEnd, lz + vMax,
        sideTex, sideTex, frontTex, backTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + wStart, r, g, b,
      );
      return;
    case 5: // Down (-Y)
    default:
      builder.emitBoxFaces(
        lx + uMin, ly + (1 - wEnd), lz + vMin,
        lx + uMax, ly + (1 - wStart), lz + vMax,
        sideTex, sideTex, backTex, frontTex, sideTex, sideTex,
        skyNorm, blkNorm, aoVal, u0, v0, u1, v1, 0, 0, ly + (1 - wEnd), r, g, b,
      );
      return;
  }
}

/**
 * Emits a horizontally rotated box around the voxel center `(0.5, 0.5)`.
 * Canonical coordinates assume `facing = 0` (North = `-Z` front, `+Z` rear, `-X` west, `+X` east).
 */
export function emitHorizBox(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  facing: number,
  rx0: number,
  y0: number,
  rz0: number,
  rx1: number,
  y1: number,
  rz1: number,
  texTop: number,
  texBottom: number,
  texSide: number,
  skyNorm: number,
  blkNorm: number,
  aoVal: number,
  u0 = 0,
  v0 = 0,
  u1 = 1,
  v1 = 1,
  r = 1,
  g = 1,
  b = 1,
  skipFaceMask = 0,
): void {
  let x0: number, x1: number, z0: number, z1: number;
  switch (facing & 3) {
    case 0: // North (-Z)
      x0 = rx0; x1 = rx1; z0 = rz0; z1 = rz1;
      break;
    case 1: // East (+X)
      x0 = 1 - rz1; x1 = 1 - rz0; z0 = rx0; z1 = rx1;
      break;
    case 2: // South (+Z)
      x0 = 1 - rx1; x1 = 1 - rx0; z0 = 1 - rz1; z1 = 1 - rz0;
      break;
    case 3: // West (-X)
    default:
      x0 = rz0; x1 = rz1; z0 = 1 - rx1; z1 = 1 - rx0;
      break;
  }
  builder.emitBox(
    lx + x0, ly + y0, lz + z0,
    lx + x1, ly + y1, lz + z1,
    texTop, texBottom, texSide,
    skyNorm, blkNorm, aoVal,
    u0, v0, u1, v1,
    0, 0, ly + y0, r, g, b,
    facing & 3,
    skipFaceMask,
  );
}

/** Maps Lever/Button/Torch mount code `0..5` to outward protrusion 6-dir `0..5`. */
export const MOUNT_TO_OUT_DIR = [4, 1, 3, 2, 0, 5] as const;

// ===========================================================================
// Phase 4 1.17 Caves & Cliffs 3D Procedural Geometry Helpers
// ===========================================================================

export type Vec3Tuple = readonly [number, number, number];

/**
 * Right-handed orthonormal basis frame `(origin, U, W, V)` for 6-direction placement
 * (`0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X), 4=Up(+Y), 5=Down(-Y)`).
 *
 * Every frame satisfies `U × W === V` (`det = +1`, pure SO(3) rotation), guaranteeing
 * that any CCW outward-wound 3D mesh authored in canonical `+Y` space `(u, w, v)`
 * remains 100% CCW outward-wound along all 6 orientations with zero winding flips!
 */
export interface Dir6Frame {
  readonly ox: number; readonly oy: number; readonly oz: number;
  readonly ux: number; readonly uy: number; readonly uz: number;
  readonly wx: number; readonly wy: number; readonly wz: number;
  readonly vx: number; readonly vy: number; readonly vz: number;
}

export const DIR6_FRAMES: readonly Dir6Frame[] = [
  // 0: North (-Z) — U=(+1,0,0), W=(0,0,-1), V=(0,+1,0) => U×W = V
  { ox: 0.5, oy: 0.5, oz: 1.0, ux: 1, uy: 0, uz: 0, wx: 0, wy: 0, wz: -1, vx: 0, vy: 1, vz: 0 },
  // 1: East  (+X) — U=(0,0,+1), W=(+1,0,0), V=(0,+1,0) => U×W = V
  { ox: 0.0, oy: 0.5, oz: 0.5, ux: 0, uy: 0, uz: 1, wx: 1, wy: 0, wz: 0, vx: 0, vy: 1, vz: 0 },
  // 2: South (+Z) — U=(-1,0,0), W=(0,0,+1), V=(0,+1,0) => U×W = V
  { ox: 0.5, oy: 0.5, oz: 0.0, ux: -1, uy: 0, uz: 0, wx: 0, wy: 0, wz: 1, vx: 0, vy: 1, vz: 0 },
  // 3: West  (-X) — U=(0,0,-1), W=(-1,0,0), V=(0,+1,0) => U×W = V
  { ox: 1.0, oy: 0.5, oz: 0.5, ux: 0, uy: 0, uz: -1, wx: -1, wy: 0, wz: 0, vx: 0, vy: 1, vz: 0 },
  // 4: Up    (+Y) — U=(+1,0,0), W=(0,+1,0), V=(0,0,+1) => U×W = V
  { ox: 0.5, oy: 0.0, oz: 0.5, ux: 1, uy: 0, uz: 0, wx: 0, wy: 1, wz: 0, vx: 0, vy: 0, vz: 1 },
  // 5: Down  (-Y) — U=(+1,0,0), W=(0,-1,0), V=(0,0,-1) => U×W = V
  { ox: 0.5, oy: 1.0, oz: 0.5, ux: 1, uy: 0, uz: 0, wx: 0, wy: -1, wz: 0, vx: 0, vy: 0, vz: -1 },
];

/**
 * Emits a planar CCW facet quad `(p0, p1, p2, p3)` whose vertex normal is computed
 * directly from the geometric cross product `(p1 - p0) × (p2 - p0)`, guaranteeing
 * unit-length normals, zero NaNs, and exact CCW outward winding (`dot === +1.0`).
 */
export function emitFacetQuad(
  builder: MeshBuilder,
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  p3: Vec3Tuple,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-7) return;
  const nx = cx / len, ny = cy / len, nz = cz / len;

  const base = builder.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushQuadIndices(base, false);
}

/**
 * Emits a CCW facet triangle `(p0, p1, p2)` with exact unit geometric normal
 * `normalize((p1 - p0) × (p2 - p0))`, guaranteeing zero NaNs and exact outward winding.
 */
export function emitFacetTri(
  builder: MeshBuilder,
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-7) return;
  const nx = cx / len, ny = cy / len, nz = cz / len;

  const base = builder.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v1, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, u2, v2, tex, skyNorm, blkNorm, ao, r, g, b);
  builder.pushTriIndices(base, base + 1, base + 2);
}

interface CrystalSpireSpec {
  /** Base offset on mounting face in canonical `(u, v)` coordinates. */
  readonly offU: number;
  readonly offV: number;
  /** Total spire height along outward normal `W`. */
  readonly height: number;
  /** Hexagonal prism base radius. */
  readonly radius: number;
  /** Outward lean slope `(du/dw, dv/dw)` creating organic crystalline splay. */
  readonly tiltU: number;
  readonly tiltV: number;
  /** Angular rotation offset (radians) around spire axis. */
  readonly rot: number;
}

/**
 * Emits one 3D faceted hexagonal Amethyst crystal prism (6-sided base + tapered shaft +
 * pointed 6-facet pyramidal quartz apex) transformed cleanly into any of the 6 block
 * orientations via `DIR6_FRAMES[dir6]`.
 */
function emitCrystalSpire(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  frame: Dir6Frame,
  spire: CrystalSpireSpec,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  tipBlkNorm: number,
  ao: number,
): void {
  const sides = 6;
  const { offU, offV, height, radius, tiltU, tiltV, rot } = spire;
  const hShoulder = height * 0.68;
  const rShoulder = radius * 0.86;

  const toLocal = (u: number, w: number, v: number): Vec3Tuple => [
    lx + frame.ox + u * frame.ux + w * frame.wx + v * frame.vx,
    ly + frame.oy + u * frame.uy + w * frame.wy + v * frame.vy,
    lz + frame.oz + u * frame.uz + w * frame.wz + v * frame.vz,
  ];

  const botPts: Vec3Tuple[] = new Array(sides);
  const midPts: Vec3Tuple[] = new Array(sides);
  for (let k = 0; k < sides; k++) {
    const theta = rot + (k / sides) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    botPts[k] = toLocal(offU + radius * cosT, 0, offV - radius * sinT);
    midPts[k] = toLocal(
      offU + tiltU * hShoulder + rShoulder * cosT,
      hShoulder,
      offV + tiltV * hShoulder - rShoulder * sinT,
    );
  }
  const baseCenter = toLocal(offU, 0, offV);
  const apex = toLocal(offU + tiltU * height, height, offV + tiltV * height);

  // Subtle bright lavender-white pop on prism shafts & crisp quartz glint on pyramidal tips
  const shaftR = 0.96, shaftG = 0.89, shaftB = 1.0;
  const tipR = 1.0, tipG = 0.96, tipB = 1.0;

  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const u0 = (k / sides) * 0.8 + 0.1;
    const u1 = ((k + 1) / sides) * 0.8 + 0.1;

    // 1. Hexagonal prism shaft facet (CCW outward)
    emitFacetQuad(
      builder,
      botPts[k], botPts[kn], midPts[kn], midPts[k],
      u0, 0.05, u1, 0.68,
      tex, skyNorm, blkNorm, ao,
      shaftR, shaftG, shaftB,
    );

    // 2. Pointed pyramidal crystal tip facet (CCW outward, radiant quartz-white highlight)
    emitFacetTri(
      builder,
      midPts[k], midPts[kn], apex,
      u0, 0.68, u1, 0.68, (u0 + u1) * 0.5, 0.98,
      tex, skyNorm, tipBlkNorm, 1.0,
      tipR, tipG, tipB,
    );

    // 3. Base closure cap facing -W (CCW outward when viewed from behind the mounting face)
    emitFacetTri(
      builder,
      baseCenter, botPts[kn], botPts[k],
      0.5, 0.5, 0.65, 0.5, 0.5, 0.65,
      tex, skyNorm, blkNorm, ao * 0.92,
      shaftR, shaftG, shaftB,
    );
  }
}

/**
 * Emits a vertical N-sided tapered prism / cone frustum centered at `(cx, cz)` from
 * `y0` (radius `r0`) to `y1` (radius `r1`), with strictly CCW outward winding on all
 * side quads, conical tips, and optional bottom/top caps.
 *
 * Shared by Phase 4 Karst Pointed Dripstone columns (`sides = 6`) and artisanal
 * Candles + glowing Flame Beads (`sides = 8` / `6`).
 */
export function emitTaperedPrism(
  builder: MeshBuilder,
  cx: number,
  cz: number,
  y0: number,
  r0: number,
  y1: number,
  r1: number,
  sides: number,
  angleOffset: number,
  tex: number,
  vBot: number,
  vTop: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  capBottom: boolean,
  capTop: boolean,
  r = 1,
  g = 1,
  b = 1,
): void {
  if (y1 <= y0 + 1e-6) return;
  const hasBot = r0 > 1e-5;
  const hasTop = r1 > 1e-5;
  if (!hasBot && !hasTop) return;

  const botPts: Vec3Tuple[] = hasBot ? new Array(sides) : [];
  const topPts: Vec3Tuple[] = hasTop ? new Array(sides) : [];
  for (let k = 0; k < sides; k++) {
    const theta = angleOffset + (k / sides) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    if (hasBot) botPts[k] = [cx + r0 * cosT, y0, cz - r0 * sinT];
    if (hasTop) topPts[k] = [cx + r1 * cosT, y1, cz - r1 * sinT];
  }

  const botCenter: Vec3Tuple = [cx, y0, cz];
  const topCenter: Vec3Tuple = [cx, y1, cz];

  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const u0 = k / sides;
    const u1 = (k + 1) / sides;

    if (hasBot && hasTop) {
      // Frustum side facet quad (CCW outward)
      emitFacetQuad(
        builder,
        botPts[k], botPts[kn], topPts[kn], topPts[k],
        u0, vBot, u1, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    } else if (hasBot) {
      // Upward-pointing cone apex at topCenter (CCW outward)
      emitFacetTri(
        builder,
        botPts[k], botPts[kn], topCenter,
        u0, vBot, u1, vBot, (u0 + u1) * 0.5, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    } else {
      // Downward-pointing cone apex at botCenter (CCW outward)
      emitFacetTri(
        builder,
        botCenter, topPts[kn], topPts[k],
        (u0 + u1) * 0.5, vBot, u1, vTop, u0, vTop,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    }

    if (capBottom && hasBot) {
      emitFacetTri(
        builder,
        botCenter, botPts[kn], botPts[k],
        0.5, 0.5, 0.72, 0.5, 0.5, 0.72,
        tex, skyNorm, blkNorm, ao * 0.94, r, g, b,
      );
    }
    if (capTop && hasTop) {
      emitFacetTri(
        builder,
        topCenter, topPts[k], topPts[kn],
        0.5, 0.5, 0.72, 0.5, 0.5, 0.72,
        tex, skyNorm, blkNorm, ao, r, g, b,
      );
    }
  }
}

/**
 * Non-overlapping artisanal 1–4 Candle cluster layouts: `[cx, cz, height]`.
 * Each candle has radius `0.068` (diameter `0.136`), and minimum center spacing is `>= 0.26`.
 */
const CANDLE_CLUSTERS: readonly (readonly (readonly [number, number, number])[])[] = [
  // 1 candle
  [[0.50, 0.50, 0.38]],
  // 2 candles
  [[0.37, 0.52, 0.38], [0.63, 0.46, 0.30]],
  // 3 candles
  [[0.50, 0.34, 0.40], [0.35, 0.62, 0.32], [0.65, 0.60, 0.24]],
  // 4 candles
  [[0.36, 0.36, 0.42], [0.64, 0.38, 0.34], [0.38, 0.64, 0.29], [0.65, 0.63, 0.22]],
];

/**
 * Extensible custom-geometry builder for non-opaque / non-cube blocks in the `custom` pass.
 *
 * Handles:
 * - Phase 1: `torch`, cutout `cube` (`OAK_LEAVES`, `GLASS`)
 * - Phase 2 Redstone: `dust` (`REDSTONE_DUST`), `torch` (`REDSTONE_TORCH`), `lever`,
 *   `button` (`STONE_BUTTON`, `OAK_BUTTON`), `plate` (`PRESSURE_PLATE`), `diode`
 *   (`REPEATER`, `COMPARATOR`), `piston` (`PISTON`, `STICKY_PISTON`), `piston_head`,
 *   `door` (`IRON_DOOR`, `OAK_DOOR`), `trapdoor` (`IRON_TRAPDOOR`), `hopper`
 * - Phase 3 Copper: `slab`, `stair`, `rod`
 * - Phase 4 Caves & Cliffs: `crystal`, `vine`, `dripstone`, `candle`
 * - Extensible Wave 2 shapes via `registerCustomShape(...)` & `registerCustomBlockBuilder(...)`
 */
export function buildCustomBlock(
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
): void {
  const blockOverride = getCustomBlockBuilder(blockId);
  if (blockOverride) {
    blockOverride(ctx, lx, ly, lz, blockId, meta, def);
    return;
  }

  const { builder } = ctx;
  const lightByte = ctx.getLocalLightByte(lx, ly, lz);
  const localSky = ((lightByte >> 4) & 0x0f) / 15;
  const localBlk = (lightByte & 0x0f) / 15;

  switch (def.shape) {
    // -----------------------------------------------------------------------
    // TORCH & REDSTONE_TORCH (upright floor & 4-wall tilted)
    // -----------------------------------------------------------------------
    case 'torch': {
      const isRedstone = blockId === BlockId.REDSTONE_TORCH;
      const lit = !isRedstone || (meta & 0x08) !== 0;
      const mount = meta & 7;

      const tex = isRedstone
        ? (lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF)
        : def.textures.side;
      const shaftBlk = isRedstone
        ? (lit ? Math.max(localBlk, 0.72) : localBlk)
        : Math.max(localBlk, def.lightEmission / 15);
      const capBlk = lit ? 1.0 : localBlk;
      const ao = lit ? 1.0 : 0.92;

      const halfW = 1 / 16; // 2/16 wide stick
      const h = 10 / 16;    // 10/16 tall

      // Mount: 0=floor, 1=wall +X (attached -X), 2=wall -X (attached +X),
      //        3=wall +Z (attached -Z), 4=wall -Z (attached +Z)
      let cx = lx + 0.5;
      let cy = ly;
      let cz = lz + 0.5;
      let tiltX = 0;
      let tiltZ = 0;

      if (mount === 1) {
        cx = lx + 2.2 / 16;
        cy = ly + 3 / 16;
        tiltX = 0.36;
      } else if (mount === 2) {
        cx = lx + 13.8 / 16;
        cy = ly + 3 / 16;
        tiltX = -0.36;
      } else if (mount === 3) {
        cz = lz + 2.2 / 16;
        cy = ly + 3 / 16;
        tiltZ = 0.36;
      } else if (mount === 4) {
        cz = lz + 13.8 / 16;
        cy = ly + 3 / 16;
        tiltZ = -0.36;
      }

      // Main torch shaft sampling center vertical strip (u: 7/16..9/16, v: 0..10/16)
      builder.emitBox(
        cx - halfW, cy, cz - halfW,
        cx + halfW, cy + h, cz + halfW,
        tex, tex, tex,
        localSky, shaftBlk, ao,
        7 / 16, 0, 9 / 16, 10 / 16,
        tiltX, tiltZ, cy,
      );

      // Glowing crystal / flame cap at top (u: 6/16..10/16, v: 10/16..14/16)
      const capW = 1.35 / 16;
      const capY0 = cy + h - 2.2 / 16;
      const capY1 = cy + h + 0.6 / 16;
      builder.emitBox(
        cx - capW, capY0, cz - capW,
        cx + capW, capY1, cz + capW,
        tex, tex, tex,
        localSky, capBlk, ao,
        6 / 16, 10 / 16, 10 / 16, 14 / 16,
        tiltX, tiltZ, cy,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // REDSTONE_DUST (signal-tinted 0..15 floor trace + N/E/S/W side/up arms)
    // -----------------------------------------------------------------------
    case 'dust': {
      const tex = TextureId.REDSTONE_DUST;
      const signal = ctx.getLocalPower(lx, ly, lz) & 0x0f;
      const t = signal / 15;

      // Smooth crimson-to-vermilion signal ramp via per-vertex aColor
      const r = 0.35 + 0.65 * t;
      const g = 0.04 + 0.14 * Math.pow(t, 1.5);
      const b = 0.04 + 0.01 * t;
      // Subtle glow boost so live signals stay luminous in caves
      const blk = Math.max(localBlk, t * 0.72);
      const ao = 0.96 + 0.04 * t;

      const y = ly + 0.02;
      const a0 = 0.38;
      const a1 = 0.62;

      const connN = meta & 3;
      const connE = (meta >> 2) & 3;
      const connS = (meta >> 4) & 3;
      const connW = (meta >> 6) & 3;

      const emitFloorQuad = (x0: number, z0: number, x1: number, z1: number): void => {
        const base = builder.pushVertex(lx + x0, y, lz + z0, 0, 1, 0, x0, z0, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x0, y, lz + z1, 0, 1, 0, x0, z1, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x1, y, lz + z1, 0, 1, 0, x1, z1, tex, localSky, blk, ao, r, g, b);
        builder.pushVertex(lx + x1, y, lz + z0, 0, 1, 0, x1, z0, tex, localSky, blk, ao, r, g, b);
        builder.pushQuadIndices(base, false);
      };

      // Center hub (slightly expanded when isolated dot for readability)
      const isolated = connN === 0 && connE === 0 && connS === 0 && connW === 0;
      if (isolated) {
        emitFloorQuad(0.32, 0.32, 0.68, 0.68);
      } else {
        emitFloorQuad(a0, a0, a1, a1);
      }

      // North (-Z) arm + optional vertical climb strip
      if (connN > 0) {
        emitFloorQuad(a0, 0.0, a1, a0);
        if (connN === 2) {
          const zW = lz + 0.02;
          const base = builder.pushVertex(lx + a0, y, zW, 0, 0, 1, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, y, zW, 0, 0, 1, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, ly + 1.02, zW, 0, 0, 1, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a0, ly + 1.02, zW, 0, 0, 1, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // East (+X) arm + optional vertical climb strip
      if (connE > 0) {
        emitFloorQuad(a1, a0, 1.0, a1);
        if (connE === 2) {
          const xW = lx + 0.98;
          const base = builder.pushVertex(xW, y, lz + a0, -1, 0, 0, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, y, lz + a1, -1, 0, 0, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a1, -1, 0, 0, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a0, -1, 0, 0, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // South (+Z) arm + optional vertical climb strip
      if (connS > 0) {
        emitFloorQuad(a0, a1, a1, 1.0);
        if (connS === 2) {
          const zW = lz + 0.98;
          const base = builder.pushVertex(lx + a0, y, zW, 0, 0, -1, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a0, ly + 1.02, zW, 0, 0, -1, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, ly + 1.02, zW, 0, 0, -1, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(lx + a1, y, zW, 0, 0, -1, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }

      // West (-X) arm + optional vertical climb strip
      if (connW > 0) {
        emitFloorQuad(0.0, a0, a0, a1);
        if (connW === 2) {
          const xW = lx + 0.02;
          const base = builder.pushVertex(xW, y, lz + a0, 1, 0, 0, a1, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a0, 1, 0, 0, a1, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, ly + 1.02, lz + a1, 1, 0, 0, a0, 1, tex, localSky, blk, ao, r, g, b);
          builder.pushVertex(xW, y, lz + a1, 1, 0, 0, a0, 0, tex, localSky, blk, ao, r, g, b);
          builder.pushQuadIndices(base, false);
        }
      }
      return;
    }

    // -----------------------------------------------------------------------
    // LEVER (6-mount base plate + angled ON/OFF handle)
    // -----------------------------------------------------------------------
    case 'lever': {
      const mount = (meta & 7) <= 5 ? (meta & 7) : 0;
      const on = (meta & 0x08) !== 0;
      const outDir = MOUNT_TO_OUT_DIR[mount];
      const baseTex = TextureId.LEVER_BASE;
      const handleTex = TextureId.LEVER_HANDLE;
      const handleBlk = on ? Math.max(localBlk, 0.35) : localBlk;

      // Mount base plate
      emitOriented6DirBox(
        builder, lx, ly, lz, outDir,
        0, 3 / 16, 5 / 16, 11 / 16, 4 / 16, 12 / 16,
        baseTex, baseTex, baseTex,
        localSky, localBlk, 0.94,
      );

      // Angled lever handle (shears keep exact +1 Jacobian determinant / CCW winding)
      const hw = 1.1 / 16;
      const len = 8.5 / 16;
      if (mount === 0) {
        // Floor: pivots at y = ly + 2/16, tilts -Z (OFF) vs +Z (ON)
        const tiltZ = on ? 0.56 : -0.56;
        builder.emitBox(
          lx + 0.5 - hw, ly + 2 / 16, lz + 0.5 - hw,
          lx + 0.5 + hw, ly + 2 / 16 + len, lz + 0.5 + hw,
          handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, tiltZ, ly + 2 / 16,
        );
      } else if (mount === 5) {
        // Ceiling: hangs downward from y = ly + 14/16, tilts +Z vs -Z
        const tiltZ = on ? -0.56 : 0.56;
        builder.emitBox(
          lx + 0.5 - hw, ly + 14 / 16 - len, lz + 0.5 - hw,
          lx + 0.5 + hw, ly + 14 / 16, lz + 0.5 + hw,
          handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, tiltZ, ly + 14 / 16,
        );
      } else if (mount === 1) {
        // Wall +X (attached -X wall): protrudes +X, angled UP when OFF, DOWN when ON
        const slope = on ? -0.55 : 0.55;
        builder.emitBoxFaces(
          lx + 2 / 16, ly + 0.5 - hw, lz + 0.5 - hw,
          lx + 2 / 16 + len, ly + 0.5 + hw, lz + 0.5 + hw,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          slope, lx + 2 / 16, 0, lz + 0.5,
        );
      } else if (mount === 2) {
        // Wall -X (attached +X wall): protrudes -X
        const slope = on ? 0.55 : -0.55;
        builder.emitBoxFaces(
          lx + 14 / 16 - len, ly + 0.5 - hw, lz + 0.5 - hw,
          lx + 14 / 16, ly + 0.5 + hw, lz + 0.5 + hw,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          slope, lx + 14 / 16, 0, lz + 0.5,
        );
      } else if (mount === 3) {
        // Wall +Z (attached -Z wall): protrudes +Z
        const slope = on ? -0.55 : 0.55;
        builder.emitBoxFaces(
          lx + 0.5 - hw, ly + 0.5 - hw, lz + 2 / 16,
          lx + 0.5 + hw, ly + 0.5 + hw, lz + 2 / 16 + len,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          0, lx + 0.5, slope, lz + 2 / 16,
        );
      } else {
        // Wall -Z (attached +Z wall): protrudes -Z
        const slope = on ? 0.55 : -0.55;
        builder.emitBoxFaces(
          lx + 0.5 - hw, ly + 0.5 - hw, lz + 14 / 16 - len,
          lx + 0.5 + hw, ly + 0.5 + hw, lz + 14 / 16,
          handleTex, handleTex, handleTex, handleTex, handleTex, handleTex,
          localSky, handleBlk, 0.98,
          6 / 16, 0, 10 / 16, 1,
          0, 0, ly + 0.5, 1, 1, 1,
          0, lx + 0.5, slope, lz + 14 / 16,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // STONE_BUTTON & OAK_BUTTON (6-mount compact button, thinner when pressed)
    // -----------------------------------------------------------------------
    case 'button': {
      const mount = (meta & 7) <= 5 ? (meta & 7) : 0;
      const pressed = (meta & 0x08) !== 0;
      const outDir = MOUNT_TO_OUT_DIR[mount];
      const depth = pressed ? 1 / 16 : 2.3 / 16;
      const tex = def.textures.side;

      emitOriented6DirBox(
        builder, lx, ly, lz, outDir,
        0, depth, 5 / 16, 11 / 16, 6 / 16, 10 / 16,
        tex, tex, tex,
        localSky, localBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // PRESSURE_PLATE (flat floor plate: 0.06 up, 0.025 pressed)
    // -----------------------------------------------------------------------
    case 'plate': {
      const pressed = (meta & 0x01) !== 0;
      const h = pressed ? 0.025 : 0.06;
      const tex = def.textures.side;

      builder.emitBox(
        lx + 1 / 16, ly, lz + 1 / 16,
        lx + 15 / 16, ly + h, lz + 15 / 16,
        tex, tex, tex,
        localSky, localBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // REPEATER & COMPARATOR (low slab base + oriented indicator crystal pins)
    // -----------------------------------------------------------------------
    case 'diode': {
      const facing = meta & 3;
      const baseTex = TextureId.DIODE_BASE;

      // Circuit slab base (y = 0..0.125)
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, 0, 0, 1, 0.125, 1,
        baseTex, baseTex, baseTex,
        localSky, localBlk, 0.94,
      );

      if (blockId === BlockId.REPEATER) {
        const delay = (meta >> 2) & 3; // 0..3 -> 1..4 Redstone ticks
        const lit = (meta & 0x10) !== 0;
        const locked = (meta & 0x20) !== 0;
        const pinTex = lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const pinBlk = lit ? 1.0 : localBlk;
        const pinHalf = 1.1 / 16;

        // Fixed front crystal pin (towards output edge rz = 0)
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.5 - pinHalf, 0.125, 0.19 - pinHalf,
          0.5 + pinHalf, 0.44, 0.19 + pinHalf,
          pinTex, pinTex, pinTex,
          localSky, pinBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );

        // Movable delay pin positioned at one of 4 notches along the rail (rz = 0.375..0.825)
        const rearZ = 0.375 + delay * 0.15;
        if (locked) {
          // Forged dark-iron/obsidian locking crossbar across the slider rail
          emitHorizBox(
            builder, lx, ly, lz, facing,
            0.12, 0.125, rearZ - 0.06,
            0.88, 0.27, rearZ + 0.06,
            TextureId.DIODE_LOCK, TextureId.DIODE_LOCK, TextureId.DIODE_LOCK,
            localSky, localBlk, 0.9,
          );
        } else {
          emitHorizBox(
            builder, lx, ly, lz, facing,
            0.5 - pinHalf, 0.125, rearZ - pinHalf,
            0.5 + pinHalf, 0.44, rearZ + pinHalf,
            pinTex, pinTex, pinTex,
            localSky, pinBlk, lit ? 1.0 : 0.92,
            6 / 16, 8 / 16, 10 / 16, 14 / 16,
          );
        }
      } else {
        // COMPARATOR: two rear signal pins (lit when output active) + one front mode pin (lit in subtract mode)
        const subtract = (meta & 0x04) !== 0;
        const lit = (meta & 0x10) !== 0;
        const rearTex = lit ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const rearBlk = lit ? 1.0 : localBlk;
        const frontTex = subtract ? TextureId.REDSTONE_TORCH_ON : TextureId.REDSTONE_TORCH_OFF;
        const frontBlk = subtract ? 1.0 : localBlk;
        const pinHalf = 1.1 / 16;

        // Rear-left & rear-right crystal pins
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.27 - pinHalf, 0.125, 0.73 - pinHalf,
          0.27 + pinHalf, 0.42, 0.73 + pinHalf,
          rearTex, rearTex, rearTex,
          localSky, rearBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.73 - pinHalf, 0.125, 0.73 - pinHalf,
          0.73 + pinHalf, 0.42, 0.73 + pinHalf,
          rearTex, rearTex, rearTex,
          localSky, rearBlk, lit ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );

        // Front compare/subtract mode pin (raises & glows bright crimson in subtract mode)
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0.5 - pinHalf, 0.125, 0.21 - pinHalf,
          0.5 + pinHalf, subtract ? 0.47 : 0.34, 0.21 + pinHalf,
          frontTex, frontTex, frontTex,
          localSky, frontBlk, subtract ? 1.0 : 0.92,
          6 / 16, 8 / 16, 10 / 16, 14 / 16,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // PISTON & STICKY_PISTON (6-dir retracted full block OR extended 0.75 base)
    // -----------------------------------------------------------------------
    case 'piston': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const extended = (meta & 0x08) !== 0;
      const isSticky = blockId === BlockId.STICKY_PISTON;

      const frontTex = extended
        ? TextureId.PISTON_INNER
        : isSticky
          ? TextureId.PISTON_TOP_STICKY
          : TextureId.PISTON_TOP;
      const depth = extended ? 0.75 : 1.0;

      // Sample brightest adjacent air light so piston faces don't look overly dark
      let bestSky = localSky;
      let bestBlk = localBlk;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0, depth, 0, 1, 0, 1,
        frontTex, TextureId.PISTON_BOTTOM, TextureId.PISTON_SIDE,
        bestSky, bestBlk, 0.95,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // PISTON_HEAD (6-dir 0.25 pusher plate + connecting center shaft rod)
    // -----------------------------------------------------------------------
    case 'piston_head': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const sticky = (meta & 0x08) !== 0;
      const frontTex = sticky ? TextureId.PISTON_TOP_STICKY : TextureId.PISTON_TOP;

      // Front pusher plate (0.25 thick at the far facing edge)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.75, 1.0, 0, 1, 0, 1,
        frontTex, TextureId.PISTON_TOP, TextureId.PISTON_SIDE,
        localSky, localBlk, 0.96,
      );

      // Center shaft rod extending -0.25 back into the recessed piston base (seamless joint)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        -0.25, 0.75, 6 / 16, 10 / 16, 6 / 16, 10 / 16,
        TextureId.PISTON_SIDE, TextureId.PISTON_SIDE, TextureId.PISTON_SIDE,
        localSky, localBlk, 0.92,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // IRON_DOOR & OAK_DOOR (thin hinged leaf, rotated 90° when open)
    // -----------------------------------------------------------------------
    case 'door': {
      const facing = meta & 3;
      const open = (meta & 0x04) !== 0;
      const isUpper = (meta & 0x08) !== 0;
      const tex = isUpper ? def.textures.top : def.textures.bottom;
      const effFacing = open ? (facing + 1) & 3 : facing;

      emitHorizBox(
        builder, lx, ly, lz, effFacing,
        0, 0, 13 / 16, 1, 1, 1,
        tex, tex, tex,
        localSky, localBlk, 0.96,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // IRON_TRAPDOOR (horizontal bottom/top hatch, flips vertical when open)
    // -----------------------------------------------------------------------
    case 'trapdoor': {
      const facing = meta & 3;
      const open = (meta & 0x04) !== 0;
      const isTop = (meta & 0x08) !== 0;
      const tex = TextureId.IRON_TRAPDOOR;

      if (!open) {
        const y0 = isTop ? 13 / 16 : 0;
        const y1 = isTop ? 1.0 : 3 / 16;
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          tex, tex, tex,
          localSky, localBlk, 0.95,
        );
      } else {
        // Flipped upright against the hinge wall
        emitHorizBox(
          builder, lx, ly, lz, facing,
          0, 0, 13 / 16, 1, 1, 1,
          tex, tex, tex,
          localSky, localBlk, 0.95,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // HOPPER (hollow cast-iron funnel bowl + narrowed belly + directional spout)
    // -----------------------------------------------------------------------
    case 'hopper': {
      const outDir = meta & 7; // 5=Down, 0=N, 1=E, 2=S, 3=W
      const topTex = TextureId.HOPPER_TOP;
      const sideTex = TextureId.HOPPER_SIDE;
      const insideTex = TextureId.HOPPER_INSIDE;

      // 1. Hollow upper basin: 4 rim walls (y = 10/16..1.0, thickness 2/16) + recessed floor
      builder.emitBox(lx, ly + 10 / 16, lz, lx + 1, ly + 1, lz + 2 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx, ly + 10 / 16, lz + 14 / 16, lx + 1, ly + 1, lz + 1, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx, ly + 10 / 16, lz + 2 / 16, lx + 2 / 16, ly + 1, lz + 14 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      builder.emitBox(lx + 14 / 16, ly + 10 / 16, lz + 2 / 16, lx + 1, ly + 1, lz + 14 / 16, topTex, sideTex, sideTex, localSky, localBlk, 0.94);
      // Recessed interior basin floor
      builder.emitBox(
        lx + 2 / 16, ly + 10 / 16, lz + 2 / 16,
        lx + 14 / 16, ly + 11.5 / 16, lz + 14 / 16,
        insideTex, sideTex, sideTex,
        localSky, localBlk, 0.85,
      );

      // 2. Narrowed middle hopper chamber (y = 4/16..10/16)
      builder.emitBox(
        lx + 4 / 16, ly + 4 / 16, lz + 4 / 16,
        lx + 12 / 16, ly + 10 / 16, lz + 12 / 16,
        sideTex, sideTex, sideTex,
        localSky, localBlk, 0.9,
      );

      // 3. Directional output spout (5=Down, 0=N, 1=E, 2=S, 3=W)
      if (outDir === 0) {
        builder.emitBox(lx + 6 / 16, ly + 4 / 16, lz, lx + 10 / 16, ly + 8 / 16, lz + 4 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 1) {
        builder.emitBox(lx + 12 / 16, ly + 4 / 16, lz + 6 / 16, lx + 1, ly + 8 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 2) {
        builder.emitBox(lx + 6 / 16, ly + 4 / 16, lz + 12 / 16, lx + 10 / 16, ly + 8 / 16, lz + 1, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else if (outDir === 3) {
        builder.emitBox(lx, ly + 4 / 16, lz + 6 / 16, lx + 4 / 16, ly + 8 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      } else {
        // Default: pointing Down (outDir === 5)
        builder.emitBox(lx + 6 / 16, ly, lz + 6 / 16, lx + 10 / 16, ly + 4 / 16, lz + 10 / 16, sideTex, sideTex, sideTex, localSky, localBlk, 0.88);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Non-opaque cutout cubes: OAK_LEAVES & GLASS
    // -----------------------------------------------------------------------
    case 'cube': {
      const cullSame = blockId === BlockId.GLASS;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nlx = lx + face.nx;
        const nly = ly + face.ny;
        const nlz = lz + face.nz;
        const nBlock = ctx.getLocalBlock(nlx, nly, nlz);

        if (fastIsOpaque(nBlock) !== 0) continue;
        if (cullSame && nBlock === blockId) continue;

        const tex = getBlockFaceTexture(def, face.faceName);
        const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
        const skyNorm = Math.max(localSky, ((nLight >> 4) & 0x0f) / 15);
        const blkNorm = Math.max(localBlk, (nLight & 0x0f) / 15);
        const ao = blockId === BlockId.OAK_LEAVES ? (nBlock === BlockId.OAK_LEAVES ? 0.82 : 0.96) : 1.0;

        emitUnitFace(builder, lx, ly, lz, face, tex, skyNorm, blkNorm, ao);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Forward-compatible Phase 3 Copper & Caves shapes
    // -----------------------------------------------------------------------
    case 'cross': {
      const tex = def.textures.side;
      const blk = Math.max(localBlk, def.lightEmission / 15);
      const m = 0.15;
      let b = builder.pushVertex(lx + m, ly, lz + m, 0, 1, 0, 0, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly, lz + 1 - m, 0, 1, 0, 1, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly + 1, lz + 1 - m, 0, 1, 0, 1, 1, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly + 1, lz + m, 0, 1, 0, 0, 1, tex, localSky, blk, 0.95);
      builder.pushQuadIndices(b, false);

      b = builder.pushVertex(lx + 1 - m, ly, lz + m, 0, 1, 0, 0, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly, lz + 1 - m, 0, 1, 0, 1, 0, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + m, ly + 1, lz + 1 - m, 0, 1, 0, 1, 1, tex, localSky, blk, 0.95);
      builder.pushVertex(lx + 1 - m, ly + 1, lz + m, 0, 1, 0, 0, 1, tex, localSky, blk, 0.95);
      builder.pushQuadIndices(b, false);
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Cut Copper Slabs: meta & 3 -> 0=bottom, 1=top, 2=double
    // -----------------------------------------------------------------------
    case 'slab': {
      const slabType = meta & 3;
      const y0 = slabType === 1 ? 0.5 : 0.0;
      const y1 = slabType === 0 ? 0.5 : 1.0;

      // Sample brightest open neighbor light so lightFilter=1 slabs match adjacent full Cut Copper
      let bestSky = localSky;
      let bestBlk = Math.max(localBlk, def.lightEmission / 15);
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      // Cull faces flush against fully opaque neighbors to keep large copper roofs/stairs lean
      let skipMask = 0;
      if (fastIsOpaque(ctx.getLocalBlock(lx + 1, ly, lz)) !== 0) skipMask |= 1;
      if (fastIsOpaque(ctx.getLocalBlock(lx - 1, ly, lz)) !== 0) skipMask |= 2;
      if (y1 >= 1.0 && fastIsOpaque(ctx.getLocalBlock(lx, ly + 1, lz)) !== 0) skipMask |= 4;
      if (y0 <= 0.0 && fastIsOpaque(ctx.getLocalBlock(lx, ly - 1, lz)) !== 0) skipMask |= 8;
      if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz + 1)) !== 0) skipMask |= 16;
      if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz - 1)) !== 0) skipMask |= 32;

      if (slabType === 2) {
        // Double slab: complete full-height block with full 0..1 UVs on all faces
        builder.emitBox(
          lx, ly, lz,
          lx + 1, ly + 1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, 0, 1, 1,
          0, 0, ly, 1, 1, 1, -1, skipMask,
        );
      } else {
        // Half slab: emit 4 sides with matching half-height V range [y0..y1] (no vertical squash)
        // and emit top/bottom caps with full 0..1 × 0..1 Art Deco lozenge UVs.
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, y0, 1, y1,
          0, 0, ly + y0, 1, 1, 1, -1, skipMask | 4 | 8,
        );
        builder.emitBox(
          lx, ly + y0, lz,
          lx + 1, ly + y1, lz + 1,
          def.textures.top, def.textures.bottom, def.textures.side,
          bestSky, bestBlk, 0.96,
          0, 0, 1, 1,
          0, 0, ly + y0, 1, 1, 1, -1, skipMask | 1 | 2 | 16 | 32,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Cut Copper Stairs: facing = meta & 3 (ascend dir), upsideDown = meta & 4
    // Composed from 2 strictly disjoint halves (full-height ascending half +
    // half-height step omitting its interior seam face -> zero Z-fighting!).
    // -----------------------------------------------------------------------
    case 'stair': {
      const facing = meta & 3; // 0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X)
      const upsideDown = (meta & 0x04) !== 0;

      let bestSky = localSky;
      let bestBlk = Math.max(localBlk, def.lightEmission / 15);
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      // World face bit for the interior seam on Box B (canonical -Z face rotated by facing)
      // facing 0(N)->-Z(32), 1(E)->+X(1), 2(S)->+Z(16), 3(W)->-X(2)
      const seamSkipBit = facing === 0 ? 32 : facing === 1 ? 1 : facing === 2 ? 16 : 2;

      // Half A: full-height ascending back half (canonical rz in [0.0, 0.5], y in [0.0, 1.0])
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, 0, 0, 1, 1, 0.5,
        def.textures.top, def.textures.bottom, def.textures.side,
        bestSky, bestBlk, 0.96,
        0, 0, 1, 1,
        1, 1, 1, 0,
      );

      // Half B: lower step (upright: y in [0.0, 0.5]) or upper overhang (upsideDown: y in [0.5, 1.0])
      // Omits interior seam face touching Half A so DoubleSide customMaterial has zero Z-fighting!
      const stepY0 = upsideDown ? 0.5 : 0.0;
      const stepY1 = upsideDown ? 1.0 : 0.5;
      emitHorizBox(
        builder, lx, ly, lz, facing,
        0, stepY0, 0.5, 1, stepY1, 1,
        def.textures.top, def.textures.bottom, def.textures.side,
        bestSky, bestBlk, 0.95,
        0, stepY0, 1, stepY1,
        1, 1, 1, seamSkipBit,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 3 Lightning Rod — Original 6-Dir Twin-Coil Brass Induction Spire
    // meta & 7 = 6-dir facing (4=Up floor default); meta & 0x08 = energized (light 12!)
    // -----------------------------------------------------------------------
    case 'rod': {
      const facing = (meta & 7) <= 5 ? (meta & 7) : 4;
      const energized = (meta & 0x08) !== 0;
      const tex = energized ? TextureId.LIGHTNING_ROD_ACTIVE : TextureId.LIGHTNING_ROD_IDLE;
      const blk = energized ? 1.0 : Math.max(localBlk, def.lightEmission / 15);
      const ao = energized ? 1.0 : 0.96;
      const r = energized ? 0.85 : 1.0;
      const g = energized ? 0.98 : 1.0;
      const b = 1.0;

      // 1. Flanged mounting base (w: 0.00..0.14, width 0.42)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.0, 0.14, 0.29, 0.71, 0.29, 0.71,
        tex, tex, tex, localSky, blk, ao,
        0, 0, 1, 0.18, r, g, b,
      );

      // 2. Central tapered spire shaft (w: 0.13..0.79 embedded 0.01 into base/cap -> zero Z-fighting, width 0.18)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.13, 0.79, 0.41, 0.59, 0.41, 0.59,
        tex, tex, tex, localSky, blk, ao,
        0.35, 0.14, 0.65, 0.78, r, g, b,
      );

      // 3. Lower brass induction coil ring (w: 0.34..0.44, width 0.34)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.34, 0.44, 0.33, 0.67, 0.33, 0.67,
        tex, tex, tex, localSky, blk, ao,
        0.15, 0.34, 0.85, 0.46, r, g, b,
      );

      // 4. Upper brass induction coil ring (w: 0.56..0.66, width 0.34)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.56, 0.66, 0.33, 0.67, 0.33, 0.67,
        tex, tex, tex, localSky, blk, ao,
        0.15, 0.56, 0.85, 0.68, r, g, b,
      );

      // 5. Faceted discharge finial cap (w: 0.78..1.00, width 0.30)
      emitOriented6DirBox(
        builder, lx, ly, lz, facing,
        0.78, 1.0, 0.35, 0.65, 0.35, 0.65,
        tex, tex, tex, localSky, blk, ao,
        0.2, 0.78, 0.8, 1.0, r, g, b,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Amethyst Crystals — 6-Dir Multi-Spire 3D Hexagonal Clusters
    // meta & 7 = 6-dir outward growth normal (0=N, 1=E, 2=S, 3=W, 4=Up, 5=Down)
    // -----------------------------------------------------------------------
    case 'crystal': {
      const dir6 = (meta & 7) <= 5 ? (meta & 7) : 4;
      const frame = DIR6_FRAMES[dir6];
      const tex = TextureId.AMETHYST_CRYSTAL;
      const emit = getBlockLightEmission(blockId, meta);
      const blk = Math.max(localBlk, Math.min(0.84, emit / 15 + 0.34));
      const tipBlk = Math.max(localBlk, Math.min(0.96, emit / 15 + 0.52));

      // Proportional multi-spire 3D hexagonal crystal layout per growth stage
      let spires: readonly CrystalSpireSpec[];
      if (blockId === BlockId.SMALL_AMETHYST_BUD) {
        // Small bud (h = 0.26): central spire + 2 compact flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.26, radius: 0.105, tiltU: 0.04, tiltV: -0.02, rot: 0.20 },
          { offU: 0.11, offV: 0.06, height: 0.18, radius: 0.072, tiltU: 0.28, tiltV: 0.16, rot: 0.85 },
          { offU: -0.10, offV: -0.07, height: 0.16, radius: 0.068, tiltU: -0.26, tiltV: -0.20, rot: 1.40 },
        ];
      } else if (blockId === BlockId.MEDIUM_AMETHYST_BUD) {
        // Medium bud (h = 0.44): central spire + 3 angled flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.44, radius: 0.125, tiltU: 0.03, tiltV: -0.03, rot: 0.15 },
          { offU: 0.12, offV: 0.07, height: 0.31, radius: 0.088, tiltU: 0.28, tiltV: 0.15, rot: 0.65 },
          { offU: -0.12, offV: 0.08, height: 0.27, radius: 0.082, tiltU: -0.27, tiltV: 0.20, rot: 1.25 },
          { offU: 0.02, offV: -0.13, height: 0.24, radius: 0.078, tiltU: 0.06, tiltV: -0.30, rot: 0.95 },
        ];
      } else if (blockId === BlockId.LARGE_AMETHYST_BUD) {
        // Large bud (h = 0.64): central spire + 4 prominent flanking shards
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.64, radius: 0.145, tiltU: 0.03, tiltV: -0.02, rot: 0.10 },
          { offU: 0.13, offV: 0.09, height: 0.45, radius: 0.098, tiltU: 0.26, tiltV: 0.18, rot: 0.55 },
          { offU: -0.13, offV: 0.09, height: 0.40, radius: 0.092, tiltU: -0.26, tiltV: 0.19, rot: 1.10 },
          { offU: -0.11, offV: -0.12, height: 0.36, radius: 0.088, tiltU: -0.24, tiltV: -0.25, rot: 0.40 },
          { offU: 0.12, offV: -0.11, height: 0.32, radius: 0.084, tiltU: 0.25, tiltV: -0.24, rot: 0.85 },
        ];
      } else {
        // Full Amethyst Cluster (h = 0.86): grand central hexagonal spire + 4 tall flanking shards + 2 basal spurs
        spires = [
          { offU: 0.00, offV: 0.00, height: 0.86, radius: 0.165, tiltU: 0.03, tiltV: -0.02, rot: 0.12 },
          { offU: 0.13, offV: 0.10, height: 0.60, radius: 0.108, tiltU: 0.25, tiltV: 0.18, rot: 0.50 },
          { offU: -0.13, offV: 0.10, height: 0.54, radius: 0.102, tiltU: -0.25, tiltV: 0.19, rot: 1.05 },
          { offU: -0.12, offV: -0.12, height: 0.48, radius: 0.096, tiltU: -0.24, tiltV: -0.24, rot: 0.35 },
          { offU: 0.12, offV: -0.11, height: 0.42, radius: 0.092, tiltU: 0.24, tiltV: -0.23, rot: 0.80 },
          { offU: 0.00, offV: 0.17, height: 0.28, radius: 0.072, tiltU: 0.04, tiltV: 0.34, rot: 0.25 },
          { offU: -0.17, offV: -0.01, height: 0.24, radius: 0.068, tiltU: -0.34, tiltV: -0.05, rot: 0.70 },
        ];
      }

      for (let i = 0; i < spires.length; i++) {
        emitCrystalSpire(builder, lx, ly, lz, frame, spires[i], tex, localSky, blk, tipBlk, 0.96);
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Cave Vines (Glow Berries) — Double-Sided Crossed Hanging Curtains
    // meta & 1 = berried (CAVE_VINES_LIT, light 14, warm golden highlight)
    // meta & 2 = tip segment
    // -----------------------------------------------------------------------
    case 'vine': {
      const berried = (meta & 1) !== 0;
      const tex = berried ? TextureId.CAVE_VINES_LIT : TextureId.CAVE_VINES;
      const emit = getBlockLightEmission(blockId, meta);
      const blk = Math.max(localBlk, emit / 15);
      const ao = berried ? 1.0 : 0.94;

      // Warm golden highlight when berried, fresh cave-moss tint when unberried
      const r = berried ? 1.0 : 0.92;
      const g = berried ? 0.94 : 0.98;
      const b = berried ? 0.78 : 0.90;

      const m = 0.14;
      const xA = lx + m;
      const xB = lx + 1 - m;
      const zA = lz + m;
      const zB = lz + 1 - m;
      const y0 = ly;
      const y1 = ly + 1;
      const eps = 0.002; // Tiny separation between front & back sheets avoids Z-fighting on DoubleSide

      // Diagonal curtain 1: (xA, zA) -> (xB, zB), normal (-1/√2, 0, +1/√2) and opposite
      emitFacetQuad(
        builder,
        [xA - eps, y0, zA + eps], [xB - eps, y0, zB + eps],
        [xB - eps, y1, zB + eps], [xA - eps, y1, zA + eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      emitFacetQuad(
        builder,
        [xB + eps, y0, zB - eps], [xA + eps, y0, zA - eps],
        [xA + eps, y1, zA - eps], [xB + eps, y1, zB - eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );

      // Diagonal curtain 2: (xB, zA) -> (xA, zB), normal (-1/√2, 0, -1/√2) and opposite
      emitFacetQuad(
        builder,
        [xB - eps, y0, zA - eps], [xA - eps, y0, zB - eps],
        [xA - eps, y1, zB - eps], [xB - eps, y1, zA - eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      emitFacetQuad(
        builder,
        [xA + eps, y0, zB + eps], [xB + eps, y0, zA + eps],
        [xB + eps, y1, zA + eps], [xA + eps, y1, zB + eps],
        0, 0, 1, 1, tex, localSky, blk, ao, r, g, b,
      );
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Pointed Dripstone — Tapered Multi-Tier 3D Stalactites & Stalagmites
    // meta & 1 = direction (0=hanging down stalactite, 1=rising up stalagmite)
    // (meta >> 1) & 7 = thickness (0=tip, 1=frustum, 2=middle, 3=base, 4=tip_merge)
    // -----------------------------------------------------------------------
    case 'dripstone': {
      const isUp = (meta & 1) !== 0;
      const thickness = (meta >> 1) & 7;
      const tex = TextureId.POINTED_DRIPSTONE;
      const cx = lx + 0.5;
      const cz = lz + 0.5;
      const sides = 6;
      const angleOff = Math.PI / 6;

      // Sample brightest adjacent light so karst spikes inside caves catch nearby glow naturally
      let bestSky = localSky;
      let bestBlk = localBlk;
      for (let f = 0; f < 6; f++) {
        const face = FACES[f];
        const nl = ctx.getLocalLightByte(lx + face.nx, ly + face.ny, lz + face.nz);
        const s = ((nl >> 4) & 0x0f) / 15;
        const b = (nl & 0x0f) / 15;
        if (s > bestSky) bestSky = s;
        if (b > bestBlk) bestBlk = b;
      }

      if (thickness === 4) {
        // 4 (tip_merge): pinched hourglass meeting tip (diameter 0.26 -> 0.14 -> 0.26)
        emitTaperedPrism(
          builder, cx, cz, ly + 0.0, 0.13, ly + 0.50, 0.07,
          sides, angleOff, tex, 0.0, 0.5, bestSky, bestBlk, 0.94,
          true, false, 0.98, 0.96, 0.92,
        );
        emitTaperedPrism(
          builder, cx, cz, ly + 0.50, 0.07, ly + 1.0, 0.13,
          sides, angleOff, tex, 0.5, 1.0, bestSky, bestBlk, 0.94,
          false, true, 0.98, 0.96, 0.92,
        );
      } else if (thickness === 0) {
        // 0 (tip): sharp slender 2-tier spire (diameter 0.22 -> 0.13 -> 0.08 + crisp point)
        if (isUp) {
          emitTaperedPrism(
            builder, cx, cz, ly + 0.0, 0.11, ly + 0.54, 0.065,
            sides, angleOff, tex, 0.0, 0.54, bestSky, bestBlk, 0.95,
            true, false, 0.98, 0.96, 0.92,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.54, 0.065, ly + 0.92, 0.04,
            sides, angleOff, tex, 0.54, 0.92, bestSky, bestBlk, 0.97,
            false, false, 1.0, 0.98, 0.95,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.92, 0.04, ly + 1.0, 0.0,
            sides, angleOff, tex, 0.92, 1.0, bestSky, bestBlk, 0.99,
            false, false, 1.0, 0.99, 0.96,
          );
        } else {
          // Hanging stalactite pointing down (anchor at ly + 1.0, sharp point at ly + 0.0)
          emitTaperedPrism(
            builder, cx, cz, ly + 0.46, 0.065, ly + 1.0, 0.11,
            sides, angleOff, tex, 0.46, 1.0, bestSky, bestBlk, 0.95,
            false, true, 0.98, 0.96, 0.92,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.08, 0.04, ly + 0.46, 0.065,
            sides, angleOff, tex, 0.08, 0.46, bestSky, bestBlk, 0.97,
            false, false, 1.0, 0.98, 0.95,
          );
          emitTaperedPrism(
            builder, cx, cz, ly + 0.0, 0.0, ly + 0.08, 0.04,
            sides, angleOff, tex, 0.0, 0.08, bestSky, bestBlk, 0.99,
            false, false, 1.0, 0.99, 0.96,
          );
        }
      } else {
        // Tapered column segments:
        // 1 (frustum): 0.42 -> 0.22 | 2 (middle): 0.60 -> 0.42 | 3 (base): 0.82 -> 0.60
        let rAnchor: number;
        let rFar: number;
        if (thickness === 1) {
          rAnchor = 0.21;
          rFar = 0.11;
        } else if (thickness === 2) {
          rAnchor = 0.30;
          rFar = 0.21;
        } else {
          rAnchor = 0.41;
          rFar = 0.30;
        }
        const rBot = isUp ? rAnchor : rFar;
        const rTop = isUp ? rFar : rAnchor;
        emitTaperedPrism(
          builder, cx, cz, ly + 0.0, rBot, ly + 1.0, rTop,
          sides, angleOff, tex, 0.0, 1.0, bestSky, bestBlk, 0.94,
          true, true, 0.98, 0.95, 0.91,
        );
      }
      return;
    }

    // -----------------------------------------------------------------------
    // Phase 4 Candles — 1–4 Artisanal Wax Cylinders + Glowing Golden Flame Beads
    // meta & 3 = count - 1 (0..3 -> 1..4 candles)
    // meta & 4 = lit flag (emits 3/6/9/12 block light + bright golden flames!)
    // -----------------------------------------------------------------------
    case 'candle': {
      const countIdx = meta & 3;
      const lit = (meta & 4) !== 0;
      const emit = getBlockLightEmission(blockId, meta);
      const waxTex = def.textures.side;
      const waxBlk = lit ? Math.max(localBlk, Math.min(0.92, emit / 15 + 0.14)) : localBlk;
      const waxAo = lit ? 0.98 : 0.94;
      const layout = CANDLE_CLUSTERS[countIdx];

      for (let i = 0; i < layout.length; i++) {
        const [ox, oz, h] = layout[i];
        const cx = lx + ox;
        const cz = lz + oz;

        // 1. Slender 8-sided artisanal dipped wax cylinder (slight upward taper 0.068 -> 0.064)
        emitTaperedPrism(
          builder, cx, cz, ly, 0.068, ly + h, 0.064,
          8, Math.PI / 8, waxTex, 0.0, 0.92, localSky, waxBlk, waxAo,
          true, true, 1.0, 1.0, 1.0,
        );

        // 2. Woven charcoal candle wick rising from center top of wax cylinder
        const wickHalf = 0.011;
        builder.emitBox(
          cx - wickHalf, ly + h - 0.005, cz - wickHalf,
          cx + wickHalf, ly + h + 0.055, cz + wickHalf,
          waxTex, waxTex, waxTex,
          localSky, lit ? 0.85 : localBlk, 0.9,
          0.45, 0.85, 0.55, 0.98,
          0, 0, ly + h,
          0.18, 0.14, 0.12,
        );

        // 3. Glowing golden teardrop flame bead atop the wick when lit (full block light!)
        if (lit) {
          const flameBaseY = ly + h + 0.048;
          const flameMidY = ly + h + 0.080;
          const flameTipY = ly + h + 0.148;
          // Lower flame bulb (0.008 -> 0.032) + upper pointed flame tongue (0.032 -> 0)
          emitTaperedPrism(
            builder, cx, cz, flameBaseY, 0.008, flameMidY, 0.032,
            6, 0, TextureId.CANDLE_WAX, 0.2, 0.6, localSky, 1.0, 1.0,
            true, false, 1.0, 0.92, 0.55,
          );
          emitTaperedPrism(
            builder, cx, cz, flameMidY, 0.032, flameTipY, 0.0,
            6, 0, TextureId.CANDLE_WAX, 0.6, 0.95, localSky, 1.0, 1.0,
            false, false, 1.0, 0.92, 0.55,
          );
        }
      }
      return;
    }

    case 'liquid': {
      emitLiquidBlock(
        builder,
        ctx.getLocalBlock,
        ctx.getLocalLightByte,
        lx,
        ly,
        lz,
        blockId,
        meta,
        def,
        false,
      );
      return;
    }

    default: {
      const registeredShape = getCustomShapeBuilder(def.shape);
      if (registeredShape) {
        registeredShape(ctx, lx, ly, lz, blockId, meta, def);
        return;
      }
      const blk = Math.max(localBlk, getBlockLightEmission(blockId, meta) / 15);
      builder.emitBox(
        lx, ly, lz,
        lx + 1, ly + 1, lz + 1,
        def.textures.top, def.textures.bottom, def.textures.side,
        localSky, blk, 0.95,
      );
      return;
    }
  }
}

/** Emits a single 1×1 unit cube face for custom cutout or translucent cubes (OAK_LEAVES, GLASS, SLIME_BLOCK, ICE, etc.). */
export function emitUnitFace(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  face: FaceConfig,
  tex: number,
  skyNorm: number,
  blkNorm: number,
  ao: number,
  r = 1,
  g = 1,
  b = 1,
): void {
  const d0 = face.dAxis === 0 ? lx : face.dAxis === 1 ? ly : lz;
  const u0 = face.uAxis === 0 ? lx : face.uAxis === 1 ? ly : lz;
  const v0 = face.vAxis === 0 ? lx : face.vAxis === 1 ? ly : lz;
  const planeD = d0 + (face.dir > 0 ? 1 : 0);

  const pos00 = [0, 0, 0];
  pos00[face.dAxis] = planeD; pos00[face.uAxis] = u0;     pos00[face.vAxis] = v0;
  const pos10 = [0, 0, 0];
  pos10[face.dAxis] = planeD; pos10[face.uAxis] = u0 + 1; pos10[face.vAxis] = v0;
  const pos11 = [0, 0, 0];
  pos11[face.dAxis] = planeD; pos11[face.uAxis] = u0 + 1; pos11[face.vAxis] = v0 + 1;
  const pos01 = [0, 0, 0];
  pos01[face.dAxis] = planeD; pos01[face.uAxis] = u0;     pos01[face.vAxis] = v0 + 1;

  const uA = face.flipU ? 1 : 0;
  const uB = face.flipU ? 0 : 1;

  let base: number;
  if (!face.flipWinding) {
    base = builder.pushVertex(pos00[0], pos00[1], pos00[2], face.nx, face.ny, face.nz, uA, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos10[0], pos10[1], pos10[2], face.nx, face.ny, face.nz, uB, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos11[0], pos11[1], pos11[2], face.nx, face.ny, face.nz, uB, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos01[0], pos01[1], pos01[2], face.nx, face.ny, face.nz, uA, 1, tex, skyNorm, blkNorm, ao, r, g, b);
  } else {
    base = builder.pushVertex(pos00[0], pos00[1], pos00[2], face.nx, face.ny, face.nz, uA, 0, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos01[0], pos01[1], pos01[2], face.nx, face.ny, face.nz, uA, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos11[0], pos11[1], pos11[2], face.nx, face.ny, face.nz, uB, 1, tex, skyNorm, blkNorm, ao, r, g, b);
    builder.pushVertex(pos10[0], pos10[1], pos10[2], face.nx, face.ny, face.nz, uB, 0, tex, skyNorm, blkNorm, ao, r, g, b);
  }
  builder.pushQuadIndices(base, false);
}

/**
 * Emits a translucent cube with a suspended inner gel/amber core (used by `SLIME_BLOCK`
 * and reusable directly by Wave 2 `HONEY_BLOCK`).
 */
export function emitTranslucentCoreBlock(
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  tex: number,
  coreR = 0.86,
  coreG = 1.0,
  coreB = 0.86,
  coreInset = 0.2,
): void {
  const { builder } = ctx;
  const selfLight = ctx.getLocalLightByte(lx, ly, lz);
  const selfSky = ((selfLight >> 4) & 0x0f) / 15;
  const selfBlk = (selfLight & 0x0f) / 15;

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const nlx = lx + face.nx;
    const nly = ly + face.ny;
    const nlz = lz + face.nz;
    const nBlock = ctx.getLocalBlock(nlx, nly, nlz);
    if (nBlock === blockId || fastIsOpaque(nBlock) !== 0) continue;

    const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
    const sky = Math.max(selfSky, ((nLight >> 4) & 0x0f) / 15);
    const blk = Math.max(selfBlk, (nLight & 0x0f) / 15);
    emitUnitFace(builder, lx, ly, lz, face, tex, sky, blk, 0.98);
  }

  const maxC = 1 - coreInset;
  builder.emitBox(
    lx + coreInset, ly + coreInset, lz + coreInset,
    lx + maxC, ly + maxC, lz + maxC,
    tex, tex, tex,
    Math.max(selfSky, 0.45), Math.max(selfBlk, 0.15), 1.0,
    coreInset, coreInset, maxC, maxC,
    0, 0, ly + coreInset,
    coreR, coreG, coreB,
  );
}

/**
 * Emits a general translucent unit cube (e.g., `ICE`, `TINTED_GLASS`, stained glass),
 * culling internal faces shared with identical or opaque neighbors.
 */
export function emitTranslucentCube(
  ctx: TranslucentBlockContext,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  def: BlockDef,
  cullSame = true,
): void {
  const { builder } = ctx;
  const selfLight = ctx.getLocalLightByte(lx, ly, lz);
  const selfSky = ((selfLight >> 4) & 0x0f) / 15;
  const selfBlk = Math.max((selfLight & 0x0f) / 15, def.lightEmission / 15);

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const nlx = lx + face.nx;
    const nly = ly + face.ny;
    const nlz = lz + face.nz;
    const nBlock = ctx.getLocalBlock(nlx, nly, nlz);
    if (fastIsOpaque(nBlock) !== 0) continue;
    if (cullSame && nBlock === blockId) continue;

    const nLight = ctx.getLocalLightByte(nlx, nly, nlz);
    const sky = Math.max(selfSky, ((nLight >> 4) & 0x0f) / 15);
    const blk = Math.max(selfBlk, (nLight & 0x0f) / 15);
    const tex = getBlockFaceTexture(def, face.faceName);
    emitUnitFace(builder, lx, ly, lz, face, tex, sky, blk, 0.96);
  }
}

/**
 * Emits a liquid voxel (`WATER` source/flowing/falling or opaque emissive `LAVA`).
 * - `meta === 0`: full source block (`0.875` top surface when uncovered, `1.0` when same liquid is above)
 * - `(meta & 8) !== 0`: falling fluid column (`1.0` full height)
 * - `level = meta & 7` in `1..7`: stepped flowing level (`(8 - level) / 9`)
 * Pass `skipTopFace = true` when the caller greedily merges flat source top surfaces separately.
 */
export function emitLiquidBlock(
  builder: MeshBuilder,
  getLocalBlock: (lx: number, ly: number, lz: number) => number,
  getLocalLightByte: (lx: number, ly: number, lz: number) => number,
  lx: number,
  ly: number,
  lz: number,
  blockId: number,
  meta: number,
  def: BlockDef,
  skipTopFace = false,
): void {
  const topTex = def.textures.top;
  const sideTex = def.textures.side;
  const botTex = def.textures.bottom;

  const aboveId = getLocalBlock(lx, ly + 1, lz);
  const topIsSame = aboveId === blockId;
  const falling = (meta & 8) !== 0;
  const level = meta & 7;
  const fillHeight = topIsSame || falling ? 1.0 : level === 0 ? 0.875 : Math.max(0.125, (8 - level) / 9);
  const yTop = ly + fillHeight;

  const selfLight = getLocalLightByte(lx, ly, lz);
  const sky = ((selfLight >> 4) & 0x0f) / 15;
  const emitNorm = getBlockLightEmission(blockId, meta) / 15;
  const blk = Math.max((selfLight & 0x0f) / 15, emitNorm);

  // Top face (+Y): emitted here unless caller greedy-merges flat source water tops
  if (!skipTopFace && !topIsSame && (fillHeight < 0.999 || fastIsOpaque(aboveId) === 0)) {
    const aboveLight = getLocalLightByte(lx, ly + 1, lz);
    const bestSky = Math.max(sky, ((aboveLight >> 4) & 0x0f) / 15);
    const bestBlk = Math.max(blk, (aboveLight & 0x0f) / 15);
    const b = builder.pushVertex(lx, yTop, lz, 0, 1, 0, 0, 0, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx, yTop, lz + 1, 0, 1, 0, 0, 1, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx + 1, yTop, lz + 1, 0, 1, 0, 1, 1, topTex, bestSky, bestBlk, 1.0);
    builder.pushVertex(lx + 1, yTop, lz, 0, 1, 0, 1, 0, topTex, bestSky, bestBlk, 1.0);
    builder.pushQuadIndices(b, false);
  }

  // Bottom face (-Y): cull against adjacent same liquid or opaque block
  const belowId = getLocalBlock(lx, ly - 1, lz);
  if (belowId !== blockId && fastIsOpaque(belowId) === 0) {
    const b = builder.pushVertex(lx, ly, lz, 0, -1, 0, 0, 0, botTex, sky, blk, 0.92);
    builder.pushVertex(lx + 1, ly, lz, 0, -1, 0, 1, 0, botTex, sky, blk, 0.92);
    builder.pushVertex(lx + 1, ly, lz + 1, 0, -1, 0, 1, 1, botTex, sky, blk, 0.92);
    builder.pushVertex(lx, ly, lz + 1, 0, -1, 0, 0, 1, botTex, sky, blk, 0.92);
    builder.pushQuadIndices(b, false);
  }

  // Side faces (+X, -X, +Z, -Z): culled against adjacent same liquid or opaque blocks
  const hUV = yTop - ly;

  const nPX = getLocalBlock(lx + 1, ly, lz);
  if (nPX !== blockId && fastIsOpaque(nPX) === 0) {
    const b = builder.pushVertex(lx + 1, ly, lz, 1, 0, 0, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz, 1, 0, 0, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz + 1, 1, 0, 0, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz + 1, 1, 0, 0, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nNX = getLocalBlock(lx - 1, ly, lz);
  if (nNX !== blockId && fastIsOpaque(nNX) === 0) {
    const b = builder.pushVertex(lx, ly, lz, -1, 0, 0, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, ly, lz + 1, -1, 0, 0, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz + 1, -1, 0, 0, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz, -1, 0, 0, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nPZ = getLocalBlock(lx, ly, lz + 1);
  if (nPZ !== blockId && fastIsOpaque(nPZ) === 0) {
    const b = builder.pushVertex(lx, ly, lz + 1, 0, 0, 1, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz + 1, 0, 0, 1, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz + 1, 0, 0, 1, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz + 1, 0, 0, 1, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }

  const nNZ = getLocalBlock(lx, ly, lz - 1);
  if (nNZ !== blockId && fastIsOpaque(nNZ) === 0) {
    const b = builder.pushVertex(lx, ly, lz, 0, 0, -1, 1, 0, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx, yTop, lz, 0, 0, -1, 1, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, yTop, lz, 0, 0, -1, 0, hUV, sideTex, sky, blk, 0.95);
    builder.pushVertex(lx + 1, ly, lz, 0, 0, -1, 0, 0, sideTex, sky, blk, 0.95);
    builder.pushQuadIndices(b, false);
  }
}

/**
 * Meshes a single 16×16×16 SubChunk (`sy in 0..7`) into 3 render passes
 * (`opaque`, `custom`, `translucent`).
 */
export function meshSubChunk(
  chunk: Chunk,
  sy: number,
  world: WorldMeshAccessor,
): SubChunkMeshPayload {
  const sub = chunk.subChunks[sy];
  if (sub === null || sub.nonEmptyCount === 0) {
    return {
      cx: chunk.cx,
      cz: chunk.cz,
      sy,
      opaque: createEmptyMeshBufferData(),
      custom: createEmptyMeshBufferData(),
      translucent: createEmptyMeshBufferData(),
    };
  }

  ensureBlockLuts();
  const hasNonOpaqueCube = fillNeighborhoodCache(chunk, sy, world);

  const opaqueBuilder = new MeshBuilder(256);
  buildOpaquePass(opaqueBuilder, sub);

  let customData: MeshBufferData;
  let translucentData: MeshBufferData;
  if (hasNonOpaqueCube) {
    const customBuilder = new MeshBuilder(32);
    const translucentBuilder = new MeshBuilder(32);
    buildCustomPass(chunk, sy, world, customBuilder, buildCustomBlock);
    buildTranslucentPass(chunk, sy, world, translucentBuilder, {
      emitTranslucentCoreBlock,
      emitTranslucentCube,
      emitLiquidBlock,
    });
    customData = customBuilder.build();
    translucentData = translucentBuilder.build();
  } else {
    customData = createEmptyMeshBufferData();
    translucentData = createEmptyMeshBufferData();
  }

  sub.dirtyMesh = false;

  return {
    cx: chunk.cx,
    cz: chunk.cz,
    sy,
    opaque: opaqueBuilder.build(),
    custom: customData,
    translucent: translucentData,
  };
}

/**
 * Meshes all 8 SubChunks of `chunk`, returning an array of 8 `SubChunkMeshPayload`s.
 */
export function meshChunk(
  chunk: Chunk,
  world: WorldMeshAccessor,
): SubChunkMeshPayload[] {
  const payloads: SubChunkMeshPayload[] = new Array(SUBCHUNK_COUNT);
  for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
    payloads[sy] = meshSubChunk(chunk, sy, world);
  }
  return payloads;
}

/**
 * Collects every non-empty underlying ArrayBuffer from a `SubChunkMeshPayload`
 * for zero-copy `postMessage(..., transfer)` out of Web Workers.
 */
export function collectMeshTransferables(payload: SubChunkMeshPayload, out: Transferable[]): void {
  const seen = new Set<ArrayBuffer>();
  for (const entry of out) {
    if (entry instanceof ArrayBuffer) seen.add(entry);
  }
  const add = (view: ArrayBufferView): void => {
    if (view.byteLength === 0) return;
    const buffer = view.buffer as ArrayBuffer;
    if (seen.has(buffer)) return;
    seen.add(buffer);
    out.push(buffer);
  };

  const passes = [payload.opaque, payload.custom, payload.translucent];
  for (const p of passes) {
    add(p.positions);
    add(p.uvs);
    add(p.normals);
    add(p.surface);
    add(p.colors);
    add(p.indices);
  }
}
