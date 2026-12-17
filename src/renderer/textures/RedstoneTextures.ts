import { TextureId } from '../../voxel/BlockRegistry';
import {
  TILE_SIZE,
  type PixelSurface,
  type RGB,
  clampByte,
  hash2i,
  hexRgb,
  lerpRgb,
  tileFbm,
  tileNoise,
} from './TextureSurface';
import { paintOreOverlay } from './CoreTerrainTextures';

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
        surf.setRgb(x, y, copperMid);
      } else {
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
          ? x + y < 32 ? slateLit : slateDark
          : slateMid;
      col = [col[0] + n, col[1] + n, col[2] + n];

      const r = Math.hypot(x - 15.5, y - 15.5);
      if (r < 5.5) {
        col = r < 2.6 ? slateDark : r < 4.2 ? brass : brassDark;
      }
      if ((x === 4 || x === 27) && (y === 4 || y === 27)) {
        col = brass;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintLeverHandle(surf: PixelSurface): void {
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

      if (Math.abs(x - 15.5) <= 1.2 && y >= 5 && y <= 27) {
        col = y % 4 === 0 ? brassDim : brassLine;
      } else if (Math.abs(x - 15.5) <= 2.4 && y >= 5 && y <= 27) {
        col = groove;
      }

      const dx = Math.abs(x - 15.5);
      if (y >= 4 && y <= 11 && Math.abs(dx - (y - 4)) <= 1.1) {
        col = brassLine;
      }

      if ((y === 14 || y === 18 || y === 22 || y === 26) && dx >= 3 && dx <= 6) {
        col = brassDim;
      }

      if ((x === 3 || x === 28) && (y === 3 || y === 28)) {
        col = brassLine;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintDiodeLock(surf: PixelSurface): void {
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
  const bolts: Array<[number, number]> = [[3, 3], [28, 3], [3, 28], [28, 28]];
  for (const [bx, by] of bolts) {
    surf.setRgb(bx, by, brass);
    surf.setRgb(bx + (bx < 16 ? 1 : -1), by, hexRgb(0x7c5920));
  }
}

function paintObserverFront(surf: PixelSurface): void {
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
  surf.setRgb(13, 12, glint);
  surf.setRgb(14, 12, glint);
  surf.setRgb(13, 13, hexRgb(0xffcfa8));
}

function paintObserverBack(surf: PixelSurface, lit: boolean): void {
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
  paintObserverFrame(surf, 3301);
  const groove = hexRgb(0x22262e);
  const brassLit = hexRgb(0xe2b65c);
  const brassMid = hexRgb(0xb38234);

  for (let y = 5; y < 27; y++) {
    for (let x = 5; x < 27; x++) {
      const dx = Math.abs(x - 15.5);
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
        if (y === 12 || y === 20) col = dark;
        if (y === 13 || y === 21) col = lerpRgb(col, lit, 0.4);
      }
      if ((x <= 5 || x >= 26) && (y <= 5 || y >= 26) && edge >= 1 && edge <= 4) {
        col = edge === 2 ? hexRgb(0x727a88) : iron;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintPistonTopSticky(surf: PixelSurface, pistonTopBase: PixelSurface): void {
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
  const dark = hexRgb(0x69717c);
  const mid = hexRgb(0xa8b0ba);
  const lit = hexRgb(0xd0d7e0);
  const brass = hexRgb(0xc99642);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const edge = Math.min(x, y, TILE_SIZE - 1 - x, TILE_SIZE - 1 - y);
      const n = (tileFbm(x, y, 8, 2, isTop ? 4409 : 4507) - 0.5) * 12;

      if (isTop) {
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
        const pEdge = Math.min(x - 5, 26 - x, y - 5, 24 - y);
        col = pEdge === 0 ? dark : pEdge === 1 ? lit : lerpRgb(mid, dark, 0.12);
      } else {
        col = mid;
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n, 255);
    }
  }

  for (const [rx, ry] of [[3, 3], [28, 3], [3, 28], [28, 28]] as Array<[number, number]>) {
    surf.setRgb(rx, ry, brass);
  }
  if (!isTop) {
    for (let y = 2; y <= 7; y++) {
      surf.setRgb(25, y, brass);
      surf.setRgb(26, y, hexRgb(0x7d5820));
    }
    surf.setRgb(24, 4, hexRgb(0xf0cc75));
  }
}

function paintOakDoor(surf: PixelSurface, isTop: boolean): void {
  const seam = hexRgb(0x5e3b1c);
  const darkOak = hexRgb(0x8c5e31);
  const midOak = hexRgb(0xb58046);
  const litOak = hexRgb(0xd4a166);
  const iron = hexRgb(0x3a3f48);
  const brass = hexRgb(0xd9ad54);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (isTop) {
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

      if (x === 15 || x === 16) col = lerpRgb(col, seam, 0.35);
      surf.set(x, y, col[0] + grain, col[1] + grain * 0.85, col[2] + grain * 0.7, 255);
    }
  }

  const strapRows = isTop ? [3, 4, 27, 28] : [22, 23];
  for (const sy of strapRows) {
    for (let x = 1; x <= 10; x++) {
      surf.setRgb(x, sy, x % 4 === 0 ? hexRgb(0x6b7280) : iron);
    }
  }
  if (!isTop) {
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
        col = (x + y < 32) ? brassLit : brassMid;
      } else {
        col = [midWalnut[0] + grain, midWalnut[1] + grain * 0.85, midWalnut[2] + grain * 0.75];
      }

      if ((x === 5 || x === 26) && (y === 5 || y === 26)) {
        col = brassLit;
      }
      surf.setRgb(x, y, col);
    }
  }
}

function paintChestBase(surf: PixelSurface, variant: 'front' | 'side' | 'top'): void {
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
        if (y % 8 === 0) col = lerpRgb(col, darkWood, 0.45);
        else if (y % 8 === 1) col = lerpRgb(col, litWood, 0.35);
      }

      if (variant !== 'top') {
        if (y === 10) col = darkWood;
        else if (y === 11) col = lerpRgb(col, litWood, 0.35);
      }
      surf.setRgb(x, y, col);
    }
  }

  if (variant === 'front') {
    for (let y = 8; y <= 16; y++) {
      for (let x = 13; x <= 18; x++) {
        const isBorder = x === 13 || x === 18 || y === 8 || y === 16;
        let col = isBorder ? brassDark : (x === 14 || y === 9) ? brassLit : brassMid;
        if ((x === 15 || x === 16) && (y === 12 || y === 13)) {
          col = hexRgb(0x241d16);
        }
        surf.setRgb(x, y, col);
      }
    }
  }
}

function paintHopperTop(surf: PixelSurface): void {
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

export function paintRedstoneTextures(surfaces: PixelSurface[]): void {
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
}
