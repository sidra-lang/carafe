# AGENTS.md — Carafe Architecture & Maintenance Rules

**Carafe** is a pure-Sidra, fine-grained Signals + retained-node-tree cross-platform GPU UI framework (`macOS` Metal + CoreText, `Web` WasmGC + WebGL2, with iOS/Windows/Linux/Android following the same 4-primitive GPU ABI).

## Branch, Worktree & Pull Request Workflow

`main` is gated by `Test & WasmGC Build (linux-x86_64)` and `Test & Native Metal Smoke (darwin-arm64)`.

1. **Never edit or commit directly on `main` in `~/code/carafe`**:
   - Keep `~/code/carafe` strictly on clean `main` (`git pull --ff-only`).
   - Open an isolated `git worktree` on a feature/fix branch (`git -C ~/code/carafe worktree add -b <type>/<topic> <workspace>/carafe-wt origin/main`).
2. **Open a Pull Request & wait for both CI jobs before merging**:
   - Push your branch (`git push -u origin <branch>`), open a PR via `gh pr create`, and merge only after both CI jobs pass.
   - Do not self-merge breaking public API changes without user review.

## Architectural Invariants

1. **Zero host FFI in core modules**:
   - All modules except `src/host.sdr` must stay 100% pure Sidra so `sidra test`, `sidra check`, and `sidra verify` run headlessly on every OS.
2. **Host ABI parity**:
   - Any change to `src/paint.sdr` command layout or `src/host.sdr` externs must stay strictly synchronized across `host/apple/carafe_macos.m` and `host/web/carafe.js`.
3. **Sidra Taste & Flat Visual Identity**:
   - No `Mk*` constructor prefixes (use same-name shorthand `data Rect { ... }`).
   - Use `cell`/`@`/`<-` (never deprecated `cellNew`/`cellGet`/`cellSet`).
   - Built-in theme & kit use flat solid fills and crisp 1px borders (no gradients, no drop shadows).
4. **macOS deployment target**:
   - Always pass `MACOSX_DEPLOYMENT_TARGET=14.0` when building native macOS binaries.

## Verification Commands

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 sidra check
MACOSX_DEPLOYMENT_TARGET=14.0 sidra verify
MACOSX_DEPLOYMENT_TARGET=14.0 sidra test
make showcase-web && node tests/web_wasm_smoke.mjs
MACOSX_DEPLOYMENT_TARGET=14.0 make showcase-native && ./build/carafe-showcase --smoke
```
