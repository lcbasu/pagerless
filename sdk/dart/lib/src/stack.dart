/// Dart stack trace parsing, for grouping only (the full text is sent as-is, scrubbed).
library;

/// One parsed frame.
class StackFrame {
  const StackFrame({required this.function, required this.file, this.line, this.column});

  /// `Cart.pay`, `main.<anonymous closure>`.
  final String function;

  /// `package:shop/cart.dart`, `dart:async/zone.dart`, `file:///app/bin/main.dart`.
  final String file;
  final int? line;
  final int? column;

  /// The file name without its directory: `cart.dart`.
  String get basename {
    final slash = file.lastIndexOf('/');
    return slash >= 0 ? file.substring(slash + 1) : file;
  }

  /// The app's own code: not the Dart SDK, Flutter, or this SDK.
  bool get inApp => !(file.startsWith('dart:') ||
      file.startsWith('org-dartlang-sdk:') ||
      file.startsWith('package:flutter/') ||
      file.startsWith('package:pagerless/'));
}

/// `#0      Cart.pay (package:shop/cart.dart:42:7)`
final RegExp _vmFrame = RegExp(r'^#\d+\s+(.+) \((\S+?)(?::(\d+)(?::(\d+))?)?\)$');

/// package:stack_trace terse/Chain format: `package:shop/cart.dart 42:7   Cart.pay`, `dart:async   _rootRun`.
final RegExp _terseFrame =
    RegExp(r'^((?:package:|dart:|file:|https?:|org-dartlang-[a-z-]+:|/)\S*)(?:\s+(\d+)(?::(\d+))?)?\s+(\S.*)$');

/// Frames of a Dart VM stack trace or a package:stack_trace one, top first. Lines that are not
/// frames (`<asynchronous suspension>`, gap markers, obfuscated `abs 0x…` lines) are skipped.
List<StackFrame> parseStack(String text) {
  final frames = <StackFrame>[];
  for (final raw in text.split('\n')) {
    final line = raw.trim();
    if (line.isEmpty) continue;
    final vm = _vmFrame.firstMatch(line);
    if (vm != null) {
      frames.add(StackFrame(
        function: (vm.group(1) ?? '').trim(),
        file: vm.group(2) ?? '',
        line: int.tryParse(vm.group(3) ?? ''),
        column: int.tryParse(vm.group(4) ?? ''),
      ));
      continue;
    }
    final terse = _terseFrame.firstMatch(line);
    if (terse != null) {
      frames.add(StackFrame(
        function: (terse.group(4) ?? '').trim(),
        file: terse.group(1) ?? '',
        line: int.tryParse(terse.group(2) ?? ''),
        column: int.tryParse(terse.group(3) ?? ''),
      ));
    }
  }
  return frames;
}
