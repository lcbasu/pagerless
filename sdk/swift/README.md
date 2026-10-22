# Pagerless Swift SDK

Reports crashes and errors from iPhone, iPad, Mac, Apple Watch and Apple TV apps to
[Pagerless](https://pagerless.dev). Swift Package, no dependencies. iOS 13, macOS 11, watchOS 7, tvOS 13.

## Install

In Xcode: File → Add Package Dependencies → `https://github.com/lcbasu/pagerless-swift`, product
`Pagerless`. Or in `Package.swift`:

```swift
.package(url: "https://github.com/lcbasu/pagerless-swift", from: "0.1.0")
```

## Quick start

Use a client key (`pl_pub_…`, Settings → Ingest keys → New client key). It is safe to ship in an app.

```swift
import Pagerless
import SwiftUI

@main
struct ShopApp: App {
    init() { Pagerless.start(key: "pl_pub_…") }
    var body: some Scene { WindowGroup { CartView().pagerlessScreen("Cart") } }
}

do { try cart.pay() } catch { Pagerless.capture(error, tags: ["plan": "pro"]) }
```

In a UIKit app, call `Pagerless.start(key:)` in `application(_:didFinishLaunchingWithOptions:)`.
Calling it again does nothing; an empty key leaves the SDK off.

## API

| Call | What it does |
|---|---|
| `Pagerless.start(key:options:)` | Starts reporting. `Options`: `service`, `env`, `release`, `endpoint`, `maxQueue`, `captureCrashes`, `debug`, `scrubAllow`, `scrubAllowPatterns`, `scrubPatterns`, `transport` |
| `Pagerless.capture(_ error:tags:)` | Reports a caught error, with the stack where you call it |
| `Pagerless.capture(message:tags:)` | Reports a problem in words; messages group by their text |
| `Pagerless.event(_:severity:tags:)` | Reports something that is not an error; `.tell` (default) or `.log` |
| `Pagerless.breadcrumb(_:category:)` | Notes a step, shown with the next error (last 30 kept) |
| `Pagerless.screen(_:)` / `.pagerlessScreen(_:)` | Records the current screen |
| `Pagerless.request(method:url:status:durationMs:)` | Records a request: method, path, status and time only |
| `Pagerless.flush(completion:)` | Sends what is queued now |
| `Pagerless.setEnabled(_:)` / `Pagerless.isEnabled` | Opt-out, remembered across launches |

## What is captured

- Crashes: Swift runtime traps (force unwrap of nil, index out of range, `fatalError`), bad memory
  access and other fatal signals, and uncaught Objective-C exceptions. They are written to disk as the
  app goes down and sent on the next launch.
- Errors and events you report, with the screen and the last 30 breadcrumbs.
- Device facts: OS and version, hardware model (`iPhone16,2`), app version and build.

Events wait in a small file while offline (up to 200, oldest dropped first) and are sent a couple
of seconds after they happen, when the app goes to the background, and on the next launch.

A crash from a release build without symbols groups by its type and message; with symbols in the
build (or the same build relaunched), it groups by the functions on the stack.

## Privacy

- No personal data and no identifiers: no advertising ID, no `identifierForVendor`, no install or user ID.
- Before anything is stored or sent, messages, stacks, breadcrumbs and tags are scrubbed: emails,
  phone numbers, card numbers, tokens, keys, passwords and URL credentials become `[email]`,
  `[phone]`, `[card]`, `[key]`, `[redacted]`. Tags named like `token`, `password` or `session` lose their value.
- Requests are recorded by path only; hosts, query strings and bodies are never kept.
- Let people opt out with `Pagerless.setEnabled(false)`: nothing is captured or sent, and anything
  waiting (crash reports included) is deleted. The choice is remembered.

## License

MIT
