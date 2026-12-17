import type { BlockId } from '../voxel/BlockRegistry';

/**
 * Shared foundational TypeScript contracts for WebCraft.
 * Imported across Core, Voxel, World, Redstone, Copper, Crafting, Audio, Renderer, Player, Storage, and UI modules.
 */

/** 3D numeric tuple [x, y, z] used for block coordinates, positions, and normals. */
export type Vec3 = [number, number, number];

/** 2D chunk grid coordinate (each chunk spans 16×16 blocks on X/Z). */
export interface ChunkCoord {
  cx: number;
  cz: number;
}

/**
 * Per-block arbitrary state payload (e.g., containers Chest/Hopper,
 * Phase 2 Redstone extras, Phase 3 copper/candle extras).
 */
export interface BlockEntityData {
  type: string;
  data: Record<string, unknown>;
}

/**
 * Deterministic scheduled world tick entry, executed in strict
 * (targetTick, priority, seqId) order by TickScheduler.
 */
export interface ScheduledTickData {
  x: number;
  y: number;
  z: number;
  targetTick: number;
  priority: number;
  seqId: number;
  blockId: number;
  payload?: Record<string, unknown>;
}

/** Single slot inside the player's hotbar, backpack, chest, or hopper inventory. */
export interface InventorySlot {
  /** BlockId (or item-only ID 100..110) stored in this slot (0 = empty / BlockId.AIR). */
  blockId: number;
  /** Stack size (0..maxStack). */
  count: number;
}

/** Active gameplay ruleset. */
export type GameMode = 'survival' | 'creative';

/** Player camera perspective mode cycled with F5. */
export type CameraMode = 'first' | 'third_back' | 'third_front';

/** All Minecraft 1.17 survival damage sources. */
export type DamageSource =
  | 'fall'
  | 'stalagmite'
  | 'falling_stalactite'
  | 'freeze'
  | 'drowning'
  | 'void'
  | 'lava'
  | 'fire'
  | 'in_fire'
  | 'campfire'
  | 'magma'
  | 'cactus'
  | 'lightning'
  | 'suffocation'
  | 'starvation'
  | 'poison'
  | 'wither'
  | 'instant_damage'
  | 'explosion'
  | 'arrow';

/** All 25 Minecraft 1.17 status effects / buffs. */
export type StatusEffectId =
  | 'speed'
  | 'slowness'
  | 'haste'
  | 'mining_fatigue'
  | 'strength'
  | 'instant_health'
  | 'instant_damage'
  | 'jump_boost'
  | 'nausea'
  | 'regeneration'
  | 'resistance'
  | 'fire_resistance'
  | 'water_breathing'
  | 'invisibility'
  | 'blindness'
  | 'night_vision'
  | 'hunger'
  | 'weakness'
  | 'poison'
  | 'wither'
  | 'absorption'
  | 'saturation'
  | 'slow_falling'
  | 'conduit_power'
  | 'dolphins_grace';

/** Persisted player survival vitals snapshot. */
export interface SavedPlayerVitals {
  health: number;
  maxHealth: number;
  absorption?: number;
  foodLevel: number;
  saturation: number;
  exhaustion: number;
  air: number;
  fireTicks: number;
  freezeTicks: number;
}

/** Persisted active status effect entry. */
export interface SavedStatusEffect {
  id: StatusEffectId;
  durationTicks: number;
  amplifier: number;
}

/** Persisted dropped 3D item entity snapshot. */
export interface SavedItemEntity {
  id: string;
  itemId: number;
  count: number;
  pos: Vec3;
  vel?: Vec3;
  ageTicks: number;
  pickupDelayTicks?: number;
}

/** Persisted player respawn location (bed spawn or world spawn fallback). */
export interface RespawnPos {
  pos: Vec3;
  bedPos?: Vec3;
}

/** Dynamic weather states driving atmosphere darkening and lightning strikes. */
export type WeatherType = 'clear' | 'thunderstorm';

/** Copper oxidation & cave growth speed multiplier (1x natural, up to 300x fast showcase/QA). */
export type OxidationSpeed = 1 | 10 | 60 | 300;

/** Genetic color morph of an Axolotl entity (Phase 4). */
export type AxolotlMorph = 'leucistic' | 'gold' | 'cyan' | 'wild';

/** Serialized Axolotl entity snapshot persisted in IndexedDB world metadata. */
export interface SavedAxolotl {
  id: string;
  pos: Vec3;
  yaw: number;
  morph: AxolotlMorph;
  inWater: boolean;
}

/** Mobile virtual touch controls visibility preference (Phase 4). */
export type MobileControlsMode = 'auto' | 'on' | 'off';

/** Live weather simulation state snapshot. */
export interface WeatherState {
  weather: WeatherType;
  /** Smooth 0..1 visual intensity used by EffectsRenderer sky & fog darkening. */
  stormIntensity: number;
  /** Game ticks remaining before automatic weather transition. */
  ticksUntilChange: number;
}

