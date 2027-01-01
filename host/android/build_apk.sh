#!/usr/bin/env bash
set -euo pipefail

# Build a Carafe Android ARM64 APK directly via Android CLI tools (zero Gradle bloat).
# Usage:
#   host/android/build_apk.sh [--app-dir DIR] [--entry FILE] [--out-apk PATH] [--lib-name NAME]
#       [--manifest PATH] [--res-dir DIR] [--runtime PATH] [--api LEVEL]
#       [--extra-c FILE ...] [--extra-cflag FLAG ...] [--extra-ldflag FLAG ...]
#       [--extra-java-dir DIR ...] [--extra-export SYM ...]
#       [--work-dir DIR] [--keystore PATH]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CARAFE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

APP_DIR="$CARAFE_ROOT/examples/showcase"
ENTRY_FILE=""
OUT_APK="$CARAFE_ROOT/build/carafe-showcase-arm64.apk"
LIB_NAME="carafe_app"
MANIFEST="$SCRIPT_DIR/AndroidManifest.xml"
RES_DIR=""
RUNTIME_LIB="${SIDRA_ANDROID_RUNTIME:-}"
ANDROID_API="${ANDROID_API:-28}"
ANDROID_PLATFORM="${ANDROID_PLATFORM:-android-35}"
ANDROID_BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-35.0.0}"
SIDRA_BIN="${SIDRA_BIN:-$(command -v sidra)}"
WORK_DIR=""
KEYSTORE=""
EXTRA_C=()
EXTRA_CFLAGS=()
EXTRA_LDFLAGS=()
EXTRA_JAVA_DIRS=()
EXTRA_EXPORTS=()

while [ $# -gt 0 ]; do
    case "$1" in
        --app-dir)        APP_DIR="$2"; shift 2 ;;
        --entry)          ENTRY_FILE="$2"; shift 2 ;;
        --out-apk)        OUT_APK="$2"; shift 2 ;;
        --lib-name)       LIB_NAME="$2"; shift 2 ;;
        --manifest)       MANIFEST="$2"; shift 2 ;;
        --res-dir)        RES_DIR="$2"; shift 2 ;;
        --runtime)        RUNTIME_LIB="$2"; shift 2 ;;
        --api)            ANDROID_API="$2"; shift 2 ;;
        --extra-c)        EXTRA_C+=("$2"); shift 2 ;;
        --extra-cflag)    EXTRA_CFLAGS+=("$2"); shift 2 ;;
        --extra-ldflag)   EXTRA_LDFLAGS+=("$2"); shift 2 ;;
        --extra-java-dir) EXTRA_JAVA_DIRS+=("$2"); shift 2 ;;
        --extra-export)   EXTRA_EXPORTS+=("$2"); shift 2 ;;
        --work-dir)       WORK_DIR="$2"; shift 2 ;;
        --keystore)       KEYSTORE="$2"; shift 2 ;;
        *) echo "Unknown arg: $1" >&2; exit 2 ;;
    esac
done

# Auto-detect ANDROID_HOME / ANDROID_NDK_HOME / JAVA_HOME
if [ -z "${ANDROID_HOME:-}" ]; then
    for cand in "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" "$HOME/.android-sdk" "/usr/local/lib/android/sdk"; do
        if [ -n "$cand" ] && [ -d "$cand/platforms" ]; then
            ANDROID_HOME="$cand"
            break
        fi
    done
fi
if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME" ]; then
    echo "ERROR: ANDROID_HOME not found" >&2
    exit 1
fi

if [ -z "${ANDROID_NDK_HOME:-}" ]; then
    if [ -n "${ANDROID_NDK_ROOT:-}" ] && [ -d "$ANDROID_NDK_ROOT/toolchains/llvm/prebuilt" ]; then
        ANDROID_NDK_HOME="$ANDROID_NDK_ROOT"
    elif [ -d "$ANDROID_HOME/ndk" ]; then
        ANDROID_NDK_HOME="$(find "$ANDROID_HOME/ndk" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
    fi
