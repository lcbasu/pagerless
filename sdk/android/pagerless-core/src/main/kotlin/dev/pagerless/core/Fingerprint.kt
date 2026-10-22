package dev.pagerless.core

import java.security.MessageDigest

/** One stack frame, reduced to what grouping and display need. */
data class Frame(val className: String, val method: String, val file: String?, val line: Int) {
    /** `com.shop.Cart.add`, with lambda and anonymous-class counters removed. */
    val function: String get() = normalizeFunction("$className.$method")

    val inApp: Boolean get() = isInApp(className)

    fun render(): String {
        val where = when {
            file == null -> "Unknown Source"
            line >= 0 -> "$file:$line"
            else -> file
        }
        return "$className.$method($where)"
    }

    companion object {
        fun of(e: StackTraceElement) = Frame(e.className, e.methodName, e.fileName, e.lineNumber)
    }
}

/** Platform and SDK packages; everything else is the app's own code. */
private val NOT_IN_APP = listOf(
    "java.", "javax.", "kotlin.", "kotlinx.", "android.", "androidx.", "com.android.", "dalvik.",
    "libcore.", "sun.", "jdk.", "com.google.android.", "dev.pagerless.",
)

fun isInApp(className: String): Boolean = NOT_IN_APP.none { className.startsWith(it) }

// Kotlin and javac number lambdas and anonymous classes by declaration order (`$1`, `lambda$3`,
// `$lambda-2`); adding one elsewhere in the file must not regroup a crash.
private val COUNTERS = Regex("""\$\d+|(lambda)[$-]\d+""")

fun normalizeFunction(fn: String): String = fn.replace(COUNTERS) { m -> m.groups[1]?.value ?: "" }

/** Fingerprints: the same algorithm as the other Pagerless SDKs, so one problem groups as one. */
object Fingerprint {
    private const val FRAMES = 5

    /**
     * hex(sha256("error\0" + type + "\0" + "" + "\0" + per in-app frame: fn + "\0" + basename(file) + "\0"))[0:32].
     * The route is left out on devices: one crash on two screens is one problem. With no usable
     * in-app frame, the normalized message stands in for the frames.
     */
    fun forError(type: String, frames: List<Frame>, message: String): String {
        val sb = StringBuilder()
        sb.append("error").append('\u0000').append(type).append('\u0000').append("").append('\u0000')
        val used = frames.filter { it.inApp && it.method.isNotEmpty() }.take(FRAMES)
        if (used.isEmpty()) {
            sb.append("msg").append('\u0000').append(normalizeMessage(message)).append('\u0000')
        } else {
            for (f in used) sb.append(f.function).append('\u0000').append(basename(f.file)).append('\u0000')
        }
        return sha256Hex(sb.toString()).substring(0, 32)
    }

    fun forCustom(title: String): String = sha256Hex("custom\u0000$title\u0000").substring(0, 32)

    private fun basename(file: String?): String {
        if (file == null) return ""
        val i = maxOf(file.lastIndexOf('/'), file.lastIndexOf('\\'))
        return if (i >= 0) file.substring(i + 1) else file
    }

    internal fun sha256Hex(s: String): String {
        val d = MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
        val out = StringBuilder(d.size * 2)
        for (b in d) {
            val v = b.toInt() and 0xff
            out.append(HEX[v ushr 4]).append(HEX[v and 0xf])
        }
        return out.toString()
    }

    private val HEX = "0123456789abcdef".toCharArray()
}

private val UUID_RE = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
private val HEX0X_RE = Regex("""\b0x[0-9a-f]+\b""", RegexOption.IGNORE_CASE)
private val LONGHEX_RE = Regex("""\b[0-9a-f]{12,}\b""", RegexOption.IGNORE_CASE)
private val QUOTED_RE = Regex("\"[^\"]{0,200}\"|'[^']{0,200}'|`[^`]{0,200}`")
private val NUMBER_RE = Regex("""\d+(?:\.\d+)?""")

/** Takes per-occurrence values (ids, numbers, quoted text) out of a message so repeats group. */
fun normalizeMessage(message: String): String {
    val s = message
        .replace(UUID_RE, "<uuid>")
        .replace(HEX0X_RE, "<hex>")
        .replace(LONGHEX_RE, "<hex>")
        .replace(QUOTED_RE, "<str>")
        .replace(NUMBER_RE, "<n>")
    return if (s.length > 200) s.substring(0, 200) else s
}
