import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  createTestCamera,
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
});
after(() => vite.close());

const { PlayerController, PLAYER_EYE_HEIGHT_STAND } = modules.PlayerController;
const { Inventory } = modules.Inventory;
const { BlockId } = modules.Blocks;

function makeWorldWithFloor() {
  const world = createTestWorld(BlockId);
  fillGround(world, BlockId, 63, -4, 4, -4, 4);
  return world;
}

test('F5 cycles first, third-back, third-front and restores first-person camera', () => {
  const world = makeWorldWithFloor();
  const yaw = 0.4;
  const pitch = -0.2;
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw, pitch });
  const camera = createTestCamera();
  const eye = [0.5, 64 + PLAYER_EYE_HEIGHT_STAND, 0.5];
  const look = player.getLookDirection();

  assert.equal(player.getCameraMode(), 'first');
  player.applyToCamera(camera, world);
  assert.deepEqual([camera.position.x, camera.position.y, camera.position.z], eye);
  assert.equal(camera.rotation.order, 'YXZ');
  assert.equal(camera.rotation.y, yaw);
  assert.equal(camera.rotation.x, pitch);
  assert.equal(camera.rotation.z, 0);

  assert.equal(player.cycleCameraMode(), 'third_back');
  player.applyToCamera(camera, world);
  assert.ok(Math.abs(camera.position.x - (eye[0] - look[0] * 4)) < 1e-6);
  assert.ok(Math.abs(camera.position.y - (eye[1] - look[1] * 4)) < 1e-6);
  assert.ok(Math.abs(camera.position.z - (eye[2] - look[2] * 4)) < 1e-6);
  assert.equal(camera.rotation.y, yaw);
  assert.equal(camera.rotation.x, pitch);

  assert.equal(player.cycleCameraMode(), 'third_front');
  player.applyToCamera(camera, world);
  assert.ok(Math.abs(camera.position.x - (eye[0] + look[0] * 4)) < 1e-6);
  assert.ok(Math.abs(camera.position.y - (eye[1] + look[1] * 4)) < 1e-6);
  assert.ok(Math.abs(camera.position.z - (eye[2] + look[2] * 4)) < 1e-6);
  assert.ok(Math.abs(camera.rotation.y - (yaw + Math.PI)) < 1e-9);
  assert.ok(Math.abs(camera.rotation.x + pitch) < 1e-9);

  assert.equal(player.cycleCameraMode(), 'first');
  player.applyToCamera(camera, world);
  assert.deepEqual([camera.position.x, camera.position.y, camera.position.z], eye);
  assert.equal(camera.rotation.y, yaw);
  assert.equal(camera.rotation.x, pitch);
});

test('third-person camera pulls forward of solid walls behind and in front of the player', () => {
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });
  const camera = createTestCamera();
  const eyeY = 64 + PLAYER_EYE_HEIGHT_STAND;

  const openWorld = createTestWorld(BlockId);
  player.setCameraMode('third_back');
  player.applyToCamera(camera, openWorld);
  assert.ok(Math.abs(camera.position.z - (0.5 + 4)) < 1e-6);

  const backWall = createTestWorld(BlockId);
  backWall.setBlock(0, 64, 1, BlockId.STONE, 0);
  backWall.setBlock(0, 65, 1, BlockId.STONE, 0);
  player.applyToCamera(camera, backWall);
  assert.ok(camera.position.z < 1.0 - 0.1, `camera clipped into back wall: z=${camera.position.z}`);
  assert.ok(camera.position.z > 0.5, `camera moved to the wrong side: z=${camera.position.z}`);
  assert.equal(backWall.getBlock(Math.floor(camera.position.x), Math.floor(camera.position.y), Math.floor(camera.position.z)), BlockId.AIR);
  assert.ok(Math.abs(camera.position.y - eyeY) < 1e-6);

  const frontWallWorld = createTestWorld(BlockId);
  frontWallWorld.setBlock(0, 64, -1, BlockId.STONE, 0);
  frontWallWorld.setBlock(0, 65, -1, BlockId.STONE, 0);
  player.setCameraMode('third_front');
  player.applyToCamera(camera, frontWallWorld);
  assert.ok(camera.position.z > -0.0 + 0.1, `camera clipped into front wall: z=${camera.position.z}`);
  assert.ok(camera.position.z < 0.5, `camera did not move forward: z=${camera.position.z}`);
  assert.equal(frontWallWorld.getBlock(Math.floor(camera.position.x), Math.floor(camera.position.y), Math.floor(camera.position.z)), BlockId.AIR);
});

test('third-person anti-clip sweep ignores non-solid blocks such as water', () => {
  const world = createTestWorld(BlockId);
  world.setBlock(0, 64, 1, BlockId.WATER, 0);
  world.setBlock(0, 65, 1, BlockId.WATER, 0);
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0, cameraMode: 'third_back' });
  const camera = createTestCamera();

  player.applyToCamera(camera, world);

  assert.ok(Math.abs(camera.position.z - 4.5) < 1e-6, `water should not shorten camera boom: z=${camera.position.z}`);
  assert.equal(player.cameraInWater, false);
});

