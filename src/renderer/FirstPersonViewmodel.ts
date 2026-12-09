/**
 * First-Person Right-Hand Viewmodel Rig for WebCraft (Bug #5).
 *
 * Mounted inside `Renderer.overlayScene` (rendered in Pass 2 with cleared depth
 * and fixed `overlayCamera` FOV 70°, near 0.02, far 12) so the held hand, block,
 * tool, or Spyglass NEVER clips into world walls and stays unaffected by Spyglass zoom.
 *
 * Features:
 * - Sculpted bare Explorer forearm when holding `AIR`.
 * - Crisp 3D blocks, custom shapes, 16×16 pixel-extruded tools/items, and bespoke
 *   octagonal brass/amethyst Spyglass via `HeldItemMeshFactory`.
 * - Smooth equip dip on hotbar switch, idle breathing sway, grounded walk/sprint
 *   figure-8 bobbing, damped mouse look-lag inertia, mine/place/attack swing arc,
 *   eating/drinking rhythmic chewing animation, bow draw pullback, Spyglass raise-to-eye
 *   transition (auto-hiding once full optical reticle engages at `fov <= 24°`), and
 *   real-time local voxel lighting + emissive held-item glow!
 */

import * as THREE from 'three/webgpu';
import type { CameraMode } from '../core/types';
import { BlockId } from '../voxel/BlockRegistry';
import {
  classifyHeldItem,
  type HeldItemDisplayKind,
  type HeldItemMeshFactory,
} from './HeldItemMeshFactory';

/** Active continuous item-use posture for the viewmodel and avatar. */
export type ViewmodelUseAction = 'none' | 'eat' | 'drink' | 'bow' | 'spyglass';

export interface ViewmodelUpdateState {
  dt: number;
  cameraMode: CameraMode;
  heldItemId: BlockId | number;
  selectedSlotIndex: number;
  /** Horizontal speed in blocks/sec. */
  horizSpeed: number;
  grounded: boolean;
  isFlying: boolean;
  isSprinting?: boolean;
  isSneaking?: boolean;
  /** True while holding left-click / actively mining a block. */
  isMining: boolean;
  /** Live world camera FOV in degrees (hides viewmodel cleanly when Spyglass reticle engages <= 24°). */
  currentFov: number;
  /** True while holding right-click with Spyglass. */
  spyglassActive: boolean;
  /** Optional mouse angular deltas `(dYaw, dPitch)` in radians this frame for look-lag inertia. */
  lookDeltaYaw?: number;
  lookDeltaPitch?: number;
  /** Local voxel light at player eye position (`0..15`). */
  skyLight: number;
  blockLight: number;
  /** World day factor (`0..1`). */
  dayFactor: number;
  /** Optional Night Vision strength (`0..1`). */
  nightVision?: number;
}

