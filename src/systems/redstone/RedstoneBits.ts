/**
 * Shared Redstone Bit Conventions, Direction Tables, Tick Priority Tiers,
 * and Decoupled World Access Contracts for WebCraft Phase 2 & Phase 3.
 *
 * Bit Layout Contract (shared across RedstoneEngine, PistonSystem, GreedyMesher, PlayerController, Game):
 * - Horizontal facing `0..3`: `0=North(-Z), 1=East(+X), 2=South(+Z), 3=West(-X)`.
 * - 6-dir facing `0..5`: `0=N(-Z), 1=E(+X), 2=S(+Z), 3=W(-X), 4=Up(+Y), 5=Down(-Y)`.
 * - `power` byte:
 *   - `REDSTONE_DUST`: `power & 0x0f` = dust signal `0..15`.
 *   - Conductive solid blocks: low nibble `power & 0x0f` = WEAK power (`0..15`),
 *     high nibble `(power >> 4) & 0x0f` = STRONG power (`0..15`). Effective = `Math.max(weak, strong)`.
 *   - Other Redstone components: `power & 0x0f` = active/output signal strength `0..15`.
 * - `meta` byte:
 *   - `REDSTONE_DUST`: 8-bit visual connection mask (N:0-1, E:2-3, S:4-5, W:6-7; 0=none, 1=side, 2=up).
 *   - `REDSTONE_TORCH`: bits 0..2 mount (0=floor, 1=wall +X [att -X], 2=wall -X [att +X], 3=wall +Z [att -Z], 4=wall -Z [att +Z]), bit 3 (`0x08`) = LIT.
 *   - `LEVER`: bits 0..2 mount (0..5, 5=ceiling), bit 3 (`0x08`) = ON.
 *   - `STONE_BUTTON` / `OAK_BUTTON`: bits 0..2 mount (0..5), bit 3 (`0x08`) = PRESSED.
 *   - `PRESSURE_PLATE`: bit 0 (`0x01`) = PRESSED.
 *   - `REPEATER`: bits 0..1 output facing (0..3), bits 2..3 delay (0..3 -> 1..4 RT = 2/4/6/8 gt), bit 4 (`0x10`) = LIT, bit 5 (`0x20`) = LOCKED.
 *   - `COMPARATOR`: bits 0..1 output facing (0..3), bit 2 (`0x04`) = subtract mode, bit 4 (`0x10`) = LIT.
 *   - `OBSERVER`: bits 0..2 DETECTION face (0..5; output pulse emits from OPPOSITE face), bit 3 (`0x08`) = PULSING.
 *   - `PISTON` / `STICKY_PISTON`: bits 0..2 push facing (0..5), bit 3 (`0x08`) = EXTENDED.
 *   - `PISTON_HEAD`: bits 0..2 facing (0..5), bit 3 (`0x08`) = STICKY.
 *   - `IRON_DOOR` / `OAK_DOOR`: bits 0..1 facing (0..3), bit 2 (`0x04`) = OPEN, bit 3 (`0x08`) = UPPER HALF.
 *   - `IRON_TRAPDOOR`: bits 0..1 facing (0..3), bit 2 (`0x04`) = OPEN, bit 3 (`0x08`) = TOP-MOUNTED.
 *   - `NOTE_BLOCK`: bits 0..4 pitch (0..24), bit 5 (`0x20`) = prevPowered (rising-edge latch).
 *   - `HOPPER`: bits 0..2 output dir (5=Down, 0..3=NESW), bit 3 (`0x08`) = LOCKED.
 */

import type {
  BlockEntityData,
  ContainerState,
  InventorySlot,
  PistonMoveAnimation,
  Vec3,
} from '../../core/types';
import { BlockId, getMaxStackSize } from '../../voxel/BlockRegistry';
import { NOTE_PITCH_NAMES } from '../../audio/SoundEngine';

// =========================================================================
// Direction Constants & Offset Tables
// =========================================================================

export const enum DirH {
  NORTH = 0, // -Z
  EAST = 1,  // +X
  SOUTH = 2, // +Z
  WEST = 3,  // -X
}

