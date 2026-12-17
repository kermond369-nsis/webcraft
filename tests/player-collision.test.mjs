import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  createTestInput,
  createTestWorld,
  fillGround,
  loadGameModules,
  stepPlayer,
} from './player-helpers.mjs';

const { vite, modules } = await loadGameModules({
  PlayerController: '/src/player/PlayerController.ts',
  Inventory: '/src/player/Inventory.ts',
  Blocks: '/src/voxel/BlockRegistry.ts',
  Chunk: '/src/voxel/Chunk.ts',
});
after(() => vite.close());

const { PlayerController, PLAYER_HALF_WIDTH, PLAYER_HEIGHT } = modules.PlayerController;
const { Inventory } = modules.Inventory;
const { BlockId } = modules.Blocks;
const { MIN_Y } = modules.Chunk;

function makePlayer(options = {}) {
  return new PlayerController({ position: [0.5, 64, 0.5], ...options });
}

function makeInventory() {
  return new Inventory(false);
}

test('gravity lands the player on solid ground and settles velocity', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 1, 0, 1);
  const player = makePlayer({ position: [0.5, 66.5, 0.5] });
  const input = createTestInput();
  const inventory = makeInventory();

  stepPlayer(player, input, world, inventory, 2.0);

  assert.ok(Math.abs(player.posY - 64) < 1e-6, `posY=${player.posY}`);
  assert.equal(player.grounded, true);
  assert.equal(player.velY, 0);
});

