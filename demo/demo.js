// Demo wiring: load the wasm-pack `--target web` build from ./pkg/
// and hook up the Transpile / Run buttons plus the visualizer.
// No framework, no bundler. The WASM import is dynamic so the page
// still renders (with an error status) when the bundle is absent,
// e.g. a local checkout without a `wasm-pack` build.
import { createVisualizer } from "./visualizer.js";
import { highlightC } from "./highlight.js";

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

// The worker owns every heavy job (see worker.js); this router
// delivers RPC replies by id and streams snapshots to listeners,
// so the main thread only ever renders.
let worker = null;
let workerReady = false;
let appVersion = "unknown";
let nextMsgId = 1;
const pendingRpc = new Map();
const snapshotListeners = new Set();
let readyResolve;
let readyReject;
const readyPromise = new Promise((resolve, reject) => {
  readyResolve = resolve;
  readyReject = reject;
});

function rpc(kind, payload = {}) {
  return new Promise((resolve, reject) => {
    const id = nextMsgId++;
    pendingRpc.set(id, { resolve, reject });
    worker.postMessage({ ...payload, kind, id });
  });
}

const exec = {
  send(message) {
    worker?.postMessage({ ...message, id: nextMsgId++ });
  },
  request(message) {
    if (!worker) return Promise.reject(new Error("worker unavailable"));
    return new Promise((resolve, reject) => {
      const id = nextMsgId++;
      pendingRpc.set(id, { resolve, reject });
      worker.postMessage({ ...message, id });
    });
  },
  onSnapshot(fn) {
    snapshotListeners.add(fn);
  },
};

function killWorker(err) {
  readyReject(err);
  for (const [, pend] of pendingRpc) pend.reject(err);
  pendingRpc.clear();
  showError(err.message);
}

try {
  worker = new Worker("./worker.js", { type: "module" });
  worker.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === "snapshot") {
      // Listeners run before the ack resolves so views settle first.
      for (const fn of snapshotListeners) fn(msg);
      const pend = pendingRpc.get(msg.ack);
      if (pend) {
        pendingRpc.delete(msg.ack);
        pend.resolve(msg);
      }
      return;
    }
    if (msg.type === "ready") {
      readyResolve(msg.version);
      return;
    }
    if (msg.type === "init-error") {
      readyReject(new Error(msg.error));
      return;
    }
    const pend = pendingRpc.get(msg.id);
    if (!pend) return;
    pendingRpc.delete(msg.id);
    if (msg.ok) pend.resolve(msg);
    else pend.reject(new Error(msg.error));
  };
  worker.onerror = (event) => {
    killWorker(new Error(`worker error: ${event.message ?? event.type}`));
  };
} catch (err) {
  readyReject(err);
}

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

let rawBf = "";
let rawCells = null;
let rawCommands = 0;
let bfTooLarge = false;
let bfToken = 0;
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

// Meta line and stale flag only: cheap, runs on every keystroke.
function renderBfMeta() {
  if (!rawBf) return;
  bfEl.classList.toggle("stale", dirty);
  bfMetaEl.textContent =
    `${fmtInt(rawCommands)} commands · ${fmtInt(rawBf.length)} bytes` +
    (rawCells === null ? "" : ` · ${fmtInt(rawCells)} cells`) +
    (bfTooLarge ? " · too large to highlight" : "") +
    (dirty ? " · edited, re-transpile" : "");
}

// Full Brainfuck pane rebuild (format + highlight in the worker).
// Rapid toggles resolve out of order; only the latest applies.
async function renderBfFull() {
  if (!rawBf) {
    bfEl.textContent = "(nothing transpiled yet)";
    bfMetaEl.textContent = "";
    return;
  }
  const token = ++bfToken;
  const shown = pretty
    ? (await rpc("format", { code: rawBf, minify: false })).text
    : rawBf;
  if (token !== bfToken) return;
  // Pretty output ends with a newline; raw does too. Trim one for display.
  const trimmed = shown.replace(/\n$/, "");
  const html = (await rpc("highlight", { code: trimmed })).html;
  if (token !== bfToken) return;
  // Huge programs skip highlighting rather than building a
  // million-span DOM; the text stays byte-identical.
  bfTooLarge = html === null;
  if (bfTooLarge) bfEl.textContent = trimmed;
  else bfEl.innerHTML = html;
  renderBfMeta();
}

