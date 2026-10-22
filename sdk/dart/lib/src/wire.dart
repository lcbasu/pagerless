import 'dart:convert';

/// How loud a custom event is. Apps never send "wake": a client key can be read out of an app,
/// so only a server decides to wake someone.
enum Severity {
  /// Tell the on-call person without waking them.
  tell,

  /// Keep it in the log only.
  log,
}

/// Wire limits (the ingest schema). Over a limit the SDK truncates; it never fails.
const int maxEventsPerBatch = 500;
const int maxBatchBytes = 512 * 1024;
const int maxTags = 50;
const int maxTagKey = 64;
const int maxTagValue = 256;

/// Cuts [s] to at most [max] UTF-16 code units without splitting a surrogate pair.
String truncate(String s, int max) {
  if (s.length <= max) return s;
  var end = max;
  if (end > 0) {
    final unit = s.codeUnitAt(end - 1);
    if (unit >= 0xD800 && unit <= 0xDBFF) end -= 1;
  }
  return s.substring(0, end);
}

/// At most 50 tags, keys ≤64 and values ≤256 chars, first ones kept.
Map<String, String> limitTags(Map<String, String> tags) {
  final out = <String, String>{};
  for (final entry in tags.entries) {
    if (out.length >= maxTags) break;
    final key = truncate(entry.key, maxTagKey);
    if (key.isEmpty) continue;
    out[key] = truncate(entry.value, maxTagValue);
  }
  return out;
}

/// The `error` object of an event.
class ErrorInfo {
  ErrorInfo({required String type, required String message, String? stack})
      : type = truncate(type, 200),
        message = truncate(message, 2000),
        stack = stack == null ? null : truncate(stack, 16000);

  final String type;
  final String message;
  final String? stack;

  Map<String, Object?> toJson() {
    final s = stack;
    return <String, Object?>{
      'type': type,
      'message': message,
      if (s != null && s.isNotEmpty) 'stack': s,
    };
  }

  static ErrorInfo? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    final type = json['type'];
    final message = json['message'];
    final stack = json['stack'];
    if (type is! String || message is! String) return null;
    return ErrorInfo(type: type, message: message, stack: stack is String ? stack : null);
  }
}

/// One event, as the ingest API takes it (`POST /v1/events`, body `{"events": [...]}`).
class WireEvent {
  WireEvent({
    required this.id,
    required this.type,
    required this.ts,
    required String service,
    required String env,
    String? release,
    this.fingerprint,
    String? route,
    this.error,
    Map<String, String> tags = const <String, String>{},
    String? title,
    this.severity,
  })  : service = truncate(service, 100),
        env = truncate(env, 40),
        release = release == null ? null : truncate(release, 100),
        route = route == null ? null : truncate(route, 300),
        title = title == null ? null : truncate(title, 200),
        tags = limitTags(tags);

  final String id;

  /// "error" | "custom" | "metric".
  final String type;

  /// Epoch milliseconds.
  final int ts;
  final String service;
  final String env;
  final String? release;
  final String? fingerprint;
  final String? route;
  final ErrorInfo? error;
  final Map<String, String> tags;
  final String? title;
  final Severity? severity;

  /// A copy with one more tag (replaces an existing one; skipped when 50 tags are already set).
  WireEvent withTag(String key, String value) {
    if (tags.length >= maxTags && !tags.containsKey(key)) return this;
    return WireEvent(
      id: id,
      type: type,
      ts: ts,
      service: service,
      env: env,
      release: release,
      fingerprint: fingerprint,
      route: route,
      error: error,
      tags: <String, String>{...tags, key: value},
      title: title,
      severity: severity,
    );
  }

  Map<String, Object?> toJson() {
    final e = error;
    final rel = release;
    final rt = route;
    final sev = severity;
    return <String, Object?>{
      'v': 1,
      'id': id,
      'type': type,
      'ts': ts,
      'service': service,
      'env': env,
      if (rel != null && rel.isNotEmpty) 'release': rel,
      if (fingerprint != null) 'fingerprint': fingerprint,
      if (rt != null && rt.isNotEmpty) 'route': rt,
      'count': 1,
      if (e != null) 'error': e.toJson(),
      if (tags.isNotEmpty) 'tags': tags,
      if (sev != null) 'severity': sev.name,
      if (title != null) 'title': title,
    };
  }

  /// Size of this event as JSON, in UTF-8 bytes.
  int get byteSize => utf8.encode(jsonEncode(toJson())).length;

  /// Reads an event back from the queue file. Null when it is not a valid event.
  static WireEvent? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    final id = json['id'];
    final type = json['type'];
    final ts = json['ts'];
    final service = json['service'];
    final env = json['env'];
    if (id is! String || type is! String || ts is! int || service is! String || env is! String) return null;
    final release = json['release'];
    final fingerprint = json['fingerprint'];
    final route = json['route'];
    final title = json['title'];
    final severity = json['severity'];
    final rawTags = json['tags'];
    final tags = <String, String>{};
    if (rawTags is Map<String, Object?>) {
      rawTags.forEach((k, v) {
        if (v is String) tags[k] = v;
      });
    }
    return WireEvent(
      id: id,
      type: type,
      ts: ts,
      service: service,
      env: env,
      release: release is String ? release : null,
      fingerprint: fingerprint is String ? fingerprint : null,
      route: route is String ? route : null,
      error: ErrorInfo.fromJson(json['error']),
      tags: tags,
      title: title is String ? title : null,
      severity: severity == 'log' ? Severity.log : (severity is String ? Severity.tell : null),
    );
  }
}

/// The request body for [events].
List<int> encodeBatch(List<WireEvent> events) =>
    utf8.encode(jsonEncode(<String, Object?>{'events': <Object?>[for (final e in events) e.toJson()]}));
