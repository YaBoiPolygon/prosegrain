import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  NoBlending,
  OneFactor,
  PerspectiveCamera,
  RGBAFormat,
  RawShaderMaterial,
  RepeatWrapping,
  Scene,
  Texture,
  TextureLoader,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  WebGLRenderer,
  type IUniform,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import skyUrl from "./assets/sky.webp";
import stoneUrl from "./assets/stone.webp";
import blockUrl from "./assets/type-block.glb?url";
import { CAUSTIC_FRAG, CAUSTIC_VERT, FULLSCREEN_VERT, SIM_FRAG, VIEW_FRAG } from "./shaders";

/** Where things sit, in CSS pixels of the canvas. The page decides; the scene follows. */
export interface PoolLayout {
  /** Left lip of the pool at mid-height, or null when the pool runs off the left side. */
  left: number | null;
  /** Far lip, or null when it runs off the top. */
  top: number | null;
  /** Near lip, or null when it runs off the bottom. */
  bottom: number | null;
  right?: number | null;
  /** Centre of the type block and its size relative to the default. */
  block: { x: number; y: number; scale: number } | null;
}

/** Matches the sun in tools/blender/type_block.py (Blender y = -z). */
const SUN = new Vector3(-0.5, 0.76, -0.42).normalize();
const LEVEL = -0.34;
const DEPTH = 2.3;
const CELL = 0.05;
const FRAME_MS = 1000 / 30;
const STEP_S = 1 / 60;

type Push = { a: Vector2; b: Vector2; radius: number; strength: number };

