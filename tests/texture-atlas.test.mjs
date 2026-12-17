import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import { createServer } from 'vite';

function installCanvasStub() {
  const gradient = { addColorStop() {} };
  function makeContext(canvas) {
    const base = {
      canvas,
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      lineCap: 'butt',
      lineJoin: 'miter',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
    return new Proxy(base, {
      get(target, property) {
        if (property in target) return target[property];
        if (property === 'createImageData') {
          return (width, height) => {
            canvas._ops.createImageData = (canvas._ops.createImageData ?? 0) + 1;
            return { width, height, data: new Uint8ClampedArray(width * height * 4) };
          };
        }
        if (property === 'putImageData') {
          return (image) => {
            canvas._ops.putImageData = (canvas._ops.putImageData ?? 0) + 1;
            canvas._pixels = new Uint8ClampedArray(image.data);
          };
        }
        if (property === 'getImageData') {
          return (_x, _y, width, height) => {
            canvas._ops.getImageData = (canvas._ops.getImageData ?? 0) + 1;
            const data =
              canvas._pixels && canvas._pixels.length === width * height * 4
                ? new Uint8ClampedArray(canvas._pixels)
                : new Uint8ClampedArray(width * height * 4);
            return { width, height, data };
          };
        }
        if (
          property === 'createLinearGradient' ||
          property === 'createRadialGradient' ||
          property === 'createConicGradient'
        ) {
          return () => {
            canvas._ops[property] = (canvas._ops[property] ?? 0) + 1;
            return gradient;
          };
        }
        if (property === 'createPattern') {
          return () => {
            canvas._ops.createPattern = (canvas._ops.createPattern ?? 0) + 1;
            return {};
          };
        }
        if (property === 'measureText') {
          return (text) => {
            canvas._ops.measureText = (canvas._ops.measureText ?? 0) + 1;
            return { width: String(text).length * 6 };
          };
        }
        if (property === 'getLineDash') return () => [];
        return () => {
          canvas._ops[String(property)] = (canvas._ops[String(property)] ?? 0) + 1;
        };
      },
      set(target, property, value) {
        target[property] = value;
        return true;
      },
    });
  }

  globalThis.document = {
    createElement(tagName) {
      if (tagName !== 'canvas') throw new Error(`Unexpected element: ${tagName}`);
      const canvas = {
        width: 0,
        height: 0,
        _pixels: null,
        _ops: {},
        toDataURL() {
          return 'data:image/png;base64,AA==';
        },
      };
      let context = null;
      canvas.getContext = () => (context ??= makeContext(canvas));
      return canvas;
    },
  };
}

installCanvasStub();

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const {
  buildTextureAtlas,
  hash2i,
  hexRgb,
  lerpRgb,
  scaleRgb,
  tileFbm,
  tileNoise,
  TILE_SIZE,
  ICON_SIZE,
} = await vite.ssrLoadModule('/src/renderer/TextureAtlasBuilder.ts');
const { BLOCK_DEFS, BlockId, TextureId, TEXTURE_COUNT } = await vite.ssrLoadModule(
  '/src/voxel/BlockRegistry.ts',
);

const atlas = buildTextureAtlas();
const layerHashes = atlas.tileCanvases.map((canvas) =>
  createHash('sha256').update(canvas._pixels).digest('hex'),
);

test('all 241 texture layers are populated and match the pre-refactor pixel snapshot', () => {
  assert.equal(TEXTURE_COUNT, 241);
  assert.equal(atlas.tileCanvases.length, TEXTURE_COUNT);
  const combined = createHash('sha256');
  for (let layer = 0; layer < atlas.tileCanvases.length; layer++) {
    const pixels = atlas.tileCanvases[layer]._pixels;
    assert.ok(pixels, `layer ${layer} must be rendered`);
    assert.equal(pixels.length, TILE_SIZE * TILE_SIZE * 4);
    assert.ok(
      pixels.some((_, index) => index % 4 === 3 && pixels[index] > 0),
      `layer ${layer} must not be blank`,
    );
    combined.update(pixels);
  }
  assert.equal(
    combined.digest('hex'),
    '27637c89bf7a3aae8ce3953fc0b06514be2e3692f85d0e2a47ad385d6efcf8b3',
  );
  assert.equal(new Set(layerHashes).size, 238);
  assert.equal(layerHashes[183], layerHashes[TextureId.STONE]);
  assert.equal(layerHashes[184], layerHashes[TextureId.STONE]);
  assert.equal(layerHashes[185], layerHashes[TextureId.STONE]);
});

test('every block face reference stays in range and the fixed face board is stable', () => {
  const usedLayers = new Set();
  const faceNames = ['top', 'bottom', 'side', 'north', 'south', 'east', 'west'];
  for (const definition of Object.values(BLOCK_DEFS)) {
    assert.ok(definition.textures, `block ${definition.id} must define textures`);
    for (const face of faceNames) {
      const layer = definition.textures[face];
      if (layer === undefined) continue;
      assert.ok(Number.isInteger(layer), `${definition.name}.${face} must be an integer layer`);
      assert.ok(layer >= 0 && layer < TEXTURE_COUNT, `${definition.name}.${face}=${layer} out of range`);
      usedLayers.add(layer);
    }
  }
  assert.ok(usedLayers.size >= 226);
  for (const layer of usedLayers) assert.ok(atlas.tileCanvases[layer]._pixels.length === 4096);

  const boardIds = [
    'GRASS',
    'OAK_LOG',
    'FURNACE',
    'OBSERVER',
    'CHEST',
    'CRAFTING_TABLE',
    'COPPER_BLOCK',
    'WAXED_COPPER_BLOCK',
    'CUT_COPPER',
    'WAXED_CUT_COPPER',
    'AMETHYST_BLOCK',
    'GLASS',
    'CANDLE',
  ];
  const board = boardIds.map((name) => {
    const definition = BLOCK_DEFS[BlockId[name]];
    return {
      name,
      faces: faceNames.map((face) => definition.textures[face] ?? null),
    };
  });
  assert.equal(
    createHash('sha256').update(JSON.stringify(board)).digest('hex'),
    '1ae8079cc1d535b0b6b2f78421e3158e1195c1bb3f9bc81af0c076d2593ef343',
  );
  assert.deepEqual(BLOCK_DEFS[BlockId.FURNACE].textures, {
    top: TextureId.FURNACE_TOP,
    bottom: TextureId.FURNACE_TOP,
    side: TextureId.FURNACE_SIDE,
    north: TextureId.FURNACE_FRONT_OFF,
  });
  assert.deepEqual(BLOCK_DEFS[BlockId.OBSERVER].textures, {
    top: TextureId.OBSERVER_TOP,
    bottom: TextureId.OBSERVER_TOP,
    side: TextureId.OBSERVER_SIDE,
    north: TextureId.OBSERVER_FRONT,
    south: TextureId.OBSERVER_BACK_OFF,
  });
  assert.equal(BLOCK_DEFS[BlockId.GRASS].textures.top, TextureId.GRASS_TOP);
  assert.equal(BLOCK_DEFS[BlockId.GRASS].textures.side, TextureId.GRASS_SIDE);
  assert.equal(BLOCK_DEFS[BlockId.GRASS].textures.bottom, TextureId.DIRT);
  assert.equal(BLOCK_DEFS[BlockId.OAK_LOG].textures.top, TextureId.OAK_LOG_TOP);
  assert.equal(BLOCK_DEFS[BlockId.OAK_LOG].textures.side, TextureId.OAK_LOG_SIDE);
});

test('cutout and translucent layers retain transparent edges and wax overlay uses alpha', () => {
  const transparentLayers = [
    TextureId.OAK_LEAVES,
    TextureId.GLASS,
    TextureId.IRON_DOOR_TOP,
    TextureId.OAK_DOOR_TOP,
    TextureId.IRON_TRAPDOOR,
    TextureId.CAVE_VINES,
    TextureId.CAVE_VINES_LIT,
    TextureId.WAX_OVERLAY,
  ];
  for (const layer of transparentLayers) {
    const pixels = atlas.tileCanvases[layer]._pixels;
    let clear = 0;
    let visible = 0;
    let translucent = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      const alpha = pixels[index];
      if (alpha === 0) clear++;
      else {
        visible++;
        if (alpha < 255) translucent++;
      }
    }
    assert.ok(clear > 0, `layer ${layer} should contain transparent pixels`);
    assert.ok(visible > 0, `layer ${layer} should contain visible pixels`);
    if (layer === TextureId.WAX_OVERLAY) assert.ok(translucent > 0);
  }
});

