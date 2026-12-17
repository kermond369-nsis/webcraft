import { HudEventScope } from './HudEventScope';

export class HudNotifications {
  private readonly scope: HudEventScope;
  private readonly toastEl: HTMLDivElement;
  private toastTimer: number | null = null;

  constructor(root: HTMLElement, parentScope: HudEventScope) {
    this.scope = parentScope.createChild();

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'wc-toast';
    root.appendChild(this.toastEl);
  }

  public showToast(
    message: string,
    variant: 'info' | 'success' | 'error' = 'info',
    durationMs = 2600,
  ): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('success', 'error');
    if (variant !== 'info') {
      this.toastEl.classList.add(variant);
    }
    this.toastEl.classList.add('visible');

    if (this.toastTimer !== null) {
      this.scope.clearTimeout(this.toastTimer);
    }
    this.toastTimer = this.scope.scheduleTimeout(() => {
      this.toastEl.classList.remove('visible');
      this.toastTimer = null;
    }, durationMs);
  }

  public dispose(): void {
    this.scope.dispose();
    this.toastEl.remove();
  }
}
