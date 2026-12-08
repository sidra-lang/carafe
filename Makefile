MACOSX_DEPLOYMENT_TARGET ?= 14.0
export MACOSX_DEPLOYMENT_TARGET

.PHONY: check verify test check-host-budget showcase-native showcase-web showcase-ios-sim shot-native serve clean

check:
	sidra check

verify:
	sidra verify

test:
	sidra test

check-host-budget:
	@WEB_LINES=$$(wc -l < host/web/carafe.js | tr -d ' '); \
	APPLE_MAC_LINES=$$(cat host/apple/carafe_apple_core.h host/apple/carafe_macos.m | wc -l | tr -d ' '); \
	APPLE_IOS_LINES=$$(wc -l < host/apple/carafe_ios.m | tr -d ' '); \
	SMOKE_LINES=$$(wc -l < tests/web_wasm_smoke.mjs | tr -d ' '); \
	echo "Host budget: host/web/carafe.js=$${WEB_LINES}/2300, host/apple/(core+macos)=$${APPLE_MAC_LINES}/2000, host/apple/carafe_ios.m=$${APPLE_IOS_LINES}/650, tests/web_wasm_smoke.mjs=$${SMOKE_LINES}/1000"; \
	test "$$WEB_LINES" -le 2300 || { echo "ERROR: host/web/carafe.js ($$WEB_LINES lines) exceeds 2300-line Thin Host budget — move logic to pure Sidra (src/)!"; exit 1; }; \
	test "$$APPLE_MAC_LINES" -le 2000 || { echo "ERROR: host/apple/(core+macos) ($$APPLE_MAC_LINES lines) exceeds 2000-line Thin Host budget — move logic to pure Sidra (src/)!"; exit 1; }; \
	test "$$APPLE_IOS_LINES" -le 650 || { echo "ERROR: host/apple/carafe_ios.m ($$APPLE_IOS_LINES lines) exceeds 650-line Thin Host budget — move logic to pure Sidra (src/)!"; exit 1; }; \
	test "$$SMOKE_LINES" -le 1000 || { echo "ERROR: tests/web_wasm_smoke.mjs ($$SMOKE_LINES lines) exceeds 1000-line budget — write unit tests in tests/spec.sdr!"; exit 1; }; \
	! grep -qE "rubberBand|longPressTimer|ensureScrollLoop|caughtInertiaVelY|0\.998|stripSentinel" host/web/carafe.js || { echo "ERROR: forbidden scroll-physics / gesture / legacy-sentinel logic detected in host/web/carafe.js — must live in pure Sidra (src/scroll.sdr)!"; exit 1; }

showcase-native:
	cd examples/showcase && sidra build --target native --release -o ../../build/carafe-showcase

showcase-web:
	mkdir -p build/web
	cd examples/showcase && sidra build --target wasm-gc -o ../../build/web/showcase.wasm
	cp host/web/carafe.js build/web/carafe.js
	cp examples/showcase/web/index.html build/web/index.html

showcase-ios-sim:
	cd examples/showcase && sidra build --target ios-sim-app -o ../../build/CarafeShowcase.app

shot-native: showcase-native
	./build/carafe-showcase --shot build/showcase_macos.png --width 1040 --height 720

serve: showcase-web
	python3 -m http.server 8091 --directory build/web

clean:
	rm -rf build examples/showcase/build
