import * as THREE from 'three/webgpu';
import {
  BlockId,
  BLOCK_DEFS,
  TEXTURE_COUNT,
  TextureId,
} from '../voxel/BlockRegistry';
import { paintExtraBlockTextures } from './textures/ExtraBlockTextures';
import { drawExtraItemIcon } from './textures/ExtraItemIcons';

/** Procedural texture resolution per tile ("Artisanal Geo-Craft" 32×32 style). */
export const TILE_SIZE = 32;

/** Isometric HUD icon canvas resolution in pixels. */
export const ICON_SIZE = 48;

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

export interface TextureAtlasResult {
  /** GPU 2D Texture Array (32×32×TEXTURE_COUNT, RGBA, sRGB, RepeatWrapping, mipmapped). */
  textureArray: THREE.DataArrayTexture;
  /** Individual 32×32 procedural canvases indexed by TextureId (y=0 is top). */
  tileCanvases: HTMLCanvasElement[];
  /** Individual 48×48 procedural/isometric icon canvases keyed by BlockId (for 3D item entities & held viewmodels). */
  iconCanvases: Map<BlockId, HTMLCanvasElement>;
  /** Crisp 48×48 3D isometric miniature block icon data URLs for HUD hotbar & inventory. */
  iconDataUrls: Map<BlockId, string>;
  /** Representative sRGB hex color per BlockId (used by EffectsRenderer particle bursts). */
  blockColors: Map<BlockId, number>;
  /** Releases GPU texture resources. */
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Deterministic tileable noise & pixel painting helpers
// ---------------------------------------------------------------------------

export function hash2i(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

export function wrapMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

export function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Seamlessly tileable 2D value noise over a [0, period) × [0, period) grid. */
export function tileNoise(x: number, y: number, period: number, seed: number): number {
  const gx = (x / TILE_SIZE) * period;
  const gy = (y / TILE_SIZE) * period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = smoothstep(gx - x0);
  const fy = smoothstep(gy - y0);

  const ix0 = wrapMod(x0, period);
  const iy0 = wrapMod(y0, period);
  const ix1 = wrapMod(x0 + 1, period);
  const iy1 = wrapMod(y0 + 1, period);

  const v00 = hash2i(ix0, iy0, seed);
  const v10 = hash2i(ix1, iy0, seed);
  const v01 = hash2i(ix0, iy1, seed);
  const v11 = hash2i(ix1, iy1, seed);

  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

/** Multi-octave tileable fractal noise in [0, 1]. */
export function tileFbm(x: number, y: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let period = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(x, y, period, seed + i * 97) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

export function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

export function hexRgb(hex: number): RGB {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

export function lerpRgb(a: RGB, b: RGB, t: number): RGB {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return [
    a[0] + (b[0] - a[0]) * c,
    a[1] + (b[1] - a[1]) * c,
    a[2] + (b[2] - a[2]) * c,
  ];
}

export function scaleRgb(c: RGB, f: number): RGB {
  return [c[0] * f, c[1] * f, c[2] * f];
}

/** Lightweight 32×32 RGBA pixel buffer that commits cleanly onto a Canvas2D. */
export class PixelSurface {
  readonly data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);

  set(x: number, y: number, r: number, g: number, b: number, a = 255): void {
    if (x < 0 || x >= TILE_SIZE || y < 0 || y >= TILE_SIZE) return;
    const idx = (y * TILE_SIZE + x) * 4;
    this.data[idx] = clampByte(r);
    this.data[idx + 1] = clampByte(g);
    this.data[idx + 2] = clampByte(b);
    this.data[idx + 3] = clampByte(a);
  }

  setRgb(x: number, y: number, rgb: RGB, a = 255): void {
    this.set(x, y, rgb[0], rgb[1], rgb[2], a);
  }

  setWrap(x: number, y: number, rgb: RGB, a = 255): void {
    this.set(wrapMod(x, TILE_SIZE), wrapMod(y, TILE_SIZE), rgb[0], rgb[1], rgb[2], a);
  }

  get(x: number, y: number): RGBA {
    const wx = wrapMod(x, TILE_SIZE);
    const wy = wrapMod(y, TILE_SIZE);
    const idx = (wy * TILE_SIZE + wx) * 4;
    return [this.data[idx], this.data[idx + 1], this.data[idx + 2], this.data[idx + 3]];
  }

  blend(x: number, y: number, rgb: RGB, alpha: number): void {
    if (x < 0 || x >= TILE_SIZE || y < 0 || y >= TILE_SIZE) return;
    const idx = (y * TILE_SIZE + x) * 4;
    const t = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    this.data[idx] = clampByte(this.data[idx] * (1 - t) + rgb[0] * t);
    this.data[idx + 1] = clampByte(this.data[idx + 1] * (1 - t) + rgb[1] * t);
    this.data[idx + 2] = clampByte(this.data[idx + 2] * (1 - t) + rgb[2] * t);
    this.data[idx + 3] = 255;
  }

  fillFrom(other: PixelSurface): void {
    this.data.set(other.data);
  }

  toCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_SIZE;
    canvas.height = TILE_SIZE;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(TILE_SIZE, TILE_SIZE);
    img.data.set(this.data);
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  computeAverageColor(): number {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (let i = 0; i < this.data.length; i += 4) {
      if (this.data[i + 3] > 64) {
        rSum += this.data[i];
        gSum += this.data[i + 1];
        bSum += this.data[i + 2];
        count++;
      }
    }
    if (count === 0) return 0xffffff;
    const r = clampByte(rSum / count);
    const g = clampByte(gSum / count);
    const b = clampByte(bSum / count);
    return (r << 16) | (g << 8) | b;
  }
}

// ---------------------------------------------------------------------------
// Artisanal Geo-Craft 32×32 Texture Generators (0..19)
// ---------------------------------------------------------------------------

function paintDirt(surf: PixelSurface): void {
  const darkSoil = hexRgb(0x5b3b26);
  const midSoil = hexRgb(0x7c5338);
  const warmSoil = hexRgb(0x916343);
  const pebbleLit = hexRgb(0xa88a70);
  const pebbleDark = hexRgb(0x4b3120);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Gentle horizontal sedimentary soil layers + organic clods
      const strata = Math.sin(((y + tileNoise(x, y, 4, 11) * 3.5) / TILE_SIZE) * Math.PI * 6) * 0.5 + 0.5;
      const clod = tileFbm(x, y, 8, 2, 17);
      const mixT = clod * 0.65 + strata * 0.35;
      let col = mixT < 0.5
        ? lerpRgb(darkSoil, midSoil, mixT * 2)
        : lerpRgb(midSoil, warmSoil, (mixT - 0.5) * 2);

      // Subtle crisp tactile micro-grain
      const micro = (hash2i(x, y, 23) - 0.5) * 14;
      col = [col[0] + micro, col[1] + micro * 0.85, col[2] + micro * 0.7];
      surf.setRgb(x, y, col);
    }
  }

  // Hand-placed rounded clay/quartz pebbles & root flecks
  const pebbles: Array<[number, number, number, boolean]> = [
    [5, 6, 2, true],
    [18, 4, 2, false],
    [26, 12, 2, true],
    [11, 15, 2, false],
    [3, 23, 2, true],
    [22, 21, 2, true],
    [14, 27, 2, false],
    [28, 28, 1, true],
  ];
  for (const [px, py, rad, isLight] of pebbles) {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 <= rad * rad) {
          const base = isLight ? pebbleLit : hexRgb(0x694731);
          const shaded = dy < 0 ? scaleRgb(base, 1.08) : dy > 0 ? scaleRgb(base, 0.84) : base;
          surf.setWrap(px + dx, py + dy, shaded);
        }
      }
    }
    surf.setWrap(px, py + rad, pebbleDark);
  }
}

function paintGrassTop(surf: PixelSurface): void {
  const deepMoss = hexRgb(0x3a7c3a);
  const meadow = hexRgb(0x529e47);
  const sunlit = hexRgb(0x73be59);
  const clover = hexRgb(0x98d66b);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 4, 3, 101);
      // Directional windswept turf weave
      const weave = tileNoise(x + y * 0.6, y - x * 0.3, 8, 109);
      const t = n * 0.65 + weave * 0.35;
      let col = t < 0.5
        ? lerpRgb(deepMoss, meadow, t * 2)
        : lerpRgb(meadow, sunlit, (t - 0.5) * 2);

      // Subtle crisp grass blade stipples
      const blade = hash2i(x, y, 113);
      if (blade > 0.88) {
        col = lerpRgb(col, sunlit, 0.55);
      } else if (blade < 0.1) {
        col = lerpRgb(col, deepMoss, 0.45);
      }
      surf.setRgb(x, y, col);
    }
  }

  // Artisanal diagonal leaf-blade tufts (2-3px strokes) for crisp 32×32 character
  for (let i = 0; i < 24; i++) {
    const bx = Math.floor(hash2i(i, 3, 127) * TILE_SIZE);
    const by = Math.floor(hash2i(i, 7, 131) * TILE_SIZE);
    const bright = i % 3 === 0 ? clover : sunlit;
    surf.setWrap(bx, by, deepMoss);
    surf.setWrap(bx + 1, by - 1, bright);
    if (i % 4 === 0) {
      surf.setWrap(bx + 2, by - 2, clover);
    }
  }
}

function paintGrassSide(surf: PixelSurface, dirtBase: PixelSurface): void {
  surf.fillFrom(dirtBase);

  const rimSun = hexRgb(0x88cf63);
  const grassBright = hexRgb(0x5eb04f);
  const grassMid = hexRgb(0x468e40);
  const grassShadow = hexRgb(0x2f6830);
  const overhangShade = hexRgb(0x3b2416);

  // Compute soft rounded scalloped overhanging turf fringe height per column
  const fringeDepth: number[] = new Array(TILE_SIZE);
  for (let x = 0; x < TILE_SIZE; x++) {
    // Seamless multi-lobe organic scalloped overhang (6..12 px deep)
    const lobeA = Math.sin((x / TILE_SIZE) * Math.PI * 6) * 2.1;
    const lobeB = Math.cos(((x + 4) / TILE_SIZE) * Math.PI * 10) * 1.1;
    const lobeC = (tileNoise(x, 2, 8, 211) - 0.5) * 2.2;
    fringeDepth[x] = Math.max(5, Math.min(13, Math.round(8.2 + lobeA + lobeB + lobeC)));
  }

  for (let x = 0; x < TILE_SIZE; x++) {
    const depth = fringeDepth[x];
    for (let y = 0; y < depth; y++) {
      const vRatio = y / depth;
      const bladeTex = tileNoise(x, y * 1.4, 8, 223);
      let col: RGB;
      if (y === 0) {
        col = lerpRgb(grassBright, rimSun, 0.55 + bladeTex * 0.4);
      } else if (y === 1) {
        col = lerpRgb(grassMid, grassBright, 0.5 + bladeTex * 0.45);
      } else if (y >= depth - 2) {
        // Rounded shaded underside of overhanging turf lobe
        col = lerpRgb(grassShadow, grassMid, y === depth - 1 ? 0.2 : 0.65);
      } else {
        col = lerpRgb(grassMid, grassBright, (1 - vRatio) * 0.55 + bladeTex * 0.35);
      }
      // Subtle vertical blade accent lines
      if ((x + Math.floor(bladeTex * 3)) % 4 === 0 && y > 0 && y < depth - 1) {
        col = scaleRgb(col, 1.07);
      }
      surf.setRgb(x, y, col);
    }

    // Soft cast shadow on dirt directly below overhanging grass lip
    surf.blend(x, depth, overhangShade, 0.52);
    surf.blend(x, depth + 1, overhangShade, 0.24);
  }
}

function paintStone(surf: PixelSurface): void {
  // Original "Artisanal Geo-Craft" layered diagonal mineral strata (limestone-slate)
  const fissure = hexRgb(0x525a63);
  const darkSlate = hexRgb(0x68707a);
  const midSlate = hexRgb(0x808892);
  const lightSlate = hexRgb(0x969ea8);
  const highlight = hexRgb(0xb0b8c2);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 307) - 0.5) * 5.2;
      // Seamless diagonal mineral band phase: (x + 2*y) mod 32 wraps identically in both axes!
      const bandCoord = (x + y * 2 + warp) / TILE_SIZE;
      const bandWave = Math.sin(bandCoord * Math.PI * 6);
      const secondaryWave = Math.sin((bandCoord * 12 + 0.7) * Math.PI);
      const grain = tileFbm(x, y, 8, 2, 313);

      let col: RGB;
      if (bandWave > 0.68) {
        col = lerpRgb(lightSlate, highlight, (bandWave - 0.68) / 0.32 * 0.65);
      } else if (bandWave < -0.78) {
        col = lerpRgb(darkSlate, fissure, (-bandWave - 0.78) / 0.22 * 0.8);
      } else {
        const t = (bandWave + 0.78) / 1.46;
        col = t < 0.5
          ? lerpRgb(darkSlate, midSlate, t * 2)
          : lerpRgb(midSlate, lightSlate, (t - 0.5) * 2);
      }

      // Crisp micro-strata cleavage line & fine mineral speckle
      const cleavage = secondaryWave * 6 + (grain - 0.5) * 14 + (hash2i(x, y, 317) - 0.5) * 6;
      col = [col[0] + cleavage, col[1] + cleavage, col[2] + cleavage * 1.05];
      surf.setRgb(x, y, col);
    }
  }
}

function paintCobblestone(surf: PixelSurface): void {
  // Hand-fitted artisanal quarry cobbles using tileable Voronoi cells with beveled rims
  const mortar = hexRgb(0x41454b);
  const stones: RGB[] = [
    hexRgb(0x7c838c),
    hexRgb(0x8c8a83),
    hexRgb(0x6e757e),
    hexRgb(0x95999e),
    hexRgb(0x787670),
  ];

  const seeds: Array<[number, number, number]> = [
    [4, 4, 0], [15, 3, 1], [26, 5, 2],
    [9, 12, 3], [21, 13, 4], [30, 14, 0],
    [3, 21, 1], [14, 22, 2], [25, 21, 3],
    [8, 29, 4], [19, 29, 0], [29, 28, 1],
  ];

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      let bestD = 9999;
      let secondD = 9999;
      let bestId = 0;
      let bestDx = 0;
      let bestDy = 0;

      for (let i = 0; i < seeds.length; i++) {
        const [sx, sy, colIdx] = seeds[i];
        let dx = x - sx;
        let dy = y - sy;
        if (dx > TILE_SIZE * 0.5) dx -= TILE_SIZE;
        if (dx < -TILE_SIZE * 0.5) dx += TILE_SIZE;
        if (dy > TILE_SIZE * 0.5) dy -= TILE_SIZE;
        if (dy < -TILE_SIZE * 0.5) dy += TILE_SIZE;
        // Slight organic pebble elongation
        const dist = Math.hypot(dx * 0.92, dy * 1.08);
        if (dist < bestD) {
          secondD = bestD;
          bestD = dist;
          bestId = colIdx;
          bestDx = dx;
          bestDy = dy;
        } else if (dist < secondD) {
          secondD = dist;
        }
      }

      const edgeDist = secondD - bestD;
      if (edgeDist < 1.05) {
        // Deep hand-pointed mortar crevice
        const mGrain = (hash2i(x, y, 401) - 0.5) * 10;
        surf.set(x, y, mortar[0] + mGrain, mortar[1] + mGrain, mortar[2] + mGrain);
      } else {
        let col = stones[bestId];
        const grain = (tileFbm(x, y, 8, 2, 409) - 0.5) * 18;
        // Top-left sunlit bevel vs bottom-right recessed bevel
        const bevel = (-bestDx * 0.45 - bestDy * 0.75) * 2.4;
        const rimBoost = edgeDist < 2.2 ? (bestDy < 0 ? 18 : -16) : 0;
        col = [
          col[0] + grain + bevel + rimBoost,
          col[1] + grain + bevel + rimBoost,
          col[2] + grain + bevel + rimBoost,
        ];
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintDeepslate(surf: PixelSurface): void {
  // Deep indigo-slate metamorphic rock with hexagonal/diagonal interlocking slate facets
  const crevice = hexRgb(0x1c1e2a);
  const darkIndigo = hexRgb(0x2b2f3f);
  const midIndigo = hexRgb(0x3a4054);
  const sheen = hexRgb(0x555e78);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Interlocking diagonal slate-tile grid (2 staggered rows of diamond/hex facets)
      const row = Math.floor(y / 8);
      const shiftedX = wrapMod(x + (row % 2) * 8, TILE_SIZE);
      const localX = shiftedX % 16;
      const localY = y % 8;

      // Diagonal chamfer at facet corners gives crisp hexagonal-slate feel
      const diagA = localX + localY;
      const diagB = (15 - localX) + localY;
      const isMortar =
        localY === 0 ||
        localX === 0 ||
        diagA === 2 ||
        diagB === 2;

      const wave = tileFbm(x + y * 0.5, y, 8, 2, 503);
      const diagonalGrain = Math.sin(((x - y * 2) / TILE_SIZE) * Math.PI * 8) * 0.5 + 0.5;

      if (isMortar) {
        const c = lerpRgb(crevice, darkIndigo, wave * 0.35);
        surf.setRgb(x, y, c);
      } else {
        let col = lerpRgb(darkIndigo, midIndigo, wave * 0.65 + diagonalGrain * 0.35);
        // Subtle beveled top-left mineral highlight on each slate plate
        if (localY === 1 || localX === 1) {
          col = lerpRgb(col, sheen, 0.55);
        } else if (localY === 7 || localX === 15) {
          col = lerpRgb(col, crevice, 0.45);
        }
        const micro = (hash2i(x, y, 509) - 0.5) * 9;
        surf.set(x, y, col[0] + micro, col[1] + micro, col[2] + micro * 1.15);
      }
    }
  }
}

function paintBedrock(surf: PixelSurface): void {
  // Fractured tectonic obsidian-basalt crust with jagged faults
  const abyss = hexRgb(0x101016);
  const basalt = hexRgb(0x21212c);
  const ridge = hexRgb(0x363646);
  const glint = hexRgb(0x525068);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f1 = tileFbm(x, y, 4, 3, 601);
      const f2 = tileFbm(x + 11, y + 7, 8, 2, 607);
      const fault = Math.abs(f1 - 0.5) * 2;
      let col: RGB;
      if (fault < 0.14) {
        col = abyss;
      } else if (fault < 0.32) {
        col = lerpRgb(abyss, basalt, (fault - 0.14) / 0.18);
      } else {
        col = lerpRgb(basalt, ridge, f2);
        if (f2 > 0.78 && hash2i(x, y, 613) > 0.65) {
          col = lerpRgb(col, glint, 0.7);
        }
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintOakLogTop(surf: PixelSurface): void {
  // Concentric warm heartwood rings framed by sculpted walnut bark
  const barkDark = hexRgb(0x3b2718);
  const barkMid = hexRgb(0x593d27);
  const barkLit = hexRgb(0x704e32);
  const heartDark = hexRgb(0x9a6d3c);
  const heartMid = hexRgb(0xbf8f57);
  const heartLit = hexRgb(0xd9ae76);

  const cx = 15.5;
  const cy = 15.5;

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const edgeDist = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const angle = Math.atan2(dy, dx);
      const warp = Math.sin(angle * 3) * 0.7 + Math.cos(angle * 5) * 0.4;
      const r = Math.hypot(dx, dy) + warp;

      if (edgeDist < 3) {
        // Sculpted outer bark ring
        const barkT = tileNoise(x, y, 8, 701);
        let col = edgeDist === 0
          ? lerpRgb(barkDark, barkMid, barkT * 0.6)
          : edgeDist === 1
            ? lerpRgb(barkMid, barkLit, barkT)
            : lerpRgb(barkDark, barkMid, 0.4 + barkT * 0.4);
        surf.setRgb(x, y, col);
      } else {
        // Concentric growth rings
        const ringWave = Math.sin(r * 1.45) * 0.5 + 0.5;
        const radialCrack = Math.abs(Math.sin(angle * 4 + 0.4)) < 0.05 && r > 3 && r < 11;
        let col = ringWave < 0.45
          ? lerpRgb(heartDark, heartMid, ringWave / 0.45)
          : lerpRgb(heartMid, heartLit, (ringWave - 0.45) / 0.55);

        if (radialCrack) {
          col = lerpRgb(col, barkDark, 0.55);
        }
        const micro = (hash2i(x, y, 709) - 0.5) * 10;
        surf.set(x, y, col[0] + micro, col[1] + micro * 0.9, col[2] + micro * 0.75);
      }
    }
  }
}

function paintOakLogSide(surf: PixelSurface): void {
  // Rich furrowed artisanal vertical bark channels with sunlit ridge bevels
  const groove = hexRgb(0x342214);
  const darkBark = hexRgb(0x4b3320);
  const midBark = hexRgb(0x63452c);
  const litBark = hexRgb(0x7c5839);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Sinuous vertical bark ridges seamlessly wrapping horizontally and vertically
      const sway = Math.sin((y / TILE_SIZE) * Math.PI * 4 + x * 0.4) * 1.1;
      const ridgePhase = Math.sin(((x + sway) / TILE_SIZE) * Math.PI * 10);
      const fiber = tileFbm(x * 2, y * 0.5, 8, 2, 809);
      const knot = tileNoise(x, y, 4, 811);

      let col: RGB;
      if (ridgePhase < -0.55) {
        col = lerpRgb(groove, darkBark, (ridgePhase + 1) / 0.45);
      } else if (ridgePhase > 0.55) {
        col = lerpRgb(midBark, litBark, (ridgePhase - 0.55) / 0.45 * 0.75 + fiber * 0.25);
      } else {
        col = lerpRgb(darkBark, midBark, (ridgePhase + 0.55) / 1.1);
      }

      // Crisp horizontal bark fissures
      if (knot > 0.82 && Math.abs(ridgePhase) < 0.35) {
        col = lerpRgb(col, groove, 0.55);
      }
      const grain = (hash2i(x, y, 821) - 0.5) * 10;
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7);
    }
  }
}

function paintOakPlanks(surf: PixelSurface): void {
  // 4 horizontal artisanal timber boards with chamfered bevels, staggered butt joints & dowel pegs
  const seam = hexRgb(0x684220);
  const shadow = hexRgb(0x9a6936);
  const boardA = hexRgb(0xc08a4d);
  const boardB = hexRgb(0xc99457);
  const boardC = hexRgb(0xb78146);
  const bevelLit = hexRgb(0xe4b87d);
  const peg = hexRgb(0x5a381b);

  const jointXs = [10, 24, 4, 18];
  const boardPalette = [boardA, boardB, boardC, boardA];

  for (let y = 0; y < TILE_SIZE; y++) {
    const boardIdx = Math.floor(y / 8);
    const localY = y % 8;
    const jointX = jointXs[boardIdx];
    const baseCol = boardPalette[boardIdx];

    for (let x = 0; x < TILE_SIZE; x++) {
      // Wood grain streaks flowing gently along X
      const grainWave = Math.sin(((y * 2.5 + tileNoise(x, y, 4, 907 + boardIdx * 13) * 4) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const fineFiber = tileNoise(x, y * 2, 8, 919);
      let col = lerpRgb(shadow, baseCol, 0.45 + grainWave * 0.35 + fineFiber * 0.2);

      // Subtle tint difference on either side of the staggered butt joint
      if (x < jointX) {
        col = scaleRgb(col, 0.97);
      } else {
        col = scaleRgb(col, 1.03);
      }

      // Crisp 1px groove seam between courses & at butt joint
      if (localY === 7 || x === jointX) {
        col = seam;
      } else if (localY === 0) {
        // Top chamfered bevel highlight
        col = lerpRgb(col, bevelLit, 0.55);
      } else if (localY === 6) {
        // Bottom bevel underside
        col = lerpRgb(col, shadow, 0.45);
      } else if (x === wrapMod(jointX + 1, TILE_SIZE)) {
        col = lerpRgb(col, bevelLit, 0.42);
      } else if (x === wrapMod(jointX - 1, TILE_SIZE)) {
        col = lerpRgb(col, shadow, 0.35);
      }

      surf.setRgb(x, y, col);
    }

    // Artisanal wooden joinery dowel pegs flanking each butt joint
    if (localY === 2 || localY === 5) {
      surf.setWrap(jointX - 2, y, peg);
      surf.setWrap(jointX + 2, y, peg);
    }
  }
}

function paintOakLeaves(surf: PixelSurface): void {
  // Clustered botanical canopy rosettes with crisp cutout alpha pockets (alpha 0 or 255)
  const twig = hexRgb(0x234a26);
  const deepLeaf = hexRgb(0x2e6832);
  const midLeaf = hexRgb(0x478f40);
  const brightLeaf = hexRgb(0x6bb550);
  const tipSun = hexRgb(0x88cc62);

  // Start transparent
  surf.data.fill(0);

  // Draw overlapping rounded leaf rosettes wrapping seamlessly across edges
  const clusters: Array<[number, number, number, number]> = [
    [5, 5, 5, 0], [16, 4, 5, 1], [27, 6, 5, 2],
    [10, 12, 5, 2], [22, 11, 5, 0], [31, 14, 4, 1],
    [4, 18, 5, 1], [15, 20, 5, 0], [26, 19, 5, 2],
    [9, 27, 5, 0], [20, 28, 5, 1], [30, 27, 4, 2],
    [1, 10, 4, 2], [18, 15, 4, 1], [12, 24, 4, 2],
  ];

  for (let ci = 0; ci < clusters.length; ci++) {
    const [cx, cy, r, variant] = clusters[ci];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        // Diamond-rounded organic rosette silhouette
        const d = Math.hypot(dx * 0.95, dy * 1.05) + (hash2i(cx + dx, cy + dy, 1009 + ci) - 0.5) * 1.1;
        if (d <= r - 0.2) {
          const x = wrapMod(cx + dx, TILE_SIZE);
          const y = wrapMod(cy + dy, TILE_SIZE);
          let col: RGB;
          if (dy < -1 && dx <= 1) {
            col = variant === 2 ? tipSun : brightLeaf;
          } else if (dy > 1) {
            col = variant === 0 ? twig : deepLeaf;
          } else {
            col = variant === 1 ? brightLeaf : midLeaf;
          }
          // Leaf midrib highlight
          if (dx === 0 && dy >= -2 && dy <= 1) {
            col = lerpRgb(col, tipSun, 0.35);
          }
          surf.setRgb(x, y, col, 255);
        }
      }
    }
  }

  // Carve a few crisp organic airy sky-peek cutouts for light filtering
  const holes: Array<[number, number]> = [
    [11, 5], [22, 6], [6, 13], [19, 14], [28, 13],
    [10, 21], [22, 22], [3, 28], [15, 29], [26, 30],
  ];
  for (const [hx, hy] of holes) {
    surf.setWrap(hx, hy, [0, 0, 0], 0);
    if (hash2i(hx, hy, 1031) > 0.35) {
      surf.setWrap(hx + 1, hy, [0, 0, 0], 0);
    }
    if (hash2i(hx, hy, 1033) > 0.55) {
      surf.setWrap(hx, hy + 1, [0, 0, 0], 0);
    }
  }
}

