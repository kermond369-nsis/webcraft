/**
 * Procedural 32×32 "Artisanal Geo-Craft" Block Texture Painters for WebCraft 1.17
 * covering all expanded GPU DataArrayTexture layers (`TextureId 84..240`, plus safe
 * neutral fallback for spare slots `183..185` so `TEXTURE_COUNT = 241` has zero blank layers).
 *
 * Groups:
 * - Redstone Expansion (`84..115`)
 * - Workstations, Fluids, Hazards, Ores & Metal Storage (`116..155`)
 * - 1.17 Caves, Deepslate, Lush Caves, Sponges & Ice (`156..182`, spares `183..185`)
 * - Wood Variants, Building Materials, Wool, Shapes, Nature & Farming (`186..240`)
 */

import { TEXTURE_COUNT, TextureId } from '../../voxel/BlockRegistry';
import {
  TILE_SIZE,
  type PixelSurface,
  type RGB,
  hash2i,
  hexRgb,
  lerpRgb,
  scaleRgb,
  tileFbm,
  tileNoise,
  wrapMod,
} from '../TextureAtlasBuilder';

// ---------------------------------------------------------------------------
// Local Shared Micro-Helpers
// ---------------------------------------------------------------------------

function fillRect(
  surf: PixelSurface,
  x0: number,
  y0: number,
  w: number,
  h: number,
  col: RGB,
  a = 255,
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      surf.setRgb(x, y, col, a);
    }
  }
}

function drawPixelGlyph(
  surf: PixelSurface,
  ox: number,
  oy: number,
  rows: readonly string[],
  col: RGB,
): void {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '#') {
        surf.setRgb(ox + c, oy + r, col, 255);
      }
    }
  }
}

function paintFacetedOre(
  surf: PixelSurface,
  base: PixelSurface,
  veins: ReadonlyArray<readonly [number, number, number]>,
  darkCol: RGB,
  midCol: RGB,
  glintCol: RGB,
  seed: number,
  isDeepslate: boolean,
): void {
  surf.fillFrom(base);
  const socketShade = isDeepslate ? hexRgb(0x141620) : hexRgb(0x414750);

  for (let i = 0; i < veins.length; i++) {
    const [vx, vy, rad] = veins[i];
    for (let dy = -rad - 1; dy <= rad + 1; dy++) {
      for (let dx = -rad - 1; dx <= rad + 1; dx++) {
        const dist =
          Math.abs(dx) * 0.78 +
          Math.abs(dy) * 0.82 +
          Math.hypot(dx, dy) * 0.42 +
          (hash2i(vx + dx, vy + dy, seed + i * 19) - 0.5) * 0.72;
        if (dist <= rad) {
          let col: RGB;
          if (dx <= 0 && dy < 0) col = glintCol;
          else if (dx + dy <= 0) col = midCol;
          else col = darkCol;
          surf.setWrap(vx + dx, vy + dy, col);
        } else if (dist <= rad + 0.85) {
          surf.blend(wrapMod(vx + dx, TILE_SIZE), wrapMod(vy + dy, TILE_SIZE), socketShade, 0.5);
        }
      }
    }
  }
}

function paintWoodPlanksVariant(
  surf: PixelSurface,
  seam: RGB,
  shadow: RGB,
  boards: readonly [RGB, RGB, RGB],
  bevelLit: RGB,
  peg: RGB,
  seed: number,
): void {
  const jointXs = [10, 24, 4, 18];
  const boardPalette: readonly RGB[] = [boards[0], boards[1], boards[2], boards[0]];

  for (let y = 0; y < TILE_SIZE; y++) {
    const boardIdx = Math.floor(y / 8);
    const localY = y % 8;
    const jointX = jointXs[boardIdx];
    const baseCol = boardPalette[boardIdx];

    for (let x = 0; x < TILE_SIZE; x++) {
      const grainWave =
        Math.sin(((y * 2.5 + tileNoise(x, y, 4, seed + boardIdx * 13) * 4) / TILE_SIZE) * Math.PI * 4) *
          0.5 +
        0.5;
      const fineFiber = tileNoise(x, y * 2, 8, seed + 19);
      let col = lerpRgb(shadow, baseCol, 0.45 + grainWave * 0.35 + fineFiber * 0.2);

      col = scaleRgb(col, x < jointX ? 0.97 : 1.03);

      if (localY === 7 || x === jointX) {
        col = seam;
      } else if (localY === 0) {
        col = lerpRgb(col, bevelLit, 0.55);
      } else if (localY === 6) {
        col = lerpRgb(col, shadow, 0.45);
      } else if (x === wrapMod(jointX + 1, TILE_SIZE)) {
        col = lerpRgb(col, bevelLit, 0.42);
      } else if (x === wrapMod(jointX - 1, TILE_SIZE)) {
        col = lerpRgb(col, shadow, 0.35);
      }
      surf.setRgb(x, y, col);
    }

    if (localY === 2 || localY === 5) {
      surf.setWrap(jointX - 2, y, peg);
      surf.setWrap(jointX + 2, y, peg);
    }
  }
}

function paintLeavesVariant(
  surf: PixelSurface,
  twig: RGB,
  deepLeaf: RGB,
  midLeaf: RGB,
  brightLeaf: RGB,
  tipSun: RGB,
  seed: number,
  blossoms?: ReadonlyArray<readonly [number, number]>,
): void {
  surf.data.fill(0);

  const clusters: ReadonlyArray<readonly [number, number, number, number]> = [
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
        const d =
          Math.hypot(dx * 0.95, dy * 1.05) +
          (hash2i(cx + dx, cy + dy, seed + ci * 7) - 0.5) * 1.1;
        if (d <= r - 0.2) {
          const x = wrapMod(cx + dx, TILE_SIZE);
          const y = wrapMod(cy + dy, TILE_SIZE);
          let col: RGB;
          if (dy < -1 && dx <= 1) col = variant === 2 ? tipSun : brightLeaf;
          else if (dy > 1) col = variant === 0 ? twig : deepLeaf;
          else col = variant === 1 ? brightLeaf : midLeaf;
          if (dx === 0 && dy >= -2 && dy <= 1) col = lerpRgb(col, tipSun, 0.35);
          surf.setRgb(x, y, col, 255);
        }
      }
    }
  }

  const holes: ReadonlyArray<readonly [number, number]> = [
    [11, 5], [22, 6], [6, 13], [19, 14], [28, 13],
    [10, 21], [22, 22], [3, 28], [15, 29], [26, 30],
  ];
  for (const [hx, hy] of holes) {
    surf.setWrap(hx, hy, [0, 0, 0], 0);
    if (hash2i(hx, hy, seed + 31) > 0.4) surf.setWrap(hx + 1, hy, [0, 0, 0], 0);
    if (hash2i(hx, hy, seed + 37) > 0.58) surf.setWrap(hx, hy + 1, [0, 0, 0], 0);
  }

  if (blossoms) {
    const petalDeep = hexRgb(0xb83288);
    const petalBright = hexRgb(0xf06ec0);
    const petalCenter = hexRgb(0xffe066);
    for (const [bx, by] of blossoms) {
      surf.setWrap(bx, by, petalCenter, 255);
      surf.setWrap(bx - 1, by, petalBright, 255);
      surf.setWrap(bx + 1, by, petalBright, 255);
      surf.setWrap(bx, by - 1, petalBright, 255);
      surf.setWrap(bx, by + 1, petalDeep, 255);
      surf.setWrap(bx - 1, by - 1, petalDeep, 255);
      surf.setWrap(bx + 1, by + 1, petalDeep, 255);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Wave 1 Redstone Expansion (84..115)
// ---------------------------------------------------------------------------

function paintTntSide(surf: PixelSurface): void {
  const redDark = hexRgb(0x881a18);
  const redMid = hexRgb(0xc62c24);
  const redLit = hexRgb(0xe84a36);
  const bandShade = hexRgb(0xd4ccb8);
  const bandBase = hexRgb(0xf2ece0);
  const strap = hexRgb(0x3a2e26);
  const textCol = hexRgb(0x1c1816);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // 8 cylindrical red dynamite sticks bound together
      const stickX = x % 4;
      const n = (hash2i(x, y, 8401) - 0.5) * 10;
      let col: RGB;
      if (y >= 10 && y <= 21) {
        // Paper wrapper label band
        const edgeY = y === 10 || y === 21;
        col = edgeY ? bandShade : lerpRgb(bandShade, bandBase, 0.72 + (hash2i(x, y, 8409) - 0.5) * 0.2);
      } else if (y === 9 || y === 22) {
        col = strap;
      } else {
        col = stickX === 0 ? redDark : stickX === 1 ? redLit : redMid;
        if (y === 0 || y === 31) col = scaleRgb(col, 0.75);
        else if (y === 1 || y === 23) col = scaleRgb(col, 1.12);
        col = [col[0] + n, col[1] + n * 0.6, col[2] + n * 0.6];
      }
      surf.setRgb(x, y, col);
    }
  }

  // Crisp 5×7 pixel "TNT" lettering across the cream band
  const glyphT = [
    '#####',
    '  #  ',
    '  #  ',
    '  #  ',
    '  #  ',
    '  #  ',
    '  #  ',
  ];
  const glyphN = [
    '#   #',
    '##  #',
    '### #',
    '# ###',
    '#  ##',
    '#   #',
    '#   #',
  ];
  drawPixelGlyph(surf, 6, 12, glyphT, textCol);
  drawPixelGlyph(surf, 13, 12, glyphN, textCol);
  drawPixelGlyph(surf, 20, 12, glyphT, textCol);
}

function paintTntTopBottom(surf: PixelSurface, isTop: boolean): void {
  const cord = hexRgb(0x3a2a20);
  const redDark = hexRgb(0x881a18);
  const redMid = hexRgb(0xc62c24);
  const redLit = hexRgb(0xe84c38);
  const coreDark = hexRgb(0x2d2420);
  const fuse = hexRgb(0xd9ccb2);
  const sulfur = hexRgb(0xf5b838);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge <= 1) {
        surf.setRgb(x, y, cord);
        continue;
      }
      // 4×4 packed dynamite tube end-caps
      const lx = (x - 2) % 7;
      const ly = (y - 2) % 7;
      const d = Math.hypot(lx - 3, ly - 3);
      let col: RGB;
      if (d > 3.1) col = cord;
      else if (d > 2.2) col = lx + ly < 6 ? redLit : redDark;
      else if (d > 1.2) col = redMid;
      else col = coreDark;
      surf.setRgb(x, y, col);
    }
  }

  if (isTop) {
    // Braided blasting fuse coil in the center
    const fusePts: ReadonlyArray<readonly [number, number]> = [
      [15, 15], [16, 15], [16, 14], [15, 13], [14, 13], [13, 14],
      [13, 16], [14, 17], [16, 17], [18, 16], [18, 14], [17, 12],
    ];
    for (const [fx, fy] of fusePts) {
      surf.setRgb(fx, fy, fuse);
    }
    surf.setRgb(17, 11, sulfur);
    surf.setRgb(18, 11, hexRgb(0xffe888));
  }
}

function paintDispenserOrDropperFront(surf: PixelSurface, isDispenser: boolean): void {
  const borderDark = hexRgb(0x3c414a);
  const stoneDark = hexRgb(0x5c636e);
  const stoneMid = hexRgb(0x7a828e);
  const stoneLit = hexRgb(0x98a0ad);
  const brass = hexRgb(0xc29242);
  const mouth = hexRgb(0x14171e);
  const rim = hexRgb(0x363b45);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, isDispenser ? 8701 : 8801) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = borderDark;
      else if (edge === 1) col = x + y < 32 ? stoneLit : stoneDark;
      else if (edge === 2) col = stoneDark;
      else col = [stoneMid[0] + n, stoneMid[1] + n, stoneMid[2] + n];

      // Horizontal ashlar course line
      if (y === 24 && edge > 2) col = stoneDark;
      surf.setRgb(x, y, col);
    }
  }

  // Corner brass bolts
  for (const [bx, by] of [[3, 3], [28, 3], [3, 28], [28, 28]] as const) {
    surf.setRgb(bx, by, brass);
  }

  if (isDispenser) {
    // Wide beveled circular firing bore + small lower vent slot
    for (let y = 6; y <= 20; y++) {
      for (let x = 8; x <= 23; x++) {
        const d = Math.hypot((x - 15.5) / 6.2, (y - 13) / 5.6);
        if (d <= 0.78) surf.setRgb(x, y, mouth);
        else if (d <= 1.0) surf.setRgb(x, y, y < 13 ? rim : stoneLit);
      }
    }
    fillRect(surf, 13, 22, 6, 4, mouth);
    fillRect(surf, 13, 26, 6, 1, stoneLit);
  } else {
    // Dropper triangular smiling chute aperture
    for (let y = 10; y <= 22; y++) {
      const halfW = Math.max(1, Math.round((22 - y) * 0.55) + 1);
      for (let x = 16 - halfW; x <= 15 + halfW; x++) {
        const isEdge = x === 16 - halfW || x === 15 + halfW || y === 10 || y === 22;
        surf.setRgb(x, y, isEdge ? rim : mouth);
      }
    }
    // Cute curved drop-chute lip
    fillRect(surf, 12, 23, 8, 2, stoneDark);
    fillRect(surf, 13, 24, 6, 1, mouth);
  }
}

function paintDaylightTop(surf: PixelSurface, inverted: boolean): void {
  const frameDark = hexRgb(0x4a3019);
  const frameMid = hexRgb(0x7c532e);
  const frameLit = hexRgb(0xa87645);
  const muntin = hexRgb(0x3a322e);
  const cellDark = inverted ? hexRgb(0x283e66) : hexRgb(0xa67c3e);
  const cellMid = inverted ? hexRgb(0x4876ad) : hexRgb(0xdcb46c);
  const cellLit = inverted ? hexRgb(0x8ec8f0) : hexRgb(0xfae5ad);
  const glint = inverted ? hexRgb(0xdcf6ff) : hexRgb(0xfff9e2);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.setRgb(x, y, frameDark);
      } else if (edge === 1) {
        surf.setRgb(x, y, x + y < 32 ? frameLit : frameMid);
      } else if (edge === 2) {
        surf.setRgb(x, y, frameMid);
      } else if (edge === 3) {
        surf.setRgb(x, y, muntin);
      } else {
        // 3×3 crystalline photovoltaic cells separated by crisp muntin grooves
        const ix = x - 4;
        const iy = y - 4;
        if (ix % 8 === 7 || iy % 8 === 7) {
          surf.setRgb(x, y, muntin);
        } else {
          const lx = ix % 8;
          const ly = iy % 8;
          const n = tileNoise(x, y, 8, inverted ? 9001 : 8901);
          const diag = (lx + ly) / 12;
          let col = diag < 0.45
            ? lerpRgb(cellLit, cellMid, diag / 0.45)
            : lerpRgb(cellMid, cellDark, (diag - 0.45) / 0.55);
          col = lerpRgb(col, cellLit, n * 0.18);
          if (lx === 1 && ly === 1) col = glint;
          surf.setRgb(x, y, col);
        }
      }
    }
  }
}

function paintDaylightSide(surf: PixelSurface): void {
  const stoneDark = hexRgb(0x525761);
  const stoneLit = hexRgb(0x8a929e);
  const woodDark = hexRgb(0x59391d);
  const woodMid = hexRgb(0x8f5f34);
  const woodLit = hexRgb(0xb8814c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const grain = (tileNoise(x, y * 2, 8, 9103) - 0.5) * 14;
      let col: RGB;
      if (y <= 5) {
        col = y === 0 ? stoneLit : y === 5 ? stoneDark : lerpRgb(stoneDark, stoneLit, 0.55);
      } else {
        col = y === 6 ? woodDark : y === 7 ? woodLit : y === 31 ? woodDark : woodMid;
        if (x % 16 === 0) col = lerpRgb(col, woodDark, 0.5);
      }
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.9, col[2] + grain * 0.8);
    }
  }
}

