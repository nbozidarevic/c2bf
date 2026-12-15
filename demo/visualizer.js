// Execution visualizer: renders snapshots from the worker
// (`worker.js`), which owns the stepper, the pacing loop, and the
// WASM calls. The main thread never steps the machine itself, so
// animation cannot block clicks, scrolling, or tab switching.
//
// `exec` bridges to the worker: `send` fire-and-forget,
// `request` resolves with the answering snapshot, `onSnapshot`
// subscribes to the play stream. Snapshots carry pc/pointer/steps,
// tape diffs, incremental output, the frame's last action label,
// and terminal status; the code window renders from a main-side
// filtered copy of the program (`filterCommands`, the same helper
// the stepper uses, so both agree on instruction numbering).
import { filterCommands } from "./bf-stepper.js";

// Commands each side of the code window center, and how far the
// program counter may roam from it before the window recenters.
const WINDOW_BEFORE = 140;
const WINDOW_AFTER = 140;
const CODE_MARGIN = 100;

// Tape cells each side of the window center, and how far the
// pointer may roam before recentering (see the code window).
const TAPE_RADIUS = 6;
const TAPE_MARGIN = 3;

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

export function createVisualizer(els, exec) {
  let has = false;
  let stale = false;
  let playing = false;
  let status = "running";
  let lastError = null;
  let code = "";
  let inputBytes = new Uint8Array(0);
  let cmds = "";
  let pc = 0;
  let pointer = 0;
  let steps = 0;
  let inputUsed = 0;
  let inputLength = 0;
  let tape = new Map();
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
    const len = cmds.length;
    const at = Math.min(pc, len);
    if (Math.abs(at - codeCenter) > CODE_MARGIN) codeCenter = at;
    const lo = Math.max(0, codeCenter - WINDOW_BEFORE);
    const hi = Math.min(len, codeCenter + WINDOW_AFTER);
    let html = "";
    if (lo > 0) html += '<span class="tk-ellipsis">…</span>';
    for (let i = lo; i < hi; i++) {
      const ch = cmds[i];
      const cls = CLASS_OF[ch] ?? "";
      if (i === at && status === "running") {
        html += `<span class="tk-cur">${escape(ch)}</span>`;
      } else {
        html += `<span class="${cls}">${escape(ch)}</span>`;
      }
    }
    if (hi < len) html += '<span class="tk-ellipsis">…</span>';
    els.code.innerHTML = html;
    els.pos.textContent =
      status === "running"
        ? `instruction ${fmtInt(at + 1)} / ${fmtInt(len)}`
        : `${fmtInt(len)} instructions`;
  }

  function renderTape() {
    const now = performance.now();
    if (Math.abs(pointer - windowCenter) > TAPE_MARGIN) windowCenter = pointer;
    let html = "";
    const seen = new Map();
    for (let at = windowCenter - TAPE_RADIUS; at <= windowCenter + TAPE_RADIUS; at++) {
      const val = tape.get(at) ?? 0;
      seen.set(at, val);
      const flashed = prevCells.has(at) && prevCells.get(at) !== val;
      const cls = at === pointer ? "cell ptr" : "cell";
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
    els.out.textContent =
      totalBytes === 0
        ? "(no output yet)"
        : truncated
          ? `${decoded}… (+${fmtInt(totalBytes - decodedBytes)} more bytes)`
          : decoded;
  }

  function renderStats() {
    els.stats.innerHTML =
      `<span>steps <b>${fmtInt(steps)}</b></span>` +
      `<span>pointer <b>${pointer}</b></span>` +
      `<span>cell <b>${tape.get(pointer) ?? 0}</b></span>` +
      `<span>input <b>${inputUsed}/${inputLength}</b> bytes</span>` +
      `<span>output <b>${fmtInt(totalBytes)}</b> bytes</span>`;
  }

  function render() {
    renderCode();
    renderTape();
    renderOutput();
    renderStats();
  }

  function finish() {
    playing = false;
    els.wrap.dataset.playing = "false";
    if (status === "done") {
      setState(`done in ${fmtInt(steps)} steps`, "done");
    } else if (status === "limit") {
      setState("step limit reached — Run gives full output", "error");
    } else {
      setState(`error: ${lastError}`, "error");
    }
    render();
  }

  function onSnapshot(snap) {
    status = snap.status;
    lastError = snap.error;
    pc = snap.pc;
    pointer = snap.pointer;
    steps = snap.steps;
    inputUsed = snap.inputUsed;
    inputLength = snap.inputLength;
    for (const [at, val] of snap.touched) tape.set(at, val);
    totalBytes += snap.output.length;
    if (!truncated) {
      decoded += decoder.decode(snap.output, { stream: true });
      decodedBytes += snap.output.length;
      if (decoded.length > OUT_CAP) {
        decoded = decoded.slice(0, OUT_CAP);
        truncated = true;
      }
    }
    if (snap.action) {
      const label = ACTION_LABEL[snap.action.op];
      if (label) marks.set(snap.action.at, { label, until: performance.now() + FADE_MS });
    }
    if (status !== "running") {
      if (!truncated) decoded += decoder.decode();
      finish();
    } else {
      render();
    }
  }

  exec.onSnapshot(onSnapshot);

  return {
    onStateChange(cb) {
      onState = cb;
    },
    hasProgram() {
      return has;
    },
    isStale() {
      return stale;
    },
    isPlaying() {
      return playing;
    },
    setSpeed(sps) {
      exec.send({ kind: "exec-speed", sps });
    },
    async load(nextCode, nextInput) {
      has = true;
      code = nextCode;
      inputBytes = nextInput;
      cmds = filterCommands(code);
      tape = new Map();
      decoder = new TextDecoder();
      decoded = "";
      decodedBytes = 0;
      totalBytes = 0;
      truncated = false;
      prevCells = new Map();
      windowCenter = 0;
      codeCenter = 0;
      marks.clear();
      playing = false;
      els.wrap.dataset.playing = "false";
      // The answering snapshot paints the initial state; then the
      // ready label replaces whatever it set.
      await exec.request({ kind: "exec-load", code, input: inputBytes });
      stale = false;
      setState(
        status === "running"
          ? `ready — ${fmtInt(cmds.length)} instructions`
          : "ready — empty program",
        "idle",
      );
    },
    markStale() {
      if (!has) return;
      stale = true;
      this.pause();
      setState("edited — Animate reloads the program", "idle");
    },
    play() {
      if (!has || status !== "running") return false;
      if (playing) return true;
      playing = true;
      els.wrap.dataset.playing = "true";
      setState("playing", "play");
      exec.send({ kind: "exec-play" });
      return true;
    },
    pause() {
      if (!playing) return;
      playing = false;
      exec.send({ kind: "exec-pause" });
      els.wrap.dataset.playing = "false";
      setState(`paused at step ${fmtInt(steps)}`, "idle");
    },
    async stepOnce() {
      if (!has || status !== "running") return false;
      this.pause();
      await exec.request({ kind: "exec-step" });
      if (status === "running") {
        setState(`paused at step ${fmtInt(steps)}`, "idle");
      }
      return true;
    },
    reset() {
      if (!has) return Promise.resolve();
      return this.load(code, inputBytes);
    },
    isFinished() {
      return has && status !== "running";
    },
  };
}
