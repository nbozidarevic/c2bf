// Syntax highlighters for the demo page: pure functions (no DOM),
// importable from both the page (`demo.js`) and Node
// (`rs/wasm/highlight-smoke.mjs`, run by the CI `wasm` job).
//
// `highlightC` tokenizes the c2bf C subset: the 17 tokenizer
// keywords (`rs/src/token.rs` `KEYWORDS`) plus the contextual
// `typedef`/`enum` constructs, preprocessor lines, strings, char
// literals, numbers, and both comment styles. `struct`/`union`
// are intentionally left plain: the subset does not accept them.
// `highlightBf` colors the eight commands with the visualizer's
// `tk-*` classes and refuses oversized programs (see below).
//
// Everything is HTML-escaped: highlighter output is injected via
// `innerHTML`, and C sources routinely contain `<`, `>`, and `&`
// (`#include <stdio.h>`, `i <= n`, `&x`).

const ESCAPED = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (ch) => ESCAPED[ch]);
}

// 17 tokenizer keywords plus the two contextual constructs.
const C_KEYWORDS = new Set([
  "int",
  "char",
  "short",
  "void",
  "if",
  "else",
  "switch",
  "case",
  "default",
  "while",
  "do",
  "for",
  "break",
  "continue",
  "return",
  "sizeof",
  "goto",
  "typedef",
  "enum",
]);

const C_PATTERNS = [
  [/^[ \t]*#[^\n]*/my, "hl-pp"],
  [/\/\/[^\n]*/y, "hl-com"],
  [/\/\*[\s\S]*?(?:\*\/|$)/y, "hl-com"],
  [/"(?:[^"\\\n]|\\.)*(?:"|$)/y, "hl-str"],
  [/'(?:[^'\\\n]|\\.)*(?:'|$)/y, "hl-str"],
  [/\b0[xX][0-9a-fA-F]+\b/y, "hl-num"],
  [/\b\d+(?:\.\d*)?/y, "hl-num"],
  [/[A-Za-z_]\w*/y, null], // keyword check below, else plain
];

export function highlightC(src) {
  let html = "";
  let i = 0;
  while (i < src.length) {
    let matched = false;
    for (const [pattern, cls] of C_PATTERNS) {
      pattern.lastIndex = i;
      const m = pattern.exec(src);
      if (!m || m.index !== i) continue;
      const text = m[0];
      if (cls) {
        html += `<span class="${cls}">${escapeHtml(text)}</span>`;
      } else if (C_KEYWORDS.has(text)) {
        html += `<span class="hl-kw">${text}</span>`;
      } else {
        html += escapeHtml(text);
      }
      i += text.length;
      matched = true;
      break;
    }
    if (!matched) {
      html += escapeHtml(src[i]);
      i++;
    }
  }
  return html;
}

const BF_CLASS = {
  "<": "tk-move",
  ">": "tk-move",
  "+": "tk-cell",
  "-": "tk-cell",
  ",": "tk-io",
  ".": "tk-io",
  "[": "tk-loop",
  "]": "tk-loop",
};

// Colors each command run (consecutive same-class commands share
// one span); other bytes (pretty-mode whitespace) pass through
// escaped. Returns null past `maxSpans` spans so the caller can
// fall back to plain text instead of building a million-span DOM
// for huge generated programs.
export function highlightBf(src, maxSpans = 50000) {
  let spans = 0;
  let prev = "";
  for (const ch of src) {
    const cls = BF_CLASS[ch];
    if (cls && cls !== prev && ++spans > maxSpans) return null;
    prev = cls || "";
  }
  let html = "";
  let open = "";
  const close = () => {
    if (open) {
      html += "</span>";
      open = "";
    }
  };
  for (const ch of src) {
    const cls = BF_CLASS[ch];
    if (cls !== open) {
      close();
      if (cls) {
        html += `<span class="${cls}">`;
        open = cls;
      }
    }
    html += escapeHtml(ch);
  }
  close();
  return html;
}
