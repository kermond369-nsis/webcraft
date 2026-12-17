import { TextureId } from '../../voxel/BlockRegistry';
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
} from './TextureSurface';

function paintDirt(surf: PixelSurface): void {
  const darkSoil = hexRgb(0x5b3b26);
  const midSoil = hexRgb(0x7c5338);
  const warmSoil = hexRgb(0x916343);
  const pebbleLit = hexRgb(0xa88a70);
  const pebbleDark = hexRgb(0x4b3120);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const strata = Math.sin(((y + tileNoise(x, y, 4, 11) * 3.5) / TILE_SIZE) * Math.PI * 6) * 0.5 + 0.5;
      const clod = tileFbm(x, y, 8, 2, 17);
      const mixT = clod * 0.65 + strata * 0.35;
      let col = mixT < 0.5
        ? lerpRgb(darkSoil, midSoil, mixT * 2)
        : lerpRgb(midSoil, warmSoil, (mixT - 0.5) * 2);

      const micro = (hash2i(x, y, 23) - 0.5) * 14;
      col = [col[0] + micro, col[1] + micro * 0.85, col[2] + micro * 0.7];
      surf.setRgb(x, y, col);
    }
  }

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
      const weave = tileNoise(x + y * 0.6, y - x * 0.3, 8, 109);
      const t = n * 0.65 + weave * 0.35;
      let col = t < 0.5
        ? lerpRgb(deepMoss, meadow, t * 2)
        : lerpRgb(meadow, sunlit, (t - 0.5) * 2);

      const blade = hash2i(x, y, 113);
      if (blade > 0.88) {
        col = lerpRgb(col, sunlit, 0.55);
      } else if (blade < 0.1) {
        col = lerpRgb(col, deepMoss, 0.45);
      }
      surf.setRgb(x, y, col);
    }
  }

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

  const fringeDepth: number[] = new Array(TILE_SIZE);
  for (let x = 0; x < TILE_SIZE; x++) {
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
        col = lerpRgb(grassShadow, grassMid, y === depth - 1 ? 0.2 : 0.65);
      } else {
        col = lerpRgb(grassMid, grassBright, (1 - vRatio) * 0.55 + bladeTex * 0.35);
      }
      if ((x + Math.floor(bladeTex * 3)) % 4 === 0 && y > 0 && y < depth - 1) {
        col = scaleRgb(col, 1.07);
      }
      surf.setRgb(x, y, col);
    }

    surf.blend(x, depth, overhangShade, 0.52);
    surf.blend(x, depth + 1, overhangShade, 0.24);
  }
}

function paintStone(surf: PixelSurface): void {
  const fissure = hexRgb(0x525a63);
  const darkSlate = hexRgb(0x68707a);
  const midSlate = hexRgb(0x808892);
  const lightSlate = hexRgb(0x969ea8);
  const highlight = hexRgb(0xb0b8c2);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 307) - 0.5) * 5.2;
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

      const cleavage = secondaryWave * 6 + (grain - 0.5) * 14 + (hash2i(x, y, 317) - 0.5) * 6;
      col = [col[0] + cleavage, col[1] + cleavage, col[2] + cleavage * 1.05];
      surf.setRgb(x, y, col);
    }
  }
}

function paintCobblestone(surf: PixelSurface): void {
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
        const mGrain = (hash2i(x, y, 401) - 0.5) * 10;
        surf.set(x, y, mortar[0] + mGrain, mortar[1] + mGrain, mortar[2] + mGrain);
      } else {
        let col = stones[bestId];
        const grain = (tileFbm(x, y, 8, 2, 409) - 0.5) * 18;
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
  const crevice = hexRgb(0x1c1e2a);
  const darkIndigo = hexRgb(0x2b2f3f);
  const midIndigo = hexRgb(0x3a4054);
  const sheen = hexRgb(0x555e78);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const row = Math.floor(y / 8);
      const shiftedX = wrapMod(x + (row % 2) * 8, TILE_SIZE);
      const localX = shiftedX % 16;
      const localY = y % 8;

      const diagA = localX + localY;
      const diagB = (15 - localX) + localY;
      const isMortar = localY === 0 || localX === 0 || diagA === 2 || diagB === 2;

      const wave = tileFbm(x + y * 0.5, y, 8, 2, 503);
      const diagonalGrain = Math.sin(((x - y * 2) / TILE_SIZE) * Math.PI * 8) * 0.5 + 0.5;

      if (isMortar) {
        const c = lerpRgb(crevice, darkIndigo, wave * 0.35);
        surf.setRgb(x, y, c);
      } else {
        let col = lerpRgb(darkIndigo, midIndigo, wave * 0.65 + diagonalGrain * 0.35);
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
        const barkT = tileNoise(x, y, 8, 701);
        let col = edgeDist === 0
          ? lerpRgb(barkDark, barkMid, barkT * 0.6)
          : edgeDist === 1
            ? lerpRgb(barkMid, barkLit, barkT)
            : lerpRgb(barkDark, barkMid, 0.4 + barkT * 0.4);
        surf.setRgb(x, y, col);
      } else {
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
  const groove = hexRgb(0x342214);
  const darkBark = hexRgb(0x4b3320);
  const midBark = hexRgb(0x63452c);
  const litBark = hexRgb(0x7c5839);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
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

      if (knot > 0.82 && Math.abs(ridgePhase) < 0.35) {
        col = lerpRgb(col, groove, 0.55);
      }
      const grain = (hash2i(x, y, 821) - 0.5) * 10;
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7);
    }
  }
}