test('copper oxidation stages are distinct and shift from warm red to verdigris', () => {
  const stages = [
    TextureId.COPPER_BLOCK_0,
    TextureId.COPPER_BLOCK_1,
    TextureId.COPPER_BLOCK_2,
    TextureId.COPPER_BLOCK_3,
  ];
  assert.equal(new Set(stages.map((layer) => layerHashes[layer])).size, 4);
  const cutStages = [
    TextureId.CUT_COPPER_0,
    TextureId.CUT_COPPER_1,
    TextureId.CUT_COPPER_2,
    TextureId.CUT_COPPER_3,
  ];
  assert.equal(new Set(cutStages.map((layer) => layerHashes[layer])).size, 4);
  assert.notEqual(layerHashes[TextureId.LIGHTNING_ROD_IDLE], layerHashes[TextureId.LIGHTNING_ROD_ACTIVE]);

  const average = (layer) => {
    const pixels = atlas.tileCanvases[layer]._pixels;
    let red = 0;
    let green = 0;
    let blue = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      red += pixels[index];
      green += pixels[index + 1];
      blue += pixels[index + 2];
    }
    const count = pixels.length / 4;
    return [red / count, green / count, blue / count];
  };
  const stage0 = average(TextureId.COPPER_BLOCK_0);
  const stage1 = average(TextureId.COPPER_BLOCK_1);
  const stage2 = average(TextureId.COPPER_BLOCK_2);
  const stage3 = average(TextureId.COPPER_BLOCK_3);
  assert.ok(stage0[0] > stage0[1]);
  assert.ok(stage3[1] > stage3[0]);
  assert.ok(stage0[0] > stage1[0] && stage1[0] > stage2[0] && stage2[0] > stage3[0]);
  assert.ok(stage0[1] > stage1[1]);
  assert.ok(stage0[1] < stage2[1] && stage1[1] < stage2[1] && stage2[1] < stage3[1]);
});

