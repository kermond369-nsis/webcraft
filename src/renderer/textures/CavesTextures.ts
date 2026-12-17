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

function paintSmoothBasalt(surf: PixelSurface): void {
  const crevice = hexRgb(0x161820);
  const darkBasalt = hexRgb(0x232630);
  const midBasalt = hexRgb(0x323644);
  const sheen = hexRgb(0x4d5368);
  const mica = hexRgb(0x6c7288);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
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

      const veinA = Math.abs(Math.sin(((x + y + warp) / TILE_SIZE) * Math.PI * 3));
      const veinB = Math.abs(Math.sin(((x * 2 - y + warp * 0.8) / TILE_SIZE) * Math.PI * 2));

      let col = fbm < 0.5
        ? lerpRgb(limestoneSoft, alabasterMid, fbm * 2)
        : lerpRgb(alabasterMid, alabasterLit, (fbm - 0.5) * 2);

      if (grain < 0.36) {
        col = lerpRgb(col, warmShadow, (0.36 - grain) * 1.3);
      }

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
        col = (bestDx + bestDy < 0)
          ? lerpRgb(col, lilacBevel, 0.78)
          : lerpRgb(col, deepCrevice, 0.72);
      } else if (edgeDist < 1.35) {
        col = (bestDx + bestDy < 1.2)
          ? lerpRgb(col, lilacBevel, 0.42)
          : lerpRgb(col, deepCrevice, 0.25);
      }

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

      const inDiagSocket = diagDist < 1.85 && radial > 3.2 && radial < 13.5;
      const inAxisSocket = (dx < 2.2 || dy < 2.2) && radial < 10.8;
      const inCenterSocket = manhattan < 6.5;

      if (inCenterSocket || inAxisSocket || inDiagSocket) {
        surf.blend(x, y, deepSocket, 0.62);
      }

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

      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      if (edge === 0) {
        surf.blend(x, y, darkPlum, 0.55);
      }
    }
  }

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
  const baseViolet = hexRgb(0x4a1d7d);
  const midViolet = hexRgb(0x803fd1);
  const brightOrchid = hexRgb(0xb878f5);
  const paleLilac = hexRgb(0xe8ccff);
  const quartzTip = hexRgb(0xffffff);

  for (let y = 0; y < TILE_SIZE; y++) {
    const tipT = 1 - y / (TILE_SIZE - 1);

    for (let x = 0; x < TILE_SIZE; x++) {
      const facetIdx = Math.floor(x / 8);
      const localX = x % 8;
      const facetShade = facetIdx === 1 ? 1.12 : facetIdx === 2 ? 0.94 : facetIdx === 0 ? 1.04 : 0.88;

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

      if (localX === 0 || localX === 7) {
        col = localX === 0
          ? lerpRgb(col, quartzTip, 0.38 + tipT * 0.4)
          : lerpRgb(col, baseViolet, 0.28 * (1 - tipT * 0.5));
      }

      const sparkle = hash2i(x, y, 7307);
      if (sparkle > 0.95 && tipT > 0.35) {
        col = lerpRgb(col, quartzTip, 0.85);
      }

      surf.setRgb(x, y, col, 255);
    }
  }
}

function paintCaveVines(surf: PixelSurface, lit: boolean): void {
  const stemDark = hexRgb(0x1f4723);
  const stemMid = hexRgb(0x356e34);
  const leafDark = hexRgb(0x2d6630);
  const leafMid = hexRgb(0x4c9642);
  const leafBright = hexRgb(0x7cc957);
  const leafSun = hexRgb(0xa8e072);

  surf.data.fill(0);

  for (let y = 0; y < TILE_SIZE; y++) {
    const phase = (y / TILE_SIZE) * Math.PI * 2;
    const mainX = Math.round(15.5 + Math.sin(phase) * 2.6);
    const stemVar = 0.92 + hash2i(mainX, y, 7403) * 0.18;
    surf.setRgb(mainX, y, scaleRgb(stemMid, stemVar), 255);
    surf.setRgb(mainX + 1, y, scaleRgb(y % 3 === 0 ? leafMid : stemDark, stemVar), 255);
    if (y % 4 === 0) {
      surf.setRgb(mainX - 1, y, scaleRgb(leafBright, stemVar), 255);
    }

    const subX = Math.round(15.5 + Math.cos(phase + 0.9) * 5.8);
    if (y % 2 === 0 || Math.abs(subX - mainX) > 2) {
      surf.setRgb(subX, y, scaleRgb(y % 3 === 0 ? leafBright : stemDark, stemVar), 255);
    }
  }

  const leaves: Array<[number, number, number, number]> = [
    [11, 3, -1, 3], [21, 5, 1, 3], [9, 10, -1, 4], [22, 12, 1, 3],
    [12, 16, -1, 3], [20, 19, 1, 4], [10, 23, -1, 3], [23, 26, 1, 3],
    [13, 29, -1, 3], [19, 2, 1, 2],
  ];

  for (const [lx, ly, dir, rad] of leaves) {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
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
          if (Math.abs(skewY) < 0.65 && dx * dir >= -1 && dx * dir <= 1) {
            col = lerpRgb(col, leafSun, 0.45);
          }
          const leafGrain = (hash2i(px, py, 7417) - 0.5) * 14;
          surf.set(px, py, col[0] + leafGrain * 0.7, col[1] + leafGrain, col[2] + leafGrain * 0.6, 255);
        }
      }
    }
  }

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
      surf.setRgb(bx - 1, wrapMod(by - 1, TILE_SIZE), berryCore, 255);
    }
  }
}

