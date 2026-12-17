import { type Vec3 } from './types';
import { BlockId, isCandleBlock } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import { resolveBlockDrops } from '../player/LootTable';
import { RedstoneEngine, type DispenserFireResult } from '../systems/redstone/RedstoneEngine';
import { DIR6_DX, DIR6_DY, DIR6_DZ, type Dir6 } from '../systems/redstone/RedstoneBits';
import { CopperSystem } from '../systems/copper/CopperSystem';
import { WeatherSystem } from '../systems/copper/WeatherSystem';
import { CavesSystem } from '../systems/caves/CavesSystem';
import { FluidAndWorkstationSystem } from '../systems/fluids/FluidAndWorkstationSystem';
import { EntityManager } from '../entities/EntityManager';
import { type LoadedSession } from './WorldSession';
import { type Game } from './Game';

export function setupWorld(game: Game, session: LoadedSession): void {
  const { savedMeta, initialOxidationSpeed, initialWeather } = session;
  game.redstoneEngine = new RedstoneEngine(game.chunkManager, game.tickScheduler, {
    sound: game.sound,
    callbacks: {
      onPistonMove: (animations) => {
        for (let i = 0; i < animations.length; i++) {
          game.effects.spawnPistonMove(animations[i]);
        }
      },
      onPlayerNudge: (dx, dy, dz) => {
        game.player.nudge(dx, dy, dz, game.playerWorldAccess);
      },
      onRedstoneSparks: (pos) => {
        game.effects.spawnRedstoneSparks(pos);
      },
      onBurnoutSmoke: (pos) => {
        game.effects.spawnBurnoutSmoke(pos);
      },
      onNoteParticle: (pos, pitch) => {
        game.effects.spawnNoteParticle(pos, pitch);
      },
      onContainerUpdated: (state) => {
        const openPos = game.hud?.getOpenContainerPos();
        if (
          openPos &&
          openPos[0] === state.pos[0] &&
          openPos[1] === state.pos[1] &&
          openPos[2] === state.pos[2]
        ) {
          game.hud.updateContainer(state);
        }
      },
      onIgniteTnt: (x, y, z) => {
        game.projectileManager.spawnPrimedTnt(x, y, z, 80);
        game.sound.playFuse();
      },
      onDispenserFire: (x, y, z, dir6, kind, _slotIdx, itemId): DispenserFireResult | void => {
        return handleDispenserOrDropperFire(game, x, y, z, dir6, kind, itemId);
      },
      onPullItemEntity: (x, y, z, maxCount, acceptFilter) => {
        return game.itemEntityManager.pullItemInBox(
          x,
          y + 0.5,
          z,
          x + 1,
          y + 2.0,
          z + 1,
          maxCount,
          acceptFilter,
        );
      },
      onBreakableBlockPopped: (x, y, z, blockId, meta) => {
        const drops = resolveBlockDrops(blockId, meta, BlockId.AIR);
        for (let i = 0; i < drops.length; i++) {
          const d = drops[i];
          if (d.blockId !== BlockId.AIR && d.count > 0) {
            game.itemEntityManager.spawnBlockDrop(d.blockId, d.count, [x, y, z]);
          }
        }
      },
      onSculkVibration: (sensorPos) => {
        game.effects.spawnElectricSparks(sensorPos, 6);
        game.sound.playAmethystChime(4);
      },
    },
  });

  game.fluidSystem = new FluidAndWorkstationSystem(game.chunkManager, {
    sound: game.sound,
    growthSpeed: initialOxidationSpeed,
    callbacks: {
      onBlockStateChanged: (x, y, z, reason) => {
        game.redstoneEngine.notifyBlockChanged(x, y, z, reason);
      },
      onContainerChanged: (x, y, z) => {
        game.redstoneEngine.notifyContainerChanged(x, y, z);
      },
      onContainerUpdated: (state) => {
        const openPos = game.hud?.getOpenContainerPos();
        if (
          openPos &&
          openPos[0] === state.pos[0] &&
          openPos[1] === state.pos[1] &&
          openPos[2] === state.pos[2]
        ) {
          game.hud.updateContainer(state);
        }
      },
      onSpawnDrop: (x, y, z, blockId, count) => {
        game.itemEntityManager.spawnBlockDrop(blockId, count, [x, y, z]);
      },
      onIgniteTnt: (x, y, z) => {
        game.projectileManager.spawnPrimedTnt(x, y, z, 80);
        game.sound.playFuse();
      },
      onLecternPulse: (x, y, z) => {
        game.redstoneEngine.pulseLectern(x, y, z);
      },
      isBlockPowered: (x, y, z) => game.redstoneEngine.isBlockPowered(x, y, z),
      onSpawnSmoke: (pos, count) => {
        game.effects.spawnSmoke(pos[0], pos[1], pos[2], count ?? 5);
      },
      onSpawnParticles: (pos, kind) => {
        if (kind === 'bonemeal' || kind === 'compost') {
          game.effects.spawnSporeParticles(pos[0], pos[1], pos[2], 8);
        } else if (kind === 'brew') {
          game.effects.spawnStatusParticles(pos[0], pos[1], pos[2], 0xb26cf0, 6);
        } else if (kind === 'splash') {
          game.effects.spawnDripDroplet(pos);
        } else if (kind === 'fizz') {
          game.effects.spawnSmoke(pos[0], pos[1], pos[2], 7);
        }
      },
    },
  });

  game.copperSystem = new CopperSystem(game.chunkManager, {
    oxidationSpeed: initialOxidationSpeed,
    callbacks: {
      onBlockStateChanged: (x, y, z, reason) => {
        game.redstoneEngine.notifyBlockChanged(x, y, z, reason);
      },
      onWaxApplied: (pos) => {
        game.effects.spawnWaxParticles(pos);
        game.sound.playWaxApply();
      },
      onScraped: (pos, wasWax) => {
        game.effects.spawnScrapeParticles(pos, wasWax);
        game.sound.playCopperScrape(wasWax);
      },
      onLightningCleansed: (pos) => {
        game.effects.spawnElectricSparks(pos, 10);
      },
      onLightningRodEnergized: (pos, active) => {
        game.redstoneEngine.notifyLightningRodState(pos[0], pos[1], pos[2]);
        if (active) {
          game.effects.spawnElectricSparks(pos, 22);
        }
      },
    },
  });

  game.weatherSystem = new WeatherSystem({
    initialWeather,
    copperSystem: game.copperSystem,
    callbacks: {
      onLightningStrike: (event) => {
        game.effects.spawnLightningBolt(event.pos);
        game.sound.playThunder();
        if (event.cleansedCount > 0) {
          game.sound.playOxidationCleanse();
        }
        // Survival lightning damage if player stands within 3.5 blocks of strike
        const mods = game.statusEffects.getModifiers(game.player.inWater);
        const armor = game.inventory.getArmorStats();
        game.survivalVitals.applyLightningStrike(game.player.getPosition(), event.pos, {
          gameMode: game.gameMode,
          armorDefense: armor.defense,
          armorToughness: armor.toughness,
          resistanceMult: mods.damageTakenMult,
          fireImmune: mods.fireImmune,
          playerPosY: game.player.posY,
        });
      },
      onWeatherChanged: (weather) => {
        game.menuOverlay?.setWeather(weather);
        game.hud?.showToast(
          weather === 'thunderstorm' ? '⛈ 雷暴降临（避雷针将引导落雷）' : '☀ 天空放晴',
          'info',
          2200,
        );
      },
    },
  });

  game.cavesSystem = new CavesSystem(game.chunkManager, {
    growthSpeed: initialOxidationSpeed,
    callbacks: {
      onBlockStateChanged: (x, y, z, reason) => {
        game.redstoneEngine.notifyBlockChanged(x, y, z, reason);
      },
      onAmethystGrown: (pos) => {
        game.effects.spawnAmethystSparkles(pos, 10);
        game.sound.playAmethystChime();
      },
      onBerryHarvested: (pos) => {
        game.effects.spawnBerrySpores(pos, 10);
        game.sound.playBerryPluck();
      },
      onVineGrown: (pos, hasBerries) => {
        if (hasBerries) {
          game.effects.spawnBerrySpores(pos, 6);
        }
      },
      onDripstoneCollapsed: (pos) => {
        game.effects.spawnBlockBreak(
          [Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2])],
          BlockId.POINTED_DRIPSTONE,
          game.atlas.blockColors,
        );
        game.sound.playDripstoneBreak();
      },
      onSpawnDrop: (x, y, z, blockId, count) => {
        game.itemEntityManager.spawnBlockDrop(blockId, count, [x, y, z]);
      },
      onSpawnFallingStalactite: (x, y, z) => {
        game.projectileManager.spawnFallingStalactite(x, y, z, 1);
      },
      onCandleChanged: (pos, action) => {
        if (action === 'ignite') {
          game.effects.spawnCandleFlame(pos, 3);
          game.sound.playCandleIgnite();
        } else if (action === 'extinguish') {
          game.sound.playCandleExtinguish();
        } else {
          game.sound.playClick(true);
        }
      },
      onAmbientCandleFlame: (pos) => {
        game.effects.spawnCandleFlame(pos, 1);
      },
      onAmbientDripDroplet: (pos) => {
        game.effects.spawnDripDroplet(pos);
      },
    },
  });

  game.entityManager = new EntityManager(game.renderer.scene, {
    maxAxolotls: 16,
    autoSpawn: true,
    buildMeshes: true,
  });
  if (savedMeta?.entities && Array.isArray(savedMeta.entities)) {
    game.entityManager.deserialize(savedMeta.entities);
  }
}

