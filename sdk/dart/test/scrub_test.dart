import 'package:pagerless/src/scrub.dart';
import 'package:test/test.dart';

// Fake credentials, assembled at runtime so secret scanners don't flag the test file.
final stripeKey = <String>['sk', 'live', '51HxYzAbCdEfGhIjKlMn0123'].join('_');
final restricted = <String>['rk', 'test', '51HxYzAbCdEfGhIjKlMn0123'].join('_');
const openai = 'sk-proj-' 'Ab3dEf6hIj9lMn2pQr5tUv8x';
const anthropic = 'sk-ant-api03-' 'Ab3dEf6hIj9lMn2pQr5tUv8xYz';
final github = 'ghp_${'A' * 36}';
const aws = 'AKIA' 'IOSFODNN7EXAMPLE';
const slack = 'xoxb-' '1234567890-abcdefghij';
final pagerless = <String>['pl', 'live', '8f2ca91b77d0'].join('_');
const jwt = 'eyJhbGciOiJIUzI1NiJ9.' 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

void main() {
  final cases = <(String, String, String)>[
    ('stripe secret key', 'Stripe auth failed with $stripeKey', 'Stripe auth failed with [key]'),
    ('stripe restricted key', 'key $restricted rejected', 'key [key] rejected'),
    ('openai key', 'OpenAI: invalid $openai', 'OpenAI: invalid [key]'),
    ('anthropic key', 'x $anthropic y', 'x [key] y'),
    ('github token', 'push with $github', 'push with [key]'),
    ('aws access key', 'creds $aws denied', 'creds [key] denied'),
    ('slack token', 'slack $slack', 'slack [key]'),
    ('pagerless key', 'ingest $pagerless', 'ingest [key]'),
    ('jwt', 'token expired: $jwt', 'token expired: [jwt]'),
    ('bearer header', 'Authorization: Bearer abc.def-ghi_jkl123', 'Authorization: [redacted] [redacted]'),
    ('bearer inline', 'sent Bearer abcdefghijklmnop to api', 'sent Bearer [redacted] to api'),
    (
      'password in db url',
      'connect postgres://admin:hunter2@db.internal:5432/shop failed',
      'connect postgres://[redacted]@db.internal:5432/shop failed',
    ),
    (
      'token in git url',
      'fetch https://x-access-token:abc123@github.com/o/r.git',
      'fetch https://[redacted]@github.com/o/r.git',
    ),
    (
      'password query param',
      'GET /login?user=maya&password=hunter2&next=/',
      'GET /login?user=maya&password=[redacted]&next=/',
    ),
    ('api_key query param', 'https://api.x.dev/v1?api_key=abc123def&q=1', 'https://api.x.dev/v1?api_key=[redacted]&q=1'),
    ('json secret', '{"client_secret": "s3cr3t value", "ok": true}', '{"client_secret": "[redacted]", "ok": true}'),
    ('assignment', 'DB_PASSWORD=hunter2 not accepted', 'DB_PASSWORD=[redacted] not accepted'),
    ('email', 'no account for maya.lee+shop@example.co.uk', 'no account for [email]'),
    ('visa with spaces', 'card 4242 4242 4242 4242 declined', 'card [card] declined'),
    ('mastercard dashes', 'card 5555-5555-5555-4444 declined', 'card [card] declined'),
    ('amex', 'card 378282246310005 declined', 'card [card] declined'),
    ('us phone', 'call (415) 555-0132 now', 'call [phone] now'),
    ('intl phone', 'sms to +44 20 7946 0958 failed', 'sms to [phone] failed'),
    ('e164 phone', 'sms to +14155550132 failed', 'sms to [phone] failed'),
  ];

  final keep = <(String, String)>[
    ('epoch ms (passes Luhn sometimes, but no card prefix)', 'at 1792670400000 ms'),
    ('luhn-invalid card-like number', 'order 4242 4242 4242 4241'),
    ('dart stack frame positions', '#0      Cart.pay (package:shop/cart.dart:42:7)'),
    ('version strings', 'flutter 3.24.1 dart 3.5.1'),
    ('dates and times', '2026-10-22 03:08:11'),
    ('plain ids', 'order 1234567 not found'),
    ('author is not auth', 'author=maya'),
    ('ports and ips', 'connect ECONNREFUSED 127.0.0.1:5432'),
    ('uuid', 'id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc'),
  ];

  group('scrubString', () {
    for (final (name, input, expected) in cases) {
      test('redacts $name', () => expect(scrubString(input), expected));
    }
    for (final (name, input) in keep) {
      test('keeps $name', () => expect(scrubString(input), input));
    }

    test('allowlist keeps exact values and patterns', () {
      const msg = 'contact support@pagerless.dev or maya@example.com';
      expect(
        scrubString(msg, const ScrubOptions(allow: <Pattern>['support@pagerless.dev'])),
        'contact support@pagerless.dev or [email]',
      );
      expect(
        scrubString(msg, ScrubOptions(allow: <Pattern>[RegExp(r'@pagerless\.dev$')])),
        'contact support@pagerless.dev or [email]',
      );
    });

    test('applies extra patterns', () {
      expect(
        scrubString('tenant ACME-991 failed', ScrubOptions(patterns: <RegExp>[RegExp(r'ACME-\d+')])),
        'tenant [redacted] failed',
      );
    });

    test('scrubs secrets inside stacks', () {
      const stack = 'Bad state: auth failed for maya@example.com\n#0      login (package:shop/auth.dart:3:1)';
      expect(scrubString(stack), 'Bad state: auth failed for [email]\n#0      login (package:shop/auth.dart:3:1)');
    });
  });

  test('scrubTags drops values of sensitive keys and scrubs the rest', () {
    expect(
      scrubTags(<String, String>{'api_key': 'abc', 'Authorization': 'x', 'plan': 'pro', 'user': 'maya@example.com'}),
      <String, String>{'api_key': '[redacted]', 'Authorization': '[redacted]', 'plan': 'pro', 'user': '[email]'},
    );
  });

  // Scrubbing runs inside the app. Patterns that rescanned a run of letters from every position took
  // seconds on one long word and blocked the app; each must only start where a run starts.
  test('scrubString is linear on long runs', () {
    final shapes = <String>['s' * 100000, 's.' * 50000, 'a-' * 50000, '1' * 100000, 'x_' * 50000, 'a+' * 50000];
    final watch = Stopwatch()..start();
    for (final s in shapes) {
      expect(scrubString(s), s);
    }
    expect(watch.elapsedMilliseconds, lessThan(5000));
  }, timeout: const Timeout(Duration(minutes: 1)));

  test('secrets after a long run are still redacted', () {
    final run = 's' * 20000;
    expect(scrubString('$run maya@example.com'), '$run [email]');
    expect(scrubString('$run.password=hunter2'), '$run.password=[redacted]');
    expect(scrubString('$run postgres://app:pw@db.internal/x'), '$run postgres://[redacted]@db.internal/x');
  });

  test('luhnValid checks the Luhn sum', () {
    expect(luhnValid('4242424242424242'), isTrue);
    expect(luhnValid('4242424242424241'), isFalse);
  });
}
