package dev.pagerless.core

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

object Sdk {
    const val NAME = "pagerless-android"
    const val VERSION = "0.1.0"
    const val TAG = "$NAME/$VERSION"
    const val ENDPOINT = "https://events.pagerless.dev/v1/events"
    const val SERVER_KEY_WARNING =
        "This is a server key. Apps on people's devices should use a client key (pl_pub_…): Settings → Ingest keys → New client key."
}

/** Settled settings for a [Client]. The Android layer fills the device facts. */
data class ClientConfig(
    val key: String,
    val service: String,
    val env: String = "production",
    val release: String? = null,
    val endpoint: String = Sdk.ENDPOINT,
    val sdk: String = Sdk.TAG,
    /** Device facts: os, os.version, device.model, app.version, app.build. */
    val deviceTags: Map<String, String> = emptyMap(),
    /** Your own tags for every event; they win over device facts. */
    val tags: Map<String, String> = emptyMap(),
    val scrub: ScrubOptions = ScrubOptions(),
    val flushDelayMs: Long = 2_000,
    val sendSdkHeader: Boolean = true,
    val debug: Boolean = false,
)

/** What the client needs from the outside world; tests pass fakes. */
class ClientDeps(
    val dir: File,
    val transport: Transport = UrlConnectionTransport(),
    val clock: () -> Long = { System.currentTimeMillis() },
    val random: Random = Random.Default,
    val scheduler: Scheduler = ThreadScheduler(),
    val log: (String) -> Unit = { System.err.println("Pagerless: $it") },
)

/**
 * Captures errors and events, queues them on disk and sends them in the background.
 * Every public method is safe from any thread, returns quickly and never throws.
 */
class Client(val config: ClientConfig, private val deps: ClientDeps) {
    private val clock = deps.clock
    private val scheduler = deps.scheduler
    private val crashDir = File(deps.dir, "crashes")
    private val optOutFile = File(deps.dir, "disabled")
    private val queue: EventQueue by lazy { EventQueue(File(deps.dir, "queue.json")) }

    private val enabled = AtomicBoolean(config.key.isNotBlank())
    private val keyRefused = AtomicBoolean(false)
    private val refusedWarned = AtomicBoolean(false)
    val breadcrumbs = Breadcrumbs(30)

    @Volatile
    var screen: String? = null
        private set

    // Worker-thread state.
    private var failures = 0
    private var retryAt = 0L
    private var pending: Cancelable? = null
    private var pendingAt = Long.MAX_VALUE

    init {
        if (config.key.startsWith("pl_live_") || config.key.startsWith("pl_test_")) deps.log(Sdk.SERVER_KEY_WARNING)
        if (config.key.isNotBlank()) {
            scheduler.execute {
                if (optOutFile.exists()) {
                    enabled.set(false)
                    wipe()
                } else {
                    ingestCrashFiles()
                    flushNow()
                }
            }
        }
    }

    val isEnabled: Boolean get() = enabled.get() && !keyRefused.get()

    /** Turns capturing on or off; off is remembered and deletes everything not yet sent. */
    fun setEnabled(on: Boolean) {
        if (config.key.isBlank()) return
        enabled.set(on)
        scheduler.execute {
            try {
                if (on) {
                    optOutFile.delete()
                } else {
                    deps.dir.mkdirs()
                    optOutFile.writeText("1")
                    wipe()
                }
            } catch (_: Exception) {
                debug("could not save the opt-out choice")
            }
        }
    }

    /** Reports a caught throwable. */
    @JvmOverloads
    fun capture(t: Throwable, tags: Map<String, String> = emptyMap(), handled: Boolean = true, mechanism: String = "capture") {
        if (!isEnabled) return
        try {
            val info = Stacks.describe(t)
            val crumbs = breadcrumbs.snapshot()
            val ts = clock()
            val route = screen
            scheduler.execute { enqueue(buildError(info, handled, mechanism, tags, crumbs, route, ts)) }
        } catch (_: Throwable) {
            debug("could not capture an error")
        }
    }

    /** Reports something worth knowing that is not an exception. `severity` is "tell" or "log". */
    @JvmOverloads
    fun event(title: String, severity: String = "tell", tags: Map<String, String> = emptyMap()) {
        if (!isEnabled) return
        val ts = clock()
        val route = screen
        scheduler.execute { enqueue(buildCustom(title, severity, tags, route, ts)) }
    }

    /** Reports a number (a timing, a count). */
    @JvmOverloads
    fun metric(name: String, value: Double, unit: String? = null, tags: Map<String, String> = emptyMap()) {
        if (!isEnabled) return
        val ts = clock()
        val route = screen
        scheduler.execute {
            val e = Event(
                id = newId(),
                type = "metric",
                ts = ts,
                service = config.service,
                env = config.env,
                release = config.release,
                route = route,
                metric = MetricInfo(name, value, unit),
                tags = mergeTags(tags, emptyMap(), route),
            )
            enqueue(e)
        }
    }

