/// Error reports from Dart and Flutter apps to Pagerless.
///
/// Flutter apps: `import 'package:pagerless/flutter.dart';` and call `PagerlessFlutter.init` or
/// `PagerlessFlutter.run`. Plain Dart: [Pagerless.init] and [Pagerless.runGuarded].
library;

import 'dart:async';

import 'src/client.dart';
import 'src/wire.dart';

export 'src/breadcrumbs.dart' show Breadcrumb;
export 'src/client.dart' show PagerlessClient, PagerlessOptions, defaultEndpoint;
export 'src/queue.dart' show MemoryQueueStore, QueueStore, StoredQueue;
export 'src/scrub.dart' show ScrubOptions, scrubString, scrubTags;
export 'src/transport.dart' show Transport, TransportResponse;
export 'src/version.dart' show sdkVersion;
export 'src/wire.dart' show Severity;

/// The app-wide reporter. Every call is safe before [init] (it does nothing) and never throws.
abstract final class Pagerless {
  static PagerlessClient? _client;
  static bool? _pendingEnabled;

  /// The running client, if [init] was called.
  static PagerlessClient? get client => _client;

  /// Starts reporting with a client key (`pl_pub_…`). An empty key turns reporting off.
  /// Calling it again replaces the previous client.
  static void init({required String key, PagerlessOptions options = const PagerlessOptions()}) {
    _client?.close();
    final client = PagerlessClient(key: key, options: options);
    _client = client;
    final pending = _pendingEnabled;
    if (pending != null) {
      _pendingEnabled = null;
      client.setEnabled(pending);
    }
  }

  /// Reports an error you caught, with optional tags.
  static void capture(Object error, [StackTrace? stackTrace, Map<String, String>? tags]) =>
      _client?.capture(error, stackTrace, tags);

  /// Reports an error nothing caught (written to disk first). For framework integrations;
  /// [mechanism] says where it was caught ("zone", "flutter", "platform_dispatcher").
  static void reportUnhandled(Object error, StackTrace? stackTrace, {required String mechanism}) =>
      _client?.reportUnhandled(error, stackTrace, mechanism: mechanism);

  /// A custom event: "tell" lets the on-call person know without waking them, "log" only records it.
  static void event(String title, {Severity severity = Severity.tell, Map<String, String>? tags}) =>
      _client?.event(title, severity: severity, tags: tags);

  /// Records a step, sent with the next error. [category]: "note", "http" or "screen".
  static void breadcrumb(String message, {String category = 'note'}) =>
      _client?.breadcrumb(message, category: category);

  /// The screen the user is on now.
  static void screen(String name) => _client?.screen(name);

  /// Sends what is queued now.
  static Future<void> flush() => _client?.flush() ?? Future<void>.value();

  /// Turns reporting on or off for this device and remembers it. Off deletes anything queued.
  /// Before [init], the choice is applied when [init] runs.
  static void setEnabled(bool enabled) {
    final client = _client;
    if (client == null) {
      _pendingEnabled = enabled;
    } else {
      client.setEnabled(enabled);
    }
  }

  /// Whether reporting is on (the persisted choice).
  static bool get isEnabled => _client?.isEnabled ?? (_pendingEnabled ?? true);

  /// Runs [body] in a guarded zone: errors nothing caught are reported (mechanism "zone"), then
  /// passed to [onError], or printed when there is none.
  static R? runGuarded<R>(R Function() body, {void Function(Object error, StackTrace stackTrace)? onError}) {
    return runZonedGuarded<R>(body, (Object error, StackTrace stackTrace) {
      reportUnhandled(error, stackTrace, mechanism: 'zone');
      if (onError != null) {
        onError(error, stackTrace);
      } else {
        Zone.root.print('Uncaught error: $error\n$stackTrace');
      }
    });
  }

  /// Stops the client. Queued events stay on disk for the next launch.
  static void close() {
    _client?.close();
    _client = null;
  }
}
