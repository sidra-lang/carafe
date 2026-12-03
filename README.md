# Carafe

Pure-Geisha, fine-grained **Signals + Retained-Mode Node Tree** cross-platform GPU UI framework—zero Electron/WebView, zero Skia bloat, idiomatic zero-macro Geisha API.

## Highlights

- **Zero-Boilerplate Geisha API**:
  - Multi-parameter `concept Live s a | s -> a`: one unified API (`text`, `bg`, `border`, `visible`, `width`, `ink`) accepts static constants, `Signal a`, `Memo a`, or `() -> a` closures—static values allocate zero effects after monomorphization.
  - Implicit scoped parent stack + `|>` pipe modifiers (`col(() -> { ... }) |> fill |> pad(24.0) |> gap(12.0)`).
  - Ergonomic signal operators (`:=`, `+=`, `-=`, `~=`).
  - **Zero-macro `std.generic` UI deriving**: `data Tab : Eq, Choice { ... }` → `tabs(active)`; `data Prefs : Eq, Form { ... }` → `form(prefs)` with compile-time `KnownLabel` field & constructor names.
- **4-Primitive Flat GPU Pipeline**:
  - SDF rounded rects with independent 4-side crisp borders (`Quad`), native GPU Glyph Atlas (`TextRun`), crisp strokes (`Line`), and per-instance hardware clip discard packed into flat `MutArray Float32`/`Int32`/`String` for 1-shot submission.
- **Real Cross-Platform Hosts (M1)**:
  - **macOS (`host/apple/carafe_macos.m`)**: Metal + CoreText + AppKit (`NSTextInputClient` CJK IME) + offscreen Retina `--shot` PNG capture (~3.1 MB native binary).
  - **Web (`host/web/carafe.js`)**: `wasm-gc` + WebGL2 + Canvas2D Glyph Atlas + hidden `<input>` CJK IME proxy (~464 KB `.wasm` + 18 KB host JS).
- **Deterministic Headless Testing & SMT Proofs**:
  - `carafe.tester` runs pointer, keyboard, scroll, and CJK IME flows plus layout/scroll fault audits without a window; 42 core geometry/color/clip functions are statically proved by `geisha verify`.

## Quick Start

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 geisha check
MACOSX_DEPLOYMENT_TARGET=14.0 geisha verify
MACOSX_DEPLOYMENT_TARGET=14.0 geisha test

# Build & run native macOS Metal showcase
make showcase-native && ./build/carafe-showcase

# Build & serve Web WasmGC + WebGL2 showcase
make serve
```
