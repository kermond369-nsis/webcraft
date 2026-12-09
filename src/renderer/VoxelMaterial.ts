import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  distance,
  float,
  max,
  min,
  mix,
  normalGeometry,
  positionWorld,
  pow,
  round,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
} from 'three/tsl';

export interface VoxelMaterialSet {
  readonly opaqueMaterial: THREE.MeshBasicNodeMaterial;
  readonly customMaterial: THREE.MeshBasicNodeMaterial;
  readonly translucentMaterial: THREE.MeshBasicNodeMaterial;
}

/**
 * TSL (Three Shading Language) node material suite for WebCraft chunks.
 *
 * Works natively on both WebGPU (WGSL) and WebGL2 (GLSL3) backends via
 * `THREE.WebGPURenderer` and `THREE.DataArrayTexture`.
 *
 * Expected BufferGeometry attributes produced by `GreedyMesher`:
 * - `position`  (vec3): vertex position
 * - `normal`    (vec3): face normal
 * - `uv`        (vec2): tiled coordinates `0..W, 0..H` for greedy-merged quads
 * - `aTexLayer` (float): `TextureId` array layer index
 * - `aLight`    (vec2): `[skyLight / 15, blockLight / 15]` in `0..1`
 * - `aAo`       (float): per-vertex ambient occlusion multiplier `~0.35..1.0`
 * - `aColor`    (vec3): per-vertex RGB tint multiplier, default `[1, 1, 1]`
 */
export class VoxelMaterials implements VoxelMaterialSet {
  readonly opaqueMaterial: THREE.MeshBasicNodeMaterial;
  readonly customMaterial: THREE.MeshBasicNodeMaterial;
  readonly translucentMaterial: THREE.MeshBasicNodeMaterial;

  private readonly uDayFactor = uniform(1.0);
  private readonly uSunColor = uniform(new THREE.Color(0xfffaf0));
  private readonly uFogColor = uniform(new THREE.Color(0x8bc4e8));
  private readonly uFogNear = uniform(100.0);
  private readonly uFogFar = uniform(160.0);
  private readonly uNightVision = uniform(0.0);

  // Scratch colors reused on every updateTimeOfDay call to avoid per-frame allocations
  private readonly noonSun = new THREE.Color(0xfffaf0);
  private readonly twilightSun = new THREE.Color(0xffb470);
  private readonly nightMoon = new THREE.Color(0x3a4d78);

  constructor(textureArray: THREE.DataArrayTexture) {
    this.opaqueMaterial = this.buildPassMaterial(textureArray, 'opaque');
    this.customMaterial = this.buildPassMaterial(textureArray, 'custom');
    this.translucentMaterial = this.buildPassMaterial(textureArray, 'translucent');
  }

  /** Convenience alias matching `ChunkManager`'s `ChunkMaterials.opaque` contract. */
  get opaque(): THREE.MeshBasicNodeMaterial {
    return this.opaqueMaterial;
  }

  /** Convenience alias matching `ChunkManager`'s `ChunkMaterials.custom` contract. */
  get custom(): THREE.MeshBasicNodeMaterial {
    return this.customMaterial;
  }

  /** Convenience alias matching `ChunkManager`'s `ChunkMaterials.translucent` contract. */
  get translucent(): THREE.MeshBasicNodeMaterial {
    return this.translucentMaterial;
  }

