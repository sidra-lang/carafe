MACOSX_DEPLOYMENT_TARGET ?= 14.0
export MACOSX_DEPLOYMENT_TARGET

.PHONY: check verify verify-protocol test test-apple-svg test-apple-renderer test-macos-paste test-macos-ime test-ios-input check-host-budget showcase-native showcase-web showcase-ios-sim showcase-android shot-native serve clean

check:
	sidra check

verify:
	sidra verify --timeout 15000
	sidra verify --pkg carafe=./src --timeout 15000 --float-model real verify/layout_geom_verify.sdr
	sidra verify --pkg carafe=./src --timeout 15000 --float-model real verify/elastic_overscroll_verify.sdr
	sidra verify --pkg carafe=./src --timeout 15000 --float-model real verify/sheet_handoff_verify.sdr
	sidra verify --pkg carafe=./src --timeout 15000 --float-model real --equiv caretCompScrollFastEq=caretCompScrollSpecEq verify/comp_scroll_equiv.sdr

verify-protocol:
	sidra verify --pkg carafe=./src --timeout 30000 verify/list_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/scroll_drag_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/scroll_resize_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/elastic_overscroll_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/elastic_gpu_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/trackpad_phase_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/nav_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/nav_swipe_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/overlay_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/focus_protocol.sdr --protocol --induction
	sidra verify --pkg carafe=./src --timeout 30000 verify/anim_transition_protocol.sdr --protocol --induction

test:
	sidra test

test-apple-svg:
	mkdir -p build
	clang -fobjc-arc -O2 -Wall -Wextra -mmacosx-version-min=14.0 tests/apple_svg_test.m -framework Foundation -framework CoreGraphics -framework CoreText -framework ImageIO -framework UniformTypeIdentifiers -o build/apple_svg_test
	./build/apple_svg_test

test-apple-renderer:
	mkdir -p build
	clang -fobjc-arc -O2 -Wall -Wno-unused-function -mmacosx-version-min=14.0 -Wl,-dead_strip tests/apple_renderer_test.m -framework Cocoa -framework Metal -framework QuartzCore -framework CoreText -framework ImageIO -framework UniformTypeIdentifiers -o build/apple_renderer_test
	./build/apple_renderer_test

test-macos-paste:
	mkdir -p build
	clang -fobjc-arc -O1 -Wall -Wno-unused-function -mmacosx-version-min=14.0 -Dmain=carafe_macos_main -c host/apple/carafe_macos.m -o build/macos_paste_view.o
	clang -fobjc-arc -O1 -Wall -Wextra -mmacosx-version-min=14.0 -Wl,-dead_strip tests/macos_paste_test.m build/macos_paste_view.o -framework Cocoa -framework Metal -framework QuartzCore -framework CoreText -framework ImageIO -framework UniformTypeIdentifiers -o build/macos_paste_test
	./build/macos_paste_test

test-macos-ime:
	mkdir -p build
	clang -fobjc-arc -O1 -Wall -Wno-unused-function -mmacosx-version-min=14.0 -Ihost/apple -Dmain=carafe_macos_main -c host/apple/carafe_macos.m -o build/carafe_macos_test.o
	clang -fobjc-arc -O1 -Wall -mmacosx-version-min=14.0 tests/macos_ime_test.m build/carafe_macos_test.o -Wl,-dead_strip -framework Cocoa -framework Metal -framework QuartzCore -framework CoreText -framework CoreGraphics -framework ImageIO -framework UniformTypeIdentifiers -o build/macos_ime_test
	./build/macos_ime_test

# Requires a booted iOS simulator. Set SIM_DEVICE to select one by UDID.
SIM_DEVICE ?= booted
IOS_TEST_CC = xcrun --sdk iphonesimulator clang -target $(shell uname -m)-apple-ios16.0-simulator -fobjc-arc -O1
test-ios-input:
	mkdir -p build
	$(IOS_TEST_CC) -Dmain=carafe_ios_main -c host/apple/carafe_ios.m -o build/ios_view.o
	$(IOS_TEST_CC) tests/ios_text_input_test.m build/ios_view.o -Wl,-dead_strip -framework UIKit -framework Foundation -framework Metal -framework QuartzCore -framework CoreText -framework CoreGraphics -framework ImageIO -framework PhotosUI -framework UniformTypeIdentifiers -o build/ios_text_input_test
	xcrun simctl spawn $(SIM_DEVICE) "$(CURDIR)/build/ios_text_input_test"

check-host-budget:
	@WEB_LINES=$$(wc -l < host/web/carafe.js | tr -d ' '); \
	APPLE_MAC_LINES=$$(cat host/apple/carafe_apple_core.h host/apple/carafe_macos.m | wc -l | tr -d ' '); \
	APPLE_IOS_LINES=$$(wc -l < host/apple/carafe_ios.m | tr -d ' '); \
	ANDROID_C_LINES=$$(cat host/android/carafe_android.c host/android/carafe_android_shader.h | wc -l | tr -d ' '); \
	ANDROID_JAVA_LINES=$$(cat host/android/java/org/sidralang/carafe/*.java | wc -l | tr -d ' '); \
	SMOKE_LINES=$$(wc -l < tests/web_wasm_smoke.mjs | tr -d ' '); \
	echo "Host line counts (info only, no hard cap): host/web/carafe.js=$${WEB_LINES}, host/apple/(core+macos)=$${APPLE_MAC_LINES}, host/apple/carafe_ios.m=$${APPLE_IOS_LINES}, host/android/(c+shader)=$${ANDROID_C_LINES}, host/android/java=$${ANDROID_JAVA_LINES}, tests/web_wasm_smoke.mjs=$${SMOKE_LINES}"; \
	! grep -qE "rubberBand|longPressTimer|ensureScrollLoop|caughtInertiaVelY|0\.998|stripSentinel" host/web/carafe.js host/android/carafe_android.c host/android/java/org/sidralang/carafe/*.java || { echo "ERROR: forbidden scroll-physics / gesture / legacy-sentinel logic detected in host code — must live in pure Sidra (src/scroll.sdr)!"; exit 1; }

showcase-native:
	cd examples/showcase && sidra build --target native --release -o ../../build/carafe-showcase

showcase-web:
	mkdir -p build/web
	cd examples/showcase && sidra build --target wasm-gc -o ../../build/web/showcase.wasm
	cp host/web/carafe.js build/web/carafe.js
	cp examples/showcase/web/index.html build/web/index.html

showcase-ios-sim:
	cd examples/showcase && sidra build --target ios-sim-app -o ../../build/CarafeShowcase.app

showcase-android:
	bash host/android/build_apk.sh --app-dir examples/showcase --out-apk build/carafe-showcase-arm64.apk

shot-native: showcase-native
	./build/carafe-showcase --shot build/showcase_macos.png --width 1040 --height 720

serve: showcase-web
	python3 -m http.server 8091 --directory build/web

clean:
	rm -rf build examples/showcase/build
