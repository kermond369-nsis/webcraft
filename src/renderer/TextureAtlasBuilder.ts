import * as THREE from 'three/webgpu';
import {
  BlockId,
  BLOCK_DEFS,
  TEXTURE_COUNT,
  TextureId,
} from '../voxel/BlockRegistry';
import { drawExtraItemIcon } from './textures/ExtraItemIcons';
import { paintCavesTextures } from './textures/CavesTextures';
import { paintCoreTerrainTextures } from './textures/CoreTerrainTextures';
import { paintCopperTextures } from './textures/CopperTextures';
import { paintExtraBlockTextures } from './textures/ExtraBlockTextures';
import { paintRedstoneTextures } from './textures/RedstoneTextures';
import { PixelSurface, TILE_SIZE, clampByte } from './textures/TextureSurface';

export {
  PixelSurface,
  TILE_SIZE,
  clampByte,
  hash2i,
  hexRgb,
  lerpRgb,
  scaleRgb,
  smoothstep,
  tileFbm,
  tileNoise,
  wrapMod,
} from './textures/TextureSurface';
export type { RGB, RGBA } from './textures/TextureSurface';

/** Isometric HUD icon canvas resolution in pixels. */
export const ICON_SIZE = 48;

export interface TextureAtlasResult {
  /** GPU 2D Texture Array (32×32×TEXTURE_COUNT, RGBA, sRGB, RepeatWrapping, mipmapped). */
  textureArray: THREE.DataArrayTexture;
  /** Individual 32×32 procedural canvases indexed by TextureId (y=0 is top). */
  tileCanvases: HTMLCanvasElement[];
  /** Individual 48×48 procedural/isometric icon canvases keyed by BlockId. */
  iconCanvases: Map<BlockId, HTMLCanvasElement>;
  /** Crisp 48×48 isometric miniature block icon data URLs for HUD hotbar & inventory. */
  iconDataUrls: Map<BlockId, string>;
  /** Representative sRGB hex color per BlockId (used by EffectsRenderer particle bursts). */
  blockColors: Map<BlockId, number>;
  /** Releases GPU texture resources. */
  dispose(): void;
}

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

    // Material groups live under textures/ and share the deterministic PixelSurface primitives.
    paintCoreTerrainTextures(surfaces);
    paintRedstoneTextures(surfaces);
    paintCopperTextures(surfaces);
    paintCavesTextures(surfaces);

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

    let disposed = false;
    return {
      textureArray,
      tileCanvases,
      iconCanvases,
      iconDataUrls,
      blockColors,
      dispose() {
        if (disposed) return;
        disposed = true;
        textureArray.dispose();
      },
    };
  }
}

/** Convenience helper matching functional import style. */
export function buildTextureAtlas(): TextureAtlasResult {
  return TextureAtlasBuilder.build();
}
