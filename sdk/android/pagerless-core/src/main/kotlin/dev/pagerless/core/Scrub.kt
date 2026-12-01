package dev.pagerless.core

import java.util.regex.Matcher
import java.util.regex.Pattern

/**
 * What to keep and what else to redact.
 *
 * @property allow matches equal to or containing one of these strings are kept as they are.
 * @property allowPatterns matches that one of these finds are kept as they are.
 * @property patterns extra patterns to redact (replaced by `[redacted]`).
 */
data class ScrubOptions(
    val allow: List<String> = emptyList(),
    val allowPatterns: List<Regex> = emptyList(),
    val patterns: List<Regex> = emptyList(),
)

/**
 * Scrubbing runs inside the app, before anything is queued, written to disk or sent.
 * Rules are ordered: the most specific shapes (URL credentials, JWTs, known key formats) run first so
 * later, broader rules never see half a secret.
 */
object Scrub {
    private class Rule(val re: Pattern, val replace: (match: String, groups: List<String?>) -> String?)

    private val KNOWN_KEYS = listOf(
        """\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}""",
        """\bwhsec_[A-Za-z0-9+/=]{16,}""",
        """\bsk-ant-[A-Za-z0-9_-]{16,}""",
        """\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}""",
        """\bgh[pousr]_[A-Za-z0-9]{30,}""",
        """\bgithub_pat_[A-Za-z0-9_]{20,}""",
        """\bglpat-[A-Za-z0-9_-]{20,}""",
        """\bxox[abposr]-[A-Za-z0-9-]{10,}""",
        """\b(?:AKIA|ASIA)[0-9A-Z]{16}\b""",
        """\bAIza[0-9A-Za-z_-]{35}""",
        """\bnpm_[A-Za-z0-9]{36}""",
        """\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}""",
        """\bhf_[A-Za-z0-9]{30,}""",
        """\bpl_(?:live|test)_[A-Za-z0-9]{8,}""",
    ).joinToString("|")

    /** Key names whose value is a secret: `password=…`, `"api_key": "…"`, `X-Auth-Token: …`. */
    private const val SECRET_NAME =
        "[A-Za-z0-9_.-]*?(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth|authorization|cookie|session[_-]?id|sessionid|sid|signature|sig|credentials?|otp)"

    private val IIN = Regex("^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|35|6(?:011|5|4[4-9]))")

    private val SENSITIVE_KEY = Regex("pass|secret|token|api[_-]?key|auth|cookie|session|signature|credential|private|ssn|card", RegexOption.IGNORE_CASE)

    private val RULES: List<Rule> = listOf(
        // scheme://user:pass@host and scheme://token@host (DB URLs, git remotes, webhook URLs).
        Rule(Pattern.compile("""(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*://)[^\s/@?#]+@""", Pattern.CASE_INSENSITIVE)) { _, g -> "${g[0] ?: ""}[redacted]@" },
        Rule(Pattern.compile("""\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*""")) { _, _ -> "[jwt]" },
        Rule(Pattern.compile("""\b(Bearer|Basic|Token|Bot|Digest)\s+[A-Za-z0-9._~+/=-]{8,}""", Pattern.CASE_INSENSITIVE)) { _, g ->
            "${g[0] ?: ""} [redacted]"
        },
        Rule(Pattern.compile(KNOWN_KEYS)) { _, _ -> "[key]" },
        Rule(
            Pattern.compile("""(?<![A-Za-z0-9_.-])($SECRET_NAME)\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)""", Pattern.CASE_INSENSITIVE),
        ) { _, g ->
            val value = g[2] ?: ""
            val q = when {
                value.startsWith("\"") -> "\""
                value.startsWith("'") -> "'"
                else -> ""
            }
            "${g[0] ?: ""}${g[1] ?: ""}$q[redacted]$q"
        },
        Rule(Pattern.compile("""(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b""")) { _, _ -> "[email]" },
        Rule(Pattern.compile("""(?<![\w.])(?:\d[ -]?){12,18}\d(?![\w.])""")) { m, _ ->
            val digits = m.replace(" ", "").replace("-", "")
            if (digits.length in 13..19 && IIN.containsMatchIn(digits) && luhnValid(digits)) "[card]" else null
        },
        // Phones: an international "+" number, or a separated 3-3-4 number. Plain digit runs are left
        // alone so IDs, ports, timestamps and line numbers survive.
        Rule(
            Pattern.compile("""(?<![\w+])(?:\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d){5,12}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?![\w])"""),
        ) { _, _ -> "[phone]" },
    )

    /** True when [digits] (only 0-9) passes the Luhn check. */
    fun luhnValid(digits: String): Boolean {
        var sum = 0
        var double = false
        for (i in digits.length - 1 downTo 0) {
            var d = digits[i] - '0'
            if (d < 0 || d > 9) return false
            if (double) {
                d *= 2
                if (d > 9) d -= 9
            }
            sum += d
            double = !double
        }
        return sum % 10 == 0
    }

    private fun isAllowed(match: String, options: ScrubOptions): Boolean {
        for (rule in options.allow) if (match == rule || match.contains(rule)) return true
        for (rule in options.allowPatterns) if (rule.containsMatchIn(match)) return true
        return false
    }

    private fun applyRule(input: String, rule: Rule, options: ScrubOptions): String {
        val m: Matcher = rule.re.matcher(input)
        if (!m.find()) return input
        val out = StringBuilder(input.length)
        var last = 0
        do {
            val match = m.group()
            out.append(input, last, m.start())
            val replacement = if (isAllowed(match, options)) {
                match
            } else {
                val groups = (1..m.groupCount()).map { m.group(it) }
                rule.replace(match, groups) ?: match
            }
            out.append(replacement)
            last = m.end()
        } while (m.find())
        out.append(input, last, input.length)
        return out.toString()
    }

    /** Redacts secrets and personal data from free text (messages, stacks, URLs, tag values). */
    fun scrubString(input: String, options: ScrubOptions = ScrubOptions()): String {
        if (input.isEmpty()) return input
        var out = input
        for (rule in RULES) out = applyRule(out, rule, options)
        for (p in options.patterns) {
            out = applyRule(out, Rule(p.toPattern()) { _, _ -> "[redacted]" }, options)
        }
        return out
    }

    /** Tags: sensitive key names lose their value entirely; other values are scrubbed as text. */
    fun scrubTags(tags: Map<String, String>, options: ScrubOptions = ScrubOptions()): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in tags) {
            out[k] = if (SENSITIVE_KEY.containsMatchIn(k) && !isAllowed(v, options)) "[redacted]" else scrubString(v, options)
        }
        return out
    }
}