function paintOakPlanks(surf: PixelSurface): void {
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
      const grainWave = Math.sin(((y * 2.5 + tileNoise(x, y, 4, 907 + boardIdx * 13) * 4) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const fineFiber = tileNoise(x, y * 2, 8, 919);
      let col = lerpRgb(shadow, baseCol, 0.45 + grainWave * 0.35 + fineFiber * 0.2);

      if (x < jointX) {
        col = scaleRgb(col, 0.97);
      } else {
        col = scaleRgb(col, 1.03);
      }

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

function paintOakLeaves(surf: PixelSurface): void {
  const twig = hexRgb(0x234a26);
  const deepLeaf = hexRgb(0x2e6832);
  const midLeaf = hexRgb(0x478f40);
  const brightLeaf = hexRgb(0x6bb550);
  const tipSun = hexRgb(0x88cc62);

  surf.data.fill(0);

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
          if (dx === 0 && dy >= -2 && dy <= 1) {
            col = lerpRgb(col, tipSun, 0.35);
          }
          surf.setRgb(x, y, col, 255);
        }
      }
    }
  }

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
        const coreProximity = 1 - Math.min(1, Math.hypot((x - 15.5) / 8.5, (y - 7.5) / 5.5));
        const flicker = (hash2i(x, y, 1301) - 0.5) * 0.12;
        const heat = Math.max(0, Math.min(1, coreProximity + flicker));
        const col = heat > 0.5
          ? lerpRgb(flameGold, flameCore, (heat - 0.5) / 0.5)
          : lerpRgb(flameOrange, flameGold, heat / 0.5);
        surf.setRgb(x, y, col, 255);
      } else if (y <= 15) {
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
      const isCrossBar = x === 15 || x === 16 || y === 15 || y === 16;

      if (isFrame) {
        let col: RGB;
        if (edge === 0) {
          col = brassDeep;
        } else if (edge === 1) {
          col = x < 28 && y < 28 ? brassBright : brassMid;
        } else if (edge === 2) {
          col = brassMid;
        } else {
          col = lerpRgb(brassMid, amberMid, 0.35);
        }
        const inCornerX = x <= 2 || x >= 29;
        const inCornerY = y <= 2 || y >= 29;
        if (inCornerX && inCornerY && edge >= 1) {
          col = (x === 1 || x === 29) && (y === 1 || y === 29) ? rivetHi : brassDeep;
        }
        surf.setRgb(x, y, col);
      } else if (isCrossBar) {
        const barCol = x === 15 || y === 15
          ? lerpRgb(brassBright, amberMid, 0.3)
          : brassDeep;
        surf.setRgb(x, y, barCol);
      } else {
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
        const col = x + y < 32 ? rimInner : rimOuter;
        surf.setRgb(x, y, col, 255);
      } else if (edge === 2 && ((x <= 4 || x >= 27) && (y <= 4 || y >= 27))) {
        surf.setRgb(x, y, rimOuter, 255);
      }
    }
  }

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
  const baseDark = hexRgb(0x4f4c49);
  const pebblePalette: RGB[] = [
    hexRgb(0x8a8680),
    hexRgb(0x706c68),
    hexRgb(0xa49b8f),
    hexRgb(0x5c5b5a),
    hexRgb(0xb2aaa0),
    hexRgb(0x7b756c),
  ];

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = (hash2i(x, y, 1601) - 0.5) * 14;
      surf.set(x, y, baseDark[0] + n, baseDark[1] + n, baseDark[2] + n);
    }
  }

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

export function paintOreOverlay(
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
        const mN = (hash2i(x, y, 1901) - 0.5) * 10;
        const mCol = localY === 0 ? mortar : mortarShade;
        surf.set(x, y, mCol[0] + mN, mCol[1] + mN, mCol[2] + mN);
      } else {
        const brickHash = (course * 3 + brickColIdx * 5) % brickTones.length;
        let col = brickTones[brickHash];
        const clayGrain = (tileFbm(x, y, 8, 2, 1907) - 0.5) * 18;
        col = [col[0] + clayGrain, col[1] + clayGrain * 0.85, col[2] + clayGrain * 0.75];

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

export function paintCoreTerrainTextures(surfaces: PixelSurface[]): void {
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
}