  private buildPassMaterial(
    textureArray: THREE.DataArrayTexture,
    pass: 'opaque' | 'custom' | 'translucent',
  ): THREE.MeshBasicNodeMaterial {
    // Vertex attributes supplied by GreedyMesher
    const aTexLayer = attribute('aTexLayer', 'float');
    const aLight = attribute('aLight', 'vec2');
    const aAo = attribute('aAo', 'float');
    const aColor = attribute('aColor', 'vec3');

    // Round interpolated float layer index before casting to int so boundary
    // interpolation error (e.g. 13.99999) never truncates to layer 13.
    const layerIdx = round(aTexLayer).toInt();

    // Hardware 2D texture array lookup with RepeatWrapping -> zero bleed on greedy UVs > 1.0!
    const texSample = texture(textureArray, uv()).depth(layerIdx);

    // Apply per-vertex RGB tint (default 1,1,1; redstone dust shifts crimson -> vermilion-amber)
    const tintedAlbedo = texSample.rgb.mul(aColor);

    // Perceptual gamma-shaped light curves so deep caves stay moody while torches pop
    const skyRaw = clamp(aLight.x, 0.0, 1.0);
    const blockRaw = clamp(aLight.y, 0.0, 1.0);
    const skyIntensity = pow(skyRaw, 1.35);
    const blockIntensity = pow(blockRaw, 1.25);

    // Sky illumination scales smoothly from cool moonlit indigo (night) to warm sunlight (day)
    const day = clamp(this.uDayFactor, 0.0, 1.0);
    const skyStrength = mix(float(0.22), float(1.0), day);
    const skyLightRgb = this.uSunColor.mul(skyIntensity).mul(skyStrength);

    // Block light radiates warm artisanal amber-gold torch/lantern/lamp glow
    const blockLightTint = vec3(1.0, 0.78, 0.48);
    const blockLightRgb = blockLightTint.mul(blockIntensity).mul(1.22);

    // Subtle deep-slate ambient floor so pitch-black caves remain slightly readable
    const ambientFloor = vec3(0.042, 0.046, 0.058);

    // Blend sky & block light without blowing out bright regions
    const baseLight = max(skyLightRgb, blockLightRgb)
      .add(min(skyLightRgb, blockLightRgb).mul(0.25))
      .add(ambientFloor);

    // Night Vision lifts the minimum combined lighting floor smoothly to ~0.85 without blowing out daylight
    const nvStrength = clamp(this.uNightVision, 0.0, 1.0);
    const nightVisionFloor = vec3(0.84, 0.86, 0.90).mul(nvStrength);
    const combinedLight = max(baseLight, nightVisionFloor);

    // Axis-based directional face shading for unmistakable voxel depth readability
    const n = normalGeometry;
    const upW = clamp(n.y, 0.0, 1.0);
    const downW = clamp(n.y.negate(), 0.0, 1.0);
    const xW = abs(n.x);
    const zW = abs(n.z);
    const weightSum = max(upW.add(downW).add(xW).add(zW), float(0.001));
    const faceShade = upW
      .mul(1.0)
      .add(downW.mul(0.56))
      .add(zW.mul(0.84))
      .add(xW.mul(0.74))
      .div(weightSum);

    // Detect energized Redstone dust / glowing crystal tint (high red chroma, strictly 0 for [1,1,1]
    // and unpowered dark crimson [0.35, 0.04, 0.04]) so active traces pop vibrantly even in dark caves!
    const redChroma = max(aColor.r.sub(max(aColor.g, aColor.b)), float(0.0));
    const dustGlow = smoothstep(float(0.36), float(0.78), redChroma);
    const emitterBoost = smoothstep(float(0.78), float(1.0), blockRaw);

    // Per-vertex voxel AO, softened near intense block-light emitters & energized redstone traces
    const clampedAo = clamp(aAo, 0.3, 1.0);
    const effectiveAo = mix(clampedAo, float(1.0), max(blockIntensity.mul(0.45), dustGlow.mul(0.75)));

    let litRgb = tintedAlbedo.mul(combinedLight).mul(faceShade).mul(effectiveAo);

    // Additive self-illumination pop for energized redstone dust & glowing lamp/torch crystals
    const dustEmissive = tintedAlbedo.mul(dustGlow.mul(0.88));
    const crystalEmissive = tintedAlbedo.mul(emitterBoost.mul(0.22));
    litRgb = litRgb.add(dustEmissive).add(crystalEmissive);

    if (pass === 'translucent') {
      // Gentle crystalline sheen balanced for both cerulean Water and emerald Slime Block
      litRgb = litRgb.mul(vec3(0.96, 1.0, 1.03));
    }

    // Smooth radial (Euclidean) distance fog matching the atmospheric sky horizon
    const camDist = distance(positionWorld, cameraPosition);
    const fogFactor = smoothstep(this.uFogNear, this.uFogFar, camDist);
    const finalRgb = mix(litRgb, this.uFogColor, fogFactor);

    const material = new THREE.MeshBasicNodeMaterial();
    material.fog = false; // Handled explicitly in TSL above for radial horizon accuracy
    material.colorNode = finalRgb;

    if (pass === 'opaque') {
      material.side = THREE.FrontSide;
      material.transparent = false;
      material.depthWrite = true;
    } else if (pass === 'custom') {
      // Alpha-cutout geometry: oak leaves, glass, torches, redstone wires/diodes/doors/pistons/hoppers
      material.side = THREE.DoubleSide;
      material.transparent = false;
      material.depthWrite = true;
      material.alphaTest = 0.5;
      material.opacityNode = texSample.a;
    } else {
      // Alpha-blended translucent geometry: water, slime, honey, ice & tinted glass
      material.side = THREE.DoubleSide;
      material.transparent = true;
      material.depthWrite = false;
      material.opacityNode = clamp(texSample.a.mul(0.86), 0.35, 0.88);
    }

    return material;
  }