export const enum Dir6 {
  NORTH = 0, // -Z
  EAST = 1,  // +X
  SOUTH = 2, // +Z
  WEST = 3,  // -X
  UP = 4,    // +Y
  DOWN = 5,  // -Y
}

export const DIR4_DX = new Int8Array([0, 1, 0, -1]);
export const DIR4_DZ = new Int8Array([-1, 0, 1, 0]);

export const DIR6_DX = new Int8Array([0, 1, 0, -1, 0, 0]);
export const DIR6_DY = new Int8Array([0, 0, 0, 0, 1, -1]);
export const DIR6_DZ = new Int8Array([-1, 0, 1, 0, 0, 0]);

const OPPOSITE_6 = new Uint8Array([
  Dir6.SOUTH,
  Dir6.WEST,
  Dir6.NORTH,
  Dir6.EAST,
  Dir6.DOWN,
  Dir6.UP,
]);

/** Opposite horizontal direction `(dir + 2) & 3`. */
export function oppositeDirH(dir: number): DirH {
  return ((dir + 2) & 3) as DirH;
}

/** Left (counter-clockwise from above) horizontal direction. */
export function leftDirH(dir: number): DirH {
  return ((dir + 3) & 3) as DirH;
}

/** Right (clockwise from above) horizontal direction. */
export function rightDirH(dir: number): DirH {
  return ((dir + 1) & 3) as DirH;
}

/** Opposite 6-way direction (`0..5`). */
export function oppositeDir6(dir: number): Dir6 {
  return OPPOSITE_6[dir & 7] as Dir6;
}

/**
 * Mount offset from a mounted component (Torch / Lever / Button) to its supporting block.
 * - `0`: floor -> attached `(0, -1, 0)`
 * - `1`: wall +X -> attached `(-1, 0, 0)`
 * - `2`: wall -X -> attached `(+1, 0, 0)`
 * - `3`: wall +Z -> attached `(0, 0, -1)`
 * - `4`: wall -Z -> attached `(0, 0, +1)`
 * - `5`: ceiling -> attached `(0, +1, 0)`
 */
export const MOUNT_ATTACH_DX = new Int8Array([0, -1, 1, 0, 0, 0]);
export const MOUNT_ATTACH_DY = new Int8Array([-1, 0, 0, 0, 0, 1]);
export const MOUNT_ATTACH_DZ = new Int8Array([0, 0, 0, -1, 1, 0]);

/** Maps mount index `0..5` to the `Dir6` pointing from the mounted block INTO its supporting block. */
export const MOUNT_ATTACH_DIR6 = new Uint8Array([
  Dir6.DOWN,  // 0: floor -> -Y
  Dir6.WEST,  // 1: wall +X -> -X
  Dir6.EAST,  // 2: wall -X -> +X
  Dir6.NORTH, // 3: wall +Z -> -Z
  Dir6.SOUTH, // 4: wall -Z -> +Z
  Dir6.UP,    // 5: ceiling -> +Y
]);

export function getMountAttachDir6(mount: number): Dir6 {
  const m = mount & 7;
  return (m < 6 ? MOUNT_ATTACH_DIR6[m] : Dir6.DOWN) as Dir6;
}

// =========================================================================
// Deterministic Tick Priority Tiers (used with TickScheduler)
// =========================================================================

/** Repeater/Comparator feeding directly into another Repeater/Comparator. */
export const PRIORITY_DIODE_INTO_DIODE = -3;
/** Repeater/Comparator transitioning OFF. */
export const PRIORITY_DIODE_OFF = -2;
/** Repeater/Comparator transitioning ON or updating analog output. */
export const PRIORITY_DIODE_ON = -1;
/** Standard Redstone ticks (Torches, Observers, Pistons, Buttons, Plates, Ore). */
export const PRIORITY_NORMAL = 0;
/** Redstone Lamp 2-RT turn-off delay. */
export const PRIORITY_LAMP_OFF = 1;

