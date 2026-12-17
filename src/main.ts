import './style.css';
import { Game } from './core/Game';

declare global {
  interface Window {
    __webcraft?: Game;
  }
}

async function bootstrap(): Promise<void> {
  const canvasContainer = document.getElementById('canvas-container');
  const hudRoot = document.getElementById('hud-root');
  const debugRoot = document.getElementById('debug-root');
  const menuRoot = document.getElementById('menu-root');

  if (!canvasContainer || !hudRoot || !debugRoot || !menuRoot) {
    throw new Error('Missing required WebCraft DOM mount roots in index.html');
  }

  const game = new Game({
    canvasContainer,
    hudRoot,
    debugRoot,
    menuRoot,
  });

  window.__webcraft = game;
  try {
    await game.init();
  } catch (error) {
    game.dispose();
    throw error;
  }
}

bootstrap().catch((err) => {
  console.error('[WebCraft] Fatal startup error:', err);
  const root = document.getElementById('menu-root') ?? document.body;
  const panel = document.createElement('div');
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
      <h2 style="margin:0 0 10px;color:#df9a57;">WebCraft 初始化失败</h2>
      <pre style="margin:0 0 12px;padding:10px;border-radius:6px;background:#110f0d;color:#f2ece1;font-size:12px;overflow:auto;"></pre>
      <button type="button" class="wc-btn wc-btn-primary">重新载入</button>
    </div>
  `;
  panel.querySelector('pre')!.textContent = String(err instanceof Error ? err.message : err);
  panel.querySelector('button')!.onclick = () => location.reload();
  root.appendChild(panel);
});
