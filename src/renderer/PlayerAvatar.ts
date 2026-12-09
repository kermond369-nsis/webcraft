/**
 * Articulated 1.80m Procedural 3D Player Avatar for Third-Person Perspective (Bug #5).
 *
 * Rendered in `Renderer.scene` whenever `cameraMode !== 'first'` (and not Invisible),
 * matching WebCraft's lightless `MeshBasicMaterial` + baked face-shading aesthetic
 * (100% WebGPU & WebGL2 safe, zero external assets):
 * - Authentic Minecraft proportions (`1 px = 0.05625 m`, total height `1.80 m`):
 *   - Lagging MC-style `bodyYaw` (head turns smoothly `±45°` independently before torso follows).
 *   - Articulated `torsoGroup`, `headGroup` (with crisp pixel-art Explorer face texture),
 *     `rightArmPivot`, `leftArmPivot`, `rightLegPivot`, `leftLegPivot`, and `heldItemSocket`.
 * - Full procedural animations:
 *   - Idle breathing sway, opposite-phase walk/sprint swing, sneaking crouch & torso tilt,
 *     water swimming horizontal pitch & flutter kick, creative flying lean, right-arm
 *     mine/place/attack swing, eating/drinking raise, Spyglass aim-to-eye pose, hurt red flash,
 *     and per-frame local voxel `(skyLight, blockLight, dayFactor)` tinting.
 * - Visible Armor & Snow Boots Layers:
 *   - Inflated overlay meshes for Helmet, Chestplate (+ shoulder pauldrons), Leggings, and Boots
 *     supporting all 4 MC 1.17 tiers (`leather`, `iron`, `gold`, `diamond`) plus fur-trimmed
 *     Snow Boots (`LEATHER_BOOTS`)!
 */

import * as THREE from 'three/webgpu';
import type { CameraMode } from '../core/types';
import { BlockId, getArmorProps } from '../voxel/BlockRegistry';
import {
  classifyHeldItem,
  type HeldItemDisplayKind,
  type HeldItemMeshFactory,
} from './HeldItemMeshFactory';
import type { ViewmodelUseAction } from './FirstPersonViewmodel';

/** Minimal armor slot contract structurally compatible with `InventorySlot`. */
export interface AvatarArmorSlotLike {
  blockId: BlockId | number;
  count: number;
}

export interface PlayerAvatarUpdateState {
  dt: number;
  cameraMode: CameraMode;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  yaw: number;
  pitch: number;
  grounded: boolean;
  isFlying: boolean;
  isSneaking: boolean;
  isSprinting?: boolean;
  inWater: boolean;
  isMining: boolean;
  heldItemId: BlockId | number;
  spyglassActive: boolean;
  useAction?: ViewmodelUseAction;
  useProgress?: number;
  invisible?: boolean;
  skyLight: number;
  blockLight: number;
  dayFactor: number;
  nightVision?: number;
}

// 1 Minecraft pixel = 1.80 / 32 = 0.05625 world blocks
const PX = 0.05625;
const SWING_DURATION_SEC = 0.26;

