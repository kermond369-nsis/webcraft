import * as THREE from 'three/webgpu';
import type { RenderStats } from '../core/types';

export interface RendererOptions {
  /** DOM element to mount the WebGPU/WebGL2 canvas inside. */
  container: HTMLElement;
  /** Vertical field of view in degrees (default 72). */
  fov?: number;
  /** Near clipping plane (default 0.1). */
  near?: number;
  /** Far clipping plane (default 380). */
  far?: number;
  /** Enable MSAA antialiasing (default true). */
  antialias?: boolean;
  /** Force WebGL2 backend even if WebGPU is available (default false). */
  forceWebGL?: boolean;
}

/**
 * Core WebCraft Three.js WebGPURenderer wrapper with automatic WebGL2 fallback,
 * clamped HiDPI scaling, viewport resize management, and per-frame render telemetry.
 */
export class Renderer {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  /** Dedicated transparent overlay scene rendered with fresh depth after the world (first-person viewmodel). */
  readonly overlayScene: THREE.Scene;
  /** Dedicated viewmodel perspective camera (fixed origin, near=0.02, far=12, independent of Spyglass FOV). */
  readonly overlayCamera: THREE.PerspectiveCamera;
  /** Controls whether the second-pass overlay scene renders on top of the world. */
  overlayVisible = true;
  renderer: THREE.WebGPURenderer;
  backendName: 'WebGPU' | 'WebGL2' = 'WebGL2';

  private readonly container: HTMLElement;
  private readonly antialias: boolean;
  private readonly forceWebGL: boolean;
  private initialized = false;
  private disposed = false;
  private worldDrawCalls = 0;
  private worldTriangles = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize: () => void;

  constructor(options: RendererOptions) {
    this.container = options.container;
    this.antialias = options.antialias ?? true;
    this.forceWebGL = options.forceWebGL ?? false;

    const { width, height } = this.measureContainer();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x8bc4e8);

    this.camera = new THREE.PerspectiveCamera(
      options.fov ?? 72,
      width / Math.max(1, height),
      options.near ?? 0.1,
      options.far ?? 380,
    );
    // Standard FPS camera rotation order (yaw around Y, then pitch around local X)
    this.camera.rotation.order = 'YXZ';

    this.overlayScene = new THREE.Scene();
    this.overlayScene.background = null;
    this.overlayScene.fog = null;

    this.overlayCamera = new THREE.PerspectiveCamera(
      70,
      width / Math.max(1, height),
      0.02,
      12,
    );
    this.overlayCamera.rotation.order = 'YXZ';

    this.renderer = this.createWebGPURenderer(this.forceWebGL);
    this.onWindowResize = () => this.resize();
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  private createWebGPURenderer(forceWebGL: boolean): THREE.WebGPURenderer {
    const renderer = new THREE.WebGPURenderer({
      antialias: this.antialias,
      powerPreference: 'high-performance',
      forceWebGL,
    });
    renderer.info.autoReset = false;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const { width, height } = this.measureContainer();
    renderer.setSize(width, height, false);
    this.styleCanvas(renderer.domElement);
    return renderer;
  }

  private styleCanvas(canvas: HTMLCanvasElement): void {
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.outline = 'none';
  }