const SWING_DURATION_SEC = 0.25;
const EQUIP_DIP_SPEED = 7.5;
const SPYGLASS_HIDE_FOV_DEG = 24;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Creates a vertex-shaded box for bare Explorer hand parts matching `PlayerAvatar`. */
function createShadedHandBox(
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
    if (ny > 0.5) shade = 1.05;
    else if (ny < -0.5) shade = 0.72;
    else if (Math.abs(nx) > 0.5) shade = 0.84;
    colors[i * 3] = Math.min(1, base.r * shade);
    colors[i * 3 + 1] = Math.min(1, base.g * shade);
    colors[i * 3 + 2] = Math.min(1, base.b * shade);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export class FirstPersonViewmodel {
  private readonly overlayScene: THREE.Scene;
  private readonly itemFactory: HeldItemMeshFactory;

  /** Top-level mount attached to `overlayScene`. */
  public readonly root: THREE.Group;
  /** Animated inner rig driven by bob, equip dip, look-lag, swing, and use actions. */
  private readonly rigGroup: THREE.Group;
  /** Sculpted bare right forearm shown when holding `BlockId.AIR`. */
  private readonly bareArmGroup: THREE.Group;
  /** Container for the active 3D held block/tool/item mesh. */
  private readonly itemHolder: THREE.Group;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly bareArmMaterial: THREE.MeshBasicMaterial;
  private activeItemGroup: THREE.Group | null = null;

  private currentItemId: BlockId = BlockId.AIR;
  private currentKind: HeldItemDisplayKind = 'empty';
  private lastSlotIndex = -1;

  // Animation state
  private elapsedSec = 0;
  private walkPhase = 0;
  private bobWeight = 0;
  private equipProgress = 1; // 0 = dipped below screen, 1 = fully raised
  private swingProgress = 0; // 0..1 when swinging
  private swinging = false;
  private swayLagX = 0;
  private swayLagY = 0;
  private spyglassBlend = 0;

  private useAction: ViewmodelUseAction = 'none';
  private useProgress = 0;
  private disposed = false;

  constructor(overlayScene: THREE.Scene, itemFactory: HeldItemMeshFactory) {
    this.overlayScene = overlayScene;
    this.itemFactory = itemFactory;

    this.root = new THREE.Group();
    this.root.name = 'first_person_viewmodel';

    this.rigGroup = new THREE.Group();
    this.root.add(this.rigGroup);

    // Sculpted bare right forearm (matches PlayerAvatar Explorer sleeve & warm skin tone)
    this.bareArmMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.bareArmGroup = new THREE.Group();
    this.bareArmGroup.name = 'viewmodel_bare_arm';

    const addArmPart = (
      w: number,
      h: number,
      d: number,
      hex: number,
      px: number,
      py: number,
      pz: number,
    ): void => {
      const geo = createShadedHandBox(w, h, d, hex);
      this.ownedGeometries.push(geo);
      const mesh = new THREE.Mesh(geo, this.bareArmMaterial);
      mesh.position.set(px, py, pz);
      mesh.frustumCulled = false;
      this.bareArmGroup.add(mesh);
    };

    // Forearm skin + brushed-copper wrist cuff + warm explorer tunic sleeve
    addArmPart(0.18, 0.18, 0.42, 0xe8b996, 0, 0, -0.08);
    addArmPart(0.195, 0.195, 0.06, 0xd4844a, 0, 0, 0.14);
    addArmPart(0.20, 0.20, 0.24, 0x2d6d76, 0, 0, 0.29);
    // Subtle hand knuckle shading band at forward tip
    addArmPart(0.184, 0.03, 0.05, 0xd5a27d, 0, 0.08, -0.25);

    this.bareArmGroup.rotation.set(0.26, -0.34, 0.12);
    this.rigGroup.add(this.bareArmGroup);

    this.itemHolder = new THREE.Group();
    this.itemHolder.name = 'viewmodel_item_holder';
    this.rigGroup.add(this.itemHolder);

    this.overlayScene.add(this.root);
    this.syncHeldItem(BlockId.AIR, true);
  }

  /** Triggers a crisp right-hand swing animation (mining strike, block placement, attack, or interact). */
  public triggerSwing(): void {
    if (!this.swinging || this.swingProgress > 0.35) {
      this.swinging = true;
      this.swingProgress = 0;
    }
  }

  /**
   * Updates continuous item-use animation posture (`eat`, `drink`, `bow`, `spyglass`, or `none`).
   * `progress` runs `0..1` over the action duration.
   */
  public setUseState(action: ViewmodelUseAction, progress = 0): void {
    this.useAction = action;
    this.useProgress = clamp(progress, 0, 1);
  }

  /** Returns whether the first-person viewmodel is currently visible. */
  public isVisible(): boolean {
    return this.root.visible;
  }

  /** Returns the currently mounted held `BlockId`. */
  public getHeldItemId(): BlockId {
    return this.currentItemId;
  }

  /** Updates viewmodel visibility, held-item mesh, procedural animations, and local voxel lighting. */
  public update(state: ViewmodelUpdateState): void {
    if (this.disposed) return;

    const dt = clamp(state.dt, 0, 0.05);
    this.elapsedSec += dt;

    // 1. Visibility: only in first-person mode, hidden once Spyglass full optical reticle engages
    const hideForSpyglassReticle =
      state.spyglassActive && state.currentFov <= SPYGLASS_HIDE_FOV_DEG;
    const shouldShow = state.cameraMode === 'first' && !hideForSpyglassReticle;
    this.root.visible = shouldShow;

    // 2. Sync held item mesh & trigger smooth equip dip when hotbar slot or item changes
    const targetId = (state.heldItemId || BlockId.AIR) as BlockId;
    if (targetId !== this.currentItemId || state.selectedSlotIndex !== this.lastSlotIndex) {
      this.lastSlotIndex = state.selectedSlotIndex;
      this.syncHeldItem(targetId, false);
    }

    if (!shouldShow) {
      // Keep spyglass raise blend updated smoothly so lowering feels fluid on release
      const targetSpy = state.spyglassActive && targetId === BlockId.SPYGLASS ? 1 : 0;
      this.spyglassBlend += (targetSpy - this.spyglassBlend) * clamp(dt * 14, 0, 1);
      return;
    }

    // 3. Equip dip spring (0 -> 1)
    if (this.equipProgress < 1) {
      this.equipProgress = Math.min(1, this.equipProgress + dt * EQUIP_DIP_SPEED);
    }
    const equipEase = 1 - Math.pow(1 - this.equipProgress, 3);
    const equipDipY = -(1 - equipEase) * 0.36;

    // 4. Grounded walk/sprint figure-8 bobbing
    const targetBob =
      state.grounded && !state.isFlying ? clamp(state.horizSpeed / 4.4, 0, 1.35) : 0;
    this.bobWeight += (targetBob - this.bobWeight) * clamp(dt * 11, 0, 1);
    const walkFreq = state.isSprinting ? 12.2 : 9.4;
    this.walkPhase += dt * walkFreq * Math.max(0.25, this.bobWeight);

    const bobX = Math.cos(this.walkPhase) * 0.036 * this.bobWeight;
    const bobY = -Math.abs(Math.sin(this.walkPhase)) * 0.038 * this.bobWeight;

    // 5. Idle gentle breathing drift
    const idleX = Math.cos(this.elapsedSec * 1.45) * 0.005;
    const idleY = Math.sin(this.elapsedSec * 2.1) * 0.008;

    // 6. Damped mouse look-lag inertia
    const dYaw = state.lookDeltaYaw ?? 0;
    const dPitch = state.lookDeltaPitch ?? 0;
    this.swayLagX = clamp(this.swayLagX + dYaw * 0.12, -0.07, 0.07);
    this.swayLagY = clamp(this.swayLagY - dPitch * 0.10, -0.06, 0.06);
    const lagDecay = Math.exp(-12 * dt);
    this.swayLagX *= lagDecay;
    this.swayLagY *= lagDecay;

    // 7. Mine / Attack / Place swing animation
    if (state.isMining && !this.swinging) {
      this.swinging = true;
      this.swingProgress = 0;
    }
    let swingOffX = 0;
    let swingOffY = 0;
    let swingOffZ = 0;
    let swingRotX = 0;
    let swingRotY = 0;
    let swingRotZ = 0;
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
        const sSqrt = Math.sin(Math.sqrt(this.swingProgress) * Math.PI);
        swingOffX = -0.22 * sSqrt;
        swingOffY = 0.09 * Math.sin(this.swingProgress * Math.PI * 2) - 0.06 * s;
        swingOffZ = -0.18 * s;
        swingRotX = -1.05 * s;
        swingRotY = 0.52 * sSqrt;
        swingRotZ = -0.28 * sSqrt;
      }
    }

    // 8. Continuous use action (Eat / Drink / Bow / Spyglass)
    const effectiveUse: ViewmodelUseAction =
      state.spyglassActive && targetId === BlockId.SPYGLASS ? 'spyglass' : this.useAction;

    const targetSpy = effectiveUse === 'spyglass' ? 1 : 0;
    this.spyglassBlend += (targetSpy - this.spyglassBlend) * clamp(dt * 14, 0, 1);

    let useOffX = 0;
    let useOffY = 0;
    let useOffZ = 0;
    let useRotX = 0;
    let useRotY = 0;
    let useRotZ = 0;

    if (effectiveUse === 'eat' || effectiveUse === 'drink') {
      const chew = Math.sin(this.elapsedSec * 26) * 0.028;
      const lift = clamp(this.useProgress * 4, 0.25, 1);
      useOffX = -0.26 * lift;
      useOffY = (effectiveUse === 'drink' ? 0.16 : 0.10) * lift + chew;
      useOffZ = 0.10 * lift;
      useRotX = (effectiveUse === 'drink' ? 0.42 : 0.22) * lift + chew * 3.5;
      useRotY = 0.48 * lift;
      useRotZ = (effectiveUse === 'drink' ? 0.35 : -0.18) * lift;
    } else if (effectiveUse === 'bow') {
      const pull = clamp(this.useProgress, 0, 1);
      useOffX = -0.06 * pull;
      useOffY = 0.04 * pull;
      useOffZ = 0.12 * pull;
      useRotX = 0.12 * pull;
    }

    // 9. Base rest pose per held item display category (framed cleanly above hotbar, MC 1.17 tool angle)
    let baseX = 0.54;
    let baseY = -0.32;
    let baseZ = -0.80;
    let baseRotX = 0;
    let baseRotY = 0;
    let baseRotZ = 0;

    if (this.currentKind === 'empty') {
      baseX = 0.52;
      baseY = -0.34;
      baseZ = -0.68;
    } else if (this.currentKind === 'block') {
      baseX = 0.54;
      baseY = -0.33;
      baseZ = -0.86;
      baseRotX = 0.14;
      baseRotY = Math.PI * 0.25;
      baseRotZ = -0.04;
    } else if (this.currentKind === 'tool') {
      baseX = 0.54;
      baseY = -0.28;
      baseZ = -0.80;
      baseRotX = -0.14;
      baseRotY = -1.05;
      baseRotZ = 0.10;
    } else if (this.currentKind === 'spyglass') {
      baseX = 0.46;
      baseY = -0.30;
      baseZ = -0.72;
      baseRotX = 0.08;
      baseRotY = -0.18;
      baseRotZ = 0;
    } else {
      // 'flat' item (food, potions, buckets, materials)
      baseX = 0.52;
      baseY = -0.29;
      baseZ = -0.80;
      baseRotX = -0.08;
      baseRotY = -0.78;
      baseRotZ = 0.06;
    }

    // Smoothly blend Spyglass tube up to center eye during zoom transition
    if (this.spyglassBlend > 0.001) {
      const t = this.spyglassBlend;
      baseX = baseX + (0.0 - baseX) * t;
      baseY = baseY + (-0.04 - baseY) * t;
      baseZ = baseZ + (-0.34 - baseZ) * t;
      baseRotX *= 1 - t;
      baseRotY *= 1 - t;
      baseRotZ *= 1 - t;
    }

    const sneakDrop = state.isSneaking ? -0.03 : 0;

    this.rigGroup.position.set(
      baseX + bobX + idleX + this.swayLagX + swingOffX + useOffX,
      baseY + bobY + idleY + this.swayLagY + equipDipY + sneakDrop + swingOffY + useOffY,
      baseZ + swingOffZ + useOffZ,
    );
    this.rigGroup.rotation.set(
      baseRotX + swingRotX + useRotX,
      baseRotY + swingRotY + useRotY,
      baseRotZ + swingRotZ + useRotZ,
    );

    // 10. Real-time local voxel lighting & self-emissive glow
    const skyNorm = clamp(state.skyLight / 15, 0, 1) * (0.24 + 0.76 * clamp(state.dayFactor, 0, 1));
    const blkNorm = clamp(state.blockLight / 15, 0, 1);
    const nvFloor = clamp(state.nightVision ?? 0, 0, 1) * 0.85;
    const localLum = clamp(Math.max(skyNorm, blkNorm, nvFloor) * 0.86 + 0.16, 0.22, 1.0);

    if (this.currentKind === 'empty') {
      this.bareArmMaterial.color.setRGB(localLum, localLum, localLum);
    } else if (this.activeItemGroup) {
      const emissiveBoost = this.itemFactory.getHeldEmissiveBoost(this.currentItemId);
      this.itemFactory.applyLightTint(this.activeItemGroup, localLum, emissiveBoost);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.overlayScene.remove(this.root);
    if (this.activeItemGroup) {
      this.itemHolder.remove(this.activeItemGroup);
      this.itemFactory.releaseItemMesh(this.activeItemGroup);
      this.activeItemGroup = null;
    }
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries.length = 0;
    this.bareArmMaterial.dispose();
    this.root.clear();
  }

  private syncHeldItem(nextId: BlockId, skipEquipDip: boolean): void {
    if (this.activeItemGroup) {
      this.itemHolder.remove(this.activeItemGroup);
      this.itemFactory.releaseItemMesh(this.activeItemGroup);
      this.activeItemGroup = null;
    }

    this.currentItemId = nextId;
    this.currentKind = classifyHeldItem(nextId);
    if (!skipEquipDip) {
      this.equipProgress = 0;
    }

    if (this.currentKind === 'empty') {
      this.bareArmGroup.visible = true;
      this.itemHolder.visible = false;
      return;
    }

    this.bareArmGroup.visible = false;
    this.itemHolder.visible = true;

    const meshGroup = this.itemFactory.createItemMesh(nextId);
    if (this.currentKind === 'block') {
      meshGroup.scale.setScalar(0.38);
    } else if (this.currentKind === 'spyglass') {
      meshGroup.scale.setScalar(0.88);
    } else if (this.currentKind === 'tool') {
      meshGroup.scale.setScalar(0.50);
    } else {
      meshGroup.scale.setScalar(0.44);
    }
    this.activeItemGroup = meshGroup;
    this.itemHolder.add(meshGroup);
  }
}