test('all block and extra item icons are rendered with wax badges on waxed copper', () => {
  const definitions = Object.keys(BLOCK_DEFS);
  assert.equal(atlas.iconCanvases.size, definitions.length);
  assert.equal(atlas.iconDataUrls.size, definitions.length);
  assert.equal(atlas.blockColors.size, definitions.length - 1);
  for (const key of definitions) {
    const id = Number(key);
    const canvas = atlas.iconCanvases.get(id);
    assert.ok(canvas, `icon ${key} missing`);
    assert.equal(canvas.width, ICON_SIZE);
    assert.equal(canvas.height, ICON_SIZE);
    assert.ok(atlas.iconDataUrls.get(id).startsWith('data:image/png;base64,'));
    if (id !== BlockId.AIR) {
      const drawOps = Object.entries(canvas._ops)
        .filter(([name]) => !['measureText'].includes(name))
        .reduce((sum, [, count]) => sum + count, 0);
      assert.ok(
        drawOps > 0,
        `icon ${key} must issue canvas draw operations: ${JSON.stringify(canvas._ops)}`,
      );
      const color = atlas.blockColors.get(id);
      assert.ok(Number.isInteger(color) && color >= 0 && color <= 0xffffff);
    }
  }

  const plain = atlas.iconCanvases.get(BlockId.COPPER_BLOCK)._ops.fill ?? 0;
  const waxed = atlas.iconCanvases.get(BlockId.WAXED_COPPER_BLOCK)._ops.fill ?? 0;
  assert.ok(waxed > plain, 'waxed copper icon must add the honeycomb badge');
  assert.ok((atlas.iconCanvases.get(BlockId.HONEYCOMB)._ops.fill ?? 0) > 0);
  assert.ok((atlas.iconCanvases.get(BlockId.SPYGLASS)._ops.fillRect ?? 0) > 0);
  assert.ok((atlas.iconCanvases.get(BlockId.POTION_SWIFTNESS)._ops.fill ?? 0) > 0);
});

test('shared noise helpers remain deterministic and atlas disposal is idempotent', () => {
  assert.equal(hash2i(3, 7, 11), hash2i(3, 7, 11));
  assert.notEqual(hash2i(3, 7, 11), hash2i(3, 7, 12));
  assert.deepEqual(hexRgb(0x123456), [0x12, 0x34, 0x56]);
  assert.deepEqual(lerpRgb([0, 0, 0], [100, 200, 40], 0.5), [50, 100, 20]);
  assert.deepEqual(scaleRgb([10, 20, 30], 2), [20, 40, 60]);
  assert.equal(tileNoise(7, 9, 4, 13), tileNoise(7, 9, 4, 13));
  assert.equal(tileFbm(7, 9, 4, 3, 13), tileFbm(7, 9, 4, 3, 13));

  const originalDispose = atlas.textureArray.dispose.bind(atlas.textureArray);
  let disposeCalls = 0;
  atlas.textureArray.dispose = () => {
    disposeCalls++;
    originalDispose();
  };
  atlas.dispose();
  atlas.dispose();
  assert.equal(disposeCalls, 1);
});
