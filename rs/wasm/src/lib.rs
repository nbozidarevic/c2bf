//! WebAssembly adapter over [`c2bf_core`]: `compile`, `run`,
//! `format`, and `compile_cells` for the browser demo and the npm
//! package.
//!
//! Kept in its own crate so `c2bf-core` never depends on
//! `wasm-bindgen` (pollution veto, see
//! `docs/decisions/0006-distribution-adapters.md`). The exported
//! functions are thin wrappers: strings in, strings or byte arrays
//! out, errors as thrown strings.
//!
//! - `compile`/`format_code` return UTF-8 strings: transpiled and
//!   formatted Brainfuck contain only ASCII commands, newlines, and
//!   spaces.
//! - `run` returns a byte array (`Uint8Array`): program output may
//!   contain arbitrary bytes, including NULs.

use wasm_bindgen::prelude::*;

/// Transpile C source to Brainfuck (plus a trailing newline, as the
/// CLI emits). Throws the compile diagnostic on failure.
#[wasm_bindgen]
pub fn compile(src: &str) -> Result<String, JsValue> {
    c2bf_core::compile::compile(src.as_bytes())
        .map(|bf| String::from_utf8_lossy(&bf).into_owned())
        .map_err(|e| JsValue::from_str(&e.msg))
}

/// Allocated tape cells for C source (the `cells` half of the
/// `compile -s` line; the byte half is `compile`'s output length).
/// Throws the compile diagnostic on failure.
#[wasm_bindgen]
pub fn compile_cells(src: &str) -> Result<usize, JsValue> {
    c2bf_core::compile::compile_program(src.as_bytes())
        .map(|program| program.cells)
        .map_err(|e| JsValue::from_str(&e.msg))
}

/// Run a Brainfuck program with `input` on stdin. Throws the runner
/// error (e.g. unbalanced brackets) on failure; partial output is
/// discarded.
#[wasm_bindgen]
pub fn run(code: &str, input: &[u8]) -> Result<Vec<u8>, JsValue> {
    let mut input = input;
    let mut output = Vec::new();
    c2bf_core::runner::run(code.as_bytes(), &mut input, &mut output)
        .map(|()| output)
        .map_err(JsValue::from_str)
}

/// Pretty-print (`minify == false`) or minify Brainfuck code.
#[wasm_bindgen]
pub fn format_code(code: &str, minify: bool) -> String {
    let mut output = Vec::new();
    c2bf_core::format::format(code.as_bytes(), &mut output, minify);
    String::from_utf8_lossy(&output).into_owned()
}

/// Library version (the crate version).
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compile_run_round_trip() {
        let bf = compile("int main() { printf(\"%d\\n\", 6 * 7); }").unwrap();
        assert!(bf.ends_with('\n'));
        assert_eq!(run(&bf, &[]).unwrap(), b"42\n");
    }

    // Error paths are covered by the Node smoke test (smoke.cjs):
    // constructing a JsValue outside wasm panics, so the Err arms
    // cannot be exercised by native unit tests.

    #[test]
    fn format_minifies() {
        assert_eq!(format_code("a + b [ignored]", true), "+[]\n");
    }

    #[test]
    fn stats_cells_sane_and_deterministic() {
        let src = "int main() { printf(\"%d\\n\", 6 * 7); }";
        let cells = compile_cells(src).unwrap();
        assert!(cells > 0);
        assert_eq!(cells, compile_cells(src).unwrap());
    }
}
