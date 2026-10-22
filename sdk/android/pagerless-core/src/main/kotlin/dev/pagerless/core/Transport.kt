package dev.pagerless.core

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.random.Random

/** The HTTP status and the `Retry-After` header of a response. */
data class HttpResult(val status: Int, val retryAfter: String? = null)

/** Sends one request. Throws [IOException] on a network error. Called off the main thread. */
fun interface Transport {
    @Throws(IOException::class)
    fun post(url: String, headers: Map<String, String>, body: ByteArray): HttpResult
}

/** [Transport] over the platform's [HttpURLConnection]; no dependency. */
class UrlConnectionTransport(
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 15_000,
) : Transport {
    override fun post(url: String, headers: Map<String, String>, body: ByteArray): HttpResult {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.setFixedLengthStreamingMode(body.size)
            for ((k, v) in headers) conn.setRequestProperty(k, v)
            conn.outputStream.use { it.write(body) }
            val status = conn.responseCode
            // Drain so the connection can be reused; the body itself is not needed.
            try {
                (if (status >= 400) conn.errorStream else conn.inputStream)?.use { s ->
                    val buf = ByteArray(1024)
                    while (s.read(buf) >= 0) Unit
                }
            } catch (_: IOException) {
            }
            return HttpResult(status, conn.getHeaderField("Retry-After"))
        } finally {
            conn.disconnect()
        }
    }
}

/** What to do with a batch after a send. */
sealed class Outcome {
    /** Sent: drop from the queue. */
    object Sent : Outcome()

    /** The key was refused (401/403): turn off for this launch and clear the queue. */
    object KeyRefused : Outcome()

    /** Refused for good (other 4xx): drop the batch and count it as dropped. */
    object Drop : Outcome()

    /** Keep the batch and try again after [delayMs]. */
    data class Retry(val delayMs: Long) : Outcome()
}

object Backoff {
    const val BASE_MS = 1_000L
    const val CAP_MS = 300_000L
    const val MIN_MS = 500L

    /** Full-jitter exponential backoff: max(500 ms, rand × min(5 min, 1 s × 2^(failures−1))). */
    fun delayMs(failures: Int, random: Random): Long {
        val exp = (failures - 1).coerceIn(0, 30)
        val ceiling = minOf(CAP_MS, BASE_MS shl exp)
        return maxOf(MIN_MS, (random.nextDouble() * ceiling).toLong())
    }

    /** `Retry-After` as seconds or an HTTP date, in ms from [nowMs], capped at 5 min; null if unusable. */
    fun parseRetryAfter(value: String?, nowMs: Long): Long? {
        val v = value?.trim().orEmpty()
        if (v.isEmpty()) return null
        v.toLongOrNull()?.let { return (it * 1000).coerceIn(0, CAP_MS) }
        v.toDoubleOrNull()?.let { return (it * 1000).toLong().coerceIn(0, CAP_MS) }
        val fmt = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("GMT")
        val date = fmt.parse(v, ParsePosition(0)) ?: return null
        return (date.time - nowMs).coerceIn(0, CAP_MS)
    }

    /** Maps a response (or a network error, [result] null) to what happens next. */
    fun classify(result: HttpResult?, failures: Int, nowMs: Long, random: Random): Outcome {
        if (result == null) return Outcome.Retry(delayMs(failures, random))
        val s = result.status
        return when {
            s in 200..299 -> Outcome.Sent
            s == 401 || s == 403 -> Outcome.KeyRefused
            s == 429 || s == 503 -> Outcome.Retry(parseRetryAfter(result.retryAfter, nowMs) ?: delayMs(failures, random))
            s == 408 || s >= 500 -> Outcome.Retry(delayMs(failures, random))
            else -> Outcome.Drop
        }
    }
}
