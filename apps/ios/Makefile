## Pagerless iOS. Run from apps/ios (or `make -C apps/ios <target>`).
.PHONY: test test-kit test-sim fixtures build clean sim

SIM ?= Pagerless iPhone
DEST := platform=iOS Simulator,name=$(SIM)
DERIVED := build/DerivedData
# Modest parallelism: this machine runs many agents at once.
JOBS ?= 4
XCB := xcodebuild -jobs $(JOBS) -derivedDataPath $(DERIVED) -destination '$(DEST)'

## Everything: fast macOS unit tests, zod fixture check, then the Simulator.
test: test-kit fixtures test-sim

## PagerlessKit unit tests on macOS (seconds).
test-kit:
	cd PagerlessKit && swift test -j $(JOBS)

## The JSON fixtures the Swift tests decode must pass the zod contract.
fixtures:
	cd ../../packages/schema && pnpm exec vitest run --root ../../apps/ios/scripts

## Same tests on an iOS Simulator (package scheme), then the app target builds.
test-sim: sim
	cd PagerlessKit && xcodebuild -jobs $(JOBS) -derivedDataPath ../$(DERIVED) -destination '$(DEST)' -scheme PagerlessKit test
	$(MAKE) build

## A dedicated Simulator so parallel work on other projects doesn't collide with this one.
sim:
	@xcrun simctl list devices available | grep -q "$(SIM) (" || \
	  xcrun simctl create "$(SIM)" "iPhone 17 Pro" "$$(xcrun simctl list runtimes | grep -o 'com.apple.CoreSimulator.SimRuntime.iOS-[0-9-]*' | tail -1)"

build: sim
	$(XCB) -project Pagerless.xcodeproj -scheme Pagerless build

clean:
	rm -rf build PagerlessKit/.build
