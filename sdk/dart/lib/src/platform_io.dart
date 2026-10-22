import 'dart:io';

import 'queue.dart';
import 'store_io.dart';
import 'transport.dart';
import 'transport_io.dart';

/// dart:io platforms (Android, iOS, macOS, Linux, Windows) send events.
const bool platformSupported = true;

/// `os` and `os.version`. No device ids, no user data.
Map<String, String> platformTags() {
  try {
    return <String, String>{'os': Platform.operatingSystem, 'os.version': Platform.operatingSystemVersion};
  } on Object {
    return const <String, String>{};
  }
}

String _safeName(String s) => s.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');

String? _env(String name) {
  final v = Platform.environment[name];
  return v == null || v.isEmpty ? null : v;
}

/// The SDK's private directory for [service]. Pass `storageDir` (e.g. from path_provider) to
/// choose another.
String defaultStorageDir(String service) {
  final name = _safeName(service);
  if (Platform.isIOS || Platform.isMacOS) {
    final home = _env('HOME');
    if (home != null) return '$home/Library/Application Support/pagerless/$name';
  }
  if (Platform.isAndroid) {
    // The temp dir is inside the app's private data dir (/data/user/0/<package>/cache);
    // no_backup next to it is kept out of cloud backups.
    return '${Directory.systemTemp.parent.path}/no_backup/pagerless';
  }
  if (Platform.isWindows) {
    final local = _env('LOCALAPPDATA');
    if (local != null) return '$local\\pagerless\\$name';
  }
  final state = _env('XDG_STATE_HOME') ?? (_env('HOME') == null ? null : '${_env('HOME')}/.local/state');
  if (state != null) return '$state/pagerless/$name';
  return '${Directory.systemTemp.path}/pagerless-$name';
}

/// A file store in [dir] (or the default dir); in memory when the dir cannot be used.
QueueStore defaultStore(String? dir, String service) {
  try {
    final d = Directory(dir ?? defaultStorageDir(service));
    d.createSync(recursive: true);
    return FileQueueStore(d);
  } on Object {
    return MemoryQueueStore();
  }
}

Transport defaultTransport() => IoTransport();
