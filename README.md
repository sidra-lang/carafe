# Carafe

Pure-Sidra, fine-grained **Signals + Retained-Mode Node Tree** cross-platform GPU UI framework—zero Electron/WebView, zero Skia bloat, idiomatic zero-macro Sidra API running identically on **macOS (Metal + CoreText + AppKit)**, **iOS (Metal + CoreText + UIKit)**, and **Web (`wasm-gc` + WebGL2 + Canvas Glyph Atlas)**.

## Highlights (v0.2 · M2 + Loom Ready)

- **Zero-Boilerplate Sidra API**:
  - Multi-parameter `concept Live s a | s -> a`: one unified API (`text`, `richText`, `image`, `bg`, `border`, `visible`, `width`, `ink`) accepts static constants, `Signal a`, `Memo a`, or `() -> a` closures—static values allocate zero effects after monomorphization.
  - Implicit scoped parent stack + `|>` pipe modifiers (`col(() -> { ... }) |> fill |> pad(24.0) |> gap(12.0)`).
  - Ergonomic signal operators (`:=`, `+=`, `-=`, `~=`).
  - **Zero-macro `std.generic` UI deriving**: `data Tab { ... } : Eq, Choice` → `tabs(active)`; `data Prefs { ... } : Eq, Form` → `form(prefs)` (via `carafe-ui`) with compile-time `KnownLabel` field & constructor names.
- **4-Primitive Flat GPU Pipeline**:
  - `OP_QUAD` (SDF rounded rects + independent 4-side crisp borders), `OP_TEXT` (native GPU Glyph Atlas with dual-page eviction on Web), `OP_LINE`, and `OP_IMAGE` (async GPU image textures with rounded SDF clip & aspect fit modes), packed into flat `MutArray Float32`/`Int32`/`String` for 1-shot submission.
