/**
 * Minecraft 1.17 Extra Block Geometry & Directional Face Resolvers for WebCraft.
 *
 * Plugs cleanly into `GreedyMesher`'s modular Wave 1 registration hooks so both
 * the main thread and `chunk.worker.ts` render all expanded MC 1.17 blocks without
 * bloating `GreedyMesher.ts`:
 * - Directional / lit opaque cubes (`DISPENSER`, `DROPPER`, `TRAPPED_CHEST`, `BARREL`,
 *   `FURNACE`, `BLAST_FURNACE`, `SMOKER`, `PUMPKIN`, `JACK_O_LANTERN`, `OAK_LOG`,
 *   `BIRCH_LOG`, `SPRUCE_LOG`, `HAY_BALE`).
 * - Translucent blocks (`HONEY_BLOCK` with glowing amber core, `ICE`, `TINTED_GLASS`).
 * - Block-specific Pass 2 overrides (`OAK_TRAPDOOR`, `CACTUS`, `WHEAT_CROPS`, `MOSS_CARPET`).
 * - All 22 custom `BlockShape` builders (`fence`, `fence_gate`, `pane`, `ladder`, `rail`,
 *   `lantern`, `bed`, `campfire`, `cauldron`, `lectern`, `anvil`, `dripleaf`, `daylight`,
 *   `brewing_stand`, `farmland`, `fire`, `lichen`, `azalea`, `tripwire_hook`, `tripwire`,
 *   `composter`, `sculk_sensor`).
 */

import {
  BlockId,
  TextureId,
  getBlockDef,
  getBlockLightEmission,
  type BlockDef,
} from './BlockRegistry';
import {
  FACE_TO_DIR6,
  OPPOSITE_DIR,
  emitFacetQuad,
  emitHorizBox,
  emitOriented6DirBox,
  emitTranslucentCoreBlock,
  emitTranslucentCube,
  fastIsOpaque,
  registerCustomBlockBuilder,
  registerCustomShape,
  registerDirectionalOpaqueBlock,
  registerTranslucentBlock,
  type CustomBlockContext,
  type DirectionalOpaqueFaceResult,
  type MeshBuilder,
  type Vec3Tuple,
} from './GreedyMesher';

let extraShapesRegistered = false;

/** Returns normalized `[sky, block]` light sampled at local `(lx, ly, lz)` with optional brightest-neighbor lift. */
function sampleLocalLight(
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  minEmit = 0,
): [number, number] {
  const b = ctx.getLocalLightByte(lx, ly, lz);
  const sky = ((b >> 4) & 0x0f) / 15;
  const blk = Math.max((b & 0x0f) / 15, minEmit / 15);
  return [sky, blk];
}

/** Samples brightest cardinal neighbor light so non-opaque solid-ish blocks (cauldron/anvil/composter) aren't dark. */
function sampleBrightNeighborLight(
  ctx: CustomBlockContext,
  lx: number,
  ly: number,
  lz: number,
  minEmit = 0,
): [number, number] {
  let [bestSky, bestBlk] = sampleLocalLight(ctx, lx, ly, lz, minEmit);
  const offs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const;
  for (let i = 0; i < 6; i++) {
    const nl = ctx.getLocalLightByte(lx + offs[i][0], ly + offs[i][1], lz + offs[i][2]);
    const s = ((nl >> 4) & 0x0f) / 15;
    const bl = (nl & 0x0f) / 15;
    if (s > bestSky) bestSky = s;
    if (bl > bestBlk) bestBlk = bl;
  }
  return [bestSky, bestBlk];
}

/** Rotates a canonical horizontal local point `(rx, y, rz)` (facing=0 North `-Z`) around voxel center `(0.5, 0.5)`. */
function rotateHorizPoint(
  lx: number,
  ly: number,
  lz: number,
  facing: number,
  rx: number,
  y: number,
  rz: number,
): Vec3Tuple {
  switch (facing & 3) {
    case 0: // North (-Z)
      return [lx + rx, ly + y, lz + rz];
    case 1: // East (+X)
      return [lx + (1 - rz), ly + y, lz + rx];
    case 2: // South (+Z)
      return [lx + (1 - rx), ly + y, lz + (1 - rz)];
    case 3: // West (-X)
    default:
      return [lx + rz, ly + y, lz + (1 - rx)];
  }
}

/** Emits a double-sided crossed diagonal curtain (two X-shaped sheets with tiny separation to avoid Z-fighting). */
function emitCrossCurtain(
  builder: MeshBuilder,
  lx: number,
  ly: number,
  lz: number,
  tex: number,
  sky: number,
  blk: number,
  ao: number,
  inset = 0.14,
  y0 = 0,
  y1 = 1,
  r = 1,
  g = 1,
  b = 1,
): void {
  const xA = lx + inset;
  const xB = lx + 1 - inset;
  const zA = lz + inset;
  const zB = lz + 1 - inset;
  const yb = ly + y0;
  const yt = ly + y1;
  emitFacetQuad(builder, [xA, yb, zA], [xB, yb, zB], [xB, yt, zB], [xA, yt, zA], 0, 0, 1, 1, tex, sky, blk, ao, r, g, b);
  emitFacetQuad(builder, [xB, yb, zA], [xA, yb, zB], [xA, yt, zB], [xB, yt, zA], 0, 0, 1, 1, tex, sky, blk, ao, r, g, b);
}

/** Helper to check if a fence connects to neighbor block ID. */
function connectsToFence(nId: number): boolean {
  if (nId === BlockId.AIR) return false;
  if (nId === BlockId.OAK_FENCE || nId === BlockId.OAK_FENCE_GATE) return true;
  return fastIsOpaque(nId) !== 0;
}

/** Helper to check if a glass pane / iron bars connects to neighbor block ID. */
function connectsToPane(nId: number): boolean {
  if (nId === BlockId.AIR) return false;
  if (
    nId === BlockId.GLASS_PANE ||
    nId === BlockId.IRON_BARS ||
    nId === BlockId.GLASS ||
    nId === BlockId.TINTED_GLASS
  ) {
    return true;
  }
  return fastIsOpaque(nId) !== 0;
}

/** Helper for 3-axis pillar blocks (Logs, Hay Bale): `meta & 3`: 0=Y, 1=X, 2=Z. */
function resolvePillarAxisFace(
  meta: number,
  faceIdx: number,
  endTex: TextureId,
  sideTex: TextureId,
): DirectionalOpaqueFaceResult {
  const axis = meta & 3;
  // faceIdx: 0=+X, 1=-X, 2=+Y, 3=-Y, 4=+Z, 5=-Z
  const isEnd =
    axis === 1
      ? faceIdx === 0 || faceIdx === 1
      : axis === 2
        ? faceIdx === 4 || faceIdx === 5
        : faceIdx === 2 || faceIdx === 3;
  return { tex: isEnd ? endTex : sideTex, emit: 0, uvRot: 0 };
}

/** Helper for 4-dir horizontal-front opaque blocks (Furnaces, Pumpkins, Trapped Chest). */
function resolveHorizFrontFace(
  meta: number,
  faceIdx: number,
  frontTex: TextureId,
  sideTex: TextureId,
  topTex: TextureId,
  bottomTex: TextureId,
  emit = 0,
): DirectionalOpaqueFaceResult {
  const faceDir6 = FACE_TO_DIR6[faceIdx];
  if (faceDir6 === 4) return { tex: topTex, emit, uvRot: 0 };
  if (faceDir6 === 5) return { tex: bottomTex, emit, uvRot: 0 };
  const frontDir = meta & 3;
  if (faceDir6 === frontDir) return { tex: frontTex, emit, uvRot: 0 };
  return { tex: sideTex, emit, uvRot: 0 };
}

