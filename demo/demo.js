// Demo wiring: load the wasm-pack `--target web` build from ./pkg/
// and hook up the Transpile / Run buttons plus the visualizer.
// No framework, no bundler. The WASM import is dynamic so the page
// still renders (with an error status) when the bundle is absent,
// e.g. a local checkout without a `wasm-pack` build.
import { createVisualizer } from "./visualizer.js";
import { highlightBf, highlightC } from "./highlight.js";

const srcEl = document.getElementById("src");
const srcHlEl = document.getElementById("src-hl");
const inputEl = document.getElementById("input");
const sampleEl = document.getElementById("sample");
const bfEl = document.getElementById("bf");
const bfMetaEl = document.getElementById("bf-meta");
const outEl = document.getElementById("out");
const statusEl = document.getElementById("status");
const statusTextEl = document.getElementById("status-text");
const resultEl = document.getElementById("result");
const compileBtn = document.getElementById("compile");
const runBtn = document.getElementById("run");
const copyBtn = document.getElementById("copy-bf");
const fmtRawBtn = document.getElementById("fmt-raw");
const fmtPrettyBtn = document.getElementById("fmt-pretty");

// Sample programs, one per supported feature area. The sources are
// duplicated in rs/wasm/smoke.cjs, which asserts each one transpiles
// and runs to its expected output; keep the two copies in sync.
const SAMPLES = {
  arithmetic: {
    src: "int main() {\n  printf(\"%d\\n\", 6 * 7);\n}\n",
    input: "",
  },
  loop: {
    // Bare declarators (`int n;`) are rejected: every declaration
    // needs an initializer.
    src: "int main() {\n  int n = 0;\n  int s = 0;\n  int i = 1;\n  scanf(\"%d\", &n);\n  while (i <= n) {\n    s += i;\n    i++;\n  }\n  printf(\"%d\\n\", s);\n}\n",
    input: "5\n",
  },
  strings: {
    src: "int main() {\n  char s[6] = \"hello\";\n  printf(\"%s, %s!\\n\", s, \"world\");\n}\n",
    input: "",
  },
  functions: {
    src: "int square(int x) {\n  return x * x;\n}\n\nint main() {\n  printf(\"%d\\n\", square(9));\n}\n",
    input: "",
  },
  pointers: {
    src: "int main() {\n  int x = 41;\n  int *p = &x;\n  *p = *p + 1;\n  printf(\"%d\\n\", x);\n}\n",
    input: "",
  },
  braced: {
    src: "int main() {\n  int a[3] = {10, 20, 30};\n  char s[] = {\"hi\"};\n  printf(\"%d,%d,%d,%s\\n\", a[0], a[1], a[2], s);\n}\n",
    input: "",
  },
  formats: {
    src: "int main() {\n  int a = 0;\n  scanf(\"%i\", &a);\n  printf(\"%d,%o,%X\\n\", a, a, a);\n}\n",
    input: "0xff\n",
  },
  sieve: {
    src: "int main() {\n  int n = 30;\n  int sieve[31] = {0};\n  int i = 0;\n  int p = 2;\n  int m = 0;\n  int k = 2;\n  while (i <= n) {\n    sieve[i] = 1;\n    i++;\n  }\n  sieve[0] = 0;\n  sieve[1] = 0;\n  while (p * p <= n) {\n    if (sieve[p] == 1) {\n      m = p * p;\n      while (m <= n) {\n        sieve[m] = 0;\n        m += p;\n      }\n    }\n    p++;\n  }\n  while (k <= n) {\n    if (sieve[k] == 1) {\n      printf(\"%d \", k);\n    }\n    k++;\n  }\n  printf(\"\\n\");\n}\n",
    input: "",
  },
};

let wasm = null;
let rawBf = "";
let rawCells = null;
let dirty = true;
let pretty = false;

const decoder = new TextDecoder();
const fmtInt = (n) => n.toLocaleString("en-US");

function setStatus(text, state) {
  statusTextEl.textContent = text;
  statusEl.dataset.state = state;
}

// Results land next to the buttons that produced them (the header
// pill keeps a copy): green for success, red for failure.
function setResult(text, tone) {
  resultEl.textContent = text;
  resultEl.dataset.tone = tone;
}