function paintSand(surf: PixelSurface): void {
  // Warm golden coastal silica with wind-swept diagonal ripple dunes
  const trough = hexRgb(0xc6ab74);
  const midSand = hexRgb(0xdcc48f);
  const crest = hexRgb(0xefe0b6);
  const quartz = hexRgb(0xfaf2d6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 1103) - 0.5) * 3.0;
      const dunePhase = ((x + y * 2 + warp) / TILE_SIZE) * Math.PI * 6;
      const dune = Math.sin(dunePhase) * 0.5 + 0.5;
      const rippleSharp = Math.pow(dune, 1.35);

      let col = rippleSharp < 0.5
        ? lerpRgb(trough, midSand, rippleSharp * 2)
        : lerpRgb(midSand, crest, (rippleSharp - 0.5) * 2);

      const speck = hash2i(x, y, 1109);
      if (speck > 0.94) {
        col = lerpRgb(col, quartz, 0.75);
      } else if (speck < 0.08) {
        col = lerpRgb(col, trough, 0.55);
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintWater(surf: PixelSurface): void {
  // Translucent cerulean spring water with flowing caustic shimmer bands
  const deep = hexRgb(0x1b6d9e);
  const body = hexRgb(0x2b8ec2);
  const caustic = hexRgb(0x74d2ec);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const w1 = tileFbm(x, y, 4, 2, 1201);
      const waveA = Math.sin(((x + y + w1 * 6) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const waveB = Math.sin(((x * 2 - y + w1 * 5) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const shimmer = Math.pow(waveA * waveB, 1.8);

      let col = lerpRgb(deep, body, 0.35 + w1 * 0.65);
      if (shimmer > 0.42) {
        col = lerpRgb(col, caustic, Math.min(1, (shimmer - 0.42) * 1.9));
      }
      const alpha = Math.round(178 + shimmer * 38);
      surf.setRgb(x, y, col, alpha);
    }
  }
}

function paintTorch(surf: PixelSurface): void {
  // Artisanal brass-collared lantern torch aligned pixel-perfectly to GreedyMesher UVs:
  // - Ember cap samples u in [6/16..10/16], v in [10/16..14/16] -> canvas x=12..19, y=4..11
  // - Shaft samples u in [7/16..9/16], v in [0..10/16] -> canvas x=14..17, y=12..31
  //   - Upper shaft (y=12..15): riveted brushed-brass sconce collar
  //   - Lower shaft (y=16..31): rich turned dark-oak handle with leather grip rings
  const flameCore = hexRgb(0xfffde6);
  const flameGold = hexRgb(0xffca48);
  const flameOrange = hexRgb(0xeb7820);
  const brassLit = hexRgb(0xedc56b);
  const brassMid = hexRgb(0xba8632);
  const brassDark = hexRgb(0x6e4a18);
  const woodDark = hexRgb(0x56371e);
  const woodMid = hexRgb(0x7a502c);
  const woodLit = hexRgb(0x9e6c40);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const centerDist = Math.abs(x - 15.5) / 15.5;

      if (y <= 11) {
        // Luminous flame crown centered inside ember cap UV window (x=12..19, y=4..11)
        const coreProximity = 1 - Math.min(1, Math.hypot((x - 15.5) / 8.5, (y - 7.5) / 5.5));
        const flicker = (hash2i(x, y, 1301) - 0.5) * 0.12;
        const heat = Math.max(0, Math.min(1, coreProximity + flicker));
        const col = heat > 0.5
          ? lerpRgb(flameGold, flameCore, (heat - 0.5) / 0.5)
          : lerpRgb(flameOrange, flameGold, heat / 0.5);
        surf.setRgb(x, y, col, 255);
      } else if (y <= 15) {
        // Riveted wrought-brass collar band right under the ember cap
        let col = y === 12
          ? lerpRgb(brassMid, brassLit, 0.8 - centerDist * 0.35)
          : y === 15
            ? lerpRgb(brassDark, brassMid, 0.45)
            : lerpRgb(brassMid, brassLit, 0.5 - centerDist * 0.3);
        if ((y === 13 || y === 14) && (x % 4 === 1 || x % 4 === 2)) {
          col = y === 13 ? brassLit : brassDark;
        }
        surf.setRgb(x, y, col, 255);
      } else {
        // Turned oak handle with vertical grain & cylindrical shading
        const grain = tileNoise(x * 2, y, 8, 1319);
        let col = lerpRgb(woodDark, woodMid, (1 - centerDist * 0.5) * 0.72 + grain * 0.28);
        if (centerDist < 0.22) {
          col = lerpRgb(col, woodLit, 0.48);
        }
        if (y === 24 || y === 28) {
          col = lerpRgb(col, brassDark, 0.5);
        }
        surf.setRgb(x, y, col, 255);
      }
    }
  }
}

function paintGlowLantern(surf: PixelSurface): void {
  // Riveted brushed-brass framed crystal lantern (lightEmission: 15)
  const brassDeep = hexRgb(0x523615);
  const brassMid = hexRgb(0x9a6d2e);
  const brassBright = hexRgb(0xd9ad56);
  const rivetHi = hexRgb(0xf7dc94);
  const amberEdge = hexRgb(0xd17e22);
  const amberMid = hexRgb(0xffbf47);
  const amberCore = hexRgb(0xfff9d6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const isFrame = edge < 4;
      const isCrossBar = (x === 15 || x === 16 || y === 15 || y === 16);

      if (isFrame) {
        let col: RGB;
        if (edge === 0) {
          col = brassDeep;
        } else if (edge === 1) {
          col = (x < 28 && y < 28) ? brassBright : brassMid;
        } else if (edge === 2) {
          col = brassMid;
        } else {
          // Inner chamfer catching warm lantern light
          col = lerpRgb(brassMid, amberMid, 0.35);
        }
        // Corner 2×2 brass rivets
        const inCornerX = x <= 2 || x >= 29;
        const inCornerY = y <= 2 || y >= 29;
        if (inCornerX && inCornerY && edge >= 1) {
          col = (x === 1 || x === 29) && (y === 1 || y === 29) ? rivetHi : brassDeep;
        }
        surf.setRgb(x, y, col);
      } else if (isCrossBar) {
        // Slim ornamental brass muntin cross-bars
        const barCol = (x === 15 || y === 15)
          ? lerpRgb(brassBright, amberMid, 0.3)
          : brassDeep;
        surf.setRgb(x, y, barCol);
      } else {
        // Warm glowing frosted crystal pane radiating from center
        const dist = Math.hypot((x - 15.5) / 12, (y - 15.5) / 12);
        const facet = tileNoise(x, y, 8, 1409) * 0.14;
        const glow = Math.max(0, Math.min(1, 1 - dist * 0.85 + facet));
        const col = glow > 0.55
          ? lerpRgb(amberMid, amberCore, (glow - 0.55) / 0.45)
          : lerpRgb(amberEdge, amberMid, glow / 0.55);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintGlass(surf: PixelSurface): void {
  // Artisanal beveled crystal glass for alphaTest cutout pass:
  // crisp frosted pale-cyan frame + delicate diagonal sparkle glints, clear alpha=0 interior
  const rimOuter = hexRgb(0x7cb4c7);
  const rimInner = hexRgb(0xd4f1fa);
  const glint = hexRgb(0xf2fbff);

  surf.data.fill(0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.setRgb(x, y, rimOuter, 255);
      } else if (edge === 1) {
        // Crisp beveled frosted inner rim
        const col = x + y < 32 ? rimInner : rimOuter;
        surf.setRgb(x, y, col, 255);
      } else if (edge === 2 && ((x <= 4 || x >= 27) && (y <= 4 || y >= 27))) {
        // Subtle corner leaded miter accents
        surf.setRgb(x, y, rimOuter, 255);
      }
    }
  }

  // Crisp diagonal crystal light-reflection streaks
  const glints: Array<[number, number]> = [
    [6, 10], [7, 9], [8, 8], [9, 7], [10, 6],
    [8, 12], [9, 11], [10, 10], [11, 9],
    [21, 24], [22, 23], [23, 22], [24, 21],
  ];
  for (const [gx, gy] of glints) {
    surf.setRgb(gx, gy, glint, 255);
  }
}

function paintGravel(surf: PixelSurface): void {
  // Dense river-shingle pebbles in varied warm/cool flint tones
  const baseDark = hexRgb(0x4f4c49);
  const pebblePalette: RGB[] = [
    hexRgb(0x8a8680),
    hexRgb(0x706c68),
    hexRgb(0xa49b8f),
    hexRgb(0x5c5b5a),
    hexRgb(0xb2aaa0),
    hexRgb(0x7b756c),
  ];

  // Fill mortar bed
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (hash2i(x, y, 1601) - 0.5) * 14;
      surf.set(x, y, baseDark[0] + n, baseDark[1] + n, baseDark[2] + n);
    }
  }

  // Scatter 38 rounded overlapping pebbles seamlessly across tile borders
  for (let i = 0; i < 38; i++) {
    const px = Math.floor(hash2i(i, 1, 1607) * TILE_SIZE);
    const py = Math.floor(hash2i(i, 2, 1609) * TILE_SIZE);
    const rx = 2 + Math.floor(hash2i(i, 3, 1613) * 2);
    const ry = 1 + Math.floor(hash2i(i, 4, 1619) * 2);
    const col = pebblePalette[i % pebblePalette.length];

    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        const d = (dx * dx) / (rx * rx + 0.4) + (dy * dy) / (ry * ry + 0.4);
        if (d <= 1.0) {
          const shade = dy < 0 ? 1.15 : dy > 0 ? 0.78 : 1.0;
          surf.setWrap(px + dx, py + dy, scaleRgb(col, shade));
        }
      }
    }
  }
}

function paintOreOverlay(
  surf: PixelSurface,
  stoneBase: PixelSurface,
  veins: Array<[number, number, number]>,
  darkCol: RGB,
  midCol: RGB,
  glintCol: RGB,
  seed: number,
): void {
  surf.fillFrom(stoneBase);
  const socketShade = hexRgb(0x414750);

  for (let i = 0; i < veins.length; i++) {
    const [vx, vy, rad] = veins[i];
    for (let dy = -rad - 1; dy <= rad + 1; dy++) {
      for (let dx = -rad - 1; dx <= rad + 1; dx++) {
        // Faceted angular crystal silhouette
        const crystalDist = Math.abs(dx) * 0.8 + Math.abs(dy) * 0.8 + Math.hypot(dx, dy) * 0.4;
        const jitter = (hash2i(vx + dx, vy + dy, seed + i * 17) - 0.5) * 0.7;
        const d = crystalDist + jitter;

        if (d <= rad) {
          let col: RGB;
          if (dx <= 0 && dy < 0) {
            col = glintCol;
          } else if (dx + dy <= 0) {
            col = midCol;
          } else {
            col = darkCol;
          }
          surf.setWrap(vx + dx, vy + dy, col);
        } else if (d <= rad + 0.85) {
          // Subtle carved stone socket around the crystal nodule
          const wx = wrapMod(vx + dx, TILE_SIZE);
          const wy = wrapMod(vy + dy, TILE_SIZE);
          surf.blend(wx, wy, socketShade, 0.48);
        }
      }
    }
  }
}

function paintCoalOre(surf: PixelSurface, stoneBase: PixelSurface): void {
  paintOreOverlay(
    surf,
    stoneBase,
    [
      [7, 7, 3], [21, 5, 2], [26, 14, 3],
      [13, 16, 3], [5, 23, 2], [19, 25, 3], [28, 27, 2],
    ],
    hexRgb(0x14161c),
    hexRgb(0x282c36),
    hexRgb(0x525a6e),
    1709,
  );
}

function paintIronOre(surf: PixelSurface, stoneBase: PixelSurface): void {
  paintOreOverlay(
    surf,
    stoneBase,
    [
      [6, 8, 3], [19, 6, 3], [27, 13, 2],
      [12, 17, 3], [23, 20, 2], [7, 26, 3], [20, 28, 2],
    ],
    hexRgb(0x8e5638),
    hexRgb(0xcf8e64),
    hexRgb(0xf4d1ae),
    1801,
  );
}

