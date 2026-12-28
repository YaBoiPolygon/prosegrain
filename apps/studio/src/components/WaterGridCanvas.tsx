import React, { useEffect, useRef } from "react";

export interface WaterGridCanvasProps {
  /** Pauses animation loop (e.g., while local generation is running). */
  paused?: boolean;
  /** Disables the canvas entirely so the app runs on pure CSS fallback. */
  disabled?: boolean;
}

/**
 * Quiet decorative perspective water grid with a slow shallow ripple.
 * - Isolated from hit testing (`pointer-events: none`) and accessibility tree (`aria-hidden`).
 * - Honors `prefers-reduced-motion: reduce` with a single crisp static frame.
 * - Pauses automatically when the tab is hidden or when `paused` is true.
 * - Caps DPR (<= 1.5) and frame rate (~24 fps) to stay lightweight on older integrated GPUs.
 */
export function WaterGridCanvas({ paused = false, disabled = false }: WaterGridCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motionQuery.matches;

    let width = 0;
    let height = 0;
    let rafId: number | null = null;
    let lastFrameTime = 0;
    let phase = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = Math.min(window.innerWidth, 1920);
      height = Math.min(window.innerHeight, 1200);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = (t: number, animateRipple: boolean) => {
      ctx.clearRect(0, 0, width, height);

      const horizonY = Math.round(height * 0.38);
      const vpX = width * 0.5;
      const planeH = height - horizonY;

      // Soft overhead light reflection pool above and across the horizon
      const skyGlow = ctx.createRadialGradient(
        vpX,
        horizonY * 0.42,
        10,
        vpX,
        horizonY * 0.6,
        Math.max(width * 0.52, 420)
      );
      skyGlow.addColorStop(0, "rgba(154, 206, 238, 0.12)");
      skyGlow.addColorStop(0.45, "rgba(86, 138, 184, 0.05)");
      skyGlow.addColorStop(1, "rgba(6, 10, 20, 0)");
      ctx.fillStyle = skyGlow;
      ctx.fillRect(0, 0, width, horizonY + 120);

      // Subtle horizon shimmer reflected on the shallow water plane
      const waterReflect = ctx.createRadialGradient(
        vpX,
        horizonY + 18,
        12,
        vpX,
        horizonY + planeH * 0.22,
        Math.max(width * 0.42, 340)
      );
      waterReflect.addColorStop(0, "rgba(164, 214, 244, 0.11)");
      waterReflect.addColorStop(0.55, "rgba(92, 146, 194, 0.035)");
      waterReflect.addColorStop(1, "rgba(5, 9, 18, 0)");
      ctx.fillStyle = waterReflect;
      ctx.fillRect(0, horizonY - 2, width, planeH + 2);

      // Quiet horizon line
      const horizonGrad = ctx.createLinearGradient(0, horizonY, width, horizonY);
      horizonGrad.addColorStop(0, "rgba(148, 194, 228, 0)");
      horizonGrad.addColorStop(0.5, "rgba(166, 212, 240, 0.24)");
      horizonGrad.addColorStop(1, "rgba(148, 194, 228, 0)");
      ctx.strokeStyle = horizonGrad;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, horizonY + 0.5);
      ctx.lineTo(width, horizonY + 0.5);
      ctx.stroke();

      // Shallow ripple displacement helper (zero displacement in static/reduced-motion mode)
      const ripple = (nx: number, depth: number): number => {
        if (!animateRipple) return 0;
        const amp = (1.6 + depth * 5.2) * (1 - Math.abs(nx) * 0.28);
        return (
          Math.sin(depth * 7.5 - t * 0.85 + nx * 2.1) * amp * 0.62 +
          Math.cos(depth * 4.2 - t * 0.52 - nx * 3.0) * amp * 0.38
        );
      };

      // Perspective horizontal depth lines
      const rowCount = 15;
      const sampleSteps = 22;
      for (let r = 1; r <= rowCount; r++) {
        const u = r / rowCount;
        // Perspective foreshortening: tighter near horizon, wider toward viewer
        const depth = Math.pow(u, 2.15);
        const baseY = horizonY + depth * planeH;
        const alpha = 0.055 + depth * 0.135;

        ctx.strokeStyle = `rgba(154, 198, 232, ${alpha.toFixed(3)})`;
        ctx.lineWidth = depth > 0.55 ? 1 : 0.75;
        ctx.beginPath();

        for (let s = 0; s <= sampleSteps; s++) {
          const sx = s / sampleSteps;
          const x = sx * width;
          const nx = (sx - 0.5) * 2;
          const dy = ripple(nx, depth);
          const y = baseY + dy;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Perspective radial longitude lines receding to vanishing point
      const halfCols = 9;
      const spreadBottom = Math.max(width * 1.45, 1300);
      const verticalSteps = 14;
      for (let c = -halfCols; c <= halfCols; c++) {
        const frac = c / halfCols;
        const bottomX = vpX + frac * (spreadBottom * 0.5);
        const centerProximity = 1 - Math.min(1, Math.abs(frac));
        const alpha = 0.048 + centerProximity * 0.105;

        ctx.strokeStyle = `rgba(150, 196, 230, ${alpha.toFixed(3)})`;
        ctx.lineWidth = Math.abs(c) <= 2 ? 0.95 : 0.75;
        ctx.beginPath();

        for (let s = 0; s <= verticalSteps; s++) {
          const u = s / verticalSteps;
          const depth = Math.pow(u, 1.85);
          const xBase = vpX + (bottomX - vpX) * depth;
          const yBase = horizonY + depth * planeH;
          const nx = ((xBase / Math.max(1, width)) - 0.5) * 2;
          const dx = ripple(nx, depth) * 0.35;
          const dy = ripple(nx, depth) * 0.5;
          if (s === 0) ctx.moveTo(xBase, horizonY);
          else ctx.lineTo(xBase + dx, yBase + dy);
        }
        ctx.stroke();
      }

      // Soft bottom & edge vignette so foreground copy and editor stay calm and legible
      const vignette = ctx.createLinearGradient(0, horizonY - 24, 0, height);
      vignette.addColorStop(0, "rgba(6, 10, 19, 0)");
      vignette.addColorStop(0.35, "rgba(6, 10, 19, 0.18)");
      vignette.addColorStop(1, "rgba(5, 8, 16, 0.70)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, horizonY - 24, width, height - horizonY + 24);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      if (document.hidden || paused || reducedMotion) {
        stopLoop();
        return;
      }
      // Cap render rate to ~24 fps (42 ms) for low GPU/CPU overhead
      if (now - lastFrameTime >= 42) {
        const dt = lastFrameTime === 0 ? 0.04 : Math.min(0.1, (now - lastFrameTime) / 1000);
        phase += dt;
        lastFrameTime = now;
        drawFrame(phase, true);
      }
      rafId = requestAnimationFrame(tick);
    };

    const startOrRenderStatic = () => {
      stopLoop();
      resize();
      if (reducedMotion || paused || document.hidden) {
        drawFrame(phase, false);
        return;
      }
      drawFrame(phase, true);
      lastFrameTime = 0;
      rafId = requestAnimationFrame(tick);
    };

    const onResize = () => {
      resize();
      drawFrame(phase, !reducedMotion && !paused);
    };

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startOrRenderStatic();
    };

    const onMotionChange = (ev: MediaQueryListEvent) => {
      reducedMotion = ev.matches;
      startOrRenderStatic();
    };

    startOrRenderStatic();
    window.addEventListener("resize", onResize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    motionQuery.addEventListener("change", onMotionChange);

    return () => {
      stopLoop();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      motionQuery.removeEventListener("change", onMotionChange);
    };
  }, [paused, disabled]);

  if (disabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className="water-grid-canvas"
      aria-hidden="true"
      data-testid="water-grid-canvas"
    />
  );
}
