import 'dart:io';

import 'transport.dart';

/// Sends with dart:io [HttpClient]. One client, reused; each request has a [timeout].
class IoTransport implements Transport {
  IoTransport({this.timeout = const Duration(seconds: 15)})
      : _client = HttpClient()
          ..connectionTimeout = timeout
          ..idleTimeout = const Duration(seconds: 30);

  final Duration timeout;
  final HttpClient _client;

  @override
  Future<TransportResponse> post(Uri url, Map<String, String> headers, List<int> body) async {
    final request = await _client.postUrl(url).timeout(timeout);
    headers.forEach((name, value) => request.headers.set(name, value));
    request.contentLength = body.length;
    request.add(body);
    final response = await request.close().timeout(timeout);
    final retryAfter = response.headers.value('retry-after');
    await response.drain<void>().timeout(timeout);
    return TransportResponse(response.statusCode, retryAfter: retryAfter);
  }

  @override
  void close() => _client.close(force: true);
}