function paintBricks(surf: PixelSurface): void {
  // Warm kiln-fired artisanal terracotta masonry (4 staggered courses with cream lime mortar)
  const mortar = hexRgb(0xcbc0ab);
  const mortarShade = hexRgb(0xb3a58d);
  const brickTones: RGB[] = [
    hexRgb(0xa84e39),
    hexRgb(0x964331),
    hexRgb(0xb85c42),
    hexRgb(0x873b2c),
    hexRgb(0xae563e),
  ];

  for (let y = 0; y < TILE_SIZE; y++) {
    const course = Math.floor(y / 8);
    const localY = y % 8;
    const offset = (course % 2) * 8;

    for (let x = 0; x < TILE_SIZE; x++) {
      const shiftedX = wrapMod(x + offset, TILE_SIZE);
      const brickColIdx = Math.floor(shiftedX / 16);
      const localX = shiftedX % 16;

      if (localY === 0 || localX === 0) {
        // Cream-sand lime mortar joint
        const mN = (hash2i(x, y, 1901) - 0.5) * 10;
        const mCol = localY === 0 ? mortar : mortarShade;
        surf.set(x, y, mCol[0] + mN, mCol[1] + mN, mCol[2] + mN);
      } else {
        const brickHash = (course * 3 + brickColIdx * 5) % brickTones.length;
        let col = brickTones[brickHash];
        const clayGrain = (tileFbm(x, y, 8, 2, 1907) - 0.5) * 18;
        col = [col[0] + clayGrain, col[1] + clayGrain * 0.85, col[2] + clayGrain * 0.75];

        // Sunlit top-left chamfer & kiln-toasted lower edge
        if (localY === 1 || localX === 1) {
          col = scaleRgb(col, 1.14);
        } else if (localY === 7 || localX === 15) {
          col = scaleRgb(col, 0.82);
        }
        surf.setRgb(x, y, col);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 2: "Artisanal Geo-Craft: 秘铜晶脉 & 黄铜机械" Textures (20..55)
// ---------------------------------------------------------------------------

function paintRedstoneOre(surf: PixelSurface, stoneBase: PixelSurface): void {
  paintOreOverlay(
    surf,
    stoneBase,
    [
      [7, 6, 3], [22, 5, 2], [26, 15, 3],
      [13, 14, 3], [5, 23, 3], [19, 24, 3], [28, 27, 2],
    ],
    hexRgb(0x7c1216),
    hexRgb(0xd92424),
    hexRgb(0xff7852),
    2003,
  );
}

function paintDeepslateRedstoneOre(surf: PixelSurface, deepslateBase: PixelSurface): void {
  paintOreOverlay(
    surf,
    deepslateBase,
    [
      [6, 7, 3], [20, 6, 3], [27, 16, 2],
      [14, 17, 3], [6, 25, 2], [20, 26, 3], [28, 28, 2],
    ],
    hexRgb(0x6e0e14),
    hexRgb(0xd41e26),
    hexRgb(0xff6b47),
    2111,
  );
}

function paintRedstoneBlock(surf: PixelSurface): void {
  // Carved crystalline ruby-vermilion monolith with fine copper-bronze inlaid borders
  const copperDark = hexRgb(0x4d2a16);
  const copperMid = hexRgb(0x9a5c2e);
  const copperLit = hexRgb(0xd68c4a);
  const rubyDeep = hexRgb(0x780f14);
  const rubyMid = hexRgb(0xc71e1e);
  const rubyBright = hexRgb(0xf24630);
  const rubyGlint = hexRgb(0xff9a6e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.setRgb(x, y, copperDark);
      } else if (edge === 1) {
        surf.setRgb(x, y, x + y < 32 ? copperLit : copperMid);
      } else if (edge === 2 && ((x <= 5 || x >= 26) && (y <= 5 || y >= 26))) {
        // Ornate corner copper filigree brackets
        surf.setRgb(x, y, copperMid);
      } else {
        // Faceted crystalline ruby-vermilion interior
        const dx = x - 15.5;
        const dy = y - 15.5;
        const facet = Math.sin((x + y) * 0.45) * 0.5 + 0.5;
        const diag = Math.abs(Math.abs(dx) - Math.abs(dy));
        const dist = Math.hypot(dx, dy) / 14;
        const crystal = tileFbm(x, y, 8, 2, 2203);

        let col = lerpRgb(rubyDeep, rubyMid, Math.max(0, 1 - dist * 0.55) * 0.65 + crystal * 0.35);
        if (facet > 0.52) {
          col = lerpRgb(col, rubyBright, (facet - 0.52) / 0.48 * 0.78);
        }
        // Central faceted diamond glint
        if (diag < 1.3 && dist < 0.72) {
          col = lerpRgb(col, rubyGlint, 0.55);
        }
        if (Math.abs(dx) + Math.abs(dy) < 4.5) {
          col = lerpRgb(col, rubyGlint, 0.65);
        }
        if (edge === 2) {
          col = lerpRgb(col, rubyDeep, 0.45);
        }
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintRedstoneDust(surf: PixelSurface): void {
  // Crisp bright grayscale/white crystalline powder trace so `aColor` vertex tint cleanly
  // shifts from unpowered smoky crimson (signal 0) to blazing vermilion-amber (signal 15).
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 8, 2, 2309);
      const centerRidge = Math.max(
        1 - Math.abs(x - 15.5) / 15.5,
        1 - Math.abs(y - 15.5) / 15.5,
      );
      const sparkle = hash2i(x, y, 2311);
      let lum = 188 + centerRidge * 44 + (n - 0.5) * 34;
      if (sparkle > 0.86) lum += 28;
      else if (sparkle < 0.14) lum -= 24;
      const v = clampByte(lum);
      surf.set(x, y, v, v, v, 255);
    }
  }
}

function paintRedstoneTorch(surf: PixelSurface, lit: boolean): void {
  // Aligned identically to GreedyMesher torch UV slices:
  // - Ember cap: x=12..19, y=4..11 (v=10/16..14/16)
  // - Brass collar: y=12..15 (v=8/16..10/16)
  // - Turned dark oak/walnut shaft: y=16..31 (v=0..8/16)
  const core = lit ? hexRgb(0xfff4d6) : hexRgb(0x6e242a);
  const mid = lit ? hexRgb(0xff4c24) : hexRgb(0x4a1418);
  const outer = lit ? hexRgb(0xb81818) : hexRgb(0x2b0a0d);

  const brassLit = hexRgb(0xd9ae58);
  const brassMid = hexRgb(0x9e6f2c);
  const brassDark = hexRgb(0x5c3d14);
  const woodDark = hexRgb(0x472c18);
  const woodMid = hexRgb(0x664024);
  const woodLit = hexRgb(0x855632);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const centerDist = Math.abs(x - 15.5) / 15.5;
      if (y <= 11) {
        const prox = 1 - Math.min(1, Math.hypot((x - 15.5) / 8.5, (y - 7.5) / 5.5));
        const jitter = (hash2i(x, y, lit ? 2401 : 2501) - 0.5) * 0.14;
        const t = Math.max(0, Math.min(1, prox + jitter));
        const col = t > 0.52
          ? lerpRgb(mid, core, (t - 0.52) / 0.48)
          : lerpRgb(outer, mid, t / 0.52);
        surf.setRgb(x, y, col, 255);
      } else if (y <= 15) {
        let col = y === 12
          ? lerpRgb(brassMid, brassLit, 0.78 - centerDist * 0.3)
          : y === 15
            ? brassDark
            : lerpRgb(brassMid, brassLit, 0.45 - centerDist * 0.25);
        if ((y === 13 || y === 14) && (x % 4 === 1 || x % 4 === 2)) {
          col = y === 13 ? brassLit : brassDark;
        }
        surf.setRgb(x, y, col, 255);
      } else {
        const grain = tileNoise(x * 2, y, 8, 2417);
        let col = lerpRgb(woodDark, woodMid, (1 - centerDist * 0.5) * 0.72 + grain * 0.28);
        if (centerDist < 0.24) col = lerpRgb(col, woodLit, 0.45);
        if (y === 24 || y === 28) col = lerpRgb(col, brassDark, 0.55);
        surf.setRgb(x, y, col, 255);
      }
    }
  }
}

function paintLeverBase(surf: PixelSurface): void {
  // Carved dark quarry-slate mounting plinth with brass corner screws & pivot collar
  const slateDark = hexRgb(0x343840);
  const slateMid = hexRgb(0x525863);
  const slateLit = hexRgb(0x6e7684);
  const brass = hexRgb(0xc99642);
  const brassDark = hexRgb(0x75521d);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 2609) - 0.5) * 14;
      let col = edge === 0
        ? slateDark
        : edge <= 2
          ? (x + y < 32 ? slateLit : slateDark)
          : slateMid;
      col = [col[0] + n, col[1] + n, col[2] + n];

      // Central brass pivot housing
      const r = Math.hypot(x - 15.5, y - 15.5);
      if (r < 5.5) {
        col = r < 2.6 ? slateDark : r < 4.2 ? brass : brassDark;
      }
      // Corner brass rivets
      if ((x === 4 || x === 27) && (y === 4 || y === 27)) {
        col = brass;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintLeverHandle(surf: PixelSurface): void {
  // Turned oak & brass actuator rod topped with crimson-enamel grip knob
  const knobLit = hexRgb(0xf05c44);
  const knobMid = hexRgb(0xc22b22);
  const knobDark = hexRgb(0x7a1714);
  const brassLit = hexRgb(0xe2b85c);
  const brassMid = hexRgb(0xa87a30);
  const woodDark = hexRgb(0x5a3a1e);
  const woodLit = hexRgb(0x9a6a3d);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const cd = Math.abs(x - 15.5) / 15.5;
      if (y <= 8) {
        const t = 1 - Math.min(1, Math.hypot((x - 14) / 10, (y - 3.5) / 6));
        const col = t > 0.55 ? lerpRgb(knobMid, knobLit, (t - 0.55) / 0.45) : lerpRgb(knobDark, knobMid, t / 0.55);
        surf.setRgb(x, y, col);
      } else if (y <= 12) {
        const col = y === 9 ? brassLit : lerpRgb(brassMid, brassLit, (1 - cd) * 0.6);
        surf.setRgb(x, y, col);
      } else {
        const grain = tileNoise(x * 2, y, 8, 2707);
        const col = lerpRgb(woodDark, woodLit, (1 - cd * 0.6) * 0.72 + grain * 0.28);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintDiodeBase(surf: PixelSurface): void {
  // Brushed slate-and-brass circuit wafer with engraved brass guide channels & directional arrow
  const rimDark = hexRgb(0x32363e);
  const slateMid = hexRgb(0x5a616c);
  const slateLit = hexRgb(0x757d8a);
  const groove = hexRgb(0x3a3e47);
  const brassLine = hexRgb(0xc29242);
  const brassDim = hexRgb(0x8a6428);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileFbm(x, y, 8, 2, 2801) - 0.5) * 12;
      let col: RGB;
      if (edge === 0) {
        col = rimDark;
      } else if (edge === 1) {
        col = x + y < 32 ? slateLit : rimDark;
      } else {
        col = [slateMid[0] + grain, slateMid[1] + grain, slateMid[2] + grain];
      }

      // Recessed center brass circuit rail running vertically (y=4..27)
      if (Math.abs(x - 15.5) <= 1.2 && y >= 5 && y <= 27) {
        col = y % 4 === 0 ? brassDim : brassLine;
      } else if (Math.abs(x - 15.5) <= 2.4 && y >= 5 && y <= 27) {
        col = groove;
      }

      // Etched directional chevron pointing UP (toward y=0 / front output)
      const dx = Math.abs(x - 15.5);
      if (y >= 4 && y <= 11 && Math.abs(dx - (y - 4)) <= 1.1) {
        col = brassLine;
      }

      // Four crisp delay-notch brass ticks along the slider rail
      if ((y === 14 || y === 18 || y === 22 || y === 26) && dx >= 3 && dx <= 6) {
        col = brassDim;
      }

      // Corner brass mounting pins
      if ((x === 3 || x === 28) && (y === 3 || y === 28)) {
        col = brassLine;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintDiodeLock(surf: PixelSurface): void {
  // Forged dark obsidian-iron locking crossbar with machined metallic ridge & brass end-caps
  const darkIron = hexRgb(0x181822);
  const midIron = hexRgb(0x2c2e3b);
  const sheen = hexRgb(0x4c5064);
  const brass = hexRgb(0xc4923e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      let col: RGB;
      if (x <= 2 || x >= 29) {
        col = edge === 0 ? darkIron : brass;
      } else if (y === 0 || y === 31) {
        col = darkIron;
      } else if (y >= 11 && y <= 15) {
        col = sheen;
      } else {
        const n = (hash2i(x, y, 2903) - 0.5) * 12;
        col = [midIron[0] + n, midIron[1] + n, midIron[2] + n];
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintObserverFrame(surf: PixelSurface, seed: number): void {
  const dark = hexRgb(0x2b2f38);
  const mid = hexRgb(0x474d59);
  const lit = hexRgb(0x636b7a);
  const brass = hexRgb(0xc29240);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, seed) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = dark;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else if (edge === 2) col = lerpRgb(mid, dark, 0.3);
      else col = [mid[0] + n, mid[1] + n, mid[2] + n];
      surf.setRgb(x, y, col);
    }
  }
  // Corner brass bolts
  const bolts: Array<[number, number]> = [[3, 3], [28, 3], [3, 28], [28, 28]];
  for (const [bx, by] of bolts) {
    surf.setRgb(bx, by, brass);
    surf.setRgb(bx + (bx < 16 ? 1 : -1), by, hexRgb(0x7c5920));
  }
}

function paintObserverFront(surf: PixelSurface): void {
  // Carved bronze mechanical eye aperture with staring glass-and-crimson iris lens
  paintObserverFrame(surf, 3001);
  const bronzeDark = hexRgb(0x5c3f1a);
  const bronzeMid = hexRgb(0x9e7132);
  const bronzeLit = hexRgb(0xd9ad58);
  const lensBg = hexRgb(0x151822);
  const irisRed = hexRgb(0xd93228);
  const irisLit = hexRgb(0xff6b45);
  const glint = hexRgb(0xfff7de);

  for (let y = 4; y < 28; y++) {
    for (let x = 4; x < 28; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      // Armored sculpted brow plate above/below eye
      if (r <= 11.2 && r > 8.6) {
        const bevel = (-dx - dy) > 0 ? bronzeLit : bronzeDark;
        surf.setRgb(x, y, lerpRgb(bronzeMid, bevel, 0.55));
      } else if (r <= 8.6 && r > 7.2) {
        surf.setRgb(x, y, bronzeDark);
      } else if (r <= 7.2) {
        if (r > 4.6) {
          surf.setRgb(x, y, lensBg);
        } else if (r > 2.2) {
          surf.setRgb(x, y, dy < 0 ? irisLit : irisRed);
        } else {
          surf.setRgb(x, y, hexRgb(0x0c0d14));
        }
      }
    }
  }
  // Crisp glass-lens specular highlight
  surf.setRgb(13, 12, glint);
  surf.setRgb(14, 12, glint);
  surf.setRgb(13, 13, hexRgb(0xffcfa8));
}

function paintObserverBack(surf: PixelSurface, lit: boolean): void {
  // Machined iron housing with circular brass emitter port (dormant ruby vs blazing vermilion-gold)
  paintObserverFrame(surf, lit ? 3203 : 3103);
  const brassDark = hexRgb(0x5c3e18);
  const brassLit = hexRgb(0xd4a44e);
  const coreCol = lit ? hexRgb(0xfff7d4) : hexRgb(0x631c20);
  const midCol = lit ? hexRgb(0xff5224) : hexRgb(0x451216);
  const haloCol = lit ? hexRgb(0xe87b2e) : hexRgb(0x280c0f);

  for (let y = 6; y < 26; y++) {
    for (let x = 6; x < 26; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      if (r <= 8.4 && r > 6.2) {
        const rim = (-dx - dy > 0) ? brassLit : brassDark;
        surf.setRgb(x, y, lit ? lerpRgb(rim, haloCol, 0.35) : rim);
      } else if (r <= 6.2) {
        const t = 1 - r / 6.2;
        const col = t > 0.55
          ? lerpRgb(midCol, coreCol, (t - 0.55) / 0.45)
          : lerpRgb(haloCol, midCol, t / 0.55);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintObserverTop(surf: PixelSurface): void {
  // Brushed slate plate with a bold machined bronze/brass chevron arrow pointing toward y=0 (front)
  paintObserverFrame(surf, 3301);
  const groove = hexRgb(0x22262e);
  const brassLit = hexRgb(0xe2b65c);
  const brassMid = hexRgb(0xb38234);

  for (let y = 5; y < 27; y++) {
    for (let x = 5; x < 27; x++) {
      const dx = Math.abs(x - 15.5);
      // Wide bold upward-pointing arrow head (y=6..16) + shaft (y=16..25)
      const inHead = y >= 6 && y <= 16 && dx <= (y - 5.5) * 0.95;
      const inShaft = y >= 16 && y <= 25 && dx <= 3.5;
      const inBorder =
        (y >= 5 && y <= 17 && dx <= (y - 4.5) * 0.95 + 1) ||
        (y >= 16 && y <= 26 && dx <= 4.6);

      if (inHead || inShaft) {
        const col = y < 14 || x < 16 ? brassLit : brassMid;
        surf.setRgb(x, y, col);
      } else if (inBorder) {
        surf.setRgb(x, y, groove);
      }
    }
  }
}

function paintObserverSide(surf: PixelSurface): void {
  // Riveted iron-slate side casing with horizontal brass seam band & ventilation louvers
  paintObserverFrame(surf, 3407);
  const brassMid = hexRgb(0x9e7130);
  const brassLit = hexRgb(0xd4a44e);
  const ventDark = hexRgb(0x21242b);
  const ventLit = hexRgb(0x5c6473);

  for (let x = 2; x < 30; x++) {
    surf.setRgb(x, 14, brassLit);
    surf.setRgb(x, 15, brassMid);
    surf.setRgb(x, 16, hexRgb(0x593d18));
  }
  for (const vy of [7, 10, 20, 23]) {
    for (let x = 7; x < 25; x++) {
      surf.setRgb(x, vy, ventDark);
      surf.setRgb(x, vy + 1, ventLit);
    }
  }
}

function paintPistonSide(surf: PixelSurface): void {
  // Brass-banded oak & stone housing:
  // y=0..7: machined bronze/oak head lip; y=8..12: riveted wrought-iron collar; y=13..31: stone/timber body
  const headLit = hexRgb(0xdeba6e);
  const headMid = hexRgb(0xb88b44);
  const headDark = hexRgb(0x705020);
  const ironDark = hexRgb(0x2c3038);
  const ironMid = hexRgb(0x4c5360);
  const ironLit = hexRgb(0x727b8c);
  const stoneDark = hexRgb(0x525862);
  const stoneMid = hexRgb(0x727984);
  const stoneLit = hexRgb(0x8d95a1);
  const brassRivet = hexRgb(0xd6a64c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (y <= 7) {
        const g = (tileNoise(x, y, 8, 3503) - 0.5) * 14;
        let col = y === 0 ? headLit : y === 7 ? headDark : headMid;
        if (x === 0 || x === 31) col = headDark;
        surf.set(x, y, col[0] + g, col[1] + g * 0.9, col[2] + g * 0.7);
      } else if (y <= 12) {
        let col = y === 8 || y === 12 ? ironDark : y === 9 ? ironLit : ironMid;
        if (y === 10 && (x % 6 === 2 || x % 6 === 3)) col = brassRivet;
        surf.setRgb(x, y, col);
      } else {
        const n = (tileFbm(x, y, 8, 2, 3517) - 0.5) * 16;
        const isEdge = x <= 1 || x >= 30 || y >= 30;
        const isTrack = x === 8 || x === 23;
        let col = isEdge || isTrack ? stoneDark : x === 2 || x === 9 || x === 24 ? stoneLit : stoneMid;
        surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
      }
    }
  }
}

function paintPistonBottom(surf: PixelSurface): void {
  // Riveted cast-iron baseplate with cross-rib bracing & 4 brass corner bolts
  const dark = hexRgb(0x25282f);
  const mid = hexRgb(0x3f4550);
  const lit = hexRgb(0x5a6270);
  const brass = hexRgb(0xc99642);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const isRib = Math.abs(x - 15.5) <= 2 || Math.abs(y - 15.5) <= 2;
      const n = (hash2i(x, y, 3607) - 0.5) * 10;
      let col: RGB;
      if (edge <= 1) col = dark;
      else if (edge === 2) col = x + y < 32 ? lit : dark;
      else if (isRib) col = (x === 14 || y === 14) ? lit : mid;
      else col = lerpRgb(dark, mid, 0.55);
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
  for (const [bx, by] of [[4, 4], [27, 4], [4, 27], [27, 27]] as Array<[number, number]>) {
    surf.setRgb(bx, by, brass);
    surf.setRgb(bx + 1, by, hexRgb(0x7c5820));
  }
}

function paintPistonTop(surf: PixelSurface): void {
  // Machined bronze & reinforced-oak pusher plate with riveted corner brackets
  const dark = hexRgb(0x6b4a1e);
  const mid = hexRgb(0xb88944);
  const lit = hexRgb(0xdeba70);
  const wood = hexRgb(0xc99654);
  const iron = hexRgb(0x4c525e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 3701) - 0.5) * 16;
      let col: RGB;
      if (edge === 0) col = dark;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else if (edge <= 3) col = mid;
      else if (edge === 4) col = dark;
      else {
        col = [wood[0] + grain, wood[1] + grain * 0.85, wood[2] + grain * 0.7];
        // Horizontal plank joinery inside pusher face
        if (y === 12 || y === 20) col = dark;
        if (y === 13 || y === 21) col = lerpRgb(col, lit, 0.4);
      }
      // Corner iron reinforcement clasps
      if ((x <= 5 || x >= 26) && (y <= 5 || y >= 26) && edge >= 1 && edge <= 4) {
        col = edge === 2 ? hexRgb(0x727a88) : iron;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintPistonTopSticky(surf: PixelSurface, pistonTopBase: PixelSurface): void {
  // Bronze pusher plate coated in vibrant organic emerald-jade adhesive slime splatter
  surf.fillFrom(pistonTopBase);
  const slimeDark = hexRgb(0x347f30);
  const slimeMid = hexRgb(0x56bd48);
  const slimeBright = hexRgb(0x82e663);
  const slimeGloss = hexRgb(0xc6ffab);

  for (let y = 3; y < 29; y++) {
    for (let x = 3; x < 29; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const angle = Math.atan2(dy, dx);
      const lobe = 9.8 + Math.sin(angle * 4 + 0.5) * 2.4 + Math.cos(angle * 7) * 1.4;
      const r = Math.hypot(dx, dy);
      if (r <= lobe) {
        const edgeRatio = r / lobe;
        let col = edgeRatio > 0.82
          ? slimeDark
          : edgeRatio < 0.48
            ? slimeBright
            : slimeMid;
        if (dx < -1 && dy < -1 && r > 3 && r < 6.5) {
          col = slimeGloss;
        }
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintPistonInner(surf: PixelSurface): void {
  // Deep shadowed piston housing interior with central brass drive-shaft socket
  const abyss = hexRgb(0x1b1d24);
  const wall = hexRgb(0x363b45);
  const rim = hexRgb(0x555d6b);
  const brassDark = hexRgb(0x6e4d1c);
  const brassLit = hexRgb(0xcfa04c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const r = Math.hypot(x - 15.5, y - 15.5);
      let col: RGB;
      if (edge <= 1) col = rim;
      else if (edge <= 3) col = wall;
      else if (r <= 6.2 && r > 3.2) {
        col = (x + y < 32) ? brassLit : brassDark;
      } else if (r <= 3.2) {
        col = abyss;
      } else {
        const n = (hash2i(x, y, 3907) - 0.5) * 10;
        col = [abyss[0] + 10 + n, abyss[1] + 11 + n, abyss[2] + 14 + n];
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintSlimeBlock(surf: PixelSurface): void {
  // Translucent emerald crystal-gel block with vibrant glossy edges and denser inner core
  const outerRim = hexRgb(0x7be062);
  const gelMid = hexRgb(0x52bd46);
  const coreCol = hexRgb(0x378e34);
  const gloss = hexRgb(0xc9ffad);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = tileFbm(x, y, 4, 2, 4001);
      const inCore = x >= 7 && x <= 24 && y >= 7 && y <= 24;

      if (edge <= 1) {
        surf.setRgb(x, y, lerpRgb(gelMid, outerRim, 0.7), 215);
      } else if (inCore) {
        let col = lerpRgb(coreCol, gelMid, n * 0.65);
        // Glossy gel bubbles inside core
        if ((x === 10 && y === 10) || (x === 11 && y === 10) || (x === 10 && y === 11)) {
          col = gloss;
        } else if (x === 20 && y === 19) {
          col = outerRim;
        }
        surf.setRgb(x, y, col, 240);
      } else {
        const col = lerpRgb(gelMid, outerRim, n * 0.45);
        surf.setRgb(x, y, col, 178);
      }
    }
  }
}

function paintObsidian(surf: PixelSurface): void {
  // Deep volcanic obsidian with glassy dark-indigo conchoidal fracture striations
  const deep = hexRgb(0x0f0c1a);
  const body = hexRgb(0x1c1630);
  const facet = hexRgb(0x2e244c);
  const sheen = hexRgb(0x52427d);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 4111) - 0.5) * 6;
      const striation = Math.sin(((x * 2 - y + warp) / TILE_SIZE) * Math.PI * 6);
      const crack = tileFbm(x, y, 8, 2, 4127);

      let col: RGB;
      if (striation > 0.76) {
        col = lerpRgb(facet, sheen, (striation - 0.76) / 0.24 * 0.85);
      } else if (striation < -0.68) {
        col = deep;
      } else {
        col = lerpRgb(body, facet, crack);
      }
      const speck = hash2i(x, y, 4133);
      if (speck > 0.94) col = lerpRgb(col, sheen, 0.65);
      surf.setRgb(x, y, col);
    }
  }
}

function paintRedstoneLamp(surf: PixelSurface, lit: boolean): void {
  // Ornate dark bronze-and-brass filigree lattice -> glowing warm golden-amber crystal lattice
  const frameDark = lit ? hexRgb(0x6e491c) : hexRgb(0x2a1d11);
  const frameMid = lit ? hexRgb(0xb58034) : hexRgb(0x523920);
  const frameLit = lit ? hexRgb(0xebd07a) : hexRgb(0x785532);

  const paneEdge = lit ? hexRgb(0xe89228) : hexRgb(0x47311d);
  const paneMid = lit ? hexRgb(0xffcf56) : hexRgb(0x66492d);
  const paneCore = lit ? hexRgb(0xfffbe0) : hexRgb(0x7c5a38);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const dx = Math.abs(x - 15.5);
      const dy = Math.abs(y - 15.5);
      // Diamond + cross ornate filigree lattice bars
      const isDiamond = Math.abs(dx + dy - 11.5) < 1.15;
      const isCross = dx < 1.1 || dy < 1.1;

      if (edge < 3) {
        const col = edge === 0 ? frameDark : edge === 1 ? (x + y < 32 ? frameLit : frameMid) : frameMid;
        surf.setRgb(x, y, col);
      } else if (isDiamond || isCross) {
        const col = (x + y) % 3 === 0 ? frameLit : frameMid;
        surf.setRgb(x, y, col);
      } else {
        const dist = Math.hypot(dx / 12, dy / 12);
        const facet = tileNoise(x, y, 8, lit ? 4301 : 4201) * 0.14;
        const glow = Math.max(0, Math.min(1, 1 - dist * 0.85 + facet));
        const col = glow > 0.52
          ? lerpRgb(paneMid, paneCore, (glow - 0.52) / 0.48)
          : lerpRgb(paneEdge, paneMid, glow / 0.52);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintIronDoor(surf: PixelSurface, isTop: boolean): void {
  // Riveted wrought-iron door panels (top half features crisp 2×2 alpha=0 viewing grates)
  const dark = hexRgb(0x69717c);
  const mid = hexRgb(0xa8b0ba);
  const lit = hexRgb(0xd0d7e0);
  const brass = hexRgb(0xc99642);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, isTop ? 4409 : 4507) - 0.5) * 12;

      if (isTop) {
        // 2×2 viewing grate cutout openings (x=6..13 & 18..25, y=5..12 & 16..23)
        const inWinX = (x >= 6 && x <= 13) || (x >= 18 && x <= 25);
        const inWinY = (y >= 5 && y <= 12) || (y >= 16 && y <= 23);
        if (inWinX && inWinY) {
          surf.set(x, y, 0, 0, 0, 0);
          continue;
        }
      }

      let col: RGB;
      if (edge === 0) col = dark;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else if (!isTop && x >= 5 && x <= 26 && y >= 5 && y <= 24) {
        // Recessed riveted iron lower panel
        const pEdge = Math.min(x - 5, 26 - x, y - 5, 24 - y);
        col = pEdge === 0 ? dark : pEdge === 1 ? lit : lerpRgb(mid, dark, 0.12);
      } else {
        col = mid;
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n, 255);
    }
  }

  // Brass rivets & door handle on lower half
  for (const [rx, ry] of [[3, 3], [28, 3], [3, 28], [28, 28]] as Array<[number, number]>) {
    surf.setRgb(rx, ry, brass);
  }
  if (!isTop) {
    // Forged brass latch handle near top-right of lower door panel
    for (let y = 2; y <= 7; y++) {
      surf.setRgb(25, y, brass);
      surf.setRgb(26, y, hexRgb(0x7d5820));
    }
    surf.setRgb(24, 4, hexRgb(0xf0cc75));
  }
}

function paintOakDoor(surf: PixelSurface, isTop: boolean): void {
  // Handcrafted oak timber door with hammered iron straps & cutout mullioned windows on top half
  const seam = hexRgb(0x5e3b1c);
  const darkOak = hexRgb(0x8c5e31);
  const midOak = hexRgb(0xb58046);
  const litOak = hexRgb(0xd4a166);
  const iron = hexRgb(0x3a3f48);
  const brass = hexRgb(0xd9ad54);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (isTop) {
        // 2×2 mullioned upper window openings
        const inWinX = (x >= 6 && x <= 13) || (x >= 18 && x <= 25);
        const inWinY = (y >= 5 && y <= 13) || (y >= 17 && y <= 24);
        if (inWinX && inWinY) {
          surf.set(x, y, 0, 0, 0, 0);
          continue;
        }
      }

      const grain = (tileNoise(x * 2, y, 8, isTop ? 4603 : 4703) - 0.5) * 16;
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      let col: RGB;
      if (edge === 0) col = seam;
      else if (edge === 1) col = x + y < 32 ? litOak : darkOak;
      else if (!isTop && x >= 6 && x <= 25 && y >= 5 && y <= 25) {
        const pEdge = Math.min(x - 6, 25 - x, y - 5, 25 - y);
        col = pEdge === 0 ? seam : pEdge === 1 ? litOak : midOak;
      } else {
        col = lerpRgb(darkOak, midOak, 0.55);
      }

      // Vertical plank grooves
      if (x === 15 || x === 16) col = lerpRgb(col, seam, 0.35);
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7, 255);
    }
  }

  // Hammered wrought-iron hinge straps on left edge
  const strapRows = isTop ? [3, 4, 27, 28] : [22, 23];
  for (const sy of strapRows) {
    for (let x = 1; x <= 10; x++) {
      surf.setRgb(x, sy, x % 4 === 0 ? hexRgb(0x6b7280) : iron);
    }
  }
  if (!isTop) {
    // Brushed-brass ring pull handle
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const r = Math.hypot(dx, dy);
        if (r >= 1.2 && r <= 2.3) {
          surf.setRgb(24 + dx, 6 + dy, brass);
        }
      }
    }
  }
}

function paintIronTrapdoor(surf: PixelSurface): void {
  // Riveted wrought-iron inspection hatch with 4 crisp viewing grate cutouts (alpha=0)
  const dark = hexRgb(0x646c78);
  const mid = hexRgb(0xa4acb6);
  const lit = hexRgb(0xcdd4de);
  const hinge = hexRgb(0x434852);
  const brass = hexRgb(0xc99642);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const inHoleX = (x >= 6 && x <= 12) || (x >= 19 && x <= 25);
      const inHoleY = (y >= 6 && y <= 12) || (y >= 19 && y <= 25);
      if (inHoleX && inHoleY) {
        surf.set(x, y, 0, 0, 0, 0);
        continue;
      }

      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (hash2i(x, y, 4801) - 0.5) * 10;
      let col: RGB;
      if (y <= 2) col = hinge;
      else if (edge === 0) col = dark;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else col = mid;

      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n, 255);
    }
  }
  for (const [rx, ry] of [[3, 3], [28, 3], [3, 28], [28, 28], [15, 15], [16, 16]] as Array<[number, number]>) {
    surf.setRgb(rx, ry, brass);
  }
}