fi
if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" ]; then
    echo "ERROR: ANDROID_NDK_HOME not found" >&2
    exit 1
fi

if [ -z "${JAVA_HOME:-}" ]; then
    for cand in "$HOME/Library/Android/jdk/Contents/Home"; do
        if [ -x "$cand/bin/javac" ]; then
            JAVA_HOME="$cand"
            break
        fi
    done
fi
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
    export PATH="$JAVA_HOME/bin:$PATH"
fi

PREBUILT="$(find "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
NDK_BIN="$PREBUILT/bin"
CC="$NDK_BIN/aarch64-linux-android${ANDROID_API}-clang"
LLVM_NM="$NDK_BIN/llvm-nm"
LLVM_READELF="$NDK_BIN/llvm-readelf"

BT_DIR="$ANDROID_HOME/build-tools/$ANDROID_BUILD_TOOLS"
if [ ! -d "$BT_DIR" ]; then
    BT_DIR="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
fi
ANDROID_JAR="$ANDROID_HOME/platforms/$ANDROID_PLATFORM/android.jar"
if [ ! -f "$ANDROID_JAR" ]; then
    ANDROID_JAR="$(find "$ANDROID_HOME/platforms" -name android.jar | sort -V | tail -n 1)"
fi

for tool in "$CC" "$BT_DIR/aapt2" "$BT_DIR/d8" "$BT_DIR/zipalign" "$BT_DIR/apksigner"; do
    if [ ! -x "$tool" ]; then
        echo "ERROR: Missing required Android build tool: $tool" >&2
        exit 1
    fi
done
if [ ! -f "$ANDROID_JAR" ]; then
    echo "ERROR: android.jar not found under $ANDROID_HOME/platforms" >&2
    exit 1
fi

# Resolve or build Android Sidra runtime archive
if [ -z "$RUNTIME_LIB" ]; then
    if [ -f "$HOME/.sidra/lib/libsidra_runtime_android.a" ]; then
        RUNTIME_LIB="$HOME/.sidra/lib/libsidra_runtime_android.a"
    else
        RUNTIME_LIB="$CARAFE_ROOT/build/android/libsidra_runtime_android.a"
        if [ ! -f "$RUNTIME_LIB" ]; then
            ANDROID_NDK_HOME="$ANDROID_NDK_HOME" ANDROID_API="$ANDROID_API" \
                bash "$SCRIPT_DIR/build_runtime.sh" "$RUNTIME_LIB"
        fi
    fi
fi

BUILD_DIR="${WORK_DIR:-$CARAFE_ROOT/build/android/work_${LIB_NAME}}"
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/apk/lib/arm64-v8a" "$(dirname "$OUT_APK")"

# Step 1: Emit target-agnostic LLVM IR from pure Sidra Carafe app
echo "[carafe-android] Emitting LLVM IR from $APP_DIR..."
EXPORTS=(
    carafe_init carafe_step_frame
    carafe_pointer_move carafe_pointer_drag carafe_pointer_down carafe_pointer_up
    carafe_touch_start carafe_touch_move carafe_touch_end carafe_touch_cancel
    carafe_pinch_touch carafe_pinch_zoom
    carafe_scroll_wheel carafe_scroll_wheel_end
    carafe_key_down carafe_back_action carafe_text_input carafe_ime_preedit carafe_ime_commit
    carafe_ime_info carafe_ime_text carafe_ime_set_selection
    carafe_blur carafe_anim_step_ms
    carafe_on_http_response carafe_on_sse_event carafe_on_sse_chunk carafe_on_sse_error
    carafe_on_timer carafe_on_clipboard carafe_on_image_loaded
    carafe_set_reduced_motion carafe_set_system_locale carafe_invalidate_gpu_state
)
for sym in ${EXTRA_EXPORTS[@]+"${EXTRA_EXPORTS[@]}"}; do
    EXPORTS+=("$sym")