function paintTargetFace(surf: PixelSurface, isTop: boolean): void {
  const strawDark = hexRgb(0xb08a36);
  const strawMid = hexRgb(0xd9b355);
  const strawLit = hexRgb(0xf0d27a);
  const redDark = hexRgb(0x9e1c1c);
  const redBright = hexRgb(0xdc2e26);
  const whiteBase = hexRgb(0xede6d5);
  const whiteShade = hexRgb(0xd4cab2);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const cheb = Math.max(Math.abs(dx), Math.abs(dy));
      const rad = Math.hypot(dx, dy);
      const grain = (tileNoise(x * (isTop ? 1 : 2), y, 8, isTop ? 9301 : 9201) - 0.5) * 18;
      let col: RGB;

      if (cheb >= 13.5) {
        col = lerpRgb(strawDark, strawLit, (hash2i(x, y, 9211) + 0.3) * 0.7);
      } else if (rad <= 3.1) {
        col = rad < 1.8 ? redBright : redDark;
      } else if (rad <= 6.2) {
        col = lerpRgb(whiteShade, whiteBase, 0.65);
      } else if (rad <= 9.4) {
        col = lerpRgb(redDark, redBright, 0.72);
      } else if (rad <= 12.2) {
        col = lerpRgb(whiteShade, whiteBase, 0.55);
      } else {
        col = strawMid;
      }

      surf.set(x, y, col[0] + grain * 0.7, col[1] + grain * 0.7, col[2] + grain * 0.65);
    }
  }
}

function paintHoneyBlock(surf: PixelSurface): void {
  // Translucent golden-amber honey block (outer shell + rich glowing inner core, matching SlimeBlock)
  const rimLit = hexRgb(0xffe178);
  const honeyMid = hexRgb(0xf2a522);
  const honeyCore = hexRgb(0xc96e08);
  const gloss = hexRgb(0xfff9d6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = tileFbm(x, y, 4, 2, 9403);
      const inCore = x >= 6 && x <= 25 && y >= 6 && y <= 25;

      if (edge <= 1) {
        surf.setRgb(x, y, lerpRgb(honeyMid, rimLit, 0.75), 220);
      } else if (inCore) {
        let col = lerpRgb(honeyCore, honeyMid, 0.4 + n * 0.6);
        if ((x === 9 && y === 9) || (x === 10 && y === 9) || (x === 9 && y === 10)) {
          col = gloss;
        } else if (x === 21 && y === 19) {
          col = rimLit;
        }
        surf.setRgb(x, y, col, 242);
      } else {
        const col = lerpRgb(honeyMid, rimLit, n * 0.5);
        surf.setRgb(x, y, col, 188);
      }
    }
  }
}

function paintTrappedChestFront(surf: PixelSurface, chestFront: PixelSurface): void {
  surf.fillFrom(chestFront);
  const rubyDark = hexRgb(0x7a1212);
  const rubyMid = hexRgb(0xd92424);
  const rubyLit = hexRgb(0xff6b4a);

  // Subtle crimson redstone trim halo around the brass clasp lock (x=12..19, y=7..17)
  for (let y = 7; y <= 17; y++) {
    for (let x = 12; x <= 19; x++) {
      const onOuter = x === 12 || x === 19 || y === 7 || y === 17;
      if (onOuter) {
        surf.setRgb(x, y, (x + y) % 2 === 0 ? rubyMid : rubyDark);
      }
    }
  }
  // Glowing redstone ruby gem embedded above the keyhole
  surf.setRgb(15, 10, rubyLit);
  surf.setRgb(16, 10, rubyMid);
  surf.setRgb(15, 11, rubyMid);
  surf.setRgb(16, 11, rubyDark);
}

function paintOakTrapdoor(surf: PixelSurface): void {
  const seam = hexRgb(0x5a371a);
  const darkOak = hexRgb(0x8c5e31);
  const midOak = hexRgb(0xb88349);
  const litOak = hexRgb(0xdca96e);
  const iron = hexRgb(0x3a404a);
  const ironLit = hexRgb(0x6d7584);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // 2×2 square cutout inspection windows
      const inHoleX = (x >= 6 && x <= 12) || (x >= 19 && x <= 25);
      const inHoleY = (y >= 6 && y <= 12) || (y >= 19 && y <= 25);
      if (inHoleX && inHoleY) {
        surf.set(x, y, 0, 0, 0, 0);
        continue;
      }
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x * 2, y, 8, 9601) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = seam;
      else if (edge === 1) col = x + y < 32 ? litOak : darkOak;
      else col = lerpRgb(darkOak, midOak, 0.65);

      // Hinge strap at top edge
      if (y <= 2 && (x <= 8 || x >= 23)) {
        col = y === 1 ? ironLit : iron;
      }
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7, 255);
    }
  }
}

function paintTripwireHook(surf: PixelSurface): void {
  const woodDark = hexRgb(0x5c3a1d);
  const woodMid = hexRgb(0x9a6938);
  const woodLit = hexRgb(0xc48f54);
  const ironDark = hexRgb(0x464d57);
  const ironMid = hexRgb(0x8b94a3);
  const ironLit = hexRgb(0xc8d0dc);
  const redPin = hexRgb(0xd42c24);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 9703) - 0.5) * 12;
      let col: RGB = edge === 0 ? woodDark : edge === 1 ? woodLit : woodMid;

      // Forged iron hook ring & vertical mounting bracket
      if (x >= 12 && x <= 19 && y >= 5 && y <= 26) {
        const ringDist = Math.hypot(x - 15.5, y - 20);
        if (ringDist <= 4.5 && ringDist >= 2.2) {
          col = x < 16 ? ironLit : ironDark;
        } else if (x >= 14 && x <= 17 && y >= 6 && y <= 17) {
          col = x === 14 ? ironLit : ironMid;
        }
      }
      if (x >= 14 && x <= 17 && y >= 7 && y <= 10) col = redPin;
      surf.set(x, y, col[0] + grain * 0.5, col[1] + grain * 0.5, col[2] + grain * 0.5);
    }
  }
}

function paintTripwire(surf: PixelSurface): void {
  // Bright braided silver-ivory twine texture (opaque so thin box UVs always read clearly)
  const dark = hexRgb(0xa8b0ba);
  const mid = hexRgb(0xdbe2eb);
  const lit = hexRgb(0xf7fbff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const twist = Math.sin(((x + y) / TILE_SIZE) * Math.PI * 10) * 0.5 + 0.5;
      const col = twist > 0.65 ? lit : twist > 0.25 ? mid : dark;
      surf.setRgb(x, y, col, 255);
    }
  }
}

function paintLecternTop(surf: PixelSurface): void {
  const darkWood = hexRgb(0x523318);
  const midWood = hexRgb(0x9c6b39);
  const litWood = hexRgb(0xc79258);
  const brass = hexRgb(0xd9ae54);
  const cloth = hexRgb(0x9e2a24);
  const parchment = hexRgb(0xefe5c8);
  const ink = hexRgb(0x594a3c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 9901) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = darkWood;
      else if (edge === 1) col = x + y < 32 ? litWood : darkWood;
      else if (edge === 2) col = brass;
      else if (x >= 5 && x <= 26 && y >= 5 && y <= 26) {
        // Open crimson-bound lectern reading book resting on desk
        if (x === 5 || x === 26 || y === 5 || y === 26) col = cloth;
        else if (x === 15 || x === 16) col = hexRgb(0xc4b596);
        else {
          col = parchment;
          if (y % 3 === 0 && y >= 8 && y <= 23 && ((x >= 8 && x <= 13) || (x >= 18 && x <= 23))) {
            col = ink;
          }
        }
      } else {
        col = [midWood[0] + grain, midWood[1] + grain * 0.85, midWood[2] + grain * 0.75];
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintLecternSide(surf: PixelSurface): void {
  const darkWood = hexRgb(0x523318);
  const midWood = hexRgb(0x986636);
  const litWood = hexRgb(0xc28d52);
  const recess = hexRgb(0x6e4722);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x * 2, y, 8, 10007) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = darkWood;
      else if (edge === 1) col = x + y < 32 ? litWood : darkWood;
      else if (x >= 6 && x <= 25 && y >= 6 && y <= 25) {
        const pe = Math.min(x - 6, 25 - x, y - 6, 25 - y);
        col = pe === 0 ? darkWood : pe === 1 ? litWood : recess;
      } else {
        col = midWood;
      }
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.75);
    }
  }
}

function paintComposterSide(surf: PixelSurface): void {
  const seam = hexRgb(0x4a2e16);
  const staveA = hexRgb(0x9a6838);
  const staveB = hexRgb(0x88592e);
  const staveLit = hexRgb(0xb8814a);
  const ironDark = hexRgb(0x282c34);
  const ironMid = hexRgb(0x4b5260);
  const ironLit = hexRgb(0x747d8e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const isBand = (y >= 5 && y <= 8) || (y >= 23 && y <= 26);
      if (isBand) {
        let col = (y === 5 || y === 23) ? ironLit : (y === 8 || y === 26) ? ironDark : ironMid;
        if ((y === 6 || y === 24) && x % 8 === 4) col = hexRgb(0x9ca5b5);
        surf.setRgb(x, y, col);
      } else {
        const sx = x % 8;
        const grain = (tileNoise(x * 2, y, 8, 10103) - 0.5) * 14;
        let col = sx === 0 ? seam : sx === 1 ? staveLit : (Math.floor(x / 8) % 2 === 0 ? staveA : staveB);
        if (y === 0 || y === 31) col = seam;
        surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7);
      }
    }
  }
}

function paintComposterInside(surf: PixelSurface): void {
  const humusDark = hexRgb(0x362314);
  const humusMid = hexRgb(0x543820);
  const humusLit = hexRgb(0x6e4b2c);
  const leaf = hexRgb(0x528f3d);
  const straw = hexRgb(0xc7a348);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 8, 3, 10211);
      let col = n < 0.5 ? lerpRgb(humusDark, humusMid, n * 2) : lerpRgb(humusMid, humusLit, (n - 0.5) * 2);
      const speck = hash2i(x, y, 10223);
      if (speck > 0.88) col = leaf;
      else if (speck < 0.09) col = straw;
      surf.setRgb(x, y, col);
    }
  }
}

function paintBarrelTopBottom(surf: PixelSurface, isTop: boolean): void {
  const ironDark = hexRgb(0x282d36);
  const ironMid = hexRgb(0x4b5260);
  const ironLit = hexRgb(0x727b8c);
  const seam = hexRgb(0x422814);
  const woodA = hexRgb(0x7c502b);
  const woodB = hexRgb(0x8e5e34);
  const woodLit = hexRgb(0xa87444);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.setRgb(x, y, ironDark);
      } else if (edge === 1) {
        surf.setRgb(x, y, x + y < 32 ? ironLit : ironMid);
      } else if (edge === 2) {
        surf.setRgb(x, y, seam);
      } else {
        const grain = (tileNoise(x, y * 2, 8, isTop ? 10301 : 10501) - 0.5) * 14;
        const plank = Math.floor(y / 6);
        let col = y % 6 === 0 ? seam : y % 6 === 1 ? woodLit : plank % 2 === 0 ? woodA : woodB;
        surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.72);
      }
    }
  }

  if (isTop) {
    // Recessed forged-iron pull latch handle & finger hole
    fillRect(surf, 11, 10, 10, 4, ironDark);
    fillRect(surf, 12, 11, 8, 2, ironLit);
    fillRect(surf, 14, 15, 4, 3, hexRgb(0x1a120c));
  }
}

function paintBarrelSide(surf: PixelSurface): void {
  const seam = hexRgb(0x3f2613);
  const staveA = hexRgb(0x7e522d);
  const staveB = hexRgb(0x8f5f35);
  const staveLit = hexRgb(0xa87545);
  const ironDark = hexRgb(0x282c34);
  const ironMid = hexRgb(0x4d5462);
  const ironLit = hexRgb(0x767f90);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const isHoop = (y >= 4 && y <= 7) || (y >= 24 && y <= 27);
      if (isHoop) {
        let col = (y === 4 || y === 24) ? ironLit : (y === 7 || y === 27) ? ironDark : ironMid;
        if ((y === 5 || y === 25) && x % 6 === 3) col = hexRgb(0xa2abb9);
        surf.setRgb(x, y, col);
      } else {
        const sx = x % 6;
        const grain = (tileNoise(x * 2, y, 8, 10403) - 0.5) * 14;
        let col = sx === 0 ? seam : sx === 1 ? staveLit : (Math.floor(x / 6) % 2 === 0 ? staveA : staveB);
        if (y === 0 || y === 31) col = seam;
        surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7);
      }
    }
  }
}

function paintJukeboxTop(surf: PixelSurface): void {
  const darkWalnut = hexRgb(0x422515);
  const midWalnut = hexRgb(0x6e3f24);
  const litWalnut = hexRgb(0x8f5634);
  const brassLit = hexRgb(0xe6be63);
  const brassMid = hexRgb(0xa6792e);
  const slot = hexRgb(0x120d0a);
  const diamondNeedle = hexRgb(0x68f0f0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 10601) - 0.5) * 14;
      let col: RGB;
      if (edge === 0) col = darkWalnut;
      else if (edge === 1) col = x + y < 32 ? litWalnut : darkWalnut;
      else if (edge === 2) col = brassMid;
      else if (edge === 3) col = x + y < 32 ? brassLit : brassMid;
      else col = [midWalnut[0] + grain, midWalnut[1] + grain * 0.85, midWalnut[2] + grain * 0.75];
      surf.setRgb(x, y, col);
    }
  }
  // Recessed disc slot framed in polished brass
  fillRect(surf, 6, 13, 20, 6, brassMid);
  fillRect(surf, 7, 14, 18, 4, slot);
  surf.setRgb(22, 15, diamondNeedle);
  surf.setRgb(23, 15, hexRgb(0xc8ffff));
}

function paintRail(
  surf: PixelSurface,
  variant: 'normal' | 'powered_off' | 'powered_on' | 'detector' | 'activator',
): void {
  surf.data.fill(0);
  const woodDark = hexRgb(0x5c3a1d);
  const woodMid = hexRgb(0x946234);
  const woodLit = hexRgb(0xba834b);

  // 4 horizontal timber railroad sleepers (ties)
  const tieRows = [2, 10, 18, 26];
  for (const ty of tieRows) {
    for (let dy = 0; dy < 4; dy++) {
      for (let x = 3; x <= 28; x++) {
        let col = dy === 0 ? woodLit : dy === 3 ? woodDark : woodMid;
        if (x === 3 || x === 28) col = woodDark;
        const g = (hash2i(x, ty + dy, 10701) - 0.5) * 10;
        surf.set(x, ty + dy, col[0] + g, col[1] + g * 0.85, col[2] + g * 0.7, 255);
      }
    }
  }

  // Twin parallel vertical metal rails at x=5..8 and x=23..26
  const isGold = variant === 'powered_off' || variant === 'powered_on';
  const railDark = isGold ? hexRgb(0x8c5a12) : hexRgb(0x4b525e);
  const railMid = isGold ? hexRgb(0xdca024) : hexRgb(0x9aa3b2);
  const railLit = isGold ? hexRgb(0xffe066) : hexRgb(0xdbe3ee);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (const rx of [5, 23]) {
      surf.setRgb(rx, y, railDark, 255);
      surf.setRgb(rx + 1, y, railLit, 255);
      surf.setRgb(rx + 2, y, railMid, 255);
      surf.setRgb(rx + 3, y, railDark, 255);
    }
  }

  if (variant === 'powered_off' || variant === 'powered_on') {
    const lit = variant === 'powered_on';
    const redDark = lit ? hexRgb(0xc42018) : hexRgb(0x4a1416);
    const redMid = lit ? hexRgb(0xff4a24) : hexRgb(0x752024);
    const redCore = lit ? hexRgb(0xffe88c) : hexRgb(0x942e30);
    for (let y = 0; y < TILE_SIZE; y++) {
      surf.setRgb(14, y, redDark, 255);
      surf.setRgb(15, y, y % 4 === 0 ? redCore : redMid, 255);
      surf.setRgb(16, y, y % 4 === 2 ? redCore : redMid, 255);
      surf.setRgb(17, y, redDark, 255);
    }
  } else if (variant === 'detector') {
    // Central stone pressure plate pad with redstone pin
    const padDark = hexRgb(0x4a505a);
    const padMid = hexRgb(0x8a929e);
    const padLit = hexRgb(0xb8c0cc);
    for (let y = 10; y <= 21; y++) {
      for (let x = 11; x <= 20; x++) {
        const pe = Math.min(x - 11, 20 - x, y - 10, 21 - y);
        surf.setRgb(x, y, pe === 0 ? padDark : pe === 1 ? padLit : padMid, 255);
      }
    }
    fillRect(surf, 14, 14, 4, 4, hexRgb(0xd92620), 255);
    fillRect(surf, 15, 15, 2, 2, hexRgb(0xff7d54), 255);
  } else if (variant === 'activator') {
    // Central steel & redstone twin-prong activator strip
    const ironDark = hexRgb(0x3a404a);
    const redMid = hexRgb(0xc92420);
    const redLit = hexRgb(0xff6b44);
    for (let y = 0; y < TILE_SIZE; y++) {
      surf.setRgb(13, y, ironDark, 255);
      surf.setRgb(18, y, ironDark, 255);
      if (y % 6 < 4) {
        surf.setRgb(14, y, redMid, 255);
        surf.setRgb(15, y, redLit, 255);
        surf.setRgb(16, y, redLit, 255);
        surf.setRgb(17, y, redMid, 255);
      }
    }
  }
}

