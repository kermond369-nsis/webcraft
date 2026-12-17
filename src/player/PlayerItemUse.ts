/**
 * Player right-click handling: contextual tool/item actions on blocks,
 * interactive-block opening, slab/candle merging, block placement and
 * self/air item use. Also owns block placement metadata computation.
 */

import type { InputManager } from '../core/InputManager';
import type { GameMode, Vec3 } from '../core/types';
import {
  BlockId,
  getToolProps,
  isAmethystBudOrCluster,
  isBlockSolidAt,
  isCandleBlock,
  isCopperBlock,
  isInteractiveBlock,
  isItemOnly,
  isRailBlock,
  isSlabBlock,
  isStairBlock,
} from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import type { RaycastHit } from '../voxel/Raycaster';
import type { Inventory } from './Inventory';
import {
  doesBlockIntersectPlayerBody,
  doesPlacedShapeIntersectPlayerBody,
  type AABBBox,
} from './PlayerCollision';
import { PLACE_REPEAT_COOLDOWN } from './PlayerConstants';
import type { PlayerWorldAccess } from './PlayerController';

export interface PlayerItemUseHost {
  gameMode: GameMode;
  isSneaking: boolean;
  targetHit: RaycastHit | null;
  placeCooldown: number;
  posX: number;
  posY: number;
  posZ: number;
  boxScratch: AABBBox[];
  getLookDirection(): Vec3;
}

/**
 * Resolves horizontal cardinal facing `0..3` from a look direction vector:
 * `0 = North (-Z), 1 = East (+X), 2 = South (+Z), 3 = West (-X)`.
 */
function horizontalFacingFromLook(lookDir: Vec3): number {
  const [lx, , lz] = lookDir;
  if (Math.abs(lx) > Math.abs(lz)) {
    return lx > 0 ? 1 : 3;
  }
  return lz > 0 ? 2 : 0;
}

/**
 * Resolves 6-direction facing `0..5` from a look direction vector:
 * `0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X), 4=Up(+Y), 5=Down(-Y)`.
 */
function facing6FromLook(lookDir: Vec3): number {
  const [, ly] = lookDir;
  if (Math.abs(ly) >= 0.7071) {
    return ly > 0 ? 4 : 5;
  }
  return horizontalFacingFromLook(lookDir);
}

function oppositeFacing6(dir: number): number {
  switch (dir) {
    case 0:
      return 2;
    case 1:
      return 3;
    case 2:
      return 0;
    case 3:
      return 1;
    case 4:
      return 5;
    case 5:
      return 4;
    default:
      return 0;
  }
}

/**
 * Maps a clicked block face normal to wall/floor/ceiling mount bits `0..5`:
 * `0=floor, 1=wall +X (attached -X), 2=wall -X (attached +X), 3=wall +Z (attached -Z), 4=wall -Z (attached +Z), 5=ceiling`.
 */
function mountFromFaceNormal(normal: Vec3): number {
  const [nx, ny, nz] = normal;
  if (ny > 0) return 0;
  if (nx > 0) return 1;
  if (nx < 0) return 2;
  if (nz > 0) return 3;
  if (nz < 0) return 4;
  if (ny < 0) return 5;
  return 0;
}

/**
 * Computes the initial placement `meta` byte for directional/mountable blocks,
 * slabs, stairs, 6-direction machines/rods, Amethyst buds/clusters, Pointed Dripstone,
 * Candles, Logs/Hay Bales, Furnaces, Lanterns, Ladders, Rails, Beds, and Gates.
 * Returns `null` when placement on the targeted surface is disallowed (e.g. ceiling torch, floor ladder).
 */
