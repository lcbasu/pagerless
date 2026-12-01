/// Scrubbing runs inside the app, before anything is queued or sent.
///
/// Rules are ordered: the most specific shapes (URL credentials, JWTs, known key formats) run
/// first so later, broader rules never see half a secret. Same rules and order as the JavaScript,
/// Go and Python SDKs.
library;

/// What to keep and what else to redact.
class ScrubOptions {
  const ScrubOptions({this.allow = const <Pattern>[], this.patterns = const <RegExp>[]});

  /// Matches equal to or containing a [String] rule, or matching a [RegExp] rule, are kept as-is.
  final List<Pattern> allow;

  /// Extra patterns to redact as `[redacted]`.
  final List<RegExp> patterns;
}

typedef _Replacer = String? Function(Match match);

class _Rule {
  const _Rule(this.re, this.replace);
  final RegExp re;

  /// Returns the replacement, or null to keep the match (e.g. failed Luhn check).
  final _Replacer replace;
}

final RegExp _knownKeys = RegExp(<String>[
  r'\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}',
  r'\bwhsec_[A-Za-z0-9+/=]{16,}',
  r'\bsk-ant-[A-Za-z0-9_-]{16,}',
  r'\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}',
  r'\bgh[pousr]_[A-Za-z0-9]{30,}',
  r'\bgithub_pat_[A-Za-z0-9_]{20,}',
  r'\bglpat-[A-Za-z0-9_-]{20,}',
  r'\bxox[abposr]-[A-Za-z0-9-]{10,}',
  r'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b',
  r'\bAIza[0-9A-Za-z_-]{35}',
  r'\bnpm_[A-Za-z0-9]{36}',
  r'\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}',
  r'\bhf_[A-Za-z0-9]{30,}',
  r'\bpl_(?:live|test)_[A-Za-z0-9]{8,}',
].join('|'));

/// Key names whose value is a secret: `password=…`, `"api_key": "…"`, `X-Auth-Token: …`.
const String _secretName = r'[A-Za-z0-9_.-]*?(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth|authorization|cookie|session[_-]?id|sessionid|sid|signature|sig|credentials?|otp)';

final RegExp _iin = RegExp(r'^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|35|6(?:011|5|4[4-9]))');

/// True when [digits] (only 0-9) passes the Luhn check.
bool luhnValid(String digits) {
  var sum = 0;
  var dbl = false;
  for (var i = digits.length - 1; i >= 0; i--) {
    var d = digits.codeUnitAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 == 0;
}

final List<_Rule> _rules = <_Rule>[
  // scheme://user:pass@host and scheme://token@host (DB URLs, git remotes, webhook URLs).
  _Rule(
    RegExp(r'(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*://)[^\s/@?#]+@', caseSensitive: false),
    (m) => '${m.group(1) ?? ''}[redacted]@',
  ),
  _Rule(RegExp(r'\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*'), (_) => '[jwt]'),
  _Rule(
    RegExp(r'\b(Bearer|Basic|Token|Bot|Digest)\s+[A-Za-z0-9._~+/=-]{8,}', caseSensitive: false),
    (m) => '${m.group(1) ?? ''} [redacted]',
  ),
  _Rule(_knownKeys, (_) => '[key]'),
  _Rule(
    RegExp(r'(?<![A-Za-z0-9_.-])(' + _secretName + r''')\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)''', caseSensitive: false),
    (m) {
      final value = m.group(3) ?? '';
      final q = value.startsWith('"') ? '"' : (value.startsWith("'") ? "'" : '');
      return '${m.group(1) ?? ''}${m.group(2) ?? ''}$q[redacted]$q';
    },
  ),
  _Rule(RegExp(r'(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b'), (_) => '[email]'),
  _Rule(
    RegExp(r'(?<![\w.])(?:\d[ -]?){12,18}\d(?![\w.])'),
    (m) {
      final digits = (m.group(0) ?? '').replaceAll(RegExp(r'[ -]'), '');
      final card = digits.length >= 13 && digits.length <= 19 && _iin.hasMatch(digits) && luhnValid(digits);
      return card ? '[card]' : null;
    },
  ),
  // Phones: an international "+" number, or a separated 3-3-4 number. Plain digit runs are left
  // alone so IDs, ports, timestamps and line numbers survive.
  _Rule(
    RegExp(r'(?<![\w+])(?:\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d){5,12}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?![\w])'),
    (_) => '[phone]',
  ),
];

bool _isAllowed(String match, List<Pattern> allow) {
  for (final rule in allow) {
    if (rule is String) {
      if (match == rule || match.contains(rule)) return true;
    } else if (rule is RegExp) {
      if (rule.hasMatch(match)) return true;
    }
  }
  return false;
}

String _apply(String input, _Rule rule, List<Pattern> allow) {
  return input.replaceAllMapped(rule.re, (m) {
    final match = m.group(0) ?? '';
    if (_isAllowed(match, allow)) return match;
    return rule.replace(m) ?? match;
  });
}

/// Redacts secrets and personal data from free text (messages, stacks, paths, tag values).
String scrubString(String input, [ScrubOptions options = const ScrubOptions()]) {
  if (input.isEmpty) return input;
  var out = input;
  for (final rule in _rules) {
    out = _apply(out, rule, options.allow);
  }
  for (final p in options.patterns) {
    out = _apply(out, _Rule(p, (_) => '[redacted]'), options.allow);
  }
  return out;
}

final RegExp _sensitiveKey =
    RegExp(r'pass|secret|token|api[_-]?key|auth|cookie|session|signature|credential|private|ssn|card', caseSensitive: false);

/// Tags: sensitive key names lose their value entirely; other values are scrubbed as text.
Map<String, String> scrubTags(Map<String, String> tags, [ScrubOptions options = const ScrubOptions()]) {
  final out = <String, String>{};
  tags.forEach((k, v) {
    out[k] = _sensitiveKey.hasMatch(k) && !_isAllowed(v, options.allow) ? '[redacted]' : scrubString(v, options);
  });
  return out;
}
