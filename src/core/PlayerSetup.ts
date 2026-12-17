import { BlockId } from '../voxel/BlockRegistry';
import { PlayerController } from '../player/PlayerController';
import { resolveBlockDrops } from '../player/LootTable';
import { StatusEffectManager } from '../player/StatusEffects';
import { SurvivalVitals } from '../player/SurvivalVitals';
import { ItemEntityManager } from '../entities/ItemEntityManager';
import { ProjectileManager } from '../entities/ProjectileManager';
import { handlePlayerDeath } from './Respawn';
import { type LoadedSession } from './WorldSession';
import { type Game } from './Game';

export function setupPlayer(game: Game, session: LoadedSession): void {
  const { savedMeta, initialPos, initialYaw, initialPitch } = session;
  game.survivalVitals = new SurvivalVitals({
    onHurt: (_amount, _source, knockback) => {
      game.sound.playHurt();
      game.playerAvatar?.setHurtFlash(1.0);
      if (knockback) {
        game.player.applyKnockback(knockback[0], knockback[1], knockback[2]);
      }
      game.redstoneEngine?.emitVibration(
        Math.floor(game.player.posX),
        Math.floor(game.player.posY),
        Math.floor(game.player.posZ),
        7,
      );
    },
    onDeath: (source, deathMessage) => {
      handlePlayerDeath(game, source, deathMessage);
    },
    onEatTick: (isDrink, colorHex) => {
      if (isDrink) {
        game.sound.playDrink();
      } else {
        game.sound.playEat();
        const eye = game.player.getEyePosition();
        const look = game.player.getLookDirection();
        game.effects.spawnFoodCrumbs(
          eye[0] + look[0] * 0.45,
          eye[1] - 0.2,
          eye[2] + look[2] * 0.45,
          colorHex,
          5,
        );
      }
    },
    onEatComplete: (result) => {
      if (game.gameMode === 'survival') {
        game.inventory.consumeSelected(1);
      }
      if (result.returnItem !== undefined) {
        const added = game.inventory.addItem(result.returnItem, 1);
        if (added <= 0) {
          game.itemEntityManager.spawnBlockDrop(result.returnItem, 1, game.player.getPosition());
        }
      }
      if (result.clearsEffects) {
        game.statusEffects.clearAll();
        game.hud.showToast('饮用牛奶：已清除所有状态效果', 'info', 1600);
      } else if (result.itemId === BlockId.HONEY_BOTTLE) {
        if (game.statusEffects.removeEffect('poison')) {
          game.hud.showToast('饮用蜂蜜瓶：已解除中毒效果', 'success', 1500);
        }
      }
      for (let i = 0; i < result.appliedEffects.length; i++) {
        const eff = result.appliedEffects[i];
        game.statusEffects.addEffect(eff.id, eff.durationTicks, eff.amplifier);
      }
      if (result.isDrink) {
        game.sound.playDrink();
      } else {
        game.sound.playBurp();
      }
    },
  });
  game.survivalVitals.deserialize(savedMeta?.vitals, savedMeta?.respawnPos);

  game.statusEffects = new StatusEffectManager({
    onHeal: (amount) => {
      game.survivalVitals.heal(amount);
    },
    onDamage: (amount, source, nonLethal) => {
      const mods = game.statusEffects.getModifiers(game.player.inWater);
      game.survivalVitals.applyDamage(amount, source, {
        gameMode: game.gameMode,
        nonLethal,
        resistanceMult: mods.damageTakenMult,
        playerPosY: game.player.posY,
      });
    },
    onExhaustion: (amount) => {
      if (game.gameMode === 'survival') {
        game.survivalVitals.addExhaustion(amount);
      }
    },
    onRestoreFood: (food, sat) => {
      game.survivalVitals.restoreFood(food, sat);
    },
    onAbsorptionChange: (amount) => {
      game.survivalVitals.setAbsorption(amount);
    },
    onEffectApplied: (_id, _amp, _dur, beneficial) => {
      game.sound.playEffectApply(beneficial);
    },
    onParticleEmit: (colorHex) => {
      game.effects.spawnStatusParticles(
        game.player.posX,
        game.player.posY + 1.0,
        game.player.posZ,
        colorHex,
        3,
      );
    },
  });
  game.statusEffects.deserialize(savedMeta?.statusEffects);

  game.player = new PlayerController({
    position: initialPos,
    yaw: initialYaw,
    pitch: initialPitch,
    gameMode: game.gameMode,
    wearingSnowBoots: game.wearingSnowBoots,
  });

  game.itemEntityManager = new ItemEntityManager(game.renderer.scene, game.atlas, {
    buildMeshes: true,
  });
  if (savedMeta?.droppedItems) {
    game.itemEntityManager.deserialize(savedMeta.droppedItems);
  }

  game.projectileManager = new ProjectileManager(game.renderer.scene, {
    buildMeshes: true,
    tileCanvases: game.atlas.tileCanvases,
    callbacks: {
      onHitTargetBlock: (x, y, z, power, durationTicks = 20) => {
        game.redstoneEngine.triggerTargetBlock(x, y, z, power, durationTicks);
        game.sound.playArrowHit();
        game.hud.showToast(`🎯 命中标靶方块（信号强度 ${power}）`, 'success', 1500);
      },
      onArrowHitBlock: () => {
        game.sound.playArrowHit();
      },
      onHitPlayer: (damage, source, knockback) => {
        const mods = game.statusEffects.getModifiers(game.player.inWater);
        const armor = game.inventory.getArmorStats();
        game.survivalVitals.applyDamage(damage, source, {
          gameMode: game.gameMode,
          armorDefense: armor.defense,
          armorToughness: armor.toughness,
          resistanceMult: mods.damageTakenMult,
          fireImmune: mods.fireImmune,
          helmetWorn: armor.hasHelmet,
          knockbackDir: knockback,
          playerPosY: game.player.posY,
        });
      },
      onSnowballImpact: (pos) => {
        game.effects.spawnBlockBreakBurst(pos, 0xeaf6ff, 8);
        game.sound.playSnowStep();
      },
      onTntSmoke: (pos) => {
        game.effects.spawnSmoke(pos[0], pos[1], pos[2], 3);
      },
      onTntChained: (x, y, z, prevMeta) => {
        game.redstoneEngine.onBlockBroken(x, y, z, BlockId.TNT, prevMeta);
      },
      onExplosion: (pos, radius) => {
        game.effects.spawnExplosion(pos[0], pos[1], pos[2], radius);
        game.sound.playExplosion();
        game.redstoneEngine.emitVibration(
          Math.floor(pos[0]),
          Math.floor(pos[1]),
          Math.floor(pos[2]),
          15,
        );
      },
      onBlockDestroyedByExplosion: (bx, by, bz, prevId, prevMeta, dropChance) => {
        const spilled = game.redstoneEngine.getContainerSlotsForSpill(bx, by, bz);
        for (let i = 0; i < spilled.length; i++) {
          game.itemEntityManager.spawnBlockDrop(spilled[i].blockId, spilled[i].count, [bx, by, bz]);
        }
        game.copperSystem.onBlockBroken(bx, by, bz);
        game.cavesSystem.onBlockBroken(bx, by, bz, prevId, prevMeta);
        game.fluidSystem.onBlockBroken(bx, by, bz, prevId);
        game.redstoneEngine.onBlockBroken(bx, by, bz, prevId, prevMeta);
        if (Math.random() < dropChance) {
          const drops = resolveBlockDrops(prevId, prevMeta, BlockId.DIAMOND_PICKAXE);
          for (let i = 0; i < drops.length; i++) {
            game.itemEntityManager.spawnBlockDrop(drops[i].blockId, drops[i].count, [bx, by, bz]);
          }
        }
      },
      onFallingStalactiteHitPlayer: (fallDistance) => {
        const mods = game.statusEffects.getModifiers(game.player.inWater);
        const armor = game.inventory.getArmorStats();
        game.survivalVitals.applyFallingStalactite(fallDistance, {
          gameMode: game.gameMode,
          armorDefense: armor.defense,
          armorToughness: armor.toughness,
          resistanceMult: mods.damageTakenMult,
          helmetWorn: armor.hasHelmet,
          playerPosY: game.player.posY,
        });
      },
      onStalactiteShatter: (pos, height) => {
        game.sound.playDripstoneBreak();
        game.effects.spawnBlockBreak(
          [Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2])],
          BlockId.POINTED_DRIPSTONE,
          game.atlas.blockColors,
        );
        game.itemEntityManager.spawnBlockDrop(BlockId.POINTED_DRIPSTONE, height, [
          Math.floor(pos[0]),
          Math.floor(pos[1]),
          Math.floor(pos[2]),
        ]);
      },
    },
  });
}
