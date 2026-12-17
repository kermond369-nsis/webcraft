/** Shared deterministic pixel surface and tileable noise helpers for procedural textures. */
export const TILE_SIZE = 32;

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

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
