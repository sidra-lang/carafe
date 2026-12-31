# AGENTS.md — Carafe Architecture & Maintenance Rules

**Carafe** is a pure-Sidra, fine-grained Signals + retained-node-tree cross-platform GPU UI framework (`macOS` Metal + CoreText, `Web` WasmGC + WebGL2, with iOS/Windows/Linux/Android following the same 4-primitive GPU ABI).

## Branch, Worktree & Pull Request Workflow

`main` is gated by `Test & WasmGC Build (linux-x86_64)`. `Test & Native Metal Smoke (darwin-arm64)` runs automatically on `push` to `main`, `workflow_dispatch`, PRs touching `src/apple/**`/`src/native.sdr`/`src/sdk_apple/**`/`host/apple/**`/`sidra.toml`/`Makefile`/`examples/showcase/**`, or PRs labeled `run-macos`.

1. **Never edit or commit directly on `main` in `~/code/carafe`**:
   - Keep `~/code/carafe` strictly on clean `main` (`git pull --ff-only`).
   - Open an isolated `git worktree` on a feature/fix branch (`git -C ~/code/carafe worktree add -b <type>/<topic> <workspace>/carafe-wt origin/main`).
2. **Open a Pull Request & wait for CI before merging**:
   - Push your branch (`git push -u origin <branch>`), open a PR via `gh pr create`, and merge only after required CI checks pass.
   - Do not self-merge breaking public API changes without user review.

## vNext Module Architecture

Carafe is organized as a strictly acyclic, pure-Sidra layered DAG (zero L3 / CPS promotion on WasmGC; enforced by `[lints] effect-l3 = "deny"` and `effect-accidental-l3 = "deny"` in `sidra.toml`):