/** Standard Redstone timing constants in game ticks (20 TPS = 10 Redstone ticks/sec). */
export const REDSTONE_TICK_GT = 2;
export const STONE_BUTTON_TICKS = 20;
export const OAK_BUTTON_TICKS = 30;
export const PRESSURE_PLATE_DEBOUNCE_TICKS = 20;
export const LAMP_OFF_DELAY_TICKS = 4;
export const TORCH_BURNOUT_WINDOW_TICKS = 60;
export const TORCH_BURNOUT_MAX_TOGGLES = 8;
export const TORCH_BURNOUT_COOLDOWN_TICKS = 60;
export const HOPPER_TRANSFER_COOLDOWN_TICKS = 8;
export const PISTON_MAX_PUSH_LIMIT = 12;
export const PISTON_SPIT_MAX_PULSE_TICKS = 2;
export const PISTON_ANIMATION_DURATION_MS = 125;

// =========================================================================
// Power Byte Bit Helpers
// =========================================================================

/** Low nibble `0..15`: weak power on conductive solid blocks, or signal strength on dust/components. */
export function getWeakPower(powerByte: number): number {
  return powerByte & 0x0f;
}

/** High nibble `0..15`: strong power on conductive solid blocks. */
export function getStrongPower(powerByte: number): number {
  return (powerByte >> 4) & 0x0f;
}

/** Packs `(strong << 4) | weak` into a single 8-bit chunk power byte. */
export function packSolidPower(weak: number, strong: number): number {
  const w = weak < 0 ? 0 : weak > 15 ? 15 : weak | 0;
  const s = strong < 0 ? 0 : strong > 15 ? 15 : strong | 0;
  return (s << 4) | w;
}

/** Effective activation strength of a conductive solid block (`Math.max(weak, strong)`). */
export function getEffectiveSolidPower(powerByte: number): number {
  const w = powerByte & 0x0f;
  const s = (powerByte >> 4) & 0x0f;
  return s > w ? s : w;
}

/** Signal strength `0..15` stored in low nibble for dust and active components. */
export function getSignalPower(powerByte: number): number {
  return powerByte & 0x0f;
}

// =========================================================================
// Redstone Dust Bit Helpers
// =========================================================================

export const enum DustConn {
  NONE = 0,
  SIDE = 1,
  UP = 2,
}

export function getDustConn(meta: number, dirH: number): DustConn {
  return ((meta >> ((dirH & 3) * 2)) & 0x03) as DustConn;
}

export function packDustMeta(n: DustConn, e: DustConn, s: DustConn, w: DustConn): number {
  return (n & 3) | ((e & 3) << 2) | ((s & 3) << 4) | ((w & 3) << 6);
}

/**
 * Classic Minecraft Redstone Dust horizontal pointing rule:
 * - An isolated dust dot (0 connections) points in all 4 horizontal directions.
 * - Any connected direction is pointed into.
 * - A straight dead-end wire (connected on ONLY the opposite side, with neither perpendicular side
 *   connected) continues straight and points into `dirH`.
 * - A straight parallel wire passing beside a block does NOT point sideways into it.
 */
export function dustPointsInDir(meta: number, dirH: number): boolean {
  const d = dirH & 3;
  const hasDir = ((meta >> (d * 2)) & 3) !== 0;
  if (hasDir) return true;

  const hasN = (meta & 0x03) !== 0;
  const hasE = (meta & 0x0c) !== 0;
  const hasS = (meta & 0x30) !== 0;
  const hasW = (meta & 0xc0) !== 0;

  // Isolated dust dot powers all 4 horizontal neighbors
  if (!hasN && !hasE && !hasS && !hasW) return true;

  const opp = (d + 2) & 3;
  const left = (d + 3) & 3;
  const right = (d + 1) & 3;
  const hasOpp = ((meta >> (opp * 2)) & 3) !== 0;
  const hasLeft = ((meta >> (left * 2)) & 3) !== 0;
  const hasRight = ((meta >> (right * 2)) & 3) !== 0;

  return hasOpp && !hasLeft && !hasRight;
}

