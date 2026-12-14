// Smoke test for the demo syntax highlighters
// (`demo/highlight.js`). Usage: node rs/wasm/highlight-smoke.mjs
// Exits nonzero on the first failed assertion.
import assert from "node:assert/strict";
import { escapeHtml, highlightBf, highlightC } from "../../demo/highlight.js";

// Escaping: highlighter output lands in `innerHTML`, and C sources
// contain angle brackets, ampersands, and quotes throughout.
assert.equal(escapeHtml('<a&"b">'), "&lt;a&amp;&quot;b&quot;&gt;");
assert.equal(
  highlightC("#include <stdio.h>"),
  '<span class="hl-pp">#include &lt;stdio.h&gt;</span>',
);
assert.equal(
  highlightC("if (i <= n && p) { *p = &x; }"),
  '<span class="hl-kw">if</span> (i &lt;= n &amp;&amp; p) { *p = &amp;x; }',
);

// Token classes.
assert.equal(
  highlightC("int main() {\n  return 0;\n}"),
  '<span class="hl-kw">int</span> main() {\n  <span class="hl-kw">return</span> <span class="hl-num">0</span>;\n}',
);
assert.equal(
  highlightC('printf("%d\\n", 0xff); // done'),
  'printf(<span class="hl-str">&quot;%d\\n&quot;</span>, <span class="hl-num">0xff</span>); <span class="hl-com">// done</span>',
);
assert.equal(
  highlightC("char c = 'a'; /* multi\nline */ typedef int I;"),
  `<span class="hl-kw">char</span> c = <span class="hl-str">'a'</span>; <span class="hl-com">/* multi\nline */</span> <span class="hl-kw">typedef</span> <span class="hl-kw">int</span> I;`,
);

// Keyword boundaries: prefixes and suffixes stay plain, and
// unsupported constructs (`struct`) are left alone.
assert.equal(highlightC("printer xint"), "printer xint");
assert.equal(highlightC("struct S;"), "struct S;");
assert.equal(
  highlightC("  #define E 5"),
  '<span class="hl-pp">  #define E 5</span>',
);

// Brainfuck: one span per command run, other bytes passed through.
assert.equal(
  highlightBf("+<>[]., \n"),
  '<span class="tk-cell">+</span>' +
    '<span class="tk-move">&lt;&gt;</span>' +
    '<span class="tk-loop">[]</span>' +
    '<span class="tk-io">.,</span> \n',
);
assert.equal(
  highlightBf("+++>>-- \n++"),
  '<span class="tk-cell">+++</span>' +
    '<span class="tk-move">&gt;&gt;</span>' +
    '<span class="tk-cell">--</span> \n' +
    '<span class="tk-cell">++</span>',
);
// Oversized programs refuse (caller falls back to plain text);
// the budget counts spans, so long runs cost one.
assert.equal(highlightBf("+++>>>", 2).includes("tk-cell"), true);
assert.equal(highlightBf("+++>>>", 1), null);

console.log("highlight smoke: all assertions passed");