  /**
   * Synchronizes sky illumination tint, day/night factor, and radial distance fog
   * across all three chunk render-pass materials.
   *
   * @param dayFactor `0.0` = midnight, `0.35` = dawn/dusk, `1.0` = midday sun.
   * @param fogColor Horizon fog color (`THREE.Color` or sRGB hex number).
   * @param fogNear Distance in blocks where fog begins fading in.
   * @param fogFar Distance in blocks where terrain fully blends into horizon sky.
   */
  updateTimeOfDay(
    dayFactor: number,
    fogColor: THREE.Color | number,
    fogNear: number,
    fogFar: number,
  ): void {
    const d = Math.max(0, Math.min(1, dayFactor));
    this.uDayFactor.value = d;

    // Smoothly shift sunlight tint from moonlit indigo -> warm copper-gold twilight -> crisp noon
    if (d < 0.45) {
      const t = d / 0.45;
      this.uSunColor.value.copy(this.nightMoon).lerp(this.twilightSun, t);
    } else {
      const t = (d - 0.45) / 0.55;
      this.uSunColor.value.copy(this.twilightSun).lerp(this.noonSun, t);
    }

    if (fogColor instanceof THREE.Color) {
      this.uFogColor.value.copy(fogColor);
    } else {
      this.uFogColor.value.setHex(fogColor);
    }

    this.setFogDistance(fogNear, fogFar);
  }

  /**
   * Updates radial fog near/far range (supports both horizon distance fog and tight
   * Void / Blindness / Camera-in-Block occlusion fog).
   */
  setFogDistance(fogNear: number, fogFar: number): void {
    const safeFar = Math.max(0.25, fogFar);
    const safeNear = Math.max(0, Math.min(safeFar - 0.1, fogNear));
    this.uFogNear.value = safeNear;
    this.uFogFar.value = safeFar;
  }

  /**
   * Sets Night Vision status effect intensity in `0..1`, lifting the minimum
   * terrain lighting floor smoothly up to ~0.85 without blowing out daylight.
   */
  setNightVision(strength: number): void {
    this.uNightVision.value = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0;
  }

  /** Returns the current Night Vision uniform intensity (`0..1`). */
  getNightVision(): number {
    return this.uNightVision.value;
  }

  dispose(): void {
    this.opaqueMaterial.dispose();
    this.customMaterial.dispose();
    this.translucentMaterial.dispose();
  }
}

/** Alias matching singular filename convention. */
export { VoxelMaterials as VoxelMaterial };

/** Convenience factory function. */
export function createVoxelMaterials(textureArray: THREE.DataArrayTexture): VoxelMaterials {
  return new VoxelMaterials(textureArray);
}
