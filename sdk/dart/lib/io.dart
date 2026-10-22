/// dart:io parts: the file queue, the HttpClient transport, and HTTP breadcrumbs.
/// Not for web builds.
library;

import 'dart:io';

import 'pagerless.dart';

export 'src/store_io.dart' show FileQueueStore;
export 'src/transport_io.dart' show IoTransport;

/// Records every dart:io HTTP request as a breadcrumb: method, path (no host, no query), status
/// and duration. Requests to Pagerless itself are left out.
///
/// ```dart
/// PagerlessHttpOverrides.install();
/// ```
class PagerlessHttpOverrides extends HttpOverrides {
  PagerlessHttpOverrides({HttpOverrides? previous}) : _previous = previous;

  final HttpOverrides? _previous;

  /// Installs globally, keeping any overrides already in place. Safe to call twice.
  static void install() {
    final current = HttpOverrides.current;
    if (current is PagerlessHttpOverrides) return;
    HttpOverrides.global = PagerlessHttpOverrides(previous: current);
  }

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final inner = _previous?.createHttpClient(context) ?? super.createHttpClient(context);
    return _TracingHttpClient(inner);
  }
}

void _record(String method, Uri url, Stopwatch watch, int? status) {
  final client = Pagerless.client;
  if (client == null || !client.isActive) return;
  if (url.host == client.endpoint.host) return;
  final path = url.path.isEmpty ? '/' : url.path;
  final outcome = status == null ? 'failed' : '$status';
  client.breadcrumb('${method.toUpperCase()} $path $outcome ${watch.elapsedMilliseconds}ms', category: 'http');
}

/// Forwards everything to the real client; only watches when a request gets its response.
class _TracingHttpClient implements HttpClient {
  _TracingHttpClient(this._inner);

  final HttpClient _inner;

  Future<HttpClientRequest> _trace(String method, Future<HttpClientRequest> opening) {
    final watch = Stopwatch()..start();
    return opening.then((request) {
      final url = request.uri;
      request.done.then(
        (response) => _record(method, url, watch, response.statusCode),
        onError: (Object _) => _record(method, url, watch, null),
      );
      return request;
    });
  }

  @override
  Future<HttpClientRequest> open(String method, String host, int port, String path) =>
      _trace(method, _inner.open(method, host, port, path));

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) => _trace(method, _inner.openUrl(method, url));

  @override
  Future<HttpClientRequest> get(String host, int port, String path) => _trace('GET', _inner.get(host, port, path));

  @override
  Future<HttpClientRequest> getUrl(Uri url) => _trace('GET', _inner.getUrl(url));

  @override
  Future<HttpClientRequest> post(String host, int port, String path) => _trace('POST', _inner.post(host, port, path));

  @override
  Future<HttpClientRequest> postUrl(Uri url) => _trace('POST', _inner.postUrl(url));

  @override
  Future<HttpClientRequest> put(String host, int port, String path) => _trace('PUT', _inner.put(host, port, path));

  @override
  Future<HttpClientRequest> putUrl(Uri url) => _trace('PUT', _inner.putUrl(url));

  @override
  Future<HttpClientRequest> delete(String host, int port, String path) =>
      _trace('DELETE', _inner.delete(host, port, path));

  @override
  Future<HttpClientRequest> deleteUrl(Uri url) => _trace('DELETE', _inner.deleteUrl(url));

  @override
  Future<HttpClientRequest> patch(String host, int port, String path) =>
      _trace('PATCH', _inner.patch(host, port, path));

  @override
  Future<HttpClientRequest> patchUrl(Uri url) => _trace('PATCH', _inner.patchUrl(url));

  @override
  Future<HttpClientRequest> head(String host, int port, String path) => _trace('HEAD', _inner.head(host, port, path));

  @override
  Future<HttpClientRequest> headUrl(Uri url) => _trace('HEAD', _inner.headUrl(url));

  @override
  Duration get idleTimeout => _inner.idleTimeout;

  @override
  set idleTimeout(Duration value) => _inner.idleTimeout = value;

  @override
  Duration? get connectionTimeout => _inner.connectionTimeout;

  @override
  set connectionTimeout(Duration? value) => _inner.connectionTimeout = value;

  @override
  int? get maxConnectionsPerHost => _inner.maxConnectionsPerHost;

  @override
  set maxConnectionsPerHost(int? value) => _inner.maxConnectionsPerHost = value;

  @override
  bool get autoUncompress => _inner.autoUncompress;

  @override
  set autoUncompress(bool value) => _inner.autoUncompress = value;

  @override
  String? get userAgent => _inner.userAgent;

  @override
  set userAgent(String? value) => _inner.userAgent = value;

  @override
  set authenticate(Future<bool> Function(Uri url, String scheme, String? realm)? f) => _inner.authenticate = f;

  @override
  void addCredentials(Uri url, String realm, HttpClientCredentials credentials) =>
      _inner.addCredentials(url, realm, credentials);

  @override
  set findProxy(String Function(Uri url)? f) => _inner.findProxy = f;

  @override
  set authenticateProxy(Future<bool> Function(String host, int port, String scheme, String? realm)? f) =>
      _inner.authenticateProxy = f;

  @override
  void addProxyCredentials(String host, int port, String realm, HttpClientCredentials credentials) =>
      _inner.addProxyCredentials(host, port, realm, credentials);

  @override
  set badCertificateCallback(bool Function(X509Certificate cert, String host, int port)? callback) =>
      _inner.badCertificateCallback = callback;

  @override
  set connectionFactory(Future<ConnectionTask<Socket>> Function(Uri url, String? proxyHost, int? proxyPort)? f) =>
      _inner.connectionFactory = f;

  @override
  set keyLog(Function(String line)? callback) => _inner.keyLog = callback;

  @override
  void close({bool force = false}) => _inner.close(force: force);

  /// Members added to HttpClient in later SDKs reach here instead of failing to compile.
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