    /** Adds a breadcrumb ("screen", "http" or "note"). The message is scrubbed and cut to 200 chars. */
    fun breadcrumb(category: String, message: String) {
        try {
            breadcrumbs.add(Breadcrumb(clock(), category, truncate(Scrub.scrubString(message, config.scrub), Breadcrumbs.MAX_MESSAGE)))
        } catch (_: Throwable) {
        }
    }

    /** Records the screen the person is on: sent as `route` and tag `screen`, and as a breadcrumb. */
    fun setScreen(name: String) {
        if (name.isEmpty() || name == screen) return
        screen = name
        breadcrumb("screen", name)
    }

    /** An HTTP breadcrumb: method, path (no host, query or credentials), status and duration. */
    fun httpBreadcrumb(method: String, url: String, status: Int?, durationMs: Long) {
        breadcrumb("http", httpCrumb(method, url, status, durationMs))
    }

    /** Sends what is queued, soon, on the SDK's thread. */
    fun flush() {
        if (!isEnabled) return
        scheduler.execute { flushNow() }
    }

    /** Sends what is queued and waits up to [timeoutMs]. Never call it on the main thread. */
    fun flushBlocking(timeoutMs: Long): Boolean {
        if (!isEnabled) return true
        val done = CountDownLatch(1)
        scheduler.execute {
            try {
                flushNow()
            } finally {
                done.countDown()
            }
        }
        return try {
            done.await(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
    }

    /** True when events are waiting to be sent (worker thread or tests). */
    fun hasQueued(): Boolean = queue.size > 0

    // ---- Fatal paths: synchronous, on the thread that is going down. ----

    /**
     * Writes a fatal error to disk now, on the calling thread, so it is sent on the next start.
     * Used by the uncaught-exception handler; returns quickly and never throws.
     */
    fun writeFatal(t: Throwable, mechanism: String = "uncaught") {
        if (!isEnabled) return
        try {
            val e = buildError(Stacks.describe(t), false, mechanism, emptyMap(), breadcrumbs.snapshot(), screen, clock())
            writeCrashFile(e)
        } catch (_: Throwable) {
        }
    }

    /**
     * Reports an error the SDK found without a throwable: an ANR (main thread stack) or a process
     * exit the system recorded. Written to disk first, then sent.
     */
    @JvmOverloads
    fun reportError(
        type: String,
        message: String,
        stackText: String,
        frames: List<Frame>,
        mechanism: String,
        ts: Long = clock(),
        tags: Map<String, String> = emptyMap(),
    ) {
        if (!isEnabled) return
        try {
            val info = ThrowableInfo(type, message, frames, stackText, frames.filter { it.inApp })
            val e = buildError(info, false, mechanism, tags, breadcrumbs.snapshot(), screen, ts)
            writeCrashFile(e)
            scheduler.execute {
                ingestCrashFiles()
                scheduleFlush(0)
            }
        } catch (_: Throwable) {
        }
    }

    // ---- Building events (pure apart from ids). ----

    internal fun buildError(
        info: ThrowableInfo,
        handled: Boolean,
        mechanism: String,
        userTags: Map<String, String>,
        crumbs: List<Breadcrumb>,
        route: String?,
        ts: Long,
    ): Event {
        val opts = config.scrub
        val message = Scrub.scrubString(info.message, opts)
        val frames = Scrub.scrubString(info.stackText, opts)
        val sdkTags = mapOf("handled" to if (handled) "yes" else "no", "mechanism" to mechanism)
        val e = Event(
            id = newId(),
            type = "error",
            ts = ts,
            service = config.service,
            env = config.env,
            release = config.release,
            fingerprint = Fingerprint.forError(info.type, info.groupingFrames, message),
            route = route,
            error = ErrorInfo(info.type, message, Breadcrumbs.compose(frames, crumbs)),
            tags = mergeTags(userTags, sdkTags, route),
        )
        return fitToLimits(e)
    }

    internal fun buildCustom(title: String, severity: String, userTags: Map<String, String>, route: String?, ts: Long): Event {
        val clean = truncate(Scrub.scrubString(title, config.scrub), Limits.TITLE)
        val e = Event(
            id = newId(),
            type = "custom",
            ts = ts,
            service = config.service,
            env = config.env,
            release = config.release,
            fingerprint = Fingerprint.forCustom(clean),
            route = route,
            title = clean,
            severity = clampSeverity(severity),
            tags = mergeTags(userTags, emptyMap(), route),
        )
        return fitToLimits(e)
    }

    /** SDK facts, then the app's default tags, then the call's tags (the caller wins); scrubbed. */
    private fun mergeTags(user: Map<String, String>, sdkTags: Map<String, String>, route: String?): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        out["sdk"] = config.sdk
        out.putAll(config.deviceTags)
        out.putAll(sdkTags)
        if (!route.isNullOrEmpty()) out["screen"] = route
        out.putAll(config.tags)
        out.putAll(user)
        return Scrub.scrubTags(out, config.scrub)
    }

    private fun newId(): String {
        val sb = StringBuilder("evt_")
        repeat(24) { sb.append(HEX[deps.random.nextInt(16)]) }
        return sb.toString()
    }

    // ---- Worker thread. ----

    private fun enqueue(e: Event) {
        if (!isEnabled) return
        queue.add(e)
        scheduleFlush(config.flushDelayMs)
    }

    private fun scheduleFlush(delayMs: Long) {
        val now = clock()
        val at = maxOf(now + delayMs, retryAt)
        if (pending != null && pendingAt <= at) return
        pending?.cancel()
        pendingAt = at
        pending = scheduler.schedule(at - now) {
            pending = null
            pendingAt = Long.MAX_VALUE
            flushNow()
        }
    }

    private fun flushNow() {
        if (!isEnabled) return
        val now = clock()
        if (now < retryAt) {
            scheduleFlush(0)
            return
        }
        while (true) {
            val batch = queue.peek()
            if (batch.isEmpty()) return
            val dropped = queue.dropped
            val events = if (dropped > 0) {
                listOf(batch[0].withDropped(dropped)) + batch.drop(1)
            } else {
                batch
            }
            val body = Json.encode(mapOf("events" to events.map { it.toMap() })).toByteArray(Charsets.UTF_8)
            val result = try {
                deps.transport.post(config.endpoint, headers(), body)
            } catch (_: Throwable) {
                null
            }
            val ids = batch.map { it.id }
            when (val outcome = Backoff.classify(result, failures + 1, clock(), deps.random)) {
                Outcome.Sent -> {
                    failures = 0
                    queue.remove(ids)
                    if (dropped > 0) queue.resetDropped(dropped)
                    debug("sent ${batch.size} event(s)")
                }
                Outcome.KeyRefused -> {
                    keyRefused.set(true)
                    wipe()
                    if (refusedWarned.compareAndSet(false, true)) {
                        deps.log("The key was refused (HTTP ${result?.status}). Pagerless is off until the app restarts. Check the key in Settings → Ingest keys.")
                    }
                    return
                }
                Outcome.Drop -> {
                    failures = 0
                    queue.remove(ids)
                    queue.addDropped(batch.size)
                    debug("dropped ${batch.size} event(s): HTTP ${result?.status}")
                }
                is Outcome.Retry -> {
                    failures++
                    retryAt = clock() + outcome.delayMs
                    debug("send failed (${result?.status ?: "network"}), retrying in ${outcome.delayMs} ms")
                    scheduleFlush(0)
                    return
                }
            }
        }
    }

    private fun headers(): Map<String, String> {
        val h = LinkedHashMap<String, String>()
        h["content-type"] = "application/json"
        h["authorization"] = "Bearer ${config.key}"
        if (config.sendSdkHeader) h["x-pagerless-sdk"] = config.sdk
        return h
    }

    private fun writeCrashFile(e: Event) {
        crashDir.mkdirs()
        File(crashDir, "${e.id}.json").writeText(e.toJson(), Charsets.UTF_8)
    }

    /** Moves crash files from earlier runs (or this one) into the queue. */
    private fun ingestCrashFiles() {
        val files = crashDir.listFiles { f -> f.name.endsWith(".json") } ?: return
        for (f in files.sortedBy { it.name }) {
            try {
                Event.fromJson(f.readText(Charsets.UTF_8))?.let { queue.add(fitToLimits(it)) }
            } catch (_: Exception) {
            }
            f.delete()
        }
    }

    private fun wipe() {
        pending?.cancel()
        pending = null
        pendingAt = Long.MAX_VALUE
        try {
            queue.clear()
            crashDir.listFiles()?.forEach { it.delete() }
        } catch (_: Exception) {
        }
    }

    private fun debug(msg: String) {
        if (config.debug) deps.log(msg)
    }

    companion object {
        private val HEX = "0123456789abcdef".toCharArray()

        /** Device SDKs never send "wake": anyone can read a client key out of an app. */
        fun clampSeverity(s: String): String = if (s == "log") "log" else "tell"

        /** `GET /orders/42 500 123ms`: path only, no scheme, host, credentials, query or fragment. */
        fun httpCrumb(method: String, url: String, status: Int?, durationMs: Long): String {
            var path = url
            val scheme = path.indexOf("://")
            if (scheme >= 0) {
                val slash = path.indexOf('/', scheme + 3)
                path = if (slash >= 0) path.substring(slash) else "/"
            }
            val cut = path.indexOfFirst { it == '?' || it == '#' }
            if (cut >= 0) path = path.substring(0, cut)
            if (path.isEmpty()) path = "/"
            val code = status?.toString() ?: "failed"
            return "${method.uppercase()} $path $code ${durationMs}ms"
        }
    }
}

private fun Event.withDropped(n: Int): Event {
    if (tags.size >= Limits.TAGS && !tags.containsKey("dropped")) return this
    return copy(tags = LinkedHashMap(tags).apply { put("dropped", n.toString()) })
}
