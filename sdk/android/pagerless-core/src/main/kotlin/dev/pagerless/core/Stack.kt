package dev.pagerless.core

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** A throwable reduced to plain data, so it can be built on one thread and scrubbed on another. */
data class ThrowableInfo(
    val type: String,
    val message: String,
    /** Frames of the throwable itself. */
    val frames: List<Frame>,
    /** The stack text: frames, then each cause ("Caused by: …") with the frames it adds. */
    val stackText: String,
    /** In-app frames for grouping: the throwable's own, else those of the first cause that has some. */
    val groupingFrames: List<Frame>,
)

object Stacks {
    private const val MAX_FRAMES = 64
    private const val MAX_CAUSES = 8

    fun describe(t: Throwable): ThrowableInfo {
        val frames = t.stackTrace.take(MAX_FRAMES).map(Frame::of)
        val sb = StringBuilder()
        appendFrames(sb, t.stackTrace, null)
        var cause = t.cause
        var enclosing = t.stackTrace
        var depth = 0
        val seen = HashSet<Throwable>().apply { add(t) }
        var grouping = frames.filter { it.inApp }
        while (cause != null && depth < MAX_CAUSES && seen.add(cause)) {
            sb.append("Caused by: ").append(cause.javaClass.name)
            cause.message?.let { sb.append(": ").append(it) }
            sb.append('\n')
            appendFrames(sb, cause.stackTrace, enclosing)
            if (grouping.isEmpty()) grouping = cause.stackTrace.take(MAX_FRAMES).map(Frame::of).filter { it.inApp }
            enclosing = cause.stackTrace
            cause = cause.cause
            depth++
        }
        return ThrowableInfo(
            type = t.javaClass.name,
            message = t.message ?: "",
            frames = frames,
            stackText = sb.toString().trimEnd('\n'),
            groupingFrames = grouping,
        )
    }

    /** Stack text of a thread (ANR: the main thread), frames only. */
    fun describeFrames(trace: Array<StackTraceElement>): String {
        val sb = StringBuilder()
        appendFrames(sb, trace, null)
        return sb.toString().trimEnd('\n')
    }

    private fun appendFrames(sb: StringBuilder, trace: Array<StackTraceElement>, enclosing: Array<StackTraceElement>?) {
        // Like Java's printStackTrace: frames shared with the enclosing trace are summarized.
        var m = trace.size - 1
        if (enclosing != null) {
            var n = enclosing.size - 1
            while (m >= 0 && n >= 0 && trace[m] == enclosing[n]) {
                m--
                n--
            }
        }
        val shown = minOf(m + 1, MAX_FRAMES)
        for (i in 0 until shown) sb.append("\tat ").append(Frame.of(trace[i]).render()).append('\n')
        val hidden = trace.size - shown
        if (hidden > 0) sb.append("\t... ").append(hidden).append(" more\n")
    }
}

/** One breadcrumb: something that happened shortly before an error. */
data class Breadcrumb(val ts: Long, val category: String, val message: String)

/**
 * The last [capacity] breadcrumbs (screens, requests, notes). Thread-safe; adding never blocks
 * for long and never throws.
 */
class Breadcrumbs(private val capacity: Int = 30) {
    private val buf = ArrayDeque<Breadcrumb>()

    @Synchronized
    fun add(crumb: Breadcrumb) {
        if (capacity <= 0) return
        while (buf.size >= capacity) buf.removeFirst()
        buf.addLast(crumb)
    }

    @Synchronized
    fun snapshot(): List<Breadcrumb> = buf.toList()

    @Synchronized
    fun clear() = buf.clear()

    companion object {
        const val MAX_MESSAGE = 200
        const val HEADER = "\n\nBreadcrumbs (oldest first):\n"

        /** `HH:mm:ss.SSS  [category] message`, UTC. */
        fun line(c: Breadcrumb): String {
            val f = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
            f.timeZone = TimeZone.getTimeZone("UTC")
            return "${f.format(Date(c.ts))}  [${c.category}] ${c.message}"
        }

        /**
         * Frames text + breadcrumbs, within [max] chars. Breadcrumbs go first (oldest first), then
         * frames are cut.
         */
        fun compose(frames: String, crumbs: List<Breadcrumb>, max: Int = Limits.STACK): String {
            val lines = crumbs.map(::line).toMutableList()
            fun build(f: String): String = if (lines.isEmpty()) f else f + HEADER + lines.joinToString("\n")
            var out = build(frames)
            while (out.length > max && lines.isNotEmpty()) {
                lines.removeAt(0)
                out = build(frames)
            }
            if (out.length > max) out = truncate(frames, max)
            return out
        }
    }
}