function paintCauldronSide(surf: PixelSurface): void {
  const deep = hexRgb(0x1f232b);
  const dark = hexRgb(0x303642);
  const mid = hexRgb(0x454d5c);
  const lit = hexRgb(0x636d80);
  const rivet = hexRgb(0x838ea3);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (tileFbm(x, y, 8, 2, 11201) - 0.5) * 14;
      let col: RGB;
      if (y <= 3) {
        col = y === 0 ? lit : y === 3 ? deep : mid;
      } else if (y >= 28) {
        // Feet indentation arch at bottom
        const inArch = x >= 9 && x <= 22 && y >= 29;
        col = inArch ? deep : dark;
      } else {
        col = (x === 0 || x === 31) ? deep : (x === 1 ? lit : mid);
        if (y === 12 || y === 23) col = lerpRgb(col, dark, 0.55);
      }
      if ((y === 6 || y === 19) && (x === 4 || x === 15 || x === 16 || x === 27)) {
        col = rivet;
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintCauldronTop(surf: PixelSurface): void {
  const rimLit = hexRgb(0x6b7588);
  const rimMid = hexRgb(0x48505f);
  const rimDark = hexRgb(0x282d36);
  const basin = hexRgb(0x181b22);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (hash2i(x, y, 11303) - 0.5) * 10;
      let col: RGB;
      if (edge === 0) col = rimDark;
      else if (edge === 1) col = x + y < 32 ? rimLit : rimDark;
      else if (edge <= 3) col = rimMid;
      else if (edge === 4) col = rimDark;
      else col = basin;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintSculkSensorTop(surf: PixelSurface): void {
  const abyss = hexRgb(0x071821);
  const deepTeal = hexRgb(0x0d2c3a);
  const midTeal = hexRgb(0x144e5e);
  const cyanGlow = hexRgb(0x22c4d4);
  const brightAqua = hexRgb(0x88f5ff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const f = tileFbm(x, y, 6, 3, 11401);
      const vein = Math.abs(Math.sin((x * 0.4 + y * 0.3 + f * 5)) * Math.cos((x * 0.3 - y * 0.4 + f * 4)));
      let col: RGB;
      if (edge <= 1) {
        col = abyss;
      } else if (vein > 0.72) {
        col = lerpRgb(cyanGlow, brightAqua, (vein - 0.72) / 0.28);
      } else if (vein > 0.52) {
        col = lerpRgb(midTeal, cyanGlow, (vein - 0.52) / 0.2);
      } else {
        col = lerpRgb(abyss, deepTeal, f);
      }
      surf.setRgb(x, y, col);
    }
  }

  // 4 glowing acoustic tendril sockets near corners
  for (const [sx, sy] of [[7, 7], [24, 7], [7, 24], [24, 24]] as const) {
    fillRect(surf, sx - 2, sy - 2, 5, 5, deepTeal);
    fillRect(surf, sx - 1, sy - 1, 3, 3, cyanGlow);
    surf.setRgb(sx, sy, brightAqua);
  }
}

function paintSculkSensorSide(surf: PixelSurface): void {
  const boneDark = hexRgb(0x8a8268);
  const boneMid = hexRgb(0xbeb596);
  const boneLit = hexRgb(0xdcd4b8);
  const abyss = hexRgb(0x091e29);
  const teal = hexRgb(0x124757);
  const cyan = hexRgb(0x28cde0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const drip = 13 + Math.round(Math.sin((x / TILE_SIZE) * Math.PI * 6) * 3.2);
      const n = (tileFbm(x, y, 8, 2, 11503) - 0.5) * 14;
      let col: RGB;
      if (y < drip) {
        const glow = tileNoise(x, y, 8, 11519);
        col = glow > 0.74 ? cyan : lerpRgb(abyss, teal, glow);
        if (y === 0) col = lerpRgb(col, cyan, 0.45);
      } else {
        col = y > 28 ? boneDark : (x % 8 === 0 ? boneDark : lerpRgb(boneMid, boneLit, 0.5));
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Wave 1 Workstations, Fluids, Hazards, Ores & Metal Storage (116..155)
// ---------------------------------------------------------------------------

function paintCraftingTableTop(surf: PixelSurface): void {
  const frameDark = hexRgb(0x523117);
  const frameMid = hexRgb(0x8c5a2f);
  const frameLit = hexRgb(0xb87e46);
  const cellA = hexRgb(0xc79256);
  const cellB = hexRgb(0xd6a569);
  const gridGroove = hexRgb(0x4a2c14);
  const brass = hexRgb(0xe3bc62);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const grain = (tileNoise(x, y * 2, 8, 11603) - 0.5) * 12;
      let col: RGB;
      if (edge === 0) col = frameDark;
      else if (edge === 1) col = x + y < 32 ? frameLit : frameMid;
      else if (edge === 2) col = frameMid;
      else if (edge === 3) col = gridGroove;
      else {
        const gx = x - 4;
        const gy = y - 4;
        if (gx % 8 === 7 || gy % 8 === 7) {
          col = gridGroove;
        } else {
          const cx = Math.floor(gx / 8);
          const cy = Math.floor(gy / 8);
          col = (cx + cy) % 2 === 0 ? cellA : cellB;
          if (gx % 8 === 0 || gy % 8 === 0) col = scaleRgb(col, 1.1);
        }
      }
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.72);
    }
  }
  for (const [px, py] of [[2, 2], [29, 2], [2, 29], [29, 29]] as const) {
    surf.setRgb(px, py, brass);
  }
}

function paintCraftingTableSide(surf: PixelSurface, isFront: boolean, oakPlanks: PixelSurface): void {
  surf.fillFrom(oakPlanks);
  const trimDark = hexRgb(0x4e2e16);
  const trimMid = hexRgb(0x7d4e27);
  const ironDark = hexRgb(0x3a404a);
  const ironLit = hexRgb(0xc0c9d6);
  const handle = hexRgb(0x6e3e1c);

  // Sturdy tabletop apron along top & dark legs on sides
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (y <= 4 || x <= 2 || x >= 29) {
        const isEdge = y === 0 || y === 4 || x === 0 || x === 31;
        surf.setRgb(x, y, isEdge ? trimDark : trimMid);
      }
    }
  }

  if (isFront) {
    // Hanging carpenter's handsaw (left) & forging hammer (right)
    fillRect(surf, 7, 7, 5, 4, handle);
    fillRect(surf, 8, 11, 4, 15, ironLit);
    for (let y = 12; y <= 24; y += 2) surf.setRgb(12, y, ironDark);
    fillRect(surf, 7, 11, 1, 15, ironDark);

    // Hammer
    fillRect(surf, 18, 8, 8, 5, ironDark);
    fillRect(surf, 19, 9, 6, 3, ironLit);
    fillRect(surf, 21, 13, 3, 14, handle);
  } else {
    // Hanging forged iron tongs & framing square
    fillRect(surf, 8, 8, 3, 17, ironDark);
    fillRect(surf, 9, 8, 2, 16, ironLit);
    fillRect(surf, 8, 8, 9, 3, ironLit);
    fillRect(surf, 19, 9, 2, 16, ironDark);
    fillRect(surf, 23, 9, 2, 16, ironDark);
    fillRect(surf, 20, 14, 4, 3, ironLit);
  }
}

function paintFurnaceStoneBase(surf: PixelSurface, seed: number): void {
  const mortar = hexRgb(0x40454e);
  const sA = hexRgb(0x757d88);
  const sB = hexRgb(0x858d98);
  const sLit = hexRgb(0xa2aab6);

  for (let y = 0; y < TILE_SIZE; y++) {
    const row = Math.floor(y / 8);
    const ly = y % 8;
    const off = (row % 2) * 8;
    for (let x = 0; x < TILE_SIZE; x++) {
      const sx = wrapMod(x + off, TILE_SIZE);
      const lx = sx % 16;
      const n = (tileFbm(x, y, 8, 2, seed) - 0.5) * 14;
      let col: RGB;
      if (ly === 0 || lx === 0) col = mortar;
      else {
        col = (row + Math.floor(sx / 16)) % 2 === 0 ? sA : sB;
        if (ly === 1 || lx === 1) col = lerpRgb(col, sLit, 0.5);
        else if (ly === 7 || lx === 15) col = lerpRgb(col, mortar, 0.45);
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintFurnaceTop(surf: PixelSurface): void {
  const dark = hexRgb(0x424852);
  const mid = hexRgb(0x7d8590);
  const lit = hexRgb(0xa6aeb9);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 12203) - 0.5) * 14;
      let col: RGB;
      if (edge === 0 || edge === 4) col = dark;
      else if (edge === 1 || edge === 5) col = x + y < 32 ? lit : dark;
      else col = mid;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintFurnaceFront(surf: PixelSurface, lit: boolean): void {
  paintFurnaceStoneBase(surf, lit ? 12001 : 11901);
  const darkStone = hexRgb(0x2e323a);
  const cavity = hexRgb(0x16181f);
  const flameRed = hexRgb(0xd93814);
  const flameOrange = hexRgb(0xff841c);
  const flameGold = hexRgb(0xffd84a);
  const flameWhite = hexRgb(0xfffbe0);

  // Upper cooking chamber opening (x=6..25, y=5..13)
  for (let y = 5; y <= 14; y++) {
    for (let x = 5; x <= 26; x++) {
      const isArchCorner = (y === 5 && (x <= 7 || x >= 24)) || (y === 6 && (x === 5 || x === 26));
      if (isArchCorner) continue;
      const isFrame = x === 5 || x === 26 || y === 5 || y === 14;
      surf.setRgb(x, y, isFrame ? darkStone : cavity);
    }
  }

  // Lower firebox hearth opening (x=7..24, y=19..28)
  for (let y = 19; y <= 28; y++) {
    for (let x = 6; x <= 25; x++) {
      const isFrame = x === 6 || x === 25 || y === 19 || y === 28;
      if (isFrame) {
        surf.setRgb(x, y, darkStone);
      } else if (!lit) {
        const ash = y >= 26 ? hexRgb(0x282a30) : cavity;
        surf.setRgb(x, y, ash);
      } else {
        // Blazing roaring coals & flames inside lit firebox!
        const cx = (x - 15.5) / 9;
        const h = (28 - y) / 9;
        const flicker = Math.sin(x * 1.1) * 0.18 + (hash2i(x, y, 12011) - 0.5) * 0.16;
        const heat = 1 - Math.abs(cx) * 0.65 - h * 0.72 + flicker;
        let col: RGB;
        if (heat > 0.65) col = flameWhite;
        else if (heat > 0.42) col = flameGold;
        else if (heat > 0.2) col = flameOrange;
        else if (heat > 0.04) col = flameRed;
        else col = cavity;
        surf.setRgb(x, y, col);
      }
    }
  }

  if (lit) {
    // Warm amber glow spilling across the upper hearth interior
    for (let y = 10; y <= 13; y++) {
      for (let x = 8; x <= 23; x++) {
        const t = (y - 9) / 4;
        surf.blend(x, y, flameOrange, t * 0.55);
      }
    }
  }
}

function paintBlastFurnaceFront(surf: PixelSurface): void {
  const ironDark = hexRgb(0x262a33);
  const ironMid = hexRgb(0x464d5c);
  const ironLit = hexRgb(0x6d778a);
  const cavity = hexRgb(0x12141a);
  const ember = hexRgb(0xff7d1c);
  const emberCore = hexRgb(0xffe066);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 12301) - 0.5) * 12;
      let col: RGB;
      if (edge === 0 || y === 15) col = ironDark;
      else if (edge === 1 || y === 16) col = ironLit;
      else col = ironMid;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
  // Upper armor grille bars
  fillRect(surf, 5, 4, 22, 9, cavity);
  for (let x = 8; x <= 23; x += 4) fillRect(surf, x, 4, 2, 9, ironLit);
  // Lower heavy blast crucible opening with warm industrial ember glow
  fillRect(surf, 5, 19, 22, 10, ironDark);
  fillRect(surf, 7, 20, 18, 8, cavity);
  fillRect(surf, 9, 25, 14, 2, ember);
  fillRect(surf, 12, 26, 8, 1, emberCore);
}

function paintSmokerFront(surf: PixelSurface): void {
  paintFurnaceStoneBase(surf, 12401);
  const barkDark = hexRgb(0x3b2515);
  const barkMid = hexRgb(0x634025);
  const barkLit = hexRgb(0x805635);
  const cavity = hexRgb(0x161414);
  const ember = hexRgb(0xe85a1c);

  // Corner timber beams framing the rustic food smoker
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (x <= 4 || x >= 27 || y <= 3) {
        const edge = x === 0 || x === 4 || x === 27 || x === 31 || y === 0 || y === 3;
        surf.setRgb(x, y, edge ? barkDark : (x + y) % 5 === 0 ? barkLit : barkMid);
      }
    }
  }
  // Large arched smokehouse oven mouth
  fillRect(surf, 7, 10, 18, 17, hexRgb(0x2e3138));
  fillRect(surf, 9, 12, 14, 13, cavity);
  // Iron smoking grate & glowing hardwood embers
  fillRect(surf, 9, 18, 14, 1, hexRgb(0x6e7582));
  fillRect(surf, 11, 22, 10, 2, ember);
  fillRect(surf, 13, 23, 6, 1, hexRgb(0xffc94a));
}

function paintRedBedTop(surf: PixelSurface): void {
  const redDeep = hexRgb(0x8c181a);
  const redMid = hexRgb(0xc72626);
  const redLit = hexRgb(0xe4443c);
  const linenShade = hexRgb(0xd4cec2);
  const linenLit = hexRgb(0xf7f4ec);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const weave = (hash2i(x, y, 12503) - 0.5) * 10;
      let col: RGB;
      if (y <= 9) {
        // Folded cream-white top duvet sheet & pillow border
        col = y === 9 ? linenShade : y <= 2 ? linenLit : lerpRgb(linenShade, linenLit, 0.75);
        if (edge === 0) col = linenShade;
      } else {
        // Quilted crimson blanket with diamond stitching
        const q = (x + y) % 8 === 0 || (x - y + 64) % 8 === 0;
        col = edge === 0 ? redDeep : q ? redDeep : (x + y) % 8 === 1 ? redLit : redMid;
      }
      surf.set(x, y, col[0] + weave, col[1] + weave, col[2] + weave);
    }
  }
}

