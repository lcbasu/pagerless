/// Flutter integration: framework errors, uncaught async errors, screens and app lifecycle.
///
/// ```dart
/// import 'package:pagerless/flutter.dart';
///
/// void main() {
///   PagerlessFlutter.init(key: 'pl_pub_...');
///   runApp(const MyApp());
/// }
/// ```
library;

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'pagerless.dart';
import 'src/http_hook_stub.dart' if (dart.library.io) 'src/http_hook_io.dart' as http_hook;

export 'pagerless.dart';

/// Sets Pagerless up in a Flutter app.
abstract final class PagerlessFlutter {
  static bool _installed = false;
  static _LifecycleFlush? _lifecycle;

  /// Starts reporting. Make it the first statement in `main()`, before `runApp`.
  ///
  /// Calls `WidgetsFlutterBinding.ensureInitialized()`, starts the client, and reports
  /// `FlutterError.onError` (mechanism "flutter") and `PlatformDispatcher.onError`
  /// (mechanism "platform_dispatcher") errors, keeping any handlers already set. Queued events are
  /// sent when the app goes to the background. Safe to call more than once: only the first call
  /// does anything.
  static void init({required String key, PagerlessOptions? options}) {
    if (_installed) return;
    _installed = true;
    final opts = options ?? const PagerlessOptions();
    WidgetsFlutterBinding.ensureInitialized();
    Pagerless.init(key: key, options: opts);
    _installErrorHandlers();
    final lifecycle = _LifecycleFlush();
    _lifecycle = lifecycle;
    WidgetsBinding.instance.addObserver(lifecycle);
    if (opts.httpBreadcrumbs && !kIsWeb) http_hook.installHttpBreadcrumbs();
  }

  /// [init], then runs [appRunner] (usually `() => runApp(MyApp())`) in a guarded zone so errors
  /// nothing caught are reported too (mechanism "zone"). They are still printed.
  static Future<void> run(
    FutureOr<void> Function() appRunner, {
    required String key,
    PagerlessOptions? options,
  }) {
    final done = Completer<void>();
    runZonedGuarded<Future<void>>(() async {
      try {
        init(key: key, options: options);
        await appRunner();
      } finally {
        if (!done.isCompleted) done.complete();
      }
    }, (Object error, StackTrace stackTrace) {
      Pagerless.reportUnhandled(error, stackTrace, mechanism: 'zone');
      debugPrint('Uncaught error: $error\n$stackTrace');
    });
    return done.future;
  }

  static void _installErrorHandlers() {
    final previousFlutter = FlutterError.onError;
    FlutterError.onError = (FlutterErrorDetails details) {
      Pagerless.reportUnhandled(details.exception, details.stack, mechanism: 'flutter');
      if (previousFlutter != null) {
        previousFlutter(details);
      } else {
        FlutterError.presentError(details);
      }
    };

    final dispatcher = WidgetsBinding.instance.platformDispatcher;
    final previousPlatform = dispatcher.onError;
    dispatcher.onError = (Object error, StackTrace stackTrace) {
      Pagerless.reportUnhandled(error, stackTrace, mechanism: 'platform_dispatcher');
      // The previous handler decides; with none, false lets the engine log it as usual.
      return previousPlatform?.call(error, stackTrace) ?? false;
    };
  }

  /// Undoes [init]'s lifecycle hook and allows [init] again. For tests.
  @visibleForTesting
  static void resetForTest() {
    final lifecycle = _lifecycle;
    if (lifecycle != null) WidgetsBinding.instance.removeObserver(lifecycle);
    _lifecycle = null;
    _installed = false;
    Pagerless.close();
  }
}

class _LifecycleFlush with WidgetsBindingObserver {
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.detached) {
      unawaited(Pagerless.flush());
    }
  }
}

/// Records screen changes from route names (`RouteSettings.name`).
///
/// ```dart
/// MaterialApp(navigatorObservers: [PagerlessNavigatorObserver()], ...)
/// ```
class PagerlessNavigatorObserver extends NavigatorObserver {
  /// [nameOf] picks a screen name for routes without one (return null to skip).
  PagerlessNavigatorObserver({this.nameOf});

  final String? Function(Route<dynamic> route)? nameOf;

  void _enter(Route<dynamic>? route) {
    if (route == null) return;
    final name = route.settings.name ?? nameOf?.call(route);
    if (name != null && name.isNotEmpty) Pagerless.screen(name);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => _enter(route);

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) => _enter(newRoute);

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) => _enter(previousRoute);

  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) => _enter(previousRoute);
}
