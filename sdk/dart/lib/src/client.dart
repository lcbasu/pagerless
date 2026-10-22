import 'dart:async';
import 'dart:math' as math;

import 'breadcrumbs.dart';
import 'fingerprint.dart';
import 'platform_stub.dart' if (dart.library.io) 'platform_io.dart' as platform;
import 'queue.dart';
import 'scrub.dart';
import 'stack.dart';
import 'transport.dart';
import 'version.dart';
import 'wire.dart';

/// Where events go unless `endpoint` says otherwise.
const String defaultEndpoint = 'https://events.pagerless.dev';

const String _envService = String.fromEnvironment('PAGERLESS_SERVICE');
const String _envEnv = String.fromEnvironment('PAGERLESS_ENV');
const String _envRelease = String.fromEnvironment('PAGERLESS_RELEASE');
const String _envEndpoint = String.fromEnvironment('PAGERLESS_ENDPOINT');
const bool _releaseBuild = bool.fromEnvironment('dart.vm.product');

const String serverKeyWarning = "This is a server key. Apps on people's devices should use a client key "
    '(pl_pub_…): Settings → Ingest keys → New client key.';

/// Settings. Everything is optional; the injectable parts (`transport`, `store`, `clock`,
/// `random`, `logger`) exist for tests and custom setups.
class PagerlessOptions {
  const PagerlessOptions({
    this.service,
    this.env,
    this.release,
    this.endpoint,
    this.tags = const <String, String>{},
    this.allow = const <Pattern>[],
    this.patterns = const <RegExp>[],
    this.storageDir,
    this.debug = false,
    this.flushDelay = const Duration(seconds: 2),
    this.httpBreadcrumbs = true,
    this.transport,
    this.store,
    this.clock,
    this.random,
    this.logger,
  });

  /// Your app's name in Pagerless. Default: `--dart-define=PAGERLESS_SERVICE`, else "app".
  final String? service;

  /// Default: `--dart-define=PAGERLESS_ENV`, else "production" in release builds and
  /// "development" otherwise.
  final String? env;

  /// `<version>+<build>`, e.g. "2.4.0+118". Default: `--dart-define=PAGERLESS_RELEASE`.
  /// Also sent as the `app.version` and `app.build` tags.
  final String? release;

  /// Ingest base URL. Default: https://events.pagerless.dev.
  final String? endpoint;

  /// Added to every event (your values win over the SDK's).
  final Map<String, String> tags;

  /// Text the scrubber must keep (exact strings, substrings or patterns).
  final List<Pattern> allow;

  /// Extra text to redact.
  final List<RegExp> patterns;

  /// Directory for the offline queue. Default: the app's private support directory.
  final String? storageDir;

  /// Logs what the SDK does.
  final bool debug;

  /// How long after a capture the queue is sent (repeats in that window go in one request).
  final Duration flushDelay;

  /// Flutter: record dart:io HTTP requests (method, path, status, duration) as breadcrumbs.
  final bool httpBreadcrumbs;

  final Transport? transport;
  final QueueStore? store;
  final DateTime Function()? clock;
  final math.Random? random;
  final void Function(String message)? logger;
}

String? _nonEmpty(String? s) => s == null || s.trim().isEmpty ? null : s.trim();

math.Random _defaultRandom() {
  try {
    return math.Random.secure();
  } on UnsupportedError {
    return math.Random();
  }
}

void _print(String message) => print('[pagerless] $message');

/// `https://host` → `https://host/v1/events`; a URL with a path is used as-is.
Uri eventsUrl(String base) {
  final uri = Uri.parse(base);
  if (uri.path.isEmpty || uri.path == '/') return uri.replace(path: '/v1/events');
  return uri;
}

/// One reporting client. Most apps use the `Pagerless` facade instead of this class.
///
/// Never throws into the app and never blocks it: captures are queued, persisted and sent in the
/// background, one request at a time.
class PagerlessClient {
  PagerlessClient({required String key, PagerlessOptions options = const PagerlessOptions()})
      : _key = key.trim(),
        _options = options,
        _clock = options.clock ?? DateTime.now,
        _random = options.random ?? _defaultRandom(),
        _log = options.logger ?? _print,
        _scrub = ScrubOptions(allow: options.allow, patterns: options.patterns),
        endpoint = eventsUrl(_nonEmpty(options.endpoint) ?? _nonEmpty(_envEndpoint) ?? defaultEndpoint),
        service = truncate(_nonEmpty(options.service) ?? _nonEmpty(_envService) ?? 'app', 100),
        env = truncate(_nonEmpty(options.env) ?? _nonEmpty(_envEnv) ?? (_releaseBuild ? 'production' : 'development'), 40),
        release = _nonEmpty(options.release) ?? _nonEmpty(_envRelease) {
    _store = options.store ?? platform.defaultStore(options.storageDir, service);
    _transport = options.transport ?? platform.defaultTransport();
    _baseTags = _computeBaseTags();
    _start();
  }