function paintRedBedHead(surf: PixelSurface): void {
  const woodDark = hexRgb(0x5a381b);
  const woodMid = hexRgb(0x9a6938);
  const woodLit = hexRgb(0xc08b50);
  const redMid = hexRgb(0xc42828);
  const redDark = hexRgb(0x8a181a);
  const pillow = hexRgb(0xf5f2ea);
  const pillowShade = hexRgb(0xd2ccc0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      let col: RGB;
      if (y >= 21) {
        col = y === 21 || y === 31 ? woodDark : y === 22 ? woodLit : woodMid;
      } else if (y <= 10 && x >= 4 && x <= 27) {
        const pe = Math.min(x - 4, 27 - x, y, 10 - y);
        col = pe === 0 ? pillowShade : pillow;
      } else {
        col = y === 20 || x === 0 || x === 31 ? redDark : redMid;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintAnvil(surf: PixelSurface): void {
  const abyss = hexRgb(0x1f222a);
  const dark = hexRgb(0x323742);
  const mid = hexRgb(0x474e5d);
  const lit = hexRgb(0x6b7488);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 12703) - 0.5) * 16;
      let col: RGB;
      if (edge === 0) col = abyss;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else col = lerpRgb(dark, mid, 0.55 + (hash2i(x, y, 12713) - 0.5) * 0.25);
      // Subtle anvil hammer-strike wear sheen in center
      if (x >= 9 && x <= 22 && y >= 9 && y <= 22) {
        col = lerpRgb(col, lit, 0.18);
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintBrewingStand(surf: PixelSurface): void {
  // Opaque brushed-brass & basalt-iron alchemy texture with central glowing Blaze Rod core
  const basaltDark = hexRgb(0x282b33);
  const basaltMid = hexRgb(0x4a4f5c);
  const brassMid = hexRgb(0xb88630);
  const brassLit = hexRgb(0xf0c858);
  const blazeCore = hexRgb(0xfff2a6);
  const blazeOrange = hexRgb(0xf07818);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (hash2i(x, y, 12809) - 0.5) * 12;
      let col: RGB;
      if (y >= 24) {
        col = y === 24 ? brassLit : lerpRgb(basaltDark, basaltMid, (y - 24) / 8);
      } else if (x >= 12 && x <= 19) {
        const coreT = 1 - Math.abs(x - 15.5) / 4;
        col = coreT > 0.65 ? blazeCore : coreT > 0.3 ? brassLit : blazeOrange;
      } else {
        col = (x + y) % 4 === 0 ? brassLit : brassMid;
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintStonecutterTop(surf: PixelSurface): void {
  paintFurnaceTop(surf);
  const slot = hexRgb(0x16181f);
  const bladeDark = hexRgb(0x6d7584);
  const bladeLit = hexRgb(0xdbe3ee);
  // Central sawblade housing slot + gleaming toothed steel blade edge
  fillRect(surf, 5, 13, 22, 6, slot);
  for (let x = 7; x <= 24; x++) {
    surf.setRgb(x, 15, x % 3 === 0 ? bladeLit : bladeDark);
    surf.setRgb(x, 16, x % 3 === 1 ? bladeLit : bladeDark);
  }
}

function paintStonecutterSide(surf: PixelSurface): void {
  paintFurnaceStoneBase(surf, 13001);
  // Top circular saw-slot recess & carved mason's notch
  fillRect(surf, 7, 0, 18, 4, hexRgb(0x282c34));
  fillRect(surf, 9, 0, 14, 2, hexRgb(0xb8c2d0));
}

function paintEnchantingTop(surf: PixelSurface): void {
  const obsDark = hexRgb(0x141024);
  const obsLit = hexRgb(0x2e254a);
  const clothDark = hexRgb(0x781422);
  const clothMid = hexRgb(0xb82236);
  const gold = hexRgb(0xf0c850);
  const diamond = hexRgb(0x52eded);
  const diaLit = hexRgb(0xc8ffff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      let col: RGB;
      if (edge <= 2) {
        col = edge === 1 ? obsLit : obsDark;
      } else if (edge === 3) {
        col = gold;
      } else {
        const n = (hash2i(x, y, 13103) - 0.5) * 10;
        col = edge === 4 ? clothDark : [clothMid[0] + n, clothMid[1] + n * 0.5, clothMid[2] + n * 0.5];
      }
      surf.setRgb(x, y, col);
    }
  }
  // 4 gleaming inlaid corner diamond gems
  for (const [dx, dy] of [[3, 3], [27, 3], [3, 27], [27, 27]] as const) {
    fillRect(surf, dx, dy, 2, 2, diamond);
    surf.setRgb(dx, dy, diaLit);
  }
}

function paintEnchantingSide(surf: PixelSurface, obsidian: PixelSurface): void {
  surf.fillFrom(obsidian);
  const clothMid = hexRgb(0xb82236);
  const clothDark = hexRgb(0x751420);
  const gold = hexRgb(0xf0c850);
  const diamond = hexRgb(0x52eded);

  // Draped crimson-and-gold altar tapestry along upper edge
  for (let x = 0; x < TILE_SIZE; x++) {
    const drop = (x >= 4 && x <= 27) ? 9 : 4;
    for (let y = 0; y < drop; y++) {
      let col = y === drop - 1 ? gold : y === 0 ? clothDark : clothMid;
      surf.setRgb(x, y, col);
    }
  }
  // Corner diamond studs
  fillRect(surf, 2, 2, 3, 3, diamond);
  fillRect(surf, 27, 2, 3, 3, diamond);
}

function paintBookshelf(surf: PixelSurface, oakPlanks: PixelSurface): void {
  surf.fillFrom(oakPlanks);
  const shelfDark = hexRgb(0x3a2210);
  const cavity = hexRgb(0x1f140c);
  const bookColors: readonly RGB[] = [
    hexRgb(0xa82824), // Crimson
    hexRgb(0x285a8f), // Cobalt
    hexRgb(0x2e7540), // Forest
    hexRgb(0x8c5228), // Chestnut
    hexRgb(0x6e3485), // Plum
    hexRgb(0xb8862e), // Ochre
    hexRgb(0x2a7878), // Teal
  ];
  const gold = hexRgb(0xe8c460);

  // Two recessed bookshelf niches (y=4..13 and y=18..27)
  for (const shelfY of [4, 18]) {
    fillRect(surf, 2, shelfY, 28, 10, cavity);
    let bx = 3;
    let bi = shelfY;
    while (bx < 28) {
      const bw = 3 + ((bi * 3) % 2);
      const bh = 8 + ((bi * 5) % 2);
      const col = bookColors[bi % bookColors.length];
      const darkCol = scaleRgb(col, 0.72);
      const litCol = scaleRgb(col, 1.18);
      const topY = shelfY + (10 - bh);
      for (let y = topY; y < shelfY + 10; y++) {
        for (let x = bx; x < Math.min(29, bx + bw); x++) {
          let c = x === bx ? litCol : x === bx + bw - 1 ? darkCol : col;
          if (y === topY + 2 || y === shelfY + 8) c = gold;
          surf.setRgb(x, y, c);
        }
      }
      bx += bw;
      bi++;
    }
    fillRect(surf, 2, shelfY, 28, 1, shelfDark);
  }
}

function paintLava(surf: PixelSurface): void {
  // Blazing incandescent molten magma rivers & cooled dark volcanic crust islands (opaque!)
  const crust = hexRgb(0x5e160c);
  const magmaRed = hexRgb(0xc72b0c);
  const magmaOrange = hexRgb(0xf56e14);
  const magmaGold = hexRgb(0xffc82e);
  const magmaWhite = hexRgb(0xfff7b8);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = tileFbm(x, y, 4, 2, 13401) * 5;
      const flow = tileFbm(x + warp, y + warp * 0.7, 4, 3, 13417);
      const ridge = 1 - Math.abs(flow - 0.5) * 2;
      const heat = Math.pow(ridge, 1.35);

      let col: RGB;
      if (heat > 0.82) col = lerpRgb(magmaGold, magmaWhite, (heat - 0.82) / 0.18);
      else if (heat > 0.58) col = lerpRgb(magmaOrange, magmaGold, (heat - 0.58) / 0.24);
      else if (heat > 0.34) col = lerpRgb(magmaRed, magmaOrange, (heat - 0.34) / 0.24);
      else col = lerpRgb(crust, magmaRed, heat / 0.34);

      surf.setRgb(x, y, col, 255);
    }
  }
}

function paintFire(surf: PixelSurface, isCampfire: boolean): void {
  // Crisp binary cutout blazing multi-tongue flame silhouette (alpha 0 or 255)
  surf.data.fill(0);
  const outer = hexRgb(0xd93812);
  const mid = hexRgb(0xff841c);
  const gold = hexRgb(0xffd84a);
  const core = hexRgb(0xfffce0);

  const seed = isCampfire ? 21901 : 13501;
  for (let y = 0; y < TILE_SIZE; y++) {
    const yn = 1 - y / (TILE_SIZE - 1); // 0 at bottom, 1 at top
    for (let x = 0; x < TILE_SIZE; x++) {
      // 3 dancing licking flame tongues
      const t1 = Math.max(0, 1 - Math.abs(x - 8 + Math.sin(y * 0.45) * 1.6) / (6.5 * (1 - yn * 0.72)));
      const t2 = Math.max(0, 1 - Math.abs(x - 16 + Math.cos(y * 0.4) * 1.8) / (8.2 * (1 - yn * 0.62)));
      const t3 = Math.max(0, 1 - Math.abs(x - 24 + Math.sin(y * 0.5 + 1.4) * 1.5) / (6.2 * (1 - yn * 0.75)));
      const n = (tileNoise(x, y, 8, seed) - 0.5) * 0.22;
      const intensity = Math.max(t1, t2, t3) + (1 - yn) * 0.35 + n;

      if (intensity > 0.52 && y >= (isCampfire ? 4 : 2)) {
        let col: RGB;
        if (intensity > 1.05) col = core;
        else if (intensity > 0.85) col = gold;
        else if (intensity > 0.66) col = mid;
        else col = outer;
        surf.setRgb(x, y, col, 255);
      }
    }
  }
}

function paintMagmaBlock(surf: PixelSurface): void {
  const rockDark = hexRgb(0x281414);
  const rockMid = hexRgb(0x471d1a);
  const emberRed = hexRgb(0xb82c10);
  const emberOrange = hexRgb(0xf57418);
  const emberGold = hexRgb(0xffcf40);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f1 = tileFbm(x, y, 4, 3, 13601);
      const crack = Math.abs(f1 - 0.5) * 2;
      let col: RGB;
      if (crack < 0.14) col = emberGold;
      else if (crack < 0.28) col = lerpRgb(emberOrange, emberGold, (0.28 - crack) / 0.14);
      else if (crack < 0.44) col = lerpRgb(emberRed, emberOrange, (0.44 - crack) / 0.16);
      else col = lerpRgb(rockDark, rockMid, tileNoise(x, y, 8, 13619));
      surf.setRgb(x, y, col);
    }
  }
}

function paintCactusSide(surf: PixelSurface): void {
  const valley = hexRgb(0x245424);
  const mid = hexRgb(0x3f8536);
  const ridge = hexRgb(0x61ab4c);
  const spine = hexRgb(0xebe6c8);
  const spineBase = hexRgb(0x1e381c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const rib = Math.sin((x / TILE_SIZE) * Math.PI * 8) * 0.5 + 0.5;
      const n = (tileNoise(x, y, 8, 13703) - 0.5) * 12;
      const col = rib < 0.4
        ? lerpRgb(valley, mid, rib / 0.4)
        : lerpRgb(mid, ridge, (rib - 0.4) / 0.6);
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
  // Crisp pale desert needle tufts along vertical cactus ridges
  for (let ry = 4; ry < TILE_SIZE; ry += 7) {
    for (const rx of [2, 10, 18, 26]) {
      const sy = wrapMod(ry + (rx % 3), TILE_SIZE);
      surf.setWrap(rx, sy, spineBase);
      surf.setWrap(rx - 1, sy - 1, spine);
      surf.setWrap(rx + 1, sy - 1, spine);
    }
  }
}

function paintCactusTop(surf: PixelSurface): void {
  const dark = hexRgb(0x265826);
  const mid = hexRgb(0x468e3b);
  const lit = hexRgb(0x6eba54);
  const center = hexRgb(0x98cf74);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      const a = Math.atan2(dy, dx);
      const rib = Math.cos(a * 8) * 0.5 + 0.5;
      let col = r < 3 ? center : lerpRgb(dark, lit, rib * 0.75 + (1 - Math.min(1, r / 18)) * 0.25);
      if (Math.min(x, y, 31 - x, 31 - y) <= 1) col = dark;
      surf.setRgb(x, y, col);
    }
  }
}

function paintCobweb(surf: PixelSurface): void {
  surf.data.fill(0);
  const silkMid = hexRgb(0xdce2e8);
  const silkLit = hexRgb(0xf7fbff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      // 8 radial spoke strands
      const spoke = Math.abs(Math.sin(angle * 4)) * r;
      // Concentric scalloped silk rings
      const sag = Math.abs(Math.sin(angle * 4)) * 1.4;
      const ringD = (r + sag) % 5.5;
      const onRing = (ringD < 0.9 || ringD > 4.8) && r > 2.2 && r < 15.6;
      const onSpoke = spoke < 0.75;

      if (onSpoke || onRing) {
        const col = (x + y) % 3 === 0 ? silkLit : silkMid;
        surf.setRgb(x, y, col, 255);
      }
    }
  }
}

function paintStorageMetalBlock(
  surf: PixelSurface,
  dark: RGB,
  mid: RGB,
  lit: RGB,
  spec: RGB,
  style: 'iron' | 'gold' | 'diamond' | 'emerald' | 'lapis' | 'coal',
  seed: number,
): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const dx = Math.abs(x - 15.5);
      const dy = Math.abs(y - 15.5);
      const n = tileFbm(x, y, 8, 2, seed);
      let col: RGB;

      if (style === 'emerald') {
        // Stepped octagonal Art Deco emerald cut
        const oct = Math.max(dx, dy, (dx + dy) * 0.72);
        if (edge === 0) col = dark;
        else if (edge <= 2) col = x + y < 32 ? lit : dark;
        else if (Math.abs(oct - 9.5) < 1.0 || Math.abs(oct - 5.2) < 0.9) col = x + y < 32 ? spec : dark;
        else if (oct < 5.2) col = lerpRgb(lit, spec, 0.4 + n * 0.4);
        else col = lerpRgb(dark, mid, 0.45 + n * 0.45);
      } else if (style === 'lapis') {
        // Deep royal ultramarine flecked with fine golden pyrite
        col = edge === 0 ? dark : edge === 1 ? (x + y < 32 ? lit : dark) : lerpRgb(dark, mid, 0.35 + n * 0.65);
        const p = hash2i(x, y, seed + 17);
        if (p > 0.93) col = hexRgb(0xf0c954);
        else if (p > 0.82) col = lit;
      } else if (style === 'coal') {
        // Faceted matte anthracite blocks
        const f = tileFbm(x * 1.3, y * 1.3, 6, 3, seed);
        col = edge === 0 ? dark : f > 0.68 ? lit : lerpRgb(dark, mid, f);
        if (hash2i(x, y, seed + 23) > 0.92) col = spec;
      } else {
        // Forged Iron / Burnished Gold / Brilliant Diamond beveled plate with diagonal sheen
        const sheen = Math.max(0, 1 - Math.abs((x + y) - 24) / 9);
        if (edge === 0) col = dark;
        else if (edge === 1) col = x + y < 32 ? spec : dark;
        else if (edge === 2) col = x + y < 32 ? lit : mid;
        else if (edge === 3) col = dark;
        else {
          col = lerpRgb(mid, lit, sheen * 0.65 + n * 0.35);
          if (style === 'diamond' && Math.abs(dx - dy) < 1.2 && dx < 9) {
            col = lerpRgb(col, spec, 0.7);
          }
          if (sheen > 0.72 && (x + y) % 2 === 0) col = lerpRgb(col, spec, 0.45);
        }
      }
      surf.setRgb(x, y, col);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Wave 1 1.17 Caves, Deepslate, Lush Caves, Sponges & Ice (156..182)
// ---------------------------------------------------------------------------

function paintRawOreBlock(
  surf: PixelSurface,
  crevice: RGB,
  dark: RGB,
  mid: RGB,
  lit: RGB,
  accent: RGB | null,
  seed: number,
): void {
  const nuggets: ReadonlyArray<readonly [number, number, number]> = [
    [5, 5, 5], [16, 4, 5], [27, 6, 5],
    [10, 14, 5], [22, 13, 5], [2, 16, 4],
    [6, 24, 5], [17, 23, 5], [27, 25, 5],
    [13, 30, 4], [24, 31, 4], [30, 17, 4],
  ];

  // Fill deep crevice background
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      surf.setRgb(x, y, crevice);
    }
  }

  for (let i = 0; i < nuggets.length; i++) {
    const [nx, ny, r] = nuggets[i];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx * 0.92, dy * 1.05) + (hash2i(nx + dx, ny + dy, seed + i * 13) - 0.5) * 1.1;
        if (d <= r - 0.3) {
          let col: RGB;
          if (accent && i % 3 === 1 && dx > 0 && dy >= 0) col = accent;
          else if (dx + dy < -1.5) col = lit;
          else if (dx + dy < 2) col = mid;
          else col = dark;
          surf.setWrap(nx + dx, ny + dy, col);
        }
      }
    }
  }
}

