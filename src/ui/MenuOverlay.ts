import type { GameMode, MobileControlsMode, OxidationSpeed, WeatherType } from '../core/types';

export interface MenuOverlayCallbacks {
  onResume: () => void;
  onRenderDistanceChange: (distance: number) => void;
  onGameModeChange: (mode: GameMode) => void;
  onManualSave: () => Promise<string | void> | string | void;
  onNewWorld: (seed: number) => Promise<void> | void;
  onRedstonePauseChange?: (paused: boolean) => void;
  onRedstoneSpeedChange?: (speed: 1 | 2 | 4) => void;
  onWeatherChange?: (weather: WeatherType) => void;
  onOxidationSpeedChange?: (speed: OxidationSpeed) => void;
  onTriggerLightning?: () => void;
  onMobileControlsModeChange?: (mode: MobileControlsMode) => void;
  onToggleSnowBoots?: () => void;
}

export interface MenuOverlayOptions {
  renderDistance: number;
  gameMode: GameMode;
  seed: number;
  redstonePaused?: boolean;
  redstoneSpeed?: 1 | 2 | 4;
  weather?: WeatherType;
  oxidationSpeed?: OxidationSpeed;
  mobileControlsMode?: MobileControlsMode;
  wearingSnowBoots?: boolean;
  callbacks: MenuOverlayCallbacks;
}

/**
 * Parses a numeric or arbitrary string seed into a deterministic 32-bit integer.
 * Empty input generates a random seed.
 */
export function parseSeedInput(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    return Math.floor(Math.random() * 2147483647) + 1;
  }
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed)) {
      return (parsed | 0) || 1;
    }
  }
  // FNV-1a 32-bit string hash
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
}

/**
 * Title / Pause overlay menu:
 * - Primary enter/resume button ("点击进入世界" / "继续游戏")
 * - Render distance slider (6–14 chunks, default 10)
 * - Game mode segmented toggle (生存 / 创造)
 * - Redstone simulation speed (1x / 2x / 4x) & Pause toggle
 * - Weather toggle (晴朗 / 雷暴), ⚡ Trigger Lightning button, & Copper/Cave Growth speed (1x / 10x / 60x / 300x)
 * - Phase 4 Mobile Touch Controls mode selector (自动 / 开启 / 关闭) & Snow Boots quick toggle
 * - Manual save button ("立即存档") with inline status feedback
 * - New / Reset World with custom seed input
 * - Updated Phase 4 Controls cheat sheet
 */
export class MenuOverlay {
  private readonly root: HTMLElement;
  private readonly backdrop: HTMLDivElement;
  private readonly resumeBtn: HTMLButtonElement;
  private readonly renderDistSlider: HTMLInputElement;
  private readonly renderDistValue: HTMLSpanElement;
  private readonly survivalBtn: HTMLButtonElement;
  private readonly creativeBtn: HTMLButtonElement;
  private readonly rsRunBtn: HTMLButtonElement;
  private readonly rsPauseBtn: HTMLButtonElement;
  private readonly rsSpeedBtns: Map<1 | 2 | 4, HTMLButtonElement> = new Map();
  private readonly weatherClearBtn: HTMLButtonElement;
  private readonly weatherStormBtn: HTMLButtonElement;
  private readonly triggerLightningBtn: HTMLButtonElement;
  private readonly oxSpeedBtns: Map<OxidationSpeed, HTMLButtonElement> = new Map();
  private readonly mobileModeBtns: Map<MobileControlsMode, HTMLButtonElement> = new Map();
  private readonly snowBootsBtn: HTMLButtonElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly saveStatus: HTMLDivElement;
  private readonly seedInput: HTMLInputElement;
  private readonly newWorldBtn: HTMLButtonElement;
  private readonly currentSeedLabel: HTMLSpanElement;

  private readonly callbacks: MenuOverlayCallbacks;
  private visible = true;
  private hasStarted = false;
  private wearingSnowBoots = false;
  private statusTimer: number | null = null;