function paintNoteBlock(surf: PixelSurface): void {
  // Acoustic resonator walnut box with inlaid brass sound-hole ring & corner tuning inlays
  const darkWalnut = hexRgb(0x472a18);
  const midWalnut = hexRgb(0x6e4429);
  const litWalnut = hexRgb(0x8c5938);
  const hole = hexRgb(0x1c1009);
  const brassLit = hexRgb(0xe3b85e);
  const brassMid = hexRgb(0xa6782e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 4903) - 0.5) * 16;
      const r = Math.hypot(x - 15.5, y - 15.5);

      let col: RGB;
      if (edge === 0) col = darkWalnut;
      else if (edge === 1) col = x + y < 32 ? litWalnut : darkWalnut;
      else if (edge === 2) col = brassMid;
      else if (r <= 5.2) {
        col = hole;
      } else if (r <= 7.2) {
        // Ornate inlaid brass rosette around sound-hole
        col = (x + y < 32) ? brassLit : brassMid;
      } else {
        col = [midWalnut[0] + grain, midWalnut[1] + grain * 0.85, midWalnut[2] + grain * 0.75];
      }

      // Corner brass acoustic inlay diamonds
      if ((x === 5 || x === 26) && (y === 5 || y === 26)) {
        col = brassLit;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintChestBase(surf: PixelSurface, variant: 'front' | 'side' | 'top'): void {
  // Rich brass-strapped aged walnut storage chest
  const darkWood = hexRgb(0x58361a);
  const midWood = hexRgb(0x8c5b30);
  const litWood = hexRgb(0xad7542);
  const brassDark = hexRgb(0x6e4d1c);
  const brassMid = hexRgb(0xb8893c);
  const brassLit = hexRgb(0xe4bc68);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, variant === 'top' ? 5209 : 5003) - 0.5) * 16;
      const isStrap = edge <= 2 || (variant !== 'top' && (x === 5 || x === 6 || x === 25 || x === 26));

      let col: RGB;
      if (edge === 0) {
        col = brassDark;
      } else if (isStrap) {
        col = (edge === 1 || x === 5 || x === 25) ? brassLit : brassMid;
      } else {
        col = [midWood[0] + grain, midWood[1] + grain * 0.85, midWood[2] + grain * 0.7];
        // Plank grooves
        if (y % 8 === 0) col = lerpRgb(col, darkWood, 0.45);
        else if (y % 8 === 1) col = lerpRgb(col, litWood, 0.35);
      }

      // Horizontal lid seam on front & side faces
      if (variant !== 'top') {
        if (y === 10) col = darkWood;
        else if (y === 11) col = lerpRgb(col, litWood, 0.35);
      }
      surf.setRgb(x, y, col);
    }
  }

  if (variant === 'front') {
    // Prominent ornate brass clasp lock centered across the lid seam (x=13..18, y=8..16)
    for (let y = 8; y <= 16; y++) {
      for (let x = 13; x <= 18; x++) {
        const isBorder = x === 13 || x === 18 || y === 8 || y === 16;
        let col = isBorder ? brassDark : (x === 14 || y === 9) ? brassLit : brassMid;
        if ((x === 15 || x === 16) && (y === 12 || y === 13)) {
          col = hexRgb(0x241d16); // Keyhole slot
        }
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintHopperTop(surf: PixelSurface): void {
  // Cast-iron industrial funnel rim stepping down into a dark recessed throat
  const ironLit = hexRgb(0x6d7582);
  const ironMid = hexRgb(0x4c525c);
  const ironDark = hexRgb(0x282c33);
  const throat = hexRgb(0x171a20);
  const rivet = hexRgb(0x8d96a6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (hash2i(x, y, 5303) - 0.5) * 10;
      let col: RGB;
      if (edge === 0) col = ironDark;
      else if (edge === 1) col = x + y < 32 ? ironLit : ironDark;
      else if (edge <= 4) col = ironMid;
      else if (edge <= 6) col = ironDark;
      else col = throat;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
  for (const [rx, ry] of [[2, 2], [29, 2], [2, 29], [29, 29], [15, 2], [15, 29], [2, 15], [29, 15]] as Array<[number, number]>) {
    surf.setRgb(rx, ry, rivet);
  }
}

function paintHopperSide(surf: PixelSurface): void {
  // Cast-iron riveted funnel exterior with upper flange & subtle machined striations
  const ironDark = hexRgb(0x2b2f36);
  const ironMid = hexRgb(0x4c525d);
  const ironLit = hexRgb(0x6c7482);
  const rivet = hexRgb(0x8c95a3);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (tileFbm(x, y, 8, 2, 5407) - 0.5) * 14;
      let col: RGB;
      if (y === 0 || y === 8 || y === 31 || x === 0 || x === 31) col = ironDark;
      else if (y === 1 || y === 9) col = ironLit;
      else col = ironMid;
      if ((y === 4 || y === 14) && x % 6 === 3) col = rivet;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintHopperInside(surf: PixelSurface): void {
  // Deep dark cast-iron funnel interior stepping down toward central chute bore
  const outer = hexRgb(0x363b45);
  const mid = hexRgb(0x242830);
  const bore = hexRgb(0x12141a);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (hash2i(x, y, 5501) - 0.5) * 8;
      const col = edge < 4 ? outer : edge < 10 ? mid : bore;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 3: "Artisanal Geo-Craft: 拉丝赤铜 & Art Deco 菱格浮雕" Textures (56..68)
// ---------------------------------------------------------------------------

function paintCopperOreBase(surf: PixelSurface, rockBase: PixelSurface, seed: number): void {
  surf.fillFrom(rockBase);
  const copperDark = hexRgb(0x8a3d20);
  const copperMid = hexRgb(0xd46f42);
  const copperLit = hexRgb(0xf7a470);
  const patinaMid = hexRgb(0x4ba693);
  const patinaLit = hexRgb(0x7be0c8);
  const socketShade = hexRgb(0x3a3e47);

  // Warm burnished-copper mineral seams + natural turquoise patina flecks
  const veins: Array<[number, number, number, boolean]> = [
    [6, 7, 3, false], [19, 5, 3, true], [27, 11, 2, false],
    [13, 15, 3, false], [23, 19, 3, true], [7, 23, 3, true],
    [18, 27, 3, false], [28, 25, 2, true],
  ];

  for (let i = 0; i < veins.length; i++) {
    const [vx, vy, rad, hasPatina] = veins[i];
    for (let dy = -rad - 1; dy <= rad + 1; dy++) {
      for (let dx = -rad - 1; dx <= rad + 1; dx++) {
        const d = Math.abs(dx) * 0.78 + Math.abs(dy) * 0.82 + Math.hypot(dx, dy) * 0.42
          + (hash2i(vx + dx, vy + dy, seed + i * 23) - 0.5) * 0.75;
        if (d <= rad) {
          let col: RGB;
          if (hasPatina && dx > 0 && dy >= 0 && hash2i(vx + dx, vy + dy, seed + 91) > 0.35) {
            col = dy === 0 ? patinaLit : patinaMid;
          } else if (dx <= 0 && dy < 0) {
            col = copperLit;
          } else if (dx + dy <= 0) {
            col = copperMid;
          } else {
            col = copperDark;
          }
          surf.setWrap(vx + dx, vy + dy, col);
        } else if (d <= rad + 0.85) {
          surf.blend(wrapMod(vx + dx, TILE_SIZE), wrapMod(vy + dy, TILE_SIZE), socketShade, 0.46);
        }
      }
    }
  }
}

interface CopperStagePalette {
  dark: RGB;
  mid: RGB;
  lit: RGB;
  spec: RGB;
  patinaDark: RGB;
  patinaMid: RGB;
  patinaLit: RGB;
  rivet: RGB;
  rivetLit: RGB;
  patinaCoverage: number;
}

function getCopperStagePalette(stage: 0 | 1 | 2 | 3): CopperStagePalette {
  const patinaDark = hexRgb(0x2a6159);
  const patinaMid = hexRgb(0x479687);
  const patinaLit = hexRgb(0x78ccb9);

  if (stage === 0) {
    // Stage 0: Warm satin-brushed red-copper
    return {
      dark: hexRgb(0x843b22),
      mid: hexRgb(0xc86740),
      lit: hexRgb(0xe38b5e),
      spec: hexRgb(0xfac096),
      patinaDark,
      patinaMid,
      patinaLit,
      rivet: hexRgb(0xb8863c),
      rivetLit: hexRgb(0xf2cf7e),
      patinaCoverage: 0.0,
    };
  }
  if (stage === 1) {
    // Stage 1 (Exposed): Rose-brown tarnished bronze + mint-verdigris speckles around rivets/seams
    return {
      dark: hexRgb(0x6e4031),
      mid: hexRgb(0xa86952),
      lit: hexRgb(0xc4856a),
      spec: hexRgb(0xdfb092),
      patinaDark: hexRgb(0x437c6d),
      patinaMid: hexRgb(0x65ab96),
      patinaLit: hexRgb(0x8ed1bc),
      rivet: hexRgb(0x9e7a48),
      rivetLit: hexRgb(0xd4b67c),
      patinaCoverage: 0.24,
    };
  }
  if (stage === 2) {
    // Stage 2 (Weathered): Spreading coastal teal-verdigris crust with warm copper islands peeking through
    return {
      dark: hexRgb(0x6c4333),
      mid: hexRgb(0xa26850),
      lit: hexRgb(0xbd8064),
      spec: hexRgb(0xd49c7e),
      patinaDark: hexRgb(0x3a7366),
      patinaMid: hexRgb(0x5aa08d),
      patinaLit: hexRgb(0x7fc4b0),
      rivet: hexRgb(0x6e8c7e),
      rivetLit: hexRgb(0xa4c9b8),
      patinaCoverage: 0.66,
    };
  }
  // Stage 3 (Oxidized): Deep turquoise-patina aged bronze finish preserving crisp bevel relief
  return {
    dark: hexRgb(0x285d56),
    mid: hexRgb(0x428f80),
    lit: hexRgb(0x5eb2a1),
    spec: hexRgb(0x88dbca),
    patinaDark: hexRgb(0x23524c),
    patinaMid: hexRgb(0x3c8678),
    patinaLit: hexRgb(0x76c9b8),
    rivet: hexRgb(0x3a7d72),
    rivetLit: hexRgb(0x8fe0cf),
    patinaCoverage: 1.0,
  };
}

/**
 * Evaluates a cohesive satin-brushed copper + organic verdigris oxidation color at `(x, y)`
 * with extra patina accumulation along engraved seams/rivets (`creviceBias`).
 */
function sampleBrushedCopper(
  x: number,
  y: number,
  stage: 0 | 1 | 2 | 3,
  pal: CopperStagePalette,
  creviceBias: number,
  seed: number,
): RGB {
  // Fine horizontal satin-brushed metal streaks + diagonal metallic luster sheen
  const brushStreak = tileNoise(x * 0.5, y * 4, 8, seed + 7);
  const sheen = Math.sin(((x + y) / TILE_SIZE) * Math.PI * 2 + 0.6) * 0.5 + 0.5;
  const micro = (hash2i(x, y, seed + 13) - 0.5) * 10;

  let base = lerpRgb(pal.mid, pal.lit, brushStreak * 0.65 + sheen * 0.35);
  base = [base[0] + micro, base[1] + micro * 0.9, base[2] + micro * 0.85];

  if (stage === 0) {
    return base;
  }

  // Organic patchy verdigris patina mask biased toward seams, rivets, and grooves
  const patch = tileFbm(x, y, 4, 3, seed + 31);
  const speckle = tileNoise(x, y, 8, seed + 59);
  const oxScore = patch * 0.72 + speckle * 0.28 + creviceBias * 0.32;
  const threshold = 1.0 - pal.patinaCoverage;

  if (stage === 3) {
    // Fully oxidized rich turquoise bronze with subtle dark/bright mineral marbling
    return lerpRgb(pal.patinaMid, pal.patinaLit, brushStreak * 0.45 + patch * 0.55);
  }

  if (oxScore > threshold) {
    const blendT = Math.min(1, (oxScore - threshold) * 4.5);
    const patCol = lerpRgb(pal.patinaMid, pal.patinaLit, brushStreak * 0.4 + speckle * 0.6);
    return lerpRgb(base, patCol, blendT);
  }
  return base;
}

function paintCopperBlock(surf: PixelSurface, stage: 0 | 1 | 2 | 3): void {
  // Original satin-brushed red-copper plate with bevelled inset frame & 4 hammered brass corner rivets
  const pal = getCopperStagePalette(stage);
  const seed = 5800 + stage * 101;
  const rivets: Array<[number, number]> = [[4, 4], [27, 4], [4, 27], [27, 27]];

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      let rivetDist = 99;
      for (const [rx, ry] of rivets) {
        const d = Math.hypot(x - rx, y - ry);
        if (d < rivetDist) rivetDist = d;
      }

      const isOuterFrame = edge <= 2;
      const isGroove = edge === 3;
      const isInnerBevel = edge === 4;
      const creviceBias = (isGroove ? 0.85 : 0) + (rivetDist < 3.6 ? 0.65 : 0) + (edge <= 1 ? 0.35 : 0);

      let col = sampleBrushedCopper(x, y, stage, pal, creviceBias, seed);

      if (edge === 0) {
        col = lerpRgb(col, pal.dark, 0.78);
      } else if (edge === 1) {
        col = x + y < 32 ? lerpRgb(col, pal.spec, 0.52) : lerpRgb(col, pal.dark, 0.48);
      } else if (isGroove) {
        col = lerpRgb(col, stage >= 2 ? pal.patinaDark : pal.dark, 0.72);
      } else if (isInnerBevel) {
        col = x + y < 32 ? lerpRgb(col, pal.spec, 0.42) : lerpRgb(col, pal.dark, 0.32);
      } else if (!isOuterFrame) {
        // Subtle center brushed panel horizontal divider hairline
        if (y === 15) col = lerpRgb(col, pal.dark, 0.25);
        else if (y === 16) col = lerpRgb(col, pal.spec, 0.22);
      }

      // 4 crisp hammered corner rivets (2×2 relief with sunlit top-left speck)
      if (rivetDist <= 1.55) {
        const isTopLeft = rivets.some(([rx, ry]) => x <= rx && y <= ry && Math.hypot(x - rx, y - ry) <= 1.55);
        col = isTopLeft ? pal.rivetLit : pal.rivet;
      }

      surf.setRgb(x, y, col);
    }
  }
}

function paintCutCopper(surf: PixelSurface, stage: 0 | 1 | 2 | 3): void {
  // Original Art Deco Diamond / Lozenge Lattice Relief — unmistakable architectural craftsmanship!
  // Distinct from Minecraft's plain 2×2 grid: diagonal diamond chamfers, nested filigree lozenge,
  // stepped corner spandrels, and a hammered central floral-geometric brass stud.
  const pal = getCopperStagePalette(stage);
  const seed = 6200 + stage * 107;

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const dx = x - 15.5;
      const dy = y - 15.5;
      const manhattan = Math.abs(dx) + Math.abs(dy);

      const isOuterDiamondGroove = Math.abs(manhattan - 13.5) < 0.95;
      const isOuterDiamondHi = Math.abs(manhattan - 12.2) < 0.85;
      const isInnerDiamondGroove = Math.abs(manhattan - 7.5) < 0.85;
      const isInnerDiamondHi = Math.abs(manhattan - 6.3) < 0.8;
      const isCenterRosette = manhattan <= 3.1;
      const isAxisLine = (Math.abs(dx) < 0.65 || Math.abs(dy) < 0.65) && manhattan > 13.5 && edge > 1;

      const creviceBias =
        (isOuterDiamondGroove || isInnerDiamondGroove ? 0.95 : 0) +
        (isAxisLine ? 0.6 : 0) +
        (edge <= 1 ? 0.45 : 0);

      let col = sampleBrushedCopper(x, y, stage, pal, creviceBias, seed);

      // Subtle directional facet contrast between outer spandrel, middle band, and inner diamond
      if (manhattan > 13.5) {
        col = scaleRgb(col, 0.92);
      } else if (manhattan < 7.5) {
        col = scaleRgb(col, 1.07);
      }

      // Sculpted Art Deco outer perimeter frame
      if (edge === 0) {
        col = lerpRgb(col, pal.dark, 0.78);
      } else if (edge === 1) {
        col = x + y < 32 ? lerpRgb(col, pal.spec, 0.5) : lerpRgb(col, pal.dark, 0.45);
      }

      // Engraved Art Deco diamond relief chamfers (sunlit top-left, deep shaded bottom-right)
      if (isOuterDiamondGroove || isInnerDiamondGroove || isAxisLine) {
        col = lerpRgb(col, stage >= 2 ? pal.patinaDark : pal.dark, 0.74);
      } else if (isOuterDiamondHi || isInnerDiamondHi) {
        const sunlitFacet = (dx + dy) < 0;
        col = sunlitFacet
          ? lerpRgb(col, pal.spec, 0.56)
          : lerpRgb(col, pal.dark, 0.24);
      }

      // Corner stepped Art Deco decorative studs
      if ((x === 3 || x === 28) && (y === 3 || y === 28)) {
        col = pal.rivetLit;
      }

      // Central geometric copper/brass rosette stud
      if (isCenterRosette) {
        if (manhattan <= 1.2) {
          col = pal.rivetLit;
        } else if (dx + dy < 0) {
          col = lerpRgb(pal.rivet, pal.rivetLit, 0.65);
        } else {
          col = lerpRgb(pal.dark, pal.rivet, 0.55);
        }
      }

      surf.setRgb(x, y, col);
    }
  }
}

function paintLightningRod(surf: PixelSurface, active: boolean): void {
  // Brushed warm copper induction coil -> incandescent cyan-white plasma-copper glow when struck!
  const baseDark = active ? hexRgb(0x46b8e6) : hexRgb(0x7c361c);
  const baseMid = active ? hexRgb(0x9cf4ff) : hexRgb(0xcf6d42);
  const baseLit = active ? hexRgb(0xf4ffff) : hexRgb(0xf7b284);
  const coilGroove = active ? hexRgb(0x2890c9) : hexRgb(0x5c2714);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const cyl = 1 - Math.abs(x - 15.5) / 15.5;
      const coilBand = y % 4;
      const n = (hash2i(x, y, active ? 6701 : 6607) - 0.5) * 10;

      let col: RGB;
      if (coilBand === 0) {
        col = lerpRgb(coilGroove, baseMid, cyl * 0.45);
      } else if (coilBand === 1) {
        col = lerpRgb(baseMid, baseLit, 0.55 + cyl * 0.45);
      } else {
        col = lerpRgb(baseDark, baseMid, 0.35 + cyl * 0.65);
      }
      // Vertical polished cylindrical specular stripe
      if (x >= 11 && x <= 14) {
        col = lerpRgb(col, baseLit, active ? 0.72 : 0.42);
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n, 255);
    }
  }
}

function paintWaxOverlay(surf: PixelSurface): void {
  // Translucent warm golden honey-amber hexagonal honeycomb sheen pattern
  const amber = hexRgb(0xe89e1c);
  const honey = hexRgb(0xffd754);
  const sheen = hexRgb(0xfff7bd);

  surf.data.fill(0);
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const row = Math.floor(y / 8);
      const sx = wrapMod(x + (row % 2) * 4, 8) - 4;
      const sy = (y % 8) - 4;
      const hexDist = Math.max(Math.abs(sx) * 0.9 + Math.abs(sy) * 0.5, Math.abs(sy));
      if (hexDist >= 2.8 && hexDist <= 3.7) {
        const col = sy < 0 ? sheen : honey;
        surf.setRgb(x, y, col, 165);
      } else if (hexDist < 2.8) {
        surf.setRgb(x, y, amber, 56);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 4: "Artisanal Geo-Craft: Caves & Cliffs" Mineral & Crystal Textures (69..83)
// ---------------------------------------------------------------------------

function paintSmoothBasalt(surf: PixelSurface): void {
  // Dark charcoal-obsidian vertical columnar striations with subtle satin mineral sheen
  const crevice = hexRgb(0x161820);
  const darkBasalt = hexRgb(0x232630);
  const midBasalt = hexRgb(0x323644);
  const sheen = hexRgb(0x4d5368);
  const mica = hexRgb(0x6c7288);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Seamless vertical columnar flute waves + subtle basalt cleavage steps
      const sway = Math.sin((y / TILE_SIZE) * Math.PI * 4) * 0.85
        + (tileNoise(x, y, 4, 6907) - 0.5) * 1.4;
      const columnWave = Math.sin(((x + sway) / TILE_SIZE) * Math.PI * 12);
      const fineStriation = Math.sin(((x * 2 + sway * 0.5) / TILE_SIZE) * Math.PI * 16) * 0.5 + 0.5;
      const mineralFlow = tileFbm(x * 2, y * 0.5, 8, 2, 6917);
      const diagSheen = Math.sin(((x + y * 0.5) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;

      let col: RGB;
      if (columnWave < -0.68) {
        col = lerpRgb(crevice, darkBasalt, (columnWave + 1) / 0.32);
      } else if (columnWave > 0.62) {
        col = lerpRgb(midBasalt, sheen, ((columnWave - 0.62) / 0.38) * 0.72 + diagSheen * 0.28);
      } else {
        const t = (columnWave + 0.68) / 1.3;
        col = lerpRgb(darkBasalt, midBasalt, t * 0.7 + fineStriation * 0.3);
      }

      // Subtle mineral satin gloss & rare volcanic mica glints
      if (mineralFlow > 0.72) {
        col = lerpRgb(col, sheen, (mineralFlow - 0.72) * 1.6);
      }
      const speck = hash2i(x, y, 6947);
      if (speck > 0.955) {
        col = lerpRgb(col, mica, 0.7);
      } else if (speck < 0.06) {
        col = lerpRgb(col, crevice, 0.55);
      }
      const micro = (hash2i(x, y, 6959) - 0.5) * 7;
      surf.set(x, y, col[0] + micro, col[1] + micro, col[2] + micro * 1.1, 255);
    }
  }
}

function paintCalcite(surf: PixelSurface): void {
  // Creamy alabaster white limestone with warm pale-gold marble mineral veining
  const alabasterLit = hexRgb(0xfffcf5);
  const alabasterMid = hexRgb(0xf3ece0);
  const limestoneSoft = hexRgb(0xe4d9c7);
  const warmShadow = hexRgb(0xd2c3ab);
  const goldVein = hexRgb(0xc2a673);
  const deepGoldVein = hexRgb(0xa58654);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const fbm = tileFbm(x, y, 4, 3, 7001);
      const grain = tileFbm(x, y, 8, 2, 7013);
      const warp = (fbm - 0.5) * 6.5;

      // Seamless marble vein coordinates wrapping across both axes: (x + y) and (2x - y)
      const veinA = Math.abs(Math.sin(((x + y + warp) / TILE_SIZE) * Math.PI * 3));
      const veinB = Math.abs(Math.sin(((x * 2 - y + warp * 0.8) / TILE_SIZE) * Math.PI * 2));

      let col = fbm < 0.5
        ? lerpRgb(limestoneSoft, alabasterMid, fbm * 2)
        : lerpRgb(alabasterMid, alabasterLit, (fbm - 0.5) * 2);

      // Soft warm limestone mottling
      if (grain < 0.36) {
        col = lerpRgb(col, warmShadow, (0.36 - grain) * 1.3);
      }

      // Crisp pale-gold marble mineral veins with subtle ivory edge halo
      if (veinA < 0.11) {
        const core = 1 - veinA / 0.11;
        col = lerpRgb(goldVein, deepGoldVein, core * 0.65);
      } else if (veinA < 0.2) {
        const halo = 1 - (veinA - 0.11) / 0.09;
        col = lerpRgb(col, goldVein, halo * 0.45);
      } else if (veinB < 0.08) {
        const core = 1 - veinB / 0.08;
        col = lerpRgb(col, goldVein, core * 0.72);
      } else if (veinA > 0.2 && veinA < 0.27) {
        col = lerpRgb(col, alabasterLit, 0.55);
      }

      const micro = (hash2i(x, y, 7027) - 0.5) * 8;
      surf.set(x, y, col[0] + micro, col[1] + micro * 0.96, col[2] + micro * 0.88, 255);
    }
  }
}

function paintAmethystBlock(surf: PixelSurface): void {
  // Rich faceted lavender-violet geometric crystal planes with crisp pale-lilac specular bevels
  const deepCrevice = hexRgb(0x3a195e);
  const facetPalette: RGB[] = [
    hexRgb(0x632e9e),
    hexRgb(0x7c40bd),
    hexRgb(0x9558d6),
    hexRgb(0x7037ad),
    hexRgb(0xa86ce8),
    hexRgb(0x8447c7),
  ];
  const lilacBevel = hexRgb(0xdfbaff);
  const quartzGlint = hexRgb(0xfcf4ff);

  // Tileable geometric crystal facet centers + planar light orientations [sx, sy, paletteIdx, nx, ny]
  const seeds: Array<[number, number, number, number, number]> = [
    [4, 4, 0, -0.7, -0.7], [15, 3, 2, 0.3, -0.9], [26, 6, 4, -0.5, -0.8],
    [9, 13, 5, -0.8, 0.2], [20, 12, 1, 0.6, -0.5], [30, 15, 3, -0.3, 0.8],
    [3, 22, 4, -0.6, -0.6], [14, 21, 0, 0.5, 0.7], [25, 22, 2, -0.8, -0.4],
    [8, 29, 1, 0.2, -0.8], [19, 29, 5, -0.4, 0.6], [29, 28, 3, 0.7, -0.4],
  ];

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      let bestD = 9999;
      let secondD = 9999;
      let bestIdx = 0;
      let bestDx = 0;
      let bestDy = 0;

      for (let i = 0; i < seeds.length; i++) {
        const [sx, sy] = seeds[i];
        let dx = x - sx;
        let dy = y - sy;
        if (dx > TILE_SIZE * 0.5) dx -= TILE_SIZE;
        if (dx < -TILE_SIZE * 0.5) dx += TILE_SIZE;
        if (dy > TILE_SIZE * 0.5) dy -= TILE_SIZE;
        if (dy < -TILE_SIZE * 0.5) dy += TILE_SIZE;

        // Sharp angular diamond-hexagonal metric produces crisp cut-crystal planes
        const adx = Math.abs(dx);
        const ady = Math.abs(dy);
        const dist = Math.max(adx * 0.866 + ady * 0.5, ady) * 0.65 + (adx + ady) * 0.28;
        if (dist < bestD) {
          secondD = bestD;
          bestD = dist;
          bestIdx = i;
          bestDx = dx;
          bestDy = dy;
        } else if (dist < secondD) {
          secondD = dist;
        }
      }

      const [, , palIdx, fnx, fny] = seeds[bestIdx];
      const edgeDist = secondD - bestD;
      const planeSlope = (bestDx * fnx + bestDy * fny) * 0.055;
      const shimmer = Math.sin(((x - y) / TILE_SIZE) * Math.PI * 6) * 0.08;

      let col = facetPalette[palIdx];
      col = scaleRgb(col, 1.0 + planeSlope + shimmer);

      if (edgeDist < 0.55) {
        // Sharp crystal cleavage ridge: sunlit top-left edges flash pale-lilac, shadow edges deepen
        col = (bestDx + bestDy < 0)
          ? lerpRgb(col, lilacBevel, 0.78)
          : lerpRgb(col, deepCrevice, 0.72);
      } else if (edgeDist < 1.35) {
        // Crisp faceted specular chamfer right inside each crystal plane
        col = (bestDx + bestDy < 1.2)
          ? lerpRgb(col, lilacBevel, 0.42)
          : lerpRgb(col, deepCrevice, 0.25);
      }

      // Subtle crystalline diamond glints along high-facet corners
      const glintNoise = hash2i(x, y, 7109);
      if (edgeDist < 1.0 && (bestDx + bestDy < -1.5) && glintNoise > 0.68) {
        col = lerpRgb(col, quartzGlint, 0.82);
      }

      const micro = (hash2i(x, y, 7121) - 0.5) * 6;
      surf.set(x, y, col[0] + micro, col[1] + micro * 0.85, col[2] + micro * 1.1, 255);
    }
  }
}

