import 'dart:convert';

import 'package:pagerless/src/sha256.dart';
import 'package:test/test.dart';

void main() {
  // FIPS 180-4 / NIST vectors.
  final vectors = <String, String>{
    '': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'abc': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq':
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  };
  vectors.forEach((input, digest) {
    test('sha256("$input")', () => expect(sha256Hex(utf8.encode(input)), digest));
  });

  test('one million a', () {
    expect(
      sha256Hex(List<int>.filled(1000000, 0x61)),
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  test('padding edges (55, 56, 64 bytes) give 32 bytes', () {
    for (final n in <int>[55, 56, 63, 64, 65]) {
      expect(sha256(List<int>.filled(n, 0x78)), hasLength(32));
    }
    expect(
      sha256Hex(List<int>.filled(64, 0x78)),
      isNot(sha256Hex(List<int>.filled(63, 0x78))),
    );
  });
}