const ARMOR_TIER_COLORS: Readonly<Record<'leather' | 'iron' | 'gold' | 'diamond', number>> = {
  leather: 0x8f532c,
  iron: 0xcad3de,
  gold: 0xf4c842,
  diamond: 0x4ee6df,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Creates a `BoxGeometry` with baked per-face directional vertex shading. */
function createShadedBox(
  w: number,
  h: number,
  d: number,
  hexColor: number,
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const normals = geo.getAttribute('normal');
  const colors = new Float32Array(normals.count * 3);
  const base = new THREE.Color(hexColor);
  for (let i = 0; i < normals.count; i++) {
    const nx = normals.getX(i);
    const ny = normals.getY(i);
    let shade = 0.92;
    if (ny > 0.5) shade = 1.07;
    else if (ny < -0.5) shade = 0.70;
    else if (Math.abs(nx) > 0.5) shade = 0.84;
    colors[i * 3] = Math.min(1, base.r * shade);
    colors[i * 3 + 1] = Math.min(1, base.g * shade);
    colors[i * 3 + 2] = Math.min(1, base.b * shade);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** Paints a crisp 8×8 pixel-art Explorer face CanvasTexture (hair bangs, eyes, catchlights, warm skin). */
function createExplorerFaceTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  // Base warm skin
  ctx.fillStyle = '#e8b996';
  ctx.fillRect(0, 0, 8, 8);
  // Subtle forehead & cheek warmth
  ctx.fillStyle = '#dfa882';
  ctx.fillRect(0, 5, 1, 3);
  ctx.fillRect(7, 5, 1, 3);
  // Chestnut hair bangs across top & temples
  ctx.fillStyle = '#4a3122';
  ctx.fillRect(0, 0, 8, 2);
  ctx.fillRect(0, 2, 1, 2);
  ctx.fillRect(7, 2, 1, 2);
  ctx.fillStyle = '#63422e';
  ctx.fillRect(2, 0, 4, 1);
  ctx.fillRect(1, 1, 2, 1);
  // Expressive eyes (sclera + deep slate iris + subtle highlight)
  ctx.fillStyle = '#f8f8fc';
  ctx.fillRect(1, 4, 2, 1);
  ctx.fillRect(5, 4, 2, 1);
  ctx.fillStyle = '#26384d';
  ctx.fillRect(2, 4, 1, 1);
  ctx.fillRect(5, 4, 1, 1);
  // Eyebrows
  ctx.fillStyle = '#5c3c29';
  ctx.fillRect(1, 3, 2, 1);
  ctx.fillRect(5, 3, 2, 1);
  // Subtle nose & gentle explorer smile
  ctx.fillStyle = '#cf9672';
  ctx.fillRect(3, 5, 2, 1);
  ctx.fillStyle = '#b87456';
  ctx.fillRect(3, 6, 2, 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class PlayerAvatar {
  private readonly scene: THREE.Scene;
  private readonly itemFactory: HeldItemMeshFactory;

  public readonly mesh: THREE.Group;
  private readonly bodyTiltGroup: THREE.Group;
  private readonly torsoGroup: THREE.Group;
  private readonly headGroup: THREE.Group;
  private readonly rightArmPivot: THREE.Group;
  private readonly leftArmPivot: THREE.Group;
  private readonly rightLegPivot: THREE.Group;
  private readonly leftLegPivot: THREE.Group;
  private readonly heldItemSocket: THREE.Group;

  // Visible armor overlay groups & per-piece tint materials
  private readonly helmetGroup: THREE.Group;
  private readonly chestGroup: THREE.Group;
  private readonly rightPauldronGroup: THREE.Group;
  private readonly leftPauldronGroup: THREE.Group;
  private readonly pelvisArmorGroup: THREE.Group;
  private readonly rightLegArmorGroup: THREE.Group;
  private readonly leftLegArmorGroup: THREE.Group;
  private readonly rightBootGroup: THREE.Group;
  private readonly leftBootGroup: THREE.Group;
  private readonly snowBootCuffs: THREE.Mesh[] = [];

  private readonly skinMat: THREE.MeshBasicMaterial;
  private readonly faceMat: THREE.MeshBasicMaterial;
  private readonly helmetMat: THREE.MeshBasicMaterial;
  private readonly chestMat: THREE.MeshBasicMaterial;
  private readonly legsMat: THREE.MeshBasicMaterial;
  private readonly bootsMat: THREE.MeshBasicMaterial;
  private readonly furCuffMat: THREE.MeshBasicMaterial;
  private readonly faceTexture: THREE.CanvasTexture | null;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  /** Body-only meshes hidden during Invisibility (leaving worn armor & held items visible). */
  private readonly bodyMeshes: THREE.Object3D[] = [];
  /** All 5 non-face head materials + their unlit base colors for cave lighting & hurt flash. */
  private readonly headColorEntries: Array<{ mat: THREE.MeshBasicMaterial; base: THREE.Color }> = [];

  private activeHeldItem: THREE.Group | null = null;
  private currentItemId: BlockId = BlockId.AIR;
  private currentItemKind: HeldItemDisplayKind = 'empty';

  // Equipped armor state
  private equippedArmorIds: [BlockId, BlockId, BlockId, BlockId] = [
    BlockId.AIR,
    BlockId.AIR,
    BlockId.AIR,
    BlockId.AIR,
  ];
  private wearingSnowBoots = false;
  private helmetColor = new THREE.Color(0xffffff);
  private chestColor = new THREE.Color(0xffffff);
  private legsColor = new THREE.Color(0xffffff);
  private bootsColor = new THREE.Color(0xffffff);

  // Animation state
  private bodyYaw = 0;
  private bodyYawInitialized = false;
  private walkPhase = 0;
  private limbSwingAmp = 0;
  private swimBlend = 0;
  private sneakBlend = 0;
  private elapsedSec = 0;
  private swingProgress = 0;
  private swinging = false;
  private hurtFlash = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, itemFactory: HeldItemMeshFactory) {
    this.scene = scene;
    this.itemFactory = itemFactory;

    this.mesh = new THREE.Group();
    this.mesh.name = 'player_avatar';
    this.mesh.visible = false; // Hidden in default first-person mode

    this.skinMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.faceTexture = createExplorerFaceTexture();
    this.faceMat = new THREE.MeshBasicMaterial({
      map: this.faceTexture ?? null,
      color: new THREE.Color(0xffffff),
    });
    this.helmetMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.chestMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.legsMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.bootsMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.furCuffMat = new THREE.MeshBasicMaterial({ vertexColors: true });

    this.ownedMaterials.push(
      this.skinMat,
      this.faceMat,
      this.helmetMat,
      this.chestMat,
      this.legsMat,
      this.bootsMat,
      this.furCuffMat,
    );

    // Overall body tilt pivot (for swimming horizontal pitch & creative flight lean)
    this.bodyTiltGroup = new THREE.Group();
    this.mesh.add(this.bodyTiltGroup);

    // 1. Torso group pivoted at pelvis height (y = 12 * PX = 0.675m)
    this.torsoGroup = new THREE.Group();
    this.torsoGroup.position.set(0, 12 * PX, 0);
    this.bodyTiltGroup.add(this.torsoGroup);

    // Explorer tunic torso (8×12×4 px), warm vest detail, leather belt & brass buckle
    this.addBodyPart(this.torsoGroup, 8 * PX, 12 * PX, 4 * PX, 0x2d6d76, this.skinMat, 0, 6 * PX, 0);
    this.addBodyPart(this.torsoGroup, 8.2 * PX, 2 * PX, 4.2 * PX, 0x5c3922, this.skinMat, 0, 1.5 * PX, 0);
    this.addBodyPart(this.torsoGroup, 2.2 * PX, 1.6 * PX, 0.4 * PX, 0xe5b856, this.skinMat, 0, 1.5 * PX, -2.15 * PX);
    // Warm backpack satchel accents on back (+Z)
    this.addBodyPart(this.torsoGroup, 5.5 * PX, 6.5 * PX, 1.6 * PX, 0x7c4c2a, this.skinMat, 0, 6.4 * PX, 2.4 * PX);
    this.addBodyPart(this.torsoGroup, 5.7 * PX, 1.2 * PX, 1.8 * PX, 0xd4844a, this.skinMat, 0, 8.4 * PX, 2.4 * PX);

    // 2. Head pivot at top of torso (y = 12 * PX above pelvis = 1.35m world standing)
    this.headGroup = new THREE.Group();
    this.headGroup.position.set(0, 12 * PX, 0);
    this.torsoGroup.add(this.headGroup);

    // Head cube (8×8×8 px) with Explorer pixel face on -Z (front!) and chestnut hair cap
    const headGeo = new THREE.BoxGeometry(8 * PX, 8 * PX, 8 * PX);
    this.ownedGeometries.push(headGeo);
    const headSideMat = this.makeHeadColorMat(0x523625, 0.88);
    const headTopMat = this.makeHeadColorMat(0x5c3c29, 1.02);
    const headBotMat = this.makeHeadColorMat(0xdca884, 0.74);
    const headBackMat = this.makeHeadColorMat(0x492f20, 0.84);
    // BoxGeometry faces: [+X, -X, +Y, -Y, +Z (back), -Z (front face!)]
    const headMesh = new THREE.Mesh(headGeo, [
      headSideMat,
      headSideMat,
      headTopMat,
      headBotMat,
      headBackMat,
      this.faceMat,
    ]);
    headMesh.position.set(0, 4 * PX, 0);
    this.headGroup.add(headMesh);
    this.bodyMeshes.push(headMesh);

    // 3. Arms pivoted at shoulders (±6 * PX, 10 * PX relative to pelvis)
    this.rightArmPivot = new THREE.Group();
    this.rightArmPivot.position.set(6 * PX, 10 * PX, 0);
    this.torsoGroup.add(this.rightArmPivot);
    this.buildArmLimb(this.rightArmPivot);

    this.leftArmPivot = new THREE.Group();
    this.leftArmPivot.position.set(-6 * PX, 10 * PX, 0);
    this.torsoGroup.add(this.leftArmPivot);
    this.buildArmLimb(this.leftArmPivot);

    // Held-item socket mounted at the tip of the right hand
    this.heldItemSocket = new THREE.Group();
    this.heldItemSocket.position.set(0, -10.2 * PX, -2.2 * PX);
    this.rightArmPivot.add(this.heldItemSocket);

    // 4. Legs pivoted at hips (±2 * PX, 12 * PX relative to bodyTiltGroup)
    this.rightLegPivot = new THREE.Group();
    this.rightLegPivot.position.set(2 * PX, 12 * PX, 0);
    this.bodyTiltGroup.add(this.rightLegPivot);
    this.buildLegLimb(this.rightLegPivot);

    this.leftLegPivot = new THREE.Group();
    this.leftLegPivot.position.set(-2 * PX, 12 * PX, 0);
    this.bodyTiltGroup.add(this.leftLegPivot);
    this.buildLegLimb(this.leftLegPivot);

    // 5. Visible Armor & Snow Boots Overlays (slightly inflated to prevent Z-fighting)
    this.helmetGroup = new THREE.Group();
    this.helmetGroup.visible = false;
    this.headGroup.add(this.helmetGroup);
    this.addPart(this.helmetGroup, 8.9 * PX, 3.2 * PX, 8.9 * PX, 0xffffff, this.helmetMat, 0, 6.8 * PX, 0);
    this.addPart(this.helmetGroup, 8.9 * PX, 5.4 * PX, 5.6 * PX, 0xffffff, this.helmetMat, 0, 3.8 * PX, 1.65 * PX);
    this.addPart(this.helmetGroup, 1.4 * PX, 3.2 * PX, 1.0 * PX, 0xffffff, this.helmetMat, 0, 4.6 * PX, -4.1 * PX);

    this.chestGroup = new THREE.Group();
    this.chestGroup.visible = false;
    this.torsoGroup.add(this.chestGroup);
    this.addPart(this.chestGroup, 8.8 * PX, 11.4 * PX, 4.9 * PX, 0xffffff, this.chestMat, 0, 6.1 * PX, 0);

    // Shoulder pauldrons raised +0.18*PX (~0.01m) above sleeve top to eliminate coplanar Z-fighting
    this.rightPauldronGroup = new THREE.Group();
    this.rightPauldronGroup.visible = false;
    this.rightArmPivot.add(this.rightPauldronGroup);
    this.addPart(this.rightPauldronGroup, 4.75 * PX, 5.5 * PX, 4.75 * PX, 0xffffff, this.chestMat, 0, -1.55 * PX, 0);

    this.leftPauldronGroup = new THREE.Group();
    this.leftPauldronGroup.visible = false;
    this.leftArmPivot.add(this.leftPauldronGroup);
    this.addPart(this.leftPauldronGroup, 4.75 * PX, 5.5 * PX, 4.75 * PX, 0xffffff, this.chestMat, 0, -1.55 * PX, 0);

    this.pelvisArmorGroup = new THREE.Group();
    this.pelvisArmorGroup.visible = false;
    this.torsoGroup.add(this.pelvisArmorGroup);
    this.addPart(this.pelvisArmorGroup, 8.6 * PX, 2.4 * PX, 4.7 * PX, 0xffffff, this.legsMat, 0, 0.8 * PX, 0);

    this.rightLegArmorGroup = new THREE.Group();
    this.rightLegArmorGroup.visible = false;
    this.rightLegPivot.add(this.rightLegArmorGroup);
    this.addPart(this.rightLegArmorGroup, 4.55 * PX, 7.2 * PX, 4.55 * PX, 0xffffff, this.legsMat, 0, -3.6 * PX, 0);

    this.leftLegArmorGroup = new THREE.Group();
    this.leftLegArmorGroup.visible = false;
    this.leftLegPivot.add(this.leftLegArmorGroup);
    this.addPart(this.leftLegArmorGroup, 4.55 * PX, 7.2 * PX, 4.55 * PX, 0xffffff, this.legsMat, 0, -3.6 * PX, 0);

    this.rightBootGroup = new THREE.Group();
    this.rightBootGroup.visible = false;
    this.rightLegPivot.add(this.rightBootGroup);
    this.buildBootOverlay(this.rightBootGroup);

    this.leftBootGroup = new THREE.Group();
    this.leftBootGroup.visible = false;
    this.leftLegPivot.add(this.leftBootGroup);
    this.buildBootOverlay(this.leftBootGroup);

    this.scene.add(this.mesh);
  }

  /** Triggers a right-arm punch/mine/place swing animation. */
  public triggerSwing(): void {
    if (!this.swinging || this.swingProgress > 0.35) {
      this.swinging = true;
      this.swingProgress = 0;
    }
  }

  /** Sets brief crimson damage tint (`0..1`) when the player takes damage. */
  public setHurtFlash(strength: number): void {
    this.hurtFlash = clamp(strength, 0, 1);
  }

  /** Updates visible armor overlays from the 4 armor slots `[helmet, chestplate, leggings, boots]`. */
  public setArmorSlots(armor: ReadonlyArray<AvatarArmorSlotLike>): void {
    for (let i = 0; i < 4; i++) {
      const slot = armor[i];
      this.equippedArmorIds[i] =
        slot && slot.count > 0 ? (slot.blockId as BlockId) : BlockId.AIR;
    }
    this.refreshArmorVisuals();
  }

  /** Syncs legacy/dedicated Snow Boots visibility when no other boots occupy slot 3. */
  public setWearingSnowBoots(wearing: boolean): void {
    if (this.wearingSnowBoots === wearing) return;
    this.wearingSnowBoots = wearing;
    this.refreshArmorVisuals();
  }

  /** Advances avatar world placement, lagging `bodyYaw`, articulated animations, held item & lighting. */
  public update(state: PlayerAvatarUpdateState): void {
    if (this.disposed) return;

    const dt = clamp(state.dt, 0, 0.05);
    this.elapsedSec += dt;

    // Smoothly decay crimson hurt flash even while hidden so switching to 3rd person never shows stale red
    const hf = this.hurtFlash;
    if (this.hurtFlash > 0) {
      this.hurtFlash = Math.max(0, this.hurtFlash - dt * 3.5);
    }

    // 1. Visibility: visible in third-person modes; Invisibility hides ONLY body meshes (keeps armor & held items!)
    const visible = state.cameraMode !== 'first';
    this.mesh.visible = visible;
    const showBody = state.invisible !== true;
    for (let i = 0; i < this.bodyMeshes.length; i++) {
      this.bodyMeshes[i].visible = showBody;
    }

    // Keep bodyYaw synced even while hidden so switching to F5 snaps cleanly
    if (!this.bodyYawInitialized) {
      this.bodyYaw = state.yaw;
      this.bodyYawInitialized = true;
    }

    const horizSpeed = Math.hypot(state.velX, state.velZ);
    if (horizSpeed > 0.25) {
      // Align torso smoothly toward movement direction while walking/swimming
      const moveYaw = Math.atan2(-state.velX, -state.velZ);
      const moveDelta = wrapAngleDelta(moveYaw - state.yaw);
      // If backing up, keep torso facing near look yaw instead of spinning 180° backwards
      const targetBodyYaw = Math.abs(moveDelta) > Math.PI * 0.65 ? state.yaw : moveYaw;
      this.bodyYaw += wrapAngleDelta(targetBodyYaw - this.bodyYaw) * clamp(dt * 10, 0, 1);
    } else {
      // Standing still: allow head to turn ±45° before torso lazily catches up
      const headDiff = wrapAngleDelta(state.yaw - this.bodyYaw);
      const maxHeadOffset = 0.78;
      if (Math.abs(headDiff) > maxHeadOffset) {
        const excess = headDiff - Math.sign(headDiff) * maxHeadOffset;
        this.bodyYaw += excess;
      } else {
        this.bodyYaw += headDiff * clamp(dt * 2.2, 0, 1);
      }
    }

    // Sync held item mesh
    const targetItem = (state.heldItemId || BlockId.AIR) as BlockId;
    if (targetItem !== this.currentItemId) {
      this.syncHeldItem(targetItem);
    }

    if (!visible) return;

    // 2. World transform
    this.mesh.position.set(state.posX, state.posY, state.posZ);
    this.mesh.rotation.y = this.bodyYaw;

    // 3. Smooth sneak & swim blend weights
    const targetSneak = state.isSneaking && !state.isFlying ? 1 : 0;
    this.sneakBlend += (targetSneak - this.sneakBlend) * clamp(dt * 14, 0, 1);

    const targetSwim = state.inWater && !state.grounded && horizSpeed > 0.35 ? 1 : 0;
    this.swimBlend += (targetSwim - this.swimBlend) * clamp(dt * 8, 0, 1);

    // Body overall pitch (swimming horizontal dive / creative flight lean)
    const flyLean = state.isFlying ? -clamp(horizSpeed * 0.04, 0, 0.32) : 0;
    this.bodyTiltGroup.rotation.x = flyLean - this.swimBlend * 1.18;
    this.bodyTiltGroup.position.y = this.swimBlend * 0.28;

    // Torso sneak crouch
    this.torsoGroup.position.y = 12 * PX - this.sneakBlend * 0.14;
    this.torsoGroup.rotation.x = -this.sneakBlend * 0.44;

    // 4. Head look tracking relative to torso
    const headYaw = clamp(wrapAngleDelta(state.yaw - this.bodyYaw), -0.95, 0.95);
    this.headGroup.rotation.order = 'YXZ';
    this.headGroup.rotation.y = headYaw;
    this.headGroup.rotation.x =
      clamp(state.pitch, -1.45, 1.45) + this.sneakBlend * 0.34 + this.swimBlend * 0.85;

    // 5. Walk / Sprint / Swim leg & arm cycle
    const targetAmp = state.isFlying
      ? 0.06
      : state.inWater
        ? clamp(0.28 + horizSpeed * 0.15, 0.28, 0.65)
        : clamp(horizSpeed / 4.3, 0, 1.15);
    this.limbSwingAmp += (targetAmp - this.limbSwingAmp) * clamp(dt * 12, 0, 1);

    const strideFreq = state.isSprinting ? 12.0 : state.inWater ? 7.2 : 9.0;
    this.walkPhase += dt * strideFreq * Math.max(0.2, this.limbSwingAmp);
    const swingSin = Math.sin(this.walkPhase);

    const legSwing = swingSin * 0.72 * this.limbSwingAmp;
    const armSwing = -swingSin * 0.64 * this.limbSwingAmp;
    const idleArm = Math.sin(this.elapsedSec * 2.1) * 0.04;

    this.rightLegPivot.rotation.x = legSwing + this.sneakBlend * 0.16;
    this.leftLegPivot.rotation.x = -legSwing + this.sneakBlend * 0.16;
    this.rightLegPivot.position.z = this.sneakBlend * 0.10;
    this.leftLegPivot.position.z = this.sneakBlend * 0.10;

    // Left arm default sway
    this.leftArmPivot.rotation.set(
      -armSwing + idleArm + this.sneakBlend * 0.25 + this.swimBlend * 0.35,
      0,
      -0.05 - Math.abs(idleArm) * 0.4,
    );

    // Right arm base sway
    let rArmX = armSwing - idleArm + this.sneakBlend * 0.25 + this.swimBlend * 0.35;
    let rArmY = 0;
    let rArmZ = 0.05 + Math.abs(idleArm) * 0.4;

    // Slight forward raise when holding an item
    if (this.currentItemKind !== 'empty') {
      rArmX += 0.24;
    }

    // 6. Right-arm mine / attack / place swing
    if (state.isMining && !this.swinging) {
      this.swinging = true;
      this.swingProgress = 0;
    }
    if (this.swinging) {
      this.swingProgress += dt / SWING_DURATION_SEC;
      if (this.swingProgress >= 1) {
        if (state.isMining) {
          this.swingProgress -= 1;
        } else {
          this.swinging = false;
          this.swingProgress = 0;
        }
      }
      if (this.swinging) {
        const s = Math.sin(this.swingProgress * Math.PI);
        rArmX += 1.25 * s;
        rArmY += 0.32 * s;
      }
    }

    // 7. Continuous use poses: Spyglass aim-to-eye, Eat/Drink raise, Bow draw
    const effectiveUse: ViewmodelUseAction =
      state.spyglassActive && targetItem === BlockId.SPYGLASS
        ? 'spyglass'
        : (state.useAction ?? 'none');

    if (effectiveUse === 'spyglass') {
      // Raise arm straight toward look direction; Spyglass local X = -PI/2 points objective lens along -Z!
      rArmX = Math.PI * 0.5 + clamp(state.pitch, -1.1, 1.1);
      rArmY = clamp(headYaw, -0.7, 0.7) + 0.18;
      rArmZ = -0.05;
      if (this.activeHeldItem && this.currentItemKind === 'spyglass') {
        this.activeHeldItem.rotation.set(-Math.PI * 0.5, 0, 0);
        this.activeHeldItem.position.set(0, -0.14, 0.04);
      }
    } else {
      if (this.activeHeldItem && this.currentItemKind === 'spyglass') {
        this.activeHeldItem.rotation.set(0, 0, 0);
        this.activeHeldItem.position.set(0, -0.02, -0.14);
      }
      if (effectiveUse === 'eat' || effectiveUse === 'drink') {
        const chew = Math.sin(this.elapsedSec * 24) * 0.14;
        rArmX = 1.12 + chew;
        rArmY = 0.42;
      } else if (effectiveUse === 'bow') {
        rArmX = 1.42 + clamp(state.pitch, -1.1, 1.1) * 0.75;
        rArmY = headYaw * 0.6;
        this.leftArmPivot.rotation.set(1.36 + clamp(state.pitch, -1.1, 1.1) * 0.75, -0.35, 0);
      }
    }

    this.rightArmPivot.rotation.set(rArmX, rArmY, rArmZ);

    // 8. Local voxel lighting + crimson hurt flash tint (applied across ALL head & body & armor mats!)
    const skyNorm = clamp(state.skyLight / 15, 0, 1) * (0.24 + 0.76 * clamp(state.dayFactor, 0, 1));
    const blkNorm = clamp(state.blockLight / 15, 0, 1);
    const nvFloor = clamp(state.nightVision ?? 0, 0, 1) * 0.85;
    const lum = clamp(Math.max(skyNorm, blkNorm, nvFloor) * 0.86 + 0.16, 0.20, 1.0);

    const tintR = clamp(lum + hf * 0.55, 0, 1);
    const tintG = clamp(lum * (1 - hf * 0.62), 0, 1);
    const tintB = clamp(lum * (1 - hf * 0.62), 0, 1);

    this.skinMat.color.setRGB(tintR, tintG, tintB);
    this.faceMat.color.setRGB(tintR, tintG, tintB);
    this.furCuffMat.color.setRGB(tintR, tintG, tintB);
    for (let i = 0; i < this.headColorEntries.length; i++) {
      const e = this.headColorEntries[i];
      e.mat.color.setRGB(e.base.r * tintR, e.base.g * tintG, e.base.b * tintB);
    }

    this.helmetMat.color.setRGB(
      this.helmetColor.r * tintR,
      this.helmetColor.g * tintG,
      this.helmetColor.b * tintB,
    );
    this.chestMat.color.setRGB(
      this.chestColor.r * tintR,
      this.chestColor.g * tintG,
      this.chestColor.b * tintB,
    );
    this.legsMat.color.setRGB(
      this.legsColor.r * tintR,
      this.legsColor.g * tintG,
      this.legsColor.b * tintB,
    );
    this.bootsMat.color.setRGB(
      this.bootsColor.r * tintR,
      this.bootsColor.g * tintG,
      this.bootsColor.b * tintB,
    );

    if (this.activeHeldItem) {
      const emissiveBoost = this.itemFactory.getHeldEmissiveBoost(this.currentItemId);
      this.itemFactory.applyLightTint(this.activeHeldItem, lum, emissiveBoost);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.mesh);
    if (this.activeHeldItem) {
      this.heldItemSocket.remove(this.activeHeldItem);
      this.itemFactory.releaseItemMesh(this.activeHeldItem);
      this.activeHeldItem = null;
    }
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries.length = 0;
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.length = 0;
    this.headColorEntries.length = 0;
    this.bodyMeshes.length = 0;
    this.faceTexture?.dispose();
    this.mesh.clear();
  }

  // -------------------------------------------------------------------------
  // Internal Builders
  // -------------------------------------------------------------------------

  private addPart(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    hex: number,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
  ): THREE.Mesh {
    const geo = createShadedBox(w, h, d, hex);
    this.ownedGeometries.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    parent.add(m);
    return m;
  }

  private addBodyPart(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    hex: number,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
  ): THREE.Mesh {
    const m = this.addPart(parent, w, h, d, hex, mat, px, py, pz);
    this.bodyMeshes.push(m);
    return m;
  }

  private makeHeadColorMat(hex: number, shade: number): THREE.MeshBasicMaterial {
    const base = new THREE.Color(hex).multiplyScalar(shade);
    const mat = new THREE.MeshBasicMaterial({ color: base.clone() });
    this.ownedMaterials.push(mat);
    this.headColorEntries.push({ mat, base });
    return mat;
  }

  private buildArmLimb(pivot: THREE.Group): void {
    // Upper sleeve (4×5×4 px) + copper cuff + bare forearm/hand (4×6×4 px)
    this.addBodyPart(pivot, 4 * PX, 5.2 * PX, 4 * PX, 0x2d6d76, this.skinMat, 0, -1.6 * PX, 0);
    this.addBodyPart(pivot, 4.2 * PX, 1.0 * PX, 4.2 * PX, 0xd4844a, this.skinMat, 0, -4.5 * PX, 0);
    this.addBodyPart(pivot, 3.9 * PX, 5.8 * PX, 3.9 * PX, 0xe8b996, this.skinMat, 0, -7.8 * PX, 0);
  }

  private buildLegLimb(pivot: THREE.Group): void {
    // Slate explorer trousers (4×9×4 px) + sturdy base boots (4×3×4 px)
    this.addBodyPart(pivot, 4 * PX, 9 * PX, 4 * PX, 0x3b485c, this.skinMat, 0, -4.5 * PX, 0);
    this.addBodyPart(pivot, 4.1 * PX, 3 * PX, 4.2 * PX, 0x3a281d, this.skinMat, 0, -10.5 * PX, -0.1 * PX);
  }

  private buildBootOverlay(parent: THREE.Group): void {
    this.addPart(parent, 4.65 * PX, 4.5 * PX, 4.75 * PX, 0xffffff, this.bootsMat, 0, -9.75 * PX, -0.1 * PX);
    // Warm white shearling fur collar visible specifically when wearing Snow Boots (`LEATHER_BOOTS`)
    const cuff = this.addPart(parent, 4.9 * PX, 1.35 * PX, 4.9 * PX, 0xf2f8ff, this.furCuffMat, 0, -7.35 * PX, 0);
    cuff.visible = false;
    this.snowBootCuffs.push(cuff);
  }

  private refreshArmorVisuals(): void {
    const helmProps = getArmorProps(this.equippedArmorIds[0]);
    this.helmetGroup.visible = helmProps !== undefined;
    if (helmProps) {
      this.helmetColor.setHex(ARMOR_TIER_COLORS[helmProps.material]);
    }

    const chestProps = getArmorProps(this.equippedArmorIds[1]);
    const hasChest = chestProps !== undefined;
    this.chestGroup.visible = hasChest;
    this.rightPauldronGroup.visible = hasChest;
    this.leftPauldronGroup.visible = hasChest;
    if (chestProps) {
      this.chestColor.setHex(ARMOR_TIER_COLORS[chestProps.material]);
    }

    const legsProps = getArmorProps(this.equippedArmorIds[2]);
    const hasLegs = legsProps !== undefined;
    this.pelvisArmorGroup.visible = hasLegs;
    this.rightLegArmorGroup.visible = hasLegs;
    this.leftLegArmorGroup.visible = hasLegs;
    if (legsProps) {
      this.legsColor.setHex(ARMOR_TIER_COLORS[legsProps.material]);
    }

    const bootId = this.equippedArmorIds[3];
    const bootsProps = getArmorProps(bootId);
    const effectiveLeatherSnowBoots =
      bootId === BlockId.LEATHER_BOOTS || (bootId === BlockId.AIR && this.wearingSnowBoots);
    const hasBoots = bootsProps !== undefined || effectiveLeatherSnowBoots;

    this.rightBootGroup.visible = hasBoots;
    this.leftBootGroup.visible = hasBoots;
    if (bootsProps) {
      this.bootsColor.setHex(ARMOR_TIER_COLORS[bootsProps.material]);
    } else if (effectiveLeatherSnowBoots) {
      this.bootsColor.setHex(ARMOR_TIER_COLORS.leather);
    }

    for (let i = 0; i < this.snowBootCuffs.length; i++) {
      this.snowBootCuffs[i].visible = effectiveLeatherSnowBoots;
    }
  }

  private syncHeldItem(nextId: BlockId): void {
    if (this.activeHeldItem) {
      this.heldItemSocket.remove(this.activeHeldItem);
      this.itemFactory.releaseItemMesh(this.activeHeldItem);
      this.activeHeldItem = null;
    }
    this.currentItemId = nextId;
    this.currentItemKind = classifyHeldItem(nextId);

    if (this.currentItemKind === 'empty') {
      return;
    }

    const group = this.itemFactory.createItemMesh(nextId);
    if (this.currentItemKind === 'block') {
      group.scale.setScalar(0.32);
      group.position.set(0, -0.05, -0.08);
      group.rotation.set(0.35, Math.PI * 0.25, 0);
    } else if (this.currentItemKind === 'spyglass') {
      group.scale.setScalar(0.82);
      group.position.set(0, -0.02, -0.14);
      group.rotation.set(0, 0, 0);
    } else if (this.currentItemKind === 'tool') {
      group.scale.setScalar(0.54);
      group.position.set(0, -0.04, -0.16);
      group.rotation.set(0.35, Math.PI * 0.5, 0);
    } else {
      group.scale.setScalar(0.42);
      group.position.set(0, -0.04, -0.12);
      group.rotation.set(0.25, Math.PI * 0.5, 0);
    }

    this.activeHeldItem = group;
    this.heldItemSocket.add(group);
  }
}
