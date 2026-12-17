type TimerHandle = number;

export class HudEventScope {
  private readonly cleanups = new Set<() => void>();
  private readonly children = new Set<HudEventScope>();
  private readonly timers = new Set<TimerHandle>();
  private parentChildren: Set<HudEventScope> | null = null;
  private disposed = false;

  public createChild(): HudEventScope {
    const child = new HudEventScope();
    if (this.disposed) {
      child.dispose();
      return child;
    }
    this.children.add(child);
    child.parentChildren = this.children;
    return child;
  }

  public bind<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): () => void;
  public bind(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): () => void;
  public bind(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): () => void {
    if (this.disposed) return () => {};

    target.addEventListener(type, listener, options);
    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      target.removeEventListener(type, listener, options);
      this.cleanups.delete(cleanup);
    };
    this.cleanups.add(cleanup);
    return cleanup;
  }

  public scheduleTimeout(handler: () => void, delayMs: number): TimerHandle {
    if (this.disposed) return -1;
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      handler();
    }, delayMs);
    this.timers.add(timer);
    return timer;
  }

  public clearTimeout(timer: TimerHandle | null): void {
    if (timer === null || timer < 0) return;
    window.clearTimeout(timer);
    this.timers.delete(timer);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const timer of this.timers) {
      window.clearTimeout(timer);
    }
    this.timers.clear();

    for (const cleanup of Array.from(this.cleanups).reverse()) {
      cleanup();
    }
    this.cleanups.clear();

    for (const child of Array.from(this.children)) {
      child.dispose();
    }
    this.children.clear();
    this.parentChildren?.delete(this);
    this.parentChildren = null;
  }
}