function paintTuff(surf: PixelSurface): void {
  const dark = hexRgb(0x4a4d46);
  const mid = hexRgb(0x666a60);
  const lit = hexRgb(0x82877c);
  const ash = hexRgb(0x989c92);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const strata = tileFbm(x * 0.7, y * 1.4, 4, 3, 15901);
      const grain = tileFbm(x, y, 8, 2, 15919);
      const t = strata * 0.65 + grain * 0.35;
      let col = t < 0.45 ? lerpRgb(dark, mid, t / 0.45) : lerpRgb(mid, lit, (t - 0.45) / 0.55);
      const speck = hash2i(x, y, 15923);
      if (speck > 0.9) col = ash;
      else if (speck < 0.1) col = dark;
      surf.setRgb(x, y, col);
    }
  }
}

function paintCobbledDeepslate(surf: PixelSurface): void {
  const mortar = hexRgb(0x161822);
  const stones: readonly RGB[] = [
    hexRgb(0x2d3242),
    hexRgb(0x3a4054),
    hexRgb(0x252938),
    hexRgb(0x454d63),
    hexRgb(0x33384a),
  ];
  const seeds: ReadonlyArray<readonly [number, number, number]> = [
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
      let bestDy = 0;
      for (let i = 0; i < seeds.length; i++) {
        const [sx, sy, cid] = seeds[i];
        let dx = x - sx;
        let dy = y - sy;
        if (dx > 16) dx -= 32;
        if (dx < -16) dx += 32;
        if (dy > 16) dy -= 32;
        if (dy < -16) dy += 32;
        const d = Math.hypot(dx * 0.9, dy * 1.1);
        if (d < bestD) {
          secondD = bestD;
          bestD = d;
          bestId = cid;
          bestDy = dy;
        } else if (d < secondD) {
          secondD = d;
        }
      }
      if (secondD - bestD < 1.1) {
        surf.setRgb(x, y, mortar);
      } else {
        const n = (tileFbm(x, y, 8, 2, 16001) - 0.5) * 14;
        const base = stones[bestId];
        const bevel = bestDy < 0 ? 10 : -8;
        surf.set(x, y, base[0] + n + bevel, base[1] + n + bevel, base[2] + n + bevel * 1.1);
      }
    }
  }
}

function paintPolishedDeepslate(surf: PixelSurface): void {
  const dark = hexRgb(0x1c202e);
  const mid = hexRgb(0x343a4d);
  const lit = hexRgb(0x525b75);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 16103) - 0.5) * 10;
      let col: RGB;
      if (edge === 0) col = dark;
      else if (edge === 1) col = x + y < 32 ? lit : dark;
      else if (edge === 2) col = lerpRgb(mid, lit, 0.3);
      else col = [mid[0] + n, mid[1] + n, mid[2] + n * 1.15];
      surf.setRgb(x, y, col);
    }
  }
}

function paintDeepslateMasonry(surf: PixelSurface, isTiles: boolean): void {
  const mortar = hexRgb(0x161822);
  const dark = hexRgb(0x282d3d);
  const mid = hexRgb(0x383f54);
  const lit = hexRgb(0x525b75);
  const courseH = isTiles ? 4 : 8;
  const brickW = isTiles ? 8 : 16;

  for (let y = 0; y < TILE_SIZE; y++) {
    const row = Math.floor(y / courseH);
    const ly = y % courseH;
    const off = (row % 2) * (brickW >> 1);
    for (let x = 0; x < TILE_SIZE; x++) {
      const sx = wrapMod(x + off, TILE_SIZE);
      const lx = sx % brickW;
      if (ly === 0 || lx === 0) {
        surf.setRgb(x, y, mortar);
      } else {
        const n = (hash2i(x, y, isTiles ? 16301 : 16201) - 0.5) * 12;
        const tone = (row * 3 + Math.floor(sx / brickW) * 5) % 3;
        let col = tone === 0 ? dark : tone === 1 ? mid : lerpRgb(mid, lit, 0.35);
        if (ly === 1 || lx === 1) col = lerpRgb(col, lit, 0.55);
        else if (ly === courseH - 1 || lx === brickW - 1) col = lerpRgb(col, mortar, 0.45);
        surf.set(x, y, col[0] + n, col[1] + n, col[2] + n * 1.15);
      }
    }
  }
}

function paintTintedGlass(surf: PixelSurface): void {
  const frameDark = hexRgb(0x22172b);
  const frameLit = hexRgb(0x543c6b);
  const pane = hexRgb(0x1a1324);
  const glint = hexRgb(0x9a7eb8);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) surf.setRgb(x, y, frameDark, 238);
      else if (edge === 1) surf.setRgb(x, y, frameLit, 224);
      else surf.setRgb(x, y, pane, 168);
    }
  }
  const glints: ReadonlyArray<readonly [number, number]> = [
    [6, 10], [7, 9], [8, 8], [9, 7], [10, 6],
    [20, 25], [21, 24], [22, 23], [23, 22],
  ];
  for (const [gx, gy] of glints) {
    surf.setRgb(gx, gy, glint, 220);
  }
}

function paintMossBlock(surf: PixelSurface): void {
  const deep = hexRgb(0x2f5e24);
  const mid = hexRgb(0x4d8832);
  const bright = hexRgb(0x70ad42);
  const bud = hexRgb(0xa4d658);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 6, 3, 16501);
      let col = f < 0.45 ? lerpRgb(deep, mid, f / 0.45) : lerpRgb(mid, bright, (f - 0.45) / 0.55);
      const s = hash2i(x, y, 16519);
      if (s > 0.88) col = bud;
      else if (s < 0.12) col = deep;
      surf.setRgb(x, y, col);
    }
  }
}

function paintAzaleaFace(surf: PixelSurface, isTop: boolean, flowering: boolean): void {
  const deep = hexRgb(0x285422);
  const mid = hexRgb(0x478234);
  const bright = hexRgb(0x6ba844);
  const tip = hexRgb(0x8ec95a);
  const stem = hexRgb(0x5e3c22);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 8, 2, (isTop ? 16601 : 16701) + (flowering ? 200 : 0));
      let col: RGB;
      if (!isTop && y >= 25 && (x < 12 || x > 19)) {
        col = lerpRgb(deep, mid, n);
      } else if (!isTop && y >= 26) {
        col = stem;
      } else {
        col = n < 0.4 ? lerpRgb(deep, mid, n / 0.4) : lerpRgb(mid, bright, (n - 0.4) / 0.6);
        if (hash2i(x, y, 16619) > 0.85) col = tip;
      }
      surf.setRgb(x, y, col);
    }
  }

  if (flowering) {
    const blossoms: ReadonlyArray<readonly [number, number]> = isTop
      ? [[6, 7], [22, 6], [15, 16], [7, 24], [25, 22]]
      : [[6, 6], [23, 8], [14, 15], [8, 20], [24, 19]];
    const pDeep = hexRgb(0xb83088);
    const pLit = hexRgb(0xf272c4);
    const pCore = hexRgb(0xffe670);
    for (const [bx, by] of blossoms) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const c = dx === 0 && dy === 0 ? pCore : (dx === 0 || dy === 0) ? pLit : pDeep;
          surf.setWrap(bx + dx, by + dy, c);
        }
      }
    }
  }
}

function paintBigDripleafTop(surf: PixelSurface): void {
  const dark = hexRgb(0x2a662b);
  const mid = hexRgb(0x4d993e);
  const lit = hexRgb(0x74c254);
  const vein = hexRgb(0xa4e06e);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = tileNoise(x, y, 8, 17203);
      const isMidrib = Math.abs(x - 15.5) <= 1.2 && y >= 3 && y <= 28;
      const isVein = Math.abs(Math.abs(x - 15.5) - ((y + 2) % 8)) < 0.9 && y >= 4 && y <= 27;
      let col: RGB;
      if (edge <= 1) col = dark;
      else if (isMidrib) col = vein;
      else if (isVein) col = lit;
      else col = lerpRgb(mid, lit, n * 0.55);
      surf.setRgb(x, y, col);
    }
  }
}

function paintBigDripleafStem(surf: PixelSurface): void {
  const dark = hexRgb(0x2c5e28);
  const mid = hexRgb(0x4b873b);
  const lit = hexRgb(0x73b354);
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const c = Math.abs(x - 15.5) / 15.5;
      const col = c < 0.35 ? lit : c < 0.7 ? mid : dark;
      surf.setRgb(x, y, col);
    }
  }
}

function paintSmallDripleaf(surf: PixelSurface): void {
  surf.data.fill(0);
  const stem = hexRgb(0x3a7332);
  const leafDark = hexRgb(0x2d692c);
  const leafMid = hexRgb(0x52a141);
  const leafLit = hexRgb(0x88d462);

  // Twin slender stems
  fillRect(surf, 14, 15, 2, 17, stem, 255);
  fillRect(surf, 17, 19, 2, 13, stem, 255);

  // Left & right cute broad dripleaf pads
  const drawLeaf = (cx: number, cy: number, rx: number, ry: number) => {
    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        const d = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
        if (d <= 1) {
          const col = dy < 0 ? leafLit : d > 0.72 ? leafDark : leafMid;
          surf.setRgb(cx + dx, cy + dy, col, 255);
        }
      }
    }
  };
  drawLeaf(11, 13, 6, 4);
  drawLeaf(21, 17, 6, 4);
}

function paintSporeBlossom(surf: PixelSurface): void {
  surf.data.fill(0);
  const calyx = hexRgb(0x3f8034);
  const calyxLit = hexRgb(0x6ab34e);
  const petalDark = hexRgb(0xb8487a);
  const petalMid = hexRgb(0xe878aa);
  const petalLit = hexRgb(0xffb4d4);
  const pollen = hexRgb(0xd4f056);

  // Ceiling calyx base (top)
  fillRect(surf, 10, 0, 12, 4, calyx, 255);
  fillRect(surf, 12, 1, 8, 2, calyxLit, 255);

  // Splayed open dusty-rose petals hanging downward
  for (let y = 4; y <= 23; y++) {
    for (let x = 3; x <= 28; x++) {
      const dx = x - 15.5;
      const dy = y - 10;
      const d = Math.hypot(dx / 12.5, dy / 11);
      const lobe = Math.cos(Math.atan2(dy, dx) * 5) * 0.16;
      if (d <= 0.92 + lobe && y >= 4) {
        let col: RGB;
        if (Math.hypot(dx, dy - 1) < 3.4) col = pollen;
        else if (d > 0.72) col = petalDark;
        else if (dy < 0) col = petalLit;
        else col = petalMid;
        surf.setRgb(x, y, col, 255);
      }
    }
  }
  // Tiny floating spore dots beneath blossom
  surf.setRgb(10, 26, pollen, 255);
  surf.setRgb(21, 28, pollen, 255);
  surf.setRgb(15, 29, hexRgb(0xf4ff9c), 255);
}

function paintGlowLichen(surf: PixelSurface): void {
  surf.data.fill(0);
  const sageDark = hexRgb(0x4c6e60);
  const sageMid = hexRgb(0x7ca692);
  const glowMid = hexRgb(0x8de0c4);
  const glowBright = hexRgb(0xd6fff0);

  for (let y = 1; y < TILE_SIZE - 1; y++) {
    for (let x = 1; x < TILE_SIZE - 1; x++) {
      const f = tileFbm(x, y, 6, 3, 17603);
      const lace = Math.abs(f - 0.5);
      if (lace < 0.085) {
        const edge = lace > 0.06;
        const g = hash2i(x, y, 17617);
        const col = g > 0.75 ? glowBright : g > 0.45 ? glowMid : edge ? sageDark : sageMid;
        surf.setRgb(x, y, col, 255);
      }
    }
  }
}

function paintRootedDirt(surf: PixelSurface, dirtBase: PixelSurface): void {
  surf.fillFrom(dirtBase);
  const rootDark = hexRgb(0x523620);
  const rootMid = hexRgb(0x9c6e44);
  const rootLit = hexRgb(0xc79868);

  // Intertwining woody root veins meandering across soil
  for (let i = 0; i < 6; i++) {
    let rx = (i * 5 + 3) % TILE_SIZE;
    for (let y = 0; y < TILE_SIZE; y++) {
      const drift = Math.sin((y / TILE_SIZE) * Math.PI * 4 + i * 1.4) * 2.4;
      const wx = wrapMod(Math.round(rx + drift), TILE_SIZE);
      surf.setWrap(wx, y, rootMid);
      surf.setWrap(wx + 1, y, y % 2 === 0 ? rootLit : rootDark);
    }
  }
}

function paintHangingRoots(surf: PixelSurface): void {
  surf.data.fill(0);
  const dark = hexRgb(0x5c3c22);
  const mid = hexRgb(0x8f623c);
  const lit = hexRgb(0xba8858);

  const strands: ReadonlyArray<readonly [number, number, number]> = [
    [6, 22, 0.3], [11, 28, -0.2], [16, 25, 0.4], [21, 29, -0.35], [26, 20, 0.25],
  ];
  for (const [sx, len, sway] of strands) {
    for (let y = 0; y < len; y++) {
      const x = Math.round(sx + Math.sin(y * 0.42 + sway * 5) * 1.8);
      const col = y % 3 === 0 ? lit : y % 3 === 1 ? mid : dark;
      surf.setRgb(x, y, col, 255);
      if (y < len * 0.55) surf.setRgb(x + 1, y, dark, 255);
    }
  }
}

function paintSponge(surf: PixelSurface, wet: boolean): void {
  const poreDeep = wet ? hexRgb(0x465224) : hexRgb(0x7c6318);
  const poreEdge = wet ? hexRgb(0x587a5e) : hexRgb(0xa68622);
  const bodyMid = wet ? hexRgb(0x9a9c32) : hexRgb(0xd9be3c);
  const bodyLit = wet ? hexRgb(0xb8bd4c) : hexRgb(0xf5e066);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 8, 2, wet ? 18001 : 17901);
      const col = lerpRgb(bodyMid, bodyLit, n);
      surf.setRgb(x, y, col);
    }
  }

  const pores: ReadonlyArray<readonly [number, number, number]> = [
    [5, 6, 3], [15, 4, 2], [25, 7, 3],
    [10, 15, 3], [21, 14, 2], [30, 18, 2],
    [4, 24, 2], [15, 25, 3], [26, 26, 3],
  ];
  for (const [px, py, r] of pores) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy);
        if (d <= r - 0.5) surf.setWrap(px + dx, py + dy, poreDeep);
        else if (d <= r + 0.2) surf.setWrap(px + dx, py + dy, poreEdge);
      }
    }
  }
}

function paintIce(surf: PixelSurface, packed: boolean): void {
  const deep = packed ? hexRgb(0x6da4db) : hexRgb(0x7ec2f2);
  const mid = packed ? hexRgb(0x8ec2f0) : hexRgb(0xa4dafc);
  const frost = hexRgb(0xe8f8ff);
  const alpha = packed ? 255 : 182;

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 4, 3, packed ? 18203 : 18103);
      const crack = Math.abs(Math.sin(((x + y * 1.5 + f * 6) / TILE_SIZE) * Math.PI * 4));
      let col = lerpRgb(deep, mid, f);
      if (crack < 0.08) col = frost;
      else if (Math.min(x, y, 31 - x, 31 - y) <= 1) col = lerpRgb(col, frost, 0.35);
      surf.setRgb(x, y, col, packed ? 255 : crack < 0.08 ? 225 : alpha);
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Wave 1 Wood, Building, Wool, Shapes, Nature & Farming (186..240)
// ---------------------------------------------------------------------------

function paintLogTopVariant(
  surf: PixelSurface,
  barkDark: RGB,
  barkLit: RGB,
  heartDark: RGB,
  heartMid: RGB,
  heartLit: RGB,
  seed: number,
): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy) + Math.sin(Math.atan2(dy, dx) * 3) * 0.6;
      if (edge < 3) {
        const bt = tileNoise(x, y, 8, seed);
        surf.setRgb(x, y, lerpRgb(barkDark, barkLit, bt));
      } else {
        const ring = Math.sin(r * 1.45) * 0.5 + 0.5;
        const col = ring < 0.45
          ? lerpRgb(heartDark, heartMid, ring / 0.45)
          : lerpRgb(heartMid, heartLit, (ring - 0.45) / 0.55);
        const micro = (hash2i(x, y, seed + 7) - 0.5) * 8;
        surf.set(x, y, col[0] + micro, col[1] + micro, col[2] + micro);
      }
    }
  }
}

