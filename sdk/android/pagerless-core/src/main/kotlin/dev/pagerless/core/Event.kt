package dev.pagerless.core

/** The error part of an event. */
data class ErrorInfo(val type: String, val message: String, val stack: String? = null)

/** A metric value (event type "metric"). */
data class MetricInfo(val name: String, val value: Double, val unit: String? = null)

/**
 * One event as it goes on the wire (`POST /v1/events`, body `{"events":[...]}`).
 * Empty optionals are left out of the JSON.
 */
data class Event(
    val id: String,
    val type: String,
    val ts: Long,
    val service: String,
    val env: String,
    val release: String? = null,
    val fingerprint: String? = null,
    val route: String? = null,
    val count: Int = 1,
    val error: ErrorInfo? = null,
    val metric: MetricInfo? = null,
    val tags: Map<String, String> = emptyMap(),
    val title: String? = null,
    val severity: String? = null,
) {
    fun toMap(): Map<String, Any?> {
        val m = LinkedHashMap<String, Any?>()
        m["v"] = 1
        m["id"] = id
        m["type"] = type
        m["ts"] = ts
        m["service"] = service
        m["env"] = env
        if (!release.isNullOrEmpty()) m["release"] = release
        if (!fingerprint.isNullOrEmpty()) m["fingerprint"] = fingerprint
        if (!route.isNullOrEmpty()) m["route"] = route
        m["count"] = count
        error?.let { e ->
            val em = LinkedHashMap<String, Any?>()
            em["type"] = e.type
            em["message"] = e.message
            if (!e.stack.isNullOrEmpty()) em["stack"] = e.stack
            m["error"] = em
        }
        metric?.let { mt ->
            val mm = LinkedHashMap<String, Any?>()
            mm["name"] = mt.name
            mm["value"] = mt.value
            if (!mt.unit.isNullOrEmpty()) mm["unit"] = mt.unit
            m["metric"] = mm
        }
        if (tags.isNotEmpty()) m["tags"] = tags
        if (!title.isNullOrEmpty()) m["title"] = title
        if (!severity.isNullOrEmpty()) m["severity"] = severity
        return m
    }

    fun toJson(): String = Json.encode(toMap())

    companion object {
        /** Reads an event written by [toJson]; null when the text is not a usable event. */
        fun fromJson(text: String): Event? = try {
            fromMap(Json.decode(text))
        } catch (_: JsonException) {
            null
        }

        @Suppress("UNCHECKED_CAST")
        internal fun fromMap(raw: Any?): Event? {
            val m = raw as? Map<String, Any?> ?: return null
            val id = m["id"] as? String ?: return null
            val type = m["type"] as? String ?: return null
            val ts = (m["ts"] as? Number)?.toLong() ?: return null
            val service = m["service"] as? String ?: return null
            val env = m["env"] as? String ?: return null
            val err = (m["error"] as? Map<String, Any?>)?.let {
                ErrorInfo(it["type"] as? String ?: "Error", it["message"] as? String ?: "", it["stack"] as? String)
            }
            val metric = (m["metric"] as? Map<String, Any?>)?.let {
                val name = it["name"] as? String
                val value = (it["value"] as? Number)?.toDouble()
                if (name != null && value != null) MetricInfo(name, value, it["unit"] as? String) else null
            }
            val tags = (m["tags"] as? Map<String, Any?>)
                ?.mapNotNull { (k, v) -> (v as? String)?.let { k to it } }
                ?.toMap(LinkedHashMap()) ?: emptyMap()
            return Event(
                id = id,
                type = type,
                ts = ts,
                service = service,
                env = env,
                release = m["release"] as? String,
                fingerprint = m["fingerprint"] as? String,
                route = m["route"] as? String,
                count = (m["count"] as? Number)?.toInt() ?: 1,
                error = err,
                metric = metric,
                tags = tags,
                title = m["title"] as? String,
                severity = m["severity"] as? String,
            )
        }
    }
}

/** Wire limits from the ingest contract. The SDK truncates to fit; it never fails on them. */
object Limits {
    const val ID = 64
    const val SERVICE = 100
    const val ENV = 40
    const val RELEASE = 100
    const val ROUTE = 300
    const val ERROR_TYPE = 200
    const val ERROR_MESSAGE = 2000
    const val STACK = 16000
    const val TAGS = 50
    const val TAG_KEY = 64
    const val TAG_VALUE = 256
    const val TITLE = 200
    const val METRIC_NAME = 100
    const val METRIC_UNIT = 20
    const val BATCH_EVENTS = 500
    const val BATCH_BYTES = 512 * 1024
}

/** Cuts [s] to at most [max] UTF-16 units without splitting a surrogate pair. */
fun truncate(s: String, max: Int): String {
    if (s.length <= max) return s
    var end = max
    if (end > 0 && Character.isHighSurrogate(s[end - 1])) end--
    return s.substring(0, end)
}

/** Returns [e] with every field cut to the wire limits. */
fun fitToLimits(e: Event): Event {
    val tags = LinkedHashMap<String, String>()
    for ((k, v) in e.tags) {
        if (tags.size >= Limits.TAGS) break
        val key = truncate(k, Limits.TAG_KEY)
        if (key.isEmpty()) continue
        tags[key] = truncate(v, Limits.TAG_VALUE)
    }
    return e.copy(
        id = truncate(e.id, Limits.ID),
        service = truncate(e.service.ifEmpty { "app" }, Limits.SERVICE),
        env = truncate(e.env.ifEmpty { "production" }, Limits.ENV),
        release = e.release?.let { truncate(it, Limits.RELEASE) },
        route = e.route?.let { truncate(it, Limits.ROUTE) },
        count = if (e.count < 1) 1 else e.count,
        error = e.error?.let {
            ErrorInfo(
                truncate(it.type.ifEmpty { "Error" }, Limits.ERROR_TYPE),
                truncate(it.message, Limits.ERROR_MESSAGE),
                it.stack?.let { s -> truncate(s, Limits.STACK) },
            )
        },
        metric = e.metric?.let { MetricInfo(truncate(it.name, Limits.METRIC_NAME), it.value, it.unit?.let { u -> truncate(u, Limits.METRIC_UNIT) }) },
        tags = tags,
        title = e.title?.let { truncate(it, Limits.TITLE) },
    )
}
