import { TICK_MS } from './TickScheduler';
import { BlockId } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import { DAY_LENGTH_TICKS, GameSession } from './GameSession';

export function stepSimulationSlot(game: GameSession): void {
  game.worldTick++;
  game.worldTime = (game.worldTime + 1) % DAY_LENGTH_TICKS;
  const playerPos = game.player.getPosition();
  const isStorming = game.weatherSystem.getWeather() === 'thunderstorm';

  // 1. Redstone presence (Pressure Plates, Detector Rails, Tripwires, Redstone Ore) & tick
  game.redstoneEngine.updatePlayerPresence(playerPos, (a, b, c, d, e, f) =>
    game.itemEntityManager.countEntitiesInBox(a, b, c, d, e, f),
  );

  game.daylightSyncCounter++;
  if (game.daylightSyncCounter >= 20) {
    game.daylightSyncCounter = 0;
    game.redstoneEngine.updateDaylightDetectors(game.worldTime, isStorming);
  }

  if (!game.redstoneEngine.paused) {
    game.redstoneEngine.tick();
  }

  const currentTick = game.worldTick;

  // 2. World systems: Copper, Weather, Caves, Fluids/Workstations/Farming
  game.copperSystem.tick(currentTick, playerPos);
  game.weatherSystem.tick(currentTick, playerPos, game.chunkManager);
  game.cavesSystem.tick(playerPos);
  game.fluidSystem.tick(currentTick, playerPos, { isRaining: isStorming });

  // 3. Entities: Axolotls, 3D ItemEntities (physics + merging + magnetic pickup), Projectiles
  const dtTick = TICK_MS / 1000;
  game.entityManager.tick(dtTick, playerPos, game.chunkManager);
  game.itemEntityManager.tick(dtTick, game.chunkManager, {
    pos: playerPos,
    isDead: game.survivalVitals.isDead,
    inventory: game.inventory,
    onPickup: () => {
      game.sound.playItemPickup();
    },
    onBurned: (pos) => {
      game.sound.playFizz();
      game.effects.spawnSmoke(pos[0], pos[1], pos[2], 5);
    },
  });
  game.projectileManager.tick(
    dtTick,
    game.chunkManager,
    { pos: playerPos, isDead: game.survivalVitals.isDead },
    game.entityManager.getAll(),
  );

  // 4. Status Effects & Survival Vitals (20 TPS)
  const mods = game.statusEffects.getModifiers(game.player.inWater);
  const armor = game.inventory.getArmorStats();
  const movedDist = game.player.consumeMovedHorizDist();
  const jumped = game.player.consumeJumped();
  if (jumped && game.gameMode === 'survival' && !game.survivalVitals.isDead) {
    game.survivalVitals.addExhaustion(game.player.isSprinting ? 0.2 : 0.05);
  }

  // Sculk Sensor footstep vibration emission (~10t / 1.8m walked, dampened by Wool or Sneaking, #48-3)
  if (game.sculkStepTickCooldown > 0) {
    game.sculkStepTickCooldown--;
  }
  if (
    !game.survivalVitals.isDead &&
    game.player.grounded &&
    !game.player.isSneaking &&
    !game.player.isFlying &&
    movedDist > 0
  ) {
    game.sculkStepDistAccum += movedDist;
    if (game.sculkStepDistAccum >= 1.8 && game.sculkStepTickCooldown <= 0) {
      game.sculkStepDistAccum = 0;
      game.sculkStepTickCooldown = 10;
      const stepX = Math.floor(playerPos[0]);
      const stepY = Math.floor(playerPos[1]);
      const stepZ = Math.floor(playerPos[2]);
      const belowId = game.chunkManager.getBlock(
        stepX,
        Math.max(MIN_Y, Math.floor(playerPos[1] - 0.15)),
        stepZ,
      );
      const onWool =
        belowId >= BlockId.WHITE_WOOL && belowId <= BlockId.BLACK_WOOL;
      if (!onWool) {
        game.redstoneEngine.emitVibration(stepX, stepY, stepZ, 1);
      }
    }
  } else if (!game.player.grounded || game.player.isSneaking) {
    game.sculkStepDistAccum = 0;
  }

  const px = Math.floor(playerPos[0]);
  const py = Math.max(MIN_Y, Math.min(MAX_Y, Math.floor(playerPos[1] + 1.0)));
  const pz = Math.floor(playerPos[2]);
  const exposedToSky = game.chunkManager.getSkyLight(px, py, pz) >= 15;

  game.statusEffects.tick(game.player.inWater);
  game.survivalVitals.tick({
    gameMode: game.gameMode,
    playerPosY: game.player.posY,
    eyesInWater: game.player.eyesInWater,
    inWater: game.player.inWater,
    inPowderSnow: game.player.inPowderSnow,
    inLava: game.player.inLava,
    inFire: game.player.inFire,
    onCampfire: game.player.onCampfire,
    onMagma: game.player.onMagmaBlock,
    inCactus: game.player.touchingCactus,
    eyesInOpaqueBlock: game.player.eyesInOpaqueBlock,
    isSneaking: game.player.isSneaking,
    isRaining: isStorming,
    isExposedToSky: exposedToSky,
    armorDefense: armor.defense,
    armorToughness: armor.toughness,
    preventsFreeze: armor.preventsFreeze,
    helmetWorn: armor.hasHelmet,
    waterBreathing: mods.waterBreathing,
    fireImmune: mods.fireImmune,
    resistanceMult: mods.damageTakenMult,
    horizontalDistMoved: movedDist,
    isSprinting: game.player.isSprinting,
  });

  if (game.survivalVitals.isUsingFood()) {
    game.survivalVitals.tickUseFood();
  }
}