test('bottom slab is climbed by automatic 0.55 step-up and supports the player', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 8, 0, 2);
  world.setBlock(2, 64, 0, BlockId.OAK_SLAB, 0);
  const player = makePlayer({ position: [0.5, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
  const input = createTestInput();
  input.forward = true;
  const inventory = makeInventory();

  let reachedSlabCenter = false;
  let sawRaised = false;
  for (let i = 0; i < 80; i++) {
    player.update(0.05, input, inventory, world);
    if (player.posY > 64.49) sawRaised = true;
    if (player.posX >= 2.45) {
      reachedSlabCenter = true;
      assert.ok(Math.abs(player.posY - 64.5) < 1e-3, `expected to stand on slab top, posY=${player.posY}`);
      assert.equal(player.grounded, true);
      break;
    }
  }
  assert.equal(reachedSlabCenter, true, 'player never reached the slab center');
  assert.equal(sawRaised, true, 'player did not step up onto the slab');
});

test('top slab and double slab block horizontal walking from ground level', () => {
  for (const meta of [1, 2]) {
    const world = createTestWorld(BlockId);
    fillGround(world, BlockId, 63, 0, 8, 0, 2);
    world.setBlock(2, 64, 0, BlockId.OAK_SLAB, meta);
    const player = makePlayer({ position: [0.5, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
    const input = createTestInput();
    input.forward = true;
    const inventory = makeInventory();

    stepPlayer(player, input, world, inventory, 1.5);

    assert.ok(player.posX <= 2 - PLAYER_HALF_WIDTH + 1e-3, `meta=${meta} posX=${player.posX}`);
    assert.ok(player.posX > 1.6, `meta=${meta} player did not approach slab: posX=${player.posX}`);
    assert.ok(Math.abs(player.posY - 64) < 1e-3, `meta=${meta} posY=${player.posY}`);
    assert.equal(player.grounded, true);
  }
});

test('oak stairs are climbed one 0.5 half at a time', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 8, 0, 2);
  world.setBlock(2, 64, 0, BlockId.OAK_STAIRS, 1);
  const player = makePlayer({ position: [0.5, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
  const input = createTestInput();
  input.forward = true;
  const inventory = makeInventory();

  let halfHeight = null;
  let fullHeight = false;
  for (let i = 0; i < 100; i++) {
    player.update(0.05, input, inventory, world);
    if (halfHeight === null && player.grounded && Math.abs(player.posY - 64.5) < 1e-3) {
      halfHeight = player.posX;
    }
    if (player.grounded && Math.abs(player.posY - 65) < 1e-3 && player.posX >= 2.55) {
      fullHeight = true;
      break;
    }
  }
  assert.ok(halfHeight !== null, 'player never stood on the lower stair half at y=64.5');
  assert.equal(fullHeight, true, `player never climbed to stair top at y=65 (posY=${player.posY}, posX=${player.posX})`);
});

test('sneaking guards the platform edge while normal walking falls off', () => {
  const makePlatform = () => {
    const world = createTestWorld(BlockId);
    for (let x = 0; x <= 1; x++) {
      for (let z = 0; z <= 1; z++) {
        world.setBlock(x, 63, z, BlockId.STONE);
      }
    }
    return world;
  };

  const sneakingWorld = makePlatform();
  const sneakingPlayer = makePlayer({ position: [1.5, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
  const sneakingInput = createTestInput();
  sneakingInput.sneak = true;
  sneakingInput.forward = true;
  stepPlayer(sneakingPlayer, sneakingInput, sneakingWorld, makeInventory(), 2.0);
  assert.equal(sneakingPlayer.grounded, true);
  assert.ok(Math.abs(sneakingPlayer.posY - 64) < 1e-3, `sneaking fell: posY=${sneakingPlayer.posY}`);
  assert.ok(
    sneakingPlayer.posX <= 2 + PLAYER_HALF_WIDTH + 1e-3,
    `sneaking walked past the allowed overhang: posX=${sneakingPlayer.posX}`,
  );
  assert.ok(
    sneakingPlayer.posX < 2 + PLAYER_HALF_WIDTH - 1e-4,
    'sneaking should stop with the back edge still supported',
  );
  assert.ok(sneakingPlayer.posX > 2 + PLAYER_HALF_WIDTH - 0.08, `stopped too early: posX=${sneakingPlayer.posX}`);

  const walkingWorld = makePlatform();
  const walkingPlayer = makePlayer({ position: [1.5, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
  const walkingInput = createTestInput();
  walkingInput.forward = true;
  stepPlayer(walkingPlayer, walkingInput, walkingWorld, makeInventory(), 2.0);
  assert.ok(walkingPlayer.posY < 60, `non-sneaking player should fall off, posY=${walkingPlayer.posY}`);
});

test('holding jump makes the player float up and leave water', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 1, 0, 1);
  world.setBlock(0, 64, 0, BlockId.WATER, 0);
  world.setBlock(0, 65, 0, BlockId.WATER, 0);
  const player = makePlayer({ position: [0.5, 64, 0.5] });
  const idleInput = createTestInput();
  const swimInput = createTestInput();
  const inventory = makeInventory();

  stepPlayer(player, idleInput, world, inventory, 0.3);
  assert.equal(player.inWater, true);
  assert.ok(Math.abs(player.posY - 64) < 1e-3, `idle player should stay on bottom, posY=${player.posY}`);

  swimInput.jump = true;
  let maxY = player.posY;
  let leftWater = false;
  for (let i = 0; i < 60; i++) {
    player.update(0.05, swimInput, inventory, world);
    maxY = Math.max(maxY, player.posY);
    if (!player.inWater && player.posY > 66.2) leftWater = true;
  }
  assert.ok(maxY > 65.95, `player failed to rise through water, maxY=${maxY}`);
  assert.ok(leftWater || player.posY > 65.9, `player did not surface, posY=${player.posY}`);
});

test('powder snow slows and freezes a falling player without boots', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 1, 0, 1);
  world.setBlock(0, 64, 0, BlockId.POWDER_SNOW, 0);
  const player = makePlayer({ position: [0.5, 66.5, 0.5] });
  const input = createTestInput();
  const inventory = makeInventory();

  let sawInPowderSnow = false;
  let minSinkVelocityInSnow = Infinity;
  for (let i = 0; i < 80; i++) {
    player.update(0.05, input, inventory, world);
    if (player.inPowderSnow) {
      sawInPowderSnow = true;
      minSinkVelocityInSnow = Math.min(minSinkVelocityInSnow, player.velY);
    }
  }
  assert.equal(sawInPowderSnow, true, 'player never intersected powder snow');
  assert.ok(minSinkVelocityInSnow >= -1.2001, `sink speed exceeded limit: ${minSinkVelocityInSnow}`);
  assert.ok(player.freezeProgress > 0, 'freeze progress did not advance');
  assert.ok(Math.abs(player.posY - 64) < 1e-3, `player should sink to ground bottom, posY=${player.posY}`);
});

test('wearing snow boots turns powder snow into a solid support surface', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 1, 0, 1);
  world.setBlock(0, 64, 0, BlockId.POWDER_SNOW, 0);
  const player = makePlayer({ position: [0.5, 67.5, 0.5], wearingSnowBoots: true });
  const input = createTestInput();
  const inventory = makeInventory();

  stepPlayer(player, input, world, inventory, 2.5);

  assert.ok(Math.abs(player.posY - 65) < 1e-3, `boots should stand on powder snow top at y=65, posY=${player.posY}`);
  assert.equal(player.grounded, true);
  assert.equal(player.freezeProgress, 0);
});

test('void falls clamp at the hard floor and setPosition cannot escape it', () => {
  const world = createTestWorld(BlockId);
  const player = makePlayer({ position: [0.5, 100, 0.5] });
  const input = createTestInput();
  const inventory = makeInventory();

  stepPlayer(player, input, world, inventory, 10.0);
  const floorY = MIN_Y - 80;
  assert.equal(player.posY, floorY);
  assert.equal(player.velY, 0);
  assert.ok(Number.isFinite(player.posY));
  assert.ok(player.posY + PLAYER_HEIGHT >= floorY);

  player.setPosition([0.5, -99999, 0.5]);
  assert.equal(player.posY, floorY);
});

test('loaded chunk boundary blocks horizontal entry into an unloaded column', () => {
  const world = createTestWorld(BlockId, {
    isChunkLoaded: (cx, cz) => cx === 0 && cz === 0,
  });
  fillGround(world, BlockId, 63, 0, 15, 0, 1);
  const player = makePlayer({ position: [15.0, 64, 0.5], yaw: -Math.PI / 2, pitch: 0 });
  const input = createTestInput();
  input.forward = true;
  const inventory = makeInventory();

  stepPlayer(player, input, world, inventory, 2.0);

  assert.ok(player.posX + PLAYER_HALF_WIDTH < 16, `player entered unloaded chunk: posX=${player.posX}`);
  assert.ok(player.posX > 15.55, `player stopped too early: posX=${player.posX}`);
  assert.ok(Math.abs(player.posY - 64) < 1e-3, `posY=${player.posY}`);
  assert.equal(player.grounded, true);
  assert.equal(player.velX, 0);
});

test('a player placed inside an unloaded column stays frozen instead of falling', () => {
  const world = createTestWorld(BlockId, {
    isChunkLoaded: (cx, cz) => cx === 0 && cz === 0,
  });
  const player = makePlayer({ position: [20.5, 70, 0.5] });
  const input = createTestInput();
  const inventory = makeInventory();

  stepPlayer(player, input, world, inventory, 1.5);

  assert.equal(player.posY, 70);
  assert.equal(player.velY, 0);
  assert.equal(player.fallDistance, 0);
});

test('nudge resolves push impulses against solid walls through the shared collision solver', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 5, 0, 1);
  // Wall two blocks east of the player's starting center.
  world.setBlock(3, 64, 0, BlockId.STONE, 0);
  world.setBlock(3, 65, 0, BlockId.STONE, 0);
  const player = makePlayer({ position: [0.5, 64, 0.5] });
  const input = createTestInput();
  stepPlayer(player, input, world, makeInventory(), 0.1);
  assert.equal(player.grounded, true);

  player.nudge(5, 0, 0, world);

  assert.ok(Math.abs(player.posX - (3 - PLAYER_HALF_WIDTH)) < 1e-6, `posX=${player.posX}`);
  assert.ok(Math.abs(player.posY - 64) < 1e-6, `posY=${player.posY}`);
  assert.ok(player.posX + PLAYER_HALF_WIDTH <= 3 + 1e-6);
});

test('landing callback can bounce the player upward and clears fall distance', () => {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, 0, 1, 0, 1);
  let landing = null;
  world.onLanded = (fallDistance, blockId, meta) => {
    landing = { fallDistance, blockId, meta };
    return { bounceVelY: 6 };
  };
  const player = makePlayer({ position: [0.5, 68, 0.5] });
  const input = createTestInput();
  const inventory = makeInventory();

  let bounced = false;
  for (let i = 0; i < 80; i++) {
    player.update(0.05, input, inventory, world);
    if (landing && player.velY === 6 && !player.grounded) {
      bounced = true;
      break;
    }
  }
  assert.ok(landing, 'landing callback was never invoked');
  assert.ok(landing.fallDistance > 0.25);
  assert.equal(landing.blockId, BlockId.STONE);
  assert.equal(bounced, true, 'bounce impulse was not applied');
  assert.equal(player.fallDistance, 0);
});
