import type { Vec3 } from '../../core/types';
import {
  BlockId,
  getBlockDef,
  getToolProps,
  isBlockSolidAt,
  isCandleBlock,
  isOxidizableCopper,
  isWaxedCopper,
} from '../../voxel/BlockRegistry';

/**
 * Returns a contextual Chinese interaction hint for Phase 3 Copper & Phase 4 Cave
 * items/tools (`SPYGLASS`, `HONEYCOMB`, any Axe, `FLINT_AND_STEEL`, `TORCH` on candle,
 * matching `CANDLE*` stacking, `GLOW_BERRIES` ceiling planting / vine extending, `AXOLOTL_BUCKET`),
 * or `null` if not applicable.
 */
export function getCopperItemInteractionHint(
  heldItemId: BlockId | number,
  targetBlockId: BlockId | number | null,
  targetMeta = 0,
  faceNormal?: Vec3,
): string | null {
  if (heldItemId === BlockId.SPYGLASS) {
    return '长按右键 望远镜缩放 (4.5×)';
  }
  if (targetBlockId === null || targetBlockId === BlockId.AIR) {
    return null;
  }
  if (heldItemId === BlockId.HONEYCOMB && isOxidizableCopper(targetBlockId)) {
    return '右键 涂蜡防氧化';
  }
  if (getToolProps(heldItemId)?.kind === 'axe') {
    if (isWaxedCopper(targetBlockId)) {
      return '右键 刮除涂蜡';
    }
    if (
      isOxidizableCopper(targetBlockId) &&
      getBlockDef(targetBlockId).prevOxidationId !== undefined
    ) {
      return '右键 刮除一层氧化';
    }
  }
  if (isCandleBlock(targetBlockId)) {
    const lit = (targetMeta & 0x04) !== 0;
    const count = (targetMeta & 0x03) + 1;
    if ((heldItemId === BlockId.FLINT_AND_STEEL || heldItemId === BlockId.TORCH) && !lit) {
      return '右键 点燃蜡烛';
    }
    if (isCandleBlock(heldItemId) && heldItemId === targetBlockId && count < 4) {
      return `右键 叠放蜡烛 (${count}→${count + 1})`;
    }
    if (lit) {
      return '右键 熄灭蜡烛';
    }
  }
  if (targetBlockId === BlockId.CAVE_VINES && (targetMeta & 0x01) !== 0) {
    return '右键 采摘发光浆果';
  }
  if (
    heldItemId === BlockId.GLOW_BERRIES &&
    faceNormal &&
    faceNormal[1] < 0 &&
    (isBlockSolidAt(targetBlockId, targetMeta) || targetBlockId === BlockId.CAVE_VINES)
  ) {
    return targetBlockId === BlockId.CAVE_VINES
      ? '右键 向下延伸洞穴藤蔓'
      : '右键 倒挂种植洞穴藤蔓';
  }
  if (heldItemId === BlockId.AXOLOTL_BUCKET) {
    return '右键 放置美西螈';
  }
  return null;
}

/** Alias covering both Phase 3 Copper and Phase 4 Caves & Cliffs contextual item hints. */
export const getItemInteractionHint = getCopperItemInteractionHint;
