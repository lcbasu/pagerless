package dev.pagerless.core

/**
 * Reads the main thread out of an ANR trace that Android kept for a process that is gone
 * (ApplicationExitInfo.traceInputStream for REASON_ANR). The text looks like:
 *
 * ```
 * "main" prio=5 tid=1 Native
 *   | group="main" sCount=1 ...
 *   at com.shop.Db.query(Db.kt:12)
 *   - waiting to lock <0x0a1b> (a java.lang.Object) held by thread 18
 *   at android.os.Looper.loop(Looper.java:288)
 *
 * "Signal Catcher" daemon prio=10 ...
 * ```
 */
object ExitTrace {
    private val FRAME = Regex("""^\s*at\s+([\w$.<>-]+)\.([\w$<>-]+)\((?:([^:()]+)(?::(\d+))?)?[^)]*\)""")

    /** The main thread's frames as stack text and parsed frames; empty when the block is missing. */
    fun mainThread(trace: String): Pair<String, List<Frame>> {
        val lines = trace.lineSequence().toList()
        val start = lines.indexOfFirst { it.startsWith("\"main\"") }
        if (start < 0) return "" to emptyList()
        val frames = ArrayList<Frame>()
        val text = StringBuilder()
        for (i in start + 1 until lines.size) {
            val line = lines[i]
            if (line.isBlank()) break
            val m = FRAME.find(line) ?: continue
            val file = m.groupValues[3].ifEmpty { null }
            val lineNo = m.groupValues[4].toIntOrNull() ?: -1
            val f = Frame(m.groupValues[1], m.groupValues[2], file, lineNo)
            frames.add(f)
            if (frames.size <= 64) text.append("\tat ").append(f.render()).append('\n')
        }
        return text.toString().trimEnd('\n') to frames
    }
}