function handleDispenserOrDropperFire(
  game: Game,
  x: number,
  y: number,
  z: number,
  dir6: Dir6,
  kind: 'dispenser' | 'dropper',
  itemId: BlockId,
): DispenserFireResult | void {
  const dx = DIR6_DX[dir6];
  const dy = DIR6_DY[dir6];
  const dz = DIR6_DZ[dir6];
  const fx = x + dx;
  const fy = y + dy;
  const fz = z + dz;
  const spawnPos: Vec3 = [x + 0.5 + dx * 0.72, y + 0.5 + dy * 0.72, z + 0.5 + dz * 0.72];

  if (kind === 'dropper') {
    game.itemEntityManager.spawnItem(itemId, 1, spawnPos, [dx * 4.2, dy * 4.2 + 1.2, dz * 4.2], 10);
    game.sound.playClick(false);
    return;
  }

  // Dispenser specialized actions
  if (itemId === BlockId.ARROW) {
    game.projectileManager.spawnArrow(spawnPos, [dx * 24, dy * 24 + 1.2, dz * 24], 1.0, false);
    game.sound.playBowShoot();
    return;
  }
  if (itemId === BlockId.SNOWBALL) {
    game.projectileManager.spawnSnowball(spawnPos, [dx * 20, dy * 20 + 1.2, dz * 20], false);
    game.sound.playBowShoot();
    return;
  }
  if (itemId === BlockId.TNT) {
    game.projectileManager.spawnPrimedTnt(fx, fy, fz, 80);
    game.sound.playFuse();
    return;
  }
  if (itemId === BlockId.FLINT_AND_STEEL) {
    const frontId = game.chunkManager.getBlock(fx, fy, fz);
    if (frontId === BlockId.TNT) {
      const frontMeta = game.chunkManager.getMeta(fx, fy, fz);
      game.chunkManager.setBlock(fx, fy, fz, BlockId.AIR, 0);
      game.redstoneEngine.onBlockBroken(fx, fy, fz, BlockId.TNT, frontMeta);
      game.projectileManager.spawnPrimedTnt(fx, fy, fz, 80);
      game.sound.playFuse();
    } else if (isCandleBlock(frontId)) {
      game.cavesSystem.tryIgniteCandle(fx, fy, fz);
    } else if (frontId === BlockId.AIR && fy >= MIN_Y && fy <= MAX_Y) {
      game.chunkManager.setBlock(fx, fy, fz, BlockId.FIRE, 0);
      game.fluidSystem.onBlockPlaced(fx, fy, fz, BlockId.FIRE, 0);
      game.redstoneEngine.onBlockPlaced(fx, fy, fz, BlockId.FIRE, 0);
      game.sound.playCandleIgnite();
    }
    return { keepItem: true };
  }
  if (
    itemId === BlockId.BUCKET ||
    itemId === BlockId.WATER_BUCKET ||
    itemId === BlockId.LAVA_BUCKET ||
    itemId === BlockId.POWDER_SNOW_BUCKET
  ) {
    const bRes = game.fluidSystem.interactBucket([fx, fy, fz], [fx, fy, fz], itemId);
    if (bRes.handled) {
      if (bRes.replaceHeldItem !== undefined) {
        return { replacementItemId: bRes.replaceHeldItem };
      }
      if (bRes.giveItem) {
        return { replacementItemId: bRes.giveItem.blockId };
      }
    }
    return { keepItem: true };
  }
  if (itemId === BlockId.BONE_MEAL) {
    const bm = game.fluidSystem.applyBoneMeal(fx, fy, fz);
    if (!bm.applied) return { keepItem: true };
    return;
  }

  // Default Dispenser fallback: eject item entity forward
  game.itemEntityManager.spawnItem(itemId, 1, spawnPos, [dx * 4.8, dy * 4.8 + 1.2, dz * 4.8], 10);
  game.sound.playClick(false);
}
