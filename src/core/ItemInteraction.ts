import { BlockId, getToolProps, isCandleBlock, isMusicDisc } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import { type PlayerWorldAccess } from '../player/PlayerController';
import { applyWorkstationInteractionResult } from './PlayerActions';
import { type Game } from './Game';

export function createItemInteraction(game: Game): NonNullable<PlayerWorldAccess['onUseItemOnBlock']> {
  return (
    x: number,
    y: number,
    z: number,
    itemId: BlockId,
    targetBlockId: BlockId,
    hit,
  ): boolean => {
    game.sound.unlock();

    // Honeycomb waxing & Copper Axe scraping
    if (itemId === BlockId.HONEYCOMB) {
      const applied = game.copperSystem.tryApplyWax(x, y, z);
      if (applied) {
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        game.hud.showToast('已涂蜡保护（防止氧化）', 'success', 1400);
      }
      return applied;
    }
    if (getToolProps(itemId)?.kind === 'axe') {
      const res = game.copperSystem.tryScrape(x, y, z);
      if (res.scraped) {
        game.hud.showToast(
          res.kind === 'wax' ? '已刮除蜡层' : '已刮除一层氧化',
          'info',
          1400,
        );
      }
      return res.scraped;
    }

    // Flint & Steel: ignite TNT, relight Campfire, light Candle, or place Fire
    if (itemId === BlockId.FLINT_AND_STEEL) {
      if (targetBlockId === BlockId.TNT) {
        game.chunkManager.setBlock(x, y, z, BlockId.AIR, 0);
        game.redstoneEngine.onBlockBroken(x, y, z, BlockId.TNT, 0);
        game.projectileManager.spawnPrimedTnt(x, y, z, 80);
        game.sound.playFuse();
        game.hud.showToast('已点燃 TNT！快退后！', 'info', 1400);
        return true;
      }
      if (targetBlockId === BlockId.CAMPFIRE) {
        const meta = game.chunkManager.getMeta(x, y, z);
        if ((meta & 0x04) !== 0) {
          game.chunkManager.setMeta(x, y, z, meta & ~0x04);
          game.sound.playCandleIgnite();
          game.hud.showToast('已重新点燃营火', 'success', 1300);
          return true;
        }
      }
      if (isCandleBlock(targetBlockId)) {
        const lit = game.cavesSystem.tryIgniteCandle(x, y, z);
        if (lit) {
          game.hud.showToast('已点燃蜡烛', 'success', 1300);
        }
        return lit;
      }
      if (hit) {
        const [px, py, pz] = hit.placePos;
        if (py >= MIN_Y && py <= MAX_Y && game.chunkManager.getBlock(px, py, pz) === BlockId.AIR) {
          game.chunkManager.setBlock(px, py, pz, BlockId.FIRE, 0);
          game.fluidSystem.onBlockPlaced(px, py, pz, BlockId.FIRE, 0);
          game.redstoneEngine.onBlockPlaced(px, py, pz, BlockId.FIRE, 0);
          game.sound.playCandleIgnite();
          return true;
        }
      }
      return false;
    }

    // Torch lighting Candles
    if (itemId === BlockId.TORCH && isCandleBlock(targetBlockId)) {
      const lit = game.cavesSystem.tryIgniteCandle(x, y, z);
      if (lit) {
        game.hud.showToast('已点燃蜡烛', 'success', 1300);
      }
      return lit;
    }

    // Stack matching Candle (1 -> 2 -> 3 -> 4)
    if (isCandleBlock(itemId) && itemId === targetBlockId) {
      const added = game.cavesSystem.tryAddCandle(x, y, z, itemId);
      if (added) {
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        return true;
      }
      return false;
    }

    // Plant hanging Cave Vine from Glow Berries beneath solid ceiling
    if (itemId === BlockId.GLOW_BERRIES && hit && hit.normal[1] < 0) {
      const planted = game.cavesSystem.tryPlantGlowBerry(x, y, z);
      if (planted) {
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        game.sound.playBerryPluck();
        game.effects.spawnBerrySpores([x + 0.5, y + 0.5, z + 0.5], 6);
        game.hud.showToast('已倒挂种植洞穴藤蔓', 'success', 1300);
      }
      return planted;
    }

    // Release Axolotl from Axolotl Bucket
    if (itemId === BlockId.AXOLOTL_BUCKET) {
      const held = game.inventory.getSelectedSlot();
      if (held.blockId !== itemId || held.count < 1) return false;
      const ax = game.spawnAxolotl([x + 0.5, y + 0.15, z + 0.5]);
      applyWorkstationInteractionResult(game, {
        handled: true, replaceHeldItem: BlockId.BUCKET,
      }, [x, y, z]);
      game.hud.showToast(`已释放美西螈 (${ax.morph})`, 'success', 1500);
      return true;
    }

    // Bone Meal growth & lush moss spreading
    if (itemId === BlockId.BONE_MEAL) {
      const res = game.fluidSystem.applyBoneMeal(x, y, z);
      if (res.applied) {
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        if (res.message) {
          game.hud.showToast(res.message, 'success', 1400);
        }
        return true;
      }
      return false;
    }

    // Hoes: till Grass/Dirt -> Farmland or Rooted Dirt -> Dirt + Hanging Roots
    if (getToolProps(itemId)?.kind === 'hoe') {
      return game.fluidSystem.interactFarmlandTill(x, y, z);
    }

    // Buckets: Cauldron interaction or world fluid placement/scooping
    if (
      itemId === BlockId.BUCKET ||
      itemId === BlockId.WATER_BUCKET ||
      itemId === BlockId.LAVA_BUCKET ||
      itemId === BlockId.POWDER_SNOW_BUCKET
    ) {
      if (targetBlockId === BlockId.CAULDRON) {
        const cRes = game.fluidSystem.interactCauldron(x, y, z, itemId);
        if (cRes.handled) {
          return applyWorkstationInteractionResult(game, cRes, [x, y, z]);
        }
      }
      if (hit) {
        const bRes = game.fluidSystem.interactBucket([x, y, z], hit.placePos, itemId);
        return applyWorkstationInteractionResult(game, bRes, hit.placePos);
      }
      return false;
    }

    // Wheat Seeds on Farmland
    if (itemId === BlockId.WHEAT_SEEDS && targetBlockId === BlockId.FARMLAND) {
      if (y + 1 <= MAX_Y && game.chunkManager.getBlock(x, y + 1, z) === BlockId.AIR) {
        game.chunkManager.setBlock(x, y + 1, z, BlockId.WHEAT_CROPS, 0);
        game.fluidSystem.onBlockPlaced(x, y + 1, z, BlockId.WHEAT_CROPS, 0);
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        game.sound.playClick(true);
        return true;
      }
      return false;
    }

    // String -> Tripwire placement
    if (itemId === BlockId.STRING && hit) {
      const [px, py, pz] = hit.placePos;
      if (py >= MIN_Y && py <= MAX_Y && game.chunkManager.getBlock(px, py, pz) === BlockId.AIR) {
        game.chunkManager.setBlock(px, py, pz, BlockId.TRIPWIRE, 0);
        game.redstoneEngine.onBlockPlaced(px, py, pz, BlockId.TRIPWIRE, 0);
        if (game.gameMode === 'survival') {
          game.inventory.consumeSelected(1);
        }
        game.sound.playClick(false);
        return true;
      }
      return false;
    }

    // Book on Lectern & Music Disc on Jukebox
    if (itemId === BlockId.BOOK && targetBlockId === BlockId.LECTERN) {
      const res = game.fluidSystem.interactLectern(x, y, z, itemId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }
    if (isMusicDisc(itemId) && targetBlockId === BlockId.JUKEBOX) {
      const res = game.fluidSystem.interactJukebox(x, y, z, itemId);
      return applyWorkstationInteractionResult(game, res, [x, y, z]);
    }

    return false;
  };
}
