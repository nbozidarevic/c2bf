// Pure Brainfuck stepper for the demo visualizer: no DOM, no WASM,
// importable from both the page (`visualizer.js`) and Node
// (`rs/wasm/stepper-smoke.mjs`, run by the CI `wasm` job).
//
// The semantics mirror `rs/src/runner.rs` exactly:
// - `u8` wrapping tape, sparse and unbounded in both directions
//   (observably identical to the Rust growth rules).
// - `,` reads one byte and leaves the cell unchanged on EOF.
// - Non-command bytes are ignored.
// - Unbalanced brackets report the Rust messages verbatim, in
//   execution order: `]` errors when executed, `[` on a zero cell
//   with no match errors when skipped, and leftover depth errors
//   at the end of the program.
// - Partial output is kept when an error fires, like the library
//   (the CLI and the WASM `run` wrapper discard it instead).

// `]` with no matching `[` (`rs/src/runner.rs`, verbatim).
export const ERR_UNEXPECTED_CLOSE =
  "Unbalanced Brainfuck code: unexpected ']'";
// `[` never closed (`rs/src/runner.rs`, verbatim).
export const ERR_UNCLOSED_OPEN = "Unbalanced Brainfuck code: unclosed '['";

const CMD = new Set(["<", ">", "+", "-", ",", ".", "[", "]"]);

// The filtered command stream for `code` (non-commands dropped).
// Shared by the stepper and the visualizer's code-window renderer
// so both agree on what instruction `pc` points at.
export function filterCommands(code) {
  const bytes = toBytes(code);
  let cmds = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    if (CMD.has(char)) cmds += char;
  }
  return cmds;
}

function toBytes(value) {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  return Uint8Array.from(value);
}

// Single-step Brainfuck execution over `code` (string or bytes)
// with `input` (string or bytes) on stdin. The returned handle
// exposes the machine state after every step for animation.
export function createStepper(code, input) {
  const bytes = toBytes(code);
  let cmds = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    if (CMD.has(char)) cmds += char;
  }
  // Jump table, built without failing like the Rust port: unmatched
  // brackets error at runtime, in execution order.
  const jumps = new Int32Array(cmds.length).fill(-1);
  const open = [];
  for (let i = 0; i < cmds.length; i++) {
    if (cmds[i] === "[") open.push(i);
    else if (cmds[i] === "]" && open.length > 0) {
      const match = open.pop();
      jumps[match] = i;
      jumps[i] = match;
    }
  }

  const stdin = toBytes(input ?? new Uint8Array(0));
  const tape = new Map();
  const output = [];
  let cursor = 0;
  let pointer = 0;
  let pc = 0;
  let depth = 0;
  let steps = 0;
  let status = cmds.length === 0 ? "done" : "running";
  let error = null;
  let lastAction = null;

  const cell = (at) => tape.get(at) ?? 0;

  function step() {
    if (status !== "running") return status;
    lastAction = null;
    if (pc >= cmds.length) {
      status = depth !== 0 ? "error" : "done";
      if (status === "error") error = ERR_UNCLOSED_OPEN;
      return status;
    }
    steps++;
    switch (cmds[pc]) {
      case "<":
        pointer--;
        pc++;
        break;
      case ">":
        pointer++;
        pc++;
        break;
      case "+":
        tape.set(pointer, (cell(pointer) + 1) & 0xff);
        lastAction = { op: "+", at: pointer };
        pc++;
        break;
      case "-":
        tape.set(pointer, (cell(pointer) - 1) & 0xff);
        lastAction = { op: "-", at: pointer };
        pc++;
        break;
      case ",":
        if (cursor < stdin.length) tape.set(pointer, stdin[cursor++]);
        lastAction = { op: ",", at: pointer };
        pc++;
        break;
      case ".":
        output.push(cell(pointer));
        lastAction = { op: ".", at: pointer };
        pc++;
        break;
      case "[":
        if (cell(pointer) === 0) {
          if (jumps[pc] === -1) {
            status = "error";
            error = ERR_UNCLOSED_OPEN;
            return status;
          }
          pc = jumps[pc] + 1;
        } else {
          depth++;
          pc++;
        }
        break;
      case "]":
        if (jumps[pc] === -1) {
          status = "error";
          error = ERR_UNEXPECTED_CLOSE;
          return status;
        }
        depth--;
        pc = cell(pointer) !== 0 ? jumps[pc] : pc + 1;
        break;
    }
    if (pc >= cmds.length && status === "running") {
      status = depth !== 0 ? "error" : "done";
      if (status === "error") error = ERR_UNCLOSED_OPEN;
    }
    return status;
  }

  return {
    // One instruction; returns "running", "done", or "error".
    step,
    // Step until halt, an error, or `limit` steps. Returns the
    // status; `steps` tells how far it got.
    run(limit = 100_000_000) {
      while (status === "running" && steps < limit) step();
      return status;
    },
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    // Program counter: index into the filtered command stream.
    get pc() {
      return pc;
    },
    // Filtered command count (what `pc` ranges over).
    get length() {
      return cmds.length;
    },
    commandAt(i) {
      return cmds[i];
    },
    get pointer() {
      return pointer;
    },
    cellAt(at) {
      return cell(at);
    },
    get steps() {
      return steps;
    },
    // The cell action of the most recent step (`{op, at}` with `op`
    // one of `+`, `-`, `,`, `.`), or null when the step touched no
    // cell (moves, brackets, errors) or nothing stepped yet. Drives
    // the visualizer's action labels.
    get lastAction() {
      return lastAction;
    },
    get inputUsed() {
      return cursor;
    },
    get inputLength() {
      return stdin.length;
    },
    // Output bytes from `from` onward (kept on error, like the
    // Rust library). The worker passes its sent offset so snapshots
    // carry only new bytes instead of re-copying all output.
    outputBytes(from = 0) {
      return Uint8Array.from(output.slice(from));
    },
  };
}
