// Parity test for the demo visualizer stepper (`demo/bf-stepper.js`)
// against the Rust runner semantics (`rs/src/runner.rs`).
// Usage: node rs/wasm/stepper-smoke.mjs
// Exits nonzero on the first failed assertion.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ERR_UNCLOSED_OPEN,
  ERR_UNEXPECTED_CLOSE,
  createStepper,
  filterCommands,
} from "../../demo/bf-stepper.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function runToEnd(code, input) {
  const vm = createStepper(code, input);
  const status = vm.run();
  assert.notEqual(status, "running", "stepper halts");
  return vm;
}

// Unit cases mirroring `rs/src/runner.rs` tests.
assert.deepEqual(
  [...runToEnd("++[>+++[>++++<-]<-]>>.", "").outputBytes()],
  [0x18],
  "nested loops",
);
assert.deepEqual([...runToEnd("+++,.", "").outputBytes()], [3], "EOF keeps cell");
assert.deepEqual([...runToEnd(",.,.", "A").outputBytes()], [65, 65], "EOF repeats");
assert.deepEqual([...runToEnd(",,.", "AB").outputBytes()], [66], "bytewise input");
assert.deepEqual([...runToEnd("x+x+.\n", "").outputBytes()], [2], "ignores non-commands");
assert.deepEqual([...runToEnd("<+.", "").outputBytes()], [1], "negative index");
assert.deepEqual(
  [...runToEnd("<".repeat(600) + "+.", "").outputBytes()],
  [1],
  "far negative growth",
);
assert.deepEqual(
  [...runToEnd(">".repeat(2000) + "+.", "").outputBytes()],
  [1],
  "far positive growth",
);
assert.deepEqual(
  [...runToEnd("<+<+>>+.<.", "").outputBytes()],
  [1, 1],
  "oscillation keeps values",
);
assert.deepEqual([...runToEnd("-.", "").outputBytes()], [255], "wraps down");
assert.deepEqual(
  [...runToEnd("+".repeat(256) + ".", "").outputBytes()],
  [0],
  "wraps up",
);
assert.deepEqual([...runToEnd("[.+]+.", "").outputBytes()], [1], "skipped loop");
assert.deepEqual(
  [...runToEnd("[[[]]]+.", "").outputBytes()],
  [1],
  "nested skip",
);
assert.deepEqual(
  [...runToEnd("+++[>+++<-]>.", "").outputBytes()],
  [9],
  "loop re-entry",
);

let vm = runToEnd("+.]", "");
assert.equal(vm.status, "error");
assert.equal(vm.error, ERR_UNEXPECTED_CLOSE);
assert.deepEqual([...vm.outputBytes()], [1], "partial output precedes error");

vm = runToEnd("++[>>", "");
assert.equal(vm.status, "error");
assert.equal(vm.error, ERR_UNCLOSED_OPEN);

vm = runToEnd("[>>", "");
assert.equal(vm.status, "error", "zero-cell open without match errors");
assert.equal(vm.error, ERR_UNCLOSED_OPEN);

vm = runToEnd("", "");
assert.equal(vm.status, "done", "empty program halts");
assert.equal(vm.steps, 0);

// Step-level behavior for the animation: one instruction per step,
// with the program counter and pointer exposed.
vm = createStepper("+>+", "");
assert.equal(vm.status, "running");
assert.equal(vm.pc, 0);
vm.step();
assert.equal(vm.pc, 1);
assert.equal(vm.cellAt(0), 1);
vm.step();
assert.equal(vm.pointer, 1);
assert.equal(vm.status, "running");
vm.step();
assert.equal(vm.status, "done");
assert.equal(vm.steps, 3);
assert.equal(vm.cellAt(1), 1);

// lastAction reports the cell action of the most recent step for
// animation labels, or null when the step touched no cell.
vm = createStepper("+>,.<", "A");
assert.equal(vm.lastAction, null, "no action before the first step");
vm.step();
assert.deepEqual(vm.lastAction, { op: "+", at: 0 });
vm.step();
assert.equal(vm.lastAction, null, "moves report nothing");
vm.step();
assert.deepEqual(vm.lastAction, { op: ",", at: 1 });
vm.step();
assert.deepEqual(vm.lastAction, { op: ".", at: 1 });
vm.step();
assert.equal(vm.lastAction, null, "moves report nothing");
vm = runToEnd("+.]", "");
assert.equal(vm.status, "error");
assert.equal(vm.lastAction, null, "errors report nothing");
vm = createStepper(",", "");
vm.step();
assert.deepEqual(vm.lastAction, { op: ",", at: 0 }, "eof reads still report");

// Incremental output and the shared command filter.
vm = createStepper("+.+.", "");
vm.step();
assert.deepEqual([...vm.outputBytes(0)], [], "no output yet");
vm.step();
assert.deepEqual([...vm.outputBytes(0)], [1], "full output");
assert.deepEqual([...vm.outputBytes(1)], [], "nothing new");
vm.step();
vm.step();
assert.deepEqual([...vm.outputBytes(1)], [2], "tail output only");
assert.equal(filterCommands("a+\n[] b"), "+[]", "filter drops noise");

// Every `tests/run` fixture: byte-exact output on success, the exact
// Rust message on failure. The unbalanced `.out` files hold the CLI
// error text (stderr plus usage), so only the first line applies.
for (const file of readdirSync(join(root, "tests/run"))) {
  if (!file.endsWith(".bf")) continue;
  const name = join(root, "tests/run", file.slice(0, -3));
  const code = readFileSync(name + ".bf");
  const input = readFileSync(name + ".in");
  const expected = readFileSync(name + ".out");
  vm = runToEnd(code, input);
  if (file.startsWith("unbalanced")) {
    assert.equal(vm.status, "error", `${file} errors`);
    const firstLine = expected.toString("utf8").split("\n")[0];
    assert.equal(vm.error, firstLine, `${file} message`);
  } else {
    assert.equal(vm.status, "done", `${file} halts`);
    assert.deepEqual([...vm.outputBytes()], [...expected], `${file} output`);
  }
}

// Transpiled-scale program: `branch.bf` (5.6 KB of generated code)
// runs to the output its C source prints. `branch.in` is empty;
// the C prints T1, F2, T3, F4, N and a newline by inspection.
vm = runToEnd(
  readFileSync(join(root, "tests/golden/bf/branch.bf")),
  readFileSync(join(root, "tests/compile/branch.in")),
);
assert.equal(vm.status, "done", "branch.bf halts");
assert.deepEqual(
  [...vm.outputBytes()],
  [...Buffer.from("T1F2T3F4N\n", "utf8")],
  "branch.bf output",
);

console.log("stepper parity: all assertions passed");
