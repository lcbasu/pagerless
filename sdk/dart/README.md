# pagerless

Know when your Flutter app breaks. Pagerless groups repeats, scrubs secrets and personal data on
the device before anything is stored or sent, keeps reports offline until there is a connection,
and sends them to [Pagerless](https://pagerless.dev).

No dependencies beyond Flutter. Never blocks your app and never throws into it.

```yaml
dependencies:
  pagerless: ^0.1.0
```

## Start

Use a **client key** (`pl_pub_…`, Settings → Ingest keys → New client key). It can only send
reports, so it is safe to ship inside an app.

```dart
import 'package:pagerless/flutter.dart';

void main() {
  PagerlessFlutter.init(key: 'pl_pub_...');
  runApp(const MyApp());
}

// Screen names: MaterialApp(navigatorObservers: [PagerlessNavigatorObserver()], ...)
```

Or wrap `runApp` to also catch errors from your own zones:

```dart
void main() => PagerlessFlutter.run(() => runApp(const MyApp()), key: 'pl_pub_...');
```

By hand:

```dart
try {
  await cart.pay();
} catch (error, stackTrace) {
  Pagerless.capture(error, stackTrace, {'plan': 'pro'});
}

Pagerless.event('Checkout took over 10 s', severity: Severity.tell);   // or Severity.log
Pagerless.breadcrumb('Tapped Pay');
```

Plain Dart (no Flutter): `Pagerless.init(key: ...)` and `Pagerless.runGuarded(() { ... })`.

## Options

```dart
PagerlessFlutter.init(
  key: 'pl_pub_...',
  options: const PagerlessOptions(
    service: 'shop-app',        // default: --dart-define=PAGERLESS_SERVICE, else "app"
    release: '2.4.0+118',       // default: --dart-define=PAGERLESS_RELEASE
    env: 'production',          // default: "production" in release builds, else "development"
  ),
);
```

The package reads no app metadata by itself, so pass `release` (or
`flutter build ... --dart-define=PAGERLESS_RELEASE=2.4.0+118`) to see versions. Also: `tags`,
`allow` and `patterns` (scrubbing), `storageDir`, `httpBreadcrumbs`, `debug`.

## What is captured

- Flutter framework errors (`FlutterError.onError`), uncaught async errors
  (`PlatformDispatcher.onError`), and with `run`, errors in its zone. Existing handlers still run.
- Your `capture` and `event` calls.
- The last 30 breadcrumbs: screens (from route names), dart:io HTTP requests (method, path,
  status, time; no host, no query), and your notes.
- Device facts: OS and OS version, SDK version, app version and build.

Unhandled errors are written to disk before anything else, so a report survives the app being
killed and is sent on the next launch. Up to 200 reports (512 KB) wait offline; the oldest go first.

Native crashes (Swift, Kotlin, C) are not seen from Dart: add the Pagerless iOS and Android SDKs
for those. Web builds do not send: use the `pagerless` npm package there.

## Privacy

- Secrets (keys, tokens, passwords, cookies), emails, card numbers and phone numbers are removed
  from messages, stacks, breadcrumbs and tags on the device.
- No user id, no advertising id, no device id, no install id.
- Let people opt out. The choice is remembered, and turning it off deletes anything queued:

```dart
Pagerless.setEnabled(false);
```

## License

MIT
