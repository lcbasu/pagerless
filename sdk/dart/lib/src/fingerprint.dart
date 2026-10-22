import 'dart:convert';

import 'sha256.dart';
import 'stack.dart';

/// How many in-app frames feed the grouping key.
const int fingerprintFrames = 5;

/// Takes the variable parts out of a message so repeats group: ids, hex, quoted strings, numbers.
String normalizeMessage(String message) {
  final out = message
      .replaceAll(
        RegExp(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', caseSensitive: false),
        '<uuid>',
      )
      .replaceAll(RegExp(r'\b0x[0-9a-f]+\b', caseSensitive: false), '<hex>')
      .replaceAll(RegExp(r'\b[0-9a-f]{12,}\b', caseSensitive: false), '<hex>')
      .replaceAll(RegExp(r'"[^"]{0,200}"|' r"'[^']{0,200}'|`[^`]{0,200}`"), '<str>')
      .replaceAll(RegExp(r'\d+(?:\.\d+)?'), '<n>');
  return out.length > 200 ? out.substring(0, 200) : out;
}

String _hash32(String key) => sha256Hex(utf8.encode(key)).substring(0, 32);

/// Grouping key of an error: type + the first five in-app frames (function and file name, never
/// line numbers). The screen is left out: one crash on two screens is one problem. Without usable
/// in-app frames (obfuscated builds) the normalized message is used instead.
String errorFingerprint(String type, List<StackFrame> frames, String message) {
  final key = StringBuffer('error\u0000$type\u0000\u0000');
  final own = frames.where((f) => f.inApp && f.function.isNotEmpty).take(fingerprintFrames).toList();
  if (own.isEmpty) {
    key.write('msg\u0000${normalizeMessage(message)}\u0000');
  } else {
    for (final f in own) {
      key.write('${f.function}\u0000${f.basename}\u0000');
    }
  }
  return _hash32(key.toString());
}

/// Grouping key of a custom event: its title.
String customFingerprint(String title) => _hash32('custom\u0000$title\u0000');