function paintDripstoneBlock(surf: PixelSurface): void {
  const fissure = hexRgb(0x4c3b2e);
  const darkOchre = hexRgb(0x6c5442);
  const midTravertine = hexRgb(0x8f725a);
  const warmLimestone = hexRgb(0xae9177);
  const chalkyCrest = hexRgb(0xcab39a);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const warp = (tileFbm(x, y, 4, 2, 7603) - 0.5) * 4.2;
      const strata = Math.sin(((y + warp) / TILE_SIZE) * Math.PI * 8);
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
  const fluteShadow = hexRgb(0x554233);
  const warmOchre = hexRgb(0x846953);
  const fluteRidge = hexRgb(0xa88b72);
  const mineralSheen = hexRgb(0xd1bca6);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const sway = Math.sin((y / TILE_SIZE) * Math.PI * 2) * 0.7;
      const flute = Math.sin(((x + sway) / TILE_SIZE) * Math.PI * 10);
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
  const glacierShade = hexRgb(0xc8ddf0);
  const packedSnow = hexRgb(0xe4f0fa);
  const brightSnow = hexRgb(0xf4f9ff);
  const iceSparkle = hexRgb(0xffffff);
  const cyanGlint = hexRgb(0xbcebff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const drift = tileFbm(x, y, 4, 2, 7817);
      const wave = Math.sin(((x + y * 1.5 + drift * 4) / TILE_SIZE) * Math.PI * 4) * 0.5 + 0.5;
      const t = drift * 0.65 + wave * 0.35;

      let col = t < 0.45
        ? lerpRgb(glacierShade, packedSnow, t / 0.45)
        : lerpRgb(packedSnow, brightSnow, (t - 0.45) / 0.55);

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
  const airyDimple = hexRgb(0xd4e6f5);
  const powderBase = hexRgb(0xedf6fd);
  const frothCrest = hexRgb(0xf9fdff);
  const snowFluff = hexRgb(0xffffff);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const puffA = tileFbm(x, y, 8, 3, 7907);
      const puffB = tileNoise(x, y, 16, 7919);
      const froth = puffA * 0.58 + puffB * 0.42;

      let col = froth < 0.38
        ? lerpRgb(airyDimple, powderBase, froth / 0.38)
        : froth < 0.72
          ? lerpRgb(powderBase, frothCrest, (froth - 0.38) / 0.34)
          : lerpRgb(frothCrest, snowFluff, (froth - 0.72) / 0.28);

      const stipple = hash2i(x, y, 7933);
      if (stipple > 0.84) {
        col = snowFluff;
      } else if (stipple < 0.14) {
        col = lerpRgb(col, airyDimple, 0.52);
      }

      surf.setRgb(x, y, col, 255);
    }
  }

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

  const dripDepth: number[] = new Array(TILE_SIZE);
  for (let x = 0; x < TILE_SIZE; x++) {
    const lobeA = Math.sin((x / TILE_SIZE) * Math.PI * 8 + 0.6) * 2.6;
    const lobeB = Math.cos((x / TILE_SIZE) * Math.PI * 14) * 1.1;
    dripDepth[x] = Math.max(4, Math.min(13, Math.round(7.4 + lobeA + lobeB)));
  }

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const cyl = 1 - Math.abs(x - 15.5) / 15.5;
      const dipBand = Math.sin((y / TILE_SIZE) * Math.PI * 10) * 0.05;
      const waxGrain = (tileNoise(x, y, 8, pal.seed) - 0.5) * 0.08;
      const depth = dripDepth[x];

      let col: RGB;
      if (y === 0) {
        col = lerpRgb(pal.lit, pal.rim, 0.55 + cyl * 0.45);
      } else if (y === 1) {
        col = lerpRgb(pal.mid, pal.rim, 0.35 + cyl * 0.55);
      } else if (y < depth) {
        const isDripTip = y >= depth - 2;
        col = isDripTip
          ? lerpRgb(pal.lit, pal.rim, 0.45 + cyl * 0.35)
          : lerpRgb(pal.mid, pal.lit, 0.4 + cyl * 0.5 + dipBand);
      } else {
        const botFactor = y > 26 ? (y - 26) / 6 : 0;
        col = lerpRgb(pal.shade, pal.lit, 0.28 + cyl * 0.62 + dipBand + waxGrain);
        if (y === depth) {
          col = lerpRgb(col, pal.base, 0.38);
        } else if (botFactor > 0) {
          col = lerpRgb(col, pal.base, botFactor * 0.45);
        }
      }

      if (x >= 10 && x <= 13 && y > 1 && y < 29) {
        col = lerpRgb(col, pal.rim, 0.24);
      }

      if ((x === 15 || x === 16) && y <= 2) {
        col = (x + y) % 2 === 0 ? wickDark : wickTwine;
      }

      surf.setRgb(x, y, col, 255);
    }
  }
}

export function paintCavesTextures(surfaces: PixelSurface[]): void {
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
}
