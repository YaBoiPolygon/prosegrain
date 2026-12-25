#!/usr/bin/env node
/**
 * End-to-end Playwright verification + screenshot/GIF/social-preview generator for Prosegrain Studio.
 * Uses local Nix Chromium via CHROMIUM_PATH or /nix/store/*-chromium-*\/bin/chromium (never downloads browsers).
 * Verifies:
 *  - /prosegrain/ subpath asset loading (zero 404s, zero console/page errors)
 *  - Strict zero-network firewall during typing, auditing, and offline mode
 *  - All 4 local file formats (.txt, .md, .docx, .pdf) including local bundled PDF.js worker
 *  - Two-document forensic upload & LODO output
 *  - Node vs Chromium parity on shared fixture
 *  - Full Motivation Letter loop (Blueprint -> Audit Heatmap -> Surgical Instructions -> Substance-Drop Rejection -> Faithful Accept)
 *  - Source-safe profile download check (zero raw text / zero local paths)
 *  - Desktop & Mobile screenshots, demo GIF (via ffmpeg), and 1280x640 social preview PNG
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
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
};

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  const nixDir = "/nix/store";
  if (fs.existsSync(nixDir)) {
    for (const entry of fs.readdirSync(nixDir)) {
      if (entry.includes("-chromium-")) {
        const candidate = path.join(nixDir, entry, "bin/chromium");
        if (fs.existsSync(candidate)) return candidate;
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
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || "/").split("?")[0];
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
      resolve({ server, port: addr.port });
    });
  });
}

async function generateSocialPreview(browser, benchResults) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const primary = benchResults.primarySplit.metrics;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; width: 1280px; height: 640px; background: #F6F3EC; color: #1A1917; font-family: system-ui, -apple-system, sans-serif; padding: 54px 64px; display: flex; flex-direction: column; justify-content: space-between; border: 14px solid #1F4E5F; }
  .eyebrow { font-family: ui-monospace, monospace; font-size: 18px; letter-spacing: 0.08em; text-transform: uppercase; color: #1F4E5F; font-weight: 700; }
  h1 { font-family: Georgia, serif; font-size: 76px; margin: 14px 0 12px 0; letter-spacing: -0.02em; line-height: 1.02; }
  .sub { font-size: 26px; color: #4A463E; max-width: 960px; line-height: 1.38; margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; margin-top: 28px; }
  .box { background: #FFFFFF; border: 1.5px solid #D9D1C2; border-radius: 8px; padding: 18px 20px; }
  .k { font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em; color: #565148; }
  .v { font-family: ui-monospace, monospace; font-size: 32px; font-weight: 700; color: #1F4E5F; margin-top: 6px; }
  .d { font-size: 14px; color: #565148; margin-top: 4px; }
  .footer { display: flex; justify-content: space-between; align-items: center; font-family: ui-monospace, monospace; font-size: 18px; color: #565148; border-top: 1.5px solid #D9D1C2; padding-top: 18px; }
</style></head><body>
  <div>
    <div class="eyebrow">Computational Stylometry &amp; Personal Voice Alignment Workbench</div>
    <h1>Prosegrain</h1>
    <p class="sub">Transparent, local-first voice fingerprinting, sentence-level drift heatmaps, and quality-gated revision workflows. Zero API keys. Zero server uploads.</p>
  </div>
  <div class="grid">
    <div class="box"><div class="k">4 Local Formats</div><div class="v">.txt .md<br/>docx pdf</div><div class="d">In-browser Mammoth + local PDF.js</div></div>
    <div class="box"><div class="k">Cosine Delta AUC</div><div class="v">${primary["cosine-delta-only"].testRocAuc.toFixed(3)}</div><div class="d">Whole-work unseen novel holdout</div></div>
    <div class="box"><div class="k">Subtle Shift AUC</div><div class="v">${benchResults.syntheticShift.results.fullNoCliche.testRocAuc.toFixed(3)}</div><div class="d">Stylometry without cliché list</div></div>
    <div class="box"><div class="k">Privacy Model</div><div class="v">$0 · 0 Net</div><div class="d">Source-safe exports by default</div></div>
  </div>
  <div class="footer">
    <span>github.com/YaBoiPolygon/prosegrain</span>
    <span>TypeScript Core · CLI · Static Browser Studio</span>
  </div>
</body></html>`;
  await page.setContent(html);
  await page.screenshot({ path: path.join(ASSETS_DIR, "social-preview.png") });
  await page.close();
}

async function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const chromiumPath = findChromium();
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}${BASE_PATH}/`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prosegrain-pw-"));
  const gifFramesDir = path.join(tmpDir, "frames");
  fs.mkdirSync(gifFramesDir, { recursive: true });

  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    env: { ...process.env, TMPDIR: "/tmp" },
    args: ["--no-sandbox", "--disable-gpu"],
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
    const postLoadRequests = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith(`http://127.0.0.1:${port}`) && !url.startsWith("blob:") && !url.startsWith("data:")) {
        externalRequests.push(url);
      }
      if (postLoadNetworkGuard && !url.startsWith("blob:") && !url.startsWith("data:")) {
        const isLocalLazyAsset =
          allowLazyAssetChunks &&
          req.method() === "GET" &&
          url.startsWith(`http://127.0.0.1:${port}${BASE_PATH}/assets/`) &&
          (url.endsWith(".js") || url.endsWith(".mjs"));
        if (!isLocalLazyAsset) {
          postLoadRequests.push(`${req.method()} ${url}`);
        }
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Load Studio at /prosegrain/ subpath
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("text=Drop your writing");
    await page.waitForSelector("text=Build my voice profile");
    console.log("  [OK] Initial load at /prosegrain/ with zero errors");

    // Capture intake screenshot + GIF frame 1
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-intake.png"), fullPage: false });
    await page.screenshot({ path: path.join(gifFramesDir, "frame-01.png"), fullPage: false });

    // Enable strict post-load network guard
    postLoadNetworkGuard = true;

    // 2. Verify Node vs Chromium parity on default synthetic demo audit
    const expectedProfile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const expectedAudit = auditDraft(SYNTHETIC_TWO_DOC_DEMO.driftedDraft, expectedProfile);

    await page.click("#tab-audit");
    await page.waitForSelector(".heatmap-box .sent-btn");
    const uiAlignmentText = await page.locator("aside .mono").first().textContent();
    if (!uiAlignmentText || !uiAlignmentText.includes(String(expectedAudit.alignmentIndex))) {
      throw new Error(`Node/Chromium parity mismatch: expected ${expectedAudit.alignmentIndex}, UI showed "${uiAlignmentText}"`);
    }
    console.log(`  [OK] Node vs Chromium parity verified (Alignment = ${expectedAudit.alignmentIndex}/100)`);

    // Click sentence #2 in heatmap to inspect evidence
    await page.locator(".heatmap-box .sent-btn").nth(1).click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-audit-desktop.png"), fullPage: false });
    await page.screenshot({ path: path.join(gifFramesDir, "frame-02.png"), fullPage: false });

    // 3. Test Blueprint -> Rewrite Loop -> Substance-Drop Rejection -> Faithful Accept
    await page.click("#tab-workflow");
    await page.waitForSelector("text=Task + Voice-Clone Blueprint");
    await page.screenshot({ path: path.join(gifFramesDir, "frame-03.png"), fullPage: false });

    // Click Test Substance-Drop Rejection
    await page.click("text=Test Substance-Drop Rejection");
    await page.waitForSelector("text=REJECT-SUBSTANCE-LOSS");
    await page.locator("text=Verdict: REJECT-SUBSTANCE-LOSS").scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-workflow.png"), fullPage: false });
    await page.screenshot({ path: path.join(gifFramesDir, "frame-04.png"), fullPage: false });
    console.log("  [OK] Motivation-letter Quality Gate rejects substance-dropping revision");

    // Load Faithful Revision -> ACCEPT
    await page.click("text=Load Faithful Revision");
    await page.waitForSelector("text=Verdict: ACCEPT");
    await page.screenshot({ path: path.join(gifFramesDir, "frame-05.png"), fullPage: false });
    console.log("  [OK] Motivation-letter Faithful Revision verified as ACCEPT");

    // 4. Test Source-Safe Profile Download
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("text=Export Safe Profile"),
    ]);
    const dlPath = path.join(tmpDir, "exported-profile.json");
    await download.saveAs(dlPath);
    const dlRaw = fs.readFileSync(dlPath, "utf8");
    const dlJson = JSON.parse(dlRaw);
    if (dlJson.sourceSafe !== true || dlRaw.includes("Most storage bugs hide") || dlRaw.includes("/home/")) {
      throw new Error("Exported safe profile failed privacy check!");
    }
    console.log("  [OK] Source-safe profile download verified (zero raw text, zero paths)");

    // 5. Test 4-format local upload (.txt, .md, .docx, .pdf) after clearing workspace
    await page.click("text=Clear / Start Own");
    await page.waitForSelector("#corpus-file-input");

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

    // First upload exactly 2 files (DOCX + PDF) to prove 2-doc forensic mode + PDF worker
    allowLazyAssetChunks = true;
    await page.setInputFiles("#corpus-file-input", [fDocx, fPdf]);
    await page.waitForSelector("text=two-document-forensic", { timeout: 15000 });
    allowLazyAssetChunks = false;
    console.log("  [OK] Two-file DOCX + PDF local upload built two-document-forensic profile with bundled PDF.js worker");

    // Upload TXT + MD too so all 4 formats are verified in Chromium
    await page.setInputFiles("#corpus-file-input", [fTxt, fMd]);
    await page.waitForSelector("text=4 doc(s)", { timeout: 10000 });
    console.log("  [OK] All 4 formats (.txt, .md, .docx, .pdf) verified in Chromium");

    // 6. Test offline resilience: disconnect network, type in draft editor, verify live audit still computes!
    await context.setOffline(true);
    await page.click("#tab-audit");
    await page.fill("#draft-audit-editor", "Offline typing still computes stylometric drift locally. Zero requests leave the browser. Every single calculation runs in local JavaScript memory.");
    await page.waitForTimeout(300);
    const offlineSents = await page.locator(".heatmap-box .sent-btn").count();
    if (offlineSents !== 3) {
      throw new Error(`Expected 3 sentences in offline mode, found ${offlineSents}`);
    }
    console.log("  [OK] Studio works 100% offline with zero network dependency");
    await context.setOffline(false);

    // 7. Mobile viewport screenshot (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#tab-intake");
    await page.click("text=Two-Doc Technical Voice");
    await page.click("#tab-audit");
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(ASSETS_DIR, "studio-mobile.png"), fullPage: false });
    console.log("  [OK] Mobile 390x844 layout captured");

    // 8. Verify zero errors, zero 404s, zero external requests, zero post-load requests
    if (failedResponses.length > 0) throw new Error(`Failed HTTP responses:\n${failedResponses.join("\n")}`);
    if (errors.length > 0) throw new Error(`Console/Page errors:\n${errors.join("\n")}`);
    if (externalRequests.length > 0) throw new Error(`External requests detected:\n${externalRequests.join("\n")}`);
    if (postLoadRequests.length > 0) throw new Error(`Unexpected post-load requests:\n${postLoadRequests.join("\n")}`);
    console.log("  [OK] Zero console errors, zero 404s, zero external requests, zero typing-triggered fetches");

    // 9. Build crisp demo GIF via ffmpeg (0.7 fps slideshow of the 5 key workflow states)
    const gifPath = path.join(ASSETS_DIR, "prosegrain-demo.gif");
    execSync(
      `ffmpeg -y -framerate 0.65 -i "${gifFramesDir}/frame-%02d.png" -vf "scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer" "${gifPath}"`,
      { stdio: "pipe" }
    );
    console.log(`  [OK] Recorded workflow demo GIF -> ${gifPath}`);

    // 10. Generate 1280x640 GitHub Social Preview PNG from actual benchmark results
    const benchResults = JSON.parse(fs.readFileSync(path.join(ROOT, "bench/results.json"), "utf8"));
    await generateSocialPreview(browser, benchResults);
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