function paintBirchLogSide(surf: PixelSurface): void {
  const paperDark = hexRgb(0xc8c4b8);
  const paperMid = hexRgb(0xe8e5dc);
  const paperLit = hexRgb(0xf7f5ef);
  const knot = hexRgb(0x2c2b29);
  const knotEdge = hexRgb(0x78746a);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y * 0.6, 8, 2, 18701);
      const col = n < 0.45 ? lerpRgb(paperDark, paperMid, n / 0.45) : lerpRgb(paperMid, paperLit, (n - 0.45) / 0.55);
      surf.setRgb(x, y, col);
    }
  }
  // Iconic horizontal charcoal lenticel bark markings
  const marks: ReadonlyArray<readonly [number, number, number]> = [
    [3, 4, 7], [18, 2, 6], [24, 9, 6], [8, 12, 8],
    [1, 18, 5], [16, 17, 9], [6, 24, 7], [21, 26, 8], [13, 29, 6],
  ];
  for (const [mx, my, len] of marks) {
    for (let dx = 0; dx < len; dx++) {
      surf.setWrap(mx + dx, my, dx === 0 || dx === len - 1 ? knotEdge : knot);
      if (dx > 1 && dx < len - 2) surf.setWrap(mx + dx, my + 1, knotEdge);
    }
  }
}

function paintSpruceLogSide(surf: PixelSurface): void {
  const groove = hexRgb(0x1f140d);
  const dark = hexRgb(0x342216);
  const mid = hexRgb(0x4a3120);
  const lit = hexRgb(0x63442d);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const sway = Math.sin((y / TILE_SIZE) * Math.PI * 4 + x * 0.45) * 1.0;
      const ridge = Math.sin(((x + sway) / TILE_SIZE) * Math.PI * 10);
      const fiber = tileFbm(x * 2, y * 0.5, 8, 2, 19103);
      let col: RGB;
      if (ridge < -0.5) col = lerpRgb(groove, dark, (ridge + 1) / 0.5);
      else if (ridge > 0.5) col = lerpRgb(mid, lit, (ridge - 0.5) / 0.5 * 0.7 + fiber * 0.3);
      else col = lerpRgb(dark, mid, (ridge + 0.5));
      surf.setRgb(x, y, col);
    }
  }
}

function paintStoneBricks(surf: PixelSurface): void {
  const mortar = hexRgb(0x484e57);
  const bA = hexRgb(0x7c838d);
  const bB = hexRgb(0x888f99);
  const bLit = hexRgb(0xa4abb5);

  for (let y = 0; y < TILE_SIZE; y++) {
    const row = Math.floor(y / 16);
    const ly = y % 16;
    const off = (row % 2) * 8;
    for (let x = 0; x < TILE_SIZE; x++) {
      const sx = wrapMod(x + off, TILE_SIZE);
      const lx = sx % 16;
      const n = (tileFbm(x, y, 8, 2, 19403) - 0.5) * 16;
      if (ly === 0 || lx === 0) {
        surf.setRgb(x, y, mortar);
      } else {
        let col = (row + Math.floor(sx / 16)) % 2 === 0 ? bA : bB;
        if (ly === 1 || lx === 1) col = lerpRgb(col, bLit, 0.55);
        else if (ly === 15 || lx === 15) col = lerpRgb(col, mortar, 0.45);
        surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
      }
    }
  }
}

function paintSmoothStone(surf: PixelSurface): void {
  const border = hexRgb(0x6c737d);
  const mid = hexRgb(0x9ca3ad);
  const lit = hexRgb(0xbec5cf);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, 19501) - 0.5) * 10;
      let col: RGB;
      if (edge === 0) col = border;
      else if (edge === 1) col = x + y < 32 ? lit : border;
      else col = [mid[0] + n, mid[1] + n, mid[2] + n];
      surf.setRgb(x, y, col);
    }
  }
}

function paintSandstone(surf: PixelSurface, isTop: boolean): void {
  const dark = hexRgb(0xb8a06e);
  const mid = hexRgb(0xd9c392);
  const lit = hexRgb(0xefe0b8);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x, y, 8, 2, isTop ? 19601 : 19701);
      let col = lerpRgb(dark, lit, 0.35 + n * 0.65);
      if (!isTop) {
        // Architectural upper carved frieze band + horizontal sedimentary strata
        if (y === 0 || y === 7) col = dark;
        else if (y === 1 || y === 8) col = lit;
        else if (y < 7) col = (x % 8 === 0) ? dark : lerpRgb(mid, lit, 0.45);
        else if (y % 6 === 0) col = lerpRgb(col, dark, 0.35);
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintSpeckledRock(
  surf: PixelSurface,
  dark: RGB,
  mid: RGB,
  lit: RGB,
  fleckA: RGB,
  fleckB: RGB,
  seed: number,
): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 6, 3, seed);
      let col = f < 0.48 ? lerpRgb(dark, mid, f / 0.48) : lerpRgb(mid, lit, (f - 0.48) / 0.52);
      const s = hash2i(x, y, seed + 17);
      if (s > 0.87) col = fleckA;
      else if (s < 0.13) col = fleckB;
      surf.setRgb(x, y, col);
    }
  }
}

function paintSoulSand(surf: PixelSurface): void {
  const abyss = hexRgb(0x281c16);
  const dark = hexRgb(0x453226);
  const mid = hexRgb(0x5e4637);
  const lit = hexRgb(0x785b48);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 6, 3, 20401);
      surf.setRgb(x, y, lerpRgb(dark, lit, f * 0.85));
    }
  }
  // Eerie subtle sunken soul faces in relief
  const faces: ReadonlyArray<readonly [number, number]> = [[7, 8], [22, 10], [14, 22]];
  for (const [fx, fy] of faces) {
    surf.setWrap(fx - 2, fy - 1, abyss);
    surf.setWrap(fx + 2, fy - 1, abyss);
    fillRect(surf, fx - 1, fy + 1, 3, 3, abyss);
    surf.setWrap(fx, fy - 2, mid);
  }
}

function paintGlowstone(surf: PixelSurface): void {
  const vein = hexRgb(0x7c521c);
  const amber = hexRgb(0xc98b2c);
  const gold = hexRgb(0xf7cc54);
  const core = hexRgb(0xfffbe0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 6, 3, 20501);
      const c = tileNoise(x, y, 12, 20519);
      const t = f * 0.6 + c * 0.4;
      let col: RGB;
      if (t < 0.25) col = vein;
      else if (t < 0.5) col = lerpRgb(amber, gold, (t - 0.25) / 0.25);
      else col = lerpRgb(gold, core, (t - 0.5) / 0.5);
      surf.setRgb(x, y, col);
    }
  }
}

function paintQuartzBlock(surf: PixelSurface): void {
  const shade = hexRgb(0xd8d1c5);
  const mid = hexRgb(0xeeeae0);
  const lit = hexRgb(0xfaf8f2);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const vein = Math.sin(((x + y * 1.5 + tileFbm(x, y, 4, 2, 20601) * 4) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      let col = lerpRgb(mid, lit, vein);
      if (edge === 0) col = shade;
      else if (edge === 1) col = x + y < 32 ? lit : shade;
      surf.setRgb(x, y, col);
    }
  }
}

function paintWool(surf: PixelSurface, dark: RGB, mid: RGB, lit: RGB, seed: number): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      // Chunky woven textile yarn pattern
      const cell = ((x >> 1) + (y >> 1)) % 2;
      const thread = cell === 0 ? (x % 2 === 0 ? 0.8 : 0.35) : (y % 2 === 0 ? 0.85 : 0.3);
      const fuzz = (tileNoise(x, y, 8, seed) - 0.5) * 0.28;
      const t = Math.max(0, Math.min(1, thread + fuzz));
      const col = t < 0.5 ? lerpRgb(dark, mid, t * 2) : lerpRgb(mid, lit, (t - 0.5) * 2);
      surf.setRgb(x, y, col);
    }
  }
}

function paintIronBars(surf: PixelSurface): void {
  surf.data.fill(0);
  const dark = hexRgb(0x282d36);
  const mid = hexRgb(0x525a68);
  const lit = hexRgb(0x8892a3);

  // Vertical wrought-iron picket bars + horizontal crossbars
  for (let y = 0; y < TILE_SIZE; y++) {
    for (const bx of [5, 14, 23]) {
      surf.setRgb(bx, y, dark, 255);
      surf.setRgb(bx + 1, y, lit, 255);
      surf.setRgb(bx + 2, y, mid, 255);
      surf.setRgb(bx + 3, y, dark, 255);
    }
  }
  for (const ry of [6, 22]) {
    for (let x = 0; x < TILE_SIZE; x++) {
      surf.setRgb(x, ry, dark, 255);
      surf.setRgb(x, ry + 1, lit, 255);
      surf.setRgb(x, ry + 2, mid, 255);
      surf.setRgb(x, ry + 3, dark, 255);
    }
  }
}

function paintLadder(surf: PixelSurface): void {
  surf.data.fill(0);
  const dark = hexRgb(0x56361a);
  const mid = hexRgb(0x9c6b39);
  const lit = hexRgb(0xc79256);

  // Two vertical side rails
  for (let y = 0; y < TILE_SIZE; y++) {
    for (const rx of [4, 24]) {
      surf.setRgb(rx, y, dark, 255);
      surf.setRgb(rx + 1, y, lit, 255);
      surf.setRgb(rx + 2, y, mid, 255);
      surf.setRgb(rx + 3, y, dark, 255);
    }
  }
  // Four beveled wooden rungs
  for (const ry of [3, 11, 19, 27]) {
    for (let x = 2; x <= 29; x++) {
      surf.setRgb(x, ry, lit, 255);
      surf.setRgb(x, ry + 1, mid, 255);
      surf.setRgb(x, ry + 2, dark, 255);
    }
  }
}

function paintLantern(surf: PixelSurface, soul: boolean): void {
  const ironDark = hexRgb(0x1f242c);
  const ironMid = hexRgb(0x3c4452);
  const ironLit = hexRgb(0x636e82);
  const glowEdge = soul ? hexRgb(0x148c9e) : hexRgb(0xd9781c);
  const glowMid = soul ? hexRgb(0x38e0f0) : hexRgb(0xffc942);
  const glowCore = soul ? hexRgb(0xd4ffff) : hexRgb(0xfffbe0);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const isBar = edge <= 2 || y <= 4 || y >= 27 || x === 15 || x === 16;
      if (isBar) {
        surf.setRgb(x, y, edge === 0 ? ironDark : (x + y) % 3 === 0 ? ironLit : ironMid);
      } else {
        const d = Math.hypot((x - 15.5) / 12, (y - 15.5) / 10);
        const col = d < 0.45 ? glowCore : d < 0.78 ? glowMid : glowEdge;
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintSoulTorch(surf: PixelSurface): void {
  // Pixel-aligned identically to GreedyMesher torch UV slices:
  // Cap: y=0..11; Iron collar: y=12..15; Charred oak shaft: y=16..31
  const core = hexRgb(0xe8ffff);
  const mid = hexRgb(0x3ae6f2);
  const outer = hexRgb(0x128fa6);
  const ironLit = hexRgb(0x8894a6);
  const ironMid = hexRgb(0x4c5463);
  const ironDark = hexRgb(0x282d36);
  const woodDark = hexRgb(0x3a2618);
  const woodMid = hexRgb(0x5e3e26);
  const woodLit = hexRgb(0x7c5436);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const cd = Math.abs(x - 15.5) / 15.5;
      if (y <= 11) {
        const prox = 1 - Math.min(1, Math.hypot((x - 15.5) / 8.5, (y - 7.5) / 5.5));
        const flicker = (hash2i(x, y, 21701) - 0.5) * 0.14;
        const t = Math.max(0, Math.min(1, prox + flicker));
        const col = t > 0.5 ? lerpRgb(mid, core, (t - 0.5) / 0.5) : lerpRgb(outer, mid, t / 0.5);
        surf.setRgb(x, y, col);
      } else if (y <= 15) {
        surf.setRgb(x, y, y === 12 ? ironLit : y === 15 ? ironDark : ironMid);
      } else {
        const g = tileNoise(x * 2, y, 8, 21713);
        let col = lerpRgb(woodDark, woodMid, (1 - cd * 0.5) * 0.7 + g * 0.3);
        if (centerDistBand(cd)) col = lerpRgb(col, woodLit, 0.42);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function centerDistBand(cd: number): boolean {
  return cd < 0.24;
}

function paintCampfireLog(surf: PixelSurface): void {
  const charDark = hexRgb(0x241913);
  const barkMid = hexRgb(0x523622);
  const barkLit = hexRgb(0x755034);
  const ember = hexRgb(0xf56e18);
  const emberLit = hexRgb(0xffcf40);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = tileFbm(x * 2, y * 0.6, 8, 2, 21803);
      let col = lerpRgb(charDark, barkLit, n);
      if (x >= 10 && x <= 21 && y >= 10 && y <= 21 && hash2i(x, y, 21817) > 0.78) {
        col = hash2i(x, y, 21821) > 0.5 ? emberLit : ember;
      } else if (y === 0 || y === 31) {
        col = charDark;
      } else {
        col = lerpRgb(col, barkMid, 0.3);
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintFarmland(surf: PixelSurface, wet: boolean): void {
  const trough = wet ? hexRgb(0x26160c) : hexRgb(0x593a24);
  const mid = wet ? hexRgb(0x3c2415) : hexRgb(0x7c5436);
  const ridge = wet ? hexRgb(0x4f321e) : hexRgb(0x986b47);

  for (let y = 0; y < TILE_SIZE; y++) {
    const furrow = y % 8;
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (tileFbm(x, y, 8, 2, wet ? 22103 : 22003) - 0.5) * 14;
      let col: RGB;
      if (furrow === 0 || furrow === 7) col = trough;
      else if (furrow === 3 || furrow === 4) col = ridge;
      else col = mid;
      surf.set(x, y, col[0] + n, col[1] + n * 0.85, col[2] + n * 0.72);
    }
  }
}

function paintWheatStage(surf: PixelSurface, stage: 0 | 1 | 2 | 3): void {
  surf.data.fill(0);
  const topY = [22, 14, 7, 2][stage];
  const stalkDark = stage === 3 ? hexRgb(0x9c7b26) : hexRgb(0x2e6b2a);
  const stalkMid = stage === 3 ? hexRgb(0xd4ad3c) : stage === 2 ? hexRgb(0x6da638) : hexRgb(0x4e9938);
  const headLit = stage === 3 ? hexRgb(0xf7dc68) : stage === 2 ? hexRgb(0xa8cf4c) : hexRgb(0x7ec954);

  const stalks = [4, 9, 14, 19, 24, 28];
  for (let i = 0; i < stalks.length; i++) {
    const sx = stalks[i];
    const hTop = topY + (i % 3);
    for (let y = hTop; y < TILE_SIZE; y++) {
      const sway = Math.round(Math.sin((y - hTop) * 0.22 + i) * (stage >= 2 ? 1.1 : 0.4));
      const isHead = y < hTop + 4 + stage * 2;
      const col = isHead ? headLit : y % 3 === 0 ? stalkDark : stalkMid;
      surf.setRgb(sx + sway, y, col, 255);
      if (isHead && stage >= 2) {
        surf.setRgb(sx + sway + (i % 2 === 0 ? 1 : -1), y, stalkMid, 255);
      }
    }
  }
}

function paintSugarCane(surf: PixelSurface): void {
  surf.data.fill(0);
  const dark = hexRgb(0x438232);
  const mid = hexRgb(0x6db347);
  const lit = hexRgb(0x9ce066);
  const node = hexRgb(0xbef086);

  const stalks = [6, 15, 24];
  for (let i = 0; i < stalks.length; i++) {
    const sx = stalks[i];
    for (let y = 1; y < TILE_SIZE; y++) {
      const isNode = (y + i * 3) % 8 === 0;
      surf.setRgb(sx - 1, y, isNode ? node : dark, 255);
      surf.setRgb(sx, y, isNode ? node : lit, 255);
      surf.setRgb(sx + 1, y, isNode ? node : mid, 255);
      // Leaf shoots sprouting from bamboo joints
      if (isNode && y > 4 && y < 28) {
        const dir = i % 2 === 0 ? 1 : -1;
        surf.setRgb(sx + dir * 2, y - 1, mid, 255);
        surf.setRgb(sx + dir * 3, y - 2, lit, 255);
      }
    }
  }
}

function paintSapling(surf: PixelSurface, kind: 'oak' | 'birch' | 'spruce'): void {
  surf.data.fill(0);
  const trunk = kind === 'birch' ? hexRgb(0xe6e3da) : kind === 'spruce' ? hexRgb(0x3c2617) : hexRgb(0x6e4728);
  const trunkShade = kind === 'birch' ? hexRgb(0x3a3936) : hexRgb(0x2d1b0e);
  const leafDark = kind === 'spruce' ? hexRgb(0x1c4534) : kind === 'birch' ? hexRgb(0x4f8a3e) : hexRgb(0x2e6830);
  const leafMid = kind === 'spruce' ? hexRgb(0x2c634a) : kind === 'birch' ? hexRgb(0x76b852) : hexRgb(0x4b9440);
  const leafLit = kind === 'spruce' ? hexRgb(0x468a68) : kind === 'birch' ? hexRgb(0xa4db6e) : hexRgb(0x78c458);

  // Trunk
  for (let y = 18; y < TILE_SIZE; y++) {
    surf.setRgb(15, y, trunk, 255);
    surf.setRgb(16, y, (kind === 'birch' && y % 4 === 0) ? trunkShade : trunk, 255);
  }

  if (kind === 'spruce') {
    // Tiered conical pine boughs
    for (let y = 4; y <= 24; y++) {
      const tier = (y - 4) % 7;
      const halfW = Math.min(10, Math.floor((y - 4) * 0.42) + Math.floor(tier * 0.65) + 1);
      for (let x = 15 - halfW; x <= 16 + halfW; x++) {
        const col = y < 10 || x < 15 ? leafLit : tier >= 5 ? leafDark : leafMid;
        surf.setRgb(x, y, col, 255);
      }
    }
  } else {
    // Rounded leafy crown
    const blobs: ReadonlyArray<readonly [number, number, number]> = [
      [15, 11, 6], [11, 15, 5], [20, 15, 5], [16, 17, 5],
    ];
    for (const [cx, cy, r] of blobs) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.hypot(dx, dy) <= r - 0.15) {
            const col = dy < -1 ? leafLit : dy > 2 ? leafDark : leafMid;
            surf.setRgb(cx + dx, cy + dy, col, 255);
          }
        }
      }
    }
  }
}

function paintTallGrass(surf: PixelSurface): void {
  surf.data.fill(0);
  const dark = hexRgb(0x2f6830);
  const mid = hexRgb(0x4e9942);
  const lit = hexRgb(0x7ec958);

  const blades: ReadonlyArray<readonly [number, number, number]> = [
    [5, 11, -0.35], [9, 7, -0.2], [13, 5, -0.05], [16, 4, 0.1],
    [19, 6, 0.22], [23, 8, 0.35], [26, 13, 0.42], [11, 14, 0.18], [21, 15, -0.15],
  ];
  for (const [bx, topY, curve] of blades) {
    for (let y = topY; y < TILE_SIZE; y++) {
      const t = 1 - (y - topY) / (TILE_SIZE - topY);
      const x = Math.round(bx + t * t * curve * 10);
      const col = t > 0.65 ? lit : t > 0.3 ? mid : dark;
      surf.setRgb(x, y, col, 255);
      if (t < 0.55) surf.setRgb(x + 1, y, dark, 255);
    }
  }
}

function paintFlower(surf: PixelSurface, isPoppy: boolean): void {
  surf.data.fill(0);
  const stemDark = hexRgb(0x295e28);
  const stemLit = hexRgb(0x4e9c42);

  // Slender green stem + twin leaves
  for (let y = 14; y < TILE_SIZE; y++) {
    const sx = 15 + Math.round(Math.sin(y * 0.2) * 0.8);
    surf.setRgb(sx, y, stemLit, 255);
    surf.setRgb(sx + 1, y, stemDark, 255);
  }
  fillRect(surf, 11, 22, 4, 2, stemLit, 255);
  fillRect(surf, 10, 21, 3, 2, stemDark, 255);
  fillRect(surf, 17, 24, 4, 2, stemLit, 255);

  if (isPoppy) {
    const pDark = hexRgb(0x9c1618);
    const pMid = hexRgb(0xe32924);
    const pLit = hexRgb(0xff664d);
    const seedCenter = hexRgb(0x241816);
    for (let dy = -6; dy <= 5; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const d = Math.hypot(dx * 0.95, dy * 1.05);
        if (d <= 5.6) {
          let col = d < 2.1 ? seedCenter : dy < -1 ? pLit : d > 4.2 ? pDark : pMid;
          surf.setRgb(16 + dx, 11 + dy, col, 255);
        }
      }
    }
  } else {
    const yDark = hexRgb(0xc98c14);
    const yMid = hexRgb(0xf7cc2e);
    const yLit = hexRgb(0xfff48c);
    for (let dy = -6; dy <= 5; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const d = Math.hypot(dx, dy);
        const ray = Math.cos(Math.atan2(dy, dx) * 8) * 0.8;
        if (d <= 5.2 + ray) {
          const col = d < 2.2 ? yDark : dy < 0 ? yLit : yMid;
          surf.setRgb(16 + dx, 12 + dy, col, 255);
        }
      }
    }
  }
}

