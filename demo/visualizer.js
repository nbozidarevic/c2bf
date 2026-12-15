// Execution visualizer: drives a `bf-stepper.js` machine with
// requestAnimationFrame, highlighting the current instruction and
// rendering a live tape window plus streaming output.
//
// Transpiled programs are huge (up to ~2 MB of commands), so the
// code pane shows a sliding window around the program counter
// instead of the whole program, and output text is capped.

import { createStepper } from "./bf-stepper.js";

// Commands each side of the code window center, and how far the
// program counter may roam from it before the window recenters.
// Like the tape window, this stays put through small loops instead
// of sliding on every step.
const WINDOW_BEFORE = 140;
const WINDOW_AFTER = 140;
const CODE_MARGIN = 100;
// Tape cells each side of the window center, and how far the
// pointer may roam from it before the window recenters. The window
// stays put while the pointer oscillates inside the margin (the
// common loop case); single steps can only reach margin + 1, so
// the pointer never sits on the window edge.
const TAPE_RADIUS = 6;
const TAPE_MARGIN = 3;
// Hard stop so a runaway loop cannot hang the tab. Thirty million
// steps is far beyond any sample program; the wasm `run` remains
// available for the authoritative full output.
const STEP_LIMIT = 30_000_000;
// Displayed output cap; the byte total still counts past it.
const OUT_CAP = 4000;

const CLASS_OF = {
  "<": "tk-move",
  ">": "tk-move",
  "+": "tk-cell",
  "-": "tk-cell",
  ",": "tk-io",
  ".": "tk-io",
  "[": "tk-loop",
  "]": "tk-loop",
};

const ESCAPED = { "<": "&lt;", ">": "&gt;", "&": "&amp;" };
const escape = (ch) => ESCAPED[ch] ?? ch;

// Action labels shown under modified tape cells, fading out over
// FADE_MS. Opacity is computed per frame (recreated nodes would
// restart a CSS animation); reduced-motion shows them unfaded.
const ACTION_LABEL = { "+": "++", "-": "--", ",": "READ", ".": "WRITE" };
const FADE_MS = 400;
const REDUCED =
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

const fmtInt = (n) => n.toLocaleString("en-US");

function printable(byte) {
  if (byte === 10) return "\\n";
  if (byte === 9) return "\\t";
  if (byte === 13) return "\\r";
  if (byte >= 32 && byte < 127) return String.fromCharCode(byte);
  return "";
}

