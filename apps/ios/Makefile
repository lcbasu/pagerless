## Pagerless iOS. Run from apps/ios (or `make -C apps/ios <target>`).
.PHONY: test test-kit test-sim fixtures build clean

SIM ?= iPhone 17 Pro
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

## Same tests on an iOS Simulator, plus the app target builds.
test-sim:
	$(XCB) -project Pagerless.xcodeproj -scheme Pagerless test

build:
	$(XCB) -project Pagerless.xcodeproj -scheme Pagerless build

clean:
	rm -rf build PagerlessKit/.build