- **General-Purpose Controls, `carafe.kit` & Native GPU Charts (`carafe.kit`, `carafe.overlay`, `carafe.chart`)**:
  - **Two-Layer Decoupled `carafe.kit`**:
    - **Headless Behavior Primitives** (zero hardcoded visual skin): `pressable`/`pressableWith` (hover/disabled/loading/focus/min hit-target/`ariaLabel`), `headlessTabs`/`headlessTabsOn` (selection + `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard nav), `asyncSwitch`/`asyncSwitchLive` (4-state `AsyncLoading`/`AsyncError`/`AsyncEmpty`/`AsyncReady` dispatcher), and skin-agnostic portal engines (`overlayHostWith`, `anchoredPortal`, `modalPortal`, `openModalPortal`).
    - **Implicit Reactive `KitTheme` Environment**: `provideTheme` / `useTheme` with built-in Light & Dark presets, adaptive `ScaleCompact` (desktop) / `ScaleTouch` (mobile) hit-target scales, and site-wide style strategy tokens (`withTabStyle`, `withRowStyle`, `withFieldStyle`, `withButtonBorder`, `withFloating`, `withThemeScale`) so apps reskin cleanly without hardcoding component internals.
    - **Token-Driven Semantic Components & Managed Overlays**: `kitButton`/`iconButton`, `listRow`, `section`, `segmentedTabs`, `textField`/`searchField` (`:focus-within` hairline + clear button), `emptyState`, `asyncView`/`asyncViewLive`, plus in-place managed portals under a 1-line root `overlayHost` (`actionMenu`/`iconMenuTrigger`, `anchoredPopover`, pass-through `showToast`/`showUndoToast`, `showConfirm`/`confirmDialog`, `openModal`/`managedModal`) with automatic anchor measurement, viewport flip/clamp, mutual exclusion, and `Escape`/scrim dismissal.
    - Pure-Sidra composition helpers (`colV`, `rowV`, `stackV`, `views`, `|> place`) eliminating repetitive `let _ = ...; ()` boilerplate.
  - Multi-line `textArea` (`\n`, `ArrowUp`/`ArrowDown`, `submitOnEnter` / `Shift+Enter`, `Cmd+Z` Undo/Redo, mouse drag selection, `Cmd+C/X/V` clipboard, CJK IME), read-only `selectableText`, inline `richParagraph` (bold, inline `code`, clickable links), `codeBlock` (horizontal scroll + Copy), `disclosure`, draggable `splitPane`, `ScrollController` (`stickToBottom`, scrollbar thumb drag, touch pan scroll), and O(visible) `virtualList`.
  - Custom GPU `canvas` / `onPaint` + local `onPointerMove` primitives powering zero-dependency native GPU charts (`sparkline`, `barChart`, `hbarChart`, `lineChart`, `areaChart`, `donutChart`, `scatterChart`) with hover/tap inspection tooltips across WebGL2, macOS Metal, and iOS Metal.
- **Platform Async & System Bridge (`carafe.async`)**:
  - Async HTTP (`httpRequest`/`httpGet`/`httpPostJson`), SSE event streaming (`sseSubscribe`), timers (`setTimeout`/`setInterval`), clipboard (`copyText`/`pasteText`), `openUrl`, and background redraw wake-up—100% deterministically mockable in `carafe.tester`.
- **Stateful Hot Module Replacement (`carafe.hmr` + `host/web/carafe.js`)**:
  - Zero-dependency persisted signals (`hmrInt`, `hmrFloat`, `hmrBool`, `hmrString`, `hmrChoice`, `hmrSignal`) plus automatic preservation of Light/Dark theme, `scrollBox` offsets, and tagged input focus/caret across hot reloads (`carafe_hmr_save` / `carafe_hmr_restore` / `carafe_hmr_dispose`).
  - Web host performs atomic zero-flash WasmGC hot-swaps on the same live WebGL2 context + 4K Glyph Atlas + image texture cache, with automatic `/__hmr` SSE client (auto-activated via `<meta name="carafe-hmr">`, zero overhead in production) and a flat compile-error overlay. Pair with `web.sdr`'s `web.hmr` for a 100% pure-Sidra, zero-Node/Vite HMR dev server.
- **3 Cross-Platform GPU Hosts**:
  - **macOS (`host/apple/carafe_macos.m` + `carafe_apple_core.h`)**: Metal + CoreText + AppKit + `NSTextInputClient` + `NSURLSession` + Retina `--shot`.
  - **iOS (`host/apple/carafe_ios.m` + `carafe_apple_core.h`)**: Metal + CoreText + UIKit + `UIKeyInput` + touch scrolling + `NSURLSession`.
  - **Web (`host/web/carafe.js`)**: `wasm-gc` + WebGL2 + dual-page Canvas2D Glyph Atlas + `OP_IMAGE` + touch scrolling + `fetch`/`EventSource`/timers/clipboard + CJK IME proxy.

## Quick Start

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 sidra check
MACOSX_DEPLOYMENT_TARGET=14.0 sidra verify
MACOSX_DEPLOYMENT_TARGET=14.0 sidra test

# Build & run native macOS Metal showcase
make showcase-native && ./build/carafe-showcase

# Build & serve Web WasmGC + WebGL2 showcase
make serve

# Build iOS Simulator Metal + UIKit `.app`
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer make showcase-ios-sim
```

## `carafe.kit` Example (Zero-Boilerplate Pure Sidra)

```sidra
use std.control.{(|>)}
use carafe.{signal, get, (:=), fill, fillW, pad, gap, alignStretch}
use carafe.icon.{iconMoreHorizontal, iconEdit, iconTrash}
use carafe.kit.{
    ScaleCompact, ScaleTouch, TabPill, kitThemeFor, withTabStyle, provideTheme,
    colV, place,
    BtnPrimary, kitButton, section, ListRowOptions, listRowWith, listRowOptions,
    tabItemCount, segmentedTabs, searchField,
    AsyncReady, asyncView,
    overlayHost, iconMenuTrigger, menuItemIcon, menuDivider, menuDangerIcon,
    showUndoToast, confirmOptions, showConfirm
}

def appView(): Void = {
    let dark = signal(false);
    let tab = signal("active");
    let query = signal("");
    let state = signal(AsyncReady(["Alpha", "Beta"]));

    provideTheme(() -> kitThemeFor(get(dark), ScaleCompact), () ->
        overlayHost(() -> {
            colV(() -> [
                segmentedTabs([
                    tabItemCount("active", "Active", () -> Some(2)),
                    tabItemCount("all", "All", () -> None),
                ], tab),
                searchField(query, "Search…"),
                asyncView(state, () -> (), "Nothing here", items ->
                    section("Items", () -> {
                        for name in items {
                            listRowWith(name, ListRowOptions {
                                ..listRowOptions(),
                                rowTrailing: Some(() -> iconMenuTrigger(iconMoreHorizontal(), "Actions", () -> [
                                    menuItemIcon(iconEdit(), "Rename", () -> ()),
                                    menuDivider(),
                                    menuDangerIcon(iconTrash(), "Delete", () ->
                                        showUndoToast("Deleted " + name, "Undo", () -> ())
                                    ),
                                ]) |> place),
                            }) |> place
                        }
                    }) |> place
                ),
            ]) |> fill |> pad(20.0) |> gap(12.0) |> alignStretch |> place
        })
    )
}
```
