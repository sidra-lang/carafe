# AGENTS.md — Carafe Architecture & Maintenance Rules

**Carafe** is a pure-Geisha, fine-grained Signals + retained-node-tree cross-platform GPU UI framework (`macOS` Metal + CoreText, `Web` WasmGC + WebGL2, with iOS/Windows/Linux/Android following the same 4-primitive GPU ABI).

## Architectural Invariants

1. **Zero host FFI in core modules**:
   - All modules except `src/host.gsa` must stay 100% pure Geisha so `geisha test`, `geisha check`, and `geisha verify` run headlessly on every OS.
2. **Host ABI parity**:
   - Any change to `src/paint.gsa` command layout or `src/host.gsa` externs must stay strictly synchronized across `host/apple/carafe_macos.m` and `host/web/carafe.js`.
3. **Geisha Taste & Flat Visual Identity**:
   - No `Mk*` constructor prefixes (use same-name shorthand `data Rect { ... }`).
   - Use `cell`/`@`/`<-` (never deprecated `cellNew`/`cellGet`/`cellSet`).
   - Built-in theme & kit use flat solid fills and crisp 1px borders (no gradients, no drop shadows).
4. **macOS deployment target**:
   - Always pass `MACOSX_DEPLOYMENT_TARGET=14.0` when building native macOS binaries.

## Verification Commands

```sh
MACOSX_DEPLOYMENT_TARGET=14.0 geisha check
MACOSX_DEPLOYMENT_TARGET=14.0 geisha verify
MACOSX_DEPLOYMENT_TARGET=14.0 geisha test
make showcase-native
make showcase-web
```