  final String _key;
  final PagerlessOptions _options;
  final DateTime Function() _clock;
  final math.Random _random;
  final void Function(String message) _log;
  final ScrubOptions _scrub;

  /// The ingest URL events are posted to.
  final Uri endpoint;
  final String service;
  final String env;
  final String? release;

  late final QueueStore _store;
  late final Transport _transport;
  late final Map<String, String> _baseTags;

  final EventQueue _queue = EventQueue();
  final Breadcrumbs _crumbs = Breadcrumbs();
  final Set<String> _warned = <String>{};

  bool _enabled = true;
  bool _refused = false;
  bool _closed = false;
  bool _capturing = false;
  String? _screen;

  Timer? _timer;
  Future<void>? _inFlight;
  Future<void> _saveChain = Future<void>.value();
  bool _savePending = false;
  int _failures = 0;
  DateTime? _nextAttempt;

  /// True when captures are recorded and sent: a key is set, the platform sends, the user has not
  /// opted out, and the server has not refused the key.
  bool get isActive => _key.isNotEmpty && platform.platformSupported && _enabled && !_refused && !_closed;

  /// The persisted opt-out choice (true unless `setEnabled(false)` was called).
  bool get isEnabled => _enabled;

  /// Events waiting to be sent.
  int get queuedCount => _queue.length;

  /// Events dropped since the last successful send.
  int get droppedCount => _queue.dropped;

  /// When the next send may happen after a failure; null when not backing off.
  DateTime? get nextAttemptAt => _nextAttempt;

  /// The last screen name seen.
  String? get currentScreen => _screen;

  /// Recorded breadcrumbs, oldest first.
  List<Breadcrumb> get breadcrumbs => _crumbs.items;

  Map<String, String> _computeBaseTags() {
    final tags = <String, String>{'sdk': sdkTag, ...platform.platformTags()};
    final rel = release;
    if (rel != null) {
      final plus = rel.indexOf('+');
      tags['app.version'] = plus >= 0 ? rel.substring(0, plus) : rel;
      if (plus >= 0 && plus < rel.length - 1) tags['app.build'] = rel.substring(plus + 1);
    }
    return tags;
  }

  void _start() {
    if (_key.isEmpty) {
      _debug('No key: reporting is off.');
      return;
    }
    if (!platform.platformSupported) {
      _warnOnce('web', 'This package does not send from web builds. Use the pagerless npm package in web apps.');
      return;
    }
    if (_key.startsWith('pl_live_') || _key.startsWith('pl_test_')) _warnOnce('server-key', serverKeyWarning);
    _enabled = _storeCall(_store.readEnabled) ?? true;
    if (!_enabled) {
      _storeCall(_store.clear);
      return;
    }
    final stored = _storeCall(_store.load);
    if (stored != null && stored.events.isNotEmpty) {
      _queue.restore(stored);
      _scheduleFlush(Duration.zero);
    }
  }

  // ---- capture ------------------------------------------------------------------------------

  /// Reports an error you caught. [stackTrace] defaults to the error's own trace, else the
  /// current one.
  void capture(Object error, [StackTrace? stackTrace, Map<String, String>? tags]) {
    _captureError(error, stackTrace, tags, mechanism: 'capture', handled: true);
  }

  /// Reports an error nothing caught. Written to disk before returning, so it is sent on next
  /// launch even if the process dies right after. For framework integrations.
  void reportUnhandled(Object error, StackTrace? stackTrace, {required String mechanism, Map<String, String>? tags}) {
    _captureError(error, stackTrace, tags, mechanism: mechanism, handled: false);
  }

  void _captureError(
    Object error,
    StackTrace? stackTrace,
    Map<String, String>? tags, {
    required String mechanism,
    required bool handled,
  }) {
    if (!isActive || _capturing) return;
    _capturing = true;
    try {
      final event = _errorEvent(error, stackTrace, tags, mechanism: mechanism, handled: handled);
      _enqueue(event, sync: !handled);
    } on Object catch (e) {
      _debug('Could not capture an error: ${e.runtimeType}');
    } finally {
      _capturing = false;
    }
  }