/** Event emitted whenever lightning strikes a Lightning Rod or surface block. */
export interface LightningStrikeEvent {
  pos: Vec3;
  hitRod: boolean;
  cleansedCount: number;
}

/** Creative catalog grouping category for blocks and items. */
export type BlockCategory =
  | 'building'
  | 'redstone'
  | 'copper'
  | 'caves'
  | 'nature'
  | 'tools'
  | 'combat'
  | 'food'
  | 'materials'
  | 'brewing';

/** Crafting & smelting recipe categories for the Inventory Crafting tab. */
export type CraftingCategory =
  | 'copper'
  | 'tools'
  | 'smelting'
  | 'redstone'
  | 'caves'
  | 'building'
  | 'armor'
  | 'food'
  | 'brewing';

/** Ingredient or product entry in a CraftingRecipe. */
export interface CraftingIngredient {
  blockId: number;
  count: number;
}

/** Deterministic crafting or smelting recipe definition. */
export interface CraftingRecipe {
  id: string;
  name: string;
  category: CraftingCategory;
  ingredients: CraftingIngredient[];
  output: CraftingIngredient;
}

/**
 * Packed typed-array geometry buffers produced by GreedyMesher for a single
 * render pass (opaque, custom cutout, or translucent).
 * All arrays are Transferable-friendly for zero-copy Web Worker transport.
 */
export interface MeshBufferData {
  /** Vertex positions: 3 floats per vertex (x, y, z) in subchunk-local space. */
  positions: Float32Array;
  /** Vertex normals: 3 floats per vertex (nx, ny, nz). */
  normals: Float32Array;
  /** Tiled UVs for Greedy Meshing: 2 floats per vertex (u in 0..W, v in 0..H). */
  uvs: Float32Array;
  /** Texture layer index (TextureId): 1 float per vertex (attribute `aTexLayer`). */
  texLayers: Float32Array;
  /** Normalized lighting: 2 floats per vertex [skyLight / 15, blockLight / 15] (attribute `aLight`). */
  lights: Float32Array;
  /** Per-vertex ambient occlusion multiplier in ~0.35..1.0 (attribute `aAo`). */
  aos: Float32Array;
  /** Per-vertex RGB tint multiplier: 3 floats per vertex [r, g, b], default [1, 1, 1] (attribute `aColor`). */
  colors: Float32Array;
  /** Triangle indices. */
  indices: Uint32Array;
}

/** Complete 3-pass mesh output for a single 16×16×16 SubChunk. */
export interface SubChunkMeshPayload {
  cx: number;
  cz: number;
  /** SubChunk vertical slice index in 0..SUBCHUNK_COUNT-1 (sy=0 covers Y=-64..-49). */
  sy: number;
  opaque: MeshBufferData;
  custom: MeshBufferData;
  translucent: MeshBufferData;
}

/** Frame rendering telemetry reported by Renderer to DebugOverlay. */
export interface RenderStats {
  backend: 'WebGPU' | 'WebGL2';
  drawCalls: number;
  triangles: number;
}

/** Inspection snapshot of the voxel currently under the player's crosshair. */
export interface TargetBlockInfo {
  x: number;
  y: number;
  z: number;
  blockId: number;
  meta: number;
  skyLight: number;
  blockLight: number;
  /** Raw packed 8-bit power byte stored in Chunk (`strong<<4 | weak` for solid, `signal` for dust/components). */
  power: number;
  /** Strong Redstone power level (0..15). */
  strongPower: number;
  /** Weak Redstone power level (0..15). */
  weakPower: number;
  /** Effective Redstone signal level (0..15). */
  signal: number;
  faceNormal: Vec3;
  /** Optional localized right-click hint displayed beneath crosshair for interactive blocks or copper/cave tools. */
  interactionHint?: string;
  /** Phase 3 Copper oxidation stage (0..3) when targeting a Copper block. */
  copperStage?: number;
  /** Localized Chinese oxidation stage name (未氧化 / 斑驳 / 锈蚀 / 氧化). */
  copperStageName?: string;
  /** Whether the targeted Copper block is waxed against oxidation. */
  copperWaxed?: boolean;
  /** Phase 4 Caves & Cliffs contextual telemetry (e.g. '蜂蜡蜡烛 ×3 · 已点燃', '洞穴藤蔓 · 结发光浆果', '钟乳石 (尖端)', '紫水晶母岩'). */
  caveDetail?: string;
}

/** Smooth interpolation descriptor emitted when a Piston / Sticky Piston moves a block. */
export interface PistonMoveAnimation {
  from: Vec3;
  to: Vec3;
  blockId: BlockId;
  meta: number;
  durationMs: number;
}

