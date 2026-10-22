import 'dart:io';

import 'queue.dart';

/// The queue as one JSON file (`queue.json`) plus the opt-out choice (`enabled`) in [dir].
///
/// Writes go to a temporary file that is then renamed over the old one, so a crash mid-write
/// never leaves a half file. A synchronous save made while an async one is still writing wins.
class FileQueueStore implements QueueStore {
  FileQueueStore(this.dir);

  final Directory dir;
  int _generation = 0;

  File get _queueFile => File('${dir.path}/queue.json');
  File get _enabledFile => File('${dir.path}/enabled');
  File _tmp(int generation) => File('${dir.path}/queue.json.$generation.tmp');

  @override
  StoredQueue load() {
    final file = _queueFile;
    if (!file.existsSync()) return StoredQueue.empty;
    return StoredQueue.decode(file.readAsStringSync());
  }

  @override
  Future<void> save(StoredQueue queue) async {
    final generation = ++_generation;
    final text = queue.encode();
    await dir.create(recursive: true);
    final tmp = _tmp(generation);
    await tmp.writeAsString(text, flush: true);
    if (generation != _generation) {
      // A newer save (or a clear) happened while this one was writing: it must not be undone.
      if (tmp.existsSync()) tmp.deleteSync();
      return;
    }
    tmp.renameSync(_queueFile.path);
  }

  @override
  void saveSync(StoredQueue queue) {
    final generation = ++_generation;
    if (!dir.existsSync()) dir.createSync(recursive: true);
    final tmp = _tmp(generation);
    tmp.writeAsStringSync(queue.encode(), flush: true);
    tmp.renameSync(_queueFile.path);
  }

  @override
  void clear() {
    _generation++;
    if (!dir.existsSync()) return;
    for (final entity in dir.listSync()) {
      final name = entity.uri.pathSegments.isEmpty ? '' : entity.uri.pathSegments.last;
      if (entity is File && (name == 'queue.json' || name.endsWith('.tmp'))) entity.deleteSync();
    }
  }

  @override
  bool? readEnabled() {
    final file = _enabledFile;
    if (!file.existsSync()) return null;
    return file.readAsStringSync().trim() != '0';
  }

  @override
  void writeEnabled(bool enabled) {
    if (!dir.existsSync()) dir.createSync(recursive: true);
    _enabledFile.writeAsStringSync(enabled ? '1' : '0', flush: true);
  }
}
