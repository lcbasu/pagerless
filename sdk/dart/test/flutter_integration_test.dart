// Needs `flutter test` (uses flutter_test and package:flutter).
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagerless/flutter.dart';

import 'helpers.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late MockTransport transport;
  late FlutterExceptionHandler? originalOnError;

  setUp(() {
    transport = MockTransport();
    originalOnError = FlutterError.onError;
  });

  tearDown(() {
    FlutterError.onError = originalOnError;
    PagerlessFlutter.resetForTest();
  });

  PagerlessOptions options() => PagerlessOptions(
        service: 'shop-app',
        transport: transport,
        store: MemoryQueueStore(),
        logger: (_) {},
        httpBreadcrumbs: false,
        flushDelay: const Duration(hours: 1),
      );

  test('init reports FlutterError.onError and still calls the previous handler; second init is a no-op', () async {
    final seen = <FlutterErrorDetails>[];
    FlutterError.onError = seen.add;
    PagerlessFlutter.init(key: 'pl_pub_test1234', options: options());
    final installed = FlutterError.onError;
    PagerlessFlutter.init(key: 'pl_pub_other', options: options());
    expect(FlutterError.onError, same(installed));

    FlutterError.onError!(FlutterErrorDetails(exception: StateError('layout broke'), stack: StackTrace.current));
    expect(seen, hasLength(1));
    await Pagerless.flush();
    final tags = transport.events.single['tags']! as Map<String, Object?>;
    expect(tags['mechanism'], 'flutter');
    expect(tags['handled'], 'no');
  });

  test('PlatformDispatcher.onError reports and returns the previous answer', () async {
    final dispatcher = WidgetsBinding.instance.platformDispatcher;
    final original = dispatcher.onError;
    dispatcher.onError = (Object _, StackTrace __) => true;
    addTearDown(() => dispatcher.onError = original);

    PagerlessFlutter.init(key: 'pl_pub_test1234', options: options());
    expect(dispatcher.onError!(StateError('async'), StackTrace.current), isTrue);
    await Pagerless.flush();
    final tags = transport.events.single['tags']! as Map<String, Object?>;
    expect(tags['mechanism'], 'platform_dispatcher');
  });

  testWidgets('PagerlessNavigatorObserver records route names as screens', (tester) async {
    Pagerless.init(key: 'pl_pub_test1234', options: options());
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(WidgetsApp(
      navigatorKey: navigator,
      color: const Color(0xFF000000),
      navigatorObservers: <NavigatorObserver>[PagerlessNavigatorObserver()],
      initialRoute: '/',
      onGenerateRoute: (settings) => PageRouteBuilder<void>(
        settings: settings,
        pageBuilder: (_, __, ___) => Text(settings.name ?? '', textDirection: TextDirection.ltr),
      ),
    ));
    expect(Pagerless.client!.currentScreen, '/');
    navigator.currentState!.pushNamed('/cart');
    await tester.pumpAndSettle();
    expect(Pagerless.client!.currentScreen, '/cart');
    navigator.currentState!.pop();
    await tester.pumpAndSettle();
    expect(Pagerless.client!.currentScreen, '/');
    Pagerless.close();
  });
}
