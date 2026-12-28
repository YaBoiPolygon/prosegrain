#!/usr/bin/env node
/**
 * Frame rate of the pool and typing delay with the pointer moving over the pool, with the pool resting, and with it off (reduced motion).
 * Usage: CHROMIUM_PATH=... node scripts/measure_pool.mjs <studio url>   (about 40 s; needs a real GPU)
 * Typing delay is Event Timing: from the key press to the next painted frame, in 8 ms steps.
 */
import os from "node:os";
import { chromium } from "playwright-core";

const url = process.argv[2] ?? "https://yaboipolygon.github.io/prosegrain/";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox", "--use-angle=gl-egl", "--ignore-gpu-blocklist"] });
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
const open = async (reducedMotion) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion });
  await page.addInitScript(() => {
    window.keys = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => e.name === "keydown" && window.keys.push(e.duration))).observe({ type: "event", durationThreshold: 16 });
    const draw = WebGL2RenderingContext.prototype.bindFramebuffer;
    window.frames = 0;
    WebGL2RenderingContext.prototype.bindFramebuffer = function (t, f) {
      if (f === null) window.frames++;
      return draw.call(this, t, f);
    };
  });
  await page.goto(url);
  await page.waitForSelector(".pool canvas[data-ready]", { timeout: 30000 });
  await page.waitForTimeout(1500);
  return page;
};
const type = async (page, wiggle) => {
  await page.focus("#draft-editor");
  if (!wiggle) await page.waitForTimeout(2600);
  await page.evaluate(() => (window.keys = []));
  for (let i = 0; i < 50; i++) {
    if (wiggle) await page.mouse.move(1000 + (i % 10) * 20, 300 + i * 4);
    await page.keyboard.press(i % 6 === 5 ? "Space" : "e");
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(300);
  const k = await page.evaluate(() => window.keys);
  const all = [...k, ...Array(Math.max(0, 50 - k.length)).fill(8)]; // the observer leaves out keys painted within 16 ms
  return { median: median(all), p95: p95(all), state: await page.getAttribute(".pool canvas", "data-state") };
};
console.log("load average", os.loadavg().map((n) => n.toFixed(1)).join(" "), "on", os.cpus().length, "threads");
const live = await open("no-preference");
await live.bringToFront();
const t0 = await live.evaluate(() => [performance.now(), window.frames]);
for (let i = 0; i < 40; i++) {
  await live.mouse.move(900 + 300 * Math.abs(Math.sin(i / 6)), 200 + i * 12);
  await live.waitForTimeout(100);
}
const t1 = await live.evaluate(() => [performance.now(), window.frames]);
console.log("pool frames per second", (((t1[1] - t0[1]) * 1000) / (t1[0] - t0[0])).toFixed(1), "state", await live.getAttribute(".pool canvas", "data-state"));
console.log("typing, pointer moving", await type(live, true));
console.log("typing, pool resting  ", await type(live, false));
await live.close();
const off = await open("reduce");
console.log("typing, pool off      ", await type(off, true));
await browser.close();
