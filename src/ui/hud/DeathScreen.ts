import { HudEventScope } from './HudEventScope';

export class DeathScreen {
  private readonly scope: HudEventScope;
  private readonly backdrop: HTMLDivElement;
  private readonly causeEl: HTMLDivElement;
  private readonly respawnBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly onRequestHide: () => void;
  private visible = false;
  private onRespawn: (() => void) | null = null;
  private onMainMenu: (() => void) | null = null;

  constructor(root: HTMLElement, parentScope: HudEventScope, onRequestHide: () => void) {
    this.scope = parentScope.createChild();
    this.onRequestHide = onRequestHide;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'wc-death-backdrop hidden';
    this.backdrop.dataset.role = 'death-screen';
    this.backdrop.innerHTML = `
      <div class="wc-death-card">
        <div class="wc-death-emblem" aria-hidden="true">
          <svg viewBox="0 0 36 36">
            <path d="M18 31.5L5.2 19C2.2 16 2.2 10.6 5.4 7.6 8.2 4.8 12.8 5 15.6 7.8L18 10.4l2.4-2.6c2.8-2.8 7.4-3 10.2-.2 3.2 3 3.2 8.4.2 11.4L18 31.5z" fill="rgba(180,38,38,0.28)" stroke="#e55a54" stroke-width="2"/>
            <path d="M18 10.4l-2.5 5.6 3.5 3-2.5 5.5 1.5 6" fill="none" stroke="#160c0c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <h2 class="wc-death-title">你死了！</h2>
        <div class="wc-death-cause" data-role="death-cause">你阵亡了</div>
        <div class="wc-death-actions">
          <button type="button" class="wc-btn wc-btn-respawn" data-role="death-respawn">重生</button>
          <button type="button" class="wc-btn wc-btn-death-menu" data-role="death-menu">返回主菜单</button>
        </div>
      </div>
    `;
    root.appendChild(this.backdrop);
    this.causeEl = this.backdrop.querySelector('[data-role="death-cause"]') as HTMLDivElement;
    this.respawnBtn = this.backdrop.querySelector('[data-role="death-respawn"]') as HTMLButtonElement;
    this.menuBtn = this.backdrop.querySelector('[data-role="death-menu"]') as HTMLButtonElement;

    this.scope.bind(this.respawnBtn, 'click', (e) => {
      e.stopPropagation();
      this.respawnBtn.disabled = true;
      this.respawnBtn.textContent = '重生中…';
      this.onRespawn?.();
    });
    this.scope.bind(this.menuBtn, 'click', (e) => {
      e.stopPropagation();
      const cb = this.onMainMenu;
      this.onRequestHide();
      cb?.();
    });
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public show(
    deathMessage: string,
    onRespawn: () => void,
    onMainMenu: () => void,
  ): void {
    this.onRespawn = onRespawn;
    this.onMainMenu = onMainMenu;
    this.respawnBtn.disabled = false;
    this.respawnBtn.textContent = '重生';
    this.causeEl.textContent = deathMessage || '你死了';

    if (!this.visible) {
      this.visible = true;
      this.backdrop.classList.remove('hidden');
    }
  }

  public hide(): boolean {
    if (!this.visible) return false;
    this.visible = false;
    this.onRespawn = null;
    this.onMainMenu = null;
    this.backdrop.classList.add('hidden');
    return true;
  }

  public dispose(): void {
    this.scope.dispose();
    this.backdrop.remove();
  }
}