  private measureContainer(): { width: number; height: number } {
    const width = Math.max(1, this.container.clientWidth || window.innerWidth || 1280);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight || 720);
    return { width, height };
  }

  /**
   * Initializes the GPU backend asynchronously.
   * Three.js WebGPURenderer automatically falls back to WebGL2Backend when
   * WebGPU is unavailable; we also catch unexpected adapter init failures and
   * explicitly retry with `forceWebGL: true` for resilient startup.
   */
  async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    try {
      await this.renderer.init();
    } catch (err) {
      if (this.disposed) return;
      if (this.forceWebGL) {
        throw err;
      }
      console.warn('[WebCraft] WebGPU init threw, retrying with WebGL2 fallback:', err);
      try {
        this.renderer.dispose();
      } catch {
        // Ignore partial dispose errors on failed init
      }
      this.renderer = this.createWebGPURenderer(true);
      await this.renderer.init();
    }

    if (this.disposed) return;
    const backend = this.renderer.backend as { isWebGPUBackend?: boolean } | null | undefined;
    this.backendName = backend?.isWebGPUBackend === true ? 'WebGPU' : 'WebGL2';

    // Mount canvas cleanly inside container
    if (this.renderer.domElement.parentElement !== this.container) {
      this.container.appendChild(this.renderer.domElement);
    }

    this.resize();
    window.addEventListener('resize', this.onWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    }

    this.initialized = true;
  }

  /** Updates renderer buffer resolution and camera aspect ratio to fit the container. */
  resize(explicitWidth?: number, explicitHeight?: number): void {
    if (this.disposed) return;
    const measured = this.measureContainer();
    const width = Math.max(1, Math.floor(explicitWidth ?? measured.width));
    const height = Math.max(1, Math.floor(explicitHeight ?? measured.height));

    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    this.overlayCamera.aspect = aspect;
    this.overlayCamera.updateProjectionMatrix();

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
  }

  /** Updates the camera far clip plane (e.g., when render distance changes). */
  setFarPlane(far: number): void {
    const clamped = Math.max(96, far);
    if (this.camera.far !== clamped) {
      this.camera.far = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Returns the current camera vertical field of view in degrees. */
  getFov(): number {
    return this.camera.fov;
  }

  /**
   * Updates the camera vertical field of view in degrees (clamped 10..110),
   * updating the projection matrix only when changed (used by Spyglass zoom).
   */
  setFov(fov: number): void {
    const clamped = Math.max(10, Math.min(110, fov));
    if (Math.abs(this.camera.fov - clamped) > 0.001) {
      this.camera.fov = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Toggles rendering of the second-pass viewmodel overlay scene. */
  setOverlayVisible(visible: boolean): void {
    this.overlayVisible = visible;
  }

  /** Updates the overlay camera vertical FOV in degrees (clamped 30..100). */
  setOverlayFov(fov: number): void {
    const clamped = Math.max(30, Math.min(100, fov));
    if (Math.abs(this.overlayCamera.fov - clamped) > 0.001) {
      this.overlayCamera.fov = clamped;
      this.overlayCamera.updateProjectionMatrix();
    }
  }

  /** Renders the main world scene, followed by the depth-cleared viewmodel overlay pass when active. */
  render(): void {
    if (!this.initialized || this.disposed) return;
    this.renderer.info.reset();
    this.renderer.autoClear = true;
    this.renderer.autoClearColor = true;
    this.renderer.autoClearDepth = true;
    this.renderer.render(this.scene, this.camera);
    this.worldDrawCalls = this.renderer.info.render.drawCalls;
    this.worldTriangles = this.renderer.info.render.triangles;

    if (this.overlayVisible && this.overlayScene.children.length > 0) {
      this.renderer.autoClearColor = false;
      this.renderer.autoClearDepth = true;
      this.renderer.render(this.overlayScene, this.overlayCamera);
      this.renderer.autoClearColor = true;
    }
  }

  /** Returns live per-frame telemetry for DebugOverlay (F3). */
  getRenderStats(): RenderStats {
    const renderInfo = this.renderer.info?.render;
    return {
      backend: this.backendName,
      drawCalls: renderInfo?.drawCalls ?? 0,
      triangles: renderInfo?.triangles ?? 0,
      worldDrawCalls: this.worldDrawCalls,
      worldTriangles: this.worldTriangles,
      overlayDrawCalls: renderInfo.drawCalls - this.worldDrawCalls,
      overlayTriangles: renderInfo.triangles - this.worldTriangles,
    };
  }

  /** Detaches DOM listeners and frees GPU context resources. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;

    window.removeEventListener('resize', this.onWindowResize);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    const canvas = this.renderer.domElement;
    if (canvas && canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }

    this.renderer.dispose();
  }
}