export function computePlacementMeta(
  blockId: BlockId,
  hit: RaycastHit,
  lookDir: Vec3,
  world?: Pick<PlayerWorldAccess, 'getBlock' | 'getMeta'>,
): number | null {
  const [nx, ny, nz] = hit.normal;
  // Fractional Y within the targeted voxel (immune to integer boundary floor wrap)
  const localHitY = hit.hitPoint ? hit.hitPoint[1] - hit.blockPos[1] : 0;

  if (isSlabBlock(blockId)) {
    // Top slab (1) when clicking underside of a block or upper half of a side face; else bottom slab (0)
    return ny < 0 || (ny === 0 && localHitY >= 0.5) ? 1 : 0;
  }

  if (isStairBlock(blockId)) {
    // Facing 0..3 = direction stairs ascend (away from player); bit 2 (0x04) = upside-down
    const facing = horizontalFacingFromLook(lookDir);
    const upsideDown = ny < 0 || (ny === 0 && localHitY >= 0.5) ? 0x04 : 0;
    return facing | upsideDown;
  }

  if (isAmethystBudOrCluster(blockId)) {
    // 6-dir facing outward along clicked face normal: 4=Up, 5=Down, 1=E, 3=W, 2=S, 0=N
    if (ny > 0) return 4;
    if (ny < 0) return 5;
    if (nx > 0) return 1;
    if (nx < 0) return 3;
    if (nz > 0) return 2;
    if (nz < 0) return 0;
    return 4;
  }

  if (isCandleBlock(blockId)) {
    // Initial meta = 0 (1 unlit candle)
    return 0;
  }

  if (isRailBlock(blockId)) {
    // 0 = N-S track, 1 = E-W track
    return horizontalFacingFromLook(lookDir) & 1;
  }

  switch (blockId) {
    case BlockId.POINTED_DRIPSTONE: {
      // 0 = stalactite tip (pointing down) if placed on ceiling underside or below another stalactite
      if (ny < 0) return 0;
      if (world) {
        const [px, py, pz] = hit.placePos;
        const aboveId = world.getBlock(px, py + 1, pz);
        if (
          ny === 0 &&
          aboveId === BlockId.POINTED_DRIPSTONE &&
          ((world.getMeta ? world.getMeta(px, py + 1, pz) : 0) & 1) === 0
        ) {
          return 0;
        }
      }
      // 1 = stalagmite tip (pointing up)
      return 1;
    }
    case BlockId.CAVE_VINES: {
      // Creative-placed cave vine starts as glowing berried tip (bit 0 = berried, bit 1 = tip)
      return 0x03;
    }
    case BlockId.LIGHTNING_ROD: {
      // 6-dir pointing outward along clicked face normal: 4=Up, 5=Down, 1=E, 3=W, 2=S, 0=N
      if (ny > 0) return 4;
      if (ny < 0) return 5;
      if (nx > 0) return 1;
      if (nx < 0) return 3;
      if (nz > 0) return 2;
      if (nz < 0) return 0;
      return 4;
    }
    case BlockId.TORCH:
    case BlockId.SOUL_TORCH: {
      if (ny < 0) return null; // Torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REDSTONE_TORCH: {
      if (ny < 0) return null; // Redstone torches cannot hang from ceilings
      return mountFromFaceNormal(hit.normal) | 0x08; // Starts LIT
    }
    case BlockId.LANTERN:
    case BlockId.SOUL_LANTERN: {
      // bit 0 = 1 when hung from a ceiling underside, 0 when standing on floor/side
      return ny < 0 ? 1 : 0;
    }
    case BlockId.LADDER:
    case BlockId.TRIPWIRE_HOOK: {
      if (ny !== 0) return null; // Wall-mounted only
      if (nz < 0) return 0; // Attached to +Z wall, facing North (-Z)
      if (nx > 0) return 1; // Attached to -X wall, facing East (+X)
      if (nz > 0) return 2; // Attached to -Z wall, facing South (+Z)
      if (nx < 0) return 3; // Attached to +X wall, facing West (-X)
      return null;
    }
    case BlockId.LEVER:
    case BlockId.STONE_BUTTON:
    case BlockId.OAK_BUTTON: {
      return mountFromFaceNormal(hit.normal);
    }
    case BlockId.REPEATER:
    case BlockId.COMPARATOR:
    case BlockId.IRON_DOOR:
    case BlockId.OAK_DOOR:
    case BlockId.RED_BED:
    case BlockId.OAK_FENCE_GATE:
    case BlockId.BIG_DRIPLEAF: {
      return horizontalFacingFromLook(lookDir);
    }
    case BlockId.CHEST:
    case BlockId.TRAPPED_CHEST:
    case BlockId.FURNACE:
    case BlockId.BLAST_FURNACE:
    case BlockId.SMOKER:
    case BlockId.PUMPKIN:
    case BlockId.JACK_O_LANTERN:
    case BlockId.LECTERN:
    case BlockId.ANVIL: {
      return (horizontalFacingFromLook(lookDir) + 2) & 3;
    }
    case BlockId.OBSERVER: {
      return facing6FromLook(lookDir);
    }
    case BlockId.PISTON:
    case BlockId.STICKY_PISTON:
    case BlockId.DISPENSER:
    case BlockId.DROPPER:
    case BlockId.BARREL: {
      return oppositeFacing6(facing6FromLook(lookDir));
    }
    case BlockId.OAK_LOG:
    case BlockId.BIRCH_LOG:
    case BlockId.SPRUCE_LOG:
    case BlockId.HAY_BALE: {
      // Pillar axis: 0 = Y, 1 = X, 2 = Z
      if (Math.abs(nx) > 0) return 1;
      if (Math.abs(nz) > 0) return 2;
      return 0;
    }
    case BlockId.HOPPER: {
      if (ny === 0) {
        if (nx > 0) return 3;
        if (nx < 0) return 1;
        if (nz > 0) return 0;
        if (nz < 0) return 2;
      }
      return 5;
    }
    case BlockId.IRON_TRAPDOOR:
    case BlockId.OAK_TRAPDOOR: {
      const facing = (horizontalFacingFromLook(lookDir) + 2) & 3;
      const topBit = ny < 0 ? 0x08 : 0;
      return facing | topBit;
    }
    default:
      return 0;
  }
}

