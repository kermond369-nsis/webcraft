/**
 * Living Entity Lifecycle, Wild Cave-Pool Spawning, Raycasting & Persistence Manager (Phase 4).
 *
 * Manages active 3D `Axolotl` entities in WebCraft:
 * - Enforces a performant active population cap (`maxAxolotls = 16` near the player).
 * - Automatically discovers and populates underground cave water pools (aquifers) and
 *   surface lakes around the player with diverse Axolotl morphs (`leucistic`, `gold`,
 *   `cyan`, `wild`).
 * - Provides exact ray-vs-AABB hit testing (`raycastAxolotl`) so players can pet Axolotls
 *   or scoop them into an `AXOLOTL_BUCKET`.
 * - Handles clean IndexedDB roundtrip serialization (`serialize` / `deserialize`) and
 *   deterministic GPU resource disposal (`dispose`).
 */

import * as THREE from 'three';
import type { AxolotlMorph, SavedAxolotl, Vec3 } from '../core/types';
import { BlockId, isSolid } from '../voxel/BlockRegistry';
import {
  CHUNK_SIZE,
  MAX_Y,
  MIN_Y,
  SEA_LEVEL,
  SUBCHUNK_COUNT,
  SUBCHUNK_SIZE,
  worldToChunkCoord,
} from '../voxel/Chunk';
import {
  Axolotl,
  AXOLOTL_MORPHS,
  type EntityWorldAccess,
} from './Axolotl';

export interface EntityManagerOptions {
  /** Soft population cap for automatic wild spawning around the player (default `16`). */
  maxAxolotls?: number;
  /** Enable automatic wild spawning in cave pools & lakes during `tick()` (default `true`). */
  autoSpawn?: boolean;
  /** Whether spawned Axolotls construct Three.js meshes (default `true` when scene present or unspecified). */
  buildMeshes?: boolean;
}

const DEFAULT_MAX_AXOLOTLS = 16;
const HARD_CAP_BUFFER = 8; // Allows player bucket spawns slightly above wild cap
const WILD_SPAWN_INTERVAL_TICKS = 40; // Check every 2 seconds at 20 TPS
const WILD_SPAWN_MIN_DIST = 10;
const WILD_SPAWN_MAX_DIST = 44;
const WILD_DESPAWN_DIST_SQ = 76 * 76;

/** Weighted morph selection giving all 4 original morphs balanced natural visibility. */
function pickRandomMorph(rng: () => number): AxolotlMorph {
  const r = rng();
  if (r < 0.30) return 'leucistic';
  if (r < 0.55) return 'gold';
  if (r < 0.80) return 'cyan';
  return 'wild';
}

function isValidMorph(m: unknown): m is AxolotlMorph {
  return m === 'leucistic' || m === 'gold' || m === 'cyan' || m === 'wild';
}

/**
 * Coordinates spawning, 20 TPS AI ticking, per-frame visual animation, raycasting,
 * and IndexedDB persistence for all active `Axolotl` entities.
 */
export class EntityManager {
  private readonly scene: THREE.Scene | null;
  private readonly entityGroup: THREE.Group;
  private readonly maxAxolotls: number;
  private readonly autoSpawn: boolean;
  private readonly buildMeshes: boolean;

  private readonly axolotls = new Map<string, Axolotl>();
  /** Tracks which entities were auto-spawned wild (eligible for distant despawning). */
  private readonly wildIds = new Set<string>();

  private nextIdCounter = 1;
  private spawnTickCounter = 0;
  private disposed = false;

  constructor(
    scene: THREE.Scene | null = null,
    options: EntityManagerOptions = {},
  ) {
    this.scene = scene;
    this.maxAxolotls = Math.max(1, options.maxAxolotls ?? DEFAULT_MAX_AXOLOTLS);
    this.autoSpawn = options.autoSpawn ?? true;
    this.buildMeshes = options.buildMeshes ?? true;

    this.entityGroup = new THREE.Group();
    this.entityGroup.name = 'webcraft_entities';
    if (this.scene) {
      this.scene.add(this.entityGroup);
    }
  }

  public getCount(): number {
    return this.axolotls.size;
  }

  public getAll(): Axolotl[] {
    return Array.from(this.axolotls.values());
  }

  public getById(id: string): Axolotl | undefined {
    return this.axolotls.get(id);
  }

