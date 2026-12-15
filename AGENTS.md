# AGENTS.md — Carafe Architecture & Maintenance Rules

**Carafe** is a pure-Sidra, fine-grained Signals + retained-node-tree cross-platform GPU UI framework (`macOS` Metal + CoreText, `Web` WasmGC + WebGL2, with iOS/Windows/Linux/Android following the same 4-primitive GPU ABI).

## Branch, Worktree & Pull Request Workflow

`main` is gated by `Test & WasmGC Build (linux-x86_64)`. `Test & Native Metal Smoke (darwin-arm64)` runs automatically on `push` to `main`, `workflow_dispatch`, PRs touching `host/apple/**`/`sidra.toml`/`Makefile`, or PRs labeled `run-macos`.

1. **Never edit or commit directly on `main` in `~/code/carafe`**:
   - Keep `~/code/carafe` strictly on clean `main` (`git pull --ff-only`).
   - Open an isolated `git worktree` on a feature/fix branch (`git -C ~/code/carafe worktree add -b <type>/<topic> <workspace>/carafe-wt origin/main`).
2. **Open a Pull Request & wait for CI before merging**:
   - Push your branch (`git push -u origin <branch>`), open a PR via `gh pr create`, and merge only after required CI checks pass.
   - Do not self-merge breaking public API changes without user review.

## Architectural Invariants

1. **Zero host FFI in core modules**:
   - All modules except `src/host.sdr` must stay 100% pure Sidra so `sidra test`, `sidra check`, and `sidra verify` run headlessly on every OS.
2. **Thin Host Policy (Strict Anti-Bloat Rule — Do NOT Add Logic to `host/`)**:
   - `host/web/*` and `host/apple/*` are **strictly thin platform IO + GPU execution adapters**.
   - **Never implement any of the following in JS, Objective-C, or C host code**:
     - Gesture recognition: long-press timers, double-tap detection, pan deadzones, horizontal/vertical axis locking, velocity sampling, or edge-swipe arbitration.
     - Scroll physics & animation math: inertia deceleration (`0.998^dt`), rubber-band curves, spring return, consecutive-flick velocity stacking, finger prediction, scrollbar thumb geometry, or overscan refill decisions.
     - Layout, hit-testing, state machines, or UI/business logic.
     - Legacy dual-track compatibility shims for deprecated Wasm exports (e.g. legacy 2-space IME sentinels).
   - **Where new logic MUST go**: Every cross-platform interaction, gesture, timing, or physics feature belongs in pure Sidra (`src/scroll.sdr`, `src/headless.sdr`, `src/app.sdr`, etc.) and must be tested deterministically in `tests/spec.sdr`. Hosts may only forward raw OS/DOM events and execute minimal render/IO primitives declared in `src/host.sdr` (such as `carafe_host_present` and `carafe_host_present_scroll`).
   - **No Artificial Hard Line Caps**:
     - Keep platform hosts thin ("能不写 host 就不写 host" — never put cross-platform gestures, physics, layout, or state logic in host code), while allowing genuine OS/DOM/WebGL2/GPU platform bridges without artificial hard line caps.
     - Test UI/gesture/physics logic in `tests/spec.sdr`, not Node DOM mocks in `tests/web_wasm_smoke.mjs`.
     - `make check-host-budget` reports line counts as non-failing info and checks for forbidden scroll/gesture patterns in `host/web/carafe.js`.
   - Any PR touching `host/` must explicitly justify why the change is strictly OS/WebGL2/DOM-specific and cannot live in pure Sidra.
3. **Framework-First Unified Primitives & 120Hz Compositor-First Hot Path**:
   - Generalize reusable transitions, continuous gestures, page/overlay slides, and scroll-state persistence as unified Carafe primitives; never push per-screen frame-by-frame animation state machines or local workarounds onto downstream apps.
   - Every continuous frame-driven interaction (scrolling, finger drag, tab/page transitions, overlay/zoom motion) must share the same GPU compositor fast path (`DirtyComposite` / layer transforms + 120Hz interactive drag cadence) across both interactive drag and inertia/easing frames, demoting cleanly back to Base Layer 0 at rest — never triggering per-frame `DirtyLayout`, `DirtyPaint`, or UI rebuilds on Base/page layers (isolate concurrent header chrome in fixed-size layers).
   - Every new or modified continuous interaction/transition path must ship with regression tests asserting both zero per-frame Base/page relayout & rebuild during motion and cross-transition state invariants (scroll persistence, zero blank first frame, preview-to-settled alignment).
4. **Host ABI parity**:
   - Any change to `src/paint.sdr` command layout or `src/host.sdr` externs must stay strictly synchronized across `host/apple/carafe_apple_core.h`, `host/apple/carafe_macos.m`, `host/apple/carafe_ios.m`, and `host/web/carafe.js`.
5. **Sidra Taste & Flat Visual Identity**:
   - No `Mk*` constructor prefixes (use same-name shorthand `data Rect { ... }`).
   - Use `cell`/`@`/`<-` (never deprecated `cellNew`/`cellGet`/`cellSet`).
   - Keep flat content gradient-free and shadow-free. Reserve restrained, soft diffuse shadows and translucent hairlines for floating surfaces (menus, tooltips and dialogs).
6. **macOS deployment target**:
   - Always pass `MACOSX_DEPLOYMENT_TARGET=14.0` when building native macOS binaries.

## Verification Commands

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 sidra check
MACOSX_DEPLOYMENT_TARGET=14.0 sidra verify
MACOSX_DEPLOYMENT_TARGET=14.0 sidra test
make check-host-budget
make showcase-web && node tests/web_wasm_smoke.mjs
node tests/web_renderer_test.mjs  # Chrome or CHROME_BIN
make test-apple-svg test-apple-renderer  # macOS
MACOSX_DEPLOYMENT_TARGET=14.0 make showcase-native && ./build/carafe-showcase --smoke
```
