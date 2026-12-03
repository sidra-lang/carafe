MACOSX_DEPLOYMENT_TARGET ?= 14.0
export MACOSX_DEPLOYMENT_TARGET

.PHONY: check verify test showcase-native showcase-web shot-native serve clean

check:
	geisha check

verify:
	geisha verify

test:
	geisha test

showcase-native:
	cd examples/showcase && geisha build --target native --release -o ../../build/carafe-showcase

showcase-web:
	mkdir -p build/web
	cd examples/showcase && geisha build --target wasm-gc -o ../../build/web/showcase.wasm
	cp host/web/carafe.js build/web/carafe.js
	cp examples/showcase/web/index.html build/web/index.html

shot-native: showcase-native
	./build/carafe-showcase --shot build/showcase_macos.png --width 1040 --height 720

serve: showcase-web
	python3 -m http.server 8091 --directory build/web

clean:
	rm -rf build examples/showcase/build
