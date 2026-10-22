package dev.pagerless.android

import android.annotation.TargetApi
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import dev.pagerless.core.ExitRecord

/** Android 11+: the system's record of how earlier runs of this app ended. */
@TargetApi(30)
internal object ExitInfoReader {
    private const val MAX_TRACE_BYTES = 256 * 1024

    fun read(context: Context): List<ExitRecord> {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return emptyList()
        val infos = try {
            am.getHistoricalProcessExitReasons(context.packageName, 0, 10)
        } catch (_: Throwable) {
            return emptyList()
        }
        return infos.mapNotNull(::toRecord)
    }

    private fun toRecord(info: ApplicationExitInfo): ExitRecord? {
        val kind = when (info.reason) {
            ApplicationExitInfo.REASON_CRASH_NATIVE -> ExitRecord.Kind.NATIVE_CRASH
            ApplicationExitInfo.REASON_ANR -> ExitRecord.Kind.ANR
            // REASON_CRASH (Kotlin/Java) is reported by the in-process handler already.
            else -> return null
        }
        // Native crash traces are binary tombstones; only ANR traces are text.
        val trace = if (kind == ExitRecord.Kind.ANR) readTrace(info) else null
        return ExitRecord(info.pid, info.timestamp, kind, info.description, trace)
    }

    private fun readTrace(info: ApplicationExitInfo): String? = try {
        info.traceInputStream?.use { s ->
            val buf = ByteArray(MAX_TRACE_BYTES)
            var n = 0
            while (n < buf.size) {
                val r = s.read(buf, n, buf.size - n)
                if (r < 0) break
                n += r
            }
            String(buf, 0, n, Charsets.UTF_8)
        }
    } catch (_: Throwable) {
        null
    }
}