function showError(err) {
  const text = `Error: ${err}`;
  setStatus(text, "error");
  setResult(text, "error");
}

function pop(el) {
  el.classList.remove("pop");
  void el.offsetWidth;
  el.classList.add("pop");
}

function commandCount(bf) {
  const match = bf.match(/[<>\+\-,\.\[\]]/g);
  return match ? match.length : 0;
}

function renderBf() {
  if (!rawBf) {
    bfEl.textContent = "(nothing transpiled yet)";
    bfMetaEl.textContent = "";
    return;
  }
  const shown = pretty && wasm ? wasm.format_code(rawBf, false) : rawBf;
  // Pretty output ends with a newline; raw does too. Trim one for display.
  const trimmed = shown.replace(/\n$/, "");
  // Huge programs skip highlighting rather than building a
  // million-span DOM; the text stays byte-identical.
  const html = highlightBf(trimmed);
  if (html === null) {
    bfEl.textContent = trimmed;
  } else {
    bfEl.innerHTML = html;
  }
  bfEl.classList.toggle("stale", dirty);
  bfMetaEl.textContent =
    `${fmtInt(commandCount(rawBf))} commands · ${fmtInt(rawBf.length)} bytes` +
    (rawCells === null ? "" : ` · ${fmtInt(rawCells)} cells`) +
    (html === null ? " · too large to highlight" : "") +
    (dirty ? " · edited, re-transpile" : "");
}

function transpile() {
  const bf = wasm.compile(srcEl.value);
  rawBf = bf;
  // Same input, so this cannot fail when compile succeeded; it is
  // the `cells` half of the `compile -s` line.
  rawCells = wasm.compile_cells(srcEl.value);
  dirty = false;
  renderBf();
  pop(bfEl);
  return bf;
}

function markDirty() {
  dirty = true;
  if (rawBf) renderBf();
  viz.markStale();
}

// Visualizer -------------------------------------------------------

const vizPlayBtn = document.getElementById("viz-play");
const vizStepBtn = document.getElementById("viz-step");
// Reset is pure JS and stays enabled; everything else needs WASM.
const wasmGated = [compileBtn, runBtn, vizPlayBtn, vizStepBtn, fmtRawBtn, fmtPrettyBtn];
const viz = createVisualizer({
  wrap: document.getElementById("viz-code-wrap"),
  state: document.getElementById("viz-state"),
  code: document.getElementById("viz-code"),
  pos: document.getElementById("viz-pos"),
  tape: document.getElementById("viz-tape"),
  out: document.getElementById("viz-out"),
  stats: document.getElementById("viz-stats"),
});

viz.onStateChange(() => {
  vizPlayBtn.textContent = viz.isPlaying() ? "Pause" : "Animate";
});

vizPlayBtn.addEventListener("click", () => {
  if (!wasm) {
    showError("WebAssembly not loaded");
    return;
  }
  if (viz.isPlaying()) {
    viz.pause();
    return;
  }
  try {
    if (!viz.hasProgram() || viz.isStale() || dirty) transpile();
    if (viz.isStale() || !viz.hasProgram()) {
      viz.load(rawBf, new TextEncoder().encode(inputEl.value));
    } else if (viz.isFinished()) {
      viz.reset();
    }
    viz.play();
  } catch (err) {
    showError(err);
  }
});

vizStepBtn.addEventListener("click", () => {
  if (!wasm) {
    showError("WebAssembly not loaded");
    return;
  }
  try {
    if (!viz.hasProgram() || viz.isStale() || dirty) transpile();
    if (viz.isStale() || !viz.hasProgram()) {
      viz.load(rawBf, new TextEncoder().encode(inputEl.value));
    }
    viz.stepOnce();
  } catch (err) {
    showError(err);
  }
});

document.getElementById("viz-reset").addEventListener("click", () => {
  viz.reset();
});

// Log-scale speed: 1 step/s up to 200k steps/s.
const speedEl = document.getElementById("viz-speed");
const speedLabel = document.getElementById("viz-speed-label");
const SPEED_MIN = Math.log(1);
const SPEED_MAX = Math.log(200_000);

function speedFromSlider() {
  const t = Number(speedEl.value) / 1000;
  return Math.round(Math.exp(SPEED_MIN + t * (SPEED_MAX - SPEED_MIN)));
}

