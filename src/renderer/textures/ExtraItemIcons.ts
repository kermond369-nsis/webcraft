/**
 * Procedural 48×48 Artisanal Item Icon Renderer for WebCraft 1.17.
 * Paints crisp, bold, transparent-background silhouettes for ALL 129 expanded item-only
 * `BlockId`s (`256..435`) so both 2D HUD icons (`iconDataUrls`) and 3D pixel-extruded
 * held/dropped item meshes (`iconCanvases`) render cleanly without consuming GPU array layers.
 */

import { BlockId } from '../../voxel/BlockRegistry';

interface MaterialPalette {
  dark: string;
  mid: string;
  lit: string;
  spec: string;
  trim: string;
}

const TOOL_PALETTES: Record<'wood' | 'stone' | 'iron' | 'gold' | 'diamond', MaterialPalette> = {
  wood: { dark: '#4f2f16', mid: '#8f5e31', lit: '#c28b4e', spec: '#e6ba7e', trim: '#6b4220' },
  stone: { dark: '#3c414a', mid: '#727a86', lit: '#9da6b3', spec: '#cfd7e2', trim: '#535a66' },
  iron: { dark: '#48505e', mid: '#98a3b3', lit: '#d0d9e6', spec: '#f5f9ff', trim: '#6d7787' },
  gold: { dark: '#7a4d08', mid: '#d99c1e', lit: '#fad24b', spec: '#fff6b8', trim: '#a86e10' },
  diamond: { dark: '#115861', mid: '#22a6b0', lit: '#5ae8e8', spec: '#d0ffff', trim: '#177c85' },
};

const ARMOR_PALETTES: Record<'leather' | 'iron' | 'gold' | 'diamond', MaterialPalette> = {
  leather: { dark: '#3f2212', mid: '#8c5028', lit: '#ba723e', spec: '#de9862', trim: '#e6c47e' },
  iron: { dark: '#3c4350', mid: '#8893a3', lit: '#c4cedc', spec: '#eef4fc', trim: '#5c6675' },
  gold: { dark: '#6e4208', mid: '#cf9218', lit: '#f7ca40', spec: '#fff4ad', trim: '#9e660c' },
  diamond: { dark: '#0f5057', mid: '#1e98a3', lit: '#52e4e4', spec: '#c8ffff', trim: '#16757e' },
};

// ---------------------------------------------------------------------------
// Reusable Shape Builders (Ingots, Dusts, Tools, Buckets, Armor, Discs, Potions)
// ---------------------------------------------------------------------------

function drawIngot(
  ctx: CanvasRenderingContext2D,
  dark: string,
  mid: string,
  lit: string,
  spec: string,
  stamp: string,
): void {
  ctx.save();
  // Right shaded wall
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.moveTo(26, 37);
  ctx.lineTo(41, 26);
  ctx.lineTo(39, 18);
  ctx.lineTo(26, 28);
  ctx.closePath();
  ctx.fill();

  // Left wall
  ctx.fillStyle = mid;
  ctx.beginPath();
  ctx.moveTo(7, 27);
  ctx.lineTo(26, 37);
  ctx.lineTo(26, 28);
  ctx.lineTo(9, 19);
  ctx.closePath();
  ctx.fill();

  // Top face
  ctx.fillStyle = lit;
  ctx.beginPath();
  ctx.moveTo(9, 19);
  ctx.lineTo(26, 28);
  ctx.lineTo(39, 18);
  ctx.lineTo(22, 10);
  ctx.closePath();
  ctx.fill();

  // Specular highlight & recessed stamp
  ctx.fillStyle = spec;
  ctx.beginPath();
  ctx.moveTo(13, 18);
  ctx.lineTo(22, 12.5);
  ctx.lineTo(33, 18);
  ctx.lineTo(24, 22.5);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = stamp;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(18, 18.5);
  ctx.lineTo(24, 15);
  ctx.lineTo(29, 18);
  ctx.lineTo(23, 21);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawNuggetCluster(
  ctx: CanvasRenderingContext2D,
  dark: string,
  mid: string,
  lit: string,
  spec: string,
): void {
  const chunks: ReadonlyArray<readonly [number, number, number, number, string]> = [
    [11, 19, 26, 17, dark],
    [14, 14, 20, 18, mid],
    [17, 10, 13, 12, lit],
    [19, 12, 6, 5, spec],
    [9, 25, 10, 10, mid],
    [29, 23, 9, 11, dark],
    [15, 31, 16, 7, mid],
    [26, 17, 7, 7, lit],
    [28, 18, 3, 3, spec],
    [13, 26, 5, 4, lit],
  ];
  for (const [x, y, w, h, col] of chunks) {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, w, h);
  }
}

function drawPowderMound(
  ctx: CanvasRenderingContext2D,
  dark: string,
  mid: string,
  lit: string,
  spec: string,
): void {
  const specks: ReadonlyArray<readonly [number, number, number, number, string]> = [
    [10, 27, 28, 9, dark],
    [13, 22, 22, 11, mid],
    [17, 17, 14, 10, lit],
    [20, 14, 8, 6, spec],
    [8, 31, 6, 4, mid],
    [34, 30, 6, 4, mid],
    [13, 35, 8, 3, dark],
    [27, 35, 8, 3, dark],
    [19, 29, 10, 5, lit],
    [26, 22, 4, 3, spec],
    [16, 25, 3, 3, spec],
  ];
  for (const [x, y, w, h, col] of specks) {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, w, h);
  }
}

