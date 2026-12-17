import type {
  CameraMode,
  GameMode,
  OxidationSpeed,
  RedstoneSimState,
  RenderStats,
  TargetBlockInfo,
  Vec3,
  WeatherState,
} from '../core/types';
import { BlockId, getBlockDef, isCandleBlock } from '../voxel/BlockRegistry';
import { worldToChunkCoord } from '../voxel/Chunk';

export interface DebugRedstoneCallbacks {
  onTogglePause?: () => void;
  onStepTick?: () => void;
  onSpeedChange?: (speed: 1 | 2 | 4) => void;
}

export interface DebugCopperCallbacks {
  onToggleWeather?: () => void;
  onTriggerLightning?: () => void;
  onOxidationSpeedChange?: (speed: OxidationSpeed) => void;
}

export interface DebugSnapshot {
  frameTimeMs: number;
  renderStats: RenderStats;
  loadedChunks: number;
  loadedSubChunks: number;
  playerPos: Vec3;
  playerYaw: number;
  playerPitch: number;
  gameMode: GameMode;
  worldTick: number;
  redstoneTick: number;
  worldTime?: number;
  cameraMode?: CameraMode;
  isFlying?: boolean;
  isSneaking?: boolean;
  grounded?: boolean;
  inWater?: boolean;
  inPowderSnow?: boolean;
  onCaveVine?: boolean;
  wearingSnowBoots?: boolean;
  /** Freezing progression in 0..1 when inside Powder Snow. */
  freezeProgress?: number;
  /** Survival health (0..maxHealth). */
  health?: number;
  /** Survival max health (default 20). */
  maxHealth?: number;
  /** Survival food level (0..20). */
  food?: number;
  /** Underwater air ticks (0..300). */
  air?: number;
  /** Equipped total armor defense points (0..20). */
  armor?: number;
  /** Number of currently active status effects / buffs. */
  activeEffectsCount?: number;
  /** Active Axolotl entity count in the world. */
  entityCount?: number;
  /** Active dropped 3D ItemEntity count in the world. */
  itemEntityCount?: number;
  /** Active projectile / primed TNT / falling stalactite count in the world. */
  projectileCount?: number;
  targetBlock: TargetBlockInfo | null;
  redstoneSim?: RedstoneSimState;
  weatherState?: WeatherState;
  oxidationSpeed?: OxidationSpeed;
}

const FRAME_WINDOW_SIZE = 120;
const DOM_UPDATE_INTERVAL_MS = 100;
const STAGE_FALLBACK_NAMES = ['未氧化', '斑驳', '锈蚀', '氧化'] as const;
const DRIPSTONE_THICKNESS_NAMES = ['尖端', '锥体', '中段', '基座', '尖端合拢'] as const;

function formatFallbackCaveDetail(blockId: number, meta: number): string | undefined {
  if (isCandleBlock(blockId)) {
    const def = getBlockDef(blockId);
    const count = (meta & 0x03) + 1;
    const lit = (meta & 0x04) !== 0;
    return `${def.displayName} ×${count} · ${lit ? '已点燃' : '未点燃'}`;
  }
  if (blockId === BlockId.CAVE_VINES) {
    return (meta & 0x01) !== 0 ? '洞穴藤蔓 · 结发光浆果' : '洞穴藤蔓';
  }
  if (blockId === BlockId.POINTED_DRIPSTONE) {
    const dirLabel = (meta & 0x01) === 0 ? '钟乳石' : '石笋';
    const segLabel = DRIPSTONE_THICKNESS_NAMES[(meta >> 1) & 0x07] ?? '尖端';
    return `${dirLabel} (${segLabel})`;
  }
  if (blockId === BlockId.POWDER_SNOW) {
    return '粉雪';
  }
  if (blockId === BlockId.BUDDING_AMETHYST) {
    return '紫水晶母岩';
  }
  return undefined;
}