function paintBuddingAmethyst(surf: PixelSurface, amethystBase: PixelSurface): void {
  // Amethyst block inset with distinct luminous white-lilac star/diamond crystal growth cores
  // so players immediately recognize Budding Amethyst inside dark geodes!
  surf.fillFrom(amethystBase);

  const deepSocket = hexRgb(0x280e4a);
  const darkPlum = hexRgb(0x471b78);
  const lilacGlow = hexRgb(0xc788ff);
  const paleStar = hexRgb(0xf0dcff);
  const pureCore = hexRgb(0xffffff);

  const cx = 15.5;
  const cy = 15.5;

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = Math.abs(x - cx);
      const dy = Math.abs(y - cy);
      const diagDist = Math.abs(dx - dy);
      const radial = Math.hypot(dx, dy);
      const manhattan = dx + dy;

      // Dark royal-plum framing socket right around the star & diagonal X-cracks for unmistakable contrast
      const inDiagSocket = diagDist < 1.85 && radial > 3.2 && radial < 13.5;
      const inAxisSocket = (dx < 2.2 || dy < 2.2) && radial < 10.8;
      const inCenterSocket = manhattan < 6.5;

      if (inCenterSocket || inAxisSocket || inDiagSocket) {
        surf.blend(x, y, deepSocket, 0.62);
      }

      // Luminous 4-point cardinal crystal star + radiant diagonal growth rays
      const isCoreDiamond = manhattan <= 3.1;
      const isCardinalRay = ((dx <= 1.05 && dy <= 9.2) || (dy <= 1.05 && dx <= 9.2))
        && (dx * 1.6 + dy <= 10.2 && dy * 1.6 + dx <= 10.2);
      const isDiagRay = diagDist <= 0.72 && radial >= 2.2 && radial <= 11.8;

      if (isCoreDiamond) {
        const col = manhattan <= 1.35 ? pureCore : paleStar;
        surf.setRgb(x, y, col);
      } else if (isCardinalRay) {
        const tipFade = Math.max(0, 1 - radial / 10.0);
        const col = tipFade > 0.45
          ? lerpRgb(paleStar, pureCore, (tipFade - 0.45) / 0.55)
          : lerpRgb(lilacGlow, paleStar, tipFade / 0.45);
        surf.setRgb(x, y, col);
      } else if (isDiagRay) {
        const tipFade = Math.max(0, 1 - radial / 12.2);
        const col = lerpRgb(lilacGlow, paleStar, 0.35 + tipFade * 0.65);
        surf.setRgb(x, y, col);
      }

      // Crisp dark amethyst border framing the tile edge so budding blocks stand out from regular amethyst
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.blend(x, y, darkPlum, 0.55);
      }
    }
  }

  // 4 smaller bright crystal sprout diamond pips at the corners of the X growth seams
  const cornerNodes: Array<[number, number]> = [[5, 5], [26, 5], [5, 26], [26, 26]];
  for (const [nx, ny] of cornerNodes) {
    surf.setRgb(nx, ny, pureCore);
    surf.setWrap(nx - 1, ny, lilacGlow);
    surf.setWrap(nx + 1, ny, lilacGlow);
    surf.setWrap(nx, ny - 1, lilacGlow);
    surf.setWrap(nx, ny + 1, lilacGlow);
  }
}

function paintAmethystCrystal(surf: PixelSurface): void {
  // Radiant layered violet-to-quartz prism spire texture for 3D buds & clusters
  // y=31 (v=0 bottom base) = deep royal amethyst -> y=0 (v=1 tip) = luminous quartz white!
  const baseViolet = hexRgb(0x4a1d7d);
  const midViolet = hexRgb(0x803fd1);
  const brightOrchid = hexRgb(0xb878f5);
  const paleLilac = hexRgb(0xe8ccff);
  const quartzTip = hexRgb(0xffffff);

  for (let y = 0; y < TILE_SIZE; y++) {
    // tipT = 0 at crystal base (y=31), 1 at crystal apex (y=0)
    const tipT = 1 - y / (TILE_SIZE - 1);

    for (let x = 0; x < TILE_SIZE; x++) {
      // 4 crisp vertical faceted prism planes across X with alternating face brightness
      const facetIdx = Math.floor(x / 8);
      const localX = x % 8;
      const facetShade = facetIdx === 1 ? 1.12 : facetIdx === 2 ? 0.94 : facetIdx === 0 ? 1.04 : 0.88;

      // Subtle upward-pointing chevron mineral growth striations inside the prism
      const chevronY = y + Math.abs(x - 15.5) * 0.45;
      const growthBand = Math.sin((chevronY / TILE_SIZE) * Math.PI * 10) * 0.08;
      const t = Math.max(0, Math.min(1, tipT + growthBand));

      let col: RGB;
      if (t < 0.35) {
        col = lerpRgb(baseViolet, midViolet, t / 0.35);
      } else if (t < 0.72) {
        col = lerpRgb(midViolet, brightOrchid, (t - 0.35) / 0.37);
      } else if (t < 0.9) {
        col = lerpRgb(brightOrchid, paleLilac, (t - 0.72) / 0.18);
      } else {
        col = lerpRgb(paleLilac, quartzTip, (t - 0.9) / 0.1);
      }

      col = scaleRgb(col, facetShade);

      // Crisp specular highlight ridge running up each prism facet seam
      if (localX === 0 || localX === 7) {
        col = localX === 0
          ? lerpRgb(col, quartzTip, 0.38 + tipT * 0.4)
          : lerpRgb(col, baseViolet, 0.28 * (1 - tipT * 0.5));
      }

      // Sparkling internal quartz star-glints near upper crystal spire
      const sparkle = hash2i(x, y, 7307);
      if (sparkle > 0.95 && tipT > 0.35) {
        col = lerpRgb(col, quartzTip, 0.85);
      }

      surf.setRgb(x, y, col, 255);
    }
  }
}

function paintCaveVines(surf: PixelSurface, lit: boolean): void {
  // Transparent-background hanging artisanal cave-moss tendrils with delicate leaf lobes;
  // when `lit === true`, adorned with radiant warm glowing golden-amber Glow Berries!
  const stemDark = hexRgb(0x1f4723);
  const stemMid = hexRgb(0x356e34);
  const leafDark = hexRgb(0x2d6630);
  const leafMid = hexRgb(0x4c9642);
  const leafBright = hexRgb(0x7cc957);
  const leafSun = hexRgb(0xa8e072);

  surf.data.fill(0);

  // 1. Seamlessly vertically-wrapping main sinuous hanging stem + secondary slender tendril
  for (let y = 0; y < TILE_SIZE; y++) {
    const phase = (y / TILE_SIZE) * Math.PI * 2;
    const mainX = Math.round(15.5 + Math.sin(phase) * 2.6);
    const stemVar = 0.92 + hash2i(mainX, y, 7403) * 0.18;
    surf.setRgb(mainX, y, scaleRgb(stemMid, stemVar), 255);
    surf.setRgb(mainX + 1, y, scaleRgb(y % 3 === 0 ? leafMid : stemDark, stemVar), 255);
    if (y % 4 === 0) {
      surf.setRgb(mainX - 1, y, scaleRgb(leafBright, stemVar), 255);
    }

    // Secondary delicate moss curl weaving around the primary stem
    const subX = Math.round(15.5 + Math.cos(phase + 0.9) * 5.8);
    if (y % 2 === 0 || Math.abs(subX - mainX) > 2) {
      surf.setRgb(subX, y, scaleRgb(y % 3 === 0 ? leafBright : stemDark, stemVar), 255);
    }
  }

  // 2. Delicate artisanal hanging moss-leaf lobes along both sides of the vines
  const leaves: Array<[number, number, number, number]> = [
    [11, 3, -1, 3], [21, 5, 1, 3], [9, 10, -1, 4], [22, 12, 1, 3],
    [12, 16, -1, 3], [20, 19, 1, 4], [10, 23, -1, 3], [23, 26, 1, 3],
    [13, 29, -1, 3], [19, 2, 1, 2],
  ];

  for (const [lx, ly, dir, rad] of leaves) {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        // Drooping teardrop leaf silhouette curving gently downward
        const skewY = dy - dx * dir * 0.35;
        const d = Math.hypot(dx * 0.95, skewY * 1.15);
        if (d <= rad - 0.25) {
          const px = lx + dx;
          const py = wrapMod(ly + dy, TILE_SIZE);
          let col: RGB;
          if (dy < 0 && dx * dir <= 0) {
            col = leafSun;
          } else if (dy <= 0) {
            col = leafBright;
          } else if (dy === 1) {
            col = leafMid;
          } else {
            col = leafDark;
          }
          // Subtle sunlit midrib highlight & organic botanical surface variation
          if (Math.abs(skewY) < 0.65 && dx * dir >= -1 && dx * dir <= 1) {
            col = lerpRgb(col, leafSun, 0.45);
          }
          const leafGrain = (hash2i(px, py, 7417) - 0.5) * 14;
          surf.set(px, py, col[0] + leafGrain * 0.7, col[1] + leafGrain, col[2] + leafGrain * 0.6, 255);
        }
      }
    }
  }

  // 3. Radiant warm glowing golden-amber Glow Berries for CAVE_VINES_LIT
  if (lit) {
    const amberRim = hexRgb(0xc96410);
    const berryGold = hexRgb(0xffb82e);
    const berryBright = hexRgb(0xffe670);
    const berryCore = hexRgb(0xfffce0);
    const calyx = hexRgb(0x3f7d36);

    const berries: Array<[number, number, number]> = [
      [10, 8, 2.5],
      [21, 14, 2.7],
      [12, 22, 2.6],
      [19, 27, 2.3],
    ];

    for (const [bx, by, br] of berries) {
      // Tiny green leafy calyx cap on top of each hanging berry
      surf.setRgb(bx, wrapMod(by - 3, TILE_SIZE), calyx, 255);
      surf.setRgb(bx - 1, wrapMod(by - 2, TILE_SIZE), leafBright, 255);
      surf.setRgb(bx + 1, wrapMod(by - 2, TILE_SIZE), calyx, 255);

      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const d = Math.hypot(dx, dy * 0.94);
          if (d <= br) {
            const px = bx + dx;
            const py = wrapMod(by + dy, TILE_SIZE);
            let col: RGB;
            if (d <= br * 0.45 && dx <= 0 && dy <= 0) {
              col = berryCore;
            } else if (dy < 0 || dx < 0) {
              col = lerpRgb(berryGold, berryBright, 0.65);
            } else if (d > br * 0.78) {
              col = amberRim;
            } else {
              col = berryGold;
            }
            surf.setRgb(px, py, col, 255);
          }
        }
      }
      // Incandescent white-gold berry shine dot
      surf.setRgb(bx - 1, wrapMod(by - 1, TILE_SIZE), berryCore, 255);
    }
  }
}

function paintDripstoneBlock(surf: PixelSurface): void {
  // Warm earthy travertine-ochre sedimentary karst rock with horizontal mineral layers & drip etchings
  const fissure = hexRgb(0x4c3b2e);
  const darkOchre = hexRgb(0x6c5442);
  const midTravertine = hexRgb(0x8f725a);
  const warmLimestone = hexRgb(0xae9177);
  const chalkyCrest = hexRgb(0xcab39a);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 7603) - 0.5) * 4.2;
      // Undulating horizontal karst sedimentary bands
      const strata = Math.sin(((y + warp) / TILE_SIZE) * Math.PI * 8);
      // Faint vertical karst mineral water-drip streaks
      const dripStreak = Math.sin(((x + tileNoise(x, y, 4, 7607) * 2) / TILE_SIZE) * Math.PI * 10) * 0.5 + 0.5;
      const grain = tileFbm(x, y, 8, 2, 7621);

      let col: RGB;
      if (strata < -0.72) {
        col = lerpRgb(fissure, darkOchre, (strata + 1) / 0.28);
      } else if (strata > 0.66) {
        col = lerpRgb(warmLimestone, chalkyCrest, (strata - 0.66) / 0.34 * 0.75);
      } else {
        const t = (strata + 0.72) / 1.38;
        col = t < 0.5
          ? lerpRgb(darkOchre, midTravertine, t * 2)
          : lerpRgb(midTravertine, warmLimestone, (t - 0.5) * 2);
      }

      // Vertical water-etched travertine sheen & porous karst vug micro-specks
      col = lerpRgb(col, warmLimestone, dripStreak * 0.16);
      const vug = hash2i(x, y, 7639);
      if (vug < 0.055) {
        col = lerpRgb(col, fissure, 0.58);
      } else if (vug > 0.94) {
        col = lerpRgb(col, chalkyCrest, 0.52);
      }
      const micro = (grain - 0.5) * 14;
      surf.set(x, y, col[0] + micro, col[1] + micro * 0.92, col[2] + micro * 0.84, 255);
    }
  }
}

function paintPointedDripstone(surf: PixelSurface): void {
  // Fluted mineral stalactite/stalagmite grain with wet travertine vertical ridges & calcite accretion rings
  const fluteShadow = hexRgb(0x554233);
  const warmOchre = hexRgb(0x846953);
  const fluteRidge = hexRgb(0xa88b72);
  const mineralSheen = hexRgb(0xd1bca6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Seamless vertical fluted mineral ridges formed by millennia of cave water drips
      const sway = Math.sin((y / TILE_SIZE) * Math.PI * 2) * 0.7;
      const flute = Math.sin(((x + sway) / TILE_SIZE) * Math.PI * 10);
      // Horizontal calcium-carbonate mineral accretion growth rings
      const growthRing = Math.sin(((y + tileNoise(x, y, 4, 7703) * 2.2) / TILE_SIZE) * Math.PI * 12) * 0.5 + 0.5;
      const fineGrain = (tileFbm(x, y, 8, 2, 7717) - 0.5) * 12;

      let col: RGB;
      if (flute < -0.52) {
        col = lerpRgb(fluteShadow, warmOchre, (flute + 1) / 0.48);
      } else if (flute > 0.52) {
        col = lerpRgb(fluteRidge, mineralSheen, ((flute - 0.52) / 0.48) * 0.72);
      } else {
        col = lerpRgb(warmOchre, fluteRidge, (flute + 0.52) / 1.04);
      }

      // Subtle glossy wet mineral banding along accretion rings
      if (growthRing > 0.78) {
        col = lerpRgb(col, mineralSheen, (growthRing - 0.78) * 1.4);
      } else if (growthRing < 0.16) {
        col = lerpRgb(col, fluteShadow, (0.16 - growthRing) * 1.6);
      }

      surf.set(x, y, col[0] + fineGrain, col[1] + fineGrain * 0.92, col[2] + fineGrain * 0.85, 255);
    }
  }
}

function paintSnowBlock(surf: PixelSurface): void {
  // Dense alpine snow with smooth wind-packed glacier billows & cool icy micro-sparkles
  const glacierShade = hexRgb(0xc8ddf0);
  const packedSnow = hexRgb(0xe4f0fa);
  const brightSnow = hexRgb(0xf4f9ff);
  const iceSparkle = hexRgb(0xffffff);
  const cyanGlint = hexRgb(0xbcebff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Smooth wind-packed alpine snowdrifts
      const drift = tileFbm(x, y, 4, 2, 7817);
      const wave = Math.sin(((x + y * 1.5 + drift * 4) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const t = drift * 0.65 + wave * 0.35;

      let col = t < 0.45
        ? lerpRgb(glacierShade, packedSnow, t / 0.45)
        : lerpRgb(packedSnow, brightSnow, (t - 0.45) / 0.55);

      // Crisp dense surface micro-grain + occasional cool icy sparkles
      const speck = hash2i(x, y, 7829);
      if (speck > 0.945) {
        col = iceSparkle;
      } else if (speck > 0.91) {
        col = lerpRgb(col, cyanGlint, 0.58);
      } else if (speck < 0.08) {
        col = lerpRgb(col, glacierShade, 0.42);
      }

      surf.setRgb(x, y, col, 255);
    }
  }
}

function paintPowderSnow(surf: PixelSurface): void {
  // Visibly airier, powdery frothy snowdrift texture — subtly lighter & fluffier grain
  // than dense Snow Block so observant mountain explorers can spot treacherous drifts!
  const airyDimple = hexRgb(0xd4e6f5);
  const powderBase = hexRgb(0xedf6fd);
  const frothCrest = hexRgb(0xf9fdff);
  const snowFluff = hexRgb(0xffffff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Higher-frequency frothy aerated puffs instead of smooth glacier billows
      const puffA = tileFbm(x, y, 8, 3, 7907);
      const puffB = tileNoise(x, y, 16, 7919);
      const froth = puffA * 0.58 + puffB * 0.42;

      let col = froth < 0.38
        ? lerpRgb(airyDimple, powderBase, froth / 0.38)
        : froth < 0.72
          ? lerpRgb(powderBase, frothCrest, (froth - 0.38) / 0.34)
          : lerpRgb(frothCrest, snowFluff, (froth - 0.72) / 0.28);

      // Delicate aerated powdery stipples (soft tiny pinpricks & fluffy bright tufts)
      const stipple = hash2i(x, y, 7933);
      if (stipple > 0.84) {
        col = snowFluff;
      } else if (stipple < 0.14) {
        col = lerpRgb(col, airyDimple, 0.52);
      }

      surf.setRgb(x, y, col, 255);
    }
  }

  // Hand-placed tiny frothy snowflake-tuft dimples (subtle 3-px airy fluff marks)
  const tufts: Array<[number, number]> = [
    [5, 6], [17, 4], [27, 9], [10, 15], [22, 16], [4, 24], [15, 25], [27, 27],
  ];
  for (const [tx, ty] of tufts) {
    surf.setWrap(tx, ty, airyDimple);
    surf.setWrap(tx - 1, ty - 1, snowFluff);
    surf.setWrap(tx + 1, ty, frothCrest);
    surf.setWrap(tx, ty + 1, snowFluff);
  }
}

function paintCandle(surf: PixelSurface, variant: 'wax' | 'amethyst' | 'verdigris' | 'crimson'): void {
  // Smooth artisanal dipped wax cylinders with subtle top-drip shading & woven wick accent
  const palettes: Record<
    'wax' | 'amethyst' | 'verdigris' | 'crimson',
    { rim: RGB; lit: RGB; mid: RGB; shade: RGB; base: RGB; seed: number }
  > = {
    wax: {
      rim: hexRgb(0xfff4d6),
      lit: hexRgb(0xf5dfac),
      mid: hexRgb(0xe2be74),
      shade: hexRgb(0xbf9347),
      base: hexRgb(0x966d2d),
      seed: 8009,
    },
    amethyst: {
      rim: hexRgb(0xebd4ff),
      lit: hexRgb(0xc28af2),
      mid: hexRgb(0x9552d4),
      shade: hexRgb(0x6d30a8),
      base: hexRgb(0x4b1d78),
      seed: 8111,
    },
    verdigris: {
      rim: hexRgb(0xb8f5e5),
      lit: hexRgb(0x74cfb9),
      mid: hexRgb(0x45a391),
      shade: hexRgb(0x2a756a),
      base: hexRgb(0x1b524c),
      seed: 8209,
    },
    crimson: {
      rim: hexRgb(0xffb5a3),
      lit: hexRgb(0xe86458),
      mid: hexRgb(0xc43230),
      shade: hexRgb(0x911d22),
      base: hexRgb(0x631118),
      seed: 8311,
    },
  };

  const pal = palettes[variant];
  const wickDark = hexRgb(0x2b2420);
  const wickTwine = hexRgb(0x6b5c4e);

  // Scalloped hand-dipped wax drip profile along top rim (y = 4..13)
  const dripDepth: number[] = new Array(TILE_SIZE);
  for (let x = 0; x < TILE_SIZE; x++) {
    const lobeA = Math.sin((x / TILE_SIZE) * Math.PI * 8 + 0.6) * 2.6;
    const lobeB = Math.cos((x / TILE_SIZE) * Math.PI * 14) * 1.1;
    dripDepth[x] = Math.max(4, Math.min(13, Math.round(7.4 + lobeA + lobeB)));
  }

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Smooth cylindrical curvature shading across X
      const cyl = 1 - Math.abs(x - 15.5) / 15.5;
      const dipBand = Math.sin((y / TILE_SIZE) * Math.PI * 10) * 0.05;
      const waxGrain = (tileNoise(x, y, 8, pal.seed) - 0.5) * 0.08;
      const depth = dripDepth[x];

      let col: RGB;
      if (y === 0) {
        // Creamy top melted wax rim
        col = lerpRgb(pal.lit, pal.rim, 0.55 + cyl * 0.45);
      } else if (y === 1) {
        col = lerpRgb(pal.mid, pal.rim, 0.35 + cyl * 0.55);
      } else if (y < depth) {
        // Glossy top-dipped wax overflow curtain
        const isDripTip = y >= depth - 2;
        col = isDripTip
          ? lerpRgb(pal.lit, pal.rim, 0.45 + cyl * 0.35)
          : lerpRgb(pal.mid, pal.lit, 0.4 + cyl * 0.5 + dipBand);
      } else {
        // Smooth hand-dipped candle shaft with warm bottom shading
        const botFactor = y > 26 ? (y - 26) / 6 : 0;
        col = lerpRgb(pal.shade, pal.lit, 0.28 + cyl * 0.62 + dipBand + waxGrain);
        if (y === depth) {
          // Soft cast shadow directly beneath wax drip bead
          col = lerpRgb(col, pal.base, 0.38);
        } else if (botFactor > 0) {
          col = lerpRgb(col, pal.base, botFactor * 0.45);
        }
      }

      // Soft vertical candle wax specular sheen stripe
      if (x >= 10 && x <= 13 && y > 1 && y < 29) {
        col = lerpRgb(col, pal.rim, 0.24);
      }

      // Woven twisted wick accent centered at very top rim (for cube/top UV sampling)
      if ((x === 15 || x === 16) && y <= 2) {
        col = (x + y) % 2 === 0 ? wickDark : wickTwine;
      }

      surf.setRgb(x, y, col, 255);
    }
  }
}

// ---------------------------------------------------------------------------
// 48×48 Isometric Miniature Block Icon Renderer
// ---------------------------------------------------------------------------

