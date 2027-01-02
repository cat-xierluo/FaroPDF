#!/usr/bin/env node
/* global fetch, performance, sessionStorage, getSelection, setInterval, clearInterval */
/** #148: repeated actual browser File opens on program-generated legal-corpus PDFs only. */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { access, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { FIXTURES, parseTrace, segments, stagesFor, summarizeRuns, usableSampledHeap } from "./open-baseline-report.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const port = Number(process.env.OPEN_PERF_PORT ?? 4198);
const URL = `http://127.0.0.1:${port}/`;
const TIMEOUT = 90_000;
const FLAG = "faropdf.reader-open-perf";

async function serverUp() {
  try { return (await fetch(URL, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
}

async function verifyPage(page, fixture) {
  return page.evaluate(expected => {
    const status = document.querySelector('[data-testid="status-bar"]')?.textContent ?? "";
    const count = status.match(/(\d+)\s*\/\s*(\d+)/);
    const section = document.querySelector('section.pdf-page[data-page-number="1"]');
    const canvas = section?.querySelector("canvas");
    if (!count || Number(count[1]) !== 1 || Number(count[2]) !== expected.pages || !canvas?.width || !canvas?.height) return false;
    const probe = document.createElement("canvas"); probe.width = probe.height = 128;
    const ctx = probe.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(canvas, 0, 0, 128, 128);
    const pixels = ctx.getImageData(0, 0, 128, 128).data;
    let ink = false;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 0 && Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 248) { ink = true; break; }
    }
    if (!ink) return false;
    const layer = section.querySelector(".pdf-text-layer");
    if (!expected.text) return !layer;
    const span = layer?.querySelector("span:not(.markedContent):not([role='img'])");
    if (!span || layer.dataset.layoutPending === "true" || getComputedStyle(span).userSelect !== "text"
      || getComputedStyle(span).pointerEvents === "none") return false;
    const rect = span.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const selection = getSelection();
    if (!selection) return false;
    const range = document.createRange(); range.selectNodeContents(span);
    selection.removeAllRanges(); selection.addRange(range);
    const selected = !!selection.toString().trim();
    selection.removeAllRanges();
    return selected;
  }, { pages: fixture.pages, text: fixture.text });
}

async function run(browser, fixture, repeat) {
  const out = { fixture: fixture.id, repeat, status: "INCOMPLETE", ipcJsonBytes: "NOT_AVAILABLE", rustReadMs: "NOT_AVAILABLE", rustSerializeMs: "NOT_AVAILABLE", sampledJsHeapPeakBytes: "NOT_AVAILABLE" };
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const trace = [];
  let invalid = false;
  page.on("console", message => {
    try { const row = parseTrace(message.text()); if (row) trace.push(row); } catch { invalid = true; }
  });
  page.on("pageerror", () => { invalid = true; });
  try {
    await page.addInitScript(flag => sessionStorage.setItem(flag, "1"), FLAG);
    await page.goto(URL, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
    await page.getByTestId("welcome-file-input").waitFor({ state: "attached", timeout: TIMEOUT });
    await page.evaluate(() => {
      const measure = () => {
        const value = performance.memory?.usedJSHeapSize;
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          window.__faroPerfHeapPeak = Math.max(window.__faroPerfHeapPeak ?? 0, value);
          window.__faroPerfHeapMin = Math.min(window.__faroPerfHeapMin ?? value, value);
          window.__faroPerfHeapSamples = (window.__faroPerfHeapSamples ?? 0) + 1;
        }
      };
      measure(); window.__faroPerfHeapTimer = setInterval(measure, 20);
    });
    const path = join(ROOT, "tests/fixtures/legal-corpus", fixture.file);
    out.sourceBytes = (await stat(path)).size;
    await page.getByTestId("welcome-file-input").setInputFiles(path);
    const deadline = Date.now() + TIMEOUT;
    while (!invalid && Date.now() < deadline && new Set(trace.map(row => row.stage)).size < 6) await delay(20);
    if (invalid) return { ...out, reason: "INVALID_DIAGNOSTIC_OR_PAGE_ERROR" };
    const map = stagesFor(trace, "browser");
    // Actual fixture pixels + synthetic selection independently check the milestones.
    if (!(await verifyPage(page, fixture)) || !Number.isFinite(map["first-ink"])
        || (fixture.text ? !Number.isFinite(map["first-text-interactive"]) : map["first-text-interactive"] !== "NOT_AVAILABLE")) {
      return { ...out, reason: "FIRST_PAGE_CHECK_FAILED" };
    }
    const heap = await page.evaluate(() => {
      clearInterval(window.__faroPerfHeapTimer);
      return {
        min: window.__faroPerfHeapMin,
        peak: window.__faroPerfHeapPeak,
        samples: window.__faroPerfHeapSamples,
      };
    });
    out.sampledJsHeapPeakBytes = usableSampledHeap(heap);
    return { ...out, status: "MEASURED", stages: map, segments: segments(map) };
  } catch { return { ...out, reason: "OPEN_OR_MILESTONE_NOT_OBSERVED" }; }
  finally { await context.close(); }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--out" || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("usage: collect-open-baseline.mjs --out report.json");
  await access(join(ROOT, "dist/index.html"));
  for (const fixture of FIXTURES) await access(join(ROOT, "tests/fixtures/legal-corpus", fixture.file));
  if (await serverUp()) throw new Error("port already occupied");
  const preview = spawn("pnpm", ["exec", "vite", "preview", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: ROOT, stdio: "ignore" });
  let browser;
  const runs = [];
  try {
    for (let i = 0; i < 100 && !(await serverUp()); i++) {
      if (preview.exitCode !== null) throw new Error("preview did not start");
      await delay(100);
    }
    if (!(await serverUp()) || preview.exitCode !== null) throw new Error("preview unavailable");
    browser = await chromium.launch();
    for (const fixture of FIXTURES) for (let repeat = 1; repeat <= 3; repeat++) {
      const measured = await run(browser, fixture, repeat);
      runs.push(measured);
      console.log(fixture.id, repeat, measured.status);
      // Checkpoint each synthetic run so a cloud interruption never invents results.
      await writeFile(args[1], JSON.stringify({ mode: "CHROMIUM_BROWSER_FILE", native: "NOT_VERIFIED", runs, summary: summarizeRuns(runs) }, null, 2) + "\n");
    }
  } finally {
    if (browser) await browser.close();
    preview.kill();
  }
  return runs.length === 12 && runs.every(run => run.status === "MEASURED") ? 0 : 1;
}
main().then(code => { process.exitCode = code; }, () => { console.error("OPEN_BASELINE_INFRASTRUCTURE_FAILED"); process.exitCode = 2; });
