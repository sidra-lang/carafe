MACOSX_DEPLOYMENT_TARGET ?= 14.0
export MACOSX_DEPLOYMENT_TARGET

.PHONY: check verify verify-protocol test test-apple check-host-budget showcase-native showcase-web showcase-ios-sim showcase-android shot-native serve clean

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

test-apple:
	sidra test tests/apple_wave1_spec.sdr tests/apple_renderer_spec.sdr tests/macos_paste_spec.sdr tests/macos_ime_spec.sdr tests/ios_text_input_spec.sdr

check-host-budget:
	@WEB_LINES=$$(wc -l < host/web/carafe.js | tr -d ' '); \
	APPLE_C_STUB_LINES=$$(wc -l < host/apple/carafe_host_abi_stubs.c | tr -d ' '); \
	APPLE_SIDRA_LINES=$$(cat src/native.sdr src/apple/*.sdr | wc -l | tr -d ' '); \
	ANDROID_C_LINES=$$(cat host/android/carafe_android.c host/android/carafe_android_shader.h | wc -l | tr -d ' '); \
	ANDROID_JAVA_LINES=$$(cat host/android/java/org/sidralang/carafe/*.java | wc -l | tr -d ' '); \
	SMOKE_LINES=$$(wc -l < tests/web_wasm_smoke.mjs | tr -d ' '); \
	echo "Host line counts (info only, no hard cap): host/web/carafe.js=$${WEB_LINES}, host/apple/abi_stubs.c=$${APPLE_C_STUB_LINES} (zero .m/.mm), src/apple+native.sdr=$${APPLE_SIDRA_LINES}, host/android/(c+shader)=$${ANDROID_C_LINES}, host/android/java=$${ANDROID_JAVA_LINES}, tests/web_wasm_smoke.mjs=$${SMOKE_LINES}"; \
	! find host/apple tests -maxdepth 2 \( -name '*.m' -o -name '*.mm' \) | grep -q . || { echo "ERROR: legacy Objective-C (.m/.mm) files detected under host/apple/ or tests/ — Apple host must remain pure Sidra!"; exit 1; }; \
	! grep -qE "rubberBand|longPressTimer|ensureScrollLoop|caughtInertiaVelY|0\.998|stripSentinel" host/web/carafe.js host/android/carafe_android.c host/android/java/org/sidralang/carafe/*.java || { echo "ERROR: forbidden scroll-physics / gesture / legacy-sentinel logic detected in host code — must live in pure Sidra (src/scroll.sdr)!"; exit 1; }

showcase-native:
	cd examples/showcase && sidra build --target native --release -o ../../build/carafe-showcase

showcase-web:
	mkdir -p build/web
	cd examples/showcase && sidra build src/web_main.sdr --target wasm-gc -o ../../build/web/showcase.wasm
	cp host/web/carafe.js build/web/carafe.js
	cp examples/showcase/web/index.html build/web/index.html

showcase-ios-sim:
	cd examples/showcase && sidra build --target ios-sim-app -o ../../build/CarafeShowcase.app

showcase-android:
	bash host/android/build_apk.sh --app-dir examples/showcase --entry src/web_main.sdr --out-apk build/carafe-showcase-arm64.apk

shot-native: showcase-native
	./build/carafe-showcase --shot build/showcase_macos.png --width 1040 --height 720

serve: showcase-web
	python3 -m http.server 8091 --directory build/web

clean:
	rm -rf build examples/showcase/build
