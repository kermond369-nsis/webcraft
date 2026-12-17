import {
  BlockId,
  getBlockDef,
  isAmethystBlock,
  isArmorItem,
  isFoodOrDrink,
  isPowderSnow,
} from '../voxel/BlockRegistry';
import { MAX_Y } from '../voxel/Chunk';
import { type PlayerWorldAccess } from '../player/PlayerController';
import { triggerHandSwing, syncArmorEquipment, buildFoodUseSpec } from './PlayerActions';
import { createBlockInteraction } from './BlockInteraction';
import { createItemInteraction } from './ItemInteraction';
import { type Game } from './Game';

export function createPlayerWorldAccess(game: Game): PlayerWorldAccess {
  return {
    getBlock: (x: number, y: number, z: number): BlockId => {
      return game.chunkManager.getBlock(x, y, z);
    },
    getMeta: (x: number, y: number, z: number): number => {
      return game.chunkManager.getMeta(x, y, z);
    },
    isChunkLoaded: (cx: number, cz: number): boolean => {
      return game.chunkManager.isChunkLoaded(cx, cz);
    },
    onHandSwing: (): void => {
      triggerHandSwing(game);
    },
    onLanded: (fallDistance: number, landedBlockId: BlockId, landedMeta: number) => {
      if (!game.survivalVitals || !game.statusEffects) return;
      const mods = game.statusEffects.getModifiers(game.player.inWater);
      const armor = game.inventory.getArmorStats();
      const res = game.survivalVitals.applyLanding(
        fallDistance,
        landedBlockId,
        landedMeta,
        mods.jumpBoostLevel,
        mods.slowFalling,
        {
          gameMode: game.gameMode,
          armorDefense: armor.defense,
          armorToughness: armor.toughness,
          resistanceMult: mods.damageTakenMult,
          fireImmune: mods.fireImmune,
          helmetWorn: armor.hasHelmet,
          isSneaking: game.player.isSneaking,
          playerPosY: game.player.posY,
        },
      );
      if (fallDistance >= 2.0) {
        game.redstoneEngine.emitVibration(
          Math.floor(game.player.posX),
          Math.floor(game.player.posY),
          Math.floor(game.player.posZ),
          5,
        );
      }
      if (res.bounceVelY > 0) {
        game.sound.playSplash(0.45);
        return { bounceVelY: res.bounceVelY };
      }
      return undefined;
    },
    onBlockDrops: (bx: number, by: number, bz: number, drops): void => {
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        if (d.blockId !== BlockId.AIR && d.count > 0) {
          game.itemEntityManager.spawnBlockDrop(d.blockId, d.count, [bx, by, bz]);
        }
      }
    },
    onBreakBlock: (x: number, y: number, z: number, prevBlockId: BlockId): void => {
      game.sound.unlock();
      const prevMeta = game.chunkManager.getMeta(x, y, z);

      // Spill container/jukebox/lectern contents BEFORE block entity is cleared!
      const spilled = game.redstoneEngine.getContainerSlotsForSpill(x, y, z);
      if (spilled.length > 0) {
        for (let i = 0; i < spilled.length; i++) {
          game.itemEntityManager.spawnBlockDrop(spilled[i].blockId, spilled[i].count, [x, y, z]);
        }
      }

      const changed = game.chunkManager.setBlock(x, y, z, BlockId.AIR, 0);
      if (changed) {
        // Close open container modal if the broken block is the currently inspected container
        const openPos = game.hud.getOpenContainerPos();
        if (openPos && openPos[0] === x && openPos[1] === y && openPos[2] === z) {
          game.hud.closeContainer();
        }
        game.effects.spawnBlockBreak([x, y, z], prevBlockId, game.atlas.blockColors);

        // Material-specific break audio
        if (isAmethystBlock(prevBlockId)) {
          game.sound.playAmethystChime();
        } else if (
          prevBlockId === BlockId.POINTED_DRIPSTONE ||
          prevBlockId === BlockId.DRIPSTONE_BLOCK
        ) {
          game.sound.playDripstoneBreak();
        } else if (isPowderSnow(prevBlockId) || prevBlockId === BlockId.SNOW_BLOCK) {
          game.sound.playSnowStep();
        }

        if (game.gameMode === 'survival') {
          game.survivalVitals.addExhaustion(0.005);
        }

        game.copperSystem.onBlockBroken(x, y, z);
        game.cavesSystem.onBlockBroken(x, y, z, prevBlockId, prevMeta);
        game.fluidSystem.onBlockBroken(x, y, z, prevBlockId);
        game.redstoneEngine.onBlockBroken(x, y, z, prevBlockId, prevMeta);
        game.redstoneEngine.emitVibration(x, y, z, 12);
      }
    },
    onPlaceBlock: (
      x: number,
      y: number,
      z: number,
      blockId: BlockId,
      meta: number,
    ): boolean => {
      game.sound.unlock();

      // Two-block tall doors: place synchronized lower + upper halves
      if (blockId === BlockId.IRON_DOOR || blockId === BlockId.OAK_DOOR) {
        if (y + 1 > MAX_Y) return false;
        const above = game.chunkManager.getBlock(x, y + 1, z);
        if (above !== BlockId.AIR && above !== BlockId.WATER) return false;

        const lowerMeta = meta & ~0x08;
        const upperMeta = lowerMeta | 0x08;
        const lowerOk = game.chunkManager.setBlock(x, y, z, blockId, lowerMeta);
        if (!lowerOk) return false;
        game.chunkManager.setBlock(x, y + 1, z, blockId, upperMeta);
        game.redstoneEngine.onBlockPlaced(x, y, z, blockId, lowerMeta);
        game.redstoneEngine.onBlockPlaced(x, y + 1, z, blockId, upperMeta);
        game.redstoneEngine.emitVibration(x, y, z, 13);
        return true;
      }

      const ok = game.chunkManager.setBlock(x, y, z, blockId, meta);
      if (ok) {
        game.cavesSystem.onBlockPlaced(x, y, z, blockId, meta);
        game.fluidSystem.onBlockPlaced(x, y, z, blockId, meta);
        if (isAmethystBlock(blockId)) {
          game.sound.playAmethystChime(2);
        } else if (isPowderSnow(blockId) || blockId === BlockId.SNOW_BLOCK) {
          game.sound.playSnowStep();
        } else if (blockId === BlockId.ANVIL) {
          game.sound.playAnvil();
        }
        game.redstoneEngine.onBlockPlaced(x, y, z, blockId, meta);
        game.redstoneEngine.emitVibration(x, y, z, 13);
      }
      return ok;
    },
    onInteractBlock: createBlockInteraction(game),
    onUseItemOnBlock: createItemInteraction(game),
    onUseItem: (itemId: BlockId, rightClicked: boolean, rightDown: boolean): boolean => {
      game.sound.unlock();

      // Quick-equip armor on right-click
      if (rightClicked && isArmorItem(itemId)) {
        if (game.inventory.tryEquipArmorFromSlot(game.inventory.selectedHotbarIndex)) {
          syncArmorEquipment(game);
          game.sound.playClick(true);
          game.hud.showToast(`已装备 ${getBlockDef(itemId).displayName}`, 'success', 1300);
          return true;
        }
      }

      // Snowball throw on right-click
      if (rightClicked && itemId === BlockId.SNOWBALL) {
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        const eye = game.player.getEyePosition();
        const look = game.player.getLookDirection();
        game.projectileManager.spawnSnowball(
          [eye[0] + look[0] * 0.5, eye[1] - 0.1 + look[1] * 0.5, eye[2] + look[2] * 0.5],
          [look[0] * 22, look[1] * 22 + 1.5, look[2] * 22],
          true,
        );
        game.sound.playBowShoot();
        triggerHandSwing(game);
        return true;
      }

      // Bow drawing (release handled in main loop)
      if (itemId === BlockId.BOW) {
        if (rightDown) {
          const hasAmmo =
            game.gameMode === 'creative' || game.inventory.hasItem(BlockId.ARROW);
          if (hasAmmo) {
            game.bowDrawing = true;
            return true;
          }
          if (rightClicked) {
            game.hud.showToast('背包中没有箭矢！', 'info', 1400);
          }
        }
        return false;
      }

      // Edible foods, drinkable potions, and Milk Bucket (32-tick hold)
      if (isFoodOrDrink(itemId) && rightDown) {
        const spec = buildFoodUseSpec(game, itemId);
        if (spec && game.survivalVitals.startUseFood(spec, game.gameMode)) {
          return true;
        }
      }

      return false;
    },
    onSpyglassChange: (active: boolean): void => {
      game.setSpyglassActive(active && game.player.getCameraMode() === 'first');
    },
  };
}
