# WebAssembly adapter (`c2bf-wasm`)

A `wasm-bindgen` adapter over `c2bf-core`, kept in its own crate so
the core never depends on `wasm-bindgen` (pollution veto, see
`docs/decisions/0006-distribution-adapters.md`). It exports
`compile`, `run`, `format_code`, and `version` for the browser demo
and local bundler builds. The adapter adds no behavior.

## Build

`wasm-pack` builds the crate for a chosen target. `demo/pkg/` is the
`web` build output directory (gitignored build artifact). Run this
from the repo root with an absolute out-dir: `wasm-pack` resolves a
relative one against the crate directory, so `demo/pkg` alone lands
in `rs/wasm/demo/pkg` and the demo page 404s on the bundle.

```
wasm-pack build rs/wasm --target web --out-dir "$PWD/demo/pkg"
```

For Node (smoke tests, bundlers):

```
wasm-pack build rs/wasm --target bundler --out-dir /tmp/c2bf-pkg
```

## Tests

Rust unit tests (plain functions, no browser needed):

```
cargo test --manifest-path rs/wasm/Cargo.toml
```

Node smoke test against a `--target nodejs` build:

```
wasm-pack build rs/wasm --target nodejs --out-dir /tmp/c2bf-node-pkg
node rs/wasm/smoke.cjs /tmp/c2bf-node-pkg
```

Stepper parity test (no build needed: it imports the demo page's
pure-JS stepper and checks it against the Rust runner's unit
cases, every `tests/run` fixture, and one transpiled-scale
golden program):

```
node rs/wasm/stepper-smoke.mjs
```

Highlighter test (also build-free: pins the demo page's C and
Brainfuck highlighters against exact-output cases, including
HTML-escaping):

```
node rs/wasm/highlight-smoke.mjs
```

End-to-end demo test (headless Chromium via Playwright,
pinned to the version in the `wasm` CI job): serves `demo/`
with its built `pkg/` bundle and clicks through Transpile,
Pretty, Run, sample switching, and the full Animate/Step/Reset
cycle, failing on any console or page error:

```
wasm-pack build rs/wasm --target web --out-dir "$PWD/demo/pkg"
mkdir -p /tmp/c2bf-e2e && cd /tmp/c2bf-e2e && npm init -y >/dev/null
npm install playwright@1.66.0 --no-audit --no-fund
./node_modules/.bin/playwright install chromium
cd "$OLDPWD" && node rs/wasm/e2e.mjs /tmp/c2bf-e2e demo /tmp/c2bf-e2e.png
```

Both builds and all four checks run in the `wasm` CI job,
which also uploads the end-to-end screenshot as an artifact.

## Build stability

`wasm-pack` is pinned to `v0.15.1` in CI (`ci.yml`, `pages.yml`):
the install action resolves "latest" nondeterministically (both
v0.9.1 and v0.15.1 were installed on different runs), and the
`wasm-opt` step then failed intermittently on the emitted module
with `Only 1 table definition allowed in MVP` (bundled binaryen
too old for the `wasm-bindgen` 0.2.130 output). `wasm-opt` is
therefore disabled in `Cargo.toml` (`[package.metadata.wasm-pack.
profile.release]`); the demo needs no binaryen optimization. Bump
the pin deliberately and watch the `wasm` job, rather than letting
the action float. (A one-off `EXDEV` rename failure while the
action installed into `~/.cargo/bin` also occurred; it resolved on
the next run and is treated as a transient installer flake.)

The demo page's sample programs live in `demo/demo.js` and are
duplicated in `smoke.cjs`, which asserts each one transpiles and
runs to its expected output; keep the two copies in sync.

## No npm publishing

No npm package will be published for `c2bf` (owner decision,
2026-11-01). Do not run `npm publish`. The `--target bundler`
output is for local bundler use only. CI validates that output's
shape with `npm pack --dry-run`, which contacts no registry and
publishes nothing.

## Demo site (GitHub Pages, deploys automatically)

`demo/` is a static page using the `web` build. Deploying it to
GitHub Pages happens automatically on pushes touching `demo/`, `rs/`,
or the workflow itself, or by manual dispatch of
`.github/workflows/pages.yml`, after enabling Pages in the repo
settings (Settings → Pages → Source: GitHub Actions). The build it
uses is the same one CI verifies.