function paintHayBaleTop(surf: PixelSurface): void {
  const dark = hexRgb(0x947324);
  const mid = hexRgb(0xc79e38);
  const lit = hexRgb(0xe6c155);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const f = tileFbm(x, y, 8, 2, 23301);
      const stalk = (x % 3 === 0 || y % 3 === 0) ? 0.3 : 0.75;
      const t = f * 0.55 + stalk * 0.45;
      surf.setRgb(x, y, t < 0.45 ? lerpRgb(dark, mid, t / 0.45) : lerpRgb(mid, lit, (t - 0.45) / 0.55));
    }
  }
}

function paintHayBaleSide(surf: PixelSurface): void {
  const dark = hexRgb(0x997726);
  const mid = hexRgb(0xcfa73e);
  const lit = hexRgb(0xedcb62);
  const twineDark = hexRgb(0x7c1616);
  const twineLit = hexRgb(0xc92c24);

  for (let y = 0; y < TILE_SIZE; y++) {
    const isTwine = (y >= 6 && y <= 8) || (y >= 23 && y <= 25);
    for (let x = 0; x < TILE_SIZE; x++) {
      if (isTwine) {
        surf.setRgb(x, y, (y === 6 || y === 23) ? twineLit : twineDark);
      } else {
        const straw = Math.sin((x / TILE_SIZE) * Math.PI * 16 + tileNoise(x, y, 8, 23407) * 2) * 0.5 + 0.5;
        const col = straw < 0.45 ? lerpRgb(dark, mid, straw / 0.45) : lerpRgb(mid, lit, (straw - 0.45) / 0.55);
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintPumpkinSide(surf: PixelSurface): void {
  const crease = hexRgb(0x94430c);
  const mid = hexRgb(0xd46a18);
  const lit = hexRgb(0xf08c2b);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const rib = Math.sin((x / TILE_SIZE) * Math.PI * 8) * 0.5 + 0.5;
      const n = (tileNoise(x, y, 8, 23603) - 0.5) * 14;
      let col = rib < 0.35 ? lerpRgb(crease, mid, rib / 0.35) : lerpRgb(mid, lit, (rib - 0.35) / 0.65);
      if (y === 0 || y === 31) col = scaleRgb(col, 0.8);
      surf.set(x, y, col[0] + n, col[1] + n * 0.8, col[2] + n * 0.6);
    }
  }
}

function paintPumpkinTop(surf: PixelSurface): void {
  const crease = hexRgb(0x8c3e0a);
  const mid = hexRgb(0xd46b18);
  const lit = hexRgb(0xef8d2d);
  const stemDark = hexRgb(0x3a5222);
  const stemLit = hexRgb(0x638538);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      if (r < 3.6) {
        surf.setRgb(x, y, dx + dy < 0 ? stemLit : stemDark);
      } else {
        const rib = Math.cos(Math.atan2(dy, dx) * 8) * 0.5 + 0.5;
        surf.setRgb(x, y, rib < 0.35 ? lerpRgb(crease, mid, rib / 0.35) : lerpRgb(mid, lit, (rib - 0.35) / 0.65));
      }
    }
  }
}

function paintPumpkinFace(surf: PixelSurface, sideBase: PixelSurface, lit: boolean): void {
  surf.fillFrom(sideBase);
  const cutEdge = hexRgb(0x7c3608);
  const fillCol = lit ? hexRgb(0xffdf54) : hexRgb(0x281408);
  const fillCore = lit ? hexRgb(0xfffce0) : hexRgb(0x160a04);

  // Carved triangular eyes
  for (let row = 0; row < 6; row++) {
    const w = row + 1;
    for (let dx = -Math.floor(w / 2); dx <= Math.floor(w / 2); dx++) {
      surf.setRgb(9 + dx, 8 + row, row === 5 ? cutEdge : fillCol);
      surf.setRgb(22 + dx, 8 + row, row === 5 ? cutEdge : fillCol);
    }
  }
  surf.setRgb(9, 10, fillCore);
  surf.setRgb(22, 10, fillCore);

  // Triangular nose
  fillRect(surf, 15, 14, 2, 3, fillCol);

  // Toothed carved grin
  for (let x = 6; x <= 25; x++) {
    const isTopTooth = x === 10 || x === 11 || x === 20 || x === 21;
    const isBotTooth = x === 14 || x === 15 || x === 16 || x === 17;
    for (let y = 20; y <= 26; y++) {
      if (y === 20 && isTopTooth) continue;
      if (y === 26 && isBotTooth) continue;
      const isCore = y >= 22 && y <= 24 && x >= 9 && x <= 22;
      surf.setRgb(x, y, isCore ? fillCore : fillCol);
    }
  }
}

function paintMelonSide(surf: PixelSurface): void {
  const dark = hexRgb(0x2d5e22);
  const mid = hexRgb(0x5a9630);
  const stripe = hexRgb(0x8cc744);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const jitter = Math.sin(y * 0.7) * 1.1;
      const band = Math.sin(((x + jitter) / TILE_SIZE) * Math.PI * 8);
      const n = (tileNoise(x, y, 8, 24001) - 0.5) * 14;
      let col = band < -0.2 ? dark : band > 0.35 ? stripe : mid;
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n);
    }
  }
}