function drawToolHandle(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#422612';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();

  ctx.strokeStyle = '#915e32';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function drawToolIcon(
  ctx: CanvasRenderingContext2D,
  kind: 'pickaxe' | 'axe' | 'shovel' | 'sword' | 'hoe',
  pal: MaterialPalette,
): void {
  ctx.save();
  if (kind === 'pickaxe') {
    drawToolHandle(ctx, 9, 39, 34, 14);
    ctx.lineCap = 'round';
    ctx.strokeStyle = pal.dark;
    ctx.lineWidth = 7.5;
    ctx.beginPath();
    ctx.moveTo(15, 10);
    ctx.quadraticCurveTo(31, 9, 39, 33);
    ctx.stroke();

    ctx.strokeStyle = pal.mid;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(15, 10);
    ctx.quadraticCurveTo(31, 9, 39, 33);
    ctx.stroke();

    ctx.strokeStyle = pal.spec;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(15, 9);
    ctx.quadraticCurveTo(31, 8, 38, 29);
    ctx.stroke();

    ctx.fillStyle = pal.lit;
    ctx.fillRect(29, 12, 7, 7);
    ctx.fillStyle = pal.dark;
    ctx.fillRect(31, 14, 3, 3);
  } else if (kind === 'axe') {
    drawToolHandle(ctx, 10, 39, 35, 13);
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(22, 11);
    ctx.quadraticCurveTo(35, 6, 40, 18);
    ctx.quadraticCurveTo(39, 29, 28, 30);
    ctx.lineTo(25, 22);
    ctx.lineTo(30, 17);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.beginPath();
    ctx.moveTo(23, 12);
    ctx.quadraticCurveTo(34, 8, 38, 18);
    ctx.quadraticCurveTo(37, 27, 29, 28);
    ctx.lineTo(26, 21);
    ctx.lineTo(31, 16);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = pal.spec;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(28, 10);
    ctx.quadraticCurveTo(39, 13, 37, 26);
    ctx.stroke();

    ctx.fillStyle = pal.lit;
    ctx.fillRect(28, 14, 6, 6);
    ctx.fillStyle = pal.dark;
    ctx.fillRect(30, 16, 2, 2);
  } else if (kind === 'shovel') {
    drawToolHandle(ctx, 9, 39, 30, 18);
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(25, 17);
    ctx.lineTo(33, 8);
    ctx.lineTo(41, 8);
    ctx.lineTo(40, 16);
    ctx.lineTo(31, 24);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.beginPath();
    ctx.moveTo(27, 17);
    ctx.lineTo(34, 10);
    ctx.lineTo(39, 10);
    ctx.lineTo(38, 15);
    ctx.lineTo(31, 22);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.spec;
    ctx.beginPath();
    ctx.moveTo(31, 14);
    ctx.lineTo(38, 10);
    ctx.lineTo(35, 16);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'sword') {
    // Diagonal blade (upper-right) + crossguard + walnut hilt + metallic pommel (lower-left)
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(18, 25);
    ctx.lineTo(37, 6);
    ctx.lineTo(42, 6);
    ctx.lineTo(42, 11);
    ctx.lineTo(23, 30);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.beginPath();
    ctx.moveTo(20, 25);
    ctx.lineTo(38, 7.5);
    ctx.lineTo(40.5, 7.5);
    ctx.lineTo(40.5, 10);
    ctx.lineTo(23, 28);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = pal.spec;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(21, 25);
    ctx.lineTo(39.5, 8.5);
    ctx.stroke();

    // Crossguard
    ctx.strokeStyle = pal.dark;
    ctx.lineWidth = 6;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(13, 22);
    ctx.lineTo(26, 35);
    ctx.stroke();
    ctx.strokeStyle = pal.lit;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(14, 23);
    ctx.lineTo(25, 34);
    ctx.stroke();

    // Grip & pommel
    drawToolHandle(ctx, 9, 39, 19, 29);
    ctx.fillStyle = pal.dark;
    ctx.fillRect(6, 36, 6, 6);
    ctx.fillStyle = pal.lit;
    ctx.fillRect(7, 37, 4, 4);
  } else {
    // Hoe: diagonal handle + curved horizontal tilling blade extending left-top
    drawToolHandle(ctx, 10, 39, 35, 14);
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(37, 13);
    ctx.lineTo(32, 8);
    ctx.lineTo(15, 9);
    ctx.lineTo(13, 17);
    ctx.lineTo(20, 17);
    ctx.lineTo(21, 14);
    ctx.lineTo(31, 16);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.beginPath();
    ctx.moveTo(35, 13);
    ctx.lineTo(31, 10);
    ctx.lineTo(17, 11);
    ctx.lineTo(15, 15.5);
    ctx.lineTo(20, 15);
    ctx.lineTo(21, 12.5);
    ctx.lineTo(31, 14.5);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = pal.spec;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(17, 10.5);
    ctx.lineTo(32, 10);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBucketIcon(
  ctx: CanvasRenderingContext2D,
  fill: 'empty' | 'water' | 'lava' | 'powder_snow' | 'milk',
): void {
  ctx.save();
  // Arched wire handle
  ctx.strokeStyle = '#6c7684';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(24, 17, 13, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();

  // Outer tapered steel bucket outline
  ctx.fillStyle = '#3f4754';
  ctx.beginPath();
  ctx.moveTo(9, 17);
  ctx.lineTo(39, 17);
  ctx.lineTo(34, 41);
  ctx.lineTo(14, 41);
  ctx.closePath();
  ctx.fill();

  // Brushed steel body
  ctx.fillStyle = '#8b96a6';
  ctx.beginPath();
  ctx.moveTo(11, 18);
  ctx.lineTo(37, 18);
  ctx.lineTo(32.5, 39.5);
  ctx.lineTo(15.5, 39.5);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#c8d1de';
  ctx.beginPath();
  ctx.moveTo(13, 18);
  ctx.lineTo(22, 18);
  ctx.lineTo(21, 39.5);
  ctx.lineTo(16.5, 39.5);
  ctx.closePath();
  ctx.fill();

  // Top rim ellipse
  ctx.fillStyle = '#4b5362';
  ctx.beginPath();
  ctx.ellipse(24, 17.5, 14.5, 4.8, 0, 0, Math.PI * 2);
  ctx.fill();

  // Interior contents
  if (fill === 'empty') {
    ctx.fillStyle = '#242933';
    ctx.beginPath();
    ctx.ellipse(24, 18, 11.5, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (fill === 'water') {
    ctx.fillStyle = '#248cd4';
    ctx.beginPath();
    ctx.ellipse(24, 17.5, 12.2, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#88e5ff';
    ctx.fillRect(16, 16, 8, 2);
  } else if (fill === 'lava') {
    ctx.fillStyle = '#e84e10';
    ctx.beginPath();
    ctx.ellipse(24, 17.5, 12.5, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffc82e';
    ctx.beginPath();
    ctx.ellipse(24, 17.2, 8.5, 2.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff9c4';
    ctx.fillRect(20, 16.5, 5, 1.5);
  } else if (fill === 'powder_snow') {
    ctx.fillStyle = '#d4e8f7';
    ctx.beginPath();
    ctx.ellipse(24, 16.5, 12.5, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(22, 15, 8.5, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (fill === 'milk') {
    ctx.fillStyle = '#f2f0e8';
    ctx.beginPath();
    ctx.ellipse(24, 17.5, 12.2, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(16, 16, 9, 2);
  }

  // Front steel rim lip highlight
  ctx.strokeStyle = '#e2e9f2';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(24, 18, 13.5, 3.8, 0, 0.08, Math.PI - 0.08);
  ctx.stroke();
  ctx.restore();
}

function drawMusicDisc(
  ctx: CanvasRenderingContext2D,
  rimCol: string,
  labelDark: string,
  labelLit: string,
  isPigstep = false,
): void {
  ctx.save();
  // Outer elliptical vinyl disc
  ctx.fillStyle = isPigstep ? '#8c5610' : '#181a22';
  ctx.beginPath();
  ctx.ellipse(24, 25, 19, 14, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isPigstep ? '#2e161c' : '#2a2e38';
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 16.8, 12, 0, 0, Math.PI * 2);
  ctx.fill();

  // Specular vinyl groove arcs
  ctx.strokeStyle = rimCol;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 13.5, 9.5, 0, -2.5, -0.7);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 11.5, 8, 0, 0.6, 2.3);
  ctx.stroke();

  // Colored center record label
  ctx.fillStyle = labelDark;
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 7.5, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = labelLit;
  ctx.beginPath();
  ctx.ellipse(23.5, 24, 5.5, 4, 0, 0, Math.PI * 2);
  ctx.fill();

  // Center spindle hole
  ctx.fillStyle = '#12141a';
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 2.1, 1.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawArmorIcon(
  ctx: CanvasRenderingContext2D,
  piece: 'helmet' | 'chestplate' | 'leggings' | 'boots',
  pal: MaterialPalette,
): void {
  ctx.save();
  if (piece === 'helmet') {
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(10, 35);
    ctx.lineTo(10, 19);
    ctx.quadraticCurveTo(10, 9, 24, 9);
    ctx.quadraticCurveTo(38, 9, 38, 19);
    ctx.lineTo(38, 35);
    ctx.lineTo(29, 35);
    ctx.lineTo(29, 24);
    ctx.lineTo(26, 24);
    ctx.lineTo(26, 29);
    ctx.lineTo(22, 29);
    ctx.lineTo(22, 24);
    ctx.lineTo(19, 24);
    ctx.lineTo(19, 35);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.beginPath();
    ctx.moveTo(12, 33);
    ctx.lineTo(12, 19);
    ctx.quadraticCurveTo(12, 11, 24, 11);
    ctx.quadraticCurveTo(36, 11, 36, 19);
    ctx.lineTo(36, 33);
    ctx.lineTo(31, 33);
    ctx.lineTo(31, 22);
    ctx.lineTo(25.5, 22);
    ctx.lineTo(25.5, 27);
    ctx.lineTo(22.5, 27);
    ctx.lineTo(22.5, 22);
    ctx.lineTo(17, 22);
    ctx.lineTo(17, 33);
    ctx.closePath();
    ctx.fill();

    // Sunlit helmet dome & brow highlight
    ctx.fillStyle = pal.lit;
    ctx.fillRect(14, 13, 14, 7);
    ctx.fillStyle = pal.spec;
    ctx.fillRect(16, 13, 7, 3);
    ctx.fillStyle = pal.trim;
    ctx.fillRect(12, 19, 24, 2);
  } else if (piece === 'chestplate') {
    // Broad shouldered cuirass / armored tunic
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(7, 11);
    ctx.lineTo(18, 9);
    ctx.lineTo(21, 14);
    ctx.lineTo(27, 14);
    ctx.lineTo(30, 9);
    ctx.lineTo(41, 11);
    ctx.lineTo(41, 24);
    ctx.lineTo(34, 24);
    ctx.lineTo(34, 40);
    ctx.lineTo(14, 40);
    ctx.lineTo(14, 24);
    ctx.lineTo(7, 24);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.fillRect(9, 13, 30, 9);
    ctx.fillRect(16, 16, 16, 22);
    // Neckline cutout restore
    ctx.clearRect(21, 9, 6, 5);
    ctx.fillStyle = pal.dark;
    ctx.fillRect(20, 14, 8, 2);

    ctx.fillStyle = pal.lit;
    ctx.fillRect(10, 13, 12, 8);
    ctx.fillRect(17, 17, 7, 19);
    ctx.fillStyle = pal.spec;
    ctx.fillRect(11, 14, 5, 4);
    ctx.fillRect(18, 18, 3, 11);

    // Waist trim belt
    ctx.fillStyle = pal.trim;
    ctx.fillRect(16, 33, 16, 3);
  } else if (piece === 'leggings') {
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.moveTo(11, 9);
    ctx.lineTo(37, 9);
    ctx.lineTo(36, 40);
    ctx.lineTo(26, 40);
    ctx.lineTo(24, 23);
    ctx.lineTo(22, 40);
    ctx.lineTo(12, 40);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = pal.mid;
    ctx.fillRect(13, 11, 22, 9);
    ctx.fillRect(13.5, 20, 8, 18);
    ctx.fillRect(26.5, 20, 8, 18);

    ctx.fillStyle = pal.lit;
    ctx.fillRect(14, 12, 10, 7);
    ctx.fillRect(14, 20, 4, 16);
    ctx.fillRect(27, 20, 4, 16);
    ctx.fillStyle = pal.spec;
    ctx.fillRect(15, 24, 3, 5);
    ctx.fillRect(28, 24, 3, 5);

    // Belt buckle
    ctx.fillStyle = pal.trim;
    ctx.fillRect(13, 11, 22, 3);
    ctx.fillStyle = pal.spec;
    ctx.fillRect(22, 11, 4, 3);
  } else {
    // Pair of heavy armored sabaton boots
    const drawSabaton = (ox: number, oy: number, flip: boolean) => {
      ctx.save();
      ctx.translate(ox, oy);
      if (flip) ctx.scale(-1, 1);
      ctx.fillStyle = pal.dark;
      ctx.fillRect(-7, 2, 14, 19);
      ctx.fillRect(-7, 13, 19, 8);
      ctx.fillStyle = pal.mid;
      ctx.fillRect(-5, 4, 10, 15);
      ctx.fillRect(-5, 14, 15, 5);
      ctx.fillStyle = pal.lit;
      ctx.fillRect(-4, 5, 5, 12);
      ctx.fillRect(2, 15, 7, 3);
      ctx.fillStyle = pal.spec;
      ctx.fillRect(-4, 5, 2, 6);
      ctx.fillStyle = pal.trim;
      ctx.fillRect(-6, 3, 12, 3);
      ctx.restore();
    };
    drawSabaton(16, 15, true);
    drawSabaton(31, 18, false);
  }
  ctx.restore();
}

function drawPotionBottle(
  ctx: CanvasRenderingContext2D,
  liquidDark: string,
  liquidMid: string,
  liquidLit: string,
  shimmer = true,
): void {
  ctx.save();
  // Cork stopper
  ctx.fillStyle = '#6b4220';
  ctx.fillRect(19, 6, 10, 6);
  ctx.fillStyle = '#a86e3b';
  ctx.fillRect(20, 6, 6, 4);

  // Glass bottle neck & flanged lip
  ctx.fillStyle = '#5e7385';
  ctx.fillRect(17, 11, 14, 3);
  ctx.fillRect(19, 14, 10, 6);
  ctx.fillStyle = '#c4dff0';
  ctx.fillRect(18, 11, 12, 2);
  ctx.fillRect(20, 14, 8, 5);

  // Outer round-bottomed alchemist glass flask silhouette
  ctx.fillStyle = '#52687a';
  ctx.beginPath();
  ctx.arc(24, 30, 13.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#d4ecf7';
  ctx.beginPath();
  ctx.arc(24, 30, 12, 0, Math.PI * 2);
  ctx.fill();

  // Rich colored liquid filling lower 75% of flask
  ctx.save();
  ctx.beginPath();
  ctx.arc(24, 30, 10.6, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = liquidDark;
  ctx.fillRect(12, 23, 24, 20);

  ctx.fillStyle = liquidMid;
  ctx.beginPath();
  ctx.ellipse(23, 30, 10, 9.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = liquidLit;
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 10, 3.2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Rising tiny potion bubbles
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(19, 31, 2, 2);
  ctx.fillRect(26, 27, 2, 2);
  ctx.fillRect(22, 36, 1.5, 1.5);
  ctx.restore();

  // Crisp curved glass highlight crescent on left side
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(24, 30, 9.5, Math.PI * 0.9, Math.PI * 1.32);
  ctx.stroke();

  if (shimmer) {
    // Keep enchanted potion specular glints strictly inside the glass neck & body silhouette
    // so 3D pixel-extruded viewmodels have a single connected glass outline with zero floating pixels.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(21, 14, 2, 4);
    ctx.fillRect(28, 22, 2, 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(26, 20, 2, 2);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Section Drawers
// ---------------------------------------------------------------------------

function drawMaterialIcon(ctx: CanvasRenderingContext2D, id: BlockId): boolean {
  switch (id) {
    case BlockId.STICK:
      ctx.save();
      drawToolHandle(ctx, 11, 38, 37, 10);
      ctx.strokeStyle = '#d4a166';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(13, 35);
      ctx.lineTo(35, 11);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.COAL:
      drawNuggetCluster(ctx, '#12141a', '#242833', '#3e4454', '#636c82');
      return true;

    case BlockId.CHARCOAL:
      ctx.save();
      ctx.fillStyle = '#1b1817';
      ctx.beginPath();
      ctx.ellipse(24, 25, 13, 15, 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#36302d';
      ctx.beginPath();
      ctx.ellipse(23, 24, 10.5, 12.5, 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5c524c';
      ctx.fillRect(17, 16, 4, 15);
      ctx.fillRect(25, 19, 3, 12);
      ctx.fillStyle = '#857870';
      ctx.fillRect(18, 17, 2, 7);
      ctx.restore();
      return true;

    case BlockId.RAW_IRON:
      drawNuggetCluster(ctx, '#6e4730', '#b57b56', '#dfad86', '#f7dec2');
      return true;

    case BlockId.RAW_GOLD:
      drawNuggetCluster(ctx, '#8c5c0c', '#d9a420', '#fad248', '#fff7ba');
      return true;

    case BlockId.IRON_INGOT:
      drawIngot(ctx, '#66707d', '#9ea8b8', '#d6dfe9', '#ffffff', '#636c7a');
      return true;

    case BlockId.GOLD_INGOT:
      drawIngot(ctx, '#8f5e0c', '#cc921a', '#f7cb42', '#fff7b8', '#9e6b10');
      return true;

    case BlockId.DIAMOND:
      ctx.save();
      ctx.fillStyle = '#0f636e';
      ctx.beginPath();
      ctx.moveTo(24, 6);
      ctx.lineTo(39, 19);
      ctx.lineTo(24, 42);
      ctx.lineTo(9, 19);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#2ec4cc';
      ctx.beginPath();
      ctx.moveTo(24, 9);
      ctx.lineTo(36, 19);
      ctx.lineTo(24, 39);
      ctx.lineTo(12, 19);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#7ef5f5';
      ctx.beginPath();
      ctx.moveTo(24, 9);
      ctx.lineTo(32, 19);
      ctx.lineTo(24, 24);
      ctx.lineTo(14, 19);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(24, 11);
      ctx.lineTo(28, 18);
      ctx.lineTo(22, 20);
      ctx.lineTo(17, 17);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.EMERALD:
      ctx.save();
      ctx.fillStyle = '#0c5c26';
      ctx.beginPath();
      ctx.moveTo(17, 7);
      ctx.lineTo(31, 7);
      ctx.lineTo(37, 15);
      ctx.lineTo(37, 33);
      ctx.lineTo(31, 41);
      ctx.lineTo(17, 41);
      ctx.lineTo(11, 33);
      ctx.lineTo(11, 15);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#1ec454';
      ctx.beginPath();
      ctx.moveTo(18, 10);
      ctx.lineTo(30, 10);
      ctx.lineTo(34, 16);
      ctx.lineTo(34, 32);
      ctx.lineTo(30, 38);
      ctx.lineTo(18, 38);
      ctx.lineTo(14, 32);
      ctx.lineTo(14, 16);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#6cf594';
      ctx.fillRect(17, 14, 12, 16);
      ctx.fillStyle = '#d4ffe0';
      ctx.fillRect(18, 15, 5, 9);
      ctx.restore();
      return true;

    case BlockId.LAPIS_LAZULI:
      drawNuggetCluster(ctx, '#12266e', '#234fc2', '#4c80ed', '#9cc2ff');
      ctx.fillStyle = '#f5cb4c';
      ctx.fillRect(19, 22, 3, 2);
      ctx.fillRect(28, 25, 2, 2);
      return true;

    case BlockId.QUARTZ:
      ctx.save();
      ctx.translate(24, 24);
      ctx.rotate(-0.22);
      ctx.fillStyle = '#9e958a';
      ctx.fillRect(-10, -14, 20, 28);
      ctx.fillStyle = '#e8e2d8';
      ctx.beginPath();
      ctx.moveTo(0, -17);
      ctx.lineTo(11, -5);
      ctx.lineTo(9, 14);
      ctx.lineTo(-9, 14);
      ctx.lineTo(-11, -5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(0, -15);
      ctx.lineTo(-8, -4);
      ctx.lineTo(-1, 10);
      ctx.lineTo(4, -5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.FLINT:
      ctx.save();
      ctx.fillStyle = '#181a22';
      ctx.beginPath();
      ctx.moveTo(26, 8);
      ctx.lineTo(36, 20);
      ctx.lineTo(35, 36);
      ctx.lineTo(22, 41);
      ctx.lineTo(12, 33);
      ctx.lineTo(15, 18);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#3c4252';
      ctx.beginPath();
      ctx.moveTo(25, 11);
      ctx.lineTo(32, 21);
      ctx.lineTo(26, 35);
      ctx.lineTo(15, 31);
      ctx.lineTo(18, 19);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#707a91';
      ctx.beginPath();
      ctx.moveTo(24, 13);
      ctx.lineTo(28, 21);
      ctx.lineTo(20, 25);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.STRING:
      ctx.save();
      ctx.strokeStyle = '#949ea8';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(12, 36);
      ctx.bezierCurveTo(8, 12, 36, 8, 36, 24);
      ctx.bezierCurveTo(36, 36, 18, 36, 20, 22);
      ctx.stroke();
      ctx.strokeStyle = '#f2f6fa';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(12, 36);
      ctx.bezierCurveTo(8, 12, 36, 8, 36, 24);
      ctx.bezierCurveTo(36, 36, 18, 36, 20, 22);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.FEATHER:
      ctx.save();
      ctx.strokeStyle = '#6e5840';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(10, 39);
      ctx.quadraticCurveTo(22, 24, 38, 9);
      ctx.stroke();
      ctx.fillStyle = '#c8ced6';
      ctx.beginPath();
      ctx.moveTo(15, 31);
      ctx.quadraticCurveTo(16, 14, 38, 8);
      ctx.quadraticCurveTo(36, 28, 19, 34);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f7f9fc';
      ctx.beginPath();
      ctx.moveTo(17, 29);
      ctx.quadraticCurveTo(19, 16, 36, 10);
      ctx.quadraticCurveTo(32, 24, 19, 31);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#a38968';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(10, 39);
      ctx.quadraticCurveTo(22, 24, 36, 11);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.LEATHER:
      ctx.save();
      ctx.fillStyle = '#4f2a14';
      ctx.beginPath();
      ctx.moveTo(12, 10);
      ctx.lineTo(20, 14);
      ctx.lineTo(28, 14);
      ctx.lineTo(36, 10);
      ctx.lineTo(39, 19);
      ctx.lineTo(34, 24);
      ctx.lineTo(38, 36);
      ctx.lineTo(29, 39);
      ctx.lineTo(24, 35);
      ctx.lineTo(19, 39);
      ctx.lineTo(10, 36);
      ctx.lineTo(14, 24);
      ctx.lineTo(9, 19);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#a35d30';
      ctx.fillRect(14, 15, 20, 20);
      ctx.fillStyle = '#c77c48';
      ctx.fillRect(16, 17, 13, 14);
      ctx.restore();
      return true;

    case BlockId.CLAY_BALL:
      ctx.save();
      ctx.fillStyle = '#6d7485';
      ctx.beginPath();
      ctx.arc(24, 25, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a4acc0';
      ctx.beginPath();
      ctx.arc(23, 24, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ccd4e6';
      ctx.beginPath();
      ctx.arc(20, 20, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.BRICK_ITEM:
      drawIngot(ctx, '#6b2c20', '#96402e', '#ba5840', '#db7e62', '#6b2c20');
      return true;

    case BlockId.PAPER:
      ctx.save();
      ctx.fillStyle = '#9e9788';
      ctx.fillRect(10, 8, 28, 33);
      ctx.fillStyle = '#f5f0e2';
      ctx.fillRect(12, 10, 24, 29);
      ctx.fillStyle = '#d4ccb8';
      ctx.fillRect(28, 10, 8, 8);
      ctx.fillStyle = '#b5ab96';
      for (const ry of [16, 21, 26, 31]) {
        ctx.fillRect(15, ry, 17, 2);
      }
      ctx.restore();
      return true;

    case BlockId.BOOK:
      ctx.save();
      ctx.fillStyle = '#472714';
      ctx.fillRect(11, 8, 27, 33);
      ctx.fillStyle = '#8c5228';
      ctx.fillRect(13, 10, 23, 29);
      ctx.fillStyle = '#b06d38';
      ctx.fillRect(15, 12, 17, 23);
      // Cream page edges at bottom & right
      ctx.fillStyle = '#f2ead6';
      ctx.fillRect(15, 35, 20, 4);
      ctx.fillRect(34, 12, 2, 26);
      // Gold clasp & crimson bookmark ribbon
      ctx.fillStyle = '#e8c054';
      ctx.fillRect(18, 17, 11, 3);
      ctx.fillStyle = '#cc2424';
      ctx.fillRect(25, 35, 4, 8);
      ctx.restore();
      return true;

    case BlockId.SLIMEBALL:
      ctx.save();
      ctx.fillStyle = '#387d32';
      ctx.beginPath();
      ctx.arc(24, 25, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6cc452';
      ctx.beginPath();
      ctx.arc(23.5, 24.5, 11.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a4eb7c';
      ctx.beginPath();
      ctx.arc(20, 21, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e6ffd6';
      ctx.fillRect(17, 17, 4, 3);
      ctx.restore();
      return true;

    case BlockId.BONE:
      ctx.save();
      ctx.strokeStyle = '#9c9684';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(14, 34);
      ctx.lineTo(34, 14);
      ctx.stroke();
      for (const [bx, by] of [[11, 32], [16, 37], [32, 11], [37, 16]] as const) {
        ctx.fillStyle = '#9c9684';
        ctx.beginPath();
        ctx.arc(bx, by, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f5f2e8';
        ctx.beginPath();
        ctx.arc(bx - 0.5, by - 0.5, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = '#f7f5ee';
      ctx.lineWidth = 4.8;
      ctx.beginPath();
      ctx.moveTo(14, 34);
      ctx.lineTo(34, 14);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.BONE_MEAL:
      drawPowderMound(ctx, '#b0aba0', '#dedad0', '#f5f3ec', '#ffffff');
      return true;

    case BlockId.GUNPOWDER:
      drawPowderMound(ctx, '#2b2e36', '#4d525e', '#757c8a', '#a6aebd');
      return true;

    case BlockId.GLOWSTONE_DUST:
      drawPowderMound(ctx, '#a66d14', '#e3a828', '#ffdb58', '#fffce0');
      return true;

    case BlockId.GLOW_INK_SAC:
      ctx.save();
      ctx.fillStyle = '#0d3640';
      ctx.beginPath();
      ctx.moveTo(24, 8);
      ctx.quadraticCurveTo(37, 20, 35, 32);
      ctx.quadraticCurveTo(32, 40, 24, 40);
      ctx.quadraticCurveTo(16, 40, 13, 32);
      ctx.quadraticCurveTo(11, 20, 24, 8);
      ctx.fill();
      ctx.fillStyle = '#186a7a';
      ctx.beginPath();
      ctx.ellipse(23, 28, 8.5, 10, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#48f0f0';
      ctx.fillRect(19, 21, 5, 5);
      ctx.fillRect(26, 28, 4, 4);
      ctx.fillStyle = '#d4ffff';
      ctx.fillRect(20, 22, 2, 2);
      ctx.fillRect(27, 29, 2, 2);
      ctx.restore();
      return true;

    case BlockId.SUGAR:
      drawPowderMound(ctx, '#c2ccd6', '#e4ecf2', '#f7fbff', '#ffffff');
      return true;

    case BlockId.GLASS_BOTTLE:
      ctx.save();
      ctx.fillStyle = '#6b4220';
      ctx.fillRect(19, 6, 10, 6);
      ctx.fillStyle = '#a86e3b';
      ctx.fillRect(20, 6, 6, 4);
      ctx.fillStyle = '#5a7285';
      ctx.fillRect(17, 11, 14, 3);
      ctx.fillRect(19, 14, 10, 6);
      ctx.beginPath();
      ctx.arc(24, 30, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#cfe8f7';
      ctx.beginPath();
      ctx.arc(24, 30, 11.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#eef9ff';
      ctx.beginPath();
      ctx.arc(24, 30, 8.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(24, 30, 9.5, Math.PI * 0.9, Math.PI * 1.35);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.NETHER_WART:
      ctx.save();
      ctx.fillStyle = '#520c14';
      ctx.fillRect(13, 28, 22, 9);
      const bulbs: ReadonlyArray<readonly [number, number, number]> = [
        [16, 22, 7], [30, 23, 7], [23, 16, 8],
      ];
      for (const [bx, by, r] of bulbs) {
        ctx.fillStyle = '#6e101c';
        ctx.beginPath();
        ctx.arc(bx, by, r + 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b81d2c';
        ctx.beginPath();
        ctx.arc(bx, by, r - 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#eb4b56';
        ctx.fillRect(bx - 3, by - 4, 4, 3);
      }
      ctx.restore();
      return true;

    case BlockId.BLAZE_POWDER:
      drawPowderMound(ctx, '#b82e08', '#f57814', '#ffd038', '#fff9c4');
      return true;

    case BlockId.GHAST_TEAR:
      ctx.save();
      ctx.fillStyle = '#7c8c9c';
      ctx.beginPath();
      ctx.moveTo(24, 7);
      ctx.quadraticCurveTo(36, 22, 34, 31);
      ctx.arc(24, 31, 10, 0, Math.PI);
      ctx.quadraticCurveTo(12, 22, 24, 7);
      ctx.fill();
      ctx.fillStyle = '#d8eef7';
      ctx.beginPath();
      ctx.moveTo(24, 10);
      ctx.quadraticCurveTo(33, 23, 31.5, 30.5);
      ctx.arc(24, 30.5, 7.6, 0, Math.PI);
      ctx.quadraticCurveTo(15, 23, 24, 10);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(20, 22, 4, 7);
      ctx.restore();
      return true;

    case BlockId.MAGMA_CREAM:
      ctx.save();
      ctx.fillStyle = '#751c08';
      ctx.beginPath();
      ctx.arc(24, 25, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#eb6214';
      ctx.beginPath();
      ctx.arc(23.5, 24.5, 11.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffd238';
      ctx.beginPath();
      ctx.arc(21, 22, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff9cc';
      ctx.fillRect(18, 18, 4, 3);
      ctx.fillStyle = '#47120c';
      ctx.fillRect(27, 27, 4, 4);
      ctx.restore();
      return true;

    case BlockId.GLISTERING_MELON:
      drawMelonSlice(ctx, true);
      return true;

    case BlockId.FERMENTED_SPIDER_EYE:
      ctx.save();
      ctx.fillStyle = '#2d0c24';
      ctx.beginPath();
      ctx.ellipse(24, 25, 14, 11, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6e1e48';
      ctx.beginPath();
      ctx.ellipse(23.5, 24.5, 11.5, 8.8, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a8345c';
      ctx.beginPath();
      ctx.arc(21, 23, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#70b844';
      ctx.fillRect(27, 21, 5, 4);
      ctx.fillStyle = '#ff94b8';
      ctx.fillRect(18, 20, 3, 2);
      ctx.restore();
      return true;

    case BlockId.PHANTOM_MEMBRANE:
      ctx.save();
      ctx.fillStyle = '#8a8275';
      ctx.beginPath();
      ctx.moveTo(8, 28);
      ctx.quadraticCurveTo(18, 8, 40, 14);
      ctx.quadraticCurveTo(34, 24, 38, 34);
      ctx.quadraticCurveTo(26, 29, 20, 38);
      ctx.quadraticCurveTo(15, 29, 8, 28);
      ctx.fill();
      ctx.fillStyle = '#ebe4d6';
      ctx.beginPath();
      ctx.moveTo(11, 26);
      ctx.quadraticCurveTo(20, 11, 37, 16);
      ctx.quadraticCurveTo(32, 24, 34, 31);
      ctx.quadraticCurveTo(25, 27, 20, 34);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#92b8b5';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(16, 24);
      ctx.lineTo(34, 17);
      ctx.moveTo(20, 26);
      ctx.lineTo(32, 28);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.PUFFERFISH:
      ctx.save();
      // Spikes connected cleanly to the pufferfish body silhouette
      ctx.fillStyle = '#e8dfa8';
      for (const [sx, sy] of [[24, 10], [34, 14], [38, 24], [34, 34], [24, 38], [14, 34], [10, 24], [14, 14]] as const) {
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      }
      // Plump golden pufferfish body
      ctx.fillStyle = '#b88218';
      ctx.beginPath();
      ctx.arc(24, 24, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f2be38';
      ctx.beginPath();
      ctx.arc(24, 23, 12, 0, Math.PI * 2);
      ctx.fill();
      // Cream belly
      ctx.fillStyle = '#faf3d4';
      ctx.beginPath();
      ctx.arc(24, 27, 8.5, 0, Math.PI);
      ctx.fill();
      // Big aqua eyes & little puckered mouth
      ctx.fillStyle = '#18242e';
      ctx.fillRect(16, 19, 4, 4);
      ctx.fillRect(28, 19, 4, 4);
      ctx.fillStyle = '#7ce8ff';
      ctx.fillRect(17, 20, 2, 2);
      ctx.fillRect(29, 20, 2, 2);
      ctx.fillStyle = '#c46a2c';
      ctx.fillRect(22, 25, 4, 2);
      ctx.restore();
      return true;

    case BlockId.WHEAT_SEEDS:
      ctx.save();
      for (const [sx, sy, rot] of [[16, 20, -0.3], [29, 18, 0.25], [22, 29, 0.1], [32, 30, -0.2], [14, 31, 0.4]] as const) {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(rot);
        ctx.fillStyle = '#2d5c24';
        ctx.beginPath();
        ctx.ellipse(0, 0, 4.5, 6.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#6db344';
        ctx.beginPath();
        ctx.ellipse(-0.5, -0.5, 3.2, 4.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b4e878';
        ctx.fillRect(-1.5, -3, 2, 2);
        ctx.restore();
      }
      ctx.restore();
      return true;

    case BlockId.WHEAT:
      ctx.save();
      ctx.strokeStyle = '#9e7a20';
      ctx.lineWidth = 3;
      for (const [x0, x1] of [[13, 27], [17, 32], [21, 36]] as const) {
        ctx.beginPath();
        ctx.moveTo(x0, 39);
        ctx.lineTo(x1, 10);
        ctx.stroke();
      }
      // Golden grain heads
      for (const [gx, gy] of [[25, 12], [30, 14], [34, 17], [28, 18], [22, 18]] as const) {
        ctx.fillStyle = '#c99b24';
        ctx.fillRect(gx - 2, gy - 2, 5, 7);
        ctx.fillStyle = '#fae064';
        ctx.fillRect(gx - 1, gy - 1, 3, 5);
      }
      // Red baling ribbon tie
      ctx.fillStyle = '#cc2620';
      ctx.fillRect(14, 27, 14, 4);
      ctx.restore();
      return true;

    default:
      return false;
  }
}

function drawMelonSlice(ctx: CanvasRenderingContext2D, glistering: boolean): void {
  ctx.save();
  // Outer rind crescent
  ctx.fillStyle = glistering ? '#c99214' : '#2c6b26';
  ctx.beginPath();
  ctx.moveTo(10, 29);
  ctx.lineTo(35, 11);
  ctx.quadraticCurveTo(42, 32, 22, 39);
  ctx.quadraticCurveTo(14, 38, 10, 29);
  ctx.closePath();
  ctx.fill();

  // Inner pale pith
  ctx.fillStyle = glistering ? '#fae064' : '#a8de78';
  ctx.beginPath();
  ctx.moveTo(12, 28);
  ctx.lineTo(33, 13);
  ctx.quadraticCurveTo(38, 29, 21, 35.5);
  ctx.closePath();
  ctx.fill();

  // Juicy ruby melon flesh
  ctx.fillStyle = '#e03434';
  ctx.beginPath();
  ctx.moveTo(13, 27);
  ctx.lineTo(32, 14);
  ctx.quadraticCurveTo(35, 27, 21, 33);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ff6b6b';
  ctx.fillRect(18, 21, 8, 4);

  // Seeds (or sparkling gold nuggets for Glistering Melon!)
  ctx.fillStyle = glistering ? '#fff28c' : '#241816';
  for (const [sx, sy] of [[20, 26], [26, 22], [29, 25], [24, 28]] as const) {
    ctx.fillRect(sx, sy, glistering ? 3 : 2, glistering ? 3 : 2);
  }
  ctx.restore();
}

function drawToolOrUtilityIcon(ctx: CanvasRenderingContext2D, id: BlockId): boolean {
  // 5 Tool Tiers × 5 Tools (300..324)
  const toolTable: Partial<Record<BlockId, [keyof typeof TOOL_PALETTES, 'pickaxe' | 'axe' | 'shovel' | 'sword' | 'hoe']>> = {
    [BlockId.WOODEN_PICKAXE]: ['wood', 'pickaxe'],
    [BlockId.WOODEN_AXE]: ['wood', 'axe'],
    [BlockId.WOODEN_SHOVEL]: ['wood', 'shovel'],
    [BlockId.WOODEN_SWORD]: ['wood', 'sword'],
    [BlockId.WOODEN_HOE]: ['wood', 'hoe'],
    [BlockId.STONE_PICKAXE]: ['stone', 'pickaxe'],
    [BlockId.STONE_AXE]: ['stone', 'axe'],
    [BlockId.STONE_SHOVEL]: ['stone', 'shovel'],
    [BlockId.STONE_SWORD]: ['stone', 'sword'],
    [BlockId.STONE_HOE]: ['stone', 'hoe'],
    [BlockId.IRON_PICKAXE]: ['iron', 'pickaxe'],
    [BlockId.IRON_AXE]: ['iron', 'axe'],
    [BlockId.IRON_SHOVEL]: ['iron', 'shovel'],
    [BlockId.IRON_SWORD]: ['iron', 'sword'],
    [BlockId.IRON_HOE]: ['iron', 'hoe'],
    [BlockId.GOLDEN_PICKAXE]: ['gold', 'pickaxe'],
    [BlockId.GOLDEN_AXE]: ['gold', 'axe'],
    [BlockId.GOLDEN_SHOVEL]: ['gold', 'shovel'],
    [BlockId.GOLDEN_SWORD]: ['gold', 'sword'],
    [BlockId.GOLDEN_HOE]: ['gold', 'hoe'],
    [BlockId.DIAMOND_PICKAXE]: ['diamond', 'pickaxe'],
    [BlockId.DIAMOND_AXE]: ['diamond', 'axe'],
    [BlockId.DIAMOND_SHOVEL]: ['diamond', 'shovel'],
    [BlockId.DIAMOND_SWORD]: ['diamond', 'sword'],
    [BlockId.DIAMOND_HOE]: ['diamond', 'hoe'],
  };

  const spec = toolTable[id];
  if (spec) {
    drawToolIcon(ctx, spec[1], TOOL_PALETTES[spec[0]]);
    return true;
  }

  switch (id) {
    case BlockId.SHEARS:
      ctx.save();
      // Crossing forged steel shear blades
      ctx.strokeStyle = '#48505e';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(14, 10);
      ctx.lineTo(31, 29);
      ctx.moveTo(34, 10);
      ctx.lineTo(17, 29);
      ctx.stroke();

      ctx.strokeStyle = '#d4dde8';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(14, 10);
      ctx.lineTo(30, 28);
      ctx.moveTo(34, 10);
      ctx.lineTo(18, 28);
      ctx.stroke();

      // Looped dark grip rings
      ctx.strokeStyle = '#5c3820';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(14, 34, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(34, 34, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      // Brass pivot rivet
      ctx.fillStyle = '#e8c054';
      ctx.fillRect(22, 20, 4, 4);
      ctx.restore();
      return true;

    case BlockId.BOW:
      ctx.save();
      // Taut linen bowstring
      ctx.strokeStyle = '#e2e6ec';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(11, 36);
      ctx.lineTo(36, 11);
      ctx.stroke();

      // Curved laminated oak bow stave
      ctx.strokeStyle = '#4a2b14';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(11, 36);
      ctx.quadraticCurveTo(10, 10, 36, 11);
      ctx.stroke();

      ctx.strokeStyle = '#b57c42';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(11, 36);
      ctx.quadraticCurveTo(10, 10, 36, 11);
      ctx.stroke();

      // Leather grip wrap
      ctx.strokeStyle = '#703d1d';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(16, 22);
      ctx.lineTo(22, 16);
      ctx.stroke();
      ctx.restore();
      return true;

    case BlockId.ARROW:
      ctx.save();
      // Birch arrow shaft
      ctx.strokeStyle = '#704b26';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(12, 36);
      ctx.lineTo(34, 14);
      ctx.stroke();
      ctx.strokeStyle = '#cfa06b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(12, 36);
      ctx.lineTo(34, 14);
      ctx.stroke();

      // Steel broadhead tip
      ctx.fillStyle = '#48505e';
      ctx.beginPath();
      ctx.moveTo(40, 8);
      ctx.lineTo(29, 10);
      ctx.lineTo(32, 16);
      ctx.lineTo(38, 19);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#dce4f0';
      ctx.beginPath();
      ctx.moveTo(39, 9);
      ctx.lineTo(31, 11);
      ctx.lineTo(34, 15);
      ctx.closePath();
      ctx.fill();

      // White feather fletching
      ctx.fillStyle = '#eef4fa';
      ctx.beginPath();
      ctx.moveTo(8, 40);
      ctx.lineTo(9, 31);
      ctx.lineTo(15, 33);
      ctx.lineTo(17, 39);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.SNOWBALL:
      ctx.save();
      ctx.fillStyle = '#9ec2de';
      ctx.beginPath();
      ctx.arc(24, 25, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e6f4ff';
      ctx.beginPath();
      ctx.arc(23, 24, 11.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(20, 20, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.CLOCK:
      ctx.save();
      ctx.fillStyle = '#7d4f0c';
      ctx.beginPath();
      ctx.arc(24, 24, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f2c238';
      ctx.beginPath();
      ctx.arc(24, 24, 14, 0, Math.PI * 2);
      ctx.fill();
      // Day / Night split astronomical dial
      ctx.save();
      ctx.beginPath();
      ctx.arc(24, 24, 10.5, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#48a4f0';
      ctx.fillRect(12, 12, 24, 12);
      ctx.fillStyle = '#182454';
      ctx.fillRect(12, 24, 24, 12);
      // Sun & Moon
      ctx.fillStyle = '#ffec66';
      ctx.beginPath();
      ctx.arc(24, 18, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e6eeff';
      ctx.beginPath();
      ctx.arc(24, 30, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#fff5b5';
      ctx.fillRect(23, 12, 2, 12);
      ctx.restore();
      return true;

    case BlockId.COMPASS:
      ctx.save();
      ctx.fillStyle = '#424957';
      ctx.beginPath();
      ctx.arc(24, 24, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a8b2c2';
      ctx.beginPath();
      ctx.arc(24, 24, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ebe4d0';
      ctx.beginPath();
      ctx.arc(24, 24, 10.8, 0, Math.PI * 2);
      ctx.fill();
      // Crimson north needle & steel south tail
      ctx.fillStyle = '#de2420';
      ctx.beginPath();
      ctx.moveTo(24, 13);
      ctx.lineTo(27.5, 24);
      ctx.lineTo(20.5, 24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#464e5c';
      ctx.beginPath();
      ctx.moveTo(24, 35);
      ctx.lineTo(27.5, 24);
      ctx.lineTo(20.5, 24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f0c854';
      ctx.beginPath();
      ctx.arc(24, 24, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.SHIELD:
      ctx.save();
      ctx.fillStyle = '#464e5c';
      ctx.beginPath();
      ctx.moveTo(11, 7);
      ctx.lineTo(37, 7);
      ctx.lineTo(37, 30);
      ctx.lineTo(24, 42);
      ctx.lineTo(11, 30);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#a4aebd';
      ctx.beginPath();
      ctx.moveTo(13, 9);
      ctx.lineTo(35, 9);
      ctx.lineTo(35, 29);
      ctx.lineTo(24, 39.5);
      ctx.lineTo(13, 29);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#a8703b';
      ctx.beginPath();
      ctx.moveTo(16, 12);
      ctx.lineTo(32, 12);
      ctx.lineTo(32, 28);
      ctx.lineTo(24, 36);
      ctx.lineTo(16, 28);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#7c4d24';
      ctx.fillRect(21, 12, 1.5, 22);
      ctx.fillRect(26, 12, 1.5, 22);
      // Central iron shield boss
      ctx.fillStyle = '#dce4f0';
      ctx.fillRect(21, 20, 6, 6);
      ctx.fillStyle = '#5c6675';
      ctx.fillRect(23, 22, 2, 2);
      ctx.restore();
      return true;

    case BlockId.BUCKET:
      drawBucketIcon(ctx, 'empty');
      return true;
    case BlockId.WATER_BUCKET:
      drawBucketIcon(ctx, 'water');
      return true;
    case BlockId.LAVA_BUCKET:
      drawBucketIcon(ctx, 'lava');
      return true;
    case BlockId.POWDER_SNOW_BUCKET:
      drawBucketIcon(ctx, 'powder_snow');
      return true;
    case BlockId.MILK_BUCKET:
      drawBucketIcon(ctx, 'milk');
      return true;

    case BlockId.MUSIC_DISC_CAT:
      drawMusicDisc(ctx, '#4f5666', '#1e8c38', '#52e66e', false);
      return true;
    case BlockId.MUSIC_DISC_BLOCKS:
      drawMusicDisc(ctx, '#4f5666', '#b83222', '#ff6e48', false);
      return true;
    case BlockId.MUSIC_DISC_PIGSTEP:
      drawMusicDisc(ctx, '#e8a830', '#a82218', '#ffd248', true);
      return true;

    default:
      return false;
  }
}

function drawArmorItemIcon(ctx: CanvasRenderingContext2D, id: BlockId): boolean {
  const armorTable: Partial<Record<BlockId, [keyof typeof ARMOR_PALETTES, 'helmet' | 'chestplate' | 'leggings' | 'boots']>> = {
    [BlockId.LEATHER_HELMET]: ['leather', 'helmet'],
    [BlockId.LEATHER_CHESTPLATE]: ['leather', 'chestplate'],
    [BlockId.LEATHER_LEGGINGS]: ['leather', 'leggings'],
    [BlockId.IRON_HELMET]: ['iron', 'helmet'],
    [BlockId.IRON_CHESTPLATE]: ['iron', 'chestplate'],
    [BlockId.IRON_LEGGINGS]: ['iron', 'leggings'],
    [BlockId.IRON_BOOTS]: ['iron', 'boots'],
    [BlockId.GOLDEN_HELMET]: ['gold', 'helmet'],
    [BlockId.GOLDEN_CHESTPLATE]: ['gold', 'chestplate'],
    [BlockId.GOLDEN_LEGGINGS]: ['gold', 'leggings'],
    [BlockId.GOLDEN_BOOTS]: ['gold', 'boots'],
    [BlockId.DIAMOND_HELMET]: ['diamond', 'helmet'],
    [BlockId.DIAMOND_CHESTPLATE]: ['diamond', 'chestplate'],
    [BlockId.DIAMOND_LEGGINGS]: ['diamond', 'leggings'],
    [BlockId.DIAMOND_BOOTS]: ['diamond', 'boots'],
  };

  const spec = armorTable[id];
  if (!spec) return false;
  drawArmorIcon(ctx, spec[1], ARMOR_PALETTES[spec[0]]);
  return true;
}

function drawApple(
  ctx: CanvasRenderingContext2D,
  dark: string,
  mid: string,
  lit: string,
  spec: string,
  enchanted = false,
): void {
  ctx.save();
  // Stem & leaf
  ctx.fillStyle = '#5c381a';
  ctx.fillRect(23, 8, 3, 7);
  ctx.fillStyle = enchanted ? '#c87eff' : '#4fa33c';
  ctx.fillRect(26, 9, 6, 4);
  ctx.fillStyle = enchanted ? '#f0c8ff' : '#8ce066';
  ctx.fillRect(27, 9, 3, 2);

  // Plump apple body
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.arc(19, 26, 10, 0, Math.PI * 2);
  ctx.arc(29, 26, 10, 0, Math.PI * 2);
  ctx.arc(24, 30, 10.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = mid;
  ctx.beginPath();
  ctx.arc(19.5, 25, 8.5, 0, Math.PI * 2);
  ctx.arc(28.5, 25, 8.5, 0, Math.PI * 2);
  ctx.arc(24, 29, 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = lit;
  ctx.beginPath();
  ctx.arc(19, 22, 5.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = spec;
  ctx.fillRect(16, 19, 4, 4);

  if (enchanted) {
    // Iridescent royal violet-magenta enchantment band + specular glints clipped strictly inside the apple silhouette
    ctx.save();
    ctx.beginPath();
    ctx.arc(19.5, 25, 8.5, 0, Math.PI * 2);
    ctx.arc(28.5, 25, 8.5, 0, Math.PI * 2);
    ctx.arc(24, 29, 9, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = 'rgba(202, 92, 255, 0.78)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(12, 34);
    ctx.lineTo(35, 17);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(29, 20, 3, 3);
    ctx.fillRect(16, 28, 2, 2);
    ctx.fillRect(26, 32, 2, 2);
    ctx.restore();
  }
  ctx.restore();
}

function drawSteakOrChop(
  ctx: CanvasRenderingContext2D,
  outline: string,
  meatDark: string,
  meatMid: string,
  fatCol: string,
  isChop: boolean,
): void {
  ctx.save();
  ctx.fillStyle = outline;
  ctx.beginPath();
  ctx.ellipse(24, 25, 16, 11.5, isChop ? -0.35 : -0.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = meatDark;
  ctx.beginPath();
  ctx.ellipse(24, 24.5, 14, 9.5, isChop ? -0.35 : -0.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = meatMid;
  ctx.beginPath();
  ctx.ellipse(23, 23.5, 11, 7, isChop ? -0.35 : -0.18, 0, Math.PI * 2);
  ctx.fill();

  // Marbling / bone fat accent
  ctx.fillStyle = fatCol;
  if (isChop) {
    ctx.fillRect(13, 24, 7, 4);
    ctx.fillRect(26, 18, 5, 3);
  } else {
    ctx.fillRect(16, 20, 4, 3);
    ctx.fillRect(23, 25, 6, 3);
    ctx.fillRect(29, 20, 4, 2);
  }
  ctx.restore();
}

function drawFoodIcon(ctx: CanvasRenderingContext2D, id: BlockId): boolean {
  switch (id) {
    case BlockId.APPLE:
      drawApple(ctx, '#8c1616', '#d92824', '#ff5442', '#ffd4cc', false);
      return true;

    case BlockId.GOLDEN_APPLE:
      drawApple(ctx, '#99640c', '#ebb926', '#ffe35c', '#fffbe0', false);
      return true;

    case BlockId.ENCHANTED_GOLDEN_APPLE:
      drawApple(ctx, '#8c4e12', '#f2bd2e', '#ffe668', '#ffffff', true);
      return true;

    case BlockId.BREAD:
      ctx.save();
      ctx.fillStyle = '#6e3d14';
      ctx.beginPath();
      ctx.ellipse(24, 26, 17, 10, -0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c48136';
      ctx.beginPath();
      ctx.ellipse(23.5, 25, 15, 8, -0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8b058';
      ctx.beginPath();
      ctx.ellipse(22.5, 23, 12, 5.2, -0.32, 0, Math.PI * 2);
      ctx.fill();
      // Artisanal scored crust slashes
      ctx.strokeStyle = '#784418';
      ctx.lineWidth = 2;
      for (const ox of [-6, 0, 6]) {
        ctx.beginPath();
        ctx.moveTo(22 + ox, 19);
        ctx.lineTo(25 + ox, 26);
        ctx.stroke();
      }
      ctx.restore();
      return true;

    case BlockId.CARROT:
    case BlockId.GOLDEN_CARROT: {
      const gold = id === BlockId.GOLDEN_CARROT;
      ctx.save();
      // Feathery leafy crown (upper-right)
      ctx.fillStyle = gold ? '#d9a420' : '#32782a';
      ctx.fillRect(28, 9, 10, 8);
      ctx.fillStyle = gold ? '#fff088' : '#6cc24a';
      ctx.fillRect(30, 10, 7, 5);
      // Tapered carrot body
      ctx.fillStyle = gold ? '#96630c' : '#a8420c';
      ctx.beginPath();
      ctx.moveTo(9, 39);
      ctx.lineTo(26, 14);
      ctx.lineTo(35, 22);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = gold ? '#f5c430' : '#f27c1c';
      ctx.beginPath();
      ctx.moveTo(11, 37);
      ctx.lineTo(26, 16);
      ctx.lineTo(33, 22);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = gold ? '#fff6b0' : '#ffb04f';
      ctx.fillRect(22, 20, 6, 4);
      ctx.restore();
      return true;
    }

    case BlockId.POTATO:
      ctx.save();
      ctx.fillStyle = '#755024';
      ctx.beginPath();
      ctx.ellipse(24, 25, 14, 10.5, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c4964c';
      ctx.beginPath();
      ctx.ellipse(23.5, 24.5, 12, 8.8, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e6be74';
      ctx.beginPath();
      ctx.ellipse(21, 21.5, 6.5, 4, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6e4a20';
      ctx.fillRect(19, 27, 2, 2);
      ctx.fillRect(28, 22, 2, 2);
      ctx.restore();
      return true;

    case BlockId.BAKED_POTATO:
      ctx.save();
      ctx.fillStyle = '#5e3614';
      ctx.beginPath();
      ctx.ellipse(24, 26, 14.5, 11, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#b8762c';
      ctx.beginPath();
      ctx.ellipse(24, 25, 12.5, 9, -0.2, 0, Math.PI * 2);
      ctx.fill();
      // Split fluffy golden interior + melting butter pat
      ctx.fillStyle = '#f5dc78';
      ctx.beginPath();
      ctx.ellipse(24, 23, 8.5, 4.5, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff9d6';
      ctx.fillRect(21, 20, 6, 5);
      ctx.restore();
      return true;

    case BlockId.MELON_SLICE:
      drawMelonSlice(ctx, false);
      return true;

    case BlockId.SWEET_BERRIES:
      ctx.save();
      ctx.fillStyle = '#2d6328';
      ctx.fillRect(21, 8, 4, 14);
      ctx.fillStyle = '#529c42';
      ctx.fillRect(14, 11, 8, 5);
      ctx.fillRect(26, 12, 8, 5);
      for (const [bx, by, r] of [[16, 26, 6], [31, 26, 6], [24, 33, 6.5], [24, 21, 5.5]] as const) {
        ctx.fillStyle = '#6e0d18';
        ctx.beginPath();
        ctx.arc(bx, by, r + 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#d92232';
        ctx.beginPath();
        ctx.arc(bx, by, r - 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff8890';
        ctx.fillRect(bx - 3, by - 3, 2, 2);
      }
      ctx.restore();
      return true;

    case BlockId.RAW_BEEF:
      drawSteakOrChop(ctx, '#661414', '#b82424', '#e04242', '#ffd6d6', false);
      return true;
    case BlockId.COOKED_BEEF:
      drawSteakOrChop(ctx, '#381b0e', '#6e381c', '#96522c', '#422010', false);
      return true;
    case BlockId.RAW_PORKCHOP:
      drawSteakOrChop(ctx, '#9c4b4b', '#e08686', '#ffa8a8', '#ffe8e8', true);
      return true;
    case BlockId.COOKED_PORKCHOP:
      drawSteakOrChop(ctx, '#5c3014', '#a86228', '#d48844', '#f2cf94', true);
      return true;

    case BlockId.RAW_CHICKEN:
    case BlockId.COOKED_CHICKEN: {
      const cooked = id === BlockId.COOKED_CHICKEN;
      ctx.save();
      // Drumstick bone handle
      ctx.fillStyle = '#d8d2c4';
      ctx.fillRect(9, 29, 10, 5);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(10, 29, 3.5, 0, Math.PI * 2);
      ctx.arc(10, 34, 3.5, 0, Math.PI * 2);
      ctx.fill();
      // Plump roast chicken body
      ctx.fillStyle = cooked ? '#633210' : '#a87066';
      ctx.beginPath();
      ctx.ellipse(27, 23, 13, 10.5, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = cooked ? '#c47224' : '#f2c0b4';
      ctx.beginPath();
      ctx.ellipse(27, 22, 11, 8.5, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = cooked ? '#eb9e44' : '#ffe0d8';
      ctx.beginPath();
      ctx.ellipse(25, 19, 6, 4, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;
    }

    case BlockId.COOKIE:
      ctx.save();
      ctx.fillStyle = '#78481c';
      ctx.beginPath();
      ctx.arc(24, 24, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d49448';
      ctx.beginPath();
      ctx.arc(23.5, 23.5, 12.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ebb468';
      ctx.beginPath();
      ctx.arc(21, 21, 7, 0, Math.PI * 2);
      ctx.fill();
      // Rich dark chocolate chips
      ctx.fillStyle = '#3b2112';
      for (const [cx, cy] of [[18, 18], [27, 17], [22, 25], [30, 26], [17, 29], [25, 32]] as const) {
        ctx.fillRect(cx, cy, 3.5, 3.5);
      }
      ctx.restore();
      return true;

    case BlockId.PUMPKIN_PIE:
      ctx.save();
      // Fluted golden pie crust
      ctx.fillStyle = '#8a521c';
      ctx.beginPath();
      ctx.ellipse(24, 27, 17, 11.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#deb062';
      ctx.beginPath();
      ctx.ellipse(24, 24.5, 16.5, 10, 0, 0, Math.PI * 2);
      ctx.fill();
      // Spiced pumpkin custard filling
      ctx.fillStyle = '#d96e1c';
      ctx.beginPath();
      ctx.ellipse(24, 24.5, 13, 7.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f29438';
      ctx.beginPath();
      ctx.ellipse(23, 23.5, 9, 4.8, 0, 0, Math.PI * 2);
      ctx.fill();
      // Whipped cream dollop
      ctx.fillStyle = '#fffaf0';
      ctx.beginPath();
      ctx.arc(24, 23, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;

    case BlockId.HONEY_BOTTLE:
      drawPotionBottle(ctx, '#b85c08', '#f2a418', '#ffe46e', false);
      return true;

    case BlockId.ROTTEN_FLESH:
      ctx.save();
      ctx.fillStyle = '#3d2a18';
      ctx.fillRect(12, 11, 24, 27);
      ctx.fillStyle = '#7c4524';
      ctx.fillRect(14, 13, 20, 23);
      ctx.fillStyle = '#627d3c';
      ctx.fillRect(16, 17, 8, 9);
      ctx.fillRect(25, 24, 7, 8);
      ctx.fillStyle = '#9c5c32';
      ctx.fillRect(22, 14, 9, 6);
      ctx.restore();
      return true;

    case BlockId.SPIDER_EYE:
      ctx.save();
      ctx.fillStyle = '#2d0c18';
      ctx.beginPath();
      ctx.ellipse(24, 25, 13.5, 11, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a81c28';
      ctx.beginPath();
      ctx.ellipse(23.5, 24.5, 11.2, 8.8, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e83440';
      ctx.beginPath();
      ctx.arc(20, 22, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#52c444';
      ctx.fillRect(27, 21, 5, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(18, 19, 3, 2);
      ctx.restore();
      return true;

    default:
      return false;
  }
}

function drawPotionIcon(ctx: CanvasRenderingContext2D, id: BlockId): boolean {
  const potionPalettes: Partial<Record<BlockId, readonly [string, string, string, boolean]>> = {
    [BlockId.WATER_BOTTLE]: ['#2470c4', '#58b4fa', '#c8ecff', false],
    [BlockId.AWKWARD_POTION]: ['#1e4ab8', '#4a80eb', '#b0d0ff', true],
    [BlockId.POTION_HEALING]: ['#a81424', '#f5364a', '#ff9ca6', true],
    [BlockId.POTION_REGENERATION]: ['#a32468', '#eb58a8', '#ffb8e0', true],
    [BlockId.POTION_SWIFTNESS]: ['#3a88ab', '#78c8e8', '#d4f5ff', true],
    [BlockId.POTION_LEAPING]: ['#1c9630', '#4ae65c', '#bdffc4', true],
    [BlockId.POTION_STRENGTH]: ['#68101c', '#a82230', '#e86c74', true],
    [BlockId.POTION_FIRE_RESISTANCE]: ['#b54608', '#f58c24', '#ffd688', true],
    [BlockId.POTION_WATER_BREATHING]: ['#164096', '#3278e0', '#9cc8ff', true],
    [BlockId.POTION_NIGHT_VISION]: ['#141888', '#3c48e0', '#a6b0ff', true],
    [BlockId.POTION_SLOW_FALLING]: ['#a89a84', '#ebe0cc', '#fffaf0', true],
    [BlockId.POTION_INVISIBILITY]: ['#5a6472', '#9aa6b5', '#e4ecf7', true],
    [BlockId.POTION_TURTLE_MASTER]: ['#541a7c', '#9444c7', '#dca8ff', true],
    [BlockId.POTION_POISON]: ['#2b6b16', '#5ca832', '#b4eb78', true],
    [BlockId.POTION_WEAKNESS]: ['#32353b', '#5a5f6b', '#9aa0ad', true],
    [BlockId.POTION_SLOWNESS]: ['#364860', '#607b9c', '#b4cae0', true],
  };

  const pal = potionPalettes[id];
  if (!pal) return false;
  drawPotionBottle(ctx, pal[0], pal[1], pal[2], pal[3]);
  return true;
}

/**
 * Draws bespoke 48×48 procedural icons for ALL expanded item-only `BlockId`s (`256..435`).
 * Returns `true` if `blockId` was handled, `false` otherwise.
 */
export function drawExtraItemIcon(ctx: CanvasRenderingContext2D, blockId: BlockId): boolean {
  return (
    drawMaterialIcon(ctx, blockId) ||
    drawToolOrUtilityIcon(ctx, blockId) ||
    drawArmorItemIcon(ctx, blockId) ||
    drawFoodIcon(ctx, blockId) ||
    drawPotionIcon(ctx, blockId)
  );
}
