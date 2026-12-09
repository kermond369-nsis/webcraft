import type { InputManager } from '../core/InputManager';
import type { MobileControlsMode } from '../core/types';

export interface MobileControlsOptions {
  input: InputManager;
  mode?: MobileControlsMode;
  onToggleInventory?: () => void;
  onToggleMenu?: () => void;
  onCycleCamera?: () => void;
  onDropItem?: () => void;
  onActiveChange?: (active: boolean) => void;
}

const STICK_MAX_RADIUS = 38;
const STICK_DEADZONE = 0.12;
const TOUCH_LOOK_SCALE = 1.45;

/** Detects whether the current viewport/device exposes touch or coarse-pointer input. */
export function isTouchCapableDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const maxTouch = typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || maxTouch;
}

/**
 * Phase 4+ Mobile / Touch Controls Overlay:
 * - Translucent artisanal dark-charcoal & brushed-copper touch controls
 * - Left-bottom 360° virtual analog thumbstick feeding `input.setVirtualMove(x, z)`
 * - Right-half touch-drag camera look pad feeding `input.addVirtualLook(dx, dy)`
 * - Ergonomic right-side action buttons: 跳 (Jump hold), 潜 (Sneak toggle),
 *   挖 (Mine hold), 用/放 (Interact/Place tap & Spyglass/Eat hold)
 * - Compact top-right 视角 (F5), 丢弃 (Q), 背包 (E) & 菜单 (Esc) buttons
 * - Supports `MobileControlsMode = 'auto' | 'on' | 'off'`
 */
export class MobileControls {
  private readonly root: HTMLElement;
  private readonly input: InputManager;
  private readonly onToggleInventory?: () => void;
  private readonly onToggleMenu?: () => void;
  private onCycleCamera?: () => void;
  private onDropItem?: () => void;
  private readonly onActiveChange?: (active: boolean) => void;

  private readonly overlayEl: HTMLDivElement;
  private readonly lookPadEl: HTMLDivElement;
  private readonly stickBaseEl: HTMLDivElement;
  private readonly stickKnobEl: HTMLDivElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly sneakBtn: HTMLButtonElement;
  private readonly mineBtn: HTMLButtonElement;
  private readonly useBtn: HTMLButtonElement;
  private readonly cameraBtn: HTMLButtonElement;
  private readonly dropBtn: HTMLButtonElement;
  private readonly invBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;

  private mode: MobileControlsMode;
  private overlayAllowed = true;
  private active = false;
  private sneakToggled = false;

  private stickPointerId: number | null = null;
  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private jumpPointerId: number | null = null;
  private minePointerId: number | null = null;
  private usePointerId: number | null = null;
  private useHandledByPointer = false;

  private coarseMediaQuery: MediaQueryList | null = null;