function shadeCanvas(src: HTMLCanvasElement, brightness: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = clampByte(d[i] * brightness);
    d[i + 1] = clampByte(d[i + 1] * brightness);
    d[i + 2] = clampByte(d[i + 2] * brightness);
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/** Draws a textured 3D isometric box with custom vertical height `vScale` (0..1). */
function drawIsoBox(
  ctx: CanvasRenderingContext2D,
  topTex: HTMLCanvasElement,
  leftTex: HTMLCanvasElement,
  rightTex: HTMLCanvasElement,
  vScale = 1.0,
  hScale = 1.0,
  yOffset = 0,
): void {
  const cx = 24;
  const w = 17.5 * hScale;
  const h = 9.5 * hScale;
  const v = 19.5 * vScale;
  const cy = 24 + (19.5 - v) * 0.5 + yOffset;
  const inv = 1 / TILE_SIZE;

  // Top face
  ctx.save();
  ctx.setTransform(w * inv, h * inv, -w * inv, h * inv, cx, cy - 2 * h);
  ctx.drawImage(topTex, 0, 0);
  ctx.restore();

  // Left face
  ctx.save();
  ctx.setTransform(w * inv, h * inv, 0, v * inv, cx - w, cy - h);
  ctx.drawImage(leftTex, 0, 0);
  ctx.restore();

  // Right face
  ctx.save();
  ctx.setTransform(w * inv, -h * inv, 0, v * inv, cx, cy);
  ctx.drawImage(rightTex, 0, 0);
  ctx.restore();

  // Crisp subtle top-front bevel rim
  ctx.strokeStyle = 'rgba(255, 250, 236, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - w, cy - h);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx + w, cy - h);
  ctx.stroke();
}

/**
 * Draws a crisp L-shaped 3D isometric Stair block from two non-overlapping isometric
 * prisms (full bottom half-slab + upper rear step) so Stairs are instantly distinct
 * from Cubes and Slabs in the 48×48 hotbar and Creative catalog.
 */
function drawIsoStair(
  ctx: CanvasRenderingContext2D,
  topTex: HTMLCanvasElement,
  leftTex: HTMLCanvasElement,
  rightTex: HTMLCanvasElement,
): void {
  const cx = 24;
  const cy = 24;
  const w = 17.5;
  const h = 9.5;
  const vFull = 19.5;
  const vHalf = vFull * 0.5;
  const inv = 1 / TILE_SIZE;

  // 1. Lower full-width base slab (occupies y = bottom..mid)
  const baseCy = cy + vHalf;
  // Front-lower step top shelf (front half of diamond)
  ctx.save();
  ctx.setTransform(w * inv, h * inv, -w * inv, h * inv, cx, baseCy - 2 * h);
  ctx.drawImage(topTex, 0, 0);
  ctx.restore();

  // Left lower face (full width, half height)
  ctx.save();
  ctx.setTransform(w * inv, h * inv, 0, vHalf * inv, cx - w, baseCy - h);
  ctx.drawImage(leftTex, 0, 0, TILE_SIZE, TILE_SIZE / 2, 0, 0, TILE_SIZE, TILE_SIZE);
  ctx.restore();

  // Right lower face (full width, half height)
  ctx.save();
  ctx.setTransform(w * inv, -h * inv, 0, vHalf * inv, cx, baseCy);
  ctx.drawImage(rightTex, 0, 0, TILE_SIZE, TILE_SIZE / 2, 0, 0, TILE_SIZE, TILE_SIZE);
  ctx.restore();

  // 2. Upper rear step prism sitting on the back-right half (along the +w,+h -> -w,+h back strip)
  // Upper step top face (half depth along (-w,+h) axis -> back half of the top diamond!)
  ctx.save();
  ctx.setTransform(w * inv, h * inv, -w * 0.5 * inv, h * 0.5 * inv, cx, cy - 2 * h);
  ctx.drawImage(topTex, 0, 0, TILE_SIZE, TILE_SIZE / 2, 0, 0, TILE_SIZE, TILE_SIZE);
  ctx.restore();

  // Upper step riser face facing front-left (width = w, height = vHalf)
  ctx.save();
  ctx.setTransform(w * inv, h * inv, 0, vHalf * inv, cx - w * 0.5, cy - 1.5 * h);
  ctx.drawImage(leftTex, 0, 0, TILE_SIZE, TILE_SIZE / 2, 0, 0, TILE_SIZE, TILE_SIZE);
  ctx.restore();

  // Upper step right cheek face (half width along (+w,-h), height = vHalf)
  ctx.save();
  ctx.setTransform(w * 0.5 * inv, -h * 0.5 * inv, 0, vHalf * inv, cx + w * 0.5, cy - 0.5 * h);
  ctx.drawImage(rightTex, 0, 0, TILE_SIZE / 2, TILE_SIZE / 2, 0, 0, TILE_SIZE, TILE_SIZE);
  ctx.restore();

  // Crisp bevel highlights on both step edges
  ctx.strokeStyle = 'rgba(255, 250, 236, 0.3)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.5, cy - 1.5 * h);
  ctx.lineTo(cx + w * 0.5, cy - 0.5 * h);
  ctx.lineTo(cx + w, cy - h);
  ctx.moveTo(cx - w, baseCy - h);
  ctx.lineTo(cx, baseCy);
  ctx.lineTo(cx + w, baseCy - h);
  ctx.stroke();
}

/**
 * Paints a crisp golden hexagonal honeycomb badge in the top-right corner of
 * every Waxed Copper icon so players immediately distinguish Waxed vs Unwaxed!
 */
function drawWaxedBadge(ctx: CanvasRenderingContext2D): void {
  const bx = 39.5;
  const by = 8.5;
  const r = 6.5;

  const traceHex = (cx: number, cy: number, rad: number) => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 6;
      const px = cx + Math.cos(a) * rad;
      const py = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // Drop shadow for crisp separation over oxidized teal or bright copper
  ctx.save();
  ctx.fillStyle = 'rgba(18, 12, 6, 0.68)';
  traceHex(bx + 0.5, by + 1, r + 1.1);
  ctx.fill();

  // Rich golden honeycomb fill
  ctx.fillStyle = '#f5b82e';
  traceHex(bx, by, r);
  ctx.fill();

  // Warm honey inner highlight facet
  ctx.fillStyle = '#ffe578';
  traceHex(bx - 0.6, by - 0.6, r * 0.62);
  ctx.fill();

  // Glossy wax sparkle dot
  ctx.fillStyle = '#fffbe0';
  ctx.fillRect(Math.round(bx - 2), Math.round(by - 3), 2, 2);

  // Crisp burnt-amber hexagon outline
  ctx.strokeStyle = '#7c4408';
  ctx.lineWidth = 1.25;
  traceHex(bx, by, r);
  ctx.stroke();
  ctx.restore();
}

/** Bespoke original 48×48 icons for Phase 3 Copper items & tools (100..105). */
function drawCopperItemIcon(ctx: CanvasRenderingContext2D, blockId: BlockId): boolean {
  if (blockId === BlockId.RAW_COPPER) {
    // Faceted raw copper mineral nugget cluster inlaid with turquoise patina flecks
    const chunks: Array<[number, number, number, number, string]> = [
      [11, 20, 26, 16, '#84381c'],
      [14, 15, 20, 18, '#c9663c'],
      [17, 11, 13, 12, '#e88b5a'],
      [19, 13, 6, 5, '#fcc194'],
      [9, 25, 9, 10, '#b55630'],
      [29, 24, 9, 11, '#9c4624'],
      [16, 31, 15, 7, '#a84f2b'],
      // Natural turquoise patina mineral pockets
      [26, 16, 7, 7, '#3c8f7f'],
      [27, 17, 4, 4, '#7be0c8'],
      [13, 27, 6, 5, '#469e8c'],
      [14, 28, 3, 2, '#88ebcf'],
      [22, 28, 5, 4, '#50ad9a'],
    ];
    for (const [x, y, rw, rh, col] of chunks) {
      ctx.fillStyle = col;
      ctx.fillRect(x, y, rw, rh);
    }
    return true;
  }

  if (blockId === BlockId.COPPER_INGOT) {
    // Bevelled stamped isometric copper bullion bar
    // Shadow
    ctx.fillStyle = 'rgba(20, 12, 8, 0.35)';
    ctx.beginPath();
    ctx.moveTo(8, 30);
    ctx.lineTo(28, 40);
    ctx.lineTo(42, 30);
    ctx.lineTo(22, 20);
    ctx.closePath();
    ctx.fill();

    // Right shaded side
    ctx.fillStyle = '#873d22';
    ctx.beginPath();
    ctx.moveTo(26, 37);
    ctx.lineTo(40, 27);
    ctx.lineTo(38, 19);
    ctx.lineTo(26, 28);
    ctx.closePath();
    ctx.fill();

    // Left warm side
    ctx.fillStyle = '#b55934';
    ctx.beginPath();
    ctx.moveTo(8, 27);
    ctx.lineTo(26, 37);
    ctx.lineTo(26, 28);
    ctx.lineTo(10, 19);
    ctx.closePath();
    ctx.fill();

    // Top gleaming satin-brushed copper face
    ctx.fillStyle = '#e68c5c';
    ctx.beginPath();
    ctx.moveTo(10, 19);
    ctx.lineTo(26, 28);
    ctx.lineTo(38, 19);
    ctx.lineTo(22, 11);
    ctx.closePath();
    ctx.fill();

    // Specular ridge & artisanal recessed ingot stamp
    ctx.fillStyle = '#fcc99e';
    ctx.beginPath();
    ctx.moveTo(13, 18.5);
    ctx.lineTo(22, 13);
    ctx.lineTo(33, 18.5);
    ctx.lineTo(24, 23);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#9e4726';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(18, 19);
    ctx.lineTo(24, 15.5);
    ctx.lineTo(29, 18.5);
    ctx.lineTo(23, 21.5);
    ctx.closePath();
    ctx.stroke();
    return true;
  }

  if (blockId === BlockId.HONEYCOMB) {
    // Luminous 4-cell hexagonal golden wax comb cluster with warm honey aura
    const grad = ctx.createRadialGradient(24, 24, 3, 24, 24, 20);
    grad.addColorStop(0, 'rgba(255, 224, 102, 0.52)');
    grad.addColorStop(1, 'rgba(232, 148, 24, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    const drawHexCell = (hx: number, hy: number, rad: number) => {
      const path = () => {
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          const px = hx + Math.cos(a) * rad;
          const py = hy + Math.sin(a) * rad;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      };
      ctx.fillStyle = '#c2740c';
      path();
      ctx.fill();
      ctx.fillStyle = '#f5b626';
      ctx.save();
      ctx.translate(0, -0.5);
      path();
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#ffe578';
      ctx.fillRect(Math.round(hx - 3), Math.round(hy - 4), 5, 5);
      ctx.fillStyle = '#fffbe0';
      ctx.fillRect(Math.round(hx - 3), Math.round(hy - 4), 2, 2);
      ctx.strokeStyle = '#7c4506';
      ctx.lineWidth = 1.4;
      path();
      ctx.stroke();
    };

    drawHexCell(18, 17, 8.5);
    drawHexCell(31, 18, 8.5);
    drawHexCell(17, 30, 8.5);
    drawHexCell(30, 31, 8.5);
    return true;
  }

  if (blockId === BlockId.COPPER_AXE) {
    // Artisanal curved bronze-copper woodsman's axe with brass ferrule
    // Diagonal turned walnut handle
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#472a16';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(10, 39);
    ctx.lineTo(35, 13);
    ctx.stroke();
    ctx.strokeStyle = '#8c5a30';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(10, 39);
    ctx.lineTo(35, 13);
    ctx.stroke();

    // Forged curved crescent copper axe head
    ctx.fillStyle = '#843b20';
    ctx.beginPath();
    ctx.moveTo(22, 11);
    ctx.quadraticCurveTo(35, 6, 40, 18);
    ctx.quadraticCurveTo(39, 29, 28, 30);
    ctx.lineTo(25, 22);
    ctx.lineTo(30, 17);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#d46e42';
    ctx.beginPath();
    ctx.moveTo(23, 12);
    ctx.quadraticCurveTo(34, 8, 38, 18);
    ctx.quadraticCurveTo(37, 27, 29, 28);
    ctx.lineTo(26, 21);
    ctx.lineTo(31, 16);
    ctx.closePath();
    ctx.fill();

    // Honed bright copper cutting edge
    ctx.strokeStyle = '#fdd0a6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(28, 10);
    ctx.quadraticCurveTo(39, 13, 37, 26);
    ctx.stroke();

    // Riveted brass collar socket
    ctx.fillStyle = '#e6be64';
    ctx.fillRect(28, 14, 6, 6);
    ctx.fillStyle = '#8f6324';
    ctx.fillRect(30, 16, 2, 2);
    ctx.restore();
    return true;
  }

  if (blockId === BlockId.COPPER_PICKAXE) {
    // Faceted double-headed forged copper miner's pickaxe
    ctx.save();
    ctx.lineCap = 'round';
    // Diagonal handle
    ctx.strokeStyle = '#472a16';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(9, 39);
    ctx.lineTo(34, 14);
    ctx.stroke();
    ctx.strokeStyle = '#8f5d32';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(9, 39);
    ctx.lineTo(34, 14);
    ctx.stroke();

    // Sweeping forged copper pick arc
    ctx.strokeStyle = '#7e371c';
    ctx.lineWidth = 7.5;
    ctx.beginPath();
    ctx.moveTo(15, 10);
    ctx.quadraticCurveTo(31, 9, 39, 33);
    ctx.stroke();

    ctx.strokeStyle = '#d97244';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(15, 10);
    ctx.quadraticCurveTo(31, 9, 39, 33);
    ctx.stroke();

    // Bright bevelled tips & highlight ridge
    ctx.strokeStyle = '#fbd0a8';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(15, 9);
    ctx.quadraticCurveTo(31, 8, 38, 29);
    ctx.stroke();

    // Brass socket collar
    ctx.fillStyle = '#e8c064';
    ctx.fillRect(29, 12, 7, 7);
    ctx.fillStyle = '#7d541e';
    ctx.fillRect(31, 14, 3, 3);
    ctx.restore();
    return true;
  }

  if (blockId === BlockId.SPYGLASS) {
    // Telescopic brushed-brass & oxidized-verdigris copper spyglass with crystalline lens gleam
    ctx.save();
    ctx.translate(24, 24);
    ctx.rotate(-Math.PI / 4);

    // Eyepiece narrow brass drawtube (left)
    ctx.fillStyle = '#8a5d22';
    ctx.fillRect(-20, -3.5, 12, 7);
    ctx.fillStyle = '#deb458';
    ctx.fillRect(-19, -2.5, 10, 4);

    // Middle oxidized turquoise-patina grip barrel
    ctx.fillStyle = '#2b6158';
    ctx.fillRect(-8, -5, 15, 10);
    ctx.fillStyle = '#52a896';
    ctx.fillRect(-7, -4, 13, 6);
    ctx.fillStyle = '#84dec9';
    ctx.fillRect(-6, -3.5, 11, 2);

    // Brass coupling rings
    ctx.fillStyle = '#f2cc72';
    ctx.fillRect(-9, -5.5, 3, 11);
    ctx.fillRect(6, -6, 3, 12);

    // Wide red-copper objective barrel (right)
    ctx.fillStyle = '#7e381e';
    ctx.fillRect(9, -6.5, 10, 13);
    ctx.fillStyle = '#d47044';
    ctx.fillRect(9, -5.5, 9, 8);
    ctx.fillStyle = '#f7b488';
    ctx.fillRect(10, -4.5, 7, 2.5);

    // Gleaming crystal objective lens cap
    ctx.fillStyle = '#78d8ff';
    ctx.fillRect(18, -5, 3, 10);
    ctx.fillStyle = '#e8fbff';
    ctx.fillRect(18, -4, 2, 4);
    ctx.restore();
    return true;
  }

  return false;
}

/** Draws a single faceted amethyst prism spire at (cx, baseY) with angle, width, and height. */
function drawCrystalSpire(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  halfW: number,
  height: number,
  tiltRad: number,
): void {
  ctx.save();
  ctx.translate(cx, baseY);
  ctx.rotate(tiltRad);

  const tipY = -height;
  const shoulderY = -height * 0.72;

  // Deep royal-amethyst outline shadow
  ctx.fillStyle = '#38165c';
  ctx.beginPath();
  ctx.moveTo(-halfW - 1, 1);
  ctx.lineTo(-halfW - 0.5, shoulderY);
  ctx.lineTo(0, tipY - 1.5);
  ctx.lineTo(halfW + 0.5, shoulderY);
  ctx.lineTo(halfW + 1, 1);
  ctx.closePath();
  ctx.fill();

  // Right shaded royal-violet crystal plane
  ctx.fillStyle = '#783cc2';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, tipY);
  ctx.lineTo(halfW, shoulderY);
  ctx.lineTo(halfW, 0);
  ctx.closePath();
  ctx.fill();

  // Left sunlit lavender-orchid crystal plane
  ctx.fillStyle = '#b474f0';
  ctx.beginPath();
  ctx.moveTo(-halfW, 0);
  ctx.lineTo(-halfW, shoulderY);
  ctx.lineTo(0, tipY);
  ctx.lineTo(0, 0);
  ctx.closePath();
  ctx.fill();

  // Bright pale-lilac upper prism bevel
  ctx.fillStyle = '#e8c8ff';
  ctx.beginPath();
  ctx.moveTo(-halfW * 0.65, shoulderY + 1);
  ctx.lineTo(0, tipY);
  ctx.lineTo(halfW * 0.35, shoulderY + 1);
  ctx.lineTo(0, shoulderY * 0.45);
  ctx.closePath();
  ctx.fill();

  // Pure quartz-white center highlight spine & apex glint
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-1, Math.round(tipY + 1), 2, Math.max(2, Math.round(height * 0.35)));
  ctx.restore();
}