  /// A custom event: something worth knowing that is not an exception.
  void event(String title, {Severity severity = Severity.tell, Map<String, String>? tags}) {
    if (!isActive) return;
    try {
      final clean = truncate(scrubString(title, _scrub), 200);
      _enqueue(
        WireEvent(
          id: _newId(),
          type: 'custom',
          ts: _now(),
          service: service,
          env: env,
          release: release,
          fingerprint: customFingerprint(clean),
          route: _screen,
          tags: _tagsFor(tags, const <String, String>{}),
          title: clean,
          severity: severity,
        ),
        sync: false,
      );
    } on Object catch (e) {
      _debug('Could not record an event: ${e.runtimeType}');
    }
  }

  /// Records a step (sent with the next error). [category] is "note", "http" or "screen".
  void breadcrumb(String message, {String category = 'note'}) {
    if (!isActive) return;
    _crumbs.add(Breadcrumb(
      ts: _now(),
      category: breadcrumbCategories.contains(category) ? category : 'note',
      message: truncate(scrubString(message, _scrub), 200),
    ));
  }

  /// The screen the user is on: sent as `route` and the `screen` tag, and as a breadcrumb.
  void screen(String name) {
    if (!isActive) return;
    final clean = truncate(scrubString(name.trim(), _scrub), 300);
    if (clean.isEmpty || clean == _screen) return;
    _screen = clean;
    breadcrumb(clean, category: 'screen');
  }

  WireEvent _errorEvent(
    Object error,
    StackTrace? stackTrace,
    Map<String, String>? tags, {
    required String mechanism,
    required bool handled,
  }) {
    final trace = stackTrace ?? (error is Error ? error.stackTrace : null) ?? StackTrace.current;
    final rawStack = trace.toString();
    final type = truncate(error.runtimeType.toString(), 200);
    final message = truncate(scrubString(_describe(error), _scrub), 2000);
    final frames = parseStack(rawStack);
    final stack = composeStack(scrubString(rawStack.trimRight(), _scrub), _crumbs.items);
    return WireEvent(
      id: _newId(),
      type: 'error',
      ts: _now(),
      service: service,
      env: env,
      release: release,
      fingerprint: errorFingerprint(type, frames, message),
      route: _screen,
      error: ErrorInfo(type: type, message: message, stack: stack.isEmpty ? null : stack),
      tags: _tagsFor(tags, <String, String>{'handled': handled ? 'yes' : 'no', 'mechanism': mechanism}),
    );
  }

  static String _describe(Object error) {
    try {
      return error.toString();
    } on Object {
      return 'Instance of ${error.runtimeType}';
    }
  }

  Map<String, String> _tagsFor(Map<String, String>? user, Map<String, String> extra) {
    final screen = _screen;
    final out = <String, String>{
      ..._baseTags,
      ...extra,
      if (screen != null) 'screen': screen,
      ..._options.tags,
      ...?user,
    };
    return limitTags(scrubTags(out, _scrub));
  }