  /**
   * Spawns a new `Axolotl` at `pos` with optional `morph`, `yaw`, and `explicitId`.
   * Attaches its procedural 3D `THREE.Group` to the scene automatically.
   */
  public spawnAxolotl(
    pos: Vec3,
    morph?: AxolotlMorph,
    yaw?: number,
    explicitId?: string,
    isWild: boolean = false,
  ): Axolotl {
    const resolvedMorph = isValidMorph(morph) ? morph : pickRandomMorph(Math.random);
    const resolvedYaw =
      yaw !== undefined && Number.isFinite(yaw) ? yaw : Math.random() * Math.PI * 2;

    // Enforce hard cap by evicting the oldest wild Axolotl (or oldest overall) if full
    const hardCap = this.maxAxolotls + HARD_CAP_BUFFER;
    if (this.axolotls.size >= hardCap) {
      const evictId = this.findEvictionCandidate();
      if (evictId) {
        this.removeAxolotl(evictId);
      }
    }

    let id = explicitId;
    if (!id || this.axolotls.has(id)) {
      do {
        id = `ax_${this.nextIdCounter++}`;
      } while (this.axolotls.has(id));
    } else {
      // Keep auto-increment counter ahead of restored numeric suffixes
      const match = /^ax_(\d+)$/.exec(id);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed >= this.nextIdCounter) {
          this.nextIdCounter = parsed + 1;
        }
      }
    }

    const axolotl = new Axolotl({
      id,
      pos: [pos[0], pos[1], pos[2]],
      morph: resolvedMorph,
      yaw: resolvedYaw,
      buildMesh: this.buildMeshes,
    });

    this.axolotls.set(id, axolotl);
    if (isWild) {
      this.wildIds.add(id);
    }
    this.entityGroup.add(axolotl.mesh);
    return axolotl;
  }

  /** Removes and disposes an Axolotl by `id`. Returns `true` if found and removed. */
  public removeAxolotl(id: string): boolean {
    const axolotl = this.axolotls.get(id);
    if (!axolotl) return false;
    this.axolotls.delete(id);
    this.wildIds.delete(id);
    this.entityGroup.remove(axolotl.mesh);
    axolotl.dispose();
    return true;
  }

  // =========================================================================
  // 20 TPS Simulation Tick & Wild Cave-Pool Spawning
  // =========================================================================

  /**
   * Advances all active Axolotls' AI & physics by `dtTick` seconds (typically `0.05s` at 20 TPS),
   * recycles far-away wild Axolotls, and organically spawns wild Axolotls inside loaded
   * underground cave pools & surface lakes around `playerPos`.
   */
  public tick(
    dtTick: number,
    playerPos: Vec3,
    world: EntityWorldAccess,
    rng: () => number = Math.random,
  ): void {
    if (this.disposed) return;

    const px = playerPos[0];
    const pz = playerPos[2];
    const toDespawn: string[] = [];

    for (const [id, ax] of this.axolotls) {
      ax.tick(dtTick, world, rng);

      // Recycle very distant wild Axolotls so fresh pools ahead of the player populate naturally
      if (this.wildIds.has(id)) {
        const dx = ax.x - px;
        const dz = ax.z - pz;
        if (dx * dx + dz * dz > WILD_DESPAWN_DIST_SQ) {
          toDespawn.push(id);
        }
      }
    }

    for (let i = 0; i < toDespawn.length; i++) {
      this.removeAxolotl(toDespawn[i]);
    }

    // Periodic wild spawning in cave aquifers and lakes
    if (this.autoSpawn && this.axolotls.size < this.maxAxolotls) {
      this.spawnTickCounter++;
      const interval = this.axolotls.size < 4 ? 15 : WILD_SPAWN_INTERVAL_TICKS;
      if (this.spawnTickCounter >= interval) {
        this.spawnTickCounter = 0;
        this.trySpawnWildAxolotls(playerPos, world, rng);
      }
    }
  }

  /**
   * Probes loaded chunks within `10..44` blocks of `playerPos` for genuine water pools
   * (prioritizing underground cave aquifers `y <= 0` and also accepting surface lakes)
   * and spawns 1–2 wild Axolotls respecting `maxAxolotls`.
   */
  private trySpawnWildAxolotls(
    playerPos: Vec3,
    world: EntityWorldAccess,
    rng: () => number,
  ): void {
    const px = playerPos[0];
    const pz = playerPos[2];
    const pcx = worldToChunkCoord(Math.floor(px));
    const pcz = worldToChunkCoord(Math.floor(pz));

    // Try up to 14 random candidate columns around the player
    for (let attempt = 0; attempt < 14; attempt++) {
      if (this.axolotls.size >= this.maxAxolotls) return;

      const angle = rng() * Math.PI * 2;
      const dist =
        WILD_SPAWN_MIN_DIST + rng() * (WILD_SPAWN_MAX_DIST - WILD_SPAWN_MIN_DIST);
      const wx = Math.floor(px + Math.cos(angle) * dist);
      const wz = Math.floor(pz + Math.sin(angle) * dist);
      const cx = worldToChunkCoord(wx);
      const cz = worldToChunkCoord(wz);

      // Keep spawn search strictly within loaded chunks near the player
      if (Math.abs(cx - pcx) > 3 || Math.abs(cz - pcz) > 3) continue;
      if (world.isChunkLoaded && !world.isChunkLoaded(cx, cz)) continue;

      const candidateY = this.findWaterPoolYInColumn(wx, wz, world, rng);
      if (candidateY === null) continue;

      // Avoid crowding an existing Axolotl within 6 blocks
      if (this.hasAxolotlNear(wx + 0.5, candidateY + 0.3, wz + 0.5, 6.0)) continue;

      // Spawn 1 (or occasionally a pair of 2) Axolotls of varied morphs
      const groupSize = Math.min(
        this.maxAxolotls - this.axolotls.size,
        rng() < 0.35 ? 2 : 1,
      );
      for (let g = 0; g < groupSize; g++) {
        const ox = g === 0 ? 0.5 : 0.25 + rng() * 0.5;
        const oz = g === 0 ? 0.5 : 0.25 + rng() * 0.5;
        const morph = pickRandomMorph(rng);
        const ax = this.spawnAxolotl(
          [wx + ox, candidateY + 0.15, wz + oz],
          morph,
          rng() * Math.PI * 2,
          undefined,
          true,
        );
        ax.inWater = true;
      }
      return;
    }
  }

  /**
   * Scans a world `(wx, wz)` column for a valid spawnable water pool (at least 2 connected
   * water voxels with non-solid headroom), giving preference to underground cave aquifers (`y <= 0`).
   */
  private findWaterPoolYInColumn(
    wx: number,
    wz: number,
    world: EntityWorldAccess,
    rng: () => number,
  ): number | null {
    const caveCandidates: number[] = [];
    const surfaceCandidates: number[] = [];

    // Fast chunk SubChunk scan when `getChunk` is available
    const chunk = world.getChunk
      ? world.getChunk(worldToChunkCoord(wx), worldToChunkCoord(wz))
      : undefined;

    if (chunk) {
      const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) & 15;
      const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) & 15;
      for (let sy = 0; sy < SUBCHUNK_COUNT; sy++) {
        const sub = chunk.subChunks[sy];
        if (!sub || sub.nonEmptyCount === 0) continue;
        const baseY = MIN_Y + sy * SUBCHUNK_SIZE;
        if (baseY > SEA_LEVEL + 4) continue;

        for (let ly = 0; ly < SUBCHUNK_SIZE; ly++) {
          const wy = baseY + ly;
          if (wy <= MIN_Y + 2 || wy > SEA_LEVEL + 2) continue;
          const idx = (ly << 8) | (lz << 4) | lx;
          if (sub.blocks[idx] !== BlockId.WATER) continue;

          if (this.isValidPoolVoxel(wx, wy, wz, world)) {
            if (wy <= 0) {
              caveCandidates.push(wy);
            } else {
              surfaceCandidates.push(wy);
            }
          }
        }
      }
    } else {
      // Fallback scan for mock worlds without `getChunk`
      for (let wy = MIN_Y + 4; wy <= SEA_LEVEL; wy += 2) {
        if (world.getBlock(wx, wy, wz) === BlockId.WATER && this.isValidPoolVoxel(wx, wy, wz, world)) {
          if (wy <= 0) {
            caveCandidates.push(wy);
          } else {
            surfaceCandidates.push(wy);
          }
        }
      }
    }

    // Strongly prefer underground cave pools (75% preference when both exist)
    if (caveCandidates.length > 0 && (surfaceCandidates.length === 0 || rng() < 0.75)) {
      return caveCandidates[Math.floor(rng() * caveCandidates.length)];
    }
    if (surfaceCandidates.length > 0) {
      return surfaceCandidates[Math.floor(rng() * surfaceCandidates.length)];
    }
    return null;
  }

  private isValidPoolVoxel(
    wx: number,
    wy: number,
    wz: number,
    world: EntityWorldAccess,
  ): boolean {
    if (wy + 1 > MAX_Y) return false;
    const above = world.getBlock(wx, wy + 1, wz);
    if (isSolid(above)) return false;

    // Require at least 1 adjacent water block so Axolotls only spawn in real pools
    return (
      world.getBlock(wx + 1, wy, wz) === BlockId.WATER ||
      world.getBlock(wx - 1, wy, wz) === BlockId.WATER ||
      world.getBlock(wx, wy, wz + 1) === BlockId.WATER ||
      world.getBlock(wx, wy, wz - 1) === BlockId.WATER ||
      world.getBlock(wx, wy - 1, wz) === BlockId.WATER
    );
  }

  private hasAxolotlNear(x: number, y: number, z: number, radius: number): boolean {
    const rSq = radius * radius;
    for (const ax of this.axolotls.values()) {
      const dx = ax.x - x;
      const dy = ax.y - y;
      const dz = ax.z - z;
      if (dx * dx + dy * dy + dz * dz < rSq) {
        return true;
      }
    }
    return false;
  }

  private findEvictionCandidate(): string | null {
    // Prefer evicting the oldest wild Axolotl before touching player-placed Axolotls
    for (const id of this.wildIds) {
      if (this.axolotls.has(id)) return id;
    }
    const first = this.axolotls.keys().next();
    return first.done ? null : first.value;
  }

  // =========================================================================
  // Render-Rate Visual Updates & Raycasting
  // =========================================================================

  /** Smoothly updates all Axolotls' interpolated positions, animations, and cave lighting. */
  public updateVisuals(
    dt: number,
    elapsedSec: number,
    world?: EntityWorldAccess,
  ): void {
    if (this.disposed) return;
    for (const ax of this.axolotls.values()) {
      ax.updateVisuals(dt, elapsedSec, world);
    }
  }

  /**
   * Raycasts against all active Axolotls from `origin` along `dir` up to `maxDist` blocks
   * (default `5`), returning the closest intersected `Axolotl` or `null`.
   * Used for petting Axolotls or scooping them into an `AXOLOTL_BUCKET`.
   */
  public raycastAxolotl(
    origin: Vec3,
    dir: Vec3,
    maxDist: number = 5,
  ): Axolotl | null {
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (len < 1e-6) return null;
    const dx = dir[0] / len;
    const dy = dir[1] / len;
    const dz = dir[2] / len;

    const invDx = Math.abs(dx) > 1e-8 ? 1 / dx : Infinity;
    const invDy = Math.abs(dy) > 1e-8 ? 1 / dy : Infinity;
    const invDz = Math.abs(dz) > 1e-8 ? 1 / dz : Infinity;

    let closest: Axolotl | null = null;
    let closestT = maxDist;

    // Generous clickable bounding extents around each Axolotl's sculpted body
    const halfXZ = 0.44;
    const minOffY = -0.05;
    const maxOffY = 0.52;

    for (const ax of this.axolotls.values()) {
      const minX = ax.x - halfXZ;
      const maxX = ax.x + halfXZ;
      const minY = ax.y + minOffY;
      const maxY = ax.y + maxOffY;
      const minZ = ax.z - halfXZ;
      const maxZ = ax.z + halfXZ;

      const t1 = (minX - origin[0]) * invDx;
      const t2 = (maxX - origin[0]) * invDx;
      const t3 = (minY - origin[1]) * invDy;
      const t4 = (maxY - origin[1]) * invDy;
      const t5 = (minZ - origin[2]) * invDz;
      const t6 = (maxZ - origin[2]) * invDz;

      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));

      if (tmax < 0 || tmin > tmax) continue;
      const hitT = tmin >= 0 ? tmin : tmax;
      if (hitT >= 0 && hitT <= closestT) {
        closestT = hitT;
        closest = ax;
      }
    }

    return closest;
  }

  // =========================================================================
  // Persistence & Cleanup
  // =========================================================================

  /** Serializes all active Axolotls for IndexedDB `WorldSaveMeta.entities`. */
  public serialize(): SavedAxolotl[] {
    const out: SavedAxolotl[] = [];
    for (const ax of this.axolotls.values()) {
      out.push(ax.toSaved());
    }
    return out;
  }

  /** Replaces active Axolotls with persisted `SavedAxolotl` records cleanly. */
  public deserialize(saved: readonly SavedAxolotl[]): void {
    this.clear();
    if (!Array.isArray(saved)) return;

    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i];
      if (!entry || !Array.isArray(entry.pos) || entry.pos.length < 3) continue;
      const px = Number(entry.pos[0]);
      const py = Number(entry.pos[1]);
      const pz = Number(entry.pos[2]);
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;

      const morph: AxolotlMorph = isValidMorph(entry.morph)
        ? entry.morph
        : AXOLOTL_MORPHS[i % AXOLOTL_MORPHS.length];
      const yaw = Number.isFinite(entry.yaw) ? entry.yaw : 0;

      const ax = this.spawnAxolotl(
        [px, py, pz],
        morph,
        yaw,
        typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : undefined,
        false,
      );
      ax.inWater = entry.inWater === true;
    }
  }

  /** Removes and disposes all active Axolotls while keeping the manager usable. */
  public clear(): void {
    for (const ax of this.axolotls.values()) {
      this.entityGroup.remove(ax.mesh);
      ax.dispose();
    }
    this.axolotls.clear();
    this.wildIds.clear();
    this.spawnTickCounter = 0;
  }

  /** Permanently disposes all Axolotls and removes the entity group from the scene. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    if (this.scene) {
      this.scene.remove(this.entityGroup);
    }
  }
}