function paintMelonTop(surf: PixelSurface): void {
  const dark = hexRgb(0x326626);
  const mid = hexRgb(0x639e36);
  const lit = hexRgb(0x96cf4e);
  const stem = hexRgb(0x6e542c);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      if (r < 2.8) {
        surf.setRgb(x, y, stem);
      } else {
        const stripe = Math.cos(Math.atan2(dy, dx) * 8) * 0.5 + 0.5;
        surf.setRgb(x, y, stripe < 0.35 ? dark : stripe > 0.7 ? lit : mid);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main Entrypoint invoked by TextureAtlasBuilder.build()
// ---------------------------------------------------------------------------

/**
 * Paints all Wave 1 / Minecraft 1.17 procedural 32×32 textures (`TextureId 84..240`),
 * safely fills spare slots (`183..185`) with neutral stone fallback, and verifies every
 * layer in `0..TEXTURE_COUNT-1` is populated so GPU `DataArrayTexture` has zero blank layers.
 */
export function paintExtraBlockTextures(surfaces: PixelSurface[]): void {
  const stone = surfaces[TextureId.STONE];
  const deepslate = surfaces[TextureId.DEEPSLATE];
  const dirt = surfaces[TextureId.DIRT];
  const oakPlanks = surfaces[TextureId.OAK_PLANKS];
  const chestFront = surfaces[TextureId.CHEST_FRONT];
  const obsidian = surfaces[TextureId.OBSIDIAN];

  // --- Wave 1 Redstone Expansion (84..115) ---
  paintTntSide(surfaces[TextureId.TNT_SIDE]);
  paintTntTopBottom(surfaces[TextureId.TNT_TOP], true);
  paintTntTopBottom(surfaces[TextureId.TNT_BOTTOM], false);
  paintDispenserOrDropperFront(surfaces[TextureId.DISPENSER_FRONT], true);
  paintDispenserOrDropperFront(surfaces[TextureId.DROPPER_FRONT], false);
  paintDaylightTop(surfaces[TextureId.DAYLIGHT_TOP], false);
  paintDaylightTop(surfaces[TextureId.DAYLIGHT_INVERTED_TOP], true);
  paintDaylightSide(surfaces[TextureId.DAYLIGHT_SIDE]);
  paintTargetFace(surfaces[TextureId.TARGET_SIDE], false);
  paintTargetFace(surfaces[TextureId.TARGET_TOP], true);
  paintHoneyBlock(surfaces[TextureId.HONEY_BLOCK]);
  paintTrappedChestFront(surfaces[TextureId.TRAPPED_CHEST_FRONT], chestFront);
  paintOakTrapdoor(surfaces[TextureId.OAK_TRAPDOOR]);
  paintTripwireHook(surfaces[TextureId.TRIPWIRE_HOOK]);
  paintTripwire(surfaces[TextureId.TRIPWIRE]);
  paintLecternTop(surfaces[TextureId.LECTERN_TOP]);
  paintLecternSide(surfaces[TextureId.LECTERN_SIDE]);
  paintComposterSide(surfaces[TextureId.COMPOSTER_SIDE]);
  paintComposterInside(surfaces[TextureId.COMPOSTER_INSIDE]);
  paintBarrelTopBottom(surfaces[TextureId.BARREL_TOP], true);
  paintBarrelSide(surfaces[TextureId.BARREL_SIDE]);
  paintBarrelTopBottom(surfaces[TextureId.BARREL_BOTTOM], false);
  paintJukeboxTop(surfaces[TextureId.JUKEBOX_TOP]);
  paintRail(surfaces[TextureId.RAIL], 'normal');
  paintRail(surfaces[TextureId.POWERED_RAIL_OFF], 'powered_off');
  paintRail(surfaces[TextureId.POWERED_RAIL_ON], 'powered_on');
  paintRail(surfaces[TextureId.DETECTOR_RAIL], 'detector');
  paintRail(surfaces[TextureId.ACTIVATOR_RAIL], 'activator');
  paintCauldronSide(surfaces[TextureId.CAULDRON_SIDE]);
  paintCauldronTop(surfaces[TextureId.CAULDRON_TOP]);
  paintSculkSensorTop(surfaces[TextureId.SCULK_SENSOR_TOP]);
  paintSculkSensorSide(surfaces[TextureId.SCULK_SENSOR_SIDE]);

  // --- Wave 1 Workstations, Fluids, Hazards, Ores & Metal Storage (116..155) ---
  paintCraftingTableTop(surfaces[TextureId.CRAFTING_TABLE_TOP]);
  paintCraftingTableSide(surfaces[TextureId.CRAFTING_TABLE_FRONT], true, oakPlanks);
  paintCraftingTableSide(surfaces[TextureId.CRAFTING_TABLE_SIDE], false, oakPlanks);
  paintFurnaceFront(surfaces[TextureId.FURNACE_FRONT_OFF], false);
  paintFurnaceFront(surfaces[TextureId.FURNACE_FRONT_ON], true);
  paintFurnaceStoneBase(surfaces[TextureId.FURNACE_SIDE], 12101);
  paintFurnaceTop(surfaces[TextureId.FURNACE_TOP]);
  paintBlastFurnaceFront(surfaces[TextureId.BLAST_FURNACE_FRONT]);
  paintSmokerFront(surfaces[TextureId.SMOKER_FRONT]);
  paintRedBedTop(surfaces[TextureId.RED_BED_TOP]);
  paintRedBedHead(surfaces[TextureId.RED_BED_HEAD]);
  paintAnvil(surfaces[TextureId.ANVIL]);
  paintBrewingStand(surfaces[TextureId.BREWING_STAND]);
  paintStonecutterTop(surfaces[TextureId.STONECUTTER_TOP]);
  paintStonecutterSide(surfaces[TextureId.STONECUTTER_SIDE]);
  paintEnchantingTop(surfaces[TextureId.ENCHANTING_TOP]);
  paintEnchantingSide(surfaces[TextureId.ENCHANTING_SIDE], obsidian);
  paintBookshelf(surfaces[TextureId.BOOKSHELF], oakPlanks);
  paintLava(surfaces[TextureId.LAVA]);
  paintFire(surfaces[TextureId.FIRE], false);
  paintMagmaBlock(surfaces[TextureId.MAGMA_BLOCK]);
  paintCactusSide(surfaces[TextureId.CACTUS_SIDE]);
  paintCactusTop(surfaces[TextureId.CACTUS_TOP]);
  paintCobweb(surfaces[TextureId.COBWEB]);

  // 10 Missing Ores & Deepslate Ores (140..149)
  const oreVeinsA: ReadonlyArray<readonly [number, number, number]> = [
    [6, 7, 3], [19, 5, 3], [27, 13, 2],
    [13, 16, 3], [23, 21, 2], [7, 25, 3], [20, 27, 3],
  ];
  const oreVeinsB: ReadonlyArray<readonly [number, number, number]> = [
    [8, 6, 3], [22, 8, 2], [14, 14, 3],
    [27, 17, 3], [6, 20, 3], [18, 24, 3], [28, 27, 2],
  ];
  paintFacetedOre(surfaces[TextureId.GOLD_ORE], stone, oreVeinsA, hexRgb(0x9e6c10), hexRgb(0xebc034), hexRgb(0xfff5a6), 14001, false);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_GOLD_ORE], deepslate, oreVeinsB, hexRgb(0x94620e), hexRgb(0xe8ba2c), hexRgb(0xfff29c), 14101, true);
  paintFacetedOre(surfaces[TextureId.DIAMOND_ORE], stone, oreVeinsB, hexRgb(0x16808a), hexRgb(0x3ce0e0), hexRgb(0xc8ffff), 14201, false);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_DIAMOND_ORE], deepslate, oreVeinsA, hexRgb(0x147882), hexRgb(0x38dcdc), hexRgb(0xc8ffff), 14301, true);
  paintFacetedOre(surfaces[TextureId.LAPIS_ORE], stone, oreVeinsA, hexRgb(0x142c78), hexRgb(0x2858c8), hexRgb(0x78a8ff), 14401, false);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_LAPIS_ORE], deepslate, oreVeinsB, hexRgb(0x12266b), hexRgb(0x2652bf), hexRgb(0x72a2ff), 14501, true);
  paintFacetedOre(surfaces[TextureId.EMERALD_ORE], stone, oreVeinsB, hexRgb(0x0f6b2e), hexRgb(0x22c458), hexRgb(0xa8ffc2), 14601, false);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_EMERALD_ORE], deepslate, oreVeinsA, hexRgb(0x0d5e28), hexRgb(0x1eb852), hexRgb(0x9effbc), 14701, true);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_COAL_ORE], deepslate, oreVeinsA, hexRgb(0x12141a), hexRgb(0x262a34), hexRgb(0x4e5668), 14801, true);
  paintFacetedOre(surfaces[TextureId.DEEPSLATE_IRON_ORE], deepslate, oreVeinsB, hexRgb(0x885234), hexRgb(0xcc8b62), hexRgb(0xf2cea8), 14901, true);

  // 6 Storage Blocks (150..155)
  paintStorageMetalBlock(surfaces[TextureId.IRON_BLOCK], hexRgb(0x6d7582), hexRgb(0xc4cdd8), hexRgb(0xe2e8f0), hexRgb(0xffffff), 'iron', 15001);
  paintStorageMetalBlock(surfaces[TextureId.GOLD_BLOCK], hexRgb(0x96630c), hexRgb(0xe6b428), hexRgb(0xffdd58), hexRgb(0xfff9c4), 'gold', 15101);
  paintStorageMetalBlock(surfaces[TextureId.DIAMOND_BLOCK], hexRgb(0x147b85), hexRgb(0x3ad8d8), hexRgb(0x7ef5f5), hexRgb(0xe2ffff), 'diamond', 15201);
  paintStorageMetalBlock(surfaces[TextureId.EMERALD_BLOCK], hexRgb(0x0d692c), hexRgb(0x1fc456), hexRgb(0x5ee886), hexRgb(0xc8ffd8), 'emerald', 15301);
  paintStorageMetalBlock(surfaces[TextureId.LAPIS_BLOCK], hexRgb(0x132669), hexRgb(0x224cb5), hexRgb(0x4c7ee3), hexRgb(0x9cc0ff), 'lapis', 15401);
  paintStorageMetalBlock(surfaces[TextureId.COAL_BLOCK], hexRgb(0x101218), hexRgb(0x1e212b), hexRgb(0x343947), hexRgb(0x545b6e), 'coal', 15501);

  // --- Wave 1 1.17 Caves, Deepslate, Lush Caves, Sponges & Ice (156..182) ---
  paintRawOreBlock(surfaces[TextureId.RAW_IRON_BLOCK], hexRgb(0x4f3626), hexRgb(0x8f6246), hexRgb(0xc7926c), hexRgb(0xedd0b4), null, 15601);
  paintRawOreBlock(surfaces[TextureId.RAW_GOLD_BLOCK], hexRgb(0x5c3c0c), hexRgb(0xa87414), hexRgb(0xe8b82e), hexRgb(0xfff094), null, 15701);
  paintRawOreBlock(surfaces[TextureId.RAW_COPPER_BLOCK], hexRgb(0x4a2416), hexRgb(0x964526), hexRgb(0xd97344), hexRgb(0xfab88c), hexRgb(0x52ad9a), 15801);
  paintTuff(surfaces[TextureId.TUFF]);
  paintCobbledDeepslate(surfaces[TextureId.COBBLED_DEEPSLATE]);
  paintPolishedDeepslate(surfaces[TextureId.POLISHED_DEEPSLATE]);
  paintDeepslateMasonry(surfaces[TextureId.DEEPSLATE_BRICKS], false);
  paintDeepslateMasonry(surfaces[TextureId.DEEPSLATE_TILES], true);
  paintTintedGlass(surfaces[TextureId.TINTED_GLASS]);
  paintMossBlock(surfaces[TextureId.MOSS_BLOCK]);
  paintAzaleaFace(surfaces[TextureId.AZALEA_TOP], true, false);
  paintAzaleaFace(surfaces[TextureId.AZALEA_SIDE], false, false);
  paintAzaleaFace(surfaces[TextureId.FLOWERING_AZALEA_TOP], true, true);
  paintAzaleaFace(surfaces[TextureId.FLOWERING_AZALEA_SIDE], false, true);
  paintLeavesVariant(
    surfaces[TextureId.AZALEA_LEAVES],
    hexRgb(0x214a20), hexRgb(0x2e662b), hexRgb(0x4c8f3c), hexRgb(0x70b84e), hexRgb(0x98d664),
    17003,
  );
  paintLeavesVariant(
    surfaces[TextureId.FLOWERING_AZALEA_LEAVES],
    hexRgb(0x214a20), hexRgb(0x2e662b), hexRgb(0x4c8f3c), hexRgb(0x70b84e), hexRgb(0x98d664),
    17107,
    [[6, 7], [21, 5], [13, 16], [26, 19], [8, 25], [22, 27]],
  );
  paintBigDripleafTop(surfaces[TextureId.BIG_DRIPLEAF_TOP]);
  paintBigDripleafStem(surfaces[TextureId.BIG_DRIPLEAF_STEM]);
  paintSmallDripleaf(surfaces[TextureId.SMALL_DRIPLEAF]);
  paintSporeBlossom(surfaces[TextureId.SPORE_BLOSSOM]);
  paintGlowLichen(surfaces[TextureId.GLOW_LICHEN]);
  paintRootedDirt(surfaces[TextureId.ROOTED_DIRT], dirt);
  paintHangingRoots(surfaces[TextureId.HANGING_ROOTS]);
  paintSponge(surfaces[TextureId.SPONGE], false);
  paintSponge(surfaces[TextureId.WET_SPONGE], true);
  paintIce(surfaces[TextureId.ICE], false);
  paintIce(surfaces[TextureId.PACKED_ICE], true);

  // Fill unused spare slots (183..185) safely with neutral stone fallback
  for (const spareIdx of [183, 184, 185]) {
    if (spareIdx < surfaces.length) {
      surfaces[spareIdx].fillFrom(stone);
    }
  }

  // --- Wave 1 Wood, Building, Wool, Shapes, Nature & Farming (186..240) ---
  paintLogTopVariant(surfaces[TextureId.BIRCH_LOG_TOP], hexRgb(0xa8a49a), hexRgb(0xf0eee6), hexRgb(0xb89c72), hexRgb(0xd9c298), hexRgb(0xf0e0be), 18601);
  paintBirchLogSide(surfaces[TextureId.BIRCH_LOG_SIDE]);
  paintWoodPlanksVariant(
    surfaces[TextureId.BIRCH_PLANKS],
    hexRgb(0x947e56), hexRgb(0xbfa678),
    [hexRgb(0xdcc799), hexRgb(0xe3cfa3), hexRgb(0xd4be90)],
    hexRgb(0xf5e8c8), hexRgb(0x7c6742), 18801,
  );
  paintLeavesVariant(
    surfaces[TextureId.BIRCH_LEAVES],
    hexRgb(0x3a6b2e), hexRgb(0x528f3c), hexRgb(0x72b34c), hexRgb(0x98d464), hexRgb(0xbce880),
    18901,
  );

  paintLogTopVariant(surfaces[TextureId.SPRUCE_LOG_TOP], hexRgb(0x28190e), hexRgb(0x523622), hexRgb(0x6b4528), hexRgb(0x8f5f38), hexRgb(0xb07c4e), 19001);
  paintSpruceLogSide(surfaces[TextureId.SPRUCE_LOG_SIDE]);
  paintWoodPlanksVariant(
    surfaces[TextureId.SPRUCE_PLANKS],
    hexRgb(0x362112), hexRgb(0x573720),
    [hexRgb(0x734b2e), hexRgb(0x7c5234), hexRgb(0x6b452a)],
    hexRgb(0x946744), hexRgb(0x2b1a0e), 19201,
  );
  paintLeavesVariant(
    surfaces[TextureId.SPRUCE_LEAVES],
    hexRgb(0x16362b), hexRgb(0x204d3c), hexRgb(0x326b52), hexRgb(0x478a6a), hexRgb(0x62ab86),
    19301,
  );

  paintStoneBricks(surfaces[TextureId.STONE_BRICKS]);
  paintSmoothStone(surfaces[TextureId.SMOOTH_STONE]);
  paintSandstone(surfaces[TextureId.SANDSTONE_TOP], true);
  paintSandstone(surfaces[TextureId.SANDSTONE_SIDE], false);
  paintSpeckledRock(surfaces[TextureId.GRANITE], hexRgb(0x784a3c), hexRgb(0xa36854), hexRgb(0xc28670), hexRgb(0xdec2b6), hexRgb(0x4a2e26), 19801);
  paintSpeckledRock(surfaces[TextureId.DIORITE], hexRgb(0x8e9299), hexRgb(0xc8ccd2), hexRgb(0xe8ecf2), hexRgb(0xffffff), hexRgb(0x565b63), 19901);
  paintSpeckledRock(surfaces[TextureId.ANDESITE], hexRgb(0x5c6168), hexRgb(0x7e848c), hexRgb(0x9ca2aa), hexRgb(0xb8bec6), hexRgb(0x454950), 20001);
  paintSpeckledRock(surfaces[TextureId.CLAY], hexRgb(0x828899), hexRgb(0x9ea5b8), hexRgb(0xb4bccf), hexRgb(0xc4cce0), hexRgb(0x6d7485), 20101);
  paintSpeckledRock(surfaces[TextureId.TERRACOTTA], hexRgb(0x7d4531), hexRgb(0x9e5c42), hexRgb(0xb57054), hexRgb(0xc48164), hexRgb(0x693827), 20201);
  paintSpeckledRock(surfaces[TextureId.NETHERRACK], hexRgb(0x4a1818), hexRgb(0x6e2828), hexRgb(0x8c3a3a), hexRgb(0xa6504a), hexRgb(0x320e10), 20301);
  paintSoulSand(surfaces[TextureId.SOUL_SAND]);
  paintGlowstone(surfaces[TextureId.GLOWSTONE]);
  paintQuartzBlock(surfaces[TextureId.QUARTZ_BLOCK]);

  // 6 Core Wools (207..212)
  paintWool(surfaces[TextureId.WHITE_WOOL], hexRgb(0xc8cbd1), hexRgb(0xe6e8ed), hexRgb(0xfafcff), 20701);
  paintWool(surfaces[TextureId.RED_WOOL], hexRgb(0x7c1818), hexRgb(0xb52926), hexRgb(0xdb443c), 20801);
  paintWool(surfaces[TextureId.BLUE_WOOL], hexRgb(0x1b2e7a), hexRgb(0x2f52b8), hexRgb(0x4d76e0), 20901);
  paintWool(surfaces[TextureId.GREEN_WOOL], hexRgb(0x28541e), hexRgb(0x447c30), hexRgb(0x63a348), 21001);
  paintWool(surfaces[TextureId.YELLOW_WOOL], hexRgb(0xb88b16), hexRgb(0xe8bd30), hexRgb(0xffe066), 21101);
  paintWool(surfaces[TextureId.BLACK_WOOL], hexRgb(0x12141a), hexRgb(0x232730), hexRgb(0x3a404d), 21201);

  // Shapes, Lights & Farming (213..240)
  paintIronBars(surfaces[TextureId.IRON_BARS]);
  paintLadder(surfaces[TextureId.LADDER]);
  paintLantern(surfaces[TextureId.LANTERN], false);
  paintLantern(surfaces[TextureId.SOUL_LANTERN], true);
  paintSoulTorch(surfaces[TextureId.SOUL_TORCH]);
  paintCampfireLog(surfaces[TextureId.CAMPFIRE_LOG]);
  paintFire(surfaces[TextureId.CAMPFIRE_FIRE], true);
  paintFarmland(surfaces[TextureId.FARMLAND_DRY], false);
  paintFarmland(surfaces[TextureId.FARMLAND_WET], true);
  paintWheatStage(surfaces[TextureId.WHEAT_STAGE_0], 0);
  paintWheatStage(surfaces[TextureId.WHEAT_STAGE_1], 1);
  paintWheatStage(surfaces[TextureId.WHEAT_STAGE_2], 2);
  paintWheatStage(surfaces[TextureId.WHEAT_STAGE_3], 3);
  paintSugarCane(surfaces[TextureId.SUGAR_CANE]);
  paintSapling(surfaces[TextureId.OAK_SAPLING], 'oak');
  paintSapling(surfaces[TextureId.BIRCH_SAPLING], 'birch');
  paintSapling(surfaces[TextureId.SPRUCE_SAPLING], 'spruce');
  paintTallGrass(surfaces[TextureId.TALL_GRASS]);
  paintFlower(surfaces[TextureId.POPPY], true);
  paintFlower(surfaces[TextureId.DANDELION], false);
  paintHayBaleTop(surfaces[TextureId.HAY_BALE_TOP]);
  paintHayBaleSide(surfaces[TextureId.HAY_BALE_SIDE]);
  paintPumpkinTop(surfaces[TextureId.PUMPKIN_TOP]);
  paintPumpkinSide(surfaces[TextureId.PUMPKIN_SIDE]);
  paintPumpkinFace(surfaces[TextureId.PUMPKIN_FACE], surfaces[TextureId.PUMPKIN_SIDE], false);
  paintPumpkinFace(surfaces[TextureId.JACK_O_LANTERN_FACE], surfaces[TextureId.PUMPKIN_SIDE], true);
  paintMelonTop(surfaces[TextureId.MELON_TOP]);
  paintMelonSide(surfaces[TextureId.MELON_SIDE]);

  // Defensive safety pass: guarantee ZERO blank/corrupt layers across 0..TEXTURE_COUNT-1
  for (let layer = 0; layer < TEXTURE_COUNT; layer++) {
    const data = surfaces[layer].data;
    let hasVisible = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        hasVisible = true;
        break;
      }
    }
    if (!hasVisible) {
      surfaces[layer].fillFrom(stone);
    }
  }
}
