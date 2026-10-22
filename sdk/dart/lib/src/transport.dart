import 'dart:math' as math;

/// What came back from one request. Status 0 means no response (network error, timeout).
class TransportResponse {
  const TransportResponse(this.status, {this.retryAfter});

  final int status;

  /// The raw `Retry-After` header, if any.
  final String? retryAfter;
}

/// Sends one request. Implementations may throw on network errors; the client treats that as
/// status 0. Inject your own to route through your HTTP stack, or in tests.
abstract interface class Transport {
  Future<TransportResponse> post(Uri url, Map<String, String> headers, List<int> body);

  void close();
}

/// Longest wait between attempts.
const Duration maxRetryWait = Duration(minutes: 5);
const Duration minRetryWait = Duration(milliseconds: 500);

/// Full-jitter exponential backoff: max(500 ms, rand × min(300 s, 1 s × 2^(failures−1))).
Duration backoffDelay(int failures, double rand) {
  final exp = math.min(math.max(failures - 1, 0), 20);
  final ceilingMs = math.min(maxRetryWait.inMilliseconds, 1000 * (1 << exp));
  final ms = (rand * ceilingMs).floor();
  return Duration(milliseconds: math.max(minRetryWait.inMilliseconds, ms));
}

const List<String> _months = <String>[
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', //
];

final RegExp _httpDate = RegExp(r'^[A-Za-z]{3},\s+(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+GMT$');

/// `Retry-After` as seconds or an HTTP date, capped at 5 minutes, at least 500 ms.
/// Null when absent or unreadable.
Duration? parseRetryAfter(String? value, DateTime now) {
  if (value == null) return null;
  final v = value.trim();
  if (v.isEmpty) return null;
  Duration? wait;
  final seconds = int.tryParse(v);
  if (seconds != null) {
    wait = Duration(seconds: math.max(seconds, 0));
  } else {
    final m = _httpDate.firstMatch(v);
    if (m == null) return null;
    final month = _months.indexOf((m.group(2) ?? '').toLowerCase());
    if (month < 0) return null;
    final at = DateTime.utc(
      int.parse(m.group(3) ?? '0'),
      month + 1,
      int.parse(m.group(1) ?? '0'),
      int.parse(m.group(4) ?? '0'),
      int.parse(m.group(5) ?? '0'),
      int.parse(m.group(6) ?? '0'),
    );
    wait = at.difference(now.toUtc());
  }
  if (wait < minRetryWait) return minRetryWait;
  if (wait > maxRetryWait) return maxRetryWait;
  return wait;
}
