import 'package:pagerless/src/breadcrumbs.dart';
import 'package:test/test.dart';

Breadcrumb crumb(int i) => Breadcrumb(ts: 1792638491250 + i, category: 'note', message: 'step $i');

void main() {
  test('keeps the last 30, oldest first', () {
    final crumbs = Breadcrumbs();
    for (var i = 0; i < 35; i++) {
      crumbs.add(crumb(i));
    }
    expect(crumbs.length, 30);
    expect(crumbs.items.first.message, 'step 5');
    expect(crumbs.items.last.message, 'step 34');
  });

  test('formats as HH:mm:ss.SSS  [category] message in UTC', () {
    final c = Breadcrumb(
      ts: DateTime.utc(2026, 10, 22, 3, 8, 11, 250).millisecondsSinceEpoch,
      category: 'http',
      message: 'GET /cart 200 84ms',
    );
    expect(c.format(), '03:08:11.250  [http] GET /cart 200 84ms');
  });

  test('appends breadcrumbs after the frames', () {
    final out = composeStack('#0 a (package:x/a.dart:1:1)', <Breadcrumb>[crumb(0), crumb(1)]);
    expect(out, startsWith('#0 a (package:x/a.dart:1:1)\n\nBreadcrumbs (oldest first):\n'));
    expect(out.split('\n').last, endsWith('[note] step 1'));
  });

  test('trims the oldest breadcrumbs first, then the frames', () {
    final crumbs = List<Breadcrumb>.generate(30, crumb);
    final frames = 'f' * 15000;
    final out = composeStack(frames, crumbs);
    expect(out.length, lessThanOrEqualTo(16000));
    expect(out, startsWith(frames));
    expect(out, contains('step 29'));
    expect(out, isNot(contains('step 0\n')));

    final huge = 'f' * 20000;
    expect(composeStack(huge, crumbs), 'f' * 16000);
  });

  test('no breadcrumbs, no header', () {
    expect(composeStack('frames', const <Breadcrumb>[]), 'frames');
  });
}