  constructor(root: HTMLElement, options: MenuOverlayOptions) {
    this.root = root;
    this.callbacks = options.callbacks;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'wc-menu-backdrop';

    const card = document.createElement('div');
    card.className = 'wc-menu-card';
    card.innerHTML = `
      <div class="wc-menu-brand">
        <div class="wc-brand-emblem" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round">
            <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"></polygon>
            <polyline points="3 7 12 12 21 7"></polyline>
            <line x1="12" y1="22" x2="12" y2="12"></line>
          </svg>
        </div>
        <div>
          <h1 class="wc-brand-title">WebCraft</h1>
          <p class="wc-brand-subtitle">洞穴与山崖 · 红石 · 铜器工艺 · Artisanal Voxel Sandbox</p>
        </div>
      </div>

      <button type="button" class="wc-btn wc-btn-primary" data-role="resume">点击进入世界</button>

      <div class="wc-menu-section">
        <div class="wc-setting-row">
          <span class="wc-setting-label">渲染距离</span>
          <input type="range" class="wc-slider" min="6" max="14" step="1" value="${options.renderDistance}" data-role="render-distance" />
          <span class="wc-setting-value" data-role="render-distance-val">${options.renderDistance} 区块</span>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">游戏模式</span>
          <div class="wc-segmented" role="group" aria-label="游戏模式">
            <button type="button" class="wc-seg-btn" data-mode="survival">生存</button>
            <button type="button" class="wc-seg-btn" data-mode="creative">创造</button>
          </div>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">移动端触控</span>
          <div class="wc-segmented" role="group" aria-label="移动端触控">
            <button type="button" class="wc-seg-btn" data-mobile-mode="auto">自动</button>
            <button type="button" class="wc-seg-btn" data-mobile-mode="on">开启</button>
            <button type="button" class="wc-seg-btn" data-mobile-mode="off">关闭</button>
          </div>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">防陷雪靴 <span style="color: var(--wc-text-muted); font-size: 11px;">(E 背包可切换 · 粉雪行走防冻)</span></span>
          <button type="button" class="wc-btn wc-btn-sm wc-btn-snowboots" data-role="snowboots-quick">未穿戴</button>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">红石模拟速度</span>
          <div class="wc-segmented" role="group" aria-label="红石模拟速度">
            <button type="button" class="wc-seg-btn" data-rs-speed="1">1x</button>
            <button type="button" class="wc-seg-btn" data-rs-speed="2">2x</button>
            <button type="button" class="wc-seg-btn" data-rs-speed="4">4x</button>
          </div>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">红石电路状态</span>
          <div class="wc-segmented" role="group" aria-label="红石模拟状态">
            <button type="button" class="wc-seg-btn" data-rs-paused="false">运行中</button>
            <button type="button" class="wc-seg-btn" data-rs-paused="true">已暂停</button>
          </div>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">天气与雷电</span>
          <div style="display: flex; align-items: center; gap: 6px;">
            <div class="wc-segmented" role="group" aria-label="天气">
              <button type="button" class="wc-seg-btn" data-weather="clear">晴朗</button>
              <button type="button" class="wc-seg-btn" data-weather="thunderstorm">雷暴</button>
            </div>
            <button type="button" class="wc-btn wc-btn-sm wc-btn-lightning" data-role="trigger-lightning">⚡ 触发雷击</button>
          </div>
        </div>

        <div class="wc-setting-row">
          <span class="wc-setting-label">铜氧化与晶簇生长</span>
          <div class="wc-segmented" role="group" aria-label="铜氧化与晶簇生长倍速">
            <button type="button" class="wc-seg-btn" data-ox-speed="1">1x</button>
            <button type="button" class="wc-seg-btn" data-ox-speed="10">10x</button>
            <button type="button" class="wc-seg-btn" data-ox-speed="60">60x</button>
            <button type="button" class="wc-seg-btn" data-ox-speed="300">300x</button>
          </div>
        </div>
      </div>

      <div class="wc-menu-section wc-world-actions">
        <div class="wc-setting-row">
          <span class="wc-setting-label">世界存档 <span style="color: var(--wc-text-muted); font-family: var(--wc-font-mono); font-size: 11px;">#<span data-role="seed-display">${options.seed}</span></span></span>
          <button type="button" class="wc-btn wc-btn-sm" data-role="save">立即存档</button>
        </div>
        <div class="wc-save-status" data-role="save-status"></div>

        <div class="wc-seed-row">
          <input type="text" class="wc-input" placeholder="输入自定义种子（留空随机）" data-role="seed-input" />
          <button type="button" class="wc-btn wc-btn-sm wc-btn-danger" data-role="new-world">新建 / 重置世界</button>
        </div>
      </div>

      <div class="wc-menu-section">
        <div class="wc-section-label" style="margin-bottom: 2px;">操作指南</div>
        <div class="wc-controls-grid">
          <div class="wc-control-item"><span class="wc-kbd">W A S D</span><span>移动 / 攀爬洞穴藤蔓 / 迈步台阶</span></div>
          <div class="wc-control-item"><span class="wc-kbd">Space</span><span>跳跃 / 游泳 / 攀藤 / 创造双击飞行</span></div>
          <div class="wc-control-item"><span class="wc-kbd">Shift</span><span>潜行防坠 / 悬停在洞穴藤蔓上</span></div>
          <div class="wc-control-item"><span class="wc-kbd">F</span><span>切换飞行 (创造模式)</span></div>
          <div class="wc-control-item"><span class="wc-kbd">左键按住</span><span>挖掘 (铜镐速采晶石/滴水石/铜)</span></div>
          <div class="wc-control-item"><span class="wc-kbd">右键</span><span>放置 / 涂蜡刮锈 / 点蜡烛 / 摘浆果</span></div>
          <div class="wc-control-item"><span class="wc-kbd">长按右键</span><span>持望远镜 4.5× 光学变焦</span></div>
          <div class="wc-control-item"><span class="wc-kbd">Shift+右键</span><span>对机关或蜡烛表面放置方块</span></div>
          <div class="wc-control-item"><span class="wc-kbd">E</span><span>背包 · 雪靴穿脱 · 合成 · 洞穴图鉴</span></div>
          <div class="wc-control-item"><span class="wc-kbd">F3</span><span>性能 · 实体 · 冰冻 · 红石/铜/洞穴</span></div>
          <div class="wc-control-item"><span class="wc-kbd">P / .</span><span>暂停红石 / 单步 1 红石刻</span></div>
          <div class="wc-control-item"><span class="wc-kbd">L</span><span>召唤雷击 (避雷针充能 & 除锈)</span></div>
        </div>
      </div>
    `;

    this.backdrop.appendChild(card);
    this.root.appendChild(this.backdrop);

    this.resumeBtn = card.querySelector('[data-role="resume"]') as HTMLButtonElement;
    this.renderDistSlider = card.querySelector('[data-role="render-distance"]') as HTMLInputElement;
    this.renderDistValue = card.querySelector('[data-role="render-distance-val"]') as HTMLSpanElement;
    this.survivalBtn = card.querySelector('[data-mode="survival"]') as HTMLButtonElement;
    this.creativeBtn = card.querySelector('[data-mode="creative"]') as HTMLButtonElement;
    this.rsRunBtn = card.querySelector('[data-rs-paused="false"]') as HTMLButtonElement;
    this.rsPauseBtn = card.querySelector('[data-rs-paused="true"]') as HTMLButtonElement;
    for (const speed of [1, 2, 4] as const) {
      this.rsSpeedBtns.set(
        speed,
        card.querySelector(`[data-rs-speed="${speed}"]`) as HTMLButtonElement,
      );
    }
    this.weatherClearBtn = card.querySelector('[data-weather="clear"]') as HTMLButtonElement;
    this.weatherStormBtn = card.querySelector('[data-weather="thunderstorm"]') as HTMLButtonElement;
    this.triggerLightningBtn = card.querySelector(
      '[data-role="trigger-lightning"]',
    ) as HTMLButtonElement;
    for (const speed of [1, 10, 60, 300] as const) {
      this.oxSpeedBtns.set(
        speed,
        card.querySelector(`[data-ox-speed="${speed}"]`) as HTMLButtonElement,
      );
    }
    for (const mode of ['auto', 'on', 'off'] as const) {
      this.mobileModeBtns.set(
        mode,
        card.querySelector(`[data-mobile-mode="${mode}"]`) as HTMLButtonElement,
      );
    }
    this.snowBootsBtn = card.querySelector('[data-role="snowboots-quick"]') as HTMLButtonElement;
    this.saveBtn = card.querySelector('[data-role="save"]') as HTMLButtonElement;
    this.saveStatus = card.querySelector('[data-role="save-status"]') as HTMLDivElement;
    this.seedInput = card.querySelector('[data-role="seed-input"]') as HTMLInputElement;
    this.newWorldBtn = card.querySelector('[data-role="new-world"]') as HTMLButtonElement;
    this.currentSeedLabel = card.querySelector('[data-role="seed-display"]') as HTMLSpanElement;

    this.setGameMode(options.gameMode);
    this.setRenderDistance(options.renderDistance);
    this.setRedstoneState(options.redstonePaused ?? false, options.redstoneSpeed ?? 1);
    this.setWeather(options.weather ?? 'clear');
    this.setOxidationSpeed(options.oxidationSpeed ?? 1);
    this.setMobileControlsMode(options.mobileControlsMode ?? 'auto');
    this.setWearingSnowBoots(options.wearingSnowBoots ?? false);
    this.bindEvents();
  }