export class PoolScene {
  private renderer: WebGLRenderer;
  private camera = new PerspectiveCamera(28, 1, 1, 80);
  private view = new Scene();
  private pass = new Scene();
  private causticScene = new Scene();
  private quad: Mesh<BufferGeometry, RawShaderMaterial>;
  private sim!: [WebGLRenderTarget, WebGLRenderTarget];
  private caustic!: WebGLRenderTarget;
  private simMat: RawShaderMaterial;
  private causticMat: RawShaderMaterial;
  private viewMat: RawShaderMaterial;
  private block: Mesh | null = null;
  private pushes: Push[] = [];
  private shared: Record<string, IUniform> = {
    uTime: { value: 40 },
    uSim: { value: null },
    uDomain: { value: new Vector4(0, 0, 1, 1) },
    uTexel: { value: new Vector2(1, 1) },
    uSun: { value: SUN },
    uDepth: { value: DEPTH },
  };
  private width = 1;
  private height = 1;
  private pixelRatio: number;
  private layout: PoolLayout | null = null;
  private raf = 0;
  private last = 0;
  private lastTick = 0;
  private want = false;
  private pace = 0;
  private slow = 0;
  private frames = 0;
  private disposed = false;
  /** Set when the device cannot keep up; the pool is then a still picture. */
  still = false;
  onStill: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, context: WebGL2RenderingContext) {
    this.renderer = new WebGLRenderer({ canvas, context });
    if (!this.renderer.extensions.has("EXT_color_buffer_float") && !this.renderer.extensions.has("EXT_color_buffer_half_float")) {
      this.renderer.dispose();
      throw new Error("no float render targets");
    }
    this.renderer.autoClear = false;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    const tri = new BufferGeometry();
    tri.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const make = (vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>) =>
      new RawShaderMaterial({ glslVersion: GLSL3, vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: NoBlending });

    this.simMat = make(FULLSCREEN_VERT, SIM_FRAG, {
      uSim: this.shared.uSim!, uTexel: this.shared.uTexel!, uSize: { value: new Vector2() },
      uPush: { value: new Vector4() }, uPushAmt: { value: new Vector2(1, 0) },
    });
    this.causticMat = make(CAUSTIC_VERT, CAUSTIC_FRAG, { ...this.shared, uLit: { value: new Vector4() } });
    Object.assign(this.causticMat, { blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor, side: 2 });
    this.viewMat = make(FULLSCREEN_VERT, VIEW_FRAG, {
      ...this.shared, uUnproject: { value: null }, uEye: { value: this.camera.position }, uPool: { value: new Vector4() },
      uLevel: { value: LEVEL }, uCaustic: { value: null }, uStone: { value: null }, uSky: { value: null },
      uBox: { value: new Vector3() }, uBoxHalf: { value: new Vector3() },
    });
    this.quad = new Mesh(tri, this.simMat);
    this.quad.frustumCulled = false;
    this.pass.add(this.quad);
    const ground = new Mesh(tri, this.viewMat);
    ground.frustumCulled = false;
    ground.renderOrder = -1;
    this.view.add(ground);
    const net = new Mesh(gridGeometry(120, 150), this.causticMat);
    net.frustumCulled = false;
    this.causticScene.add(net);
  }

  async load(): Promise<void> {
    const tex = new TextureLoader();
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const [stone, sky, glb] = await Promise.all([tex.loadAsync(stoneUrl), tex.loadAsync(skyUrl), loader.loadAsync(blockUrl)]);
    if (this.disposed) return;
    const repeat = (t: Texture) => {
      t.wrapS = t.wrapT = RepeatWrapping;
      t.minFilter = LinearMipmapLinearFilter;
      return t;
    };
    this.viewMat.uniforms.uStone!.value = repeat(stone);
    this.viewMat.uniforms.uSky!.value = repeat(sky);
    glb.scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const map = (m.material as MeshBasicMaterial).map;
      if (map) map.anisotropy = 4;
      m.material = new MeshBasicMaterial({ map, color: 0xd6cfc9 });
      this.block = m;
    });
    if (this.block) this.view.add(glb.scene);
    // Let the driver link the shaders off the main thread before anything is drawn.
    for (const scene of [this.view, this.causticScene, this.pass]) await this.renderer.compileAsync(scene, this.camera);
  }

  /** CSS pixel -> point on a horizontal plane. */
  private ground(x: number, y: number, h = 0): Vector2 {
    const v = new Vector3((x / this.width) * 2 - 1, 1 - (y / this.height) * 2, 0.5).unproject(this.camera).sub(this.camera.position);
    const t = (h - this.camera.position.y) / v.y;
    return new Vector2(this.camera.position.x + v.x * t, this.camera.position.z + v.z * t);
  }

  resize(width: number, height: number, layout: PoolLayout): void {
    this.width = width;
    this.height = height;
    this.layout = layout;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    const tilt = (27 * Math.PI) / 180;
    const dist = 5 / Math.tan((14 * Math.PI) / 180);
    this.camera.aspect = width / height;
    this.camera.position.set(0, dist * Math.cos(tilt), dist * Math.sin(tilt));
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.viewMat.uniforms.uUnproject!.value = this.camera.matrixWorld.clone().multiply(this.camera.projectionMatrixInverse);

    // Visible water, seen at the depth of the floor, decides how much is simulated.
    const c = [this.ground(0, 0, -DEPTH), this.ground(width, 0, -DEPTH), this.ground(0, height, -DEPTH), this.ground(width, height, -DEPTH)];
    const OFF = 60;
    const mid = height / 2;
    const x0 = layout.left === null ? -OFF : this.ground(layout.left, mid).x;
    const x1 = layout.right == null ? OFF : this.ground(layout.right, mid).x;
    const z0 = layout.top === null ? -OFF : this.ground(width / 2, layout.top).y;
    const z1 = layout.bottom === null ? OFF : this.ground(width / 2, layout.bottom).y;
    (this.viewMat.uniforms.uPool!.value as Vector4).set(x0, z0, x1, z1);
    const lx = Math.max(x0, Math.min(...c.map((v) => v.x)) - 1.2);
    const hx = Math.min(x1, Math.max(...c.map((v) => v.x)) + 0.6);
    const lz = Math.max(z0, Math.min(...c.map((v) => v.y)) - 1.2);
    const hz = Math.min(z1, Math.max(...c.map((v) => v.y)) + 0.6);
    const sx = Math.max(1, hx - lx);
    const sz = Math.max(1, hz - lz);
    const nx = Math.min(256, Math.round(sx / CELL));
    const nz = Math.min(256, Math.round(sz / CELL));
    (this.shared.uDomain!.value as Vector4).set(lx, lz, sx, sz);
    (this.shared.uTexel!.value as Vector2).set(1 / nx, 1 / nz);
    (this.simMat.uniforms.uSize!.value as Vector2).set(sx, sz);
    const dx = (-LEVEL * -SUN.x) / SUN.y; // the lip shades the first strip of water
    const dz = (-LEVEL * -SUN.z) / SUN.y;
    (this.causticMat.uniforms.uLit!.value as Vector4).set(lx + dx, lz + dz, sx - dx, sz - dz);

    this.sim?.forEach((t) => t.dispose());
    this.caustic?.dispose();
    const target = (w: number, h: number, type?: typeof HalfFloatType) =>
      new WebGLRenderTarget(w, h, { type: type ?? undefined, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
    this.sim = [target(nx, nz, HalfFloatType), target(nx, nz, HalfFloatType)];
    const k = 640 / Math.max(sx, sz);
    this.caustic = target(Math.round(sx * k), Math.round(sz * k));
    for (const t of this.sim) {
      this.renderer.setRenderTarget(t);
      this.renderer.clear();
    }
    this.shared.uSim!.value = this.sim[0].texture;

    const half = this.viewMat.uniforms.uBoxHalf!.value as Vector3;
    if (this.block && layout.block) {
      const { x, y, scale } = layout.block;
      const at = this.ground(x, y);
      const turn = -0.2;
      const root = this.block.parent && this.block.parent !== this.view ? this.block.parent : this.block;
      root.visible = true;
      root.position.set(at.x, 0, at.y);
      root.rotation.y = turn;
      root.scale.setScalar(scale);
      half.set(0.68 * scale, 0.53 * scale, 0.85 * scale);
      (this.viewMat.uniforms.uBox!.value as Vector3).set(at.x, at.y, turn);
    } else {
      half.setScalar(0);
      if (this.block?.parent) this.block.parent.visible = false;
    }
    if (!this.want || this.still) this.render();
  }

  private render(): void {
    if (!this.viewMat.uniforms.uStone!.value || !this.caustic) return;
    this.renderer.setRenderTarget(this.caustic);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear();
    this.renderer.render(this.causticScene, this.camera);
    this.viewMat.uniforms.uCaustic!.value = this.caustic.texture;
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.view, this.camera);
  }

  private step(): void {
    const push = this.pushes.shift();
    const amt = this.simMat.uniforms.uPushAmt!.value as Vector2;
    if (push) {
      const d = this.shared.uDomain!.value as Vector4;
      (this.simMat.uniforms.uPush!.value as Vector4).set(push.a.x - d.x, push.a.y - d.y, push.b.x - d.x, push.b.y - d.y);
      amt.set(push.radius, push.strength);
    } else amt.set(1, 0);
    this.shared.uSim!.value = this.sim[0].texture;
    this.quad.material = this.simMat;
    this.renderer.setRenderTarget(this.sim[1]);
    this.renderer.render(this.pass, this.camera);
    this.sim.reverse();
    this.shared.uSim!.value = this.sim[0].texture;
  }

  /** Pointer path in CSS pixels. */
  stroke(ax: number, ay: number, bx: number, by: number, strength = 0.016): void {
    if (!this.want || this.still || this.pushes.length > 5) return;
    this.pushes.push({ a: this.ground(ax, ay, LEVEL), b: this.ground(bx, by, LEVEL), radius: 0.2, strength });
  }

  /** One long swell that leaves the lip and crosses the pool. */
  wave(): void {
    if (this.still) return;
    const p = this.viewMat.uniforms.uPool!.value as Vector4;
    const d = this.shared.uDomain!.value as Vector4;
    const a = this.layout?.left === null ? new Vector2(d.x, d.y + d.w) : new Vector2(p.x, d.y);
    const b = this.layout?.left === null ? new Vector2(d.x + d.z, d.y + d.w) : new Vector2(p.x, d.y + d.w);
    for (let i = 0; i < 9; i++) this.pushes.push({ a, b, radius: 0.55, strength: 0.011 * Math.sin((Math.PI * (i + 0.5)) / 9) });
  }

  /** Runs or eases to a stop. Stopping keeps the last picture on screen. */
  run(on: boolean): void {
    this.want = on;
    if (on && !this.still && !this.raf && !this.disposed) {
      this.last = this.lastTick = performance.now();
      this.slow = 0;
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  /** Stops at once, for work that needs the machine. */
  halt(): void {
    this.want = false;
    this.pace = 0;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick = (now: number): void => {
    this.raf = requestAnimationFrame(this.tick);
    if (now - this.last < FRAME_MS - 4) return;
    const gap = now - this.last;
    this.last = now;
    this.watch(gap);
    if (this.still) return;
    this.pace += ((this.want ? 1 : 0) - this.pace) * 0.12;
    if (!this.want && this.pace < 0.02) {
      this.halt();
      return;
    }
    this.shared.uTime!.value = (this.shared.uTime!.value as number) + Math.min(gap, 60) * 0.001 * this.pace;
    const steps = this.pace > 0.3 ? Math.min(3, Math.max(1, Math.round((now - this.lastTick) / 1000 / STEP_S))) : 0;
    this.lastTick = now;
    for (let i = 0; i < steps; i++) this.step();
    this.render();
    this.frames++;
  };

  /** Two seconds under ~20 fps: first draw fewer pixels, then settle on one sharp still frame. */
  private watch(gap: number): void {
    if (gap > 1000) return;
    this.slow = Math.max(0, this.slow + (gap > 52 ? gap : -gap * 1.5));
    if (this.slow < 2000) return;
    this.slow = 0;
    if (this.pixelRatio > 0.75 && this.layout) {
      this.pixelRatio = Math.max(0.75, this.pixelRatio * 0.75);
      this.resize(this.width, this.height, this.layout);
    } else {
      this.still = true;
      this.halt();
      this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5); // a single frame can afford to be sharp
      if (this.layout) this.resize(this.width, this.height, this.layout);
      this.onStill?.();
    }
  }

  /** Another try after the watchdog stopped it, at the reduced resolution. */
  revive(): void {
    if (this.disposed || !this.layout) return;
    this.pixelRatio = Math.min(this.pixelRatio, 0.75);
    this.still = false;
    this.resize(this.width, this.height, this.layout);
  }

  stats(): { frames: number; pixelRatio: number; running: boolean; still: boolean } {
    return { frames: this.frames, pixelRatio: this.pixelRatio, running: this.raf !== 0, still: this.still };
  }

  dispose(): void {
    this.disposed = true;
    this.halt();
    this.sim?.forEach((t) => t.dispose());
    this.caustic?.dispose();
    this.renderer.dispose();
  }
}

function gridGeometry(nx: number, ny: number): BufferGeometry {
  const pos = new Float32Array((nx + 1) * (ny + 1) * 3);
  const idx = new Uint16Array(nx * ny * 6);
  let k = 0;
  for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++, k += 3) pos.set([x / nx, y / ny, 0], k);
  k = 0;
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++, k += 6) {
      const a = y * (nx + 1) + x;
      idx.set([a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1], k);
    }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  return g;
}