function renderSpeed() {
  const sps = speedFromSlider();
  viz.setSpeed(sps);
  speedLabel.textContent =
    sps < 1000 ? `${sps} steps/s` : `${(sps / 1000).toFixed(1)}k steps/s`;
}

speedEl.addEventListener("input", renderSpeed);
renderSpeed();

// Editor events ----------------------------------------------------

function renderSrcHighlight() {
  // The trailing newline keeps the overlay pre the same height as
  // the textarea when the source ends with a blank line.
  srcHlEl.innerHTML = highlightC(srcEl.value) + "\n";
}

function loadSample() {
  const sample = SAMPLES[sampleEl.value];
  srcEl.value = sample.src;
  inputEl.value = sample.input;
  markDirty();
  renderSrcHighlight();
}

sampleEl.addEventListener("change", loadSample);
srcEl.addEventListener("input", () => {
  markDirty();
  renderSrcHighlight();
});
inputEl.addEventListener("input", markDirty);

// Keep the highlight overlay aligned with the textarea.
srcEl.addEventListener("scroll", () => {
  srcHlEl.parentElement.scrollTop = srcEl.scrollTop;
  srcHlEl.parentElement.scrollLeft = srcEl.scrollLeft;
});

// Tab inserts two spaces (the samples' indent) instead of moving focus.
srcEl.addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  event.preventDefault();
  const start = srcEl.selectionStart ?? srcEl.value.length;
  const end = srcEl.selectionEnd ?? srcEl.value.length;
  srcEl.value = `${srcEl.value.slice(0, start)}  ${srcEl.value.slice(end)}`;
  srcEl.selectionStart = srcEl.selectionEnd = start + 2;
  markDirty();
  renderSrcHighlight();
});

compileBtn.addEventListener("click", () => {
  if (!wasm) {
    showError("WebAssembly not loaded");
    return;
  }
  setStatus("Transpiling…", "working");
  setResult("Transpiling…", "working");
  try {
    transpile();
    const text = `Transpiled ok (c2bf ${wasm.version()}).`;
    setStatus(text, "ok");
    setResult(text, "ok");
  } catch (err) {
    showError(err);
  }
});

runBtn.addEventListener("click", () => {
  if (!wasm) {
    showError("WebAssembly not loaded");
    return;
  }
  setStatus("Transpiling…", "working");
  setResult("Transpiling…", "working");
  try {
    const bf = transpile();
    const input = new TextEncoder().encode(inputEl.value);
    const output = wasm.run(bf, input);
    outEl.textContent = decoder.decode(output);
    pop(outEl);
    const text = `Ran ok (c2bf ${wasm.version()}).`;
    setStatus(text, "ok");
    setResult(text, "ok");
  } catch (err) {
    showError(err);
  }
});

// Ctrl/Cmd+Enter transpiles and runs from either textarea.
for (const el of [srcEl, inputEl]) {
  el.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      runBtn.click();
    }
  });
}

function setFormat(wantPretty) {
  pretty = wantPretty;
  fmtRawBtn.setAttribute("aria-pressed", String(!wantPretty));
  fmtPrettyBtn.setAttribute("aria-pressed", String(wantPretty));
  try {
    renderBf();
  } catch (err) {
    showError(err);
  }
}

fmtRawBtn.addEventListener("click", () => setFormat(false));
fmtPrettyBtn.addEventListener("click", () => setFormat(true));

copyBtn.addEventListener("click", async () => {
  if (!rawBf) return;
  try {
    await navigator.clipboard.writeText(bfEl.textContent);
    copyBtn.textContent = "Copied";
  } catch {
    copyBtn.textContent = "Copy failed";
  }
  setTimeout(() => {
    copyBtn.textContent = "Copy";
  }, 1200);
});

// Boot -------------------------------------------------------------

loadSample();
for (const btn of wasmGated) btn.disabled = true;
try {
  wasm = await import("./pkg/c2bf_wasm.js");
  await wasm.default();
  for (const btn of wasmGated) btn.disabled = false;
  setStatus(`Ready (c2bf ${wasm.version()}).`, "ready");
} catch (err) {
  showError(`failed to load WebAssembly: ${err}`);
}