/** Bespoke original 48×48 icons for Phase 4 Caves & Cliffs items & gear (106..110). */
function drawCaveItemIcon(ctx: CanvasRenderingContext2D, blockId: BlockId): boolean {
  if (blockId === BlockId.AMETHYST_SHARD) {
    // Radiant angled faceted amethyst gemstone crystal shard
    const grad = ctx.createRadialGradient(24, 24, 3, 24, 24, 20);
    grad.addColorStop(0, 'rgba(202, 134, 255, 0.48)');
    grad.addColorStop(1, 'rgba(128, 62, 210, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    ctx.save();
    ctx.translate(24, 25);
    ctx.rotate(Math.PI / 5);

    // Outer deep plum crystal silhouette
    ctx.fillStyle = '#361459';
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(10, -5);
    ctx.lineTo(7, 13);
    ctx.lineTo(-2, 16);
    ctx.lineTo(-9, 10);
    ctx.lineTo(-9, -4);
    ctx.closePath();
    ctx.fill();

    // Right deep amethyst facet
    ctx.fillStyle = '#7335ba';
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(8.5, -4.5);
    ctx.lineTo(6, 11.5);
    ctx.lineTo(-1, 14);
    ctx.lineTo(1, 0);
    ctx.closePath();
    ctx.fill();

    // Left sunlit lavender facet
    ctx.fillStyle = '#b474f2';
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(-7.5, -3.5);
    ctx.lineTo(-7.5, 9);
    ctx.lineTo(-1, 14);
    ctx.lineTo(1, 0);
    ctx.closePath();
    ctx.fill();

    // Upper luminous pale-lilac facet
    ctx.fillStyle = '#e7c6ff';
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(-6, -4);
    ctx.lineTo(1, 0);
    ctx.lineTo(6, -5);
    ctx.closePath();
    ctx.fill();

    // Pure quartz specular ridge
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(-2.5, -4);
    ctx.lineTo(0.5, -1);
    ctx.lineTo(2, -6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Tiny crystal sparkle glints
    ctx.fillStyle = '#fff5ff';
    ctx.fillRect(35, 11, 2, 2);
    ctx.fillRect(12, 34, 2, 2);
    return true;
  }

  if (blockId === BlockId.GLOW_BERRIES) {
    // Radiant dangling golden-amber glow-berry cluster with lush cave-moss leaves
    const grad = ctx.createRadialGradient(24, 27, 4, 24, 27, 21);
    grad.addColorStop(0, 'rgba(255, 224, 102, 0.65)');
    grad.addColorStop(0.55, 'rgba(245, 162, 36, 0.25)');
    grad.addColorStop(1, 'rgba(245, 162, 36, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    // Artisanal curved moss stem & twin leaf lobes at top
    ctx.save();
    ctx.strokeStyle = '#2d6330';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(24, 6);
    ctx.quadraticCurveTo(23, 14, 17, 21);
    ctx.moveTo(24, 11);
    ctx.quadraticCurveTo(29, 16, 31, 22);
    ctx.moveTo(24, 11);
    ctx.lineTo(24, 26);
    ctx.stroke();

    // Crisp leaf lobes
    ctx.fillStyle = '#4c9642';
    ctx.beginPath();
    ctx.ellipse(16, 12, 6, 3.2, -0.45, 0, Math.PI * 2);
    ctx.ellipse(32, 13, 5.5, 3, 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#8ad662';
    ctx.fillRect(14, 10, 4, 2);
    ctx.fillRect(30, 11, 4, 2);

    // 3 plump glowing golden-amber berries
    const drawBerry = (bx: number, by: number, r: number) => {
      ctx.fillStyle = '#a84e08';
      ctx.beginPath();
      ctx.arc(bx, by, r + 1.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#f59c1e';
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffd94a';
      ctx.beginPath();
      ctx.arc(bx - r * 0.16, by - r * 0.18, r * 0.72, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fffbe0';
      ctx.beginPath();
      ctx.arc(bx - r * 0.34, by - r * 0.36, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
    };

    drawBerry(16, 25, 6.2);
    drawBerry(32, 26, 6.0);
    drawBerry(24, 34, 6.8);
    ctx.restore();
    return true;
  }

  if (blockId === BlockId.FLINT_AND_STEEL) {
    // Forged C-shaped steel striker paired with dark faceted flint & warm ignition sparks
    const sparkGlow = ctx.createRadialGradient(25, 22, 1, 25, 22, 14);
    sparkGlow.addColorStop(0, 'rgba(255, 216, 112, 0.65)');
    sparkGlow.addColorStop(1, 'rgba(255, 132, 32, 0.0)');
    ctx.fillStyle = sparkGlow;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    ctx.save();
    // Curved forged steel striker arc (left-top)
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#3a414d';
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.arc(20, 22, 11, Math.PI * 0.55, Math.PI * 1.88);
    ctx.stroke();

    ctx.strokeStyle = '#9aa4b2';
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(20, 22, 11, Math.PI * 0.55, Math.PI * 1.88);
    ctx.stroke();

    ctx.strokeStyle = '#dce4ee';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(19.5, 21.5, 11, Math.PI * 0.75, Math.PI * 1.75);
    ctx.stroke();

    // Faceted dark obsidian-slate flint nodule (bottom-right)
    ctx.fillStyle = '#181a22';
    ctx.beginPath();
    ctx.moveTo(27, 25);
    ctx.lineTo(39, 26);
    ctx.lineTo(41, 36);
    ctx.lineTo(32, 41);
    ctx.lineTo(22, 37);
    ctx.lineTo(23, 29);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#3a3f4e';
    ctx.beginPath();
    ctx.moveTo(28, 27);
    ctx.lineTo(37, 28);
    ctx.lineTo(33, 35);
    ctx.lineTo(24, 34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#687185';
    ctx.beginPath();
    ctx.moveTo(28, 27);
    ctx.lineTo(34, 28);
    ctx.lineTo(30, 31);
    ctx.closePath();
    ctx.fill();

    // Bright striking sparks between steel and flint!
    const sparks: Array<[number, number, number, string]> = [
      [25, 21, 3, '#fff9d6'],
      [29, 17, 2, '#ffd04a'],
      [21, 18, 2, '#ff9824'],
      [33, 20, 2, '#ffe67a'],
      [27, 13, 2, '#ff7b1c'],
    ];
    for (const [sx, sy, sz, col] of sparks) {
      ctx.fillStyle = col;
      ctx.fillRect(sx, sy, sz, sz);
    }
    ctx.restore();
    return true;
  }

  if (blockId === BlockId.LEATHER_BOOTS) {
    // Cozy pair of warm stitched fur-trimmed alpine snow boots
    const drawBoot = (ox: number, oy: number, facingRight: boolean) => {
      ctx.save();
      ctx.translate(ox, oy);
      if (!facingRight) {
        ctx.scale(-1, 1);
      }

      // Dark outline & sturdy alpine snow sole
      ctx.fillStyle = '#362013';
      ctx.fillRect(-7, 2, 14, 19);
      ctx.fillRect(-7, 14, 19, 8);

      // Rich chestnut-leather boot shaft & vamp
      ctx.fillStyle = '#8f522a';
      ctx.fillRect(-6, 5, 12, 13);
      ctx.fillRect(-6, 13, 17, 6);

      // Warm sunlit leather highlight & stitched toe cap
      ctx.fillStyle = '#b87240';
      ctx.fillRect(-5, 6, 6, 10);
      ctx.fillRect(2, 14, 8, 4);
      ctx.fillStyle = '#d4905a';
      ctx.fillRect(-4, 7, 3, 6);

      // Thick cream-white alpine shearling fur collar cuff
      ctx.fillStyle = '#d4e2ee';
      ctx.fillRect(-8, 1, 16, 6);
      ctx.fillStyle = '#f5faff';
      ctx.fillRect(-7, 0, 14, 5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-6, 1, 5, 2);
      ctx.fillRect(1, 2, 4, 2);

      // Brass boot lace eyelets
      ctx.fillStyle = '#f0c862';
      ctx.fillRect(3, 8, 2, 2);
      ctx.fillRect(4, 11, 2, 2);

      // Grippy ridged rubber snow tread
      ctx.fillStyle = '#291a12';
      ctx.fillRect(-6, 19, 18, 3);
      ctx.fillStyle = '#4f3526';
      ctx.fillRect(-5, 19, 4, 2);
      ctx.fillRect(1, 19, 4, 2);
      ctx.fillRect(7, 19, 4, 2);
      ctx.restore();
    };

    // Left & right staggered winter snow boots
    drawBoot(16, 14, false);
    drawBoot(31, 18, true);
    return true;
  }

  if (blockId === BlockId.AXOLOTL_BUCKET) {
    // Gleaming copper-banded water bucket with a cute sakura-pink Axolotl peeking out!
    ctx.save();

    // Soft aqua shimmer backdrop
    const grad = ctx.createRadialGradient(24, 20, 3, 24, 20, 20);
    grad.addColorStop(0, 'rgba(130, 232, 248, 0.42)');
    grad.addColorStop(1, 'rgba(130, 232, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    // Back bucket rim & arching iron handle
    ctx.strokeStyle = '#6c7684';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(24, 17, 13, Math.PI * 1.08, Math.PI * 1.92);
    ctx.stroke();

    // Cute sakura-pink Axolotl head & 6 rosy gill plumes peeking out of the water!
    // Left & right 3-frond external gill plumes
    ctx.fillStyle = '#e0487a';
    ctx.fillRect(9, 10, 5, 2);
    ctx.fillRect(8, 13, 6, 2);
    ctx.fillRect(9, 16, 5, 2);
    ctx.fillRect(34, 10, 5, 2);
    ctx.fillRect(34, 13, 6, 2);
    ctx.fillRect(34, 16, 5, 2);
    ctx.fillStyle = '#ff88b0';
    ctx.fillRect(10, 10, 3, 1);
    ctx.fillRect(9, 13, 3, 1);
    ctx.fillRect(35, 10, 3, 1);
    ctx.fillRect(36, 13, 3, 1);

    // Rounded sakura-pink Axolotl head
    ctx.fillStyle = '#f28eb0';
    ctx.fillRect(14, 9, 20, 12);
    ctx.fillStyle = '#ffb5ce';
    ctx.fillRect(15, 8, 18, 11);
    ctx.fillStyle = '#ffdbe8';
    ctx.fillRect(17, 9, 11, 4);

    // Expressive dark button eyes with tiny white catchlights + happy smile!
    ctx.fillStyle = '#1e1624';
    ctx.fillRect(17, 13, 3, 3);
    ctx.fillRect(28, 13, 3, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(17, 13, 1, 1);
    ctx.fillRect(28, 13, 1, 1);
    ctx.fillStyle = '#d45580';
    ctx.fillRect(21, 16, 6, 2);

    // Sparkling cerulean spring water surface brimming inside the bucket
    ctx.fillStyle = '#2d9ad4';
    ctx.beginPath();
    ctx.ellipse(24, 21, 13.5, 4.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7ce2fa';
    ctx.fillRect(14, 19, 7, 2);
    ctx.fillRect(27, 20, 6, 2);
    ctx.fillStyle = '#e2fbff';
    ctx.fillRect(16, 19, 3, 1);

    // Tapered riveted iron/steel bucket body with gleaming copper reinforcing bands
    ctx.fillStyle = '#495260';
    ctx.beginPath();
    ctx.moveTo(10, 21);
    ctx.lineTo(38, 21);
    ctx.lineTo(34, 41);
    ctx.lineTo(14, 41);
    ctx.closePath();
    ctx.fill();

    // Brushed metallic steel sheen across bucket front
    ctx.fillStyle = '#8b96a6';
    ctx.beginPath();
    ctx.moveTo(12, 22);
    ctx.lineTo(36, 22);
    ctx.lineTo(32.5, 39.5);
    ctx.lineTo(15.5, 39.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#c4cdd9';
    ctx.beginPath();
    ctx.moveTo(14, 22);
    ctx.lineTo(22, 22);
    ctx.lineTo(21, 39.5);
    ctx.lineTo(16.5, 39.5);
    ctx.closePath();
    ctx.fill();

    // Warm hammered copper hoop bands wrapping the bucket
    ctx.fillStyle = '#9c4524';
    ctx.fillRect(11, 24, 26, 3.5);
    ctx.fillRect(13, 34, 22, 3.5);
    ctx.fillStyle = '#e68c5c';
    ctx.fillRect(12, 24, 18, 2);
    ctx.fillRect(14, 34, 15, 2);
    ctx.fillStyle = '#fcc99e';
    ctx.fillRect(14, 24, 6, 1.5);
    ctx.fillRect(16, 34, 5, 1.5);

    // Front bucket rim highlight lip
    ctx.strokeStyle = '#dde5f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(24, 21.5, 13.5, 3.4, 0, 0.08, Math.PI - 0.08);
    ctx.stroke();

    ctx.restore();
    return true;
  }

  return false;
}

/**
 * Renders a crisp 48×48 3D isometric / miniature item icon canvas for any BlockId using its
 * actual procedural 32×32 face textures (including Waxed badges, Copper tools, Phase 4 Cave icons,
 * and all expanded MC 1.17 blocks, tools, armor, foods, and potions).
 */
export function renderIsometricBlockIconCanvas(
  blockId: BlockId,
  tileCanvases: HTMLCanvasElement[],
): HTMLCanvasElement {
  const def = BLOCK_DEFS[blockId];
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  if (!def || blockId === BlockId.AIR) {
    return canvas;
  }

  // 0) Phase 3 Copper, Phase 4 Caves, and Wave 1 Expanded Item-Only Icons (100..110, 256..435)
  if (
    drawCopperItemIcon(ctx, blockId) ||
    drawCaveItemIcon(ctx, blockId) ||
    drawExtraItemIcon(ctx, blockId)
  ) {
    return canvas;
  }

  // 1) Torches (regular warm lantern torch, redstone crimson torch & soul cyan torch)
  if (def.shape === 'torch') {
    const isRedstone = blockId === BlockId.REDSTONE_TORCH;
    const isSoul = blockId === BlockId.SOUL_TORCH;
    const grad = ctx.createRadialGradient(24, 14, 2, 24, 14, 16);
    if (isRedstone) {
      grad.addColorStop(0, 'rgba(255, 92, 58, 0.92)');
      grad.addColorStop(0.5, 'rgba(220, 32, 28, 0.38)');
      grad.addColorStop(1, 'rgba(220, 32, 28, 0.0)');
    } else if (isSoul) {
      grad.addColorStop(0, 'rgba(130, 248, 255, 0.92)');
      grad.addColorStop(0.5, 'rgba(28, 198, 224, 0.38)');
      grad.addColorStop(1, 'rgba(28, 198, 224, 0.0)');
    } else {
      grad.addColorStop(0, 'rgba(255, 232, 130, 0.88)');
      grad.addColorStop(0.5, 'rgba(245, 148, 42, 0.35)');
      grad.addColorStop(1, 'rgba(245, 148, 42, 0.0)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    ctx.fillStyle = isSoul ? '#5e3e26' : isRedstone ? '#6d4527' : '#8b5c34';
    ctx.fillRect(20, 21, 4, 21);
    ctx.fillStyle = isSoul ? '#3a2618' : isRedstone ? '#472b16' : '#5a391e';
    ctx.fillRect(24, 21, 4, 21);
    ctx.fillStyle = '#29190e';
    ctx.fillRect(20, 39, 8, 3);

    // Brushed-brass or dark wrought-iron sconce collar
    ctx.fillStyle = isSoul ? '#8894a6' : '#e5bc62';
    ctx.fillRect(18, 18, 6, 4);
    ctx.fillStyle = isSoul ? '#48505e' : '#9c6e29';
    ctx.fillRect(24, 18, 6, 4);

    // Sculpted glowing flame / crimson crystal / cyan soul-flame head
    ctx.fillStyle = isSoul ? '#128fa6' : isRedstone ? '#b81818' : '#eb771e';
    ctx.fillRect(19, 10, 10, 8);
    ctx.fillStyle = isSoul ? '#3ae6f2' : isRedstone ? '#ff4a26' : '#ffc947';
    ctx.fillRect(20, 8, 8, 9);
    ctx.fillStyle = isSoul ? '#e8ffff' : isRedstone ? '#fff2d2' : '#fff9d6';
    ctx.fillRect(22, 9, 4, 6);
    return canvas;
  }

  // 1b) Lightning Rod — Twin-Coil Brass/Copper Induction Spire icon
  if (def.shape === 'rod') {
    const grad = ctx.createRadialGradient(24, 10, 1, 24, 10, 12);
    grad.addColorStop(0, 'rgba(145, 240, 255, 0.55)');
    grad.addColorStop(1, 'rgba(145, 240, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    // Flanged base
    ctx.fillStyle = '#873d22';
    ctx.fillRect(14, 38, 20, 5);
    ctx.fillStyle = '#d97346';
    ctx.fillRect(15, 37, 18, 3);

    // Central brushed copper spire shaft
    ctx.fillStyle = '#a84d2a';
    ctx.fillRect(21, 13, 6, 25);
    ctx.fillStyle = '#e68c5e';
    ctx.fillRect(21, 13, 3, 25);
    ctx.fillStyle = '#fcc298';
    ctx.fillRect(22, 14, 1, 23);

    // Twin copper induction coil rings
    for (const cy of [20, 29]) {
      ctx.fillStyle = '#78341c';
      ctx.fillRect(16, cy, 16, 5);
      ctx.fillStyle = '#df7c4d';
      ctx.fillRect(17, cy, 14, 3);
      ctx.fillStyle = '#fcd0a8';
      ctx.fillRect(18, cy, 5, 2);
    }

    // Discharge finial cap
    ctx.fillStyle = '#9c4524';
    ctx.fillRect(18, 6, 12, 8);
    ctx.fillStyle = '#e88b5a';
    ctx.fillRect(19, 6, 10, 6);
    ctx.fillStyle = '#ffe0bf';
    ctx.fillRect(20, 7, 4, 3);
    return canvas;
  }

  // 1c) Phase 4 Amethyst Buds & Cluster — distinct growing faceted crystal crown silhouettes
  if (def.shape === 'crystal') {
    const stage =
      blockId === BlockId.SMALL_AMETHYST_BUD
        ? 0
        : blockId === BlockId.MEDIUM_AMETHYST_BUD
          ? 1
          : blockId === BlockId.LARGE_AMETHYST_BUD
            ? 2
            : 3;

    // Soft lavender crystalline aura scaling with growth stage
    const glowR = 12 + stage * 3.2;
    const grad = ctx.createRadialGradient(24, 30 - stage * 2, 2, 24, 30 - stage * 2, glowR);
    grad.addColorStop(0, `rgba(220, 168, 255, ${(0.28 + stage * 0.1).toFixed(2)})`);
    grad.addColorStop(1, 'rgba(130, 58, 212, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    // Crystalline anchor plinth at bottom
    const baseY = 39;
    ctx.fillStyle = '#481d78';
    ctx.fillRect(16 - stage * 2, baseY - 2, 16 + stage * 4, 4);
    ctx.fillStyle = '#8b4ed4';
    ctx.fillRect(17 - stage * 2, baseY - 2, 14 + stage * 4, 2);

    if (stage === 0) {
      // Small Amethyst Bud: 2 compact tiny crystal nubs
      drawCrystalSpire(ctx, 20, baseY, 4.2, 11, -0.22);
      drawCrystalSpire(ctx, 28, baseY, 3.8, 9, 0.28);
    } else if (stage === 1) {
      // Medium Amethyst Bud: 3 budding violet prisms
      drawCrystalSpire(ctx, 16, baseY, 4.2, 14, -0.34);
      drawCrystalSpire(ctx, 32, baseY, 4.0, 13, 0.36);
      drawCrystalSpire(ctx, 24, baseY, 5.2, 20, -0.04);
    } else if (stage === 2) {
      // Large Amethyst Bud: 4 sturdy rising crystal spires
      drawCrystalSpire(ctx, 14, baseY, 4.5, 17, -0.42);
      drawCrystalSpire(ctx, 34, baseY, 4.5, 16, 0.42);
      drawCrystalSpire(ctx, 20, baseY, 5.0, 24, -0.14);
      drawCrystalSpire(ctx, 28, baseY, 5.4, 28, 0.12);
    } else {
      // Full Amethyst Cluster: grand 5-spire blooming crystal crown + radiant star glints
      drawCrystalSpire(ctx, 12, baseY, 4.5, 18, -0.52);
      drawCrystalSpire(ctx, 36, baseY, 4.5, 18, 0.52);
      drawCrystalSpire(ctx, 18, baseY, 5.2, 27, -0.22);
      drawCrystalSpire(ctx, 30, baseY, 5.2, 25, 0.24);
      drawCrystalSpire(ctx, 24, baseY, 6.2, 34, 0.0);

      // Radiant diamond sparkle stars flanking the cluster apex
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(10, 11, 2, 2);
      ctx.fillRect(36, 9, 2, 2);
      ctx.fillRect(24, 3, 2, 2);
      ctx.fillStyle = '#ebd0ff';
      ctx.fillRect(37, 10, 1, 1);
      ctx.fillRect(9, 12, 1, 1);
    }
    return canvas;
  }

  // 1d) Phase 4 Cave Vines — draping artisanal moss tendrils with glowing golden berries
  if (def.shape === 'vine') {
    const glow = ctx.createRadialGradient(24, 24, 4, 24, 24, 20);
    glow.addColorStop(0, 'rgba(255, 212, 92, 0.44)');
    glow.addColorStop(1, 'rgba(245, 152, 28, 0.0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    const vineTex = tileCanvases[TextureId.CAVE_VINES_LIT];
    ctx.drawImage(vineTex, 0, 0, TILE_SIZE, TILE_SIZE, 4, 2, 40, 44);
    return canvas;
  }

  // 1e) Phase 4 Pointed Dripstone — sculpted fluted tapered stalactite cone + cyan water drop
  if (def.shape === 'dripstone') {
    ctx.save();
    // Outer shadow outline of tapered karst stalactite cone
    ctx.fillStyle = '#4a382b';
    ctx.beginPath();
    ctx.moveTo(12, 5);
    ctx.lineTo(36, 5);
    ctx.lineTo(31, 22);
    ctx.lineTo(25.5, 38);
    ctx.lineTo(22.5, 38);
    ctx.lineTo(17, 22);
    ctx.closePath();
    ctx.fill();

    // Right shaded ochre-travertine facet
    ctx.fillStyle = '#7d624d';
    ctx.beginPath();
    ctx.moveTo(24, 6);
    ctx.lineTo(34.5, 6);
    ctx.lineTo(30, 21);
    ctx.lineTo(24.8, 36.5);
    ctx.lineTo(24, 36.5);
    ctx.closePath();
    ctx.fill();

    // Left sunlit travertine-limestone facet
    ctx.fillStyle = '#a88b72';
    ctx.beginPath();
    ctx.moveTo(13.5, 6);
    ctx.lineTo(24, 6);
    ctx.lineTo(24, 36.5);
    ctx.lineTo(23.2, 36.5);
    ctx.lineTo(18, 21);
    ctx.closePath();
    ctx.fill();

    // Vertical fluted calcite mineral ridge highlight
    ctx.fillStyle = '#cfb8a2';
    ctx.beginPath();
    ctx.moveTo(18, 6);
    ctx.lineTo(22.5, 6);
    ctx.lineTo(23.8, 34);
    ctx.lineTo(21, 20);
    ctx.closePath();
    ctx.fill();

    // Subtle horizontal sedimentary accretion rings
    ctx.fillStyle = 'rgba(72, 54, 40, 0.38)';
    ctx.fillRect(15, 11, 18, 2);
    ctx.fillRect(18, 19, 12, 1.5);
    ctx.fillRect(20, 27, 8, 1.5);

    // Shimmering translucent cyan water droplet detaching from the stalactite tip!
    ctx.fillStyle = '#3ab8eb';
    ctx.beginPath();
    ctx.moveTo(24, 39);
    ctx.lineTo(26.8, 43);
    ctx.arc(24, 43.2, 2.8, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#c8f8ff';
    ctx.fillRect(22.5, 42, 1.5, 1.5);
    ctx.restore();
    return canvas;
  }

  // 1f) Phase 4 Candles — artisanal pair of dipped wax cylinders with drips, wicks & warm glow
  if (def.shape === 'candle') {
    const candlePalettes: Record<number, { dark: string; mid: string; lit: string; rim: string }> = {
      [BlockId.CANDLE]: { dark: '#9e7230', mid: '#e2be74', lit: '#f5dfac', rim: '#fff5d8' },
      [BlockId.AMETHYST_CANDLE]: { dark: '#4f1f80', mid: '#9552d4', lit: '#c28af2', rim: '#ebd4ff' },
      [BlockId.VERDIGRIS_CANDLE]: { dark: '#1e5750', mid: '#45a391', lit: '#74cfb9', rim: '#bdf5e6' },
      [BlockId.CRIMSON_CANDLE]: { dark: '#6b131a', mid: '#c43230', lit: '#e86458', rim: '#ffb8a8' },
    };
    const pal = candlePalettes[blockId] ?? candlePalettes[BlockId.CANDLE];

    // Warm golden candlelight halo
    const glow = ctx.createRadialGradient(22, 12, 1, 22, 12, 15);
    glow.addColorStop(0, 'rgba(255, 232, 134, 0.85)');
    glow.addColorStop(0.5, 'rgba(250, 158, 44, 0.3)');
    glow.addColorStop(1, 'rgba(250, 158, 44, 0.0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    const drawWaxStick = (x: number, y: number, w: number, h: number, litFlame: boolean) => {
      // Wax outline shadow
      ctx.fillStyle = pal.dark;
      ctx.fillRect(x - 1, y, w + 2, h + 1);
      // Shaded right half & warm lit left half
      ctx.fillStyle = pal.mid;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = pal.lit;
      ctx.fillRect(x, y, Math.ceil(w * 0.55), h);
      // Creamy melted wax top rim & artisanal top drip lobe
      ctx.fillStyle = pal.rim;
      ctx.fillRect(x, y, w, 2);
      ctx.fillRect(x + 1, y + 2, 2, 4);
      ctx.fillRect(x + w - 3, y + 2, 2, 3);
      // Ground shadow at base
      ctx.fillStyle = pal.dark;
      ctx.fillRect(x, y + h - 2, w, 2);

      // Woven dark twine wick
      const wx = Math.floor(x + w * 0.5) - 1;
      ctx.fillStyle = '#2e2520';
      ctx.fillRect(wx, y - 3, 2, 3);

      // Warm golden flickering teardrop flame
      if (litFlame) {
        ctx.fillStyle = '#eb7c1e';
        ctx.fillRect(wx - 1, y - 9, 4, 6);
        ctx.fillStyle = '#ffd048';
        ctx.fillRect(wx - 1, y - 10, 4, 5);
        ctx.fillStyle = '#fffbe0';
        ctx.fillRect(wx, y - 9, 2, 4);
      }
    };

    // Taller back-left primary candle + shorter front-right companion candle
    drawWaxStick(14, 18, 10, 23, true);
    drawWaxStick(26, 25, 9, 17, true);
    return canvas;
  }

  // 2) Redstone Dust — glowing crystalline ruby-vermilion powder mound
  if (def.shape === 'dust') {
    const grad = ctx.createRadialGradient(24, 26, 3, 24, 26, 18);
    grad.addColorStop(0, 'rgba(255, 82, 48, 0.55)');
    grad.addColorStop(1, 'rgba(180, 20, 20, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

    const specks: Array<[number, number, number, number, string]> = [
      [12, 26, 24, 8, '#7c1216'],
      [15, 22, 18, 10, '#c21e1e'],
      [18, 18, 12, 10, '#ea3828'],
      [20, 16, 8, 6, '#ff6842'],
      [22, 17, 4, 3, '#ffd2a6'],
      [9, 30, 5, 4, '#a61a1a'],
      [34, 29, 5, 4, '#c92422'],
      [13, 34, 6, 3, '#d92c24'],
      [28, 34, 6, 3, '#8f1618'],
      [19, 31, 9, 4, '#f0422e'],
      [25, 24, 3, 3, '#ff9c6e'],
    ];
    for (const [x, y, rw, rh, col] of specks) {
      ctx.fillStyle = col;
      ctx.fillRect(x, y, rw, rh);
    }
    return canvas;
  }

  // 3) Lever — quarry-slate base plinth + angled oak/brass handle with red-enamel knob
  if (def.shape === 'lever') {
    const baseTex = tileCanvases[TextureId.LEVER_BASE];
    drawIsoBox(ctx, baseTex, shadeCanvas(baseTex, 0.8), shadeCanvas(baseTex, 0.6), 0.25, 0.72, 10);

    ctx.save();
    ctx.strokeStyle = '#4a2e18';
    ctx.lineWidth = 6;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(24, 32);
    ctx.lineTo(31, 13);
    ctx.stroke();

    ctx.strokeStyle = '#9e6c3d';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(24, 32);
    ctx.lineTo(31, 13);
    ctx.stroke();

    ctx.fillStyle = '#e0b55a';
    ctx.fillRect(27, 15, 6, 4);
    ctx.fillStyle = '#d93226';
    ctx.fillRect(27, 8, 8, 8);
    ctx.fillStyle = '#ff7d5e';
    ctx.fillRect(28, 9, 3, 3);
    ctx.restore();
    return canvas;
  }

  // 4) Buttons (compact beveled stone/oak push-button)
  if (def.shape === 'button') {
    const tex = tileCanvases[def.textures.top];
    drawIsoBox(ctx, tex, shadeCanvas(tex, 0.82), shadeCanvas(tex, 0.62), 0.28, 0.62, 4);
    return canvas;
  }

  // 5) Pressure Plate (wide thin beveled stone slab)
  if (def.shape === 'plate') {
    const tex = tileCanvases[def.textures.top];
    drawIsoBox(ctx, tex, shadeCanvas(tex, 0.82), shadeCanvas(tex, 0.62), 0.16, 0.94, 8);
    return canvas;
  }

  // 6) Repeater & Comparator (low isometric slate-and-brass circuit wafer + glowing crystal pins)
  if (def.shape === 'diode') {
    const baseTex = tileCanvases[TextureId.DIODE_BASE];
    drawIsoBox(ctx, baseTex, shadeCanvas(baseTex, 0.8), shadeCanvas(baseTex, 0.62), 0.2, 0.96, 8);

    const drawPin = (px: number, py: number, lit: boolean) => {
      ctx.fillStyle = '#5c3b1e';
      ctx.fillRect(px - 2, py, 4, 8);
      ctx.fillStyle = lit ? '#ff4624' : '#70181c';
      ctx.fillRect(px - 3, py - 5, 6, 6);
      ctx.fillStyle = lit ? '#fff2cc' : '#9c2c2c';
      ctx.fillRect(px - 1, py - 4, 2, 3);
    };

    if (blockId === BlockId.REPEATER) {
      drawPin(17, 23, true);
      drawPin(31, 18, true);
    } else {
      drawPin(15, 23, true);
      drawPin(24, 27, true);
      drawPin(31, 18, false);
    }
    return canvas;
  }

  // 7) Doors (tall miniature 2-panel door showing BOTH top window panel & bottom latch panel)
  if (def.shape === 'door') {
    const topTex = tileCanvases[def.textures.top];
    const botTex = tileCanvases[def.textures.bottom];
    ctx.fillStyle = blockId === BlockId.IRON_DOOR ? '#6b7380' : '#633e1f';
    ctx.fillRect(32, 5, 4, 38);
    ctx.drawImage(topTex, 0, 0, TILE_SIZE, TILE_SIZE, 13, 5, 19, 19);
    ctx.drawImage(botTex, 0, 0, TILE_SIZE, TILE_SIZE, 13, 24, 19, 19);
    ctx.strokeStyle = 'rgba(20, 18, 16, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(13.5, 5.5, 18, 37);
    return canvas;
  }

  // 8) Trapdoor (flat isometric riveted iron grate hatch)
  if (def.shape === 'trapdoor') {
    const tex = tileCanvases[def.textures.top];
    drawIsoBox(ctx, tex, shadeCanvas(tex, 0.8), shadeCanvas(tex, 0.6), 0.22, 0.94, 7);
    return canvas;
  }

  // 9) Hopper (3D isometric cast-iron funnel silhouette: wide top + tapered middle + bottom spout)
  if (def.shape === 'hopper') {
    const topTex = tileCanvases[TextureId.HOPPER_TOP];
    const sideTex = tileCanvases[TextureId.HOPPER_SIDE];
    const lSide = shadeCanvas(sideTex, 0.84);
    const rSide = shadeCanvas(sideTex, 0.62);
    drawIsoBox(ctx, sideTex, lSide, rSide, 0.34, 0.28, 14);
    drawIsoBox(ctx, sideTex, lSide, rSide, 0.38, 0.56, 5);
    drawIsoBox(ctx, topTex, lSide, rSide, 0.32, 0.92, -6);
    return canvas;
  }

  // 10) Half-Height Slab Isometric Icon (Cut Copper Slabs, Stone/Wood Slabs, Stonecutter, Enchanting Table)
  if (def.shape === 'slab') {
    const topTex = tileCanvases[def.textures.top];
    const sideTex = tileCanvases[def.textures.side];
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.84), shadeCanvas(sideTex, 0.64), 0.5, 1.0, 4);
    if (blockId === BlockId.STONECUTTER) {
      // Spinning toothed steel masonry sawblade rising from top slot
      ctx.fillStyle = '#5c6473';
      ctx.beginPath();
      ctx.arc(24, 21, 9, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#dce4f0';
      ctx.beginPath();
      ctx.arc(24, 21, 7, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#2d323b';
      ctx.fillRect(22, 18, 4, 3);
    } else if (blockId === BlockId.ENCHANTING_TABLE) {
      // Hovering open crimson-and-gold enchanted spellbook above altar
      ctx.fillStyle = '#8c1a24';
      ctx.fillRect(16, 11, 16, 9);
      ctx.fillStyle = '#f5ecd4';
      ctx.fillRect(17, 10, 6, 8);
      ctx.fillRect(25, 10, 6, 8);
      ctx.fillStyle = '#e8c050';
      ctx.fillRect(23, 11, 2, 8);
    }
    if (def.waxed) drawWaxedBadge(ctx);
    return canvas;
  }

  // 11) L-Shaped Stair Isometric Icon (Cut Copper, Oak, Cobblestone, Stone Brick & Deepslate Brick Stairs)
  if (def.shape === 'stair') {
    const topTex = tileCanvases[def.textures.top];
    const sideTex = tileCanvases[def.textures.side];
    drawIsoStair(ctx, topTex, shadeCanvas(sideTex, 0.84), shadeCanvas(sideTex, 0.64));
    if (def.waxed) drawWaxedBadge(ctx);
    return canvas;
  }

  // 11b) Cross Cutout Flora, Crops, Saplings, Cobweb & Glow Lichen
  if (def.shape === 'cross' || def.shape === 'lichen') {
    const tex = tileCanvases[def.textures.side];
    ctx.drawImage(tex, 0, 0, TILE_SIZE, TILE_SIZE, 4, 4, 40, 40);
    return canvas;
  }

  // 11c) Blazing Fire Icon
  if (def.shape === 'fire') {
    const tex = tileCanvases[TextureId.FIRE];
    ctx.drawImage(tex, 0, 0, TILE_SIZE, TILE_SIZE, 4, 4, 40, 40);
    return canvas;
  }

  // 11d) Rails (Normal, Powered, Detector, Activator)
  if (def.shape === 'rail') {
    const texId = blockId === BlockId.POWERED_RAIL ? TextureId.POWERED_RAIL_ON : def.textures.top;
    const tex = tileCanvases[texId];
    ctx.drawImage(tex, 0, 0, TILE_SIZE, TILE_SIZE, 5, 5, 38, 38);
    return canvas;
  }

  // 11e) Ladder
  if (def.shape === 'ladder') {
    const tex = tileCanvases[TextureId.LADDER];
    ctx.drawImage(tex, 0, 0, TILE_SIZE, TILE_SIZE, 5, 3, 38, 42);
    return canvas;
  }

  // 11f) Panes & Iron Bars
  if (def.shape === 'pane') {
    const tex = tileCanvases[def.textures.side];
    ctx.fillStyle = blockId === BlockId.IRON_BARS ? '#282d36' : 'rgba(130, 175, 200, 0.5)';
    ctx.fillRect(36, 6, 3, 36);
    ctx.drawImage(tex, 0, 0, TILE_SIZE, TILE_SIZE, 8, 6, 28, 36);
    return canvas;
  }

  // 11g) Oak Fence & Fence Gate
  if (def.shape === 'fence' || def.shape === 'fence_gate') {
    const plank = tileCanvases[def.textures.side];
    const isGate = def.shape === 'fence_gate';
    // Horizontal cross-rails
    ctx.drawImage(plank, 0, 0, TILE_SIZE, 8, 8, 15, 32, 6);
    ctx.drawImage(plank, 0, 16, TILE_SIZE, 8, 8, 28, 32, 6);
    // Vertical posts
    ctx.drawImage(plank, 0, 0, 8, TILE_SIZE, isGate ? 7 : 10, 7, 7, 35);
    ctx.drawImage(plank, 0, 0, 8, TILE_SIZE, isGate ? 34 : 31, 7, 7, 35);
    if (isGate) {
      // Center gate stiles
      ctx.drawImage(plank, 8, 0, 8, TILE_SIZE, 19, 13, 4, 23);
      ctx.drawImage(plank, 16, 0, 8, TILE_SIZE, 25, 13, 4, 23);
    }
    ctx.strokeStyle = 'rgba(42, 24, 10, 0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(isGate ? 7.5 : 10.5, 7.5, 6, 34);
    ctx.strokeRect(isGate ? 34.5 : 31.5, 7.5, 6, 34);
    return canvas;
  }

  // 11h) Lantern & Soul Lantern
  if (def.shape === 'lantern') {
    const soul = blockId === BlockId.SOUL_LANTERN;
    // Hanging iron ring & chain link
    ctx.strokeStyle = '#3c4452';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(24, 9, 4, 0, Math.PI * 2);
    ctx.stroke();
    // Iron cap
    ctx.fillStyle = '#242933';
    ctx.fillRect(15, 13, 18, 4);
    ctx.fillStyle = '#5c6678';
    ctx.fillRect(17, 13, 14, 2);
    // Lantern glass chamber
    ctx.fillStyle = '#242933';
    ctx.fillRect(13, 17, 22, 21);
    ctx.fillStyle = soul ? '#1898b0' : '#e0801e';
    ctx.fillRect(16, 19, 16, 16);
    ctx.fillStyle = soul ? '#4ce8f5' : '#ffd248';
    ctx.fillRect(18, 21, 12, 12);
    ctx.fillStyle = soul ? '#dcffff' : '#fffce0';
    ctx.fillRect(21, 23, 6, 8);
    // Center iron mullion & base
    ctx.fillStyle = '#363d4a';
    ctx.fillRect(23, 17, 2, 20);
    ctx.fillStyle = '#1d2129';
    ctx.fillRect(12, 37, 24, 4);
    return canvas;
  }

  // 11i) Red Bed
  if (def.shape === 'bed') {
    const topTex = tileCanvases[TextureId.RED_BED_TOP];
    const sideTex = tileCanvases[TextureId.RED_BED_HEAD];
    // Bed legs
    ctx.fillStyle = '#6e4722';
    ctx.fillRect(10, 31, 4, 9);
    ctx.fillRect(34, 31, 4, 9);
    ctx.fillRect(22, 35, 4, 7);
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.86), shadeCanvas(sideTex, 0.68), 0.42, 0.96, 4);
    return canvas;
  }

  // 11j) Campfire
  if (def.shape === 'campfire') {
    const logTex = tileCanvases[TextureId.CAMPFIRE_LOG];
    const fireTex = tileCanvases[TextureId.CAMPFIRE_FIRE];
    drawIsoBox(ctx, logTex, shadeCanvas(logTex, 0.8), shadeCanvas(logTex, 0.6), 0.28, 0.96, 10);
    ctx.drawImage(fireTex, 0, 0, TILE_SIZE, TILE_SIZE, 8, 3, 32, 30);
    return canvas;
  }

  // 11k) Cauldron & Composter
  if (def.shape === 'cauldron' || def.shape === 'composter') {
    const topTex = tileCanvases[def.textures.top];
    const sideTex = tileCanvases[def.textures.side];
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.86), shadeCanvas(sideTex, 0.64), 0.92, 0.96, 1);
    return canvas;
  }

  // 11l) Lectern
  if (def.shape === 'lectern') {
    const topTex = tileCanvases[TextureId.LECTERN_TOP];
    const sideTex = tileCanvases[TextureId.LECTERN_SIDE];
    const lSide = shadeCanvas(sideTex, 0.84);
    const rSide = shadeCanvas(sideTex, 0.64);
    drawIsoBox(ctx, sideTex, lSide, rSide, 0.22, 0.88, 12);
    drawIsoBox(ctx, sideTex, lSide, rSide, 0.62, 0.44, 4);
    drawIsoBox(ctx, topTex, lSide, rSide, 0.24, 0.96, -8);
    return canvas;
  }

  // 11m) Anvil
  if (def.shape === 'anvil') {
    const tex = tileCanvases[TextureId.ANVIL];
    const lSide = shadeCanvas(tex, 0.88);
    const rSide = shadeCanvas(tex, 0.62);
    drawIsoBox(ctx, tex, lSide, rSide, 0.26, 0.82, 12);
    drawIsoBox(ctx, tex, lSide, rSide, 0.36, 0.44, 3);
    drawIsoBox(ctx, tex, lSide, rSide, 0.42, 0.96, -7);
    return canvas;
  }

  // 11n) Brewing Stand
  if (def.shape === 'brewing_stand') {
    // Stone plinth pads
    ctx.fillStyle = '#484f5c';
    ctx.fillRect(8, 36, 32, 6);
    ctx.fillStyle = '#7c8594';
    ctx.fillRect(10, 35, 28, 4);
    // Glowing golden Blaze Rod central pillar
    ctx.fillStyle = '#9c5210';
    ctx.fillRect(21, 8, 6, 29);
    ctx.fillStyle = '#f5b828';
    ctx.fillRect(22, 9, 4, 27);
    ctx.fillStyle = '#fff5b8';
    ctx.fillRect(23, 10, 2, 24);
    // Curved brass potion-holding arms
    ctx.fillStyle = '#b88630';
    ctx.fillRect(11, 14, 11, 3);
    ctx.fillRect(26, 17, 11, 3);
    ctx.fillRect(11, 17, 3, 7);
    ctx.fillRect(34, 20, 3, 7);
    // Miniature hanging flasks
    ctx.fillStyle = '#48a4f0';
    ctx.fillRect(9, 25, 7, 8);
    ctx.fillStyle = '#f24452';
    ctx.fillRect(32, 27, 7, 8);
    return canvas;
  }

  // 11o) Daylight Detector
  if (def.shape === 'daylight') {
    const topTex = tileCanvases[TextureId.DAYLIGHT_TOP];
    const sideTex = tileCanvases[TextureId.DAYLIGHT_SIDE];
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.84), shadeCanvas(sideTex, 0.64), 0.38, 1.0, 6);
    return canvas;
  }

  // 11p) Farmland
  if (def.shape === 'farmland') {
    const topTex = tileCanvases[TextureId.FARMLAND_DRY];
    const sideTex = tileCanvases[TextureId.DIRT];
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.84), shadeCanvas(sideTex, 0.64), 0.92, 1.0, 1);
    return canvas;
  }

  // 11q) Big Dripleaf
  if (def.shape === 'dripleaf') {
    const topTex = tileCanvases[TextureId.BIG_DRIPLEAF_TOP];
    const stemTex = tileCanvases[TextureId.BIG_DRIPLEAF_STEM];
    drawIsoBox(ctx, stemTex, shadeCanvas(stemTex, 0.84), shadeCanvas(stemTex, 0.64), 0.72, 0.24, 6);
    drawIsoBox(ctx, topTex, shadeCanvas(topTex, 0.78), shadeCanvas(topTex, 0.58), 0.16, 0.96, -9);
    return canvas;
  }

  // 11r) Azalea & Flowering Azalea Bush
  if (def.shape === 'azalea') {
    const topTex = tileCanvases[def.textures.top];
    const sideTex = tileCanvases[def.textures.side];
    ctx.fillStyle = '#5e3c22';
    ctx.fillRect(21, 30, 6, 12);
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.86), shadeCanvas(sideTex, 0.66), 0.68, 0.92, -3);
    return canvas;
  }

  // 11s) Tripwire Hook & Tripwire
  if (def.shape === 'tripwire_hook') {
    ctx.fillStyle = '#5c3a1d';
    ctx.fillRect(16, 8, 16, 20);
    ctx.fillStyle = '#a87442';
    ctx.fillRect(18, 10, 12, 16);
    ctx.strokeStyle = '#6c7585';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(24, 16);
    ctx.lineTo(24, 30);
    ctx.stroke();
    ctx.strokeStyle = '#dce4f0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(24, 34, 6, 0, Math.PI * 2);
    ctx.stroke();
    return canvas;
  }
  if (def.shape === 'tripwire') {
    ctx.strokeStyle = '#9aa4b2';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(7, 36);
    ctx.lineTo(41, 12);
    ctx.stroke();
    ctx.strokeStyle = '#f5faff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(7, 36);
    ctx.lineTo(41, 12);
    ctx.stroke();
    return canvas;
  }

  // 11t) Sculk Sensor
  if (def.shape === 'sculk_sensor') {
    const topTex = tileCanvases[TextureId.SCULK_SENSOR_TOP];
    const sideTex = tileCanvases[TextureId.SCULK_SENSOR_SIDE];
    drawIsoBox(ctx, topTex, shadeCanvas(sideTex, 0.84), shadeCanvas(sideTex, 0.64), 0.5, 1.0, 5);
    // 4 glowing acoustic cyan tendrils
    for (const [tx, ty] of [[15, 11], [30, 11], [18, 17], [27, 17]] as const) {
      ctx.fillStyle = '#125e6e';
      ctx.fillRect(tx, ty, 3, 9);
      ctx.fillStyle = '#38e8f5';
      ctx.fillRect(tx, ty - 2, 3, 5);
      ctx.fillStyle = '#ccffff';
      ctx.fillRect(tx + 1, ty - 2, 1, 2);
    }
    return canvas;
  }

  // 12) Standard Cube / Copper / Geode / Dripstone / Snow isometric icon
  const topTex = tileCanvases[def.textures.top];
  const frontTex = tileCanvases[def.textures.north ?? def.textures.side];
  const sideTex = tileCanvases[def.textures.side];
  const leftTex = shadeCanvas(frontTex, 0.84);
  const rightTex = shadeCanvas(sideTex, 0.64);
  drawIsoBox(ctx, topTex, leftTex, rightTex, 1.0, 1.0, 0);

  // Subtle floating snow-powder flakes around Powder Snow's isometric cube so hotbar slots distinguish it from dense Snow Block
  if (blockId === BlockId.POWDER_SNOW) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(10, 8, 2, 2);
    ctx.fillRect(36, 7, 2, 2);
    ctx.fillRect(23, 3, 2, 2);
    ctx.fillStyle = '#bfe8ff';
    ctx.fillRect(13, 5, 2, 2);
    ctx.fillRect(33, 10, 2, 2);
  }

  if (def.waxed) {
    drawWaxedBadge(ctx);
  }

  return canvas;
}

/**
 * Renders a crisp 48×48 3D isometric / miniature item icon data URL for any BlockId.
 */
export function renderIsometricBlockIcon(
  blockId: BlockId,
  tileCanvases: HTMLCanvasElement[],
): string {
  return renderIsometricBlockIconCanvas(blockId, tileCanvases).toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Main TextureAtlasBuilder
// ---------------------------------------------------------------------------

export class TextureAtlasBuilder {
  /**
   * Procedurally synthesizes all 241 "Artisanal Geo-Craft" 32×32 textures
   * (Phase 1 terrain/building + Phase 2 Redstone & brass-machinery +
   * Phase 3 Brushed Copper & Art Deco Cut Copper + Phase 4 Caves & Cliffs
   * + Phase 5 full MC 1.17 Redstone, Workstations, Lush Caves, Woods & Farming),
   * packs them into a GPU `THREE.DataArrayTexture`, and renders 48×48 canvases &
   * data URLs for every registered block and item.
   */
  static build(): TextureAtlasResult {
    const surfaces: PixelSurface[] = new Array(TEXTURE_COUNT);
    for (let i = 0; i < TEXTURE_COUNT; i++) {
      surfaces[i] = new PixelSurface();
    }

    // Phase 1 Core Terrain & Building (0..19)
    paintDirt(surfaces[TextureId.DIRT]);
    paintGrassTop(surfaces[TextureId.GRASS_TOP]);
    paintGrassSide(surfaces[TextureId.GRASS_SIDE], surfaces[TextureId.DIRT]);
    paintStone(surfaces[TextureId.STONE]);
    paintCobblestone(surfaces[TextureId.COBBLESTONE]);
    paintDeepslate(surfaces[TextureId.DEEPSLATE]);
    paintBedrock(surfaces[TextureId.BEDROCK]);
    paintOakLogTop(surfaces[TextureId.OAK_LOG_TOP]);
    paintOakLogSide(surfaces[TextureId.OAK_LOG_SIDE]);
    paintOakPlanks(surfaces[TextureId.OAK_PLANKS]);
    paintOakLeaves(surfaces[TextureId.OAK_LEAVES]);
    paintSand(surfaces[TextureId.SAND]);
    paintWater(surfaces[TextureId.WATER]);
    paintTorch(surfaces[TextureId.TORCH]);
    paintGlowLantern(surfaces[TextureId.GLOW_LANTERN]);
    paintGlass(surfaces[TextureId.GLASS]);
    paintGravel(surfaces[TextureId.GRAVEL]);
    paintCoalOre(surfaces[TextureId.COAL_ORE], surfaces[TextureId.STONE]);
    paintIronOre(surfaces[TextureId.IRON_ORE], surfaces[TextureId.STONE]);
    paintBricks(surfaces[TextureId.BRICKS]);

    // Phase 2 Full Redstone System & Brass Machinery (20..55)
    paintRedstoneOre(surfaces[TextureId.REDSTONE_ORE], surfaces[TextureId.STONE]);
    paintDeepslateRedstoneOre(surfaces[TextureId.DEEPSLATE_REDSTONE_ORE], surfaces[TextureId.DEEPSLATE]);
    paintRedstoneBlock(surfaces[TextureId.REDSTONE_BLOCK]);
    paintRedstoneDust(surfaces[TextureId.REDSTONE_DUST]);
    paintRedstoneTorch(surfaces[TextureId.REDSTONE_TORCH_ON], true);
    paintRedstoneTorch(surfaces[TextureId.REDSTONE_TORCH_OFF], false);
    paintLeverBase(surfaces[TextureId.LEVER_BASE]);
    paintLeverHandle(surfaces[TextureId.LEVER_HANDLE]);
    paintDiodeBase(surfaces[TextureId.DIODE_BASE]);
    paintDiodeLock(surfaces[TextureId.DIODE_LOCK]);
    paintObserverFront(surfaces[TextureId.OBSERVER_FRONT]);
    paintObserverBack(surfaces[TextureId.OBSERVER_BACK_OFF], false);
    paintObserverBack(surfaces[TextureId.OBSERVER_BACK_ON], true);
    paintObserverTop(surfaces[TextureId.OBSERVER_TOP]);
    paintObserverSide(surfaces[TextureId.OBSERVER_SIDE]);
    paintPistonSide(surfaces[TextureId.PISTON_SIDE]);
    paintPistonBottom(surfaces[TextureId.PISTON_BOTTOM]);
    paintPistonTop(surfaces[TextureId.PISTON_TOP]);
    paintPistonTopSticky(surfaces[TextureId.PISTON_TOP_STICKY], surfaces[TextureId.PISTON_TOP]);
    paintPistonInner(surfaces[TextureId.PISTON_INNER]);
    paintSlimeBlock(surfaces[TextureId.SLIME_BLOCK]);
    paintObsidian(surfaces[TextureId.OBSIDIAN]);
    paintRedstoneLamp(surfaces[TextureId.REDSTONE_LAMP_OFF], false);
    paintRedstoneLamp(surfaces[TextureId.REDSTONE_LAMP_ON], true);
    paintIronDoor(surfaces[TextureId.IRON_DOOR_TOP], true);
    paintIronDoor(surfaces[TextureId.IRON_DOOR_BOTTOM], false);
    paintOakDoor(surfaces[TextureId.OAK_DOOR_TOP], true);
    paintOakDoor(surfaces[TextureId.OAK_DOOR_BOTTOM], false);
    paintIronTrapdoor(surfaces[TextureId.IRON_TRAPDOOR]);
    paintNoteBlock(surfaces[TextureId.NOTE_BLOCK]);
    paintChestBase(surfaces[TextureId.CHEST_FRONT], 'front');
    paintChestBase(surfaces[TextureId.CHEST_SIDE], 'side');
    paintChestBase(surfaces[TextureId.CHEST_TOP], 'top');
    paintHopperTop(surfaces[TextureId.HOPPER_TOP]);
    paintHopperSide(surfaces[TextureId.HOPPER_SIDE]);
    paintHopperInside(surfaces[TextureId.HOPPER_INSIDE]);

    // Phase 3 Full 1.17 Copper System — Brushed Red-Copper & Art Deco Diamond Cut Copper (56..68)
    paintCopperOreBase(surfaces[TextureId.COPPER_ORE], surfaces[TextureId.STONE], 5603);
    paintCopperOreBase(surfaces[TextureId.DEEPSLATE_COPPER_ORE], surfaces[TextureId.DEEPSLATE], 5701);
    paintCopperBlock(surfaces[TextureId.COPPER_BLOCK_0], 0);
    paintCopperBlock(surfaces[TextureId.COPPER_BLOCK_1], 1);
    paintCopperBlock(surfaces[TextureId.COPPER_BLOCK_2], 2);
    paintCopperBlock(surfaces[TextureId.COPPER_BLOCK_3], 3);
    paintCutCopper(surfaces[TextureId.CUT_COPPER_0], 0);
    paintCutCopper(surfaces[TextureId.CUT_COPPER_1], 1);
    paintCutCopper(surfaces[TextureId.CUT_COPPER_2], 2);
    paintCutCopper(surfaces[TextureId.CUT_COPPER_3], 3);
    paintLightningRod(surfaces[TextureId.LIGHTNING_ROD_IDLE], false);
    paintLightningRod(surfaces[TextureId.LIGHTNING_ROD_ACTIVE], true);
    paintWaxOverlay(surfaces[TextureId.WAX_OVERLAY]);

    // Phase 4 1.17 Caves & Cliffs Ecosystem — Geodes, Glow Berries, Dripstone, Snow & Candles (69..83)
    paintSmoothBasalt(surfaces[TextureId.SMOOTH_BASALT]);
    paintCalcite(surfaces[TextureId.CALCITE]);
    paintAmethystBlock(surfaces[TextureId.AMETHYST_BLOCK]);
    paintBuddingAmethyst(surfaces[TextureId.BUDDING_AMETHYST], surfaces[TextureId.AMETHYST_BLOCK]);
    paintAmethystCrystal(surfaces[TextureId.AMETHYST_CRYSTAL]);
    paintCaveVines(surfaces[TextureId.CAVE_VINES], false);
    paintCaveVines(surfaces[TextureId.CAVE_VINES_LIT], true);
    paintDripstoneBlock(surfaces[TextureId.DRIPSTONE_BLOCK]);
    paintPointedDripstone(surfaces[TextureId.POINTED_DRIPSTONE]);
    paintSnowBlock(surfaces[TextureId.SNOW_BLOCK]);
    paintPowderSnow(surfaces[TextureId.POWDER_SNOW]);
    paintCandle(surfaces[TextureId.CANDLE_WAX], 'wax');
    paintCandle(surfaces[TextureId.CANDLE_AMETHYST], 'amethyst');
    paintCandle(surfaces[TextureId.CANDLE_VERDIGRIS], 'verdigris');
    paintCandle(surfaces[TextureId.CANDLE_CRIMSON], 'crimson');

    // Wave 1 / Phase 5 Full MC 1.17 Block Expansion (84..240 + neutral spares 183..185)
    paintExtraBlockTextures(surfaces);

    const tileCanvases = surfaces.map((s) => s.toCanvas());

    // Pack all TEXTURE_COUNT (241) layers into a contiguous RGBA Uint8Array for DataArrayTexture.
    // DataArrayTexture uses flipY = false on both WebGPU and WebGL2, so we vertically
    // reverse canvas rows once here on CPU (buffer row 0 -> v=0 bottom, row 31 -> v=1 top).
    const layerByteSize = TILE_SIZE * TILE_SIZE * 4;
    const rowByteSize = TILE_SIZE * 4;
    const packed = new Uint8Array(layerByteSize * TEXTURE_COUNT);

    for (let layer = 0; layer < TEXTURE_COUNT; layer++) {
      const src = surfaces[layer].data;
      const layerOffset = layer * layerByteSize;
      for (let dstY = 0; dstY < TILE_SIZE; dstY++) {
        const srcY = TILE_SIZE - 1 - dstY;
        const srcStart = srcY * rowByteSize;
        const dstStart = layerOffset + dstY * rowByteSize;
        packed.set(src.subarray(srcStart, srcStart + rowByteSize), dstStart);
      }
    }

    const textureArray = new THREE.DataArrayTexture(packed, TILE_SIZE, TILE_SIZE, TEXTURE_COUNT);
    textureArray.format = THREE.RGBAFormat;
    textureArray.type = THREE.UnsignedByteType;
    textureArray.colorSpace = THREE.SRGBColorSpace;
    textureArray.wrapS = THREE.RepeatWrapping;
    textureArray.wrapT = THREE.RepeatWrapping;
    textureArray.magFilter = THREE.NearestFilter;
    textureArray.minFilter = THREE.NearestMipmapLinearFilter;
    textureArray.generateMipmaps = true;
    textureArray.anisotropy = 4;
    textureArray.flipY = false;
    textureArray.needsUpdate = true;

    // Pre-compute 48×48 icon canvases, data URLs & representative particle colors for ALL registered BlockIds
    const iconCanvases = new Map<BlockId, HTMLCanvasElement>();
    const iconDataUrls = new Map<BlockId, string>();
    const blockColors = new Map<BlockId, number>();

    // Curated vibrant break-particle colors for custom/Phase 4/Phase 5 blocks & items
    const curatedBlockColors: Partial<Record<BlockId, number>> = {
      [BlockId.REDSTONE_DUST]: 0xd82820,
      [BlockId.HONEYCOMB]: 0xf5b82e,
      [BlockId.SMOOTH_BASALT]: 0x2e323f,
      [BlockId.CALCITE]: 0xebe3d2,
      [BlockId.AMETHYST_BLOCK]: 0x8f4fd4,
      [BlockId.BUDDING_AMETHYST]: 0x9b5be3,
      [BlockId.SMALL_AMETHYST_BUD]: 0xb274f2,
      [BlockId.MEDIUM_AMETHYST_BUD]: 0xbc82f7,
      [BlockId.LARGE_AMETHYST_BUD]: 0xc994fc,
      [BlockId.AMETHYST_CLUSTER]: 0xd8adff,
      [BlockId.CAVE_VINES]: 0x5aa648,
      [BlockId.DRIPSTONE_BLOCK]: 0x91745c,
      [BlockId.POINTED_DRIPSTONE]: 0xa3856b,
      [BlockId.SNOW_BLOCK]: 0xe8f3fc,
      [BlockId.POWDER_SNOW]: 0xf5faff,
      [BlockId.CANDLE]: 0xe6c47a,
      [BlockId.AMETHYST_CANDLE]: 0xa564e0,
      [BlockId.VERDIGRIS_CANDLE]: 0x52b09e,
      [BlockId.CRIMSON_CANDLE]: 0xd43f38,
      [BlockId.AMETHYST_SHARD]: 0xc78cff,
      [BlockId.GLOW_BERRIES]: 0xffc83d,
      [BlockId.FLINT_AND_STEEL]: 0x9aa4b2,
      [BlockId.LEATHER_BOOTS]: 0xa36136,
      [BlockId.AXOLOTL_BUCKET]: 0xff9ebc,
      [BlockId.TNT]: 0xd43228,
      [BlockId.HONEY_BLOCK]: 0xf2a522,
      [BlockId.SCULK_SENSOR]: 0x22c4d4,
      [BlockId.LAVA]: 0xf56e14,
      [BlockId.FIRE]: 0xffa624,
      [BlockId.SOUL_TORCH]: 0x3ae6f2,
      [BlockId.LANTERN]: 0xffc942,
      [BlockId.SOUL_LANTERN]: 0x38e0f0,
      [BlockId.GLOW_LICHEN]: 0x8de0c4,
      [BlockId.SPORE_BLOSSOM]: 0xe878aa,
      [BlockId.POPPY]: 0xe32924,
      [BlockId.DANDELION]: 0xf7cc2e,
    };

    for (const key of Object.keys(BLOCK_DEFS)) {
      const id = Number(key) as BlockId;
      const def = BLOCK_DEFS[id];
      if (!def) continue;

      const iconCanvas = renderIsometricBlockIconCanvas(id, tileCanvases);
      iconCanvases.set(id, iconCanvas);
      iconDataUrls.set(id, iconCanvas.toDataURL('image/png'));

      if (id === BlockId.AIR) continue;

      const curated = curatedBlockColors[id];
      if (curated !== undefined) {
        blockColors.set(id, curated);
      } else {
        const repTexId = id === BlockId.GRASS ? TextureId.GRASS_TOP : def.textures.side;
        blockColors.set(id, surfaces[repTexId].computeAverageColor());
      }
    }

    return {
      textureArray,
      tileCanvases,
      iconCanvases,
      iconDataUrls,
      blockColors,
      dispose() {
        textureArray.dispose();
      },
    };
  }
}

/** Convenience helper matching functional import style. */
export function buildTextureAtlas(): TextureAtlasResult {
  return TextureAtlasBuilder.build();
}