  constructor(root: HTMLElement, options: MobileControlsOptions) {
    this.root = root;
    this.input = options.input;
    this.mode = options.mode ?? 'auto';
    this.onToggleInventory = options.onToggleInventory;
    this.onToggleMenu = options.onToggleMenu;
    this.onCycleCamera = options.onCycleCamera;
    this.onDropItem = options.onDropItem;
    this.onActiveChange = options.onActiveChange;

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'wc-mobile-controls hidden';
    this.overlayEl.dataset.mobileControls = 'true';
    this.overlayEl.innerHTML = `
      <div class="wc-touch-look-pad" data-role="look-pad" aria-label="触控视角旋转区域"></div>

      <div class="wc-touch-top-actions">
        <button type="button" class="wc-touch-pill" data-action="camera" aria-label="切换视角 (F5)" title="切换视角 (F5)">视角</button>
        <button type="button" class="wc-touch-pill" data-action="drop" aria-label="丢弃物品 (Q)" title="丢弃物品 (Q)">丢弃</button>
        <button type="button" class="wc-touch-pill" data-action="inventory" aria-label="背包 (E)">背包</button>
        <button type="button" class="wc-touch-pill" data-action="menu" aria-label="菜单 (ESC)">菜单</button>
      </div>

      <div class="wc-touch-stick-zone" data-role="stick-base" aria-label="移动虚拟摇杆">
        <div class="wc-touch-stick-ring">
          <span class="wc-touch-stick-dir top">W</span>
          <span class="wc-touch-stick-dir bottom">S</span>
          <span class="wc-touch-stick-dir left">A</span>
          <span class="wc-touch-stick-dir right">D</span>
        </div>
        <div class="wc-touch-stick-knob" data-role="stick-knob"></div>
      </div>

      <div class="wc-touch-actions">
        <button type="button" class="wc-touch-btn wc-touch-btn-mine" data-action="mine" aria-label="挖掘">
          <span class="wc-touch-btn-main">挖</span>
          <span class="wc-touch-btn-sub">按住</span>
        </button>
        <button type="button" class="wc-touch-btn wc-touch-btn-use" data-action="use" aria-label="交互或放置">
          <span class="wc-touch-btn-main">用/放</span>
          <span class="wc-touch-btn-sub">点击</span>
        </button>
        <button type="button" class="wc-touch-btn wc-touch-btn-jump" data-action="jump" aria-label="跳跃">
          <span class="wc-touch-btn-main">跳</span>
          <span class="wc-touch-btn-sub">攀/泳</span>
        </button>
        <button type="button" class="wc-touch-btn wc-touch-btn-sneak" data-action="sneak" aria-label="切换潜行">
          <span class="wc-touch-btn-main">潜</span>
          <span class="wc-touch-btn-sub">切换</span>
        </button>
      </div>
    `;

    this.root.appendChild(this.overlayEl);

    this.lookPadEl = this.overlayEl.querySelector('[data-role="look-pad"]') as HTMLDivElement;
    this.stickBaseEl = this.overlayEl.querySelector('[data-role="stick-base"]') as HTMLDivElement;
    this.stickKnobEl = this.overlayEl.querySelector('[data-role="stick-knob"]') as HTMLDivElement;
    this.mineBtn = this.overlayEl.querySelector('[data-action="mine"]') as HTMLButtonElement;
    this.useBtn = this.overlayEl.querySelector('[data-action="use"]') as HTMLButtonElement;
    this.jumpBtn = this.overlayEl.querySelector('[data-action="jump"]') as HTMLButtonElement;
    this.sneakBtn = this.overlayEl.querySelector('[data-action="sneak"]') as HTMLButtonElement;
    this.cameraBtn = this.overlayEl.querySelector('[data-action="camera"]') as HTMLButtonElement;
    this.dropBtn = this.overlayEl.querySelector('[data-action="drop"]') as HTMLButtonElement;
    this.invBtn = this.overlayEl.querySelector('[data-action="inventory"]') as HTMLButtonElement;
    this.menuBtn = this.overlayEl.querySelector('[data-action="menu"]') as HTMLButtonElement;

    this.bindEvents();

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.coarseMediaQuery = window.matchMedia('(pointer: coarse)');
      this.coarseMediaQuery.addEventListener?.('change', this.handleMediaChange);
    }
    window.addEventListener('blur', this.handleWindowBlur);

