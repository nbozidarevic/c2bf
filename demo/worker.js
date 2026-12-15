// Web Worker owning every heavy job on the demo page: WASM
// compile/run/format/stats, Brainfuck highlighting for big
// programs, and visualizer execution. The main thread only renders
// snapshots, so animation never blocks clicks, scrolling, or tab
// switching. Loaded as a module worker (`new Worker(..., { type:
// "module" })`); no special headers needed (plain postMessage,
// no SharedArrayBuffer).
//
// Protocol: requests carry `kind` (RPC ones also `id`, echoed by
// the reply). Snapshots stream during play and answer exec-load /
// exec-step via `ack`:
// - {id, kind:"compile", src} -> {id, ok, bf/cells?/error?}
// - {id, kind:"run", code, input} -> {id, ok, output?/error?}
// - {id, kind:"format", code, minify} -> {id, ok, text}
// - {id, kind:"highlight", code} -> {id, ok, html} (`html` is null
//   past the span budget, like `highlightBf`)
// - {id, kind:"exec-load", code, input} -> snapshot
// - {kind:"exec-play"/"exec-pause"/"exec-speed", sps?} (no reply)
// - {id, kind:"exec-step"} -> snapshot
import init, { compile, compile_cells, format_code, run, version } from "./pkg/c2bf_wasm.js";
import { createStepper } from "./bf-stepper.js";
import { highlightBf } from "./highlight.js";

// Hard stop so a runaway loop cannot spin the worker forever.
// Thirty million steps is far beyond any sample program; the WASM
// `run` remains available for the authoritative full output.
const STEP_LIMIT = 30_000_000;

let vm = null;
let speed = 2000;
let carry = 0;
let lastTick = 0;
let sent = 0;
let timer = null;

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function postSnapshot(ack, touched, action) {
  const tail = vm.outputBytes(sent);
  sent += tail.length;
  let status = vm.status;
  if (status === "running" && vm.steps >= STEP_LIMIT) status = "limit";
  postMessage({
    type: "snapshot",
    ack,
    status,
    pc: vm.pc,
    pointer: vm.pointer,
    steps: vm.steps,
    inputUsed: vm.inputUsed,
    inputLength: vm.inputLength,
    touched: [...touched],
    output: tail,
    action,
    error: vm.error,
  });
}

function tick() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000 || 0);
  lastTick = now;
  carry += speed * dt;
  let n = Math.floor(carry);
  carry -= n;
  // Bound work per tick so one frame of animation stays cheap even
  // at the fastest speed; the remainder rides on `carry`.
  n = Math.min(n, 250_000);
  const touched = new Map();
  let lastLabeled = null;
  while (n-- > 0 && vm.status === "running") {
    if (vm.steps >= STEP_LIMIT) break;
    vm.step();
    const action = vm.lastAction;
    if (action) {
      lastLabeled = action;
      touched.set(action.at, vm.cellAt(action.at));
    }
  }
  if (vm.status !== "running" || vm.steps >= STEP_LIMIT) stopTimer();
  postSnapshot(null, touched, lastLabeled);
}

onmessage = (event) => {
  const msg = event.data;
  switch (msg.kind) {
    case "exec-load": {
      stopTimer();
      vm = createStepper(msg.code, msg.input);
      carry = 0;
      sent = 0;
      postSnapshot(msg.id, new Map(), null);
      return;
    }
    case "exec-play": {
      if (!vm || timer !== null) return;
      lastTick = performance.now();
      carry = 0;
      timer = setInterval(tick, 16);
      tick();
      return;
    }
    case "exec-pause": {
      stopTimer();
      return;
    }
    case "exec-speed": {
      speed = msg.sps;
      return;
    }
    case "exec-step": {
      stopTimer();
      if (!vm) return;
      const touched = new Map();
      let action = null;
      if (vm.steps < STEP_LIMIT) {
        vm.step();
        action = vm.lastAction;
        if (action) touched.set(action.at, vm.cellAt(action.at));
      }
      postSnapshot(msg.id, touched, action);
      return;
    }
    default: {
      // RPC: run the WASM export and echo `id`.
      try {
        let result;
        switch (msg.kind) {
          case "compile":
            result = { bf: compile(msg.src), cells: compile_cells(msg.src) };
            break;
          case "run":
            result = { output: run(msg.code, msg.input) };
            break;
          case "format":
            result = { text: format_code(msg.code, msg.minify) };
            break;
          case "highlight":
            result = { html: highlightBf(msg.code) };
            break;
          default:
            throw new Error(`unknown worker request: ${msg.kind}`);
        }
        postMessage({ id: msg.id, ok: true, ...result });
      } catch (err) {
        postMessage({ id: msg.id, ok: false, error: String(err) });
      }
    }
  }
};

try {
  await init();
  postMessage({ type: "ready", version: version() });
} catch (err) {
  postMessage({ type: "init-error", error: String(err) });
}
