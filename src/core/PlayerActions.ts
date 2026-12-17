import { type Vec3 } from './types';
import { BlockId, getFoodProps } from '../voxel/BlockRegistry';
import { type FoodUseSpec } from '../player/SurvivalVitals';
import { type WorkstationInteractionResult } from '../systems/fluids/FluidAndWorkstationSystem';
import { type Game } from './Game';

export function triggerHandSwing(game: Game): void {
  game.viewmodel?.triggerSwing();
  game.playerAvatar?.triggerSwing();
}

export function syncArmorEquipment(game: Game): void {
  const armorSlots = game.inventory.getArmorSlots();
  const stats = game.inventory.getArmorStats();
  game.wearingSnowBoots = stats.hasLeatherBoots;
  game.player?.setWearingSnowBoots(stats.hasLeatherBoots);
  game.hud?.setWearingSnowBoots(stats.hasLeatherBoots);
  game.hud?.updateArmorSlots(armorSlots);
  game.menuOverlay?.setWearingSnowBoots(stats.hasLeatherBoots);
  game.playerAvatar?.setArmorSlots(armorSlots);
  game.playerAvatar?.setWearingSnowBoots(stats.hasLeatherBoots);
}

export function buildFoodUseSpec(game: Game, itemId: BlockId): FoodUseSpec | null {
  const props = getFoodProps(itemId);
  if (!props) return null;
  return {
    itemId,
    nutrition: props.nutrition,
    saturationMod: props.saturationMod,
    alwaysEdible: props.alwaysEdible,
    isDrink: props.isDrink,
    clearsEffects: itemId === BlockId.MILK_BUCKET,
    returnItem: props.returnItem,
    colorHex: game.atlas.blockColors.get(itemId) ?? 0xd89c52,
    effects: props.effects,
  };
}

export function firePlayerArrow(game: Game, charge: number): void {
  if (game.gameMode === 'survival') {
    if (!game.inventory.consumeIngredients([{ blockId: BlockId.ARROW, count: 1 }])) return;
  }
  const clamped = Math.max(0.15, Math.min(1.0, charge));
  const speed = 12 + clamped * 26;
  const power = 0.5 + clamped * 1.0;
  const eye = game.player.getEyePosition();
  const look = game.player.getLookDirection();
  game.projectileManager.spawnArrow(
    [eye[0] + look[0] * 0.55, eye[1] - 0.1 + look[1] * 0.55, eye[2] + look[2] * 0.55],
    [look[0] * speed, look[1] * speed + 1.2, look[2] * speed],
    power,
    true,
  );
  game.sound.playBowShoot();
  triggerHandSwing(game);
}

export function applyWorkstationInteractionResult(
  game: Game,
  res: WorkstationInteractionResult,
  dropPos: Vec3,
): boolean {
  if (!res.handled) return false;
  const extRes = res as WorkstationInteractionResult & {
    consumedItem?: boolean;
    message?: string;
  };
  const consumeCount = res.consumeHeldCount ?? (extRes.consumedItem ? 1 : 0);

  if (res.replaceHeldItem !== undefined) {
    const idx = game.inventory.selectedHotbarIndex;
    const cur = game.inventory.getSlot(idx);
    if (game.gameMode === 'survival') {
      if (cur.count <= 1) {
        game.inventory.setSlot(idx, res.replaceHeldItem, 1);
      } else {
        game.inventory.consumeSelected(1);
        const added = game.inventory.addItem(res.replaceHeldItem, 1);
        if (added <= 0) {
          game.itemEntityManager.spawnBlockDrop(res.replaceHeldItem, 1, dropPos);
        }
      }
    }
  } else if (consumeCount > 0 && game.gameMode === 'survival') {
    game.inventory.consumeSelected(consumeCount);
  }

  if (res.giveItem) {
    const added = game.inventory.addItem(res.giveItem.blockId, res.giveItem.count);
    const leftover = res.giveItem.count - added;
    if (leftover > 0) {
      game.itemEntityManager.spawnBlockDrop(res.giveItem.blockId, leftover, dropPos);
    }
  }
  const toastMsg = res.toast ?? extRes.message;
  if (toastMsg) {
    game.hud.showToast(toastMsg, 'info', 1600);
  }
  return true;
}
