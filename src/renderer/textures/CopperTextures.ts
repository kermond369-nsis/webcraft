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

function paintCopperOreBase(surf: PixelSurface, rockBase: PixelSurface, seed: number): void {
  surf.fillFrom(rockBase);
  const copperDark = hexRgb(0x8a3d20);
  const copperMid = hexRgb(0xd46f42);
  const copperLit = hexRgb(0xf7a470);
  const patinaMid = hexRgb(0x4ba693);
  const patinaLit = hexRgb(0x7be0c8);
  const socketShade = hexRgb(0x3a3e47);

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

function sampleBrushedCopper(
  x: number,
  y: number,
  stage: 0 | 1 | 2 | 3,
  pal: CopperStagePalette,
  creviceBias: number,
  seed: number,
): RGB {
  const brushStreak = tileNoise(x * 0.5, y * 4, 8, seed + 7);
  const sheen = Math.sin(((x + y) / TILE_SIZE) * Math.PI * 2 + 0.6) * 0.5 + 0.5;
  const micro = (hash2i(x, y, seed + 13) - 0.5) * 10;

  let base = lerpRgb(pal.mid, pal.lit, brushStreak * 0.65 + sheen * 0.35);
  base = [base[0] + micro, base[1] + micro * 0.9, base[2] + micro * 0.85];

  if (stage === 0) {
    return base;
  }

  const patch = tileFbm(x, y, 4, 3, seed + 31);
  const speckle = tileNoise(x, y, 8, seed + 59);
  const oxScore = patch * 0.72 + speckle * 0.28 + creviceBias * 0.32;
  const threshold = 1.0 - pal.patinaCoverage;

  if (stage === 3) {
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
        if (y === 15) col = lerpRgb(col, pal.dark, 0.25);
        else if (y === 16) col = lerpRgb(col, pal.spec, 0.22);
      }

      if (rivetDist <= 1.55) {
        const isTopLeft = rivets.some(([rx, ry]) => x <= rx && y <= ry && Math.hypot(x - rx, y - ry) <= 1.55);
        col = isTopLeft ? pal.rivetLit : pal.rivet;
      }

      surf.setRgb(x, y, col);
    }
  }
}

function paintCutCopper(surf: PixelSurface, stage: 0 | 1 | 2 | 3): void {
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

      if (manhattan > 13.5) {
        col = scaleRgb(col, 0.92);
      } else if (manhattan < 7.5) {
        col = scaleRgb(col, 1.07);
      }

      if (edge === 0) {
        col = lerpRgb(col, pal.dark, 0.78);
      } else if (edge === 1) {
        col = x + y < 32 ? lerpRgb(col, pal.spec, 0.5) : lerpRgb(col, pal.dark, 0.45);
      }

      if (isOuterDiamondGroove || isInnerDiamondGroove || isAxisLine) {
        col = lerpRgb(col, stage >= 2 ? pal.patinaDark : pal.dark, 0.74);
      } else if (isOuterDiamondHi || isInnerDiamondHi) {
        const sunlitFacet = (dx + dy) < 0;
        col = sunlitFacet
          ? lerpRgb(col, pal.spec, 0.56)
          : lerpRgb(col, pal.dark, 0.24);
      }

      if ((x === 3 || x === 28) && (y === 3 || y === 28)) {
        col = pal.rivetLit;
      }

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
      if (x >= 11 && x <= 14) {
        col = lerpRgb(col, baseLit, active ? 0.72 : 0.42);
      }
      surf.set(x, y, col[0] + n, col[1] + n, col[2] + n, 255);
    }
  }
}

function paintWaxOverlay(surf: PixelSurface): void {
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

export function paintCopperTextures(surfaces: PixelSurface[]): void {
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
}