  private bindEvents(): void {
    this.resumeBtn.addEventListener('click', () => {
      this.hasStarted = true;
      this.resumeBtn.textContent = '继续游戏';
      this.callbacks.onResume();
    });

    this.renderDistSlider.addEventListener('input', () => {
      const dist = Math.max(6, Math.min(14, Number.parseInt(this.renderDistSlider.value, 10) || 10));
      this.renderDistValue.textContent = `${dist} 区块`;
      this.callbacks.onRenderDistanceChange(dist);
    });

    this.survivalBtn.addEventListener('click', () => {
      this.setGameMode('survival');
      this.callbacks.onGameModeChange('survival');
    });

    this.creativeBtn.addEventListener('click', () => {
      this.setGameMode('creative');
      this.callbacks.onGameModeChange('creative');
    });

    for (const [mode, btn] of this.mobileModeBtns) {
      btn.addEventListener('click', () => {
        this.setMobileControlsMode(mode);
        this.callbacks.onMobileControlsModeChange?.(mode);
      });
    }

    this.snowBootsBtn.addEventListener('click', () => {
      this.callbacks.onToggleSnowBoots?.();
    });

    this.rsRunBtn.addEventListener('click', () => {
      this.setRedstonePaused(false);
      this.callbacks.onRedstonePauseChange?.(false);
    });

    this.rsPauseBtn.addEventListener('click', () => {
      this.setRedstonePaused(true);
      this.callbacks.onRedstonePauseChange?.(true);
    });

    for (const [speed, btn] of this.rsSpeedBtns) {
      btn.addEventListener('click', () => {
        this.setRedstoneSpeed(speed);
        this.callbacks.onRedstoneSpeedChange?.(speed);
      });
    }

    this.weatherClearBtn.addEventListener('click', () => {
      this.setWeather('clear');
      this.callbacks.onWeatherChange?.('clear');
    });

    this.weatherStormBtn.addEventListener('click', () => {
      this.setWeather('thunderstorm');
      this.callbacks.onWeatherChange?.('thunderstorm');
    });

    this.triggerLightningBtn.addEventListener('click', () => {
      this.callbacks.onTriggerLightning?.();
    });

    for (const [speed, btn] of this.oxSpeedBtns) {
      btn.addEventListener('click', () => {
        this.setOxidationSpeed(speed);
        this.callbacks.onOxidationSpeedChange?.(speed);
      });
    }

    this.saveBtn.addEventListener('click', async () => {
      this.saveBtn.disabled = true;
      this.showSaveFeedback('正在保存世界...', false);
      try {
        const result = await this.callbacks.onManualSave();
        this.showSaveFeedback(result || '已成功保存到本地 IndexedDB', false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showSaveFeedback(`存档失败：${msg}`, true);
      } finally {
        this.saveBtn.disabled = false;
      }
    });

    this.newWorldBtn.addEventListener('click', async () => {
      const seed = parseSeedInput(this.seedInput.value);
      this.newWorldBtn.disabled = true;
      this.showSaveFeedback(`正在生成新世界 (种子 ${seed})...`, false);
      try {
        await this.callbacks.onNewWorld(seed);
        this.setSeed(seed);
        this.seedInput.value = '';
        this.showSaveFeedback(`新世界已生成 (种子 ${seed})`, false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showSaveFeedback(`重置失败：${msg}`, true);
      } finally {
        this.newWorldBtn.disabled = false;
      }
    });

    this.seedInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
    });
  }

