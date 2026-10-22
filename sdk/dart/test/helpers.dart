import 'dart:convert';
import 'dart:math';

import 'package:pagerless/pagerless.dart';

/// Records requests and answers with queued responses (default 202).
class MockTransport implements Transport {
  final List<Map<String, Object?>> bodies = <Map<String, Object?>>[];
  final List<Map<String, String>> headers = <Map<String, String>>[];
  final List<Uri> urls = <Uri>[];
  final List<Object> responses = <Object>[];
  bool closed = false;

  /// Queue a status, a [TransportResponse], or an exception to throw.
  void answer(Object response) => responses.add(response);

  List<Map<String, Object?>> get events =>
      <Map<String, Object?>>[for (final b in bodies) ...(b['events']! as List<Object?>).cast<Map<String, Object?>>()];

  @override
  Future<TransportResponse> post(Uri url, Map<String, String> headers, List<int> body) async {
    urls.add(url);
    this.headers.add(headers);
    bodies.add(jsonDecode(utf8.decode(body)) as Map<String, Object?>);
    if (responses.isEmpty) return const TransportResponse(202);
    final next = responses.removeAt(0);
    if (next is int) return TransportResponse(next);
    if (next is TransportResponse) return next;
    throw next;
  }

  @override
  void close() => closed = true;
}

class FakeClock {
  DateTime now = DateTime.utc(2026, 10, 22, 3, 8, 11, 250);
  DateTime call() => now;
  void advance(Duration d) => now = now.add(d);
}

/// A client wired to fakes. [logs] collects warnings.
({PagerlessClient client, MockTransport transport, FakeClock clock, List<String> logs}) makeClient({
  String key = 'pl_pub_test1234',
  QueueStore? store,
  String? release = '2.4.0+118',
  Map<String, String> tags = const <String, String>{},
}) {
  final transport = MockTransport();
  final clock = FakeClock();
  final logs = <String>[];
  final client = PagerlessClient(
    key: key,
    options: PagerlessOptions(
      service: 'shop-app',
      env: 'production',
      release: release,
      tags: tags,
      transport: transport,
      store: store ?? MemoryQueueStore(),
      clock: clock.call,
      random: Random(7),
      logger: logs.add,
      flushDelay: const Duration(hours: 1),
    ),
  );
  return (client: client, transport: transport, clock: clock, logs: logs);
}
