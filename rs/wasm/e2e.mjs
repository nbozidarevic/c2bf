// End-to-end test for the demo page: serves `demo/` (with its built
// `pkg/` bundle) over HTTP and drives the real page in headless
// Chromium — Transpile, Pretty, Run, Animate, Step, Reset — failing
// on any console error or page error.
// Usage: node rs/wasm/e2e.mjs <playwright-dir> <demo-dir> [shot-path]
// `playwright-dir` holds an installed `playwright` package
// (`npm init -y && npm install playwright@1.66.0` there, plus
// `playwright install chromium`); it is loaded by path so the repo
// needs no node_modules. Exits nonzero on the first failure.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize, resolve, sep } from "node:path";

const [pwdir, demoroot, shot = "e2e-shot.png"] = process.argv.slice(2);
if (!pwdir || !demoroot) {
  console.error("usage: node e2e.mjs <playwright-dir> <demo-dir> [shot-path]");
  process.exit(2);
}
const require = createRequire(join(resolve(pwdir), "package.json"));
const { chromium } = require("playwright");

const MIME = {
  ".html": "text/html; charset=utf-8",
  // Modules require a JavaScript MIME type; Pages serves the same.
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function serve(root) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let file = normalize(join(root, decodeURIComponent(url.pathname)));
      if (!file.startsWith(root + sep) && file !== root) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (url.pathname.endsWith("/")) file = join(file, "index.html");
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => done(server));
  });
}

const step = (n) => console.log(`e2e: ${n}`);

const server = await serve(resolve(demoroot));
const port = server.address().port;
const browser = await chromium.launch();
const failures = [];
try {
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") failures.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => failures.push(`page: ${err.message}`));

  step("load waits for wasm");
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  assert.match(await page.title(), /c2bf/, "title names c2bf");
  await page.waitForSelector('#status[data-state="ready"]', { timeout: 90000 });
  for (const id of ["compile", "run", "viz-play", "viz-step", "fmt-pretty"]) {
    assert.equal(await page.locator(`#${id}`).isEnabled(), true, `${id} enabled`);
  }
  assert.equal(
    await page.locator("#viz-speed-label").textContent(),
    "10 steps/s",
    "calm default speed",
  );

  step("transpile shows code, stats, and a green result");
  await page.click("#compile");
  await page.waitForSelector('#result[data-tone="ok"]');
  const bf = await page.locator("#bf").textContent();
  assert.ok(bf.length > 100, `brainfuck is substantial (${bf.length})`);
  assert.match(bf, /^[+\-<>.,[\]]+$/, "brainfuck is commands only");
  assert.match(await page.locator("#bf-meta").textContent(), /cells/, "cells shown");
  assert.ok(
    (await page.locator("#bf").innerHTML()).includes("tk-cell"),
    "brainfuck highlighted",
  );

  step("pretty reformats");
  await page.click("#fmt-pretty");
  await page.waitForFunction(
    (before) => document.getElementById("bf").textContent !== before,
    bf,
  );
  const pretty = await page.locator("#bf").textContent();
  assert.ok(pretty.includes("\n"), "pretty output is multiline");

  step("run prints 42");
  await page.click("#run");
  await page.waitForSelector('#result[data-tone="ok"]');
  assert.equal(await page.locator("#out").textContent(), "42\n", "output is 42");

  step("sample select reloads and re-highlights");
  await page.selectOption("#sample", "sieve");
  assert.match(await page.locator("#src").inputValue(), /sieve/, "sieve loads");
  assert.ok(
    (await page.locator("#src-hl").innerHTML()).includes("hl-kw"),
    "source highlighted",
  );
  await page.selectOption("#sample", "arithmetic");

  step("animate runs the program to done");
  await page.$eval("#viz-speed", (el) => {
    el.value = "1000";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.match(
    await page.locator("#viz-speed-label").textContent(),
    /k steps\/s/,
    "speed label follows slider",
  );
  await page.click("#viz-play");
  await page.waitForSelector('#viz-state[data-tone="done"]', { timeout: 180000 });
  assert.equal(await page.locator("#viz-out").textContent(), "42\n", "animated output");
  assert.match(await page.locator("#viz-stats").textContent(), /steps/, "stats shown");

  // Steps round-trip through the worker; wait for each to land.
  const stepOnce = async () => {
    const before = await page.locator("#viz-stats").textContent();
    await page.click("#viz-step");
    await page.waitForFunction(
      (b) => document.getElementById("viz-stats").textContent !== b,
      before,
    );
  };

  step("step and reset");
  await page.click("#viz-reset");
  await page.waitForFunction(() =>
    document.getElementById("viz-state").textContent.startsWith("ready"),
  );
  await stepOnce();
  assert.match(
    await page.locator("#viz-state").textContent(),
    /paused at step 1/,
    "single step pauses",
  );

  step("tape cells keep a fixed height while labels show");
  for (let i = 0; i < 20; i++) {
    if ((await page.locator("#viz-tape .act:not(:empty)").count()) > 0) break;
    await stepOnce();
  }
  assert.ok(
    (await page.locator("#viz-tape .act:not(:empty)").count()) > 0,
    "an action label is on screen",
  );
  const cellHeight = async () =>
    (await page.locator("#viz-tape .cell").first().boundingBox()).height;
  const before = await cellHeight();
  for (let i = 0; i < 6; i++) {
    await stepOnce();
    assert.equal(await cellHeight(), before, `stable height at step ${i + 1}`);
  }

  await page.screenshot({ path: shot, fullPage: true });
  step(`screenshot saved to ${shot}`);
} finally {
  await browser.close();
  server.close();
}

assert.deepEqual(failures, [], `clean console:\n${failures.join("\n")}`);
console.log("e2e ok");
