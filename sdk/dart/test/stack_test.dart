import 'package:pagerless/src/stack.dart';
import 'package:test/test.dart';

const vmTrace = '''
#0      Cart.pay (package:shop/cart.dart:42:7)
#1      main.<anonymous closure> (package:shop/main.dart:10:3)
#2      _rootRun (dart:async/zone.dart:1399:13)
<asynchronous suspension>
#3      State.setState (package:flutter/src/widgets/framework.dart:1203:30)
#4      Pagerless.capture (package:pagerless/pagerless.dart:44:5)
#5      main (file:///app/bin/main.dart)
''';

const terseTrace = '''
package:shop/cart.dart 42:7         Cart.pay
dart:async                          _rootRun
package:shop/main.dart 10           main.<anonymous closure>
===== asynchronous gap ===========================
package:flutter/src/widgets/framework.dart 1203:30  State.setState
''';

const obfuscated = '''
*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***
pid: 1234, tid: 5678, name 1.ui
os: android arch: arm64 comp: yes sim: no
isolate_dso_base: 7b1c000000, vm_dso_base: 7b1c000000
    #00 abs 0000007b1c2a3f4c virt 00000000002a3f4c _kDartIsolateSnapshotInstructions+0x1f4c
    #01 abs 0000007b1c2a1234 virt 00000000002a1234 _kDartIsolateSnapshotInstructions+0x1234
''';

void main() {
  test('parses VM frames with function, file, line and column', () {
    final frames = parseStack(vmTrace);
    expect(frames, hasLength(6));
    expect(frames[0].function, 'Cart.pay');
    expect(frames[0].file, 'package:shop/cart.dart');
    expect(frames[0].line, 42);
    expect(frames[0].column, 7);
    expect(frames[0].basename, 'cart.dart');
    expect(frames[1].function, 'main.<anonymous closure>');
    expect(frames[5].file, 'file:///app/bin/main.dart');
    expect(frames[5].line, isNull);
  });

  test('in-app skips dart:, package:flutter/ and package:pagerless/', () {
    final frames = parseStack(vmTrace);
    expect(frames.where((f) => f.inApp).map((f) => f.function), <String>['Cart.pay', 'main.<anonymous closure>', 'main']);
  });

  test('parses terse package:stack_trace frames', () {
    final frames = parseStack(terseTrace);
    expect(frames.map((f) => f.function), <String>['Cart.pay', '_rootRun', 'main.<anonymous closure>', 'State.setState']);
    expect(frames[0].line, 42);
    expect(frames[2].line, 10);
    expect(frames[2].column, isNull);
    expect(frames[1].inApp, isFalse);
  });

  test('obfuscated traces have no frames', () {
    expect(parseStack(obfuscated), isEmpty);
  });

  test('a real trace parses', () {
    final frames = parseStack(StackTrace.current.toString());
    expect(frames, isNotEmpty);
    expect(frames.first.function, contains('main'));
  });
}