// =========================================================================
// Component Meta Bit Helpers
// =========================================================================

// Redstone Torch
export function getTorchMount(meta: number): number {
  return meta & 0x07;
}
export function isTorchLit(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setTorchLit(meta: number, lit: boolean): number {
  return lit ? (meta | 0x08) : (meta & ~0x08);
}

// Lever
export function getLeverMount(meta: number): number {
  return meta & 0x07;
}
export function isLeverOn(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setLeverOn(meta: number, on: boolean): number {
  return on ? (meta | 0x08) : (meta & ~0x08);
}

// Stone & Oak Buttons
export function getButtonMount(meta: number): number {
  return meta & 0x07;
}
export function isButtonPressed(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setButtonPressed(meta: number, pressed: boolean): number {
  return pressed ? (meta | 0x08) : (meta & ~0x08);
}

// Pressure Plate
export function isPlatePressed(meta: number): boolean {
  return (meta & 0x01) !== 0;
}
export function setPlatePressed(meta: number, pressed: boolean): number {
  return pressed ? (meta | 0x01) : (meta & ~0x01);
}

// Repeater
export function getRepeaterFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function getRepeaterDelayIdx(meta: number): number {
  return (meta >> 2) & 0x03;
}
export function getRepeaterDelayTicks(meta: number): number {
  return (((meta >> 2) & 0x03) + 1) * REDSTONE_TICK_GT;
}
export function isRepeaterLit(meta: number): boolean {
  return (meta & 0x10) !== 0;
}
export function isRepeaterLocked(meta: number): boolean {
  return (meta & 0x20) !== 0;
}
export function packRepeaterMeta(
  facing: DirH | number,
  delayIdx: number,
  lit: boolean,
  locked: boolean,
): number {
  return (
    (facing & 0x03) |
    ((delayIdx & 0x03) << 2) |
    (lit ? 0x10 : 0) |
    (locked ? 0x20 : 0)
  );
}

// Comparator
export function getComparatorFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isComparatorSubtract(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function isComparatorLit(meta: number): boolean {
  return (meta & 0x10) !== 0;
}
export function packComparatorMeta(
  facing: DirH | number,
  subtract: boolean,
  lit: boolean,
): number {
  return (facing & 0x03) | (subtract ? 0x04 : 0) | (lit ? 0x10 : 0);
}

// Observer
export function getObserverDetectFace(meta: number): Dir6 {
  return Math.min(5, meta & 0x07) as Dir6;
}
export function getObserverOutputFace(meta: number): Dir6 {
  return oppositeDir6(getObserverDetectFace(meta));
}
export function isObserverPulsing(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setObserverPulsing(meta: number, pulsing: boolean): number {
  return pulsing ? (meta | 0x08) : (meta & ~0x08);
}

// Piston & Sticky Piston
export function getPistonFacing(meta: number): Dir6 {
  return Math.min(5, meta & 0x07) as Dir6;
}
export function isPistonExtended(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setPistonExtended(meta: number, extended: boolean): number {
  return extended ? (meta | 0x08) : (meta & ~0x08);
}

// Piston Head
export function getPistonHeadFacing(meta: number): Dir6 {
  return Math.min(5, meta & 0x07) as Dir6;
}
export function isPistonHeadSticky(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function packPistonHeadMeta(facing: Dir6 | number, sticky: boolean): number {
  return (facing & 0x07) | (sticky ? 0x08 : 0);
}

// Doors (Iron & Oak)
export function getDoorFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isDoorOpen(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function isDoorUpper(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setDoorOpen(meta: number, open: boolean): number {
  return open ? (meta | 0x04) : (meta & ~0x04);
}

// Iron Trapdoor
export function getTrapdoorFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isTrapdoorOpen(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function isTrapdoorTop(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setTrapdoorOpen(meta: number, open: boolean): number {
  return open ? (meta | 0x04) : (meta & ~0x04);
}

// Note Block
export function getNotePitch(meta: number): number {
  const p = meta & 0x1f;
  return p > 24 ? p % 25 : p;
}
export function isNotePrevPowered(meta: number): boolean {
  return (meta & 0x20) !== 0;
}
export function packNoteMeta(pitch: number, prevPowered: boolean): number {
  const norm = ((pitch % 25) + 25) % 25;
  return (norm & 0x1f) | (prevPowered ? 0x20 : 0);
}

// Hopper
export function getHopperOutputDir(meta: number): Dir6 {
  const d = meta & 0x07;
  // Valid hopper output dirs: 5=Down, 0..3=NESW (never 4=Up)
  if (d === Dir6.UP || d > 5) return Dir6.DOWN;
  return d as Dir6;
}
export function isHopperLocked(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setHopperLocked(meta: number, locked: boolean): number {
  return locked ? (meta | 0x08) : (meta & ~0x08);
}

// Lightning Rod (Phase 3 Copper x Redstone bridge)
// bits 0..2 = 6-dir rod pointing outward (0=N, 1=E, 2=S, 3=W, 4=Up [on floor], 5=Down [on ceiling])
// bit 3 (0x08) = ENERGIZED (15 strong power into attached block at `pos - dirVector(facing)` + 15 direct power)
export function getLightningRodFacing(meta: number): Dir6 {
  const f = meta & 0x07;
  return (f <= 5 ? f : Dir6.UP) as Dir6;
}
export function getLightningRodAttachDir6(meta: number): Dir6 {
  return oppositeDir6(getLightningRodFacing(meta));
}
export function isLightningRodEnergized(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setLightningRodEnergized(meta: number, energized: boolean): number {
  return energized ? (meta | 0x08) : (meta & ~0x08);
}

// Dispenser / Dropper
export function getDispenserFacing(meta: number): Dir6 {
  const facing = meta & 0x07;
  return (facing <= 5 ? facing : Dir6.NORTH) as Dir6;
}
export function isDispenserPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setDispenserPowered(meta: number, powered: boolean): number {
  return powered ? (meta | 0x08) : (meta & ~0x08);
}

// Daylight Detector
export function isDaylightInverted(meta: number): boolean {
  return (meta & 0x01) !== 0;
}
export function setDaylightInverted(meta: number, inverted: boolean): number {
  return inverted ? (meta | 0x01) : (meta & ~0x01);
}

// Oak Fence Gate
export function getFenceGateFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isFenceGateOpen(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function setFenceGateOpen(meta: number, open: boolean): number {
  return open ? (meta | 0x04) : (meta & ~0x04);
}

// Tripwire Hook
export function getTripwireHookFacing(meta: number): DirH {
  return (meta & 0x03) as DirH;
}
export function isTripwireHookAttached(meta: number): boolean {
  return (meta & 0x04) !== 0;
}
export function isTripwireHookPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function packTripwireHookMeta(
  facing: DirH,
  attached: boolean,
  powered: boolean,
): number {
  return (facing & 0x03) | (attached ? 0x04 : 0) | (powered ? 0x08 : 0);
}

// Lectern
export function isLecternPulsing(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setLecternPulsing(meta: number, pulsing: boolean): number {
  return pulsing ? (meta | 0x08) : (meta & ~0x08);
}

// Rails
export function getRailShape(blockId: BlockId | number, meta: number): number {
  return blockId === BlockId.RAIL ? (meta & 0x0f) : (meta & 0x07);
}
export function isRailPowered(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setRailPowered(meta: number, powered: boolean): number {
  return powered ? ((meta & 0x07) | 0x08) : (meta & 0x07);
}

// Sculk Sensor
export function isSculkSensorActive(meta: number): boolean {
  return (meta & 0x08) !== 0;
}
export function setSculkSensorActive(meta: number, active: boolean): number {
  return active ? (meta | 0x08) : (meta & ~0x08);
}

// =========================================================================
// Coordinate Key & Container Helpers
// =========================================================================

export function posKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parsePosKey(key: string): Vec3 {
  const i1 = key.indexOf(',');
  const i2 = key.indexOf(',', i1 + 1);
  return [
    Number(key.slice(0, i1)),
    Number(key.slice(i1 + 1, i2)),
    Number(key.slice(i2 + 1)),
  ];
}

export const CHEST_SLOT_COUNT = 27;
export const HOPPER_SLOT_COUNT = 5;
export const MAX_STACK_SIZE = 64;

/** Creates a normalized empty inventory slot array of the requested length. */
export function createEmptySlots(count: number): InventorySlot[] {
  const slots: InventorySlot[] = new Array(count);
  for (let i = 0; i < count; i++) {
    slots[i] = { blockId: BlockId.AIR, count: 0 };
  }
  return slots;
}

/**
 * Computes authentic Minecraft 1.17 Comparator signal strength (`0..15`) from container slots,
 * weighting each slot by its item's `getMaxStackSize` (`1`, `16`, or `64`):
 * `signal = countSum > 0 ? Math.floor(1 + (fractionSum / slotCapacity) * 14) : 0`.
 */
export function computeContainerSignalFromSlots(
  slots: readonly InventorySlot[],
  slotCapacity: number = slots.length,
): number {
  if (slotCapacity <= 0) return 0;
  let countSum = 0;
  let fractionSum = 0;
  for (let i = 0; i < slots.length && i < slotCapacity; i++) {
    const s = slots[i];
    if (s && s.blockId !== BlockId.AIR && s.count > 0) {
      const maxStack = Math.max(1, getMaxStackSize(s.blockId));
      const clamped = Math.min(maxStack, Math.floor(s.count));
      if (clamped > 0) {
        countSum += clamped;
        fractionSum += clamped / maxStack;
      }
    }
  }
  if (countSum <= 0) return 0;
  return Math.max(0, Math.min(15, Math.floor(1 + (fractionSum / slotCapacity) * 14)));
}

/** Returns a localized crosshair interaction prompt for interactive Redstone blocks. */
export function getInteractionHint(blockId: BlockId | number, meta: number): string | undefined {
  switch (blockId) {
    case BlockId.LEVER:
      return isLeverOn(meta) ? '右键 关闭拉杆' : '右键 打开拉杆';
    case BlockId.STONE_BUTTON:
    case BlockId.OAK_BUTTON:
      return '右键 按下按钮';
    case BlockId.REPEATER:
      return `右键 调整延迟 (${getRepeaterDelayIdx(meta) + 1}刻)`;
    case BlockId.COMPARATOR:
      return isComparatorSubtract(meta) ? '右键 切换比较模式' : '右键 切换减法模式';
    case BlockId.OAK_DOOR:
      return isDoorOpen(meta) ? '右键 关闭橡木门' : '右键 打开橡木门';
    case BlockId.NOTE_BLOCK: {
      const pitch = getNotePitch(meta);
      return `右键 调音 (${NOTE_PITCH_NAMES[pitch] ?? 'F#4'})`;
    }
    case BlockId.CHEST:
      return '右键 打开储物箱';
    case BlockId.HOPPER:
      return '右键 打开漏斗';
    default:
      return undefined;
  }
}

// =========================================================================
// World Access, External Power Hooks & Event Callback Contracts
// =========================================================================

/**
 * Minimal voxel world interface required by `RedstoneEngine` and `PistonSystem`.
 * Implemented directly by `ChunkManager` in browser gameplay and trivially mockable
 * in headless Node unit tests!
 */
export interface RedstoneWorldAccess {
  isChunkLoaded?(cx: number, cz: number): boolean;
  getBlock(x: number, y: number, z: number): BlockId;
  getMeta(x: number, y: number, z: number): number;
  getPower(x: number, y: number, z: number): number;
  getBlockEntity(x: number, y: number, z: number): BlockEntityData | undefined;
  setBlockEntity(x: number, y: number, z: number, entity: BlockEntityData | null): void;
  setBlock(x: number, y: number, z: number, blockId: BlockId | number, meta?: number): boolean;
  setMeta(x: number, y: number, z: number, meta: number): boolean;
  setPower(x: number, y: number, z: number, value: number): void;

  /** Optional batched mutation fast-paths implemented by ChunkManager. */
  setBlockBatched?(
    x: number,
    y: number,
    z: number,
    blockId: BlockId | number,
    meta?: number,
    deferRemesh?: boolean,
  ): boolean;
  setMetaBatched?(
    x: number,
    y: number,
    z: number,
    meta: number,
    deferRemesh?: boolean,
  ): boolean;
  setPowerBatched?(
    x: number,
    y: number,
    z: number,
    value: number,
    deferRemesh?: boolean,
  ): void;
  flushDirtySubChunks?(): void;
  /** Optional check whether the chunk containing `(x, y, z)` is loaded. */
  isLoaded?(x: number, y: number, z: number): boolean;
}

/**
 * Forward-compatible Phase 3 hook (e.g., struck Lightning Rod) allowing external
 * systems to inject strong/direct Redstone signal strength without coupling.
 */
export interface ExternalPowerProvider {
  /** Direct power emitted by `(x, y, z)` toward `dirToReceiver` (0..15). */
  getDirectPower?(x: number, y: number, z: number, dirToReceiver: Dir6): number;
  /** Strong power injected into conductive solid block `(x, y, z)` from external sources (0..15). */
  getStrongPowerInto?(x: number, y: number, z: number): number;
}

/** Visual & gameplay callbacks emitted by RedstoneEngine and PistonSystem. */
export interface RedstoneEventCallbacks {
  /** Smooth 125ms block interpolation descriptors for moving Piston blocks. */
  onPistonMove?: (animations: PistonMoveAnimation[]) => void;
  /** Nudge delta applied to the player when pushed by an extending/retracting Piston. */
  onPlayerNudge?: (dx: number, dy: number, dz: number) => void;
  /** Spark burst emitted from redstone ore steps or active circuitry. */
  onRedstoneSparks?: (pos: Vec3) => void;
  /** Smoke burst emitted when a Redstone Torch triggers burnout protection. */
  onBurnoutSmoke?: (pos: Vec3) => void;
  /** Colored musical note particle emitted when a Note Block plays. */
  onNoteParticle?: (pos: Vec3, pitch: number) => void;
  /** Fired whenever an open Chest/Hopper's slots change (e.g. via Hopper transfer). */
  onContainerUpdated?: (state: ContainerState) => void;
  /** Fired whenever a Piston pops a breakable block (rails, torches, flowers, tripwire, etc.) so caller can spawn 3D drops. */
  onBreakableBlockPopped?: (x: number, y: number, z: number, blockId: BlockId, meta: number) => void;
}

/** Detailed Redstone inspection telemetry for F3 DebugOverlay & HUD hints. */
export interface RedstoneDebugInfo {
  blockId: BlockId;
  meta: number;
  rawPower: number;
  strongPower: number;
  weakPower: number;
  signal: number;
  interactionHint?: string;
  detail?: string;
}

/** Result returned by `RedstoneEngine.onBlockInteracted`. */
export interface RedstoneInteractionResult {
  handled: boolean;
  openContainer?: ContainerState;
}

/** Batched world write helpers that transparently fall back to unbatched methods in mocks. */
export function worldSetBlock(
  world: RedstoneWorldAccess,
  x: number,
  y: number,
  z: number,
  blockId: BlockId | number,
  meta: number = 0,
): boolean {
  if (world.setBlockBatched) {
    return world.setBlockBatched(x, y, z, blockId, meta, true);
  }
  return world.setBlock(x, y, z, blockId, meta);
}

export function worldSetMeta(
  world: RedstoneWorldAccess,
  x: number,
  y: number,
  z: number,
  meta: number,
): boolean {
  if (world.setMetaBatched) {
    return world.setMetaBatched(x, y, z, meta, true);
  }
  return world.setMeta(x, y, z, meta);
}

export function worldSetPower(
  world: RedstoneWorldAccess,
  x: number,
  y: number,
  z: number,
  value: number,
): void {
  if (world.setPowerBatched) {
    world.setPowerBatched(x, y, z, value, true);
  } else {
    world.setPower(x, y, z, value);
  }
}
