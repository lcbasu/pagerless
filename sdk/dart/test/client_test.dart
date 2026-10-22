import 'dart:io';

import 'package:pagerless/io.dart';
import 'package:pagerless/pagerless.dart';
import 'package:pagerless/src/transport.dart' show backoffDelay, parseRetryAfter;
import 'package:pagerless/src/version.dart';
import 'package:test/test.dart';

import 'helpers.dart';

class CartError implements Exception {
  CartError(this.message);
  final String message;
  @override
  String toString() => 'CartError: $message';
}

StackTrace appTrace() => StackTrace.fromString('''
#0      Cart.pay (package:shop/cart.dart:42:7)
#1      CheckoutPage.submit (package:shop/checkout.dart:88:5)
#2      _rootRun (dart:async/zone.dart:1399:13)
''');

void main() {
  test('sdk version matches pubspec.yaml', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec, contains('\nversion: $sdkVersion\n'));
    expect(sdkTag, 'pagerless-dart/$sdkVersion');
  });

  test('error payload shape', () async {
    final t = makeClient();
    t.client.screen('/checkout');
    t.client.breadcrumb('tapped Pay for maya@example.com');
    t.client.capture(CartError('card 4242 4242 4242 4242 declined'), appTrace(), <String, String>{'plan': 'pro'});
    await t.client.flush();

    expect(t.transport.urls.single.toString(), 'https://events.pagerless.dev/v1/events');
    final headers = t.transport.headers.single;
    expect(headers['authorization'], 'Bearer pl_pub_test1234');
    expect(headers['content-type'], 'application/json');
    expect(headers['x-pagerless-sdk'], 'pagerless-dart/0.1.0');

    final e = t.transport.events.single;
    expect(e['v'], 1);
    expect(e['id'], matches(RegExp(r'^evt_[0-9a-f]{24}$')));
    expect(e['type'], 'error');
    expect(e['ts'], t.clock.now.millisecondsSinceEpoch);
    expect(e['service'], 'shop-app');
    expect(e['env'], 'production');
    expect(e['release'], '2.4.0+118');
    expect(e['route'], '/checkout');
    expect(e['count'], 1);
    expect(e['fingerprint'], matches(RegExp(r'^[0-9a-f]{32}$')));
    expect(e.containsKey('severity'), isFalse);
    final error = e['error']! as Map<String, Object?>;
    expect(error['type'], 'CartError');
    expect(error['message'], 'CartError: card [card] declined');
    final stack = error['stack']! as String;
    expect(stack, startsWith('#0      Cart.pay (package:shop/cart.dart:42:7)'));
    expect(stack, contains('\n\nBreadcrumbs (oldest first):\n03:08:11.250  [screen] /checkout\n'));
    expect(stack, contains('[note] tapped Pay for [email]'));
    final tags = (e['tags']! as Map<String, Object?>).cast<String, String>();
    expect(tags['sdk'], 'pagerless-dart/0.1.0');
    expect(tags['handled'], 'yes');
    expect(tags['mechanism'], 'capture');
    expect(tags['screen'], '/checkout');
    expect(tags['app.version'], '2.4.0');
    expect(tags['app.build'], '118');
    expect(tags['plan'], 'pro');
    expect(tags['os'], Platform.operatingSystem);
    expect(t.client.queuedCount, 0);
    t.client.close();
  });

  test('user tags win over SDK tags; sensitive tags are redacted', () async {
    final t = makeClient(tags: const <String, String>{'team': 'mobile'});
    t.client.capture(StateError('x'), appTrace(), <String, String>{'mechanism': 'mine', 'session_id': 'abc'});
    await t.client.flush();
    final tags = (t.transport.events.single['tags']! as Map<String, Object?>).cast<String, String>();
    expect(tags['mechanism'], 'mine');
    expect(tags['team'], 'mobile');
    expect(tags['session_id'], '[redacted]');
    t.client.close();
  });

  test('same error from two places with different lines groups; different code does not', () async {
    final t = makeClient();
    t.client.capture(StateError('order 1'), appTrace());
    t.client.capture(StateError('order 2'), StackTrace.fromString(appTrace().toString().replaceAll(':42:7', ':50:1')));
    t.client.capture(StateError('order 3'), StackTrace.fromString('#0      Cart.refund (package:shop/cart.dart:9:1)'));
    await t.client.flush();
    final fps = t.transport.events.map((e) => e['fingerprint']).toList();
    expect(fps[0], fps[1]);
    expect(fps[2], isNot(fps[0]));
    t.client.close();
  });

  test('custom event: scrubbed title, severity, fingerprint', () async {
    final t = makeClient();
    t.client.event('Refunds paused', severity: Severity.log);
    t.client.event('Export failed for maya@example.com');
    await t.client.flush();
    final events = t.transport.events;
    expect(events[0]['type'], 'custom');
    expect(events[0]['title'], 'Refunds paused');
    expect(events[0]['severity'], 'log');
    expect(events[0]['fingerprint'], '0fe2551d0e1c495b9ddbaebe540be184');
    expect(events[0].containsKey('error'), isFalse);
    expect(events[1]['title'], 'Export failed for [email]');
    expect(events[1]['severity'], 'tell');
    t.client.close();
  });

  test('unhandled errors are written to disk before returning and sent on next launch', () async {
    final dir = Directory.systemTemp.createTempSync('pagerless-client-');
    addTearDown(() => dir.deleteSync(recursive: true));
    final first = makeClient(store: FileQueueStore(dir));
    first.client.reportUnhandled(StateError('boom'), appTrace(), mechanism: 'zone');
    // No await: the file is already there.
    final onDisk = FileQueueStore(dir).load().events.single;
    expect(onDisk.tags['handled'], 'no');
    expect(onDisk.tags['mechanism'], 'zone');
    first.client.close(); // the process "dies" without sending

    final second = makeClient(store: FileQueueStore(dir));
    expect(second.client.queuedCount, 1);
    await second.client.flush();
    await second.client.settle();
    expect(second.transport.events.single['id'], onDisk.id);
    expect(FileQueueStore(dir).load().events, isEmpty);
    second.client.close();
  });

  test('opt-out persists, deletes the queue and stops capture', () async {
    final store = MemoryQueueStore();
    final t = makeClient(store: store);
    t.client.capture(StateError('a'), appTrace());
    t.client.setEnabled(false);
    expect(t.client.queuedCount, 0);
    expect(store.load().events, isEmpty);
    t.client.capture(StateError('b'), appTrace());
    t.client.event('c');
    await t.client.flush();
    expect(t.transport.bodies, isEmpty);
    t.client.close();

    final again = makeClient(store: store);
    expect(again.client.isEnabled, isFalse);
    expect(again.client.isActive, isFalse);
    again.client.setEnabled(true);
    again.client.capture(StateError('d'), appTrace());
    await again.client.flush();
    expect(again.transport.events, hasLength(1));
    again.client.close();
  });

  test('empty key is off', () async {
    final t = makeClient(key: '');
    t.client.capture(StateError('a'), appTrace());
    await t.client.flush();
    expect(t.client.isActive, isFalse);
    expect(t.transport.bodies, isEmpty);
    t.client.close();
  });

  test('401 turns reporting off for this launch, clears the queue, warns once', () async {
    final store = MemoryQueueStore();
    final t = makeClient(store: store);
    t.transport.answer(401);
    t.client.capture(StateError('a'), appTrace());
    t.client.capture(StateError('b'), appTrace());
    await t.client.flush();
    expect(t.client.isActive, isFalse);
    expect(t.client.queuedCount, 0);
    expect(store.load().events, isEmpty);
    t.client.capture(StateError('c'), appTrace());
    await t.client.flush();
    expect(t.transport.bodies, hasLength(1));
    expect(t.logs.where((l) => l.contains('refused this key')), hasLength(1));
    t.client.close();
  });

  test('429 honours Retry-After, then sends', () async {
    final t = makeClient();
    t.transport.answer(const TransportResponse(429, retryAfter: '30'));
    t.client.capture(StateError('a'), appTrace());
    await t.client.flush();
    expect(t.client.queuedCount, 1);
    expect(t.client.nextAttemptAt, t.clock.now.add(const Duration(seconds: 30)));

    t.clock.advance(const Duration(seconds: 10));
    await t.client.flush();
    expect(t.transport.bodies, hasLength(1)); // still waiting

    t.clock.advance(const Duration(seconds: 21));
    await t.client.flush();
    expect(t.transport.bodies, hasLength(2));
    expect(t.client.queuedCount, 0);
    expect(t.client.nextAttemptAt, isNull);
    t.client.close();
  });

  test('Retry-After is capped at 5 minutes and accepts an HTTP date', () async {
    final t = makeClient();
    t.transport.answer(const TransportResponse(503, retryAfter: '86400'));
    t.client.capture(StateError('a'), appTrace());
    await t.client.flush();
    expect(t.client.nextAttemptAt, t.clock.now.add(const Duration(minutes: 5)));
    t.client.close();

    expect(
      parseRetryAfter('Thu, 22 Oct 2026 03:09:11 GMT', DateTime.utc(2026, 10, 22, 3, 8, 11)),
      const Duration(minutes: 1),
    );
  });

  test('5xx and network errors back off with jitter', () async {
    final t = makeClient();
    t.transport
      ..answer(500)
      ..answer(const SocketException('offline'));
    t.client.capture(StateError('a'), appTrace());
    await t.client.flush();
    final first = t.client.nextAttemptAt!.difference(t.clock.now);
    expect(first, greaterThanOrEqualTo(const Duration(milliseconds: 500)));
    expect(first, lessThanOrEqualTo(const Duration(seconds: 1)));

    t.clock.advance(const Duration(seconds: 2));
    await t.client.flush();
    final second = t.client.nextAttemptAt!.difference(t.clock.now);
    expect(second, lessThanOrEqualTo(const Duration(seconds: 2)));
    expect(t.client.queuedCount, 1);

    t.clock.advance(const Duration(seconds: 3));
    await t.client.flush();
    expect(t.client.queuedCount, 0);
    t.client.close();
  });

  test('other 4xx drops the batch and reports the drop on the next send', () async {
    final t = makeClient();
    t.transport.answer(422);
    t.client.capture(StateError('a'), appTrace());
    await t.client.flush();
    expect(t.client.queuedCount, 0);
    expect(t.client.droppedCount, 1);

    t.client.capture(StateError('b'), appTrace());
    await t.client.flush();
    final tags = t.transport.events.last['tags']! as Map<String, Object?>;
    expect(tags['dropped'], '1');
    expect(t.client.droppedCount, 0);
    t.client.close();
  });

  test('a server key warns once', () {
    final t = makeClient(key: <String>['pl', 'live', 'abcdefgh1234'].join('_'));
    t.client.capture(StateError('a'), appTrace());
    t.client.capture(StateError('b'), appTrace());
    expect(t.logs.where((l) => l.startsWith('This is a server key.')), hasLength(1));
    expect(t.client.isActive, isTrue);
    t.client.close();
  });

  test('backoff delay is full jitter between 500 ms and 5 minutes', () {
    expect(backoffDelay(1, 0), const Duration(milliseconds: 500));
    expect(backoffDelay(1, 0.99), const Duration(milliseconds: 990));
    expect(backoffDelay(4, 0.5), const Duration(seconds: 4));
    expect(backoffDelay(30, 1), const Duration(minutes: 5));
  });

  test('one request in flight at a time', () async {
    final t = makeClient();
    t.client.capture(StateError('a'), appTrace());
    final a = t.client.flush();
    final b = t.client.flush();
    await Future.wait(<Future<void>>[a, b]);
    expect(t.transport.bodies, hasLength(1));
    t.client.close();
  });

  test('breadcrumbs are scrubbed, trimmed to 200 chars, and capped at 30', () {
    final t = makeClient();
    for (var i = 0; i < 40; i++) {
      t.client.breadcrumb('step $i');
    }
    t.client.breadcrumb('x' * 500, category: 'weird');
    final crumbs = t.client.breadcrumbs;
    expect(crumbs, hasLength(30));
    expect(crumbs.last.message, hasLength(200));
    expect(crumbs.last.category, 'note');
    t.client.close();
  });

  test('Pagerless facade does nothing before init and applies an early opt-out', () {
    Pagerless.capture(StateError('before init'));
    Pagerless.setEnabled(false);
    expect(Pagerless.isEnabled, isFalse);
    final transport = MockTransport();
    Pagerless.init(
      key: 'pl_pub_test1234',
      options: PagerlessOptions(transport: transport, store: MemoryQueueStore(), logger: (_) {}),
    );
    expect(Pagerless.isEnabled, isFalse);
    Pagerless.setEnabled(true);
    expect(Pagerless.client!.isActive, isTrue);
    Pagerless.close();
  });

  test('runGuarded reports uncaught async errors with mechanism zone', () async {
    final transport = MockTransport();
    Pagerless.init(
      key: 'pl_pub_test1234',
      options: PagerlessOptions(transport: transport, store: MemoryQueueStore(), logger: (_) {}),
    );
    final caught = <Object>[];
    Pagerless.runGuarded(() {
      Future<void>.microtask(() => throw StateError('async boom'));
    }, onError: (e, _) => caught.add(e));
    await Future<void>.delayed(Duration.zero);
    expect(caught.single, isA<StateError>());
    expect(Pagerless.client!.queuedCount, 1);
    await Pagerless.flush();
    final tags = transport.events.single['tags']! as Map<String, Object?>;
    expect(tags['mechanism'], 'zone');
    expect(tags['handled'], 'no');
    Pagerless.close();
  });
}