/** Live Redstone simulation state & controls telemetry. */
export interface RedstoneSimState {
  paused: boolean;
  speed: 1 | 2 | 4;
  scheduledTicks: number;
  activeHoppers: number;
}

/** Supported in-world storage & workstation container block types. */
export type ContainerKind =
  | 'chest'
  | 'trapped_chest'
  | 'hopper'
  | 'dispenser'
  | 'dropper'
  | 'barrel'
  | 'furnace'
  | 'blast_furnace'
  | 'smoker'
  | 'brewing_stand';

/** Structured `BlockEntityData.data` payload for Furnace / Blast Furnace / Smoker. */
export interface FurnaceBlockEntityData {
  /** 3 slots: `[0 = input, 1 = fuel, 2 = output]`. */
  slots: InventorySlot[];
  burnTicks: number;
  burnMaxTicks: number;
  cookTicks: number;
  cookMaxTicks: number;
}

/** Structured `BlockEntityData.data` payload for Brewing Stand. */
export interface BrewingStandBlockEntityData {
  /** 5 slots: `[0 = ingredient, 1..3 = potion bottles, 4 = blaze powder fuel]`. */
  slots: InventorySlot[];
  brewTicks: number;
  fuel: number;
}

/** Structured `BlockEntityData.data` payload for Jukebox. */
export interface JukeboxBlockEntityData {
  /** Music disc `BlockId` currently inserted (`0` = empty). */
  recordId: number;
}

/** Structured `BlockEntityData.data` payload for Lectern. */
export interface LecternBlockEntityData {
  hasBook: boolean;
  /** Current zero-based page (`0..14`, emits Comparator signal `1..15` when `hasBook`). */
  page: number;
}

/** Structured `BlockEntityData.data` payload for Chest, Trapped Chest, Barrel, Dispenser, Dropper, and Hopper. */
export interface ContainerBlockEntityData {
  slots: InventorySlot[];
  cooldown?: number;
}

/** UI state snapshot for an open storage or workstation container modal. */
export interface ContainerState {
  kind: ContainerKind;
  pos: Vec3;
  title: string;
  slots: InventorySlot[];
  /** Optional Furnace burn ticks remaining (`0..burnMaxTicks`). */
  burnTicks?: number;
  /** Optional Furnace max burn ticks for current fuel item. */
  burnMaxTicks?: number;
  /** Optional Furnace cook progress ticks (`0..cookMaxTicks`). */
  cookTicks?: number;
  /** Optional Furnace total cook ticks per item (`200` standard, `100` blast/smoker). */
  cookMaxTicks?: number;
  /** Optional Brewing Stand ticks remaining (`0..400`). */
  brewTicks?: number;
  /** Optional Brewing Stand blaze fuel charges (`0..20`). */
  fuel?: number;
}

/** Persistent metadata for a saved world stored in IndexedDB (`worlds` store). */
export interface WorldSaveMeta {
  id: string;
  name: string;
  seed: number;
  createdAt: number;
  updatedAt: number;
  playerPos: Vec3;
  playerYaw: number;
  playerPitch: number;
  gameMode: GameMode;
  renderDistance: number;
  worldTime: number;
  /** Monotonic 20 TPS simulation time. Older worlds start at their saved redstone tick. */
  worldTick?: number;
  energizedRods?: Array<{ pos: Vec3; expireTick: number }>;
  fluidTimers?: import('../systems/fluids/FluidContracts').SavedFluidTimers;
  /** Redstone scheduler time, in the same domain as scheduledTicks[].targetTick. */
  gameTick: number;
  hotbarIndex: number;
  /** Preserved 36-slot inventory (0..8 hotbar + 9..35 backpack) for 100% save compatibility. */
  inventory: InventorySlot[];
  scheduledTicks: ScheduledTickData[];
  /** Persisted dynamic weather state (Phase 3). */
  weather?: WeatherType;
  /** Persisted Copper oxidation & cave growth multiplier (Phase 3/4). */
  oxidationSpeed?: OxidationSpeed;
  /** Persisted legacy anti-sink Snow Boots flag (Phase 4, kept for backward compatibility). */
  wearingSnowBoots?: boolean;
  /** Persisted Axolotl entity list (Phase 4). */
  entities?: SavedAxolotl[];
  /** Persisted Mobile Touch Controls visibility mode (Phase 4). */
  mobileControlsMode?: MobileControlsMode;
  /** Persisted Survival vitals (HP, hunger, saturation, oxygen, fire/freeze). */
  vitals?: SavedPlayerVitals;
  /** Persisted 4-slot armor inventory (`[helmet, chestplate, leggings, boots]`). */
  armor?: InventorySlot[];
  /** Persisted active status effects / buffs. */
  statusEffects?: SavedStatusEffect[];
  /** Persisted dropped 3D item entities. */
  droppedItems?: SavedItemEntity[];
  /** Persisted bed/world respawn location. */
  respawnPos?: RespawnPos;
}