- **L0 Foundations & Host**: `src/geom.sdr` (SMT-verified integer bounds/UTF-8 kernels), `src/color.sdr`, `src/elevation.sdr`, `src/hmr.sdr` (`Generic` `HmrCodec` deriving), `src/sse.sdr`, `src/async.sdr`, `src/locale.sdr`, `src/host.sdr` (minimal thin GPU 4-primitive ABI + OS/DOM IO), `src/tester.sdr`.
- **L1 Reactive & Slim-Facet Tree**: `src/reactive.sdr` (per-`Runtime` `Reactor`, L1 `effect Env` + immutable `EnvFrame`, `defer`-guarded batch/untracked), `src/signal.sdr` (ergonomic reactor facade), `src/tree.sdr` -> `src/layout.sdr` -> `src/hit.sdr` -> `src/render_tree.sdr` (slim core + lazy `Option` facets, opaque handles; `src/flex.sdr` is a thin re-export facade with zero state).
- **L2 Declarative View & Input**: `src/dsl.sdr` (expression-list `Children`, L1 `Build`/`Env`), `src/view.sdr` (modifiers, `Live`, `selectionActions`, `focusController`, `popoverAnchor`), `src/viewport.sdr` (`Viewport`, `SizeClass`, `safeArea`, `keyboardAvoiding`), `src/text.sdr` (shaping, IME, selection), `src/paint.sdr` (GPU commands & layer cache).
- **L3 Scroll & Virtual Lists**: `src/scroll.sdr` (pure Sidra inertia/rubber-band/spring physics & `ScrollSnapshot`), `src/list.sdr` (unified fixed + variable-height `virtualList`, `VirtualListController` with `scrollToKey`/`revealKey`/`keyOffsetY`, SMT-verified window slicing & `verify/list_protocol.sdr`).
- **L4 Motion & Compositor**: `src/anim.sdr` (per-`Runtime` animation clock & springs), `src/motion.sdr` (`AutoLayer`, `TransitionSpec`, `presence`, `crossfadeReveal`, `enterMotion`).
- **L5 Surfaces, Navigation & Focus**: `src/overlay.sdr` (4 unified animated headless primitives: `popover`, `modal`, `adaptiveSheet`, `toastHost`; priority ranks, closing pointer lockout, symmetric reversal & `CoreOverlayStyle` hook), `src/nav.sdr` (`NavigationStack`, `AdaptiveSplit`, `navTrackAnimating`, 120Hz swipe-back), `src/focus.sdr` (unified Responder/Shortcut/Dismiss chain).
- **Pure-Sidra Apple Host (`src/apple/*`, `src/sdk_apple/*`, `src/native.sdr`)**: Zero Objective-C (`.m`/`.mm`) source files and zero `owns_main = true` / `boot_symbol` entry preemption. Native macOS/iOS/Windows apps own `main()` directly and call `carafe.native.runNativeApp()`. `src/apple/` implements SVG rasterization (`svg.sdr`), async HTTP/SSE/Timer/FileHandle/CoreText font config (`async_host.sdr`), Metal Uber renderer & 3-page glyph atlas (`metal_renderer.sdr`), macOS AppKit shell (`macos.sdr`), and iOS UIKit shell (`ios.sdr`) using `sidra-lang/objc.sdr` + `objc-bindgen` bindings (`src/sdk_apple/*`, config in `tools/objc-bindgen-apple.toml`). `host/apple/carafe_host_abi_stubs.c` contains only unreachable link-time fallback stubs for the Web/Windows/Android `extern "carafe_host_*"` declarations in `src/host.sdr`.
- **External L6 Component Library**: `theme`, `icon`, `ui`, `form`, `markdown`, and `chart` live in [`sidra-lang/carafe-components`](https://github.com/sidra-lang/carafe-components). `carafe` core itself depends only on `sidra-lang/objc.sdr` (for the pure-Sidra Apple native host) and exposes `CoreThemeHooks` (`src/app.sdr`) and `CoreOverlayStyle` (`src/overlay.sdr`) for optional theme integration.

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
3. **Verify-First (Formal Verification Default Gate)**:
   - Whenever adding or refactoring pure geometry, layout, scroll math, virtual-list windowing, navigation stack, overlay state machines, or index/slice boundary logic, default to annotating functions with `verified def` (with `requires`/`ensures`/`invariant`/`modifies`) or extracting a pure state kernel checked with `sidra verify --protocol --induction` (see `verify/list_protocol.sdr`).
   - Exact layout geometry invariants use `sidra verify --float-model real` (e.g. `verify/layout_geom_verify.sdr`), and compositor fast-path vs full-relayout equivalence uses `sidra verify --float-model real --equiv fast=spec` (e.g. `verify/comp_scroll_equiv.sdr`), always wired directly to production kernels (single source of truth).
   - Treat `make verify` (including `--float-model real` + `--equiv`) and `make verify-protocol` (`--induction` ∞-step proofs) as mandatory delivery gates alongside `sidra check` and `sidra test`.
4. **Axial Grow Semantics (Zero Cross-Axis Footguns)**:
   - `grow(w)` sets `growMain` strictly along the parent container's **main axis** (horizontal in `row`, vertical in `col`, both in `stack`), leaving the cross axis untouched (`SizeFit` by default so `row(alignMid)` vertically centers and `col(alignMid)` horizontally centers).
   - Prefer explicit axial modifiers when intent is fixed: `growW(w)` (horizontal only), `growH(w)` (vertical only), `growBoth(w)` (explicit both axes). Explicit `width`/`height`/`fillW`/`fillH`/`growW`/`growH`/`growBoth` always override their axis regardless of modifier order.
   - `spacer()` uses `growMain = 1.0` so it absorbs remaining main-axis space without inflating cross-axis bounds.
5. **Framework-First Unified Primitives & 120Hz Compositor-First Hot Path**:
   - Generalize reusable transitions, continuous gestures, page/overlay slides, and scroll-state persistence as unified Carafe primitives (`AutoLayer`, `crossfadeReveal`, `popover`/`modal`/`adaptiveSheet`, `navigationStack`, `virtualList`); never push per-screen frame-by-frame animation state machines or local workarounds onto downstream apps.
   - Every continuous frame-driven interaction (scrolling, finger drag, tab/page transitions, overlay/zoom motion) must share the same GPU compositor fast path (`DirtyComposite` / layer transforms + 120Hz interactive drag cadence) across both interactive drag and inertia/easing frames, demoting cleanly back to Base Layer 0 at rest — never triggering per-frame `DirtyLayout`, `DirtyPaint`, or UI rebuilds on Base/page layers (isolate concurrent header chrome in fixed-size layers).
   - Every new or modified continuous interaction/transition path must ship with regression tests asserting both zero per-frame Base/page relayout & rebuild during motion and cross-transition state invariants (scroll persistence, zero blank first frame, preview-to-settled alignment).
5. **Host ABI parity**:
   - Any change to `src/paint.sdr` command layout or `src/host.sdr` externs must stay strictly synchronized across `src/apple/` (pure-Sidra Metal/AppKit/UIKit), `host/windows/carafe_win.cpp`, `host/android/carafe_android.c`, and `host/web/carafe.js`.
6. **Sidra Taste & Flat Visual Identity**:
   - No `Mk*` constructor prefixes (use same-name shorthand `data Rect { ... }`).
   - Use `cell`/`@`/`<-` (never deprecated `cellNew`/`cellGet`/`cellSet`).
   - Keep flat content gradient-free and shadow-free. Reserve restrained, soft diffuse shadows and translucent hairlines for floating surfaces (menus, tooltips and dialogs).
7. **macOS deployment target**:
   - Always pass `MACOSX_DEPLOYMENT_TARGET=14.0` when building native macOS binaries.

## Verification Commands

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 sidra check
MACOSX_DEPLOYMENT_TARGET=14.0 make verify          # IEEE contracts + --float-model real geometry + --equiv compScroll
MACOSX_DEPLOYMENT_TARGET=14.0 make verify-protocol # 8 protocols with --induction (∞-step proofs)
MACOSX_DEPLOYMENT_TARGET=14.0 sidra test          # core headless + pure-Sidra Apple SVG/Metal/AppKit/iOS specs
make check-host-budget
make showcase-web && node tests/web_wasm_smoke.mjs
node tests/web_renderer_test.mjs  # Chrome or CHROME_BIN
MACOSX_DEPLOYMENT_TARGET=14.0 make showcase-native && ./build/carafe-showcase --smoke
MACOSX_DEPLOYMENT_TARGET=14.0 make showcase-ios-sim
make showcase-android  # Android ARM64 APK (requires Android SDK + NDK + JDK 17)
```

## 纯 Sidra 工程铁律

- **纯 Sidra 铁律**：本仓库业务逻辑一律用纯 Sidra（`.sdr`）编写，只允许最小平台宿主胶水（如系统/Web/Metal/Audio API 桥接）；严禁绕道用 TS/JS/Swift/Python 等写业务逻辑。若 Sidra 语言或标准库对目标平台支持不足，优先补齐 Sidra 自身能力而非在下游绕道。
- **Verify 规范**：可判定不变量优先用 `sidra verify`（`verified def`）覆盖并接入热路径单一事实来源；严禁手写脱离生产迁移函数的独立纸面 `*_protocol.sdr` 模型。