done
EXPORT_ARGS=()
for sym in "${EXPORTS[@]}"; do
    EXPORT_ARGS+=(--export "$sym")
done

(
    cd "$APP_DIR"
    if [ -n "$ENTRY_FILE" ]; then
        "$SIDRA_BIN" build "$ENTRY_FILE" --target native --no-main --boot-sym __sidra_carafe_boot \
            "${EXPORT_ARGS[@]}" -e -o "$BUILD_DIR/app.ll"
    else
        "$SIDRA_BIN" build --target native --no-main --boot-sym __sidra_carafe_boot \
            "${EXPORT_ARGS[@]}" -e -o "$BUILD_DIR/app.ll"
    fi
)

# Step 2: Cross-compile Sidra IR + Carafe Android GLES3/JNI host into lib<LIB_NAME>.so
echo "[carafe-android] Cross-compiling lib${LIB_NAME}.so (aarch64-linux-android${ANDROID_API})..."
"$CC" -O2 -fPIC -ffunction-sections -fdata-sections -Wno-override-module \
    -x ir -c "$BUILD_DIR/app.ll" -o "$BUILD_DIR/app.o"

"$CC" -O2 -fPIC -ffunction-sections -fdata-sections -Wall -Wextra \
    -I"$SCRIPT_DIR" -c "$SCRIPT_DIR/carafe_android.c" -o "$BUILD_DIR/carafe_android.o"

EXTRA_OBJS=()
idx=0
for cfile in ${EXTRA_C[@]+"${EXTRA_C[@]}"}; do
    obj="$BUILD_DIR/extra_${idx}.o"
    "$CC" -O2 -fPIC -ffunction-sections -fdata-sections \
        -I"$SCRIPT_DIR" ${EXTRA_CFLAGS[@]+"${EXTRA_CFLAGS[@]}"} -c "$cfile" -o "$obj"
    EXTRA_OBJS+=("$obj")
    idx=$((idx + 1))
done

SO_PATH="$BUILD_DIR/apk/lib/arm64-v8a/lib${LIB_NAME}.so"
"$CC" -shared -Wl,--gc-sections -Wl,-z,max-page-size=16384 \
    "$BUILD_DIR/app.o" "$BUILD_DIR/carafe_android.o" ${EXTRA_OBJS[@]+"${EXTRA_OBJS[@]}"} \
    "$RUNTIME_LIB" ${EXTRA_LDFLAGS[@]+"${EXTRA_LDFLAGS[@]}"} \
    -lEGL -lGLESv3 -landroid -ljnigraphics -llog -lm -ldl \
    -o "$SO_PATH"
if [ -x "$NDK_BIN/llvm-strip" ]; then
    "$NDK_BIN/llvm-strip" --strip-unneeded "$SO_PATH"
fi

# Step 3: Strict symbol verification on the shared library
echo "[carafe-android] Verifying ELF symbols in $SO_PATH..."
UNDEF_SYMS="$("$LLVM_NM" -D --undefined-only "$SO_PATH" | awk '{print $NF}')"
UNDEF_BAD="$(printf '%s\n' "$UNDEF_SYMS" | grep -E '^(carafe_|__sidra_|sdr_|rc_|__sdr_|loom_|SSL_|OSSL_|EVP_|OPENSSL_|HMAC|SHA256|RAND_bytes)' || true)"
if [ -n "$UNDEF_BAD" ]; then
    echo "ERROR: Undefined Carafe/Sidra/App symbols in $SO_PATH:" >&2
    echo "$UNDEF_BAD" >&2
    exit 1