/**
 * Registers all MC 1.17 directional opaque face resolvers, translucent overrides,
 * block-specific Pass 2 builders, and 22 custom `BlockShape` builders with `GreedyMesher`.
 * Safe to call multiple times (idempotent).
 */
export function registerExtraBlockShapes(): void {
  if (extraShapesRegistered) return;
  extraShapesRegistered = true;

  // =========================================================================
  // 1. Directional & Lit Opaque Cubes (Pass 1 Greedy Mesher)
  // =========================================================================

  // Dispenser & Dropper (6-dir facing in meta & 7)
  const resolve6DirMachine = (
    frontTex: TextureId,
  ) => (
    _blockId: number,
    meta: number,
    faceIdx: number,
  ): DirectionalOpaqueFaceResult => {
    const frontDir = (meta & 7) <= 5 ? (meta & 7) : 0;
    const faceDir6 = FACE_TO_DIR6[faceIdx];
    if (faceDir6 === frontDir) {
      return { tex: frontTex, emit: 0, uvRot: 0 };
    }
    if (frontDir < 4 && (faceDir6 === 4 || faceDir6 === 5)) {
      return { tex: TextureId.FURNACE_TOP, emit: 0, uvRot: 0 };
    }
    if (frontDir >= 4 && faceDir6 === OPPOSITE_DIR[frontDir]) {
      return { tex: TextureId.FURNACE_TOP, emit: 0, uvRot: 0 };
    }
    return { tex: TextureId.FURNACE_SIDE, emit: 0, uvRot: 0 };
  };

  registerDirectionalOpaqueBlock(BlockId.DISPENSER, resolve6DirMachine(TextureId.DISPENSER_FRONT));
  registerDirectionalOpaqueBlock(BlockId.DROPPER, resolve6DirMachine(TextureId.DROPPER_FRONT));

  // Barrel (6-dir facing in meta & 7, default 4=Up)
  registerDirectionalOpaqueBlock(BlockId.BARREL, (_id, meta, faceIdx) => {
    const raw = meta & 7;
    const frontDir = raw <= 5 ? raw : 4;
    const backDir = OPPOSITE_DIR[frontDir];
    const faceDir6 = FACE_TO_DIR6[faceIdx];
    if (faceDir6 === frontDir) return { tex: TextureId.BARREL_TOP, emit: 0, uvRot: 0 };
    if (faceDir6 === backDir) return { tex: TextureId.BARREL_BOTTOM, emit: 0, uvRot: 0 };
    return { tex: TextureId.BARREL_SIDE, emit: 0, uvRot: 0 };
  });

  // Trapped Chest (4-dir horizontal facing)
  registerDirectionalOpaqueBlock(BlockId.TRAPPED_CHEST, (_id, meta, faceIdx) =>
    resolveHorizFrontFace(
      meta,
      faceIdx,
      TextureId.TRAPPED_CHEST_FRONT,
      TextureId.CHEST_SIDE,
      TextureId.CHEST_TOP,
      TextureId.CHEST_TOP,
      0,
    ),
  );

  // Furnaces (4-dir horizontal facing, lit when (meta & 8) !== 0 -> emit 13!)
  registerDirectionalOpaqueBlock(BlockId.FURNACE, (_id, meta, faceIdx) => {
    const lit = (meta & 0x08) !== 0;
    return resolveHorizFrontFace(
      meta,
      faceIdx,
      lit ? TextureId.FURNACE_FRONT_ON : TextureId.FURNACE_FRONT_OFF,
      TextureId.FURNACE_SIDE,
      TextureId.FURNACE_TOP,
      TextureId.FURNACE_TOP,
      lit ? 13 : 0,
    );
  });

  registerDirectionalOpaqueBlock(BlockId.BLAST_FURNACE, (_id, meta, faceIdx) => {
    const lit = (meta & 0x08) !== 0;
    return resolveHorizFrontFace(
      meta,
      faceIdx,
      TextureId.BLAST_FURNACE_FRONT,
      TextureId.FURNACE_SIDE,
      TextureId.SMOOTH_STONE,
      TextureId.SMOOTH_STONE,
      lit ? 13 : 0,
    );
  });

  registerDirectionalOpaqueBlock(BlockId.SMOKER, (_id, meta, faceIdx) => {
    const lit = (meta & 0x08) !== 0;
    return resolveHorizFrontFace(
      meta,
      faceIdx,
      TextureId.SMOKER_FRONT,
      TextureId.FURNACE_SIDE,
      TextureId.FURNACE_TOP,
      TextureId.OAK_PLANKS,
      lit ? 13 : 0,
    );
  });

  // Pumpkin & Jack o'Lantern (4-dir horizontal facing)
  registerDirectionalOpaqueBlock(BlockId.PUMPKIN, (_id, meta, faceIdx) =>
    resolveHorizFrontFace(
      meta,
      faceIdx,
      TextureId.PUMPKIN_FACE,
      TextureId.PUMPKIN_SIDE,
      TextureId.PUMPKIN_TOP,
      TextureId.PUMPKIN_TOP,
      0,
    ),
  );

  registerDirectionalOpaqueBlock(BlockId.JACK_O_LANTERN, (_id, meta, faceIdx) =>
    resolveHorizFrontFace(
      meta,
      faceIdx,
      TextureId.JACK_O_LANTERN_FACE,
      TextureId.PUMPKIN_SIDE,
      TextureId.PUMPKIN_TOP,
      TextureId.PUMPKIN_TOP,
      15,
    ),
  );

  // Pillar Axis Blocks (Logs & Hay Bale: meta & 3 -> 0=Y, 1=X, 2=Z)
  registerDirectionalOpaqueBlock(BlockId.OAK_LOG, (_id, meta, faceIdx) =>
    resolvePillarAxisFace(meta, faceIdx, TextureId.OAK_LOG_TOP, TextureId.OAK_LOG_SIDE),
  );
  registerDirectionalOpaqueBlock(BlockId.BIRCH_LOG, (_id, meta, faceIdx) =>
    resolvePillarAxisFace(meta, faceIdx, TextureId.BIRCH_LOG_TOP, TextureId.BIRCH_LOG_SIDE),
  );
  registerDirectionalOpaqueBlock(BlockId.SPRUCE_LOG, (_id, meta, faceIdx) =>
    resolvePillarAxisFace(meta, faceIdx, TextureId.SPRUCE_LOG_TOP, TextureId.SPRUCE_LOG_SIDE),
  );
  registerDirectionalOpaqueBlock(BlockId.HAY_BALE, (_id, meta, faceIdx) =>
    resolvePillarAxisFace(meta, faceIdx, TextureId.HAY_BALE_TOP, TextureId.HAY_BALE_SIDE),
  );

  // =========================================================================
  // 2. Translucent Blocks (Pass 3: Honey Block, Ice, Tinted Glass)
  // =========================================================================

  registerTranslucentBlock(BlockId.HONEY_BLOCK, (ctx, lx, ly, lz, blockId) => {
    emitTranslucentCoreBlock(ctx, lx, ly, lz, blockId, TextureId.HONEY_BLOCK, 1.0, 0.88, 0.48, 0.16);
    return true;
  });

  registerTranslucentBlock(BlockId.ICE, (ctx, lx, ly, lz, blockId, _meta, def) => {
    emitTranslucentCube(ctx, lx, ly, lz, blockId, def, true);
    return true;
  });

  registerTranslucentBlock(BlockId.TINTED_GLASS, (ctx, lx, ly, lz, blockId, _meta, def) => {
    emitTranslucentCube(ctx, lx, ly, lz, blockId, def, true);
    return true;
  });

  // =========================================================================
  // 3. Block-Specific Pass 2 Overrides (Oak Trapdoor, Cactus, Wheat, Moss Carpet)
  // =========================================================================

  registerCustomBlockBuilder(BlockId.OAK_TRAPDOOR, (ctx, lx, ly, lz, _id, meta) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const open = (meta & 0x04) !== 0;
    const isTop = (meta & 0x08) !== 0;
    const tex = TextureId.OAK_TRAPDOOR;

    if (!open) {
      const y0 = isTop ? 13 / 16 : 0;
      const y1 = isTop ? 1.0 : 3 / 16;
      ctx.builder.emitBox(lx, ly + y0, lz, lx + 1, ly + y1, lz + 1, tex, tex, tex, sky, blk, 0.95);
    } else {
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 0, 13 / 16, 1, 1, 1, tex, tex, tex, sky, blk, 0.95);
    }
  });

  registerCustomBlockBuilder(BlockId.CACTUS, (ctx, lx, ly, lz) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const inset = 1 / 16;
    let skipMask = 0;
    if (ctx.getLocalBlock(lx, ly + 1, lz) === BlockId.CACTUS) skipMask |= 4;
    if (ctx.getLocalBlock(lx, ly - 1, lz) === BlockId.CACTUS) skipMask |= 8;
    ctx.builder.emitBox(
      lx + inset, ly, lz + inset,
      lx + 1 - inset, ly + 1, lz + 1 - inset,
      TextureId.CACTUS_TOP, TextureId.CACTUS_TOP, TextureId.CACTUS_SIDE,
      sky, blk, 0.95,
      0, 0, 1, 1,
      0, 0, ly, 1, 1, 1, -1, skipMask,
    );
  });

  registerCustomBlockBuilder(BlockId.WHEAT_CROPS, (ctx, lx, ly, lz, _id, meta) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const age = meta & 7;
    const stage = Math.min(3, age >> 1);
    const tex = TextureId.WHEAT_STAGE_0 + stage;
    const h = 0.32 + (age / 7) * 0.68;
    const yb = ly - 0.04; // Rooted neatly into 15/16 farmland top
    const yt = yb + h;
    // 4-blade authentic MC crop grid (# pattern)
    const o1 = 0.25;
    const o2 = 0.75;
    emitFacetQuad(ctx.builder, [lx + o1, yb, lz], [lx + o1, yb, lz + 1], [lx + o1, yt, lz + 1], [lx + o1, yt, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    emitFacetQuad(ctx.builder, [lx + o2, yb, lz], [lx + o2, yb, lz + 1], [lx + o2, yt, lz + 1], [lx + o2, yt, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    emitFacetQuad(ctx.builder, [lx, yb, lz + o1], [lx + 1, yb, lz + o1], [lx + 1, yt, lz + o1], [lx, yt, lz + o1], 0, 0, 1, 1, tex, sky, blk, 0.96);
    emitFacetQuad(ctx.builder, [lx, yb, lz + o2], [lx + 1, yb, lz + o2], [lx + 1, yt, lz + o2], [lx, yt, lz + o2], 0, 0, 1, 1, tex, sky, blk, 0.96);
  });

  registerCustomBlockBuilder(BlockId.MOSS_CARPET, (ctx, lx, ly, lz) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const tex = TextureId.MOSS_BLOCK;
    ctx.builder.emitBox(
      lx, ly, lz,
      lx + 1, ly + 1 / 16, lz + 1,
      tex, tex, tex,
      sky, blk, 0.96,
      0, 0, 1, 1,
    );
  });

  // =========================================================================
  // 4. All 22 Custom BlockShape Builders (Pass 2)
  // =========================================================================

  // 1) 'fence' — central post + neighbor-connecting twin rails
  registerCustomShape('fence', (ctx, lx, ly, lz, _id, _meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const tex = def.textures.side;
    // Central post (6/16..10/16)
    ctx.builder.emitBox(
      lx + 6 / 16, ly, lz + 6 / 16,
      lx + 10 / 16, ly + 1, lz + 10 / 16,
      tex, tex, tex, sky, blk, 0.94,
    );
    const nN = connectsToFence(ctx.getLocalBlock(lx, ly, lz - 1));
    const nS = connectsToFence(ctx.getLocalBlock(lx, ly, lz + 1));
    const nE = connectsToFence(ctx.getLocalBlock(lx + 1, ly, lz));
    const nW = connectsToFence(ctx.getLocalBlock(lx - 1, ly, lz));

    const barYs: ReadonlyArray<[number, number]> = [
      [6 / 16, 9 / 16],
      [12 / 16, 15 / 16],
    ];
    for (const [y0, y1] of barYs) {
      if (nN) ctx.builder.emitBox(lx + 7 / 16, ly + y0, lz, lx + 9 / 16, ly + y1, lz + 6 / 16, tex, tex, tex, sky, blk, 0.93);
      if (nS) ctx.builder.emitBox(lx + 7 / 16, ly + y0, lz + 10 / 16, lx + 9 / 16, ly + y1, lz + 1, tex, tex, tex, sky, blk, 0.93);
      if (nE) ctx.builder.emitBox(lx + 10 / 16, ly + y0, lz + 7 / 16, lx + 1, ly + y1, lz + 9 / 16, tex, tex, tex, sky, blk, 0.93);
      if (nW) ctx.builder.emitBox(lx, ly + y0, lz + 7 / 16, lx + 6 / 16, ly + y1, lz + 9 / 16, tex, tex, tex, sky, blk, 0.93);
    }
  });

  // 2) 'fence_gate' — twin side posts + hinged double gate leaves (open when meta & 4)
  registerCustomShape('fence_gate', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const open = (meta & 0x04) !== 0;
    const tex = def.textures.side;

    // Left & right gate posts (canonical span along X at rz = 7/16..9/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 5 / 16, 7 / 16, 2 / 16, 1, 9 / 16, tex, tex, tex, sky, blk, 0.94);
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 14 / 16, 5 / 16, 7 / 16, 1, 1, 9 / 16, tex, tex, tex, sky, blk, 0.94);

    if (!open) {
      // Closed double gate panels meeting in center
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 2 / 16, 6 / 16, 7 / 16, 14 / 16, 9 / 16, 9 / 16, tex, tex, tex, sky, blk, 0.95);
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 2 / 16, 12 / 16, 7 / 16, 14 / 16, 15 / 16, 9 / 16, tex, tex, tex, sky, blk, 0.95);
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 6 / 16, 6 / 16, 7 / 16, 10 / 16, 15 / 16, 9 / 16, tex, tex, tex, sky, blk, 0.95);
    } else {
      // Swung open 90° outward along -Z
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 6 / 16, 1 / 16, 2 / 16, 15 / 16, 7 / 16, tex, tex, tex, sky, blk, 0.95);
      emitHorizBox(ctx.builder, lx, ly, lz, facing, 14 / 16, 6 / 16, 1 / 16, 1, 15 / 16, 7 / 16, tex, tex, tex, sky, blk, 0.95);
    }
  });

  // 3) 'pane' — Glass Pane & Iron Bars auto-connecting thin walls
  registerCustomShape('pane', (ctx, lx, ly, lz, _id, _meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const tex = def.textures.side;
    const nN = connectsToPane(ctx.getLocalBlock(lx, ly, lz - 1));
    const nS = connectsToPane(ctx.getLocalBlock(lx, ly, lz + 1));
    const nE = connectsToPane(ctx.getLocalBlock(lx + 1, ly, lz));
    const nW = connectsToPane(ctx.getLocalBlock(lx - 1, ly, lz));

    // Central post (7/16..9/16)
    ctx.builder.emitBox(
      lx + 7 / 16, ly, lz + 7 / 16,
      lx + 9 / 16, ly + 1, lz + 9 / 16,
      tex, tex, tex, sky, blk, 0.98,
      7 / 16, 0, 9 / 16, 1,
    );

    if (nN) {
      ctx.builder.emitBox(lx + 7 / 16, ly, lz, lx + 9 / 16, ly + 1, lz + 7 / 16, tex, tex, tex, sky, blk, 0.98, 0, 0, 7 / 16, 1);
    }
    if (nS) {
      ctx.builder.emitBox(lx + 7 / 16, ly, lz + 9 / 16, lx + 9 / 16, ly + 1, lz + 1, tex, tex, tex, sky, blk, 0.98, 9 / 16, 0, 1, 1);
    }
    if (nE) {
      ctx.builder.emitBox(lx + 9 / 16, ly, lz + 7 / 16, lx + 1, ly + 1, lz + 9 / 16, tex, tex, tex, sky, blk, 0.98, 9 / 16, 0, 1, 1);
    }
    if (nW) {
      ctx.builder.emitBox(lx, ly, lz + 7 / 16, lx + 7 / 16, ly + 1, lz + 9 / 16, tex, tex, tex, sky, blk, 0.98, 0, 0, 7 / 16, 1);
    }
  });

  // 4) 'ladder' — thin wall-mounted ladder against the back face of `facing`
  registerCustomShape('ladder', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const tex = def.textures.side;
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      0, 0, 14.5 / 16,
      1, 1, 1,
      tex, tex, tex,
      sky, blk, 0.96,
    );
  });

  // 5) 'rail' — flat, sloped (ascending), and curved Minecart rails + powered glow
  registerCustomShape('rail', (ctx, lx, ly, lz, blockId, meta, def) => {
    const [sky, blkRaw] = sampleLocalLight(ctx, lx, ly, lz);
    const isRegular = blockId === BlockId.RAIL;
    const powered = !isRegular && (meta & 0x08) !== 0;
    const shape = isRegular ? meta & 0x0f : meta & 0x07;

    let tex = def.textures.side;
    if (blockId === BlockId.POWERED_RAIL) {
      tex = powered ? TextureId.POWERED_RAIL_ON : TextureId.POWERED_RAIL_OFF;
    }
    const blk = powered ? Math.max(blkRaw, 0.55) : blkRaw;
    const yFlat = ly + 0.0625;

    // 0: flat N-S, 1: flat E-W, 2..5: ascending E/W/N/S, 6..9: curves SE/SW/NW/NE
    if (shape === 2) {
      // Ascending East (+X)
      emitFacetQuad(ctx.builder, [lx, yFlat, lz], [lx, yFlat, lz + 1], [lx + 1, yFlat + 1, lz + 1], [lx + 1, yFlat + 1, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    } else if (shape === 3) {
      // Ascending West (-X)
      emitFacetQuad(ctx.builder, [lx, yFlat + 1, lz], [lx, yFlat + 1, lz + 1], [lx + 1, yFlat, lz + 1], [lx + 1, yFlat, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    } else if (shape === 4) {
      // Ascending North (-Z)
      emitFacetQuad(ctx.builder, [lx, yFlat + 1, lz], [lx, yFlat, lz + 1], [lx + 1, yFlat, lz + 1], [lx + 1, yFlat + 1, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    } else if (shape === 5) {
      // Ascending South (+Z)
      emitFacetQuad(ctx.builder, [lx, yFlat, lz], [lx, yFlat + 1, lz + 1], [lx + 1, yFlat + 1, lz + 1], [lx + 1, yFlat, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    } else if (shape === 1) {
      // Flat E-W (rotated 90°)
      emitFacetQuad(ctx.builder, [lx, yFlat, lz + 1], [lx + 1, yFlat, lz + 1], [lx + 1, yFlat, lz], [lx, yFlat, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    } else if (shape >= 6 && shape <= 9) {
      // Curved rail (6=SE, 7=SW, 8=NW, 9=NE): sweeping quarter-circle wooden ties & twin iron rails
      // Pivot corner (cx, cz) and angular sweep [a0..a1] connecting the exact two adjacent edges!
      let cx = 1;
      let cz = 1;
      let a0 = Math.PI;
      let a1 = Math.PI * 1.5;
      if (shape === 6) {
        // SE (+Z & +X): corner (1, 1), angle PI (-X -> edge +Z) to 1.5*PI (-Z -> edge +X)
        cx = 1; cz = 1; a0 = Math.PI; a1 = Math.PI * 1.5;
      } else if (shape === 7) {
        // SW (+Z & -X): corner (0, 1), angle 1.5*PI (-Z -> edge -X) to 2*PI (+X -> edge +Z)
        cx = 0; cz = 1; a0 = Math.PI * 1.5; a1 = Math.PI * 2.0;
      } else if (shape === 8) {
        // NW (-Z & -X): corner (0, 0), angle 0 (+X -> edge -Z) to 0.5*PI (+Z -> edge -X)
        cx = 0; cz = 0; a0 = 0; a1 = Math.PI * 0.5;
      } else {
        // NE (-Z & +X): corner (1, 0), angle 0.5*PI (+Z -> edge +X) to PI (-X -> edge -Z)
        cx = 1; cz = 0; a0 = Math.PI * 0.5; a1 = Math.PI;
      }

      const pt = (r: number, ang: number, y: number): Vec3Tuple => [
        lx + cx + Math.cos(ang) * r,
        y,
        lz + cz + Math.sin(ang) * r,
      ];

      // 4 angled oak crossties fanned cleanly across the 90° bend
      const yTie = ly + 0.036;
      const tieHalfAng = 0.075;
      for (let k = 0; k < 4; k++) {
        const ang = a0 + ((k + 0.5) / 4) * (a1 - a0);
        const p0 = pt(0.08, ang - tieHalfAng, yTie);
        const p1 = pt(0.92, ang - tieHalfAng, yTie);
        const p2 = pt(0.92, ang + tieHalfAng, yTie);
        const p3 = pt(0.08, ang + tieHalfAng, yTie);
        emitFacetQuad(ctx.builder, p0, p3, p2, p1, 0, 0, 1, 0.25, TextureId.OAK_PLANKS, sky, blk, 0.92);
      }

      // Twin concentric curved iron rail bands (r = 0.18..0.28 inner & 0.72..0.82 outer — flush w/ straight rails!)
      const yRail = ly + 0.068;
      const segs = 4;
      const railBands: ReadonlyArray<[number, number]> = [
        [0.18, 0.28],
        [0.72, 0.82],
      ];
      for (let bi = 0; bi < railBands.length; bi++) {
        const [rIn, rOut] = railBands[bi];
        for (let s = 0; s < segs; s++) {
          const t0 = a0 + (s / segs) * (a1 - a0);
          const t1 = a0 + ((s + 1) / segs) * (a1 - a0);
          const p0 = pt(rIn, t0, yRail);
          const p1 = pt(rOut, t0, yRail);
          const p2 = pt(rOut, t1, yRail);
          const p3 = pt(rIn, t1, yRail);
          emitFacetQuad(ctx.builder, p0, p3, p2, p1, 0.2, 0.2, 0.8, 0.8, TextureId.IRON_BLOCK, sky, blk, 0.98);
        }
      }
    } else {
      // Default 0: Flat N-S
      emitFacetQuad(ctx.builder, [lx, yFlat, lz], [lx, yFlat, lz + 1], [lx + 1, yFlat, lz + 1], [lx + 1, yFlat, lz], 0, 0, 1, 1, tex, sky, blk, 0.96);
    }
  });

  // 6) 'lantern' — standing or ceiling-hung forged lantern with luminous core & chain
  registerCustomShape('lantern', (ctx, lx, ly, lz, blockId, meta, def) => {
    const emit = getBlockLightEmission(blockId, meta);
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz, emit);
    const hanging = (meta & 1) !== 0;
    const tex = def.textures.side;
    const yBase = hanging ? 1.5 / 16 : 0;

    // Lantern glass/iron body (6×7 px = 5/16..11/16, y = yBase..yBase+7/16)
    ctx.builder.emitBox(
      lx + 5 / 16, ly + yBase, lz + 5 / 16,
      lx + 11 / 16, ly + yBase + 7 / 16, lz + 11 / 16,
      tex, tex, tex, sky, Math.max(blk, 0.92), 1.0,
    );
    // Forged upper collar cap (6/16..10/16, +2/16 tall)
    ctx.builder.emitBox(
      lx + 6 / 16, ly + yBase + 7 / 16, lz + 6 / 16,
      lx + 10 / 16, ly + yBase + 9 / 16, lz + 10 / 16,
      tex, tex, tex, sky, blk, 0.96,
      0.1, 0.0, 0.9, 0.2,
    );
    // Iron top ring or hanging chain to ceiling
    if (hanging) {
      ctx.builder.emitBox(
        lx + 7.2 / 16, ly + yBase + 9 / 16, lz + 7.2 / 16,
        lx + 8.8 / 16, ly + 1.0, lz + 8.8 / 16,
        TextureId.IRON_BARS, TextureId.IRON_BARS, TextureId.IRON_BARS,
        sky, blk, 0.9,
      );
    } else {
      ctx.builder.emitBox(
        lx + 6.8 / 16, ly + yBase + 9 / 16, lz + 6.8 / 16,
        lx + 9.2 / 16, ly + yBase + 11 / 16, lz + 9.2 / 16,
        TextureId.IRON_BARS, TextureId.IRON_BARS, TextureId.IRON_BARS,
        sky, blk, 0.92,
      );
    }
  });

  // 7) 'bed' — 4 corner wooden legs + mattress + crimson blanket + raised cream pillow
  registerCustomShape('bed', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const isHead = (meta & 0x08) !== 0;
    const isFoot = (meta & 0x10) !== 0;
    const topTex = def.textures.top;
    const headTex = def.textures.side;
    const woodTex = def.textures.bottom;

    // 4 short oak legs (y = 0..3/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 0, 0, 3 / 16, 3 / 16, 3 / 16, woodTex, woodTex, woodTex, sky, blk, 0.9);
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 13 / 16, 0, 0, 1, 3 / 16, 3 / 16, woodTex, woodTex, woodTex, sky, blk, 0.9);
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 0, 13 / 16, 3 / 16, 3 / 16, 1, woodTex, woodTex, woodTex, sky, blk, 0.9);
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 13 / 16, 0, 13 / 16, 1, 3 / 16, 1, woodTex, woodTex, woodTex, sky, blk, 0.9);

    // Bed mattress body (y = 3/16..9/16)
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      0, 3 / 16, 0,
      1, 9 / 16, 1,
      isHead ? headTex : topTex, woodTex, topTex,
      sky, blk, 0.96,
    );

    // Raised cozy white pillow on head half (or single-voxel bed when neither flag set)
    if (isHead || !isFoot) {
      emitHorizBox(
        ctx.builder, lx, ly, lz, facing,
        2 / 16, 9 / 16, 1 / 16,
        14 / 16, 11 / 16, 6 / 16,
        TextureId.WHITE_WOOL, TextureId.WHITE_WOOL, TextureId.WHITE_WOOL,
        sky, blk, 0.98,
      );
    }
  });

  // 8) 'campfire' — crossed timber logs + glowing coal bed + flames when lit ((meta & 4) === 0)
  registerCustomShape('campfire', (ctx, lx, ly, lz, blockId, meta) => {
    const lit = (meta & 0x04) === 0;
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz, lit ? getBlockLightEmission(blockId, meta) : 0);
    const logTex = TextureId.CAMPFIRE_LOG;

    // Lower pair of logs (along X)
    ctx.builder.emitBox(lx, ly, lz + 1 / 16, lx + 1, ly + 4 / 16, lz + 5 / 16, logTex, logTex, logTex, sky, blk, 0.92);
    ctx.builder.emitBox(lx, ly, lz + 11 / 16, lx + 1, ly + 4 / 16, lz + 15 / 16, logTex, logTex, logTex, sky, blk, 0.92);
    // Upper pair of logs (along Z)
    ctx.builder.emitBox(lx + 1 / 16, ly + 3 / 16, lz, lx + 5 / 16, ly + 7 / 16, lz + 1, logTex, logTex, logTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx + 11 / 16, ly + 3 / 16, lz, lx + 15 / 16, ly + 7 / 16, lz + 1, logTex, logTex, logTex, sky, blk, 0.94);
    // Glowing ember ash bed in center
    ctx.builder.emitBox(
      lx + 4 / 16, ly, lz + 4 / 16,
      lx + 12 / 16, ly + 3 / 16, lz + 12 / 16,
      lit ? TextureId.LAVA : TextureId.COAL_BLOCK, TextureId.COAL_BLOCK, TextureId.COAL_BLOCK,
      sky, lit ? 1.0 : blk, 0.96,
    );
    // Blazing crossed campfire flames when lit
    if (lit) {
      emitCrossCurtain(ctx.builder, lx, ly, lz, TextureId.CAMPFIRE_FIRE, sky, 1.0, 1.0, 0.16, 0.18, 0.96);
    }
  });

  // 9) 'cauldron' — hollow cast-iron basin on 4 feet + Water/Lava/Powder Snow fill level
  registerCustomShape('cauldron', (ctx, lx, ly, lz, blockId, meta, def) => {
    const emit = getBlockLightEmission(blockId, meta);
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz, emit);
    const sideTex = def.textures.side;
    const topTex = def.textures.top;
    const t = 2 / 16;

    // 4 cast-iron corner legs (y = 0..3/16)
    ctx.builder.emitBox(lx, ly, lz, lx + 4 / 16, ly + 3 / 16, lz + 4 / 16, sideTex, sideTex, sideTex, sky, blk, 0.9);
    ctx.builder.emitBox(lx + 12 / 16, ly, lz, lx + 1, ly + 3 / 16, lz + 4 / 16, sideTex, sideTex, sideTex, sky, blk, 0.9);
    ctx.builder.emitBox(lx, ly, lz + 12 / 16, lx + 4 / 16, ly + 3 / 16, lz + 1, sideTex, sideTex, sideTex, sky, blk, 0.9);
    ctx.builder.emitBox(lx + 12 / 16, ly, lz + 12 / 16, lx + 1, ly + 3 / 16, lz + 1, sideTex, sideTex, sideTex, sky, blk, 0.9);
    // Basin bottom floor (y = 3/16..5/16)
    ctx.builder.emitBox(lx + t, ly + 3 / 16, lz + t, lx + 1 - t, ly + 5 / 16, lz + 1 - t, topTex, sideTex, sideTex, sky, blk, 0.88);
    // 4 hollow basin walls (y = 3/16..1.0)
    ctx.builder.emitBox(lx, ly + 3 / 16, lz, lx + 1, ly + 1, lz + t, topTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx, ly + 3 / 16, lz + 1 - t, lx + 1, ly + 1, lz + 1, topTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx, ly + 3 / 16, lz + t, lx + t, ly + 1, lz + 1 - t, topTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx + 1 - t, ly + 3 / 16, lz + t, lx + 1, ly + 1, lz + 1 - t, topTex, sideTex, sideTex, sky, blk, 0.94);

    // Optional inner fluid/snow fill
    const isLava = (meta & 0x0c) === 0x08 || meta === 4;
    const isSnow = (meta & 0x0c) === 0x0c;
    const waterLevel = !isLava && !isSnow ? meta & 0x03 : 0;

    if (isLava) {
      const fy = ly + 14 / 16;
      emitFacetQuad(ctx.builder, [lx + t, fy, lz + t], [lx + t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + t], 0.125, 0.125, 0.875, 0.875, TextureId.LAVA, sky, 1.0, 1.0);
    } else if (isSnow) {
      const snowLvl = (meta & 0x03) || 3;
      const fy = ly + 5 / 16 + (snowLvl / 3) * (9.5 / 16);
      emitFacetQuad(ctx.builder, [lx + t, fy, lz + t], [lx + t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + t], 0.125, 0.125, 0.875, 0.875, TextureId.POWDER_SNOW, sky, blk, 0.98);
    } else if (waterLevel > 0) {
      const fy = ly + 5 / 16 + (waterLevel / 3) * (9.5 / 16);
      emitFacetQuad(ctx.builder, [lx + t, fy, lz + t], [lx + t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + t], 0.125, 0.125, 0.875, 0.875, TextureId.WATER, sky, blk, 0.98);
    }
  });

  // 10) 'lectern' — timber plinth + pedestal column + angled desk (open book only when meta & 4!)
  registerCustomShape('lectern', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const hasBook = (meta & 0x04) !== 0;
    const topTex = def.textures.top;
    const sideTex = def.textures.side;
    const woodTex = def.textures.bottom;

    // Base plinth (y = 0..2/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 0, 0, 0, 1, 2 / 16, 1, woodTex, woodTex, sideTex, sky, blk, 0.92);
    // Central carved pedestal (y = 2/16..12/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 4 / 16, 2 / 16, 4 / 16, 12 / 16, 12 / 16, 12 / 16, woodTex, woodTex, sideTex, sky, blk, 0.94);
    // Sloped reading desk surface rising from front (rz=0, y=11/16) to rear (rz=1, y=15.5/16)
    // Empty lectern renders clean oak planks; when HAS_BOOK (meta & 4), renders open book pages on desk!
    const deskTex = hasBook ? topTex : woodTex;
    const pFL = rotateHorizPoint(lx, ly, lz, facing, 0, 11 / 16, 0.04);
    const pFR = rotateHorizPoint(lx, ly, lz, facing, 1, 11 / 16, 0.04);
    const pBR = rotateHorizPoint(lx, ly, lz, facing, 1, 15.5 / 16, 0.96);
    const pBL = rotateHorizPoint(lx, ly, lz, facing, 0, 15.5 / 16, 0.96);
    emitFacetQuad(ctx.builder, pFL, pBL, pBR, pFR, 0, 0, 1, 1, deskTex, sky, blk, 0.98);
    // Underside support lip so sloped desk reads as solid timber slab
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 0.02, 10 / 16, 0.06, 0.98, 12.5 / 16, 0.94, sideTex, woodTex, sideTex, sky, blk, 0.94);
  });

  // 11) 'anvil' — 4-tier forged dark-iron blacksmith anvil
  registerCustomShape('anvil', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const tex = def.textures.side;
    // Foot base (y = 0..4/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 2 / 16, 0, 2 / 16, 14 / 16, 4 / 16, 14 / 16, tex, tex, tex, sky, blk, 0.92);
    // Lower flange (y = 4/16..5/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 4 / 16, 4 / 16, 3 / 16, 12 / 16, 5 / 16, 13 / 16, tex, tex, tex, sky, blk, 0.93);
    // Narrow forged waist (y = 5/16..10/16)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 6 / 16, 5 / 16, 4 / 16, 10 / 16, 10 / 16, 12 / 16, tex, tex, tex, sky, blk, 0.94);
    // Heavy broad striking head (y = 10/16..1.0)
    emitHorizBox(ctx.builder, lx, ly, lz, facing, 3 / 16, 10 / 16, 0, 13 / 16, 1, 1, tex, tex, tex, sky, blk, 0.97);
  });

  // 12) 'dripleaf' — lush stem + broad leaf canopy on top segment (lower stacked segments render stem-only!)
  registerCustomShape('dripleaf', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const stemTex = def.textures.side;
    const topTex = def.textures.top;
    const isStemOnly = ctx.getLocalBlock(lx, ly + 1, lz) === BlockId.BIG_DRIPLEAF;

    // Vertical botanical stem toward rear (full height 0..1 when stacked below another BIG_DRIPLEAF)
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      6.5 / 16, 0, 10 / 16,
      9.5 / 16, isStemOnly ? 1.0 : 14 / 16, 13 / 16,
      stemTex, stemTex, stemTex, sky, blk, 0.92,
    );

    if (isStemOnly) return;

    const tilt = (meta >> 2) & 3; // 0=flat, 1=unstable, 2=partial, 3=full drop
    // Leaf canopy hinged near rz = 0.78, y = 0.92
    const tiltAngles = [0, 0.22, 0.62, 1.32] as const;
    const ang = tiltAngles[tilt];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const hingeZ = 0.82;
    const hingeY = 0.92;

    const leafPt = (rx: number, localFwd: number, thickOff = 0): Vec3Tuple => {
      // localFwd runs from -0.18 (behind hinge) to +0.82 (front tip toward -Z)
      const rz = hingeZ - localFwd * cosA + thickOff * sinA;
      const y = hingeY - localFwd * sinA + thickOff * cosA;
      return rotateHorizPoint(lx, ly, lz, facing, rx, y, rz);
    };

    // Upper broad leaf surface
    const tFL = leafPt(0.02, 0.82, 0.04);
    const tFR = leafPt(0.98, 0.82, 0.04);
    const tBR = leafPt(0.98, -0.16, 0.04);
    const tBL = leafPt(0.02, -0.16, 0.04);
    emitFacetQuad(ctx.builder, tFL, tBL, tBR, tFR, 0, 0, 1, 1, topTex, sky, blk, 0.98);

    // Front drooping leaf lip skirt
    const dFL = leafPt(0.02, 0.82, -0.16);
    const dFR = leafPt(0.98, 0.82, -0.16);
    emitFacetQuad(ctx.builder, dFL, tFL, tFR, dFR, 0, 0, 1, 0.25, topTex, sky, blk, 0.92);
  });

  // 13) 'daylight' — 3/8-height solar/lunar sensor slab
  registerCustomShape('daylight', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const inverted = (meta & 1) !== 0;
    const topTex = inverted ? TextureId.DAYLIGHT_INVERTED_TOP : TextureId.DAYLIGHT_TOP;
    ctx.builder.emitBox(
      lx, ly, lz,
      lx + 1, ly + 6 / 16, lz + 1,
      topTex, def.textures.bottom, def.textures.side,
      sky, blk, 0.95,
      0, 0, 1, 1,
    );
  });

  // 14) 'brewing_stand' — tripod stone pads + gleaming blaze rod + crossed potion arms
  registerCustomShape('brewing_stand', (ctx, lx, ly, lz, blockId, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz, getBlockLightEmission(blockId, meta));
    const tex = def.textures.side;
    const baseTex = TextureId.COBBLESTONE;

    // 3 stone feet pads
    ctx.builder.emitBox(lx + 1 / 16, ly, lz + 5 / 16, lx + 7 / 16, ly + 2 / 16, lz + 11 / 16, baseTex, baseTex, baseTex, sky, blk, 0.92);
    ctx.builder.emitBox(lx + 9 / 16, ly, lz + 1 / 16, lx + 15 / 16, ly + 2 / 16, lz + 7 / 16, baseTex, baseTex, baseTex, sky, blk, 0.92);
    ctx.builder.emitBox(lx + 9 / 16, ly, lz + 9 / 16, lx + 15 / 16, ly + 2 / 16, lz + 15 / 16, baseTex, baseTex, baseTex, sky, blk, 0.92);
    // Central blazing rod
    ctx.builder.emitBox(
      lx + 7 / 16, ly, lz + 7 / 16,
      lx + 9 / 16, ly + 14 / 16, lz + 9 / 16,
      tex, tex, tex, sky, Math.max(blk, 0.7), 0.98,
    );
    // Crossed flask-holder arms
    emitCrossCurtain(ctx.builder, lx, ly, lz, tex, sky, Math.max(blk, 0.45), 0.96, 0.12, 0.08, 0.88);
  });

  // 15) 'farmland' — 15/16-height tilled soil with dry vs hydrated moisture top
  registerCustomShape('farmland', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const wet = (meta & 7) > 0;
    const topTex = wet ? TextureId.FARMLAND_WET : TextureId.FARMLAND_DRY;
    ctx.builder.emitBox(
      lx, ly, lz,
      lx + 1, ly + 15 / 16, lz + 1,
      topTex, def.textures.bottom, def.textures.side,
      sky, blk, 0.94,
    );
  });

  // 16) 'fire' — blazing multi-plane flames (crossed center + 4 angled wall flames)
  registerCustomShape('fire', (ctx, lx, ly, lz) => {
    const tex = TextureId.FIRE;
    emitCrossCurtain(ctx.builder, lx, ly, lz, tex, 1.0, 1.0, 1.0, 0.12, 0, 0.96);
    // Outer tilted flame tongues leaning inward
    const e = 0.08;
    const lean = 0.24;
    emitFacetQuad(ctx.builder, [lx + e, ly, lz + e], [lx + 1 - e, ly, lz + e], [lx + 1 - lean, ly + 0.9, lz + lean], [lx + lean, ly + 0.9, lz + lean], 0, 0, 1, 1, tex, 1.0, 1.0, 1.0);
    emitFacetQuad(ctx.builder, [lx + 1 - e, ly, lz + 1 - e], [lx + e, ly, lz + 1 - e], [lx + lean, ly + 0.9, lz + 1 - lean], [lx + 1 - lean, ly + 0.9, lz + 1 - lean], 0, 0, 1, 1, tex, 1.0, 1.0, 1.0);
  });

  // 17) 'lichen' — thin glowing cave-wall / floor lichen sheets hugging adjacent solid faces
  registerCustomShape('lichen', (ctx, lx, ly, lz, blockId, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz, getBlockLightEmission(blockId, meta));
    const tex = def.textures.side;
    const eps = 0.035;
    let emitted = false;

    // Cling to any adjacent opaque face
    if (fastIsOpaque(ctx.getLocalBlock(lx, ly - 1, lz)) !== 0) {
      emitFacetQuad(ctx.builder, [lx, ly + eps, lz], [lx, ly + eps, lz + 1], [lx + 1, ly + eps, lz + 1], [lx + 1, ly + eps, lz], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (fastIsOpaque(ctx.getLocalBlock(lx, ly + 1, lz)) !== 0) {
      emitFacetQuad(ctx.builder, [lx, ly + 1 - eps, lz], [lx + 1, ly + 1 - eps, lz], [lx + 1, ly + 1 - eps, lz + 1], [lx, ly + 1 - eps, lz + 1], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz - 1)) !== 0) {
      emitFacetQuad(ctx.builder, [lx, ly, lz + eps], [lx + 1, ly, lz + eps], [lx + 1, ly + 1, lz + eps], [lx, ly + 1, lz + eps], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (fastIsOpaque(ctx.getLocalBlock(lx, ly, lz + 1)) !== 0) {
      emitFacetQuad(ctx.builder, [lx + 1, ly, lz + 1 - eps], [lx, ly, lz + 1 - eps], [lx, ly + 1, lz + 1 - eps], [lx + 1, ly + 1, lz + 1 - eps], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (fastIsOpaque(ctx.getLocalBlock(lx - 1, ly, lz)) !== 0) {
      emitFacetQuad(ctx.builder, [lx + eps, ly, lz + 1], [lx + eps, ly, lz], [lx + eps, ly + 1, lz], [lx + eps, ly + 1, lz + 1], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (fastIsOpaque(ctx.getLocalBlock(lx + 1, ly, lz)) !== 0) {
      emitFacetQuad(ctx.builder, [lx + 1 - eps, ly, lz], [lx + 1 - eps, ly, lz + 1], [lx + 1 - eps, ly + 1, lz + 1], [lx + 1 - eps, ly + 1, lz], 0, 0, 1, 1, tex, sky, blk, 0.98);
      emitted = true;
    }
    if (!emitted) {
      // Floor fallback if isolated
      emitFacetQuad(ctx.builder, [lx, ly + eps, lz], [lx, ly + eps, lz + 1], [lx + 1, ly + eps, lz + 1], [lx + 1, ly + eps, lz], 0, 0, 1, 1, tex, sky, blk, 0.98);
    }
  });

  // 18) 'azalea' — woody lower trunk + lush boxy flowering/leafy upper crown
  registerCustomShape('azalea', (ctx, lx, ly, lz, _id, _meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    // Woody stem (y = 0..8/16)
    ctx.builder.emitBox(
      lx + 6 / 16, ly, lz + 6 / 16,
      lx + 10 / 16, ly + 8 / 16, lz + 10 / 16,
      def.textures.bottom, def.textures.bottom, def.textures.bottom,
      sky, blk, 0.9,
    );
    // Lush overhanging bush crown (y = 8/16..1.0)
    ctx.builder.emitBox(
      lx, ly + 8 / 16, lz,
      lx + 1, ly + 1, lz + 1,
      def.textures.top, def.textures.side, def.textures.side,
      sky, blk, 0.96,
      0, 0, 1, 1,
    );
  });

  // 19) 'tripwire_hook' — wall oak bracket + iron latch arm + tension ring + taut lead-in cord when attached!
  registerCustomShape('tripwire_hook', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blkRaw] = sampleLocalLight(ctx, lx, ly, lz);
    const facing = meta & 3;
    const attached = (meta & 0x04) !== 0;
    const powered = (meta & 0x08) !== 0;
    const blk = powered ? Math.max(blkRaw, 0.45) : blkRaw;
    const tex = def.textures.side;

    // Wall oak base plate (against +Z wall in canonical facing=0 North)
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      6 / 16, 2 / 16, 14 / 16,
      10 / 16, 10 / 16, 1,
      TextureId.OAK_PLANKS, TextureId.OAK_PLANKS, TextureId.OAK_PLANKS,
      sky, blk, 0.94,
    );
    // Protruding iron lever & ring (drops lower when attached/triggered)
    const armY = powered ? 2.2 / 16 : attached ? 3.0 / 16 : 6.0 / 16;
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      7 / 16, armY, 7 / 16,
      9 / 16, armY + 2 / 16, 14 / 16,
      tex, tex, tex, sky, blk, 0.97,
    );
    // Front tension ring
    emitHorizBox(
      ctx.builder, lx, ly, lz, facing,
      6 / 16, armY - 0.5 / 16, 5.5 / 16,
      10 / 16, armY + 2.5 / 16, 7.5 / 16,
      tex, tex, tex, sky, blk, 0.98,
    );
    // When attached, extend taut cord seamlessly from tension ring (rz=6/16) to voxel edge (rz=0) meeting TRIPWIRE!
    if (attached) {
      const wireY = powered ? 0.08 : 0.16;
      const p0 = rotateHorizPoint(lx, ly, lz, facing, 0.5 - 0.03, wireY, 0);
      const p1 = rotateHorizPoint(lx, ly, lz, facing, 0.5 - 0.03, armY + 0.06, 6.2 / 16);
      const p2 = rotateHorizPoint(lx, ly, lz, facing, 0.5 + 0.03, armY + 0.06, 6.2 / 16);
      const p3 = rotateHorizPoint(lx, ly, lz, facing, 0.5 + 0.03, wireY, 0);
      emitFacetQuad(ctx.builder, p0, p1, p2, p3, 0, 0, 1, 1, TextureId.TRIPWIRE, sky, blk, 0.98);
    }
  });

  // 20) 'tripwire' — taut razor-thin string connecting seamlessly to adjacent tripwire/hooks
  registerCustomShape('tripwire', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz);
    const tex = def.textures.side;
    const isWire = (id: number) => id === BlockId.TRIPWIRE || id === BlockId.TRIPWIRE_HOOK;
    const nN = isWire(ctx.getLocalBlock(lx, ly, lz - 1));
    const nS = isWire(ctx.getLocalBlock(lx, ly, lz + 1));
    const nE = isWire(ctx.getLocalBlock(lx + 1, ly, lz));
    const nW = isWire(ctx.getLocalBlock(lx - 1, ly, lz));
    const y = (meta & 1) !== 0 ? ly + 0.08 : ly + 0.16;
    const hw = 0.03;

    if (nN || nS || (!nE && !nW)) {
      emitFacetQuad(ctx.builder, [lx + 0.5 - hw, y, lz], [lx + 0.5 - hw, y, lz + 1], [lx + 0.5 + hw, y, lz + 1], [lx + 0.5 + hw, y, lz], 0, 0, 1, 1, tex, sky, blk, 0.98);
    }
    if (nE || nW) {
      emitFacetQuad(ctx.builder, [lx, y, lz + 0.5 - hw], [lx, y, lz + 0.5 + hw], [lx + 1, y, lz + 0.5 + hw], [lx + 1, y, lz + 0.5 - hw], 0, 0, 1, 1, tex, sky, blk, 0.98);
    }
  });

  // 21) 'composter' — hollow slatted wooden bin + rising compost level (meta 0..8)
  registerCustomShape('composter', (ctx, lx, ly, lz, _id, meta, def) => {
    const [sky, blk] = sampleBrightNeighborLight(ctx, lx, ly, lz);
    const sideTex = def.textures.side;
    const innerTex = def.textures.top;
    const botTex = def.textures.bottom;
    const t = 2 / 16;

    // Solid bottom (y = 0..2/16)
    ctx.builder.emitBox(lx, ly, lz, lx + 1, ly + 2 / 16, lz + 1, botTex, botTex, sideTex, sky, blk, 0.92);
    // 4 perimeter walls (y = 2/16..1.0)
    ctx.builder.emitBox(lx, ly + 2 / 16, lz, lx + 1, ly + 1, lz + t, sideTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx, ly + 2 / 16, lz + 1 - t, lx + 1, ly + 1, lz + 1, sideTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx, ly + 2 / 16, lz + t, lx + t, ly + 1, lz + 1 - t, sideTex, sideTex, sideTex, sky, blk, 0.94);
    ctx.builder.emitBox(lx + 1 - t, ly + 2 / 16, lz + t, lx + 1, ly + 1, lz + 1 - t, sideTex, sideTex, sideTex, sky, blk, 0.94);

    // Organic compost fill (meta 1..8)
    const level = Math.min(8, meta & 0x0f);
    if (level > 0) {
      const fy = ly + 2.5 / 16 + (level / 8) * (12.5 / 16);
      const fillTex = level >= 8 ? TextureId.CALCITE : innerTex;
      emitFacetQuad(ctx.builder, [lx + t, fy, lz + t], [lx + t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + 1 - t], [lx + 1 - t, fy, lz + t], 0.125, 0.125, 0.875, 0.875, fillTex, sky, blk, 0.96);
    }
  });

  // 22) 'sculk_sensor' — deep-teal acoustic slab base + 4 glowing cyan acoustic tendrils
  registerCustomShape('sculk_sensor', (ctx, lx, ly, lz, blockId, meta, def) => {
    const active = (meta & 0x08) !== 0;
    const [sky, blk] = sampleLocalLight(ctx, lx, ly, lz, active ? 10 : getBlockLightEmission(blockId, meta));
    const topTex = def.textures.top;
    const sideTex = def.textures.side;

    // Half-height dark acoustic base (y = 0..8/16)
    ctx.builder.emitBox(
      lx, ly, lz,
      lx + 1, ly + 8 / 16, lz + 1,
      topTex, sideTex, sideTex,
      sky, blk, 0.94,
    );

    // 4 rising luminescent cyan acoustic tendrils near corners
    const tR = active ? 0.52 : 0.25;
    const tG = active ? 1.0 : 0.84;
    const tB = active ? 1.0 : 0.88;
    const tBlk = active ? 1.0 : Math.max(blk, 0.65);
    const corners: ReadonlyArray<[number, number]> = [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.2, 0.8],
      [0.8, 0.8],
    ];
    for (const [cx, cz] of corners) {
      const w = 0.055;
      const tilt = active ? 0.12 : 0.05;
      const sx = cx < 0.5 ? -tilt : tilt;
      const sz = cz < 0.5 ? -tilt : tilt;
      ctx.builder.emitBox(
        lx + cx - w, ly + 8 / 16, lz + cz - w,
        lx + cx + w, ly + 15 / 16, lz + cz + w,
        topTex, topTex, topTex,
        sky, tBlk, 1.0,
        0.2, 0.2, 0.8, 0.8,
        sx, sz, ly + 8 / 16,
        tR, tG, tB,
      );
    }
  });

  // Unused helper guard: ensure getBlockDef/emitOriented6DirBox stay imported cleanly if needed later
  void getBlockDef;
  void emitOriented6DirBox;
}
