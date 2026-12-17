import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { CopperSystem, LIGHTNING_ROD_ENERGIZED_BIT: power } =
  await vite.ssrLoadModule('/src/systems/copper/CopperSystem.ts');
const { Chunk } = await vite.ssrLoadModule('/src/voxel/Chunk.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');

function rod() {
  const chunk = new Chunk(-1, 0);
  chunk.setBlock(15, 40, 1, BlockId.LIGHTNING_ROD, 2);
  const world = {
    loaded: true,
    isChunkLoaded() { return this.loaded; },
    getBlock(x, y, z) { return this.loaded ? chunk.getBlock(x + 16, y, z) : BlockId.AIR; },
    getMeta(x, y, z) { return chunk.getMeta(x + 16, y, z); },
    setMeta(x, y, z, meta) { return chunk.setMeta(x + 16, y, z, meta); },
  };
  const copper = new CopperSystem(world);
  copper.handleLightningStrike(-1, 40, 1, 100);
  copper.tick(108);
  assert.equal(chunk.getMeta(15, 40, 1), power | 2);
  return { chunk, world, copper };
}

test('a rod that expires while its chunk is unloaded clears on return', () => {
  const { world, chunk, copper } = rod();
  world.loaded = false;
  copper.tick(116);
  world.loaded = true;
  copper.tick(117);
  assert.equal(chunk.getMeta(15, 40, 1), 2);
  assert.equal(copper.getEnergizedRodCount(), 0);
});

test('save on pulse tick 8 restores exactly eight remaining world ticks', () => {
  const { world, chunk, copper } = rod();
  const restored = new CopperSystem(world);
  restored.restoreTimers(108, structuredClone(copper.serializeTimers()));
  restored.scanChunk(chunk);
  restored.tick(115);
  assert.equal(chunk.getMeta(15, 40, 1), power | 2);
  restored.tick(116);
  assert.equal(chunk.getMeta(15, 40, 1), 2);
  assert.equal(restored.getEnergizedRodCount(), 0);
});

test('legacy energized flag without a timer cannot remain powered forever', () => {
  const { world, chunk } = rod();
  const restored = new CopperSystem(world);
  restored.restoreTimers(108);
  restored.scanChunk(chunk);
  restored.tick(124);
  assert.equal(chunk.getMeta(15, 40, 1), 2);
});