function formatCardinalDirection(yaw: number): string {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (Math.abs(fx) >= Math.abs(fz)) {
    return fx >= 0 ? '东 (+X)' : '西 (-X)';
  }
  return fz >= 0 ? '南 (+Z)' : '北 (-Z)';
}

function formatFaceNormal(normal: Vec3): string {
  const [nx, ny, nz] = normal;
  if (ny > 0) return '顶 (+Y)';
  if (ny < 0) return '底 (-Y)';
  if (nx > 0) return '东 (+X)';
  if (nx < 0) return '西 (-X)';
  if (nz > 0) return '南 (+Z)';
  if (nz < 0) return '北 (-Z)';
  return '内部';
}

function formatHexByte(value: number): string {
  return `0x${(value & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

/**
 * F3 Performance, World, Redstone & Copper/Weather Telemetry Overlay:
 * - Corner toggle button + F3 keyboard toggle
 * - Smoothed FPS + accurate 1% Low FPS (rolling 120-frame ring buffer)
 * - Render Backend (WebGPU / WebGL2), Loaded Chunks & SubChunks, Draw Calls, Triangles
 * - Player XYZ & Chunk (cx, cz), Game Mode, World Tick
 * - Target Block inspector: name [id], hex meta, sky/block light, Strong/Weak/Signal Redstone power,
 *   and Phase 3 Copper oxidation stage & waxing readout
 * - Persistent clickable Redstone Sim controls (P / . / 1x 2x 4x)
 * - Persistent clickable Weather & Copper Oxidation controls (切换雷暴 / ⚡ 召唤雷击 / 1x 10x 60x 300x)
 */
export class DebugOverlay {
  private readonly root: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly container: HTMLDivElement;
  private readonly leftCard: HTMLDivElement;
  private readonly rightColumn: HTMLDivElement;
  private readonly targetCard: HTMLDivElement;

  // Persistent Redstone control card
  private readonly redstoneCard: HTMLDivElement;
  private readonly redstoneSummaryEl: HTMLDivElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly stepBtn: HTMLButtonElement;
  private readonly speedBtns: Map<1 | 2 | 4, HTMLButtonElement> = new Map();

  // Persistent Weather & Copper Oxidation control card
  private readonly copperCard: HTMLDivElement;
  private readonly copperSummaryEl: HTMLDivElement;
  private readonly weatherToggleBtn: HTMLButtonElement;
  private readonly lightningBtn: HTMLButtonElement;
  private readonly oxidationSpeedBtns: Map<OxidationSpeed, HTMLButtonElement> = new Map();

  private redstoneCallbacks: DebugRedstoneCallbacks;
  private copperCallbacks: DebugCopperCallbacks;
  private visible = false;

  // Rolling frame-time ring buffer (zero per-frame heap allocation)
  private readonly frameTimes = new Float32Array(FRAME_WINDOW_SIZE);
  private readonly sortedScratch = new Float32Array(FRAME_WINDOW_SIZE);
  private frameCursor = 0;
  private frameCount = 0;
  private smoothedFrameMs = 16.67;
  private lastDomUpdateMs = 0;

  constructor(
    root: HTMLElement,
    initiallyVisible = false,
    redstoneCallbacks: DebugRedstoneCallbacks = {},
    copperCallbacks: DebugCopperCallbacks = {},
  ) {
    this.root = root;
    this.redstoneCallbacks = redstoneCallbacks;
    this.copperCallbacks = copperCallbacks;

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'wc-debug-toggle';
    this.toggleBtn.textContent = 'F3 调试';
    this.toggleBtn.title = '切换调试信息面板 (F3)';
    this.toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggle();
    });

    this.container = document.createElement('div');
    this.container.className = 'wc-debug-container hidden';

    this.leftCard = document.createElement('div');
    this.leftCard.className = 'wc-debug-card';

    this.rightColumn = document.createElement('div');
    this.rightColumn.className = 'wc-debug-col';

    this.targetCard = document.createElement('div');
    this.targetCard.className = 'wc-debug-card';

    // Persistent Redstone simulation control card
    this.redstoneCard = document.createElement('div');
    this.redstoneCard.className = 'wc-debug-card wc-debug-interactive';

    const rsTitle = document.createElement('div');
    rsTitle.className = 'wc-debug-title';
    rsTitle.innerHTML = `<span>红石模拟控制</span><span class="wc-debug-key">P / .</span>`;

    this.redstoneSummaryEl = document.createElement('div');

    const ctrlRow = document.createElement('div');
    ctrlRow.className = 'wc-debug-controls';

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'wc-debug-btn';
    this.pauseBtn.textContent = 'P 暂停';
    this.pauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.redstoneCallbacks.onTogglePause?.();
    });

    this.stepBtn = document.createElement('button');
    this.stepBtn.type = 'button';
    this.stepBtn.className = 'wc-debug-btn';
    this.stepBtn.textContent = '. 单步1刻';
    this.stepBtn.title = '暂停时单步推进 1 红石刻 (2 游戏刻)';
    this.stepBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.redstoneCallbacks.onStepTick?.();
    });

    const speedGroup = document.createElement('div');
    speedGroup.className = 'wc-debug-speed-group';
    for (const speed of [1, 2, 4] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = speed === 1 ? 'wc-debug-btn active' : 'wc-debug-btn';
      btn.textContent = `${speed}x`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.redstoneCallbacks.onSpeedChange?.(speed);
      });
      this.speedBtns.set(speed, btn);
      speedGroup.appendChild(btn);
    }

    ctrlRow.append(this.pauseBtn, this.stepBtn, speedGroup);
    this.redstoneCard.append(rsTitle, this.redstoneSummaryEl, ctrlRow);

    // Persistent Weather & Copper Oxidation control card
    this.copperCard = document.createElement('div');
    this.copperCard.className = 'wc-debug-card wc-debug-interactive';

    const cuTitle = document.createElement('div');
    cuTitle.className = 'wc-debug-title';
    cuTitle.innerHTML = `<span>天气与铜氧化控制</span><span class="wc-debug-key">L 雷击</span>`;

    this.copperSummaryEl = document.createElement('div');

    const weatherRow = document.createElement('div');
    weatherRow.className = 'wc-debug-controls';

    this.weatherToggleBtn = document.createElement('button');
    this.weatherToggleBtn.type = 'button';
    this.weatherToggleBtn.className = 'wc-debug-btn';
    this.weatherToggleBtn.textContent = '切换雷暴';
    this.weatherToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.copperCallbacks.onToggleWeather?.();
    });

    this.lightningBtn = document.createElement('button');
    this.lightningBtn.type = 'button';
    this.lightningBtn.className = 'wc-debug-btn wc-debug-btn-lightning';
    this.lightningBtn.textContent = '⚡ 召唤雷击';
    this.lightningBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.copperCallbacks.onTriggerLightning?.();
    });

    weatherRow.append(this.weatherToggleBtn, this.lightningBtn);

    const oxRow = document.createElement('div');
    oxRow.className = 'wc-debug-controls';
    oxRow.style.marginTop = '5px';
    oxRow.style.paddingTop = '5px';
    const oxLabel = document.createElement('span');
    oxLabel.className = 'wc-debug-key';
    oxLabel.textContent = '氧化';

    const oxGroup = document.createElement('div');
    oxGroup.className = 'wc-debug-speed-group';
    for (const speed of [1, 10, 60, 300] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = speed === 1 ? 'wc-debug-btn active' : 'wc-debug-btn';
      btn.textContent = `${speed}x`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.copperCallbacks.onOxidationSpeedChange?.(speed);
      });
      this.oxidationSpeedBtns.set(speed, btn);
      oxGroup.appendChild(btn);
    }
    oxRow.append(oxLabel, oxGroup);

    this.copperCard.append(cuTitle, this.copperSummaryEl, weatherRow, oxRow);

    this.rightColumn.append(this.targetCard, this.redstoneCard, this.copperCard);
    this.container.append(this.leftCard, this.rightColumn);
    this.root.append(this.toggleBtn, this.container);

    this.setVisible(initiallyVisible);
  }

  public setRedstoneControlCallbacks(callbacks: DebugRedstoneCallbacks): void {
    this.redstoneCallbacks = callbacks;
  }

  public setCopperControlCallbacks(callbacks: DebugCopperCallbacks): void {
    this.copperCallbacks = callbacks;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.container.classList.toggle('hidden', !visible);
    this.toggleBtn.classList.toggle('active', visible);
    if (visible) {
      this.lastDomUpdateMs = 0; // Force immediate refresh on open
    }
  }

  public toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  /** Records a raw frame delta in milliseconds for FPS & 1% low calculations. */
  public recordFrame(frameTimeMs: number): void {
    const clamped = Math.max(0.1, Math.min(500, frameTimeMs));
    this.frameTimes[this.frameCursor] = clamped;
    this.frameCursor = (this.frameCursor + 1) % FRAME_WINDOW_SIZE;
    if (this.frameCount < FRAME_WINDOW_SIZE) {
      this.frameCount++;
    }
    this.smoothedFrameMs += (clamped - this.smoothedFrameMs) * 0.12;
  }

  public getMetrics(): { fps: number; onePercentLowFps: number; frameTimeMs: number } {
    const avgMs = Math.max(0.1, this.smoothedFrameMs);
    const fps = 1000 / avgMs;

    if (this.frameCount === 0) {
      return { fps, onePercentLowFps: fps, frameTimeMs: avgMs };
    }

    const n = this.frameCount;
    for (let i = 0; i < n; i++) {
      this.sortedScratch[i] = this.frameTimes[i];
    }
    const view = this.sortedScratch.subarray(0, n);
    view.sort();

    const worstCount = Math.max(1, Math.ceil(n * 0.01));
    let worstSum = 0;
    for (let i = n - worstCount; i < n; i++) {
      worstSum += view[i];
    }
    const onePercentLowMs = Math.max(0.1, worstSum / worstCount);
    const onePercentLowFps = 1000 / onePercentLowMs;

    return { fps, onePercentLowFps, frameTimeMs: avgMs };
  }

  /**
   * Feeds latest frame/world snapshot; always tracks frame timings,
   * and updates DOM at ~10 Hz while visible.
   */
  public update(snapshot: DebugSnapshot, nowMs = performance.now()): void {
    this.recordFrame(snapshot.frameTimeMs);

    if (!this.visible) return;
    if (nowMs - this.lastDomUpdateMs < DOM_UPDATE_INTERVAL_MS) return;
    this.lastDomUpdateMs = nowMs;

    const { fps, onePercentLowFps, frameTimeMs } = this.getMetrics();
    const [px, py, pz] = snapshot.playerPos;
    const cx = worldToChunkCoord(Math.floor(px));
    const cz = worldToChunkCoord(Math.floor(pz));
    const yawDeg = ((snapshot.playerYaw * 180) / Math.PI).toFixed(1);
    const pitchDeg = ((snapshot.playerPitch * 180) / Math.PI).toFixed(1);
    const modeLabel = snapshot.gameMode === 'creative' ? '创造 (Creative)' : '生存 (Survival)';

    const stateTags: string[] = [];
    if (snapshot.isFlying) stateTags.push('飞行');
    if (snapshot.isSneaking) stateTags.push('潜行');
    if (snapshot.inWater) stateTags.push('水中');
    if (snapshot.onCaveVine) stateTags.push('攀藤');
    if (snapshot.inPowderSnow) stateTags.push('粉雪');
    if (snapshot.wearingSnowBoots) stateTags.push('雪靴');
    if (snapshot.grounded) stateTags.push('着地');
    const stateStr = stateTags.length > 0 ? stateTags.join(' · ') : '滞空';

    const freezeVal = Math.max(0, Math.min(1, snapshot.freezeProgress ?? 0));
    const freezeRow =
      freezeVal > 0
        ? `<div class="wc-debug-row"><span class="wc-debug-key">Freeze</span><span class="wc-debug-val frost">${Math.round(freezeVal * 100)}%</span></div>`
        : '';

    const entityCount = snapshot.entityCount ?? 0;
    const entityExtras: string[] = [];
    if (snapshot.itemEntityCount !== undefined) {
      entityExtras.push(`掉落物 ${snapshot.itemEntityCount}`);
    }
    if (snapshot.projectileCount !== undefined) {
      entityExtras.push(`投射物 ${snapshot.projectileCount}`);
    }
    const entitiesVal =
      entityExtras.length > 0
        ? `美西螈 ${entityCount} · ${entityExtras.join(' · ')}`
        : `${entityCount}`;
    const entitiesKey = entityExtras.length > 0 ? 'Entities' : 'Entities (美西螈)';

    const cameraLabels: Record<CameraMode, string> = {
      first: '第一人称 (F5)',
      third_back: '第三人称背后 (F5)',
      third_front: '第三人称正面 (F5)',
    };
    const cameraRow =
      snapshot.cameraMode !== undefined
        ? `<div class="wc-debug-row"><span class="wc-debug-key">相机视角</span><span class="wc-debug-val">${cameraLabels[snapshot.cameraMode]}</span></div>`
        : '';

    const hasSurvivalTelemetry =
      snapshot.health !== undefined ||
      snapshot.food !== undefined ||
      snapshot.air !== undefined ||
      snapshot.armor !== undefined ||
      snapshot.activeEffectsCount !== undefined;

    let survivalRows = '';
    if (hasSurvivalTelemetry) {
      const parts: string[] = ['<div class="wc-debug-divider"></div>'];
      if (snapshot.health !== undefined || snapshot.armor !== undefined) {
        const hp = snapshot.health ?? 20;
        const maxHp = Math.max(1, snapshot.maxHealth ?? 20);
        const hpClass = hp <= 4 ? 'danger' : hp <= 10 ? 'warn' : 'good';
        const armorNote =
          snapshot.armor !== undefined ? ` · 护甲 ${Math.round(snapshot.armor)}` : '';
        parts.push(
          `<div class="wc-debug-row"><span class="wc-debug-key">生命 / 护甲</span><span class="wc-debug-val ${hpClass}">${hp.toFixed(1)}/${maxHp.toFixed(0)} HP${armorNote}</span></div>`,
        );
      }
      if (snapshot.food !== undefined || snapshot.air !== undefined) {
        const foodStr = snapshot.food !== undefined ? `${Math.round(snapshot.food)}/20` : '—';
        const airVal = snapshot.air ?? 300;
        const airPct = Math.round(Math.max(0, Math.min(1, airVal / 300)) * 100);
        const airStr = snapshot.air !== undefined ? ` · 氧气 ${airPct}%` : '';
        const vitalClass =
          (snapshot.food !== undefined && snapshot.food <= 6) ||
          (snapshot.air !== undefined && snapshot.air < 90)
            ? 'warn'
            : '';
        parts.push(
          `<div class="wc-debug-row"><span class="wc-debug-key">饱食 / 氧气</span><span class="wc-debug-val ${vitalClass}">${foodStr}${airStr}</span></div>`,
        );
      }
      if (snapshot.activeEffectsCount !== undefined) {
        const effClass = snapshot.activeEffectsCount > 0 ? 'accent' : '';
        parts.push(
          `<div class="wc-debug-row"><span class="wc-debug-key">状态效果</span><span class="wc-debug-val ${effClass}">${snapshot.activeEffectsCount} 个激活</span></div>`,
        );
      }
      survivalRows = parts.join('');
    }

    const backendClass = snapshot.renderStats.backend === 'WebGPU' ? 'good' : 'warn';

    this.leftCard.innerHTML = `
      <div class="wc-debug-title">
        <span>WebCraft 引擎遥测</span>
        <span class="wc-debug-val ${backendClass}">${snapshot.renderStats.backend}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">FPS / 1% Low</span>
        <span class="wc-debug-val accent">${fps.toFixed(0)} / ${onePercentLowFps.toFixed(0)}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">帧耗时</span>
        <span class="wc-debug-val">${frameTimeMs.toFixed(2)} ms</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">渲染后端</span>
        <span class="wc-debug-val ${backendClass}">${snapshot.renderStats.backend}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">区块 / 子区块</span>
        <span class="wc-debug-val">${snapshot.loadedChunks} / ${snapshot.loadedSubChunks}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">Draw Calls</span>
        <span class="wc-debug-val">${snapshot.renderStats.drawCalls.toLocaleString()}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">Triangles</span>
        <span class="wc-debug-val">${snapshot.renderStats.triangles.toLocaleString()}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">${entitiesKey}</span>
        <span class="wc-debug-val accent">${entitiesVal}</span>
      </div>
      <div class="wc-debug-divider"></div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">玩家 XYZ</span>
        <span class="wc-debug-val">${px.toFixed(2)}, ${py.toFixed(2)}, ${pz.toFixed(2)}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">所在区块</span>
        <span class="wc-debug-val">(${cx}, ${cz})</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">朝向 / 姿态</span>
        <span class="wc-debug-val">${formatCardinalDirection(snapshot.playerYaw)} (${yawDeg}°, ${pitchDeg}°)</span>
      </div>
      ${cameraRow}
      <div class="wc-debug-row">
        <span class="wc-debug-key">物理状态</span>
        <span class="wc-debug-val">${stateStr}</span>
      </div>
      ${freezeRow}
      <div class="wc-debug-row">
        <span class="wc-debug-key">游戏模式</span>
        <span class="wc-debug-val accent">${modeLabel}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">世界刻 / 红石刻</span>
        <span class="wc-debug-val">${snapshot.worldTick} / ${snapshot.redstoneTick}</span>
      </div>
      ${survivalRows}
    `;

    // Target Block Inspector with Redstone + Copper + Phase 4 Caves inspection
    const target = snapshot.targetBlock;
    if (target) {
      const def = getBlockDef(target.blockId);
      const signalClass = target.signal > 0 ? 'accent' : '';
      const copperStage = target.copperStage ?? def.oxidationStage;
      const copperWaxed = target.copperWaxed ?? def.waxed ?? false;
      const copperRow =
        copperStage !== undefined
          ? `<div class="wc-debug-row"><span class="wc-debug-key">铜状态</span><span class="wc-debug-val ${copperWaxed ? 'warn' : 'good'}">${target.copperStageName ?? STAGE_FALLBACK_NAMES[copperStage] ?? '铜'} (阶段 ${copperStage}/3) · ${copperWaxed ? '已涂蜡' : '未涂蜡'}</span></div>`
          : '';
      const resolvedCaveDetail =
        target.caveDetail ?? formatFallbackCaveDetail(target.blockId, target.meta);
      const caveRow = resolvedCaveDetail
        ? `<div class="wc-debug-row"><span class="wc-debug-key">洞穴状态</span><span class="wc-debug-val cave">${resolvedCaveDetail}</span></div>`
        : '';
      const hintRow = target.interactionHint
        ? `<div class="wc-debug-row"><span class="wc-debug-key">交互</span><span class="wc-debug-val accent">${target.interactionHint}</span></div>`
        : '';

      this.targetCard.innerHTML = `
        <div class="wc-debug-title">
          <span>目标方块检查器</span>
          <span class="wc-debug-val accent">#${target.blockId}</span>
        </div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">方块</span>
          <span class="wc-debug-val">${def.displayName} (${def.name} [${target.blockId}])</span>
        </div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">坐标 / 面</span>
          <span class="wc-debug-val">${target.x}, ${target.y}, ${target.z} · ${formatFaceNormal(target.faceNormal)}</span>
        </div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">光照 (Sky / Block)</span>
          <span class="wc-debug-val accent">${target.skyLight} / ${target.blockLight}</span>
        </div>
        <div class="wc-debug-divider"></div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">红石充能</span>
          <span class="wc-debug-val ${signalClass}">Strong: ${target.strongPower} | Weak: ${target.weakPower} | Signal: ${target.signal}</span>
        </div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">Meta</span>
          <span class="wc-debug-val">${formatHexByte(target.meta)} (${target.meta})</span>
        </div>
        ${copperRow}
        ${caveRow}
        ${hintRow}
      `;
    } else {
      this.targetCard.innerHTML = `
        <div class="wc-debug-title">
          <span>目标方块检查器</span>
          <span class="wc-debug-val">—</span>
        </div>
        <div class="wc-debug-row">
          <span class="wc-debug-key">状态</span>
          <span class="wc-debug-val">未瞄准方块 (视距 6.0)</span>
        </div>
      `;
    }

    // Redstone Simulation telemetry & button states
    const sim: RedstoneSimState = snapshot.redstoneSim ?? {
      paused: false,
      speed: 1,
      scheduledTicks: 0,
      activeHoppers: 0,
    };
    const simStatusLabel = sim.paused ? `Paused (${sim.speed}x)` : `Running (${sim.speed}x)`;
    const simStatusClass = sim.paused ? 'warn' : 'good';

    this.redstoneSummaryEl.innerHTML = `
      <div class="wc-debug-row">
        <span class="wc-debug-key">Redstone Sim</span>
        <span class="wc-debug-val ${simStatusClass}">${simStatusLabel}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">Ticks queued</span>
        <span class="wc-debug-val accent">${sim.scheduledTicks}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">Active Hoppers</span>
        <span class="wc-debug-val">${sim.activeHoppers}</span>
      </div>
    `;

    this.pauseBtn.textContent = sim.paused ? 'P 继续' : 'P 暂停';
    this.pauseBtn.classList.toggle('active', sim.paused);
    this.stepBtn.disabled = !sim.paused;

    for (const [speed, btn] of this.speedBtns) {
      btn.classList.toggle('active', sim.speed === speed);
    }

    // Weather & Copper Oxidation telemetry & button states
    const weather = snapshot.weatherState?.weather ?? 'clear';
    const isStorm = weather === 'thunderstorm';
    const oxSpeed: OxidationSpeed = snapshot.oxidationSpeed ?? 1;

    this.copperSummaryEl.innerHTML = `
      <div class="wc-debug-row">
        <span class="wc-debug-key">天气</span>
        <span class="wc-debug-val ${isStorm ? 'warn' : 'good'}">${isStorm ? '雷暴 (Thunderstorm)' : '晴朗 (Clear)'}</span>
      </div>
      <div class="wc-debug-row">
        <span class="wc-debug-key">氧化倍速</span>
        <span class="wc-debug-val accent">${oxSpeed}x</span>
      </div>
    `;

    this.weatherToggleBtn.textContent = isStorm ? '切换晴朗' : '切换雷暴';
    this.weatherToggleBtn.classList.toggle('active', isStorm);

    for (const [speed, btn] of this.oxidationSpeedBtns) {
      btn.classList.toggle('active', oxSpeed === speed);
    }
  }

  public dispose(): void {
    this.toggleBtn.remove();
    this.container.remove();
  }
}
