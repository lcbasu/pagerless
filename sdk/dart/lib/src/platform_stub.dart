import 'queue.dart';
import 'transport.dart';

/// Web builds do not send: use the pagerless npm package in web apps. Captures are no-ops.
const bool platformSupported = false;

Map<String, String> platformTags() => const <String, String>{'os': 'web'};

QueueStore defaultStore(String? dir, String service) => MemoryQueueStore();

Transport defaultTransport() => _NoTransport();

class _NoTransport implements Transport {
  @override
  Future<TransportResponse> post(Uri url, Map<String, String> headers, List<int> body) async =>
      const TransportResponse(0);

  @override
  void close() {}
}