fi
DEFINED_SYMS="$("$LLVM_NM" -D --defined-only "$SO_PATH" | awk '{print $NF}' | sed 's/@.*$//')"
for req in JNI_OnLoad Java_org_sidralang_carafe_CarafeNative_nativeBoot Java_org_sidralang_carafe_CarafeNative_nativeStepFrame carafe_host_present carafe_host_present_elastic_scroll carafe_init carafe_step_frame; do
    case $'\n'"$DEFINED_SYMS"$'\n' in
        *$'\n'"$req"$'\n'*) ;;
        *)
            echo "ERROR: Missing required exported symbol '$req' in $SO_PATH" >&2
            exit 1
            ;;
    esac
done
echo "[carafe-android] ELF symbol audit PASSED ($(wc -c < "$SO_PATH" | tr -d ' ') bytes)"
if [ -x "$LLVM_READELF" ]; then
    "$LLVM_READELF" -h "$SO_PATH" | grep -E 'Class:|Machine:' || true
fi

# Step 4: Compile thin Java shell -> classes.dex
echo "[carafe-android] Compiling Java shell & DEX..."
JAVA_FILES=()
while IFS= read -r f; do
    JAVA_FILES+=("$f")
done < <(find "$SCRIPT_DIR/java" ${EXTRA_JAVA_DIRS[@]+"${EXTRA_JAVA_DIRS[@]}"} -name '*.java' | sort)

javac --release 11 -cp "$ANDROID_JAR" -d "$BUILD_DIR/classes" "${JAVA_FILES[@]}"
CLASS_FILES=()
while IFS= read -r f; do
    CLASS_FILES+=("$f")
done < <(find "$BUILD_DIR/classes" -name '*.class' | sort)
"$BT_DIR/d8" --min-api "$ANDROID_API" --lib "$ANDROID_JAR" --output "$BUILD_DIR/dex" "${CLASS_FILES[@]}"

# Step 5: Package, align (16KB page alignment if supported), sign & verify APK
echo "[carafe-android] Packaging APK -> $OUT_APK..."
AAPT2_RES_ARGS=()
if [ -n "$RES_DIR" ] && [ -d "$RES_DIR" ]; then
    "$BT_DIR/aapt2" compile --dir "$RES_DIR" -o "$BUILD_DIR/res.zip"
    AAPT2_RES_ARGS=("$BUILD_DIR/res.zip")
fi
"$BT_DIR/aapt2" link \
    --manifest "$MANIFEST" \
    -I "$ANDROID_JAR" \
    --min-sdk-version "$ANDROID_API" \
    --target-sdk-version 35 \
    ${AAPT2_RES_ARGS[@]+"${AAPT2_RES_ARGS[@]}"} \
    -o "$BUILD_DIR/unsigned.apk"

cp "$BUILD_DIR/dex/classes.dex" "$BUILD_DIR/apk/classes.dex"
(
    cd "$BUILD_DIR/apk"
    zip -q -u "$BUILD_DIR/unsigned.apk" classes.dex
    zip -q -u -0 "$BUILD_DIR/unsigned.apk" "lib/arm64-v8a/lib${LIB_NAME}.so"
)

if "$BT_DIR/zipalign" -P 16 -f 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk" 2>/dev/null; then
    true
else
    "$BT_DIR/zipalign" -p -f 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk"
fi

if [ -z "$KEYSTORE" ]; then
    KEYSTORE="$CARAFE_ROOT/build/android/debug.keystore"
fi
mkdir -p "$(dirname "$KEYSTORE")"
if [ ! -f "$KEYSTORE" ]; then
    keytool -genkeypair -v -keystore "$KEYSTORE" -storepass android -keypass android \
        -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
        -dname "CN=Carafe Debug,O=Sidra,C=US" >/dev/null 2>&1
fi

"$BT_DIR/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android \
    --out "$OUT_APK" "$BUILD_DIR/aligned.apk"
"$BT_DIR/apksigner" verify "$OUT_APK"

echo "[carafe-android] SUCCESS: $OUT_APK ($(wc -c < "$OUT_APK" | tr -d ' ') bytes)"
