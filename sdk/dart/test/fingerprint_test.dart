import 'package:pagerless/src/fingerprint.dart';
import 'package:pagerless/src/stack.dart';
import 'package:test/test.dart';

const trace = '''
#0      _rootRun (dart:async/zone.dart:1399:13)
#1      Cart.pay (package:shop/cart.dart:42:7)
#2      main.<anonymous closure> (package:shop/main.dart:10:3)
#3      State.setState (package:flutter/src/widgets/framework.dart:1203:30)
''';

void main() {
  test('normalizeMessage takes out ids, hex, strings and numbers', () {
    expect(normalizeMessage("Bad state: order 42 missing for 'maya'"), 'Bad state: order <n> missing for <str>');
    expect(normalizeMessage('id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc at 0xdeadBEEF'), 'id <uuid> at <hex>');
    expect(normalizeMessage('hash 3f9a1c2b4d5e6f70 v1.5'), 'hash <hex> v<n>');
    expect(normalizeMessage('x' * 300), hasLength(200));
  });

  test('error fingerprint uses type and in-app frames (same value as the other SDKs)', () {
    // hex(sha256("error\0StateError\0\0Cart.pay\0cart.dart\0main.<anonymous closure>\0main.dart\0"))[0:32]
    expect(errorFingerprint('StateError', parseStack(trace), 'whatever'), '0a25ff85e2379572dfbce7868e96c300');
  });

  test('line numbers and messages do not change it; the type and frames do', () {
    final moved = trace.replaceAll(':42:7', ':97:1').replaceAll(':10:3', ':11:9');
    final a = errorFingerprint('StateError', parseStack(trace), 'order 1');
    expect(errorFingerprint('StateError', parseStack(moved), 'order 2'), a);
    expect(errorFingerprint('RangeError', parseStack(trace), 'order 1'), isNot(a));
    expect(errorFingerprint('StateError', parseStack(trace.replaceAll('Cart.pay', 'Cart.refund')), 'order 1'), isNot(a));
  });

  test('without in-app frames the normalized message is used', () {
    // hex(sha256("error\0StateError\0\0msg\0Bad state: order <n> missing for <str>\0"))[0:32]
    expect(
      errorFingerprint('StateError', const <StackFrame>[], "Bad state: order 42 missing for 'maya'"),
      '42fba15c675f15d57e81610b74464fb1',
    );
    expect(
      errorFingerprint('StateError', const <StackFrame>[], "Bad state: order 7 missing for 'lee'"),
      '42fba15c675f15d57e81610b74464fb1',
    );
  });

  test('only the first five in-app frames count', () {
    final six = List<String>.generate(6, (i) => '#$i      f$i (package:shop/a.dart:1:1)').join('\n');
    final changedSixth = six.replaceAll('f5 ', 'g5 ');
    expect(errorFingerprint('E', parseStack(six), ''), errorFingerprint('E', parseStack(changedSixth), ''));
  });

  test('custom fingerprint is the title hash', () {
    expect(customFingerprint('Refunds paused'), '0fe2551d0e1c495b9ddbaebe540be184');
    expect(customFingerprint('Refunds paused'), hasLength(32));
  });
}
