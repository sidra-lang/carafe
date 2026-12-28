#!/usr/bin/env bash
set -euo pipefail

# Build `libsidra_runtime_android.a` for aarch64-linux-android28 using NDK clang.
# Usage:
#   host/android/build_runtime.sh [output_archive_path]
# Env overrides:
#   SIDRA_SRC         path to sidra.sdr checkout (default: $HOME/code/sidra.sdr or ../sidra.sdr)
#   SIDRA_BIN         path to sidra compiler (default: sidra in PATH)
#   ANDROID_NDK_HOME  path to Android NDK root (auto-detected under ANDROID_HOME/ndk/*)
#   ANDROID_API       Android API level (default: 28)

OUT_LIB="${1:-build/android/libsidra_runtime_android.a}"
ANDROID_API="${ANDROID_API:-28}"
SIDRA_BIN="${SIDRA_BIN:-$(command -v sidra)}"

if [ -z "${SIDRA_SRC:-}" ]; then
    for cand in "$HOME/code/sidra.sdr" "../sidra.sdr"; do
        if [ -d "$cand/runtime/src" ]; then
            SIDRA_SRC="$cand"
            break
        fi
    done
fi
if [ -z "${SIDRA_SRC:-}" ] || [ ! -d "$SIDRA_SRC/runtime/src" ]; then
    echo "ERROR: SIDRA_SRC not found (set SIDRA_SRC=/path/to/sidra.sdr)" >&2
    exit 1
fi

find_ndk() {
    if [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" ]; then
        echo "$ANDROID_NDK_HOME"
        return 0
    fi
    if [ -n "${ANDROID_NDK_ROOT:-}" ] && [ -d "$ANDROID_NDK_ROOT/toolchains/llvm/prebuilt" ]; then
        echo "$ANDROID_NDK_ROOT"
        return 0
    fi
    local sdk_cands=()
    [ -n "${ANDROID_HOME:-}" ] && sdk_cands+=("$ANDROID_HOME")
    [ -n "${ANDROID_SDK_ROOT:-}" ] && sdk_cands+=("$ANDROID_SDK_ROOT")
    sdk_cands+=("$HOME/Library/Android/sdk" "$HOME/Android/Sdk" "$HOME/.android-sdk" "/usr/local/lib/android/sdk")
    for s in "${sdk_cands[@]}"; do
        if [ -d "$s/ndk" ]; then
            local latest
            latest="$(find "$s/ndk" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
            if [ -n "$latest" ] && [ -d "$latest/toolchains/llvm/prebuilt" ]; then
                echo "$latest"
                return 0
            fi
        fi
    done
    return 1
}

NDK_DIR="$(find_ndk)" || { echo "ERROR: Android NDK not found (set ANDROID_NDK_HOME or ANDROID_HOME)" >&2; exit 1; }
PREBUILT="$(find "$NDK_DIR/toolchains/llvm/prebuilt" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
NDK_BIN="$PREBUILT/bin"
CC="$NDK_BIN/aarch64-linux-android${ANDROID_API}-clang"
AR="$NDK_BIN/llvm-ar"

if [ ! -x "$CC" ]; then
    echo "ERROR: NDK compiler not found: $CC" >&2
    exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "[android-rt] Emitting freestanding Sidra runtime IR..."
"$SIDRA_BIN" --freestanding --no-project --src-root "$SIDRA_SRC/runtime/src" -e "$SIDRA_SRC/runtime/src/runtime.sdr" -o "$WORK/runtime.ll"
"$SIDRA_BIN" --freestanding --no-project --src-root "$SIDRA_SRC/runtime/src" -e "$SIDRA_SRC/runtime/src/conc.sdr" -o "$WORK/conc.ll"
"$SIDRA_BIN" --freestanding --no-project --src-root "$SIDRA_SRC/runtime/src" -e "$SIDRA_SRC/runtime/src/sys_fs.sdr" -o "$WORK/sys_fs.ll"

echo "[android-rt] Cross-compiling runtime IR & C PAL with $CC..."
IR_FLAGS=(-fPIC -ffunction-sections -fdata-sections -Wno-override-module -x ir -c)
C_FLAGS=(-fPIC -ffunction-sections -fdata-sections -Wall -Wextra -I"$SIDRA_SRC/runtime/include")

"$CC" -O2 "${IR_FLAGS[@]}" "$WORK/runtime.ll" -o "$WORK/runtime.o"
"$CC" -O2 "${IR_FLAGS[@]}" "$WORK/conc.ll" -o "$WORK/conc.o"
"$CC" -Oz "${IR_FLAGS[@]}" "$WORK/sys_fs.ll" -o "$WORK/sys_fs.o"

"$CC" -O2 "${C_FLAGS[@]}" -c "$SIDRA_SRC/runtime/sdr_pal.c"     -o "$WORK/sdr_pal.o"
"$CC" -Oz "${C_FLAGS[@]}" -c "$SIDRA_SRC/runtime/sdr_os_fs.c"   -o "$WORK/sdr_os_fs.o"
"$CC" -Oz "${C_FLAGS[@]}" -c "$SIDRA_SRC/runtime/sdr_os_net.c"  -o "$WORK/sdr_os_net.o"
"$CC" -O2 "${C_FLAGS[@]}" -c "$SIDRA_SRC/runtime/sdr_os_poll.c" -o "$WORK/sdr_os_poll.o"
"$CC" -Oz "${C_FLAGS[@]}" -c "$SIDRA_SRC/runtime/sdr_os_proc.c" -o "$WORK/sdr_os_proc.o"

mkdir -p "$(dirname "$OUT_LIB")"
rm -f "$OUT_LIB"
"$AR" rcs "$OUT_LIB" \
    "$WORK/runtime.o" "$WORK/conc.o" "$WORK/sys_fs.o" \
    "$WORK/sdr_pal.o" "$WORK/sdr_os_fs.o" "$WORK/sdr_os_net.o" "$WORK/sdr_os_poll.o" "$WORK/sdr_os_proc.o"

echo "[android-rt] Built $OUT_LIB ($(wc -c < "$OUT_LIB" | tr -d ' ') bytes)"
