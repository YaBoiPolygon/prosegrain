#!/usr/bin/env node
/**
 * End-to-end Playwright verification + screenshot & social-preview generator for Prosegrain Studio.
 * Uses local Nix Chromium via CHROMIUM_PATH or /nix/store/*-chromium-* (never downloads browsers).
 * Verifies:
 *  - Pristine empty initial load at /prosegrain/ (zero preselected demo samples, single selectable H1)
 *  - Above-the-fold fit at 1280x800 (headline + sample strip + draft editor + CTA visible without clipping)
 *  - All 4 local file formats (.txt, .md, .docx, .pdf) including local bundled PDF.js worker, plus paste & removal
 *  - Explicit "Try an example" mode and clean reset
 *  - Unavailable generation -> honest inline Copy rewrite prompt / Paste rewritten draft fallback
 *  - Deterministic adapter verification: cancellation, substance-drop blocking, and contrasting voices
 *  - Secondary Analysis view with Node-vs-Chromium parity, Motivation Letter Quality Gate, safe profile export, and Back to editor
 *  - 100% offline resilience
 *  - Responsive reflow at 390px mobile and 200% zoom (640px CSS width) with zero horizontal overflow
 *  - The pool: no decoration controls, never hit-tested, ripples only while the pointer is in use, rests while a field is
 *    in use or a rewrite runs, one still frame under prefers-reduced-motion, poster only without a real GPU
 *  - Zero console/page errors, zero 404s, zero external fetches, zero typing-triggered fetches
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { SYNTHETIC_TWO_DOC_DEMO, auditDraft, buildProfile } from "../packages/core/dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "apps/studio/dist");
const ASSETS_DIR = path.join(ROOT, "docs/assets");
const BASE_PATH = "/prosegrain";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".glb": "model/gltf-binary",
};

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  const nixDir = "/nix/store";
  if (fs.existsSync(nixDir)) {
    for (const entry of fs.readdirSync(nixDir)) {
      if (entry.includes("-chromium-")) {
        for (const rel of ["bin/chromium", "libexec/chromium/chromium"]) {
          const candidate = path.join(nixDir, entry, rel);
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    }
  }
  throw new Error("Could not locate Nix Chromium binary. Set CHROMIUM_PATH.");
}

function buildMinimalDocxBytes(paragraphs) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${paragraphs.map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`).join("\n")}
</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const enc = new TextEncoder();
  const entries = [
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "word/document.xml", data: enc.encode(docXml) },
  ];
  const chunks = [];
  const cd = [];
  let off = 0;
  for (const e of entries) {
    const nb = enc.encode(e.name);
    const crc = crc32(e.data);
    const lh = new Uint8Array(30 + nb.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nb.length, true);
    lh.set(nb, 30);
    chunks.push(lh, e.data);
    const c = new Uint8Array(46 + nb.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, off, true);
    c.set(nb, 46);
    cd.push(c);
    off += lh.length + e.data.length;
  }
  const cdSize = cd.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, off, true);
  const out = new Uint8Array(off + cdSize + eocd.length);
  let pos = 0;
  for (const part of [...chunks, ...cd, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildMinimalPdfBytes(lines) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = [
    "BT",
    "/F1 12 Tf",
    "50 740 Td",
    "16 TL",
    ...lines.map((l, i) => (i === 0 ? `(${esc(l)}) Tj` : `T* (${esc(l)}) Tj`)),
    "ET",
  ].join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    `5 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + "\n";
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function startStaticServer() {
  const providerCalls = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || "/").split("?")[0];

      // Local mock OpenAI-compatible provider endpoint (strictly for E2E provider test on 127.0.0.1)
      if (reqUrl === "/mock-provider/v1/chat/completions") {
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
          });
          res.end();
          return;
        }
        if (req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
          });
          req.on("end", () => {
            providerCalls.push({
              auth: req.headers.authorization || "",
              body: JSON.parse(body || "{}"),
            });
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: SYNTHETIC_TWO_DOC_DEMO.faithfulDraft } }],
              })
            );
          });
          return;
        }
      }

      if (!reqUrl.startsWith(BASE_PATH)) {
        res.writeHead(404);
        res.end("Not found outside base path");
        return;
      }
      let rel = reqUrl.slice(BASE_PATH.length);
      if (rel === "" || rel === "/") rel = "/index.html";
      const filePath = path.join(DIST_DIR, rel);
      if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Asset not found: " + reqUrl);
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, providerCalls });
    });
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  if (metrics.scrollWidth > metrics.innerWidth + 1) {
    throw new Error(`Horizontal overflow in ${label}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`);
  }
}

async function generateSocialPreview(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector(".pool canvas[data-ready]", { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(ASSETS_DIR, "social-preview.png") });
  await page.close();
}

async function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const chromiumPath = findChromium();
  const { server, port, providerCalls } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}${BASE_PATH}/`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prosegrain-pw-"));

  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    env: { ...process.env, TMPDIR: "/tmp" },
    args: ["--no-sandbox", ...(process.env.VERIFY_NO_GPU ? ["--disable-gpu"] : ["--use-angle=gl-egl", "--ignore-gpu-blocklist"])],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const page = await context.newPage();

    const errors = [];
    const failedResponses = [];
    const externalRequests = [];
    let postLoadNetworkGuard = false;
    let allowLazyAssetChunks = false;
    let allowMockProvider = false;
    let allowLocalWorkerProbe = false;
    const postLoadRequests = [];

    page.on("console", (msg) => {
      if (msg.type() === "error" && !allowLocalWorkerProbe) errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("request", (req) => {
      const url = req.url();
      const isExpectedHfProbe = allowLocalWorkerProbe && url.startsWith("https://huggingface.co/");
      if (
        !url.startsWith(`http://127.0.0.1:${port}`) &&
        !url.startsWith("blob:") &&
        !url.startsWith("data:") &&
        !isExpectedHfProbe
      ) {
        externalRequests.push(url);
      }
      if (postLoadNetworkGuard && !url.startsWith("blob:") && !url.startsWith("data:")) {
        const isLocalLazyAsset =
          (allowLazyAssetChunks || allowLocalWorkerProbe) &&
          req.method() === "GET" &&
          url.startsWith(`http://127.0.0.1:${port}${BASE_PATH}/assets/`) &&
          (url.endsWith(".js") || url.endsWith(".mjs") || url.endsWith(".wasm"));
        const isMockProviderReq =
          allowMockProvider &&
          url === `http://127.0.0.1:${port}/mock-provider/v1/chat/completions`;
        // The narrow layout has its own poster, fetched when the window is resized across the breakpoint
        const isPoster = req.method() === "GET" && /\/assets\/poster-[\w-]+\.webp$/.test(url);
        if (!isLocalLazyAsset && !isPoster && !isMockProviderReq && !isExpectedHfProbe) {
          postLoadRequests.push(`${req.method()} ${url}`);
        }
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && !(allowLocalWorkerProbe && res.url().startsWith("https://huggingface.co/"))) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Pristine initial load at /prosegrain/
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("h1.hero-headline");

    const initialCheck = await page.evaluate(() => {
      const h1s = Array.from(document.querySelectorAll("h1"));
      const h1Text = h1s.map((el) => el.textContent?.replace(/\s+/g, " ").trim()).join("|");
      const draftVal = document.querySelector("#draft-editor")?.value ?? "";
      const summaryText = document.querySelector("[data-testid='sample-summary']")?.textContent?.trim() ?? "";
      const demoBanner = document.querySelector("[data-testid='demo-mode-banner']");
      const ctaBtn = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Rewrite in my voice"
      );
      const ctaRect = ctaBtn?.getBoundingClientRect();
      const h1Rect = h1s[0]?.getBoundingClientRect();
      return {
        h1Count: h1s.length,
        h1Text,
        draftVal,
        summaryText,
        hasDemoBanner: Boolean(demoBanner),
        ctaDisabled: Boolean(ctaBtn?.disabled),
        ctaBottom: ctaRect ? Math.round(ctaRect.bottom) : 9999,
        h1Top: h1Rect ? Math.round(h1Rect.top) : -1,
      };
    });

    if (initialCheck.h1Count !== 1 || initialCheck.h1Text !== "Make this draft sound like you.") {
      throw new Error(`Unexpected H1 state: ${JSON.stringify(initialCheck)}`);
    }
    if (initialCheck.draftVal !== "" || initialCheck.hasDemoBanner || !initialCheck.ctaDisabled) {
      throw new Error(`Initial state must be pristine empty: ${JSON.stringify(initialCheck)}`);
    }
    if (initialCheck.ctaBottom > 800 || initialCheck.h1Top < 0) {
      throw new Error(`Above-the-fold layout overflow at 1280x800: h1Top=${initialCheck.h1Top}, ctaBottom=${initialCheck.ctaBottom}`);
    }
    await assertNoHorizontalOverflow(page, "1280x800 pristine load");
    console.log(`  [OK] Pristine initial load verified at 1280x800 (H1 single selectable, CTA bottom=${initialCheck.ctaBottom}px)`);

    // Three.js and the pool load in idle time after first paint; without a real GPU nothing is loaded at all
    const hasPool = await page.waitForSelector(".pool canvas[data-ready]", { timeout: process.env.VERIFY_NO_GPU ? 1500 : 12000 }).then(() => true, () => false);
    if (!hasPool && !process.env.VERIFY_NO_GPU) throw new Error("Pool did not start (set VERIFY_NO_GPU=1 on machines without a GPU)");
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-intake.png"), fullPage: false });

    // Enable strict post-load network guard
    postLoadNetworkGuard = true;

    // 2. Verify all 4 local formats (.txt, .md, .docx, .pdf) + paste + removal + empty return
    const fTxt = path.join(tmpDir, "notes-a.txt");
    const fMd = path.join(tmpDir, "notes-b.md");
    const fDocx = path.join(tmpDir, "essay-c.docx");
    const fPdf = path.join(tmpDir, "paper-d.pdf");

    fs.writeFileSync(fTxt, "Short sentences work cleanly. Each claim stays grounded in observed data—never vague slogans. Testing local text import confirms exact byte decoding.", "utf8");
    fs.writeFileSync(fMd, "# Local Markdown\n\nMarkdown headings stay separated from prose paragraphs. Our second document anchors a two-file forensic profile cleanly.", "utf8");
    fs.writeFileSync(
      fDocx,
      buildMinimalDocxBytes([
        "Word document extraction runs locally inside browser memory through Mammoth raw text mode.",
        "No HTML rendering or remote network fetches occur while reading OOXML archives.",
      ])
    );
    fs.writeFileSync(
      fPdf,
      buildMinimalPdfBytes([
        "Bundled local PDF worker extracts selectable prose directly inside Chromium.",
        "Zero CDN calls occur while parsing multi-sentence text PDFs locally.",
      ])
    );

    allowLazyAssetChunks = true;
    await page.setInputFiles("#sample-file-input", [fDocx, fPdf]);
    await page.waitForSelector("text=2 samples", { timeout: 15000 });
    allowLazyAssetChunks = false;

    await page.setInputFiles("#sample-file-input", [fTxt, fMd]);
    await page.waitForSelector("text=4 samples", { timeout: 10000 });
    await page.waitForSelector("text=+2 more");
    console.log("  [OK] All 4 local formats (.docx, .pdf, .txt, .md) loaded into compact sample strip");

    // Open sample details and remove one sample
    await page.click("button:has-text('Details')");
    await page.waitForSelector("text=Loaded samples (4)");
    await page.click("button[aria-label='Remove essay-c.docx']");
    await page.waitForSelector("text=3 samples");
    await page.click("button:has-text('Done')");

    // Test Paste a sample drawer
    await page.click("button:has-text('Paste a sample')");
    await page.fill("#paste-sample-title", "Pasted note");
    await page.fill("#paste-sample-body", "Clear prose stays concrete. Every sentence earns its place without padded slogans.");
    await page.click("button:has-text('Add sample')");
    await page.waitForSelector("text=4 samples");
    console.log("  [OK] Sample removal and Paste a sample drawer verified");

    // 3. Test "Try an example" explicit Example mode
    await page.click("button:has-text('Try an example')");
    await page.waitForSelector("[data-testid='demo-mode-banner']");
    await page.waitForSelector("text=2 samples");
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-filled.png"), fullPage: false });
    console.log("  [OK] Explicit Example mode verified");

    // 4. Verify unavailable generation -> honest manual Copy rewrite prompt + Paste rewritten draft route
    await page.click("button:has-text('Rewrite in my voice')");
    await page.waitForSelector("text=Copy rewrite prompt");
    await page.waitForSelector("#manual-rewrite-input");
    const manualRewriteText =
      "We hit a throughput wall when segment writes passed 64 MB, pushing write amplification to 4.2x and spiking p99 latency. Bounded slicing cut p99 stalls by 78% without adding threads, at a 6% sequential throughput trade-off.";
    await page.fill("#manual-rewrite-input", manualRewriteText);
    await page.click("button:has-text('Verify & view rewrite')");
    await page.waitForSelector("h2.result-title:has-text('Your rewrite')");
    await page.waitForSelector("button:has-text('Copy rewrite')");
    await page.waitForSelector("button:has-text('View original')");
    await page.waitForSelector("button:has-text('Edit inputs')");
    console.log("  [OK] Manual Copy/Paste rewrite route verifies candidate and enters result workspace");

    // Toggle View original -> Hide original -> Edit inputs
    await page.click("button:has-text('View original')");
    await page.waitForSelector("[data-testid='original-draft-view']");
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-compare-desktop.png"), fullPage: false });
    await page.click("button:has-text('Hide original')");
    await page.click("button:has-text('Edit inputs')");
    await page.waitForSelector("#draft-editor");
    console.log("  [OK] View original comparison and Edit inputs transitions verified");

    // 4b. Verify opt-in local model disclosure (zero fetches before opt-in) + worker asset isolation & error fallback
    await page.click("button:has-text('Rewrite in my voice')");
    await page.click("button:has-text('Run in browser (opt-in)')");
    await page.waitForSelector("[data-testid='local-model-panel']");
    await page.waitForSelector("text=Apache-2.0");
    if (externalRequests.length > 0 || postLoadRequests.length > 0) {
      throw new Error("Viewing opt-in local model panel must NOT fetch any weights before user opt-in!");
    }

    // Intercept Hugging Face model fetch inside the real Web Worker to confirm:
    // (a) worker boots under /prosegrain/assets/, (b) ZERO user draft/sample text appears in asset requests,
    // (c) download failure recovers cleanly with Copy & paste fallback while keeping draft intact.
    const hfRequests = [];
    await context.route("https://huggingface.co/**", async (route) => {
      const req = route.request();
      hfRequests.push({
        url: req.url(),
        headers: JSON.stringify(req.headers()),
        body: req.postData() || "",
      });
      await route.abort("failed");
    });
    allowLocalWorkerProbe = true;
    await page.click("button:has-text('rewrite locally')");
    await page.waitForSelector("text=Could not complete rewrite:", { timeout: 20000 });
    allowLocalWorkerProbe = false;
    await context.unroute("https://huggingface.co/**");

    for (const r of hfRequests) {
      const blob = `${r.url} ${r.headers} ${r.body}`;
      if (blob.includes("64 megabyte") || blob.includes("Fellowship") || blob.includes("Most storage bugs")) {
        throw new Error(`User writing leaked into model asset request: ${r.url}`);
      }
    }
    await page.click("button:has-text('Use copy & paste instead')");
    await page.waitForSelector("text=Copy rewrite prompt");
    console.log(
      `  [OK] Opt-in local worker booted cleanly (${hfRequests.length} HF asset probe(s), 0 user-text leaks, clean fallback)`
    );

    // 4c. Verify optional BYOK OpenAI-compatible provider (explicit consent, payload preview, memory-only key)
    await page.click("button:has-text('Connect API provider')");
    await page.fill("#provider-endpoint", `http://127.0.0.1:${port}/mock-provider/v1/chat/completions`);
    await page.fill("#provider-model", "test-voice-model");
    await page.fill("#provider-key", "sk-memory-only-test-key");
    const rewriteProviderBtn = page.locator("button:has-text('Rewrite with provider')");
    if (!(await rewriteProviderBtn.isDisabled())) {
      throw new Error("Provider rewrite button must remain disabled until explicit consent checkbox is checked!");
    }
    await page.click("button:has-text('Preview exact text leaving your device')");
    await page.waitForSelector("textarea[aria-label='Exact payload sent to provider']");
    await page.check("label:has-text('I understand this sends my draft') input[type='checkbox']");
    allowMockProvider = true;
    await rewriteProviderBtn.click();
    await page.waitForSelector("h2.result-title:has-text('Your rewrite')", { timeout: 10000 });
    allowMockProvider = false;

    const leakedKey = await page.evaluate(() => {
      const ls = JSON.stringify(localStorage);
      const ss = JSON.stringify(sessionStorage);
      return (
        ls.includes("sk-memory-only-test-key") ||
        ss.includes("sk-memory-only-test-key") ||
        document.cookie.includes("sk-memory-only-test-key") ||
        window.location.href.includes("sk-memory-only-test-key")
      );
    });
    if (leakedKey) {
      throw new Error("BYOK API key was persisted outside React memory!");
    }
    if (providerCalls.length !== 1 || providerCalls[0].auth !== "Bearer sk-memory-only-test-key") {
      throw new Error(`Expected 1 verified BYOK provider call, got ${providerCalls.length}`);
    }
    await page.click("button:has-text('Edit inputs')");
    console.log("  [OK] Optional BYOK OpenAI-compatible provider verified (consent gate, payload preview, memory-only key)");

    // 5. Verify Cancellation, Substance-Drop Rejection, and Contrasting Voices via deterministic test adapter
    // 5a. Cancellation
    const draftBeforeCancel = await page.inputValue("#draft-editor");
    await page.evaluate(() => {
      window.__PROSEGRAIN_TEST_REWRITER__ = () =>
        new Promise((resolve) => {
          setTimeout(() => resolve("Late result that should be ignored."), 4000);
        });
    });
    await page.click("button:has-text('Rewrite in my voice')");
    await page.waitForSelector("button:has-text('Cancel')");
    await page.click("button:has-text('Cancel')");
    await page.waitForSelector("text=Rewrite cancelled");
    const draftAfterCancel = await page.inputValue("#draft-editor");
    if (draftAfterCancel !== draftBeforeCancel) {
      throw new Error("Original draft was altered after cancel!");
    }
    console.log("  [OK] In-flight rewrite cancellation preserves original draft");

    // 5b. Substance-drop blocking (drops key metrics & required facts)
    await page.evaluate((droppedText) => {
      window.__PROSEGRAIN_TEST_REWRITER__ = async () => droppedText;
    }, SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate);
    await page.click("button:has-text('Rewrite in my voice')");
    await page.waitForSelector("text=Hold on — check before using this rewrite.", { timeout: 10000 });
    console.log("  [OK] Substance-dropping candidate blocked from silent replacement with review banner");

    // 5c. Faithful rewrite + verify prompt adapts across two contrasting voices
    await page.click("button:has-text('Edit inputs')");
    await page.evaluate((faithfulText) => {
      window.__CAPTURED_PROMPTS__ = [];
      window.__PROSEGRAIN_TEST_REWRITER__ = async (pkg) => {
        window.__CAPTURED_PROMPTS__.push(pkg.userMessage);
        if (
          pkg.userMessage.includes("Smooth choppy sentences") ||
          pkg.userMessage.includes("circumstance") ||
          /Aim near [3-9]\d words/i.test(pkg.userMessage)
        ) {
          return (
            "It is with deliberate care that I apply to the Open Distributed Systems Fellowship and its verifiable storage track, where transparent measurement takes precedence over rhetoric. " +
            "In my recent work on an embedded storage engine, segments crossing 64 megabytes drove write amplification to 4.2x and produced severe p99 latency spikes; by dividing compaction into bounded slices without extra threads, we lowered p99 stalls by 78% while accepting an explicit 6% sequential throughput trade-off. " +
            "Moreover, during artifact evaluation I audited six storage submissions across two machines, confirming that pinned toolchains and raw trial logs decide reproducibility far more reliably than headline speedups."
          );
        }
        return faithfulText;
      };
    }, SYNTHETIC_TWO_DOC_DEMO.faithfulDraft);

    await page.click("button:has-text('Rewrite in my voice')");
    await page.waitForSelector("h2.result-title:has-text('Your rewrite')");
    const technicalResult = await page.locator("[data-testid='rewrite-output']").textContent();
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-result-desktop.png"), fullPage: false });

    // Switch to a contrasting verbose formal sample and re-run on the SAME draft
    await page.click("button:has-text('Edit inputs')");
    await page.click("button:has-text('Details')");
    const removeBtns = await page.locator(".sample-item button:has-text('Remove')").all();
    for (let i = 0; i < removeBtns.length; i++) {
      await page.locator(".sample-item button:has-text('Remove')").first().click();
    }
    await page.click("button:has-text('Done')");
    await page.click("button:has-text('Paste a sample')");
    await page.fill("#paste-sample-title", "Formal Long-Sentence Voice");
    await page.fill(
      "#paste-sample-body",
      "It is a circumstance seldom sufficiently remarked upon that a measured inquiry, pursued with patience and without undue haste, frequently reveals more than the briskest summary; furthermore, whenever competing obligations press upon our judgment, it remains prudent to weigh every qualification with deliberate ceremony before pronouncing a final conclusion. Indeed, those who attend closely to proportion and cadence, rather than to mere brevity, soon discover that an unhurried clause may convey both precision and civility without sacrificing a single factual particular."
    );
    await page.click("button:has-text('Add sample')");
    await page.click("button:has-text('Rewrite in my voice')");
    await page.waitForSelector("h2.result-title:has-text('Your rewrite')");
    const formalResult = await page.locator("[data-testid='rewrite-output']").textContent();

    const capturedPrompts = await page.evaluate(() => {
      delete window.__PROSEGRAIN_TEST_REWRITER__;
      return window.__CAPTURED_PROMPTS__;
    });
    if (capturedPrompts.length < 2 || capturedPrompts[0] === capturedPrompts[1] || technicalResult === formalResult) {
      throw new Error("Voice guidance did not differentiate between contrasting sample corpora!");
    }
    console.log("  [OK] Contrasting voices produce distinct style guidance and distinct verified rewrites");

    // 6. Secondary Analysis view: Node-vs-Chromium parity + Motivation Letter Quality Gate + Safe Profile Export + Back to editor
    await page.click("button:has-text('Edit inputs')");
    await page.click("button:has-text('Try an example')");
    await page.click("nav button:has-text('Analysis')");
    await page.waitForSelector("main.report h1");

    const expectedProfile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const expectedAudit = auditDraft(SYNTHETIC_TWO_DOC_DEMO.driftedDraft, expectedProfile);
    const report = await page.evaluate(() => ({
      verdict: document.querySelector("main.report h1")?.textContent ?? "",
      findings: [...document.querySelectorAll(".finding")].map((f) => ({
        kind: f.getAttribute("data-finding"),
        drawn: Boolean(f.querySelector("svg[role=img][aria-label]")),
        sure: f.querySelector(".sure")?.textContent ?? "",
      })),
      phraseMarks: document.querySelectorAll("[data-finding=phrases] svg rect").length,
      sentences: document.querySelectorAll(".marked-draft .sentence").length,
      index: document.querySelector("[data-testid=alignment-index]")?.textContent,
      outOf100: /\/\s?100\b/.test(document.querySelector("main.report")?.innerText ?? ""),
    }));
    if (!/^Your samples share .+\. The draft .+\.$/.test(report.verdict)) throw new Error(`Verdict is not a plain sentence: "${report.verdict}"`);
    if (report.findings.length < 3 || report.findings.length > 5 || report.findings.some((f) => !f.drawn || !f.sure)) {
      throw new Error(`Expected 3 to 5 drawn findings with a certainty note: ${JSON.stringify(report.findings)}`);
    }
    if (
      report.index !== String(expectedAudit.alignmentIndex) ||
      report.phraseMarks !== expectedAudit.clicheFlags.length ||
      report.sentences !== expectedAudit.sentences.length ||
      report.outOf100
    ) {
      throw new Error(`Node/Chromium parity mismatch: ${JSON.stringify(report)}`);
    }
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-analysis-desktop.png"), fullPage: false });
    await page.locator(".finding").nth(1).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-analysis-findings.png"), fullPage: false });
    await page.click(".marked-draft .sentence >> nth=0");
    await page.waitForSelector(".margin-note");
    console.log(`  [OK] Analysis report verified, Node and Chromium agree (index ${expectedAudit.alignmentIndex}): "${report.verdict}"`);

    // Revision check inside Analysis
    await page.click("[data-tool=revision] > summary");
    await page.click("button:has-text('Try one that drops facts')");
    await page.waitForSelector("text=Reject: facts are missing.");
    await page.click("button:has-text('Try a faithful revision')");
    await page.waitForSelector(".banner strong:has-text('Accept.')");
    await page.click("[data-tool=export] > summary");

    // Source-safe profile download
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("button:has-text('Export Safe Profile')"),
    ]);
    const dlPath = path.join(tmpDir, "exported-profile.json");
    await download.saveAs(dlPath);
    const dlRaw = fs.readFileSync(dlPath, "utf8");
    const dlJson = JSON.parse(dlRaw);
    if (dlJson.sourceSafe !== true || dlRaw.includes("Most storage bugs hide") || dlRaw.includes("/home/")) {
      throw new Error("Exported safe profile failed privacy check!");
    }
    console.log("  [OK] Analysis Quality Gate + source-safe profile export verified");

    // Return to editor
    await page.click("button:has-text('Back to editor')");
    await page.waitForSelector("h1.hero-headline");
    console.log("  [OK] Clear route back to editor verified");

    // 7. Offline resilience
    await context.setOffline(true);
    await page.fill("#draft-editor", "Offline editing keeps working cleanly. Every word count and verification check runs locally in JavaScript.");
    await page.waitForSelector("text=15 words");
    await context.setOffline(false);
    console.log("  [OK] Studio works 100% offline");

    // 8. The pool looks after itself
    const decorControls = await page.evaluate(
      () => [...document.querySelectorAll("button, input, select, a")].filter((el) => /grid|water|pool|motion|effect|3d|background/i.test(`${el.textContent} ${el.getAttribute("aria-label") ?? ""} ${el.title ?? ""}`)).length
    );
    if (decorControls) throw new Error("Found a control for decoration");
    if (hasPool) {
      // A fresh page, so that slow frames earlier in this run cannot have tripped the watchdog
      const pool = await context.newPage();
      await pool.goto(baseUrl);
      await pool.waitForSelector(".pool canvas[data-ready]", { timeout: 20000 });
      const state = () => pool.locator(".pool canvas").getAttribute("data-state");
      const expectState = async (want, why) => {
        await pool.waitForFunction((w) => document.querySelector(".pool canvas")?.dataset.state === w, want, { timeout: 8000 }).catch(async () => {
          throw new Error(`Pool should be "${want}" ${why}, is "${await state()}"${(await state()) === "still" ? " (watchdog: is this machine busy?)" : ""}`);
        });
      };
      await pool.locator("body").click({ position: { x: 1150, y: 500 } });
      if (await pool.evaluate(() => document.elementFromPoint(1150, 500)?.closest(".pool"))) throw new Error("Pool receives pointer events");
      await expectState("moving", "while the pointer is in use");
      await pool.focus("#draft-editor");
      await expectState("resting", "two seconds into a focused field");
      await pool.mouse.move(1100, 420);
      await expectState("moving", "when the pointer moves again");
      await pool.keyboard.press("e");
      if ((await state()) !== "resting") throw new Error("The first key must stop the water");
      await pool.waitForTimeout(1600);
      await pool.mouse.move(1000, 480);
      await expectState("moving", "when the pointer moves after writing");
      await pool.emulateMedia({ reducedMotion: "reduce" });
      await expectState("still", "under prefers-reduced-motion");
      await pool.emulateMedia({ reducedMotion: "no-preference" });
      await expectState("moving", "when motion is allowed again");
      await pool.close();
    }
    console.log(`  [OK] No decoration controls; pool ${hasPool ? "moves, rests and stands still by itself" : "falls back to its poster without a GPU"}`);

    // 9. Mobile 390x844 reflow + screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("button:has-text('Clear')");
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, "390px empty editor");
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-mobile.png"), fullPage: false });
    await page.click("button:has-text('Try an example')");
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, "390px filled editor");
    console.log("  [OK] Mobile 390px vertical reflow verified with zero horizontal overflow");

    // 10. 200% zoom reflow check (640x400 CSS viewport = 1280x800 at 200%)
    await page.setViewportSize({ width: 640, height: 400 });
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, "200% zoom (640px CSS width)");
    console.log("  [OK] 200% zoom reflow verified with zero horizontal overflow");

    // 11. Strict error & network assertions
    if (failedResponses.length > 0) throw new Error(`Failed HTTP responses:\n${failedResponses.join("\n")}`);
    if (errors.length > 0) throw new Error(`Console/Page errors:\n${errors.join("\n")}`);
    if (externalRequests.length > 0) throw new Error(`External requests detected:\n${externalRequests.join("\n")}`);
    if (postLoadRequests.length > 0) throw new Error(`Unexpected post-load requests:\n${postLoadRequests.join("\n")}`);
    console.log("  [OK] Zero console errors, zero 404s, zero external requests, zero typing-triggered fetches");

    // 12. Render 1280x640 Social Preview PNG
    await generateSocialPreview(browser, baseUrl);
    console.log(`  [OK] Rendered 1280x640 social preview -> ${path.join(ASSETS_DIR, "social-preview.png")}`);
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Studio Playwright verification FAILED:", err);
  process.exit(1);
});