  public show(isPaused = this.hasStarted): void {
    this.visible = true;
    if (isPaused) {
      this.hasStarted = true;
    }
    this.resumeBtn.textContent = this.hasStarted ? '继续游戏' : '点击进入世界';
    this.backdrop.classList.remove('hidden');
  }

  public hide(): void {
    this.visible = false;
    this.hasStarted = true;
    this.resumeBtn.textContent = '继续游戏';
    this.backdrop.classList.add('hidden');
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setRenderDistance(distance: number): void {
    const clamped = Math.max(6, Math.min(14, Math.round(distance)));
    this.renderDistSlider.value = String(clamped);
    this.renderDistValue.textContent = `${clamped} 区块`;
  }

  public setGameMode(mode: GameMode): void {
    this.survivalBtn.classList.toggle('active', mode === 'survival');
    this.creativeBtn.classList.toggle('active', mode === 'creative');
  }

  public setMobileControlsMode(mode: MobileControlsMode): void {
    for (const [m, btn] of this.mobileModeBtns) {
      btn.classList.toggle('active', m === mode);
    }
  }

  public setWearingSnowBoots(wearing: boolean): void {
    this.wearingSnowBoots = wearing;
    this.snowBootsBtn.classList.toggle('equipped', wearing);
    this.snowBootsBtn.textContent = wearing ? '❄ 已穿戴' : '未穿戴';
  }

  public isWearingSnowBoots(): boolean {
    return this.wearingSnowBoots;
  }

  public setRedstonePaused(paused: boolean): void {
    this.rsRunBtn.classList.toggle('active', !paused);
    this.rsPauseBtn.classList.toggle('active', paused);
  }

  public setRedstoneSpeed(speed: 1 | 2 | 4): void {
    for (const [s, btn] of this.rsSpeedBtns) {
      btn.classList.toggle('active', s === speed);
    }
  }

  public setRedstoneState(paused: boolean, speed: 1 | 2 | 4): void {
    this.setRedstonePaused(paused);
    this.setRedstoneSpeed(speed);
  }

  public setWeather(weather: WeatherType): void {
    this.weatherClearBtn.classList.toggle('active', weather === 'clear');
    this.weatherStormBtn.classList.toggle('active', weather === 'thunderstorm');
  }

  public setOxidationSpeed(speed: OxidationSpeed): void {
    for (const [s, btn] of this.oxSpeedBtns) {
      btn.classList.toggle('active', s === speed);
    }
  }

  public setSeed(seed: number): void {
    this.currentSeedLabel.textContent = String(seed);
  }

  public showSaveFeedback(message: string, isError = false): void {
    this.saveStatus.textContent = message;
    this.saveStatus.classList.toggle('error', isError);
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
    }
    this.statusTimer = window.setTimeout(() => {
      this.saveStatus.textContent = '';
      this.statusTimer = null;
    }, 3500);
  }

  public dispose(): void {
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
    }
    this.backdrop.remove();
  }
}
