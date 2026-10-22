package dev.pagerless.core

import java.io.File

/** A process exit the system recorded (Android 11+: ApplicationExitInfo), reduced to plain data. */
data class ExitRecord(
    val pid: Int,
    val timestamp: Long,
    val kind: Kind,
    val description: String?,
    /** ANR trace text, when the system kept one. */
    val trace: String?,
) {
    enum class Kind { NATIVE_CRASH, ANR }
}

/**
 * Decides which recorded exits to report on start: only ones newer than the last start, and not
 * an ANR the in-process watchdog already reported for that process. Remembers both in [dir].
 */
class ExitReports(private val dir: File) {
    private val seenFile = File(dir, "exit_seen")
    private val anrPidsFile = File(dir, "anr_pids")

    /** Called by the ANR watchdog when it reports, so the system's record of it is not sent twice. */
    fun markAnrReported(pid: Int) {
        try {
            val pids = (readPids() + pid).takeLast(10)
            dir.mkdirs()
            writeAtomically(anrPidsFile, pids.joinToString(","))
        } catch (_: Exception) {
        }
    }

    /** The exits to report, oldest first; remembers [now] as seen. The first start reports nothing old. */
    fun take(records: List<ExitRecord>, now: Long): List<ExitRecord> {
        val lastSeen = try {
            seenFile.readText().trim().toLongOrNull()
        } catch (_: Exception) {
            null
        }
        try {
            dir.mkdirs()
            writeAtomically(seenFile, now.toString())
        } catch (_: Exception) {
        }
        if (lastSeen == null) return emptyList()
        return select(records, lastSeen, readPids().toSet())
    }

    private fun readPids(): List<Int> = try {
        if (anrPidsFile.exists()) anrPidsFile.readText().split(',').mapNotNull { it.trim().toIntOrNull() } else emptyList()
    } catch (_: Exception) {
        emptyList()
    }

    companion object {
        fun select(records: List<ExitRecord>, lastSeen: Long, anrPids: Set<Int>): List<ExitRecord> =
            records
                .filter { it.timestamp > lastSeen }
                .filter { !(it.kind == ExitRecord.Kind.ANR && it.pid in anrPids) }
                .sortedBy { it.timestamp }

        const val NATIVE_TYPE = "NativeCrash"

        /** Sends one exit through [client] with mechanism "native_exit". */
        fun report(client: Client, r: ExitRecord) {
            val (text, frames) = r.trace?.let { ExitTrace.mainThread(it) } ?: ("" to emptyList())
            val type = if (r.kind == ExitRecord.Kind.ANR) AnrWatchdog.TYPE else NATIVE_TYPE
            val message = when (r.kind) {
                ExitRecord.Kind.ANR -> "The app stopped responding and Android closed it." + (r.description?.let { " ($it)" } ?: "")
                ExitRecord.Kind.NATIVE_CRASH -> "The app crashed in native code." + (r.description?.let { " ($it)" } ?: "")
            }
            client.reportError(type, message, text, frames, "native_exit", r.timestamp)
        }
    }
}