    this.syncVisibility();
  }

  /** Optionally updates camera-cycle / drop-item callbacks after construction. */
  public setActionCallbacks(callbacks: {
    onCycleCamera?: () => void;
    onDropItem?: () => void;
  }): void {
    if (callbacks.onCycleCamera !== undefined) {
      this.onCycleCamera = callbacks.onCycleCamera;
    }
    if (callbacks.onDropItem !== undefined) {
      this.onDropItem = callbacks.onDropItem;
    }
  }

  public getMode(): MobileControlsMode {
    return this.mode;
  }

  /** Switches touch controls preference between `'auto'`, `'on'`, and `'off'`. */
  public setMode(mode: MobileControlsMode): void {
    if (this.mode === mode) {
      this.syncVisibility();
      return;
    }
    this.mode = mode;
    this.syncVisibility();
  }

  /** Returns true when touch controls are enabled by the active mode (`'on'` or `'auto'` on touch hardware). */
  public isActive(): boolean {
    return this.active;
  }

  /** Returns true when the Sneak toggle button is currently latched on. */
  public isSneakToggled(): boolean {
    return this.sneakToggled;
  }

  /**
   * Controls whether the touch overlay is visible during active gameplay
   * (pass `false` when Pause Menu, Inventory, or Container modal is open).
   */
  public setGameplayOverlayVisible(visible: boolean): void {
    if (this.overlayAllowed === visible) return;
    this.overlayAllowed = visible;
    this.syncVisibility();
  }

  /** Releases all held virtual axes and buttons cleanly. */
  public resetInputs(): void {
    this.stickPointerId = null;
    this.lookPointerId = null;
    this.jumpPointerId = null;
    this.minePointerId = null;
    this.usePointerId = null;
    this.sneakToggled = false;

    this.stickKnobEl.style.transform = 'translate3d(0px, 0px, 0px)';
    this.stickBaseEl.classList.remove('active');
    this.jumpBtn.classList.remove('active');
    this.sneakBtn.classList.remove('active');
    this.mineBtn.classList.remove('active');
    this.useBtn.classList.remove('active');

    this.input.setVirtualMove(0, 0);
    this.input.setVirtualJump(false);
    this.input.setVirtualSneak(false);
    this.input.setVirtualLeftDown(false);
    this.input.setVirtualRightDown(false);
  }

  public dispose(): void {
    this.resetInputs();
    this.input.setVirtualControlsActive(false);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.coarseMediaQuery?.removeEventListener?.('change', this.handleMediaChange);
    this.overlayEl.remove();
  }

  private resolveShouldBeActive(): boolean {
    if (this.mode === 'on') return true;
    if (this.mode === 'off') return false;
    return isTouchCapableDevice();
  }

  private syncVisibility(): void {
    const nextActive = this.resolveShouldBeActive();
    const prevActive = this.active;
    this.active = nextActive;

    const showOverlay = this.active && this.overlayAllowed;
    this.overlayEl.classList.toggle('hidden', !showOverlay);

    if (!showOverlay) {
      this.resetInputs();
    }
    this.input.setVirtualControlsActive(showOverlay);

    if (prevActive !== nextActive) {
      this.onActiveChange?.(nextActive);
    }
  }

  private readonly handleMediaChange = (): void => {
    if (this.mode === 'auto') {
      this.syncVisibility();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.resetInputs();
  };

  private bindEvents(): void {
    this.overlayEl.addEventListener('contextmenu', (e) => e.preventDefault());

    // 1. Virtual 360° analog thumbstick (Left bottom)
    const updateStickFromEvent = (e: PointerEvent): void => {
      const rect = this.stickBaseEl.getBoundingClientRect();
      const centerX = rect.left + rect.width * 0.5;
      const centerY = rect.top + rect.height * 0.5;
      let dx = e.clientX - centerX;
      let dy = e.clientY - centerY;
      const dist = Math.hypot(dx, dy);

      if (dist > STICK_MAX_RADIUS) {
        const scale = STICK_MAX_RADIUS / dist;
        dx *= scale;
        dy *= scale;
      }

      this.stickKnobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0px)`;

      const normX = dx / STICK_MAX_RADIUS;
      const normZ = -dy / STICK_MAX_RADIUS; // Up on screen -> forward (+1)
      const mag = Math.hypot(normX, normZ);
      if (mag < STICK_DEADZONE) {
        this.input.setVirtualMove(0, 0);
      } else {
        const rescaled = Math.min(1, (mag - STICK_DEADZONE) / (1 - STICK_DEADZONE));
        this.input.setVirtualMove((normX / mag) * rescaled, (normZ / mag) * rescaled);
      }
    };

    const releaseStick = (e: PointerEvent): void => {
      if (this.stickPointerId !== e.pointerId) return;
      this.stickPointerId = null;
      this.stickBaseEl.classList.remove('active');
      this.stickKnobEl.style.transform = 'translate3d(0px, 0px, 0px)';
      this.input.setVirtualMove(0, 0);
    };

    this.stickBaseEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.stickPointerId !== null) return;
      this.stickPointerId = e.pointerId;
      this.stickBaseEl.classList.add('active');
      try {
        this.stickBaseEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events without active pointer capture are safe to ignore
      }
      updateStickFromEvent(e);
    });
    this.stickBaseEl.addEventListener('pointermove', (e) => {
      if (this.stickPointerId !== e.pointerId) return;
      e.preventDefault();
      updateStickFromEvent(e);
    });
    this.stickBaseEl.addEventListener('pointerup', releaseStick);
    this.stickBaseEl.addEventListener('pointercancel', releaseStick);
    this.stickBaseEl.addEventListener('lostpointercapture', releaseStick);

    // 2. Right-half touch-drag camera look pad
    const releaseLook = (e: PointerEvent): void => {
      if (this.lookPointerId !== e.pointerId) return;
      this.lookPointerId = null;
    };

    this.lookPadEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.lookPointerId !== null) return;
      this.lookPointerId = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      try {
        this.lookPadEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
    });
    this.lookPadEl.addEventListener('pointermove', (e) => {
      if (this.lookPointerId !== e.pointerId) return;
      e.preventDefault();
      const dx = (e.clientX - this.lookLastX) * TOUCH_LOOK_SCALE;
      const dy = (e.clientY - this.lookLastY) * TOUCH_LOOK_SCALE;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      if (dx !== 0 || dy !== 0) {
        this.input.addVirtualLook(dx, dy);
      }
    });
    this.lookPadEl.addEventListener('pointerup', releaseLook);
    this.lookPadEl.addEventListener('pointercancel', releaseLook);
    this.lookPadEl.addEventListener('lostpointercapture', releaseLook);

    // 3. Jump button (hold — also supports Creative double-tap flight via InputManager)
    const releaseJump = (e: PointerEvent): void => {
      if (this.jumpPointerId !== e.pointerId) return;
      this.jumpPointerId = null;
      this.jumpBtn.classList.remove('active');
      this.input.setVirtualJump(false);
    };
    this.jumpBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpPointerId = e.pointerId;
      this.jumpBtn.classList.add('active');
      try {
        this.jumpBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
      this.input.setVirtualJump(true);
    });
    this.jumpBtn.addEventListener('pointerup', releaseJump);
    this.jumpBtn.addEventListener('pointercancel', releaseJump);
    this.jumpBtn.addEventListener('lostpointercapture', releaseJump);

    // 4. Sneak button (toggle)
    this.sneakBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.sneakBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.sneakToggled = !this.sneakToggled;
      this.sneakBtn.classList.toggle('active', this.sneakToggled);
      this.input.setVirtualSneak(this.sneakToggled);
    });

    // 5. Mine button (hold — rising edge queues left click, holding mines continuously)
    const releaseMine = (e: PointerEvent): void => {
      if (this.minePointerId !== e.pointerId) return;
      this.minePointerId = null;
      this.mineBtn.classList.remove('active');
      this.input.setVirtualLeftDown(false);
    };
    this.mineBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.minePointerId = e.pointerId;
      this.mineBtn.classList.add('active');
      try {
        this.mineBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
      this.input.setVirtualLeftDown(true);
    });
    this.mineBtn.addEventListener('pointerup', releaseMine);
    this.mineBtn.addEventListener('pointercancel', releaseMine);
    this.mineBtn.addEventListener('lostpointercapture', releaseMine);

    // 6. Interact / Place button (tap triggers right-click, hold supports Spyglass & repeat placement)
    const releaseUse = (e: PointerEvent): void => {
      if (this.usePointerId !== e.pointerId) return;
      this.usePointerId = null;
      this.useBtn.classList.remove('active');
      this.input.setVirtualRightDown(false);
    };
    this.useBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.usePointerId = e.pointerId;
      this.useHandledByPointer = true;
      this.useBtn.classList.add('active');
      try {
        this.useBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
      this.input.setVirtualRightDown(true);
    });
    this.useBtn.addEventListener('pointerup', releaseUse);
    this.useBtn.addEventListener('pointercancel', releaseUse);
    this.useBtn.addEventListener('lostpointercapture', releaseUse);
    this.useBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.useHandledByPointer) {
        this.useHandledByPointer = false;
        return;
      }
      this.input.triggerVirtualRightClick();
    });

    // 7. Compact top-right Camera (F5), Drop (Q), Inventory (E) & Menu (Esc) buttons
    this.cameraBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.cameraBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onCycleCamera?.();
    });

    this.dropBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.dropBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onDropItem?.();
    });

    this.invBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.invBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onToggleInventory?.();
    });

    this.menuBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.menuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onToggleMenu?.();
    });
  }
}
