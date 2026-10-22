import 'dart:collection';

import 'wire.dart';

/// One step before an error: a screen, a request or a note.
class Breadcrumb {
  const Breadcrumb({required this.ts, required this.category, required this.message});

  /// Epoch milliseconds.
  final int ts;

  /// "screen" | "http" | "note".
  final String category;

  /// Already scrubbed, at most 200 chars.
  final String message;

  /// `HH:mm:ss.SSS  [category] message`, in UTC.
  String format() {
    final d = DateTime.fromMillisecondsSinceEpoch(ts, isUtc: true);
    String two(int n) => n.toString().padLeft(2, '0');
    final ms = d.millisecond.toString().padLeft(3, '0');
    return '${two(d.hour)}:${two(d.minute)}:${two(d.second)}.$ms  [$category] $message';
  }
}

const Set<String> breadcrumbCategories = <String>{'screen', 'http', 'note'};

/// The last [capacity] breadcrumbs, oldest first.
class Breadcrumbs {
  Breadcrumbs({this.capacity = 30});

  final int capacity;
  final ListQueue<Breadcrumb> _items = ListQueue<Breadcrumb>();

  void add(Breadcrumb crumb) {
    _items.addLast(crumb);
    while (_items.length > capacity) {
      _items.removeFirst();
    }
  }

  List<Breadcrumb> get items => List<Breadcrumb>.unmodifiable(_items);

  int get length => _items.length;

  void clear() => _items.clear();
}

const String breadcrumbHeader = '\n\nBreadcrumbs (oldest first):\n';

/// The stack text with breadcrumbs appended, within [max] chars: breadcrumbs are trimmed first
/// (oldest go first), then the frames.
String composeStack(String frames, List<Breadcrumb> crumbs, {int max = 16000}) {
  final lines = crumbs.map((c) => c.format()).toList();
  var size = lines.fold<int>(0, (n, l) => n + l.length) + (lines.isEmpty ? 0 : lines.length - 1);
  while (lines.isNotEmpty && frames.length + breadcrumbHeader.length + size > max) {
    final first = lines.removeAt(0);
    size -= first.length + (lines.isEmpty ? 0 : 1);
  }
  if (lines.isEmpty) return truncate(frames, max);
  return '$frames$breadcrumbHeader${lines.join('\n')}';
}
