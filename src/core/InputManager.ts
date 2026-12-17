/**
 * Centralized keyboard, mouse, wheel, and PointerLock input manager for WebCraft.
 * Tracks held keys, edge-triggered key/mouse clicks (`consumeKeyPress` supports
 * `WASD`, `Space`, `Shift`, `KeyE`, `F3`, `F5`, `Digit1-9`, `KeyF`, `KeyQ`, `Escape`,
 * `KeyP` Redstone sim pause, `Period` Redstone single-step, and `KeyL` manual lightning strike),
 * accumulated mouse look deltas, and clean state resets whenever pointer lock or window focus is lost.
 */

export type PointerLockListener = (locked: boolean) => void;
export type KeyDownListener = (code: string, event: KeyboardEvent) => void;

const GAME_PREVENT_DEFAULT_KEYS = new Set<string>([
  'Space',
  'F3',
  'F5',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

/** Max single-event mouse delta clamp to guard against browser pointerlock jump spikes. */
const MAX_MOUSE_DELTA_SPIKE = 240;

export class InputManager {
  private targetElement: HTMLElement | null = null;
  private keysDown: Set<string> = new Set();
  private keysPressed: Set<string> = new Set();

  private mouseDeltaX: number = 0;
  private mouseDeltaY: number = 0;
  private wheelDeltaY: number = 0;

  private leftButtonDown: boolean = false;
  private rightButtonDown: boolean = false;
  private leftClickQueued: boolean = false;
  private rightClickQueued: boolean = false;

  // Phase 4 Virtual Touch Control state (injected by MobileControls)
  private virtualControlsActive: boolean = false;
  private virtualMoveX: number = 0; // -1 (left) .. +1 (right)
  private virtualMoveZ: number = 0; // -1 (backward) .. +1 (forward)
  private virtualJumpDown: boolean = false;
  private virtualSneakDown: boolean = false;
  private virtualLeftDown: boolean = false;
  private virtualRightDown: boolean = false;

  private pointerLockListeners: Set<PointerLockListener> = new Set();
  private keyDownListeners: Set<KeyDownListener> = new Set();
  private attached: boolean = false;

  constructor(targetElement?: HTMLElement) {
    if (targetElement) {
      this.attach(targetElement);
    }
  }

  /** Attaches DOM listeners and designates the element used for PointerLock. */
  public attach(targetElement: HTMLElement): void {
    if (this.attached) {
      this.dispose();
    }
    this.targetElement = targetElement;
    this.attached = true;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
    document.addEventListener('mousemove', this.handleMouseMove);
    document.addEventListener('mousedown', this.handleMouseDown);
    document.addEventListener('mouseup', this.handleMouseUp);
    targetElement.addEventListener('wheel', this.handleWheel, { passive: false });
    targetElement.addEventListener('contextmenu', this.handleContextMenu);
  }

  /** Removes all DOM listeners and clears transient input state. */
  public dispose(): void {
    if (!this.attached) return;
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    document.removeEventListener('mousemove', this.handleMouseMove);
    document.removeEventListener('mousedown', this.handleMouseDown);
    document.removeEventListener('mouseup', this.handleMouseUp);
    if (this.targetElement) {
      this.targetElement.removeEventListener('wheel', this.handleWheel);
      this.targetElement.removeEventListener('contextmenu', this.handleContextMenu);
    }
    this.attached = false;
    this.virtualControlsActive = false;
    this.resetState();
  }

  /** Requests browser PointerLock on the attached game canvas/container. */
  public requestPointerLock(): void {
    const el = this.targetElement;
    if (!el || document.pointerLockElement === el) return;
    try {
      const result = el.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch((error) => {
          if (this.attached && !this.isGameplayActive()) {
            console.warn('[WebCraft] Pointer lock rejected', error);
            this.handlePointerLockError();
          }
        });
      }
    } catch (error) {
      console.warn('[WebCraft] Pointer lock rejected', error);
      this.handlePointerLockError();
    }
  }

  /** Releases PointerLock if currently held. */
  public exitPointerLock(): void {
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock();
        this.resetState();
      } catch {
        // Ignore if already unlocked.
      }
    }
  }

  public isPointerLocked(): boolean {
    // The DOM reflects unlock before the queued pointerlockchange event fires.
    return this.targetElement !== null && document.pointerLockElement === this.targetElement;
  }

  /**
   * Enables or disables Mobile Touch virtual control mode.
   * When active, PlayerController accepts touch movement/look/actions without PointerLock.
   */
  public setVirtualControlsActive(active: boolean): void {
    if (this.virtualControlsActive && !active && !this.isPointerLocked()) {
      this.resetState();
    }
    this.virtualControlsActive = active;
    if (!active) {
      this.virtualMoveX = 0;
      this.virtualMoveZ = 0;
      this.virtualJumpDown = false;
      this.virtualSneakDown = false;
      this.virtualLeftDown = false;
      this.virtualRightDown = false;
    }
  }

  public isVirtualControlsActive(): boolean {
    return this.virtualControlsActive;
  }

  /** Returns true when either desktop PointerLock or Mobile Touch gameplay controls are active. */
  public isGameplayActive(): boolean {
    return this.virtualControlsActive || this.isPointerLocked();
  }

  // --- Phase 4 Virtual Touch Input Injection Hooks ---

  /**
   * Sets analog virtual joystick movement axes clamped to `[-1, 1]`:
   * - `x`: strafe right (`+1`) / left (`-1`)
   * - `z`: move forward (`+1`) / backward (`-1`)
   */
  public setVirtualMove(x: number, z: number): void {
    const cx = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
    const cz = Number.isFinite(z) ? Math.max(-1, Math.min(1, z)) : 0;
    const len = Math.hypot(cx, cz);
    if (len > 1) {
      this.virtualMoveX = cx / len;
      this.virtualMoveZ = cz / len;
    } else {
      this.virtualMoveX = cx;
      this.virtualMoveZ = cz;
    }
  }

  /** Returns the current virtual analog stick axes `{ x (right), z (forward) }`. */
  public getVirtualMove(): { x: number; z: number } {
    return { x: this.virtualMoveX, z: this.virtualMoveZ };
  }

  /**
   * Combines keyboard WASD and virtual analog stick into normalized movement axes
   * `{ forward (-1..1), right (-1..1) }` with magnitude `<= 1`.
   */
  public getMoveAxes(): { forward: number; right: number } {
    let forward = this.virtualMoveZ;
    let right = this.virtualMoveX;
    if (this.keysDown.has('KeyW')) forward += 1;
    if (this.keysDown.has('KeyS')) forward -= 1;
    if (this.keysDown.has('KeyD')) right += 1;
    if (this.keysDown.has('KeyA')) right -= 1;
    const len = Math.hypot(forward, right);
    if (len > 1) {
      forward /= len;
      right /= len;
    }
    return { forward, right };
  }

  /** Accumulates touch-drag camera look delta (same pixel scale as mouse movement). */
  public addVirtualLook(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const clampedX = Math.max(-MAX_MOUSE_DELTA_SPIKE, Math.min(MAX_MOUSE_DELTA_SPIKE, dx));
    const clampedY = Math.max(-MAX_MOUSE_DELTA_SPIKE, Math.min(MAX_MOUSE_DELTA_SPIKE, dy));
    this.mouseDeltaX += clampedX;
    this.mouseDeltaY += clampedY;
  }

  /** Sets virtual Jump button hold state (rising edge also queues `'Space'` press for flight double-tap). */
  public setVirtualJump(down: boolean): void {
    if (down && !this.virtualJumpDown) {
      this.keysPressed.add('Space');
    }
    this.virtualJumpDown = down;
  }

  /** Sets virtual Sneak button state (hold or toggle managed by MobileControls). */
  public setVirtualSneak(down: boolean): void {
    this.virtualSneakDown = down;
  }

  /** Sets virtual Mine/Break button hold state (rising edge also queues a left click). */
  public setVirtualLeftDown(down: boolean): void {
    if (down && !this.virtualLeftDown) {
      this.leftClickQueued = true;
    }
    this.virtualLeftDown = down;
  }

  /** Sets virtual secondary action hold state (e.g. Spyglass hold on touch). */
  public setVirtualRightDown(down: boolean): void {
    if (down && !this.virtualRightDown) {
      this.rightClickQueued = true;
    }
    this.virtualRightDown = down;
  }

  /** Queues a single virtual Interact/Place right-click action. */
  public triggerVirtualRightClick(): void {
    this.rightClickQueued = true;
  }

  /** Registers a listener invoked whenever PointerLock state toggles. Returns unsubscribe fn. */
  public onPointerLockChange(listener: PointerLockListener): () => void {
    this.pointerLockListeners.add(listener);
    return () => {
      this.pointerLockListeners.delete(listener);
    };
  }

  /** Registers a listener invoked on non-repeat keydown events. Returns unsubscribe fn. */
  public onKeyDown(listener: KeyDownListener): () => void {
    this.keyDownListeners.add(listener);
    return () => {
      this.keyDownListeners.delete(listener);
    };
  }

  /** Returns true while the given KeyboardEvent.code is physically held down. */
  public isKeyDown(code: string): boolean {
    return this.keysDown.has(code);
  }

  /** Returns true once per key press and clears the edge flag. */
  public consumeKeyPress(code: string): boolean {
    if (this.keysPressed.has(code)) {
      this.keysPressed.delete(code);
      return true;
    }
    return false;
  }

  /** Clears all queued edge key presses (call at end of frame/tick if needed). */
  public clearKeyPresses(): void {
    this.keysPressed.clear();
  }

  // --- Movement & Action Convenience Getters ---

  public get forward(): boolean {
    return this.keysDown.has('KeyW') || this.virtualMoveZ > 0.2;
  }

  public get backward(): boolean {
    return this.keysDown.has('KeyS') || this.virtualMoveZ < -0.2;
  }

  public get left(): boolean {
    return this.keysDown.has('KeyA') || this.virtualMoveX < -0.2;
  }

  public get right(): boolean {
    return this.keysDown.has('KeyD') || this.virtualMoveX > 0.2;
  }

  public get jump(): boolean {
    return this.keysDown.has('Space') || this.virtualJumpDown;
  }

  public get sneak(): boolean {
    return (
      this.keysDown.has('ShiftLeft') ||
      this.keysDown.has('ShiftRight') ||
      this.virtualSneakDown
    );
  }

  public get leftDown(): boolean {
    return this.leftButtonDown || this.virtualLeftDown;
  }

  public get rightDown(): boolean {
    return this.rightButtonDown || this.virtualRightDown;
  }

  /** Returns and resets accumulated mouse + virtual look movement since the last call. */
  public consumeMouseDelta(): { dx: number; dy: number } {
    const dx = this.mouseDeltaX;
    const dy = this.mouseDeltaY;
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    return { dx, dy };
  }

  /** Returns true once per left mouse press (or virtual mine press). */
  public consumeLeftClick(): boolean {
    const clicked = this.leftClickQueued;
    this.leftClickQueued = false;
    return clicked;
  }

  /** Returns true once per right mouse press (or virtual interact/place tap). */
  public consumeRightClick(): boolean {
    const clicked = this.rightClickQueued;
    this.rightClickQueued = false;
    return clicked;
  }

  /** Returns and resets accumulated vertical scroll wheel delta. */
  public consumeWheelDelta(): number {
    const d = this.wheelDeltaY;
    this.wheelDeltaY = 0;
    return d;
  }

  /** Returns discrete hotbar wheel steps (-1, 0, +1, ...) and resets accumulator. */
  public consumeWheelSteps(): number {
    if (this.wheelDeltaY === 0) return 0;
    const step = this.wheelDeltaY > 0 ? 1 : -1;
    this.wheelDeltaY = 0;
    return step;
  }

  /** Resets all held buttons, keys, virtual touches, and deltas (called on blur or unlock). */
  public resetState(): void {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.wheelDeltaY = 0;
    this.leftButtonDown = false;
    this.rightButtonDown = false;
    this.leftClickQueued = false;
    this.rightClickQueued = false;
    this.virtualMoveX = 0;
    this.virtualMoveZ = 0;
    this.virtualJumpDown = false;
    this.virtualSneakDown = false;
    this.virtualLeftDown = false;
    this.virtualRightDown = false;
  }

  private isTypingInInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const typing = this.isTypingInInput(e.target);

    // Always allow F3 (Debug) & F5 (Camera perspective) toggles cleanly even when unlocked,
    // preventing browser page refresh on F5 unless typing in a text field.
    if ((e.code === 'F3' || e.code === 'F5') && !typing) {
      e.preventDefault();
    }

    if (typing && e.code !== 'Escape') {
      return;
    }

    if (this.isPointerLocked() && GAME_PREVENT_DEFAULT_KEYS.has(e.code)) {
      e.preventDefault();
    }

    if (!e.repeat) {
      // Menu shortcuts are dispatched below, but gameplay must not replay them on resume.
      if (this.isGameplayActive()) {
        this.keysPressed.add(e.code);
      }
      for (const listener of this.keyDownListeners) {
        listener(e.code, e);
      }
    }
    this.keysDown.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private handleWindowBlur = (): void => {
    this.resetState();
  };

  private handlePointerLockChange = (): void => {
    const locked = this.isPointerLocked();
    if (!locked) {
      this.resetState();
    } else {
      // Clear any stale delta on freshly acquired lock
      this.mouseDeltaX = 0;
      this.mouseDeltaY = 0;
    }
    for (const listener of this.pointerLockListeners) {
      listener(locked);
    }
  };

  private handlePointerLockError = (): void => {
    // Reuse the unlock path so a rejected request leaves a visible resume action.
    if (!this.isGameplayActive()) this.handlePointerLockChange();
  };

  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.isPointerLocked()) return;
    const mx = e.movementX || 0;
    const my = e.movementY || 0;
    if (Math.abs(mx) <= MAX_MOUSE_DELTA_SPIKE && Math.abs(my) <= MAX_MOUSE_DELTA_SPIKE) {
      this.mouseDeltaX += mx;
      this.mouseDeltaY += my;
    }
  };

  private handleMouseDown = (e: MouseEvent): void => {
    if (!this.isPointerLocked()) return;
    if (e.button === 0) {
      this.leftButtonDown = true;
      this.leftClickQueued = true;
    } else if (e.button === 2) {
      this.rightButtonDown = true;
      this.rightClickQueued = true;
    }
  };

  private handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.leftButtonDown = false;
    } else if (e.button === 2) {
      this.rightButtonDown = false;
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    if (!this.isPointerLocked()) return;
    e.preventDefault();
    this.wheelDeltaY += e.deltaY;
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };
}
