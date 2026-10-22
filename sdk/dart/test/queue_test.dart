import 'dart:io';

import 'package:pagerless/io.dart';
import 'package:pagerless/src/queue.dart';
import 'package:pagerless/src/wire.dart';
import 'package:test/test.dart';

WireEvent ev(int i, {int pad = 0}) => WireEvent(
      id: 'evt_${i.toString().padLeft(24, '0')}',
      type: 'custom',
      ts: 1792638491250 + i,
      service: 'shop-app',
      env: 'production',
      title: 'event $i ${'x' * pad}',
      tags: const <String, String>{'sdk': 'pagerless-dart/0.1.0'},
    );

void main() {
  test('caps at 200 events, dropping the oldest and counting them', () {
    final q = EventQueue();
    for (var i = 0; i < 205; i++) {
      q.add(ev(i));
    }
    expect(q.length, 200);
    expect(q.dropped, 5);
    expect(q.snapshot().events.first.id, ev(5).id);
  });

  test('caps at 512 KB', () {
    final q = EventQueue();
    for (var i = 0; i < 6; i++) {
      q.add(ev(i, pad: 150)); // small
    }
    for (var i = 6; i < 12; i++) {
      q.add(WireEvent(
        id: 'evt_big_$i'.padRight(28, '0'),
        type: 'error',
        ts: 1,
        service: 's',
        env: 'production',
        error: ErrorInfo(type: 'E', message: 'm' * 2000, stack: 's' * 16000),
        tags: <String, String>{for (var t = 0; t < 50; t++) 'k$t': 'v' * 256},
      ));
    }
    expect(q.bytes, lessThanOrEqualTo(512 * 1024));
    // Each big event is ~32 KB, so nothing was dropped yet; fill past the cap.
    for (var i = 0; i < 20; i++) {
      q.add(WireEvent(
        id: 'evt_more_$i'.padRight(28, '0'),
        type: 'error',
        ts: 1,
        service: 's',
        env: 'production',
        error: ErrorInfo(type: 'E', message: 'm', stack: 's' * 16000),
        tags: <String, String>{for (var t = 0; t < 50; t++) 'k$t': 'v' * 256},
      ));
    }
    expect(q.bytes, lessThanOrEqualTo(512 * 1024));
    expect(q.dropped, greaterThan(0));
    expect(q.snapshot().events.first.id, isNot(ev(0).id));
  });

  test('batch takes the oldest, at most 500 events', () {
    final q = EventQueue(maxEvents: 1000);
    for (var i = 0; i < 600; i++) {
      q.add(ev(i));
    }
    final b = q.batch();
    expect(b, hasLength(500));
    expect(b.first.id, ev(0).id);
    q.removeIds(<String>{for (final e in b) e.id});
    expect(q.length, 100);
  });

  test('restore puts stored (older) events first and keeps the dropped count', () {
    final q = EventQueue()..add(ev(9));
    q.restore(StoredQueue(<WireEvent>[ev(1), ev(2)], dropped: 3));
    expect(q.snapshot().events.map((e) => e.id), <String>[ev(1).id, ev(2).id, ev(9).id]);
    expect(q.dropped, 3);
  });

  test('encode/decode round trip, damaged files read as empty', () {
    final stored = StoredQueue(<WireEvent>[ev(1), ev(2)], dropped: 4);
    final back = StoredQueue.decode(stored.encode());
    expect(back.dropped, 4);
    expect(back.events.map((e) => e.toJson()), stored.events.map((e) => e.toJson()));
    expect(StoredQueue.decode('{not json').events, isEmpty);
    expect(StoredQueue.decode('{"events":[{"id":1},"x"]}').events, isEmpty);
  });

  group('FileQueueStore', () {
    late Directory dir;
    setUp(() => dir = Directory.systemTemp.createTempSync('pagerless-test-'));
    tearDown(() => dir.deleteSync(recursive: true));

    test('persists across instances (sync and async)', () async {
      final store = FileQueueStore(dir);
      store.saveSync(StoredQueue(<WireEvent>[ev(1)], dropped: 2));
      expect(FileQueueStore(dir).load().events.single.id, ev(1).id);
      await store.save(StoredQueue(<WireEvent>[ev(1), ev(2)]));
      final loaded = FileQueueStore(dir).load();
      expect(loaded.events, hasLength(2));
      expect(loaded.dropped, 0);
    });

    test('a sync save wins over an async save still writing', () async {
      final store = FileQueueStore(dir);
      final pending = store.save(StoredQueue(<WireEvent>[ev(1)]));
      store.saveSync(StoredQueue(<WireEvent>[ev(1), ev(2), ev(3)]));
      await pending;
      expect(FileQueueStore(dir).load().events, hasLength(3));
      expect(dir.listSync().where((f) => f.path.endsWith('.tmp')), isEmpty);
    });

    test('clear deletes the queue, keeps the opt-out choice', () {
      final store = FileQueueStore(dir)
        ..saveSync(StoredQueue(<WireEvent>[ev(1)]))
        ..writeEnabled(false);
      store.clear();
      expect(store.load().events, isEmpty);
      expect(FileQueueStore(dir).readEnabled(), isFalse);
    });

    test('no file: empty queue, no opt-out choice', () {
      final store = FileQueueStore(Directory('${dir.path}/missing'));
      expect(store.load().events, isEmpty);
      expect(store.readEnabled(), isNull);
    });
  });
}