test('cameraInWater and cameraInOpaqueBlock reflect the rendered camera voxel', () => {
  const camera = createTestCamera();
  const waterWorld = createTestWorld(BlockId);
  waterWorld.setBlock(0, 65, 0, BlockId.WATER, 0);
  const player = new PlayerController({ position: [0.5, 64, 0.5] });
  player.applyToCamera(camera, waterWorld);
  assert.equal(player.cameraInWater, true);
  assert.equal(player.cameraInOpaqueBlock, false);

  const stoneWorld = createTestWorld(BlockId);
  stoneWorld.setBlock(0, 65, 0, BlockId.STONE, 0);
  player.applyToCamera(camera, stoneWorld);
  assert.equal(player.cameraInWater, false);
  assert.equal(player.cameraInOpaqueBlock, true);
});

test('spyglass zoom is gated to first-person and restores when cycling back', () => {
  const world = makeWorldWithFloor();
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });
  const inventory = new Inventory(false);
  inventory.setSlot(0, BlockId.SPYGLASS, 1);
  inventory.selectHotbar(0);
  const input = createTestInput();
  const events = [];
  world.onSpyglassChange = (active) => events.push(active);

  // First-person: holding right click activates spyglass zoom (and never digs or places).
  input.rightDown = true;
  input.leftDown = true;
  player.update(0.05, input, inventory, world);
  assert.equal(player.isSpyglassActive, true);
  assert.equal(player.isSpyglassZoomActive(), true);
  assert.deepEqual(events, [true]);
  assert.equal(world.brokenBlocks.length, 0);
  assert.equal(world.placedBlocks.length, 0);

  player.cycleCameraMode(); // third_back
  assert.equal(player.isSpyglassActive, true);
  assert.equal(player.isSpyglassZoomActive(), false);
  player.update(0.05, input, inventory, world);
  assert.deepEqual(events, [true]);

  player.cycleCameraMode(); // third_front
  assert.equal(player.isSpyglassZoomActive(), false);
  player.update(0.05, input, inventory, world);
  assert.equal(player.isSpyglassZoomActive(), false);

  player.cycleCameraMode(); // first
  assert.equal(player.isSpyglassZoomActive(), true);
  player.update(0.05, input, inventory, world);
  assert.equal(player.isSpyglassZoomActive(), true);

  input.rightDown = false;
  input.leftDown = false;
  player.update(0.05, input, inventory, world);
  assert.equal(player.isSpyglassActive, false);
  assert.equal(player.isSpyglassZoomActive(), false);
  assert.deepEqual(events, [true, false]);
});

test('spyglass zoom reduces mouse look sensitivity in first-person only', () => {
  const world = makeWorldWithFloor();
  const inventory = new Inventory(false);
  const input = createTestInput();

  const plainPlayer = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });
  input.state.mouseDx = 100;
  input.state.mouseDy = 0;
  plainPlayer.update(0.05, input, inventory, world);
  const plainYaw = plainPlayer.yaw;

  inventory.setSlot(0, BlockId.SPYGLASS, 1);
  inventory.selectHotbar(0);
  const zoomPlayer = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });
  input.rightDown = true;
  input.state.mouseDx = 100;
  input.state.mouseDy = 0;
  zoomPlayer.update(0.05, input, inventory, world);
  assert.equal(zoomPlayer.isSpyglassZoomActive(), true);
  assert.ok(Math.abs(zoomPlayer.yaw) < Math.abs(plainYaw), `zoom yaw=${zoomPlayer.yaw} plain yaw=${plainYaw}`);
  assert.ok(zoomPlayer.yaw < 0);

  // Third-person cancels zoom sensitivity and restores normal mouse scaling.
  zoomPlayer.setCameraMode('third_back');
  input.state.mouseDx = 100;
  input.state.mouseDy = 0;
  zoomPlayer.update(0.05, input, inventory, world);
  assert.equal(zoomPlayer.isSpyglassZoomActive(), false);
});

test('pitch is clamped to the playable range during mouse look', () => {
  const world = makeWorldWithFloor();
  const inventory = new Inventory(false);
  const input = createTestInput();
  const player = new PlayerController({ position: [0.5, 64, 0.5], yaw: 0, pitch: 0 });

  input.state.mouseDy = -100000;
  player.update(0.05, input, inventory, world);
  assert.ok(player.pitch <= (89 * Math.PI) / 180 + 1e-9);
  input.state.mouseDy = 100000;
  player.update(0.05, input, inventory, world);
  assert.ok(player.pitch >= -(89 * Math.PI) / 180 - 1e-9);
});