  String _newId() {
    final buf = StringBuffer('evt_');
    for (var i = 0; i < 12; i++) {
      buf.write(_random.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return buf.toString();
  }

  int _now() => _clock().millisecondsSinceEpoch;

  void _enqueue(WireEvent event, {required bool sync}) {
    _queue.add(event);
    _persist(sync: sync);
    _scheduleFlush(_options.flushDelay);
  }

  // ---- persistence --------------------------------------------------------------------------

  void _persist({bool sync = false}) {
    if (sync) {
      _storeCall(() => _store.saveSync(_queue.snapshot()));
      return;
    }
    if (_savePending) return;
    _savePending = true;
    _saveChain = _saveChain.then((_) async {
      _savePending = false;
      if (!isActive) return;
      try {
        await _store.save(_queue.snapshot());
      } on Object catch (e) {
        _warnOnce('store', 'Could not save the offline queue (${e.runtimeType}); events stay in memory.');
      }
    });
  }

  /// Waits for queued saves (for tests and shutdown).
  Future<void> settle() => _saveChain;

  T? _storeCall<T>(T Function() call) {
    try {
      return call();
    } on Object catch (e) {
      _warnOnce('store', 'Could not use the offline queue (${e.runtimeType}); events stay in memory.');
      return null;
    }
  }

  // ---- sending ------------------------------------------------------------------------------

  void _scheduleFlush(Duration delay) {
    if (!isActive) return;
    final timer = _timer;
    if (timer != null && timer.isActive) return;
    _timer = Timer(delay, _onTimer);
  }

  void _scheduleAt(DateTime at) {
    _timer?.cancel();
    final wait = at.difference(_clock());
    _timer = Timer(wait.isNegative ? Duration.zero : wait, _onTimer);
  }

  void _onTimer() {
    _timer = null;
    unawaited(flush());
  }

  /// Sends what is queued now (still waiting out a server's Retry-After or a backoff).
  /// Completes when the queue is empty or sending has to wait; never throws.
  Future<void> flush() {
    final running = _inFlight;
    if (running != null) return running;
    if (!isActive || _queue.isEmpty) return Future<void>.value();
    final run = _drain().catchError((Object e) {
      _debug('Send failed: ${e.runtimeType}');
    });
    _inFlight = run;
    return run.whenComplete(() => _inFlight = null);
  }

  Map<String, String> get _headers => <String, String>{
        'content-type': 'application/json',
        'authorization': 'Bearer $_key',
        'x-pagerless-sdk': sdkTag,
      };

  Future<void> _drain() async {
    while (isActive && _queue.isNotEmpty) {
      final next = _nextAttempt;
      if (next != null && _clock().isBefore(next)) {
        _scheduleAt(next);
        return;
      }
      final batch = _queue.batch();
      if (batch.isEmpty) return;
      final dropped = _queue.dropped;
      final events = <WireEvent>[
        for (var i = 0; i < batch.length; i++)
          i == 0 && dropped > 0 ? batch[i].withTag('dropped', '$dropped') : batch[i],
      ];
      TransportResponse? response;
      try {
        response = await _transport.post(endpoint, _headers, encodeBatch(events));
      } on Object catch (e) {
        _debug('Network error: ${e.runtimeType}');
      }
      if (!isActive) return;
      final status = response?.status ?? 0;
      final ids = <String>{for (final e in batch) e.id};

      if (status >= 200 && status < 300) {
        _queue.removeIds(ids);
        _queue.dropped = math.max(0, _queue.dropped - dropped);
        _failures = 0;
        _nextAttempt = null;
        _persist();
        _debug('Sent ${batch.length} event(s).');
        continue;
      }
      if (status == 401 || status == 403) {
        _refuse(status);
        return;
      }
      if (status == 429 || status == 503) {
        final wait = parseRetryAfter(response?.retryAfter, _clock());
        if (wait != null) {
          _failures++;
          _waitUntil(_clock().add(wait));
          return;
        }
      }
      if (status < 100 || status == 408 || status == 429 || status >= 500) {
        _failures++;
        _waitUntil(_clock().add(backoffDelay(_failures, _random.nextDouble())));
        return;
      }
      // Any other answer (400, 413, 422, …): this batch will never be accepted.
      _queue.removeIds(ids);
      _queue.dropped += batch.length;
      _persist();
      _debug('Dropped ${batch.length} event(s): HTTP $status.');
    }
  }

  void _waitUntil(DateTime at) {
    _nextAttempt = at;
    _scheduleAt(at);
    _debug('Retrying at ${at.toUtc().toIso8601String()}.');
  }

  void _refuse(int status) {
    _refused = true;
    _timer?.cancel();
    _timer = null;
    _queue.clear();
    _storeCall(_store.clear);
    _warnOnce(
      'refused',
      'Pagerless refused this key (HTTP $status). Reporting is off until the app starts again. '
          'Check the key in Settings → Ingest keys.',
    );
  }

  // ---- opt-out and lifecycle ----------------------------------------------------------------

  /// Turns reporting on or off, and remembers the choice across launches. Off deletes everything
  /// queued and nothing is captured or sent.
  void setEnabled(bool enabled) {
    _storeCall(() => _store.writeEnabled(enabled));
    _enabled = enabled;
    if (!enabled) {
      _timer?.cancel();
      _timer = null;
      _queue.clear();
      _crumbs.clear();
      _screen = null;
      _storeCall(_store.clear);
    }
  }

  /// Stops timers and the transport. Queued events stay on disk for the next launch.
  void close() {
    _closed = true;
    _timer?.cancel();
    _timer = null;
    try {
      _transport.close();
    } on Object {
      // Closing is best effort.
    }
  }

  void _warnOnce(String key, String message) {
    if (_warned.add(key)) _log(message);
  }

  void _debug(String message) {
    if (_options.debug) _log(message);
  }
}
