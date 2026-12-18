import './style.css';
import { Game } from './core/Game';
import { DEFAULT_WORLD_ID } from './core/GameSession';
import { acquireWorldLock } from './storage/WorldLock';

declare global {
  interface Window {
    __webcraft?: Game;
  }
}

/** Full-screen blocking panel. Only its reload button accepts input. */
function showPanel(role: string, title: string, message: string): void {
  const root = document.getElementById('menu-root') ?? document.body;
  const panel = document.createElement('div');
  panel.dataset.role = role;
  panel.style.cssText = [
    'position:fixed',
    'inset:0',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'background:#161412',
    'color:#f2ece1',
    'font-family:system-ui,sans-serif',
    'padding:24px',
    'pointer-events:auto',
    'z-index:999',
  ].join(';');
  panel.innerHTML = `
    <div style="max-width:480px;padding:24px;border-radius:10px;border:1px solid #b87333;background:rgba(28,25,22,0.95);">
      <h2 style="margin:0 0 10px;color:#df9a57;"></h2>
      <pre style="margin:0 0 12px;padding:10px;border-radius:6px;background:#110f0d;color:#f2ece1;font-size:12px;overflow:auto;white-space:pre-wrap;"></pre>
      <button type="button" class="wc-btn wc-btn-primary">重新载入</button>
    </div>
  `;
  panel.querySelector('h2')!.textContent = title;
  panel.querySelector('pre')!.textContent = message;
  panel.querySelector('button')!.onclick = () => location.reload();
  root.appendChild(panel);
}

async function bootstrap(): Promise<void> {
  const canvasContainer = document.getElementById('canvas-container');
  const hudRoot = document.getElementById('hud-root');
  const debugRoot = document.getElementById('debug-root');
  const menuRoot = document.getElementById('menu-root');

  if (!canvasContainer || !hudRoot || !debugRoot || !menuRoot) {
    throw new Error('Missing required WebCraft DOM mount roots in index.html');
  }

  const lock = await acquireWorldLock(DEFAULT_WORLD_ID);
  if (!lock.acquired) {
    showPanel(
      'world-lock-conflict',
      '存档冲突：世界已在另一个页面中打开',
      'WebCraft 同一时间只允许一个页面写入存档。当前页面已锁定，不会读取或修改存档。\n'
        + '请回到已打开的页面继续游戏；关闭那个页面后，点击“重新载入”即可在这里接管。',
    );
    return;
  }

  const game = new Game({
    canvasContainer,
    hudRoot,
    debugRoot,
    menuRoot,
  });

  window.__webcraft = game;
  await game.init();
}

bootstrap().catch((err) => {
  console.error('[WebCraft] Fatal startup error:', err);
  showPanel('startup-error', 'WebCraft 初始化失败', String(err instanceof Error ? err.message : err));
});
