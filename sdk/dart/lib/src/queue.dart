import 'dart:collection';
import 'dart:convert';

import 'wire.dart';

/// What is persisted: events not yet sent, oldest first, and how many were dropped since the last
/// successful send.
class StoredQueue {
  const StoredQueue(this.events, {this.dropped = 0});

  static const StoredQueue empty = StoredQueue(<WireEvent>[]);

  final List<WireEvent> events;
  final int dropped;

  String encode() => jsonEncode(<String, Object?>{
        'v': 1,
        'dropped': dropped,
        'events': <Object?>[for (final e in events) e.toJson()],
      });

  /// Tolerant: a damaged file gives an empty queue, bad entries are skipped.
  static StoredQueue decode(String text) {
    try {
      final json = jsonDecode(text);
      if (json is! Map<String, Object?>) return empty;
      final rawEvents = json['events'];
      final dropped = json['dropped'];
      final events = <WireEvent>[];
      if (rawEvents is List<Object?>) {
        for (final raw in rawEvents) {
          final e = WireEvent.fromJson(raw);
          if (e != null) events.add(e);
        }
      }
      return StoredQueue(events, dropped: dropped is int && dropped > 0 ? dropped : 0);
    } on FormatException {
      return empty;
    }
  }
}

/// Where the queue and the opt-out choice live. File-backed on devices (see `FileQueueStore` in
/// `package:pagerless/io.dart`), in memory on the web and in tests.
///
/// [load], [saveSync], [clear] and the opt-out calls are synchronous: they run once at start, on
/// an unhandled error (so a process that dies right after still sends on next launch), or on an
/// explicit opt-out, and the file is at most 512 KB. Routine saves use [save].
abstract interface class QueueStore {
  StoredQueue load();

  Future<void> save(StoredQueue queue);

  void saveSync(StoredQueue queue);

  /// Deletes the queue (not the opt-out choice).
  void clear();

  /// The persisted opt-out choice; null when never set.
  bool? readEnabled();

  void writeEnabled(bool enabled);
}

/// Keeps everything in memory: nothing survives a restart.
class MemoryQueueStore implements QueueStore {
  StoredQueue _queue = StoredQueue.empty;
  bool? _enabled;

  @override
  StoredQueue load() => _queue;

  @override
  Future<void> save(StoredQueue queue) async => _queue = queue;

  @override
  void saveSync(StoredQueue queue) => _queue = queue;

  @override
  void clear() => _queue = StoredQueue.empty;

  @override
  bool? readEnabled() => _enabled;

  @override
  void writeEnabled(bool enabled) => _enabled = enabled;
}

class _Queued {
  _Queued(this.event) : bytes = event.byteSize;
  final WireEvent event;
  final int bytes;
}

/// Events waiting to be sent. Capped at [maxEvents] events and [maxBytes] of JSON: when full the
/// oldest event goes and [dropped] counts it.
class EventQueue {
  EventQueue({this.maxEvents = 200, this.maxBytes = 512 * 1024});

  final int maxEvents;
  final int maxBytes;
  final ListQueue<_Queued> _items = ListQueue<_Queued>();
  int _bytes = 0;

  /// Events lost to the cap or refused by the server since the last successful send.
  int dropped = 0;

  int get length => _items.length;
  bool get isEmpty => _items.isEmpty;
  bool get isNotEmpty => _items.isNotEmpty;
  int get bytes => _bytes;

  void add(WireEvent event) {
    final item = _Queued(event);
    if (item.bytes > maxBytes) {
      dropped++;
      return;
    }
    _items.addLast(item);
    _bytes += item.bytes;
    while (_items.length > maxEvents || _bytes > maxBytes) {
      _bytes -= _items.removeFirst().bytes;
      dropped++;
    }
  }

  /// The oldest events that fit one request.
  List<WireEvent> batch({int maxEvents = maxEventsPerBatch, int maxBytes = maxBatchBytes - 1024}) {
    final out = <WireEvent>[];
    var size = 0;
    for (final item in _items) {
      if (out.length >= maxEvents) break;
      if (out.isNotEmpty && size + item.bytes + 1 > maxBytes) break;
      out.add(item.event);
      size += item.bytes + 1;
    }
    return out;
  }

  void removeIds(Set<String> ids) {
    _items.removeWhere((item) {
      final hit = ids.contains(item.event.id);
      if (hit) _bytes -= item.bytes;
      return hit;
    });
  }

  void clear() {
    _items.clear();
    _bytes = 0;
    dropped = 0;
  }

  StoredQueue snapshot() => StoredQueue(<WireEvent>[for (final i in _items) i.event], dropped: dropped);

  /// Puts persisted events in front of the ones captured since start (they are older).
  void restore(StoredQueue stored) {
    final current = _items.map((i) => i.event).toList();
    _items.clear();
    _bytes = 0;
    final carried = dropped + stored.dropped;
    dropped = 0;
    for (final e in stored.events) {
      add(e);
    }
    for (final e in current) {
      add(e);
    }
    dropped += carried;
  }
}