async function transpile() {
  const { bf, cells } = await rpc("compile", { src: srcEl.value });
  rawBf = bf;
  rawCells = cells;
  rawCommands = commandCount(bf);
  dirty = false;
  await renderBfFull();
  pop(bfEl);
  return bf;
}

function markDirty() {
  dirty = true;
  if (rawBf) renderBfMeta();
  viz.markStale();
}

// Visualizer -------------------------------------------------------

const vizPlayBtn = document.getElementById("viz-play");
const vizStepBtn = document.getElementById("viz-step");
// Reset replays local state and stays enabled; everything else needs
// the worker.
const readyGated = [compileBtn, runBtn, vizPlayBtn, vizStepBtn, fmtRawBtn, fmtPrettyBtn];
const viz = createVisualizer({
  wrap: document.getElementById("viz-code-wrap"),
  state: document.getElementById("viz-state"),
  code: document.getElementById("viz-code"),
  pos: document.getElementById("viz-pos"),
  tape: document.getElementById("viz-tape"),
  out: document.getElementById("viz-out"),
  stats: document.getElementById("viz-stats"),
}, exec);

viz.onStateChange(() => {
  vizPlayBtn.textContent = viz.isPlaying() ? "Pause" : "Animate";
});

vizPlayBtn.addEventListener("click", async () => {
  if (!workerReady) {
    showError("worker not ready");
    return;
  }
  if (viz.isPlaying()) {
    viz.pause();
    return;
  }
  try {
    if (!viz.hasProgram() || viz.isStale() || dirty) await transpile();
    if (viz.isStale() || !viz.hasProgram()) {
      await viz.load(rawBf, new TextEncoder().encode(inputEl.value));
    } else if (viz.isFinished()) {
      await viz.reset();
    }
    viz.play();
  } catch (err) {
    showError(err);
  }
});

vizStepBtn.addEventListener("click", async () => {
  if (!workerReady) {
    showError("worker not ready");
    return;
  }
  try {
    if (!viz.hasProgram() || viz.isStale() || dirty) await transpile();
    if (viz.isStale() || !viz.hasProgram()) {
      await viz.load(rawBf, new TextEncoder().encode(inputEl.value));
    }
    await viz.stepOnce();
  } catch (err) {
    showError(err);
  }
});

document.getElementById("viz-reset").addEventListener("click", () => {
  viz.reset().catch((err) => showError(err));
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

compileBtn.addEventListener("click", async () => {
  if (!workerReady) {
    showError("worker not ready");
    return;
  }
  setStatus("Transpiling…", "working");
  setResult("Transpiling…", "working");
  try {
    await transpile();
    const text = `Transpiled ok (c2bf ${appVersion}).`;
    setStatus(text, "ok");
    setResult(text, "ok");
  } catch (err) {
    showError(err);
  }
});

runBtn.addEventListener("click", async () => {
  if (!workerReady) {
    showError("worker not ready");
    return;
  }
  setStatus("Transpiling…", "working");
  setResult("Transpiling…", "working");
  try {
    const bf = await transpile();
    const input = new TextEncoder().encode(inputEl.value);
    const output = (await rpc("run", { code: bf, input })).output;
    outEl.textContent = decoder.decode(output);
    pop(outEl);
    const text = `Ran ok (c2bf ${appVersion}).`;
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

async function setFormat(wantPretty) {
  pretty = wantPretty;
  fmtRawBtn.setAttribute("aria-pressed", String(!wantPretty));
  fmtPrettyBtn.setAttribute("aria-pressed", String(wantPretty));
  try {
    await renderBfFull();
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
for (const btn of readyGated) btn.disabled = true;
try {
  appVersion = await readyPromise;
  workerReady = true;
  for (const btn of readyGated) btn.disabled = false;
  setStatus(`Ready (c2bf ${appVersion}).`, "ready");
} catch (err) {
  showError(`failed to start worker: ${err.message ?? err}`);
}