/**
 * Handles right-click / right-hold item use, interaction and block placement for one frame.
 */
export function updatePlayerItemUse(
  host: PlayerItemUseHost,
  dt: number,
  input: InputManager,
  inventory: Inventory,
  world: PlayerWorldAccess,
  emitHandSwing: (world: PlayerWorldAccess) => void,
): void {
  if (host.placeCooldown > 0) host.placeCooldown = Math.max(0, host.placeCooldown - dt);

  const rightClicked = input.consumeRightClick();
  const selected = inventory.getSelectedSlot();

  // --- Right-click: Spyglass, Tools, Interactive Blocks, Slab/Candle Merge, Placement, or Self-Use ---
  if (selected.blockId === BlockId.SPYGLASS) {
    // Spyglass zoom/pose is handled continuously above; never place or trigger block interaction while zooming
    return;
  }

  const hasHeldItem =
    selected.blockId !== BlockId.AIR &&
    (host.gameMode === 'creative' || selected.count > 0);

  if (host.targetHit) {
    const hit = host.targetHit;
    const [bx, by, bz] = hit.blockPos;
    const [px, py, pz] = hit.placePos;
    const [, ny] = hit.normal;
    const targetMeta = world.getMeta ? world.getMeta(bx, by, bz) : 0;

    // 1. Honeycomb waxing / ANY Axe scraping on Copper blocks
    if (
      hasHeldItem &&
      (selected.blockId === BlockId.HONEYCOMB ||
        getToolProps(selected.blockId)?.kind === 'axe') &&
      isCopperBlock(hit.blockId) &&
      world.onUseItemOnBlock
    ) {
      if (rightClicked) {
        const handled = world.onUseItemOnBlock(
          bx,
          by,
          bz,
          selected.blockId as BlockId,
          hit.blockId,
          hit,
        );
        if (handled !== false) {
          emitHandSwing(world);
          host.placeCooldown = PLACE_REPEAT_COOLDOWN;
        }
      }
      if (!input.rightDown) {
        host.placeCooldown = 0;
      }
      return;
    }

    // 2. Flint & Steel (Candle, TNT, Campfire) or Torch igniting an unlit Candle
    if (
      hasHeldItem &&
      ((selected.blockId === BlockId.FLINT_AND_STEEL &&
        (isCandleBlock(hit.blockId) ||
          hit.blockId === BlockId.TNT ||
          hit.blockId === BlockId.CAMPFIRE)) ||
        (selected.blockId === BlockId.TORCH &&
          isCandleBlock(hit.blockId) &&
          (targetMeta & 0x04) === 0)) &&
      world.onUseItemOnBlock
    ) {
      if (rightClicked) {
        const handled = world.onUseItemOnBlock(
          bx,
          by,
          bz,
          selected.blockId as BlockId,
          hit.blockId,
          hit,
        );
        if (handled !== false) {
          emitHandSwing(world);
          host.placeCooldown = PLACE_REPEAT_COOLDOWN;
        }
      }
      if (!input.rightDown) {
        host.placeCooldown = 0;
      }
      return;
    }

    // 3. Holding matching Candle + right-clicking existing matching Candle (count < 4) -> stack +1 in-place
    if (
      hasHeldItem &&
      isCandleBlock(selected.blockId) &&
      selected.blockId === hit.blockId &&
      (targetMeta & 0x03) < 3
    ) {
      if (rightClicked) {
        if (world.onUseItemOnBlock) {
          const handled = world.onUseItemOnBlock(
            bx,
            by,
            bz,
            selected.blockId as BlockId,
            hit.blockId,
            hit,
          );
          if (handled !== false) {
            emitHandSwing(world);
            host.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        } else {
          const stacked = world.onPlaceBlock?.(
            bx,
            by,
            bz,
            selected.blockId as BlockId,
            targetMeta + 1,
            hit,
            host.getLookDirection(),
          );
          if (stacked !== false) {
            if (host.gameMode === 'survival') {
              inventory.consumeSelected(1);
            }
            emitHandSwing(world);
            host.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
        }
      }
      if (!input.rightDown) {
        host.placeCooldown = 0;
      }
      return;
    }

    // 4. Holding Glow Berries + right-clicking underside (ny < 0) of solid ceiling OR existing Cave Vines -> plant/extend downward
    if (
      hasHeldItem &&
      selected.blockId === BlockId.GLOW_BERRIES &&
      ny < 0 &&
      (isBlockSolidAt(hit.blockId, targetMeta) || hit.blockId === BlockId.CAVE_VINES) &&
      py >= MIN_Y &&
      py <= MAX_Y
    ) {
      const belowExisting = world.getBlock(px, py, pz);
      if (belowExisting === BlockId.AIR || belowExisting === BlockId.WATER) {
        if (rightClicked) {
          if (world.onUseItemOnBlock) {
            const handled = world.onUseItemOnBlock(
              px,
              py,
              pz,
              BlockId.GLOW_BERRIES,
              hit.blockId,
              hit,
            );
            if (handled !== false) {
              emitHandSwing(world);
              host.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
          } else {
            const planted = world.onPlaceBlock?.(
              px,
              py,
              pz,
              BlockId.CAVE_VINES,
              0x02,
              hit,
              host.getLookDirection(),
            );
            if (planted !== false) {
              if (host.gameMode === 'survival') {
                inventory.consumeSelected(1);
              }
              emitHandSwing(world);
              host.placeCooldown = PLACE_REPEAT_COOLDOWN;
            }
          }
        }
        if (!input.rightDown) {
          host.placeCooldown = 0;
        }
        return;
      }
    }

    // 5. Non-sneaking right-click on an interactive block (Redstone, Containers, Workstations, Caves)
    // Only short-circuit if handled !== false so contextual items (e.g., BONE_MEAL on unberried CAVE_VINES) fall through!
    const targetInteractive = isInteractiveBlock(hit.blockId);
    if (targetInteractive && !host.isSneaking && world.onInteractBlock) {
      if (rightClicked) {
        const handled = world.onInteractBlock(bx, by, bz, hit.blockId);
        if (handled !== false) {
          emitHandSwing(world);
          host.placeCooldown = PLACE_REPEAT_COOLDOWN;
          return;
        }
      } else {
        if (!input.rightDown) {
          host.placeCooldown = 0;
        }
        return;
      }
    }

    // 6. Holding Axolotl Bucket + right-clicking a block -> spawn Axolotl at placePos
    if (hasHeldItem && selected.blockId === BlockId.AXOLOTL_BUCKET && world.onUseItemOnBlock) {
      const hasValidSpawnPos =
        (px !== bx || py !== by || pz !== bz) && py >= MIN_Y && py <= MAX_Y;
      if (hasValidSpawnPos && rightClicked) {
        const handled = world.onUseItemOnBlock(
          px,
          py,
          pz,
          BlockId.AXOLOTL_BUCKET,
          hit.blockId,
          hit,
        );
        if (handled !== false) {
          emitHandSwing(world);
          host.placeCooldown = PLACE_REPEAT_COOLDOWN;
        }
      }
      if (!input.rightDown) {
        host.placeCooldown = 0;
      }
      return;
    }

    // 6b. General MC 1.17 item-on-block actions (Buckets, Bone Meal, Flint & Steel fire, Hoes, Seeds, String)
    if (hasHeldItem && isItemOnly(selected.blockId)) {
      let handledOnBlock = false;
      if (rightClicked && world.onUseItemOnBlock) {
        const res = world.onUseItemOnBlock(
          bx,
          by,
          bz,
          selected.blockId as BlockId,
          hit.blockId,
          hit,
        );
        if (res === true) {
          handledOnBlock = true;
          emitHandSwing(world);
          host.placeCooldown = PLACE_REPEAT_COOLDOWN;
        }
      }
      if (!handledOnBlock && (rightClicked || input.rightDown) && world.onUseItem) {
        const used = world.onUseItem(selected.blockId as BlockId, rightClicked, input.rightDown);
        if (used === true && rightClicked) {
          emitHandSwing(world);
        }
      }
      if (!input.rightDown) {
        host.placeCooldown = 0;
      }
      return;
    }

    // 7. Block Placement (and Slab double-stack merge)
    if (rightClicked || (input.rightDown && host.placeCooldown <= 0)) {
      if (!hasHeldItem || isItemOnly(selected.blockId)) {
        return;
      }

      const placeId = selected.blockId as BlockId;
      const lookDir = host.getLookDirection();

      // 7a. Slab double-stacking: right-clicking inner face of a matching single slab merges to meta=2
      if (isSlabBlock(placeId) && hit.blockId === placeId) {
        const slabType = targetMeta & 3;
        const isInnerFaceMerge =
          (slabType === 0 && ny > 0) || (slabType === 1 && ny < 0);

        if (isInnerFaceMerge && !doesBlockIntersectPlayerBody(host, bx, by, bz)) {
          const merged = world.onPlaceBlock?.(bx, by, bz, placeId, 2, hit, lookDir);
          if (merged !== false) {
            if (host.gameMode === 'survival') {
              inventory.consumeSelected(1);
            }
            emitHandSwing(world);
            host.placeCooldown = PLACE_REPEAT_COOLDOWN;
          }
          return;
        }
      }

      // 7b. Standard placement at `placePos`
      const hasValidPlacePos =
        (px !== bx || py !== by || pz !== bz) && py >= MIN_Y && py <= MAX_Y;

      if (hasValidPlacePos) {
        const existing = world.getBlock(px, py, pz);
        const replaceable =
          existing === BlockId.AIR ||
          existing === BlockId.WATER ||
          existing === BlockId.LAVA ||
          existing === BlockId.TALL_GRASS ||
          existing === BlockId.FIRE;

        if (replaceable) {
          const placementMeta = computePlacementMeta(placeId, hit, lookDir, world);

          if (placementMeta !== null) {
            const isDoor = placeId === BlockId.IRON_DOOR || placeId === BlockId.OAK_DOOR;

            let upperClear = true;
            if (isDoor) {
              if (py + 1 > MAX_Y) {
                upperClear = false;
              } else {
                const above = world.getBlock(px, py + 1, pz);
                upperClear =
                  (above === BlockId.AIR || above === BlockId.WATER) &&
                  !doesBlockIntersectPlayerBody(host, px, py + 1, pz);
              }
            }

            const blockedByPlayer = doesPlacedShapeIntersectPlayerBody(
              host,
              px,
              py,
              pz,
              placeId,
              placementMeta,
            );

            if (upperClear && !blockedByPlayer) {
              const placed = world.onPlaceBlock?.(
                px,
                py,
                pz,
                placeId,
                placementMeta,
                hit,
                lookDir,
              );
              if (placed !== false) {
                if (host.gameMode === 'survival') {
                  inventory.consumeSelected(1);
                }
                emitHandSwing(world);
                host.placeCooldown = PLACE_REPEAT_COOLDOWN;
              }
            }
          }
        }
      }
    } else if (!input.rightDown) {
      host.placeCooldown = 0;
    }
  } else {
    // No block under crosshair -> forward air right-click / hold to item use (foods, potions, bow, snowballs)
    if (hasHeldItem && (rightClicked || input.rightDown) && world.onUseItem) {
      const used = world.onUseItem(selected.blockId as BlockId, rightClicked, input.rightDown);
      if (used === true && rightClicked) {
        emitHandSwing(world);
      }
    }
    if (!input.rightDown) {
      host.placeCooldown = 0;
    }
  }
}