export function createVisualizer(els) {
  let vm = null;
  let code = "";
  let inputBytes = new Uint8Array(0);
  let stale = false;
  let playing = false;
  let rafId = 0;
  let lastTick = 0;
  let carry = 0;
  let speed = 2000;
  let decoder = new TextDecoder();
  let decoded = "";
  let decodedBytes = 0;
  let totalBytes = 0;
  let truncated = false;
  let prevCells = new Map();
  let windowCenter = 0;
  let codeCenter = 0;
  const marks = new Map();
  let onState = null;

  function setState(text, tone) {
    els.state.textContent = text;
    els.state.dataset.tone = tone;
    if (onState) onState();
  }

  function renderCode() {
    if (!vm) return;
    const len = vm.length;
    const pc = Math.min(vm.pc, len);
    if (Math.abs(pc - codeCenter) > CODE_MARGIN) codeCenter = pc;
    const lo = Math.max(0, codeCenter - WINDOW_BEFORE);
    const hi = Math.min(len, codeCenter + WINDOW_AFTER);
    let html = "";
    if (lo > 0) html += '<span class="tk-ellipsis">…</span>';
    for (let i = lo; i < hi; i++) {
      const ch = vm.commandAt(i);
      const cls = CLASS_OF[ch] ?? "";
      if (i === pc && vm.status === "running") {
        html += `<span class="tk-cur">${escape(ch)}</span>`;
      } else {
        html += `<span class="${cls}">${escape(ch)}</span>`;
      }
    }
    if (hi < len) html += '<span class="tk-ellipsis">…</span>';
    els.code.innerHTML = html;
    els.pos.textContent =
      vm.status === "running"
        ? `instruction ${fmtInt(pc + 1)} / ${fmtInt(len)}`
        : `${fmtInt(len)} instructions`;
  }

  function stampMark(action, now) {
    const label = ACTION_LABEL[action.op];
    if (label) marks.set(action.at, { label, until: now + FADE_MS });
  }

  function renderTape() {
    if (!vm) {
      els.tape.innerHTML = "";
      return;
    }
    const now = performance.now();
    const ptr = vm.pointer;
    if (Math.abs(ptr - windowCenter) > TAPE_MARGIN) windowCenter = ptr;
    let html = "";
    const seen = new Map();
    for (let at = windowCenter - TAPE_RADIUS; at <= windowCenter + TAPE_RADIUS; at++) {
      const val = vm.cellAt(at);
      seen.set(at, val);
      const flashed = prevCells.has(at) && prevCells.get(at) !== val;
      const cls = at === ptr ? "cell ptr" : "cell";
      const chr = printable(val);
      let act = '<span class="act"></span>';
      const mark = marks.get(at);
      if (mark) {
        if (mark.until <= now) {
          marks.delete(at);
        } else {
          const opacity = REDUCED ? 1 : ((mark.until - now) / FADE_MS).toFixed(2);
          act = `<span class="act" style="opacity:${opacity}">${mark.label}</span>`;
        }
      }
      html += `<div class="${cls}${flashed ? " flash" : ""}"><span class="addr">${at}</span><span class="val">${val}</span><span class="chr">${escape(chr) || "&nbsp;"}</span>${act}</div>`;
    }
    prevCells = seen;
    els.tape.innerHTML = html;
  }

  function renderOutput() {
    if (!vm) return;
    const bytes = vm.outputBytes();
    totalBytes = bytes.length;
    if (decodedBytes < bytes.length && !truncated) {
      const chunk = bytes.slice(decodedBytes, decodedBytes + 8192);
      decoded += decoder.decode(chunk, { stream: true });
      decodedBytes += chunk.length;
      if (decoded.length > OUT_CAP) {
        decoded = decoded.slice(0, OUT_CAP);
        truncated = true;
      }
    }
    els.out.textContent =
      totalBytes === 0
        ? "(no output yet)"
        : truncated
          ? `${decoded}… (+${fmtInt(totalBytes - decodedBytes)} more bytes)`
          : decoded;
  }

  function renderStats() {
    if (!vm) {
      els.stats.innerHTML = "";
      return;
    }
    els.stats.innerHTML =
      `<span>steps <b>${fmtInt(vm.steps)}</b></span>` +
      `<span>pointer <b>${vm.pointer}</b></span>` +
      `<span>cell <b>${vm.cellAt(vm.pointer)}</b></span>` +
      `<span>input <b>${vm.inputUsed}/${vm.inputLength}</b> bytes</span>` +
      `<span>output <b>${fmtInt(totalBytes)}</b> bytes</span>`;
  }

  function render() {
    renderCode();
    renderTape();
    renderOutput();
    renderStats();
  }

  function finish(status) {
    playing = false;
    els.wrap.dataset.playing = "false";
    if (status === "done") {
      setState(`done in ${fmtInt(vm.steps)} steps`, "done");
    } else if (status === "limit") {
      setState(
        `step limit reached (${fmtInt(STEP_LIMIT)}) — Run gives full output`,
        "error",
      );
    } else {
      setState(`error: ${vm.error}`, "error");
    }
    render();
  }

  function tick(now) {
    if (!playing) return;
    const dt = Math.min(0.1, (now - lastTick) / 1000 || 0);
    lastTick = now;
    carry += speed * dt;
    let n = Math.floor(carry);
    carry -= n;
    // Bound work per frame so the tab stays responsive even at the
    // fastest speed; the remainder rides on `carry`.
    n = Math.min(n, 250_000);
    // Only the frame's last cell action gets a label: at low speed
    // that is every action, at high speed a readable sample.
    let lastLabeled = null;
    while (n-- > 0 && vm.status === "running") {
      if (vm.steps >= STEP_LIMIT) break;
      vm.step();
      const action = vm.lastAction;
      if (action) lastLabeled = action;
    }
    if (lastLabeled) stampMark(lastLabeled, now);
    if (vm.status !== "running") {
      finish(vm.status);
      return;
    }
    if (vm.steps >= STEP_LIMIT) {
      finish("limit");
      return;
    }
    render();
    rafId = requestAnimationFrame(tick);
  }

  return {
    onStateChange(cb) {
      onState = cb;
    },
    hasProgram() {
      return vm !== null;
    },
    isStale() {
      return stale;
    },
    isPlaying() {
      return playing;
    },
    setSpeed(sps) {
      speed = sps;
    },
    load(nextCode, nextInput) {
      code = nextCode;
      inputBytes = nextInput;
      vm = createStepper(code, inputBytes);
      stale = false;
      playing = false;
      cancelAnimationFrame(rafId);
      els.wrap.dataset.playing = "false";
      decoder = new TextDecoder();
      decoded = "";
      decodedBytes = 0;
      totalBytes = 0;
      truncated = false;
      prevCells = new Map();
      windowCenter = 0;
      codeCenter = 0;
      marks.clear();
      carry = 0;
      setState(
        vm.status === "running"
          ? `ready — ${fmtInt(vm.length)} instructions`
          : "ready — empty program",
        "idle",
      );
      render();
    },
    markStale() {
      if (!vm) return;
      stale = true;
      this.pause();
      setState("edited — Animate reloads the program", "idle");
    },
    play() {
      if (!vm || vm.status !== "running") return false;
      if (playing) return true;
      playing = true;
      els.wrap.dataset.playing = "true";
      setState("playing", "play");
      lastTick = performance.now();
      carry = 0;
      rafId = requestAnimationFrame(tick);
      return true;
    },
    pause() {
      if (!playing) return;
      playing = false;
      cancelAnimationFrame(rafId);
      els.wrap.dataset.playing = "false";
      setState(`paused at step ${fmtInt(vm.steps)}`, "idle");
    },
    stepOnce() {
      if (!vm || vm.status !== "running") return false;
      this.pause();
      if (vm.steps >= STEP_LIMIT) {
        finish("limit");
        return false;
      }
      vm.step();
      const action = vm.lastAction;
      if (action) stampMark(action, performance.now());
      if (vm.status !== "running") finish(vm.status);
      else {
        setState(`paused at step ${fmtInt(vm.steps)}`, "idle");
        render();
      }
      return true;
    },
    reset() {
      if (!vm) return;
      this.load(code, inputBytes);
    },
    isFinished() {
      return vm !== null && vm.status !== "running";
    },
  };
}