#!/usr/bin/env node
/** Photographs the running pool for the static posters. Usage: node tools/pool-posters.mjs <studio url>  (needs a real GPU, CHROMIUM_PATH and ffmpeg) */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const url = process.argv[2] ?? "http://localhost:5199/prosegrain/";
const out = new URL("../apps/studio/src/pool/assets/", import.meta.url).pathname;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pool-"));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox", "--use-angle=gl-egl", "--ignore-gpu-blocklist"],
});
for (const [name, width, height, dpr] of [["poster-wide", 1440, 900, 1], ["poster-tall", 430, 800, 1.5]]) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
  await page.goto(url);
  await page.waitForSelector(".pool canvas[data-ready]", { timeout: 20000 });
  await page.addStyleTag({ content: ".app-root{visibility:hidden}.pool{mask:none!important}" });
  await page.waitForTimeout(1500);
  const png = path.join(tmp, `${name}.png`);
  await page.screenshot({ path: png });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", png, "-c:v", "libwebp", "-quality", "62", path.join(out, `${name}.webp`)]);
  await page.close();
}
await browser.close();
fs.rmSync(tmp, { recursive: true });
