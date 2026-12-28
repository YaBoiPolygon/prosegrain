import { useEffect, useRef } from "react";
import type { PoolLayout, PoolScene } from "./poolScene";
import posterWide from "./assets/poster-wide.webp";
import posterTall from "./assets/poster-tall.webp";

const WIDE = "(min-width: 1000px)";
/** A text field in use, or nobody at the pointer: let the water settle. */
const FIELD_QUIET_MS = 2000;
const KEY_QUIET_MS = 1500;
const IDLE_MS = 60_000;
const RETRY_MS = 20_000;

const isField = (el: Element | null) =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "button", "file"].includes(el.type));

/**
 * The pool behind the page. Purely decorative: it never receives events, holds no app state, and looks after itself.
 * It shows a poster until three.js has loaded and drawn, and keeps the poster if WebGL2 is missing or emulated.
 */
export function PoolBackdrop({ paused, finished, block }: { paused: boolean; finished: number; block: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lipRef = useRef<HTMLElement | null>(null);
  const sceneRef = useRef<PoolScene | null>(null);
  const pausedRef = useRef(paused);
  const updateRef = useRef<() => void>(() => {});
  const blockRef = useRef(block);
  const placeRef = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const wide = window.matchMedia(WIDE);
    let scene: PoolScene | null = null;
    let gone = false;
    let onScreen = true;
    let lastMove = performance.now();
    let lastKey = -Infinity;
    let from: { x: number; y: number } | null = null;
    let timer = 0;
    let retry = 0;
    let retries = 0;

    const layout = (): PoolLayout => (blockRef.current ? withBlock() : { ...withBlock(), block: null });
    const withBlock = (): PoolLayout => {
      const w = canvas.clientWidth;
      const lip = lipRef.current!;
      if (wide.matches)
        return { left: lip.offsetLeft, top: lip.offsetTop, bottom: null, block: { x: lip.offsetLeft - 96, y: 152, scale: Math.min(0.9, 720 / canvas.clientHeight) } };
      const px = canvas.clientHeight / 844;
      return { left: null, top: null, bottom: lip.offsetTop, block: { x: w - Math.max(56, w * 0.085), y: 152, scale: 0.56 / px } };
    };
    const place = () => scene?.resize(canvas.clientWidth, canvas.clientHeight, layout());
    placeRef.current = place;

    /** Decides from scratch whether the water should be moving, and when to ask again. */
    const update = () => {
      clearTimeout(timer);
      if (!scene) return;
      const quiet = performance.now() - lastMove;
      const limit = isField(document.activeElement) ? FIELD_QUIET_MS : IDLE_MS;
      if (pausedRef.current || document.hidden) scene.halt();
      else scene.run(!still.matches && onScreen && quiet < limit);
      canvas.dataset.state = scene.still || still.matches ? "still" : pausedRef.current || document.hidden || !onScreen || quiet >= limit ? "resting" : "moving";
      if (quiet < limit) timer = window.setTimeout(update, limit - quiet + 20);
    };
    updateRef.current = update;

    const onMove = (e: PointerEvent) => {
      if (performance.now() - lastKey < KEY_QUIET_MS && isField(document.activeElement)) return;
      const resting = performance.now() - lastMove > FIELD_QUIET_MS;
      lastMove = performance.now();
      if (resting || canvas.dataset.state !== "moving") update();
      const box = canvas.getBoundingClientRect();
      const to = { x: e.clientX - box.left, y: e.clientY - box.top };
      if (from) {
        const d = Math.hypot(to.x - from.x, to.y - from.y);
        if (d < 7) return;
        if (d < 260) scene?.stroke(from.x, from.y, to.x, to.y, Math.min(0.02, 0.006 + d * 0.0003));
      }
      from = to;
    };
    const onDown = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      from = { x, y };
      lastMove = performance.now();
      update();
      scene?.stroke(x, y, x + 1, y, 0.045);
    };
    /** Writing gets the whole machine: the first key stops the water. */
    const onKey = () => {
      lastKey = performance.now();
      if (!isField(document.activeElement) || canvas.dataset.state !== "moving") return;
      lastMove = -Infinity;
      scene?.halt();
      update();
    };
    const passive = { passive: true } as const;
    const resize = new ResizeObserver(place);
    const seen = new IntersectionObserver(([e]) => {
      onScreen = e!.isIntersecting;
      update();
    });

    const start = async () => {
      // An emulated GPU would steal the processor from typing: ask for a real one or keep the poster.
      const context = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: true, stencil: false, failIfMajorPerformanceCaveat: true, powerPreference: "low-power" });
      if (!context) return;
      while (isField(document.activeElement) && !gone) await new Promise((r) => setTimeout(r, 1000)); // someone is already writing
      const { PoolScene } = await import("./poolScene");
      if (gone) return;
      const s = new PoolScene(canvas, context);
      sceneRef.current = s;
      await s.load();
      if (gone) return;
      scene = s;
      s.onStill = () => {
        update();
        if (retries++ < 2) retry = window.setTimeout(() => {
          s.revive();
          update();
        }, RETRY_MS); // it may only have been a busy moment
      };
      place();
      canvas.dataset.ready = "";
      update();
      resize.observe(canvas);
      seen.observe(canvas);
      window.addEventListener("pointermove", onMove, passive);
      window.addEventListener("pointerdown", onDown, passive);
      window.addEventListener("keydown", onKey, passive);
      window.addEventListener("focusin", update, passive);
      document.addEventListener("visibilitychange", update);
      still.addEventListener("change", update);
      canvas.addEventListener("webglcontextlost", () => {
        delete canvas.dataset.ready;
        s.halt();
        scene = null;
      });
    };
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 300));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const job = idle(() => void start().catch(() => {}), { timeout: 2000 });

    return () => {
      gone = true;
      cancel(job);
      clearTimeout(timer);
      clearTimeout(retry);
      resize.disconnect();
      seen.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focusin", update);
      document.removeEventListener("visibilitychange", update);
      still.removeEventListener("change", update);
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    updateRef.current();
  }, [paused]);

  useEffect(() => {
    if (blockRef.current === block) return;
    blockRef.current = block;
    placeRef.current();
  }, [block]);

  useEffect(() => {
    if (finished > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) sceneRef.current?.wave();
  }, [finished]);

  return (
    <div className="pool" aria-hidden="true">
      <style>{`.pool{background-image:url(${posterWide})}@media (max-width:999px){.pool{background-image:url(${posterTall})}}`}</style>
      <canvas ref={canvasRef} />
      <i ref={lipRef} className="pool-lip" />
    </div>
  );
}
