package dev.pagerless.android

import android.app.Application
import android.content.Context
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import dev.pagerless.core.AnrWatchdog
import dev.pagerless.core.Client
import dev.pagerless.core.ClientConfig
import dev.pagerless.core.ClientDeps
import dev.pagerless.core.ExitReports
import dev.pagerless.core.MainThreadPoster
import dev.pagerless.core.Sdk
import dev.pagerless.core.ThreadScheduler
import dev.pagerless.core.UncaughtHandler
import dev.pagerless.core.reportAnr
import java.io.File

/**
 * Pagerless for Android. Call [start] once, in `Application.onCreate`:
 *
 * ```kotlin
 * Pagerless.start(this, "pl_pub_...")
 * ```
 *
 * Every method is safe to call from any thread, before or after [start], and never throws.
 */
object Pagerless {
    private const val TAG = "Pagerless"

    @Volatile
    internal var client: Client? = null
        private set

    private var watchdog: AnrWatchdog? = null

    /**
     * Starts reporting crashes, ANRs and the errors you capture. The second call does nothing.
     * An empty [key] leaves Pagerless off.
     */
    @JvmStatic
    @JvmOverloads
    fun start(context: Context, key: String, options: Options = Options()) {
        synchronized(this) {
            if (client != null) return
            try {
                startLocked(context.applicationContext ?: context, key.trim(), options)
            } catch (t: Throwable) {
                Log.w(TAG, "Pagerless could not start: ${t.javaClass.simpleName}")
            }
        }
    }

    private fun startLocked(app: Context, key: String, options: Options) {
        if (key.isEmpty()) {
            Log.i(TAG, "No key: Pagerless is off.")
            return
        }
        val facts = AndroidFacts.read(app)
        val dir = File(app.noBackupFilesDir, "pagerless")
        val scheduler = ThreadScheduler()
        val config = ClientConfig(
            key = key,
            service = options.service ?: facts.packageName,
            env = options.env ?: if (facts.debuggable) "development" else "production",
            release = options.release ?: facts.release,
            endpoint = options.endpoint,
            sdk = Sdk.TAG,
            deviceTags = facts.deviceTags(),
            tags = options.tags,
            scrub = options.scrub,
            debug = options.debug,
        )
        val c = Client(
            config,
            ClientDeps(dir = dir, scheduler = scheduler, log = { Log.w(TAG, it) }),
        )
        client = c
        val exits = ExitReports(dir)

        if (options.captureUncaught) UncaughtHandler.install(c)

        if (app is Application) {
            app.registerActivityLifecycleCallbacks(
                ActivityTracker(c, options.trackActivities) {
                    c.flush()
                    scheduler.execute { if (c.isEnabled && c.hasQueued()) FlushJobService.schedule(app, options.jobId) }
                },
            )
        }

        if (options.detectAnr) {
            val main = Handler(Looper.getMainLooper())
            val dog = AnrWatchdog(
                poster = MainThreadPoster { main.post(it) },
                clock = { System.currentTimeMillis() },
                mainStack = { Looper.getMainLooper().thread.stackTrace },
                onAnr = { stack, blockedMs ->
                    exits.markAnrReported(Process.myPid())
                    reportAnr(c, stack, blockedMs)
                },
                timeoutMs = options.anrTimeoutMs,
                paused = { Debug.isDebuggerConnected() || Debug.waitingForDebugger() },
            )
            watchdog = dog
            dog.start()
        }

        if (options.reportExitReasons && android.os.Build.VERSION.SDK_INT >= 30) {
            scheduler.execute {
                for (r in exits.take(ExitInfoReader.read(app), System.currentTimeMillis())) ExitReports.report(c, r)
            }
        }
    }

    /** Reports a caught exception. */
    @JvmStatic
    @JvmOverloads
    fun capture(error: Throwable, tags: Map<String, String> = emptyMap()) {
        client?.capture(error, tags)
    }

    /** Reports something worth knowing that is not an exception. [severity]: "tell" (default) or "log". */
    @JvmStatic
    @JvmOverloads
    fun event(title: String, severity: String = "tell", tags: Map<String, String> = emptyMap()) {
        client?.event(title, severity, tags)
    }

    /** Reports a number, such as a timing in ms. */
    @JvmStatic
    @JvmOverloads
    fun metric(name: String, value: Double, unit: String? = null, tags: Map<String, String> = emptyMap()) {
        client?.metric(name, value, unit, tags)
    }

    /** Leaves a note that shows under the next error (scrubbed, cut to 200 characters). */
    @JvmStatic
    fun breadcrumb(message: String) {
        client?.breadcrumb("note", message)
    }

    /** An HTTP breadcrumb for clients other than OkHttp. Only the path of [url] is kept. */
    @JvmStatic
    fun httpBreadcrumb(method: String, url: String, status: Int?, durationMs: Long) {
        client?.httpBreadcrumb(method, url, status, durationMs)
    }

    /** The screen the person is on (Compose screens, fragments). Activities are tracked for you. */
    @JvmStatic
    fun setScreen(name: String) {
        client?.setScreen(name)
    }

    /**
     * Turns Pagerless off or back on. Off is remembered across launches, and deletes everything not
     * yet sent. Call it after [start].
     */
    @JvmStatic
    fun setEnabled(enabled: Boolean) {
        client?.setEnabled(enabled)
    }

    @JvmStatic
    fun isEnabled(): Boolean = client?.isEnabled ?: false

    /** Tests only: forget the started client. */
    internal fun resetForTests() {
        synchronized(this) {
            watchdog?.stop()
            watchdog = null
            client = null
        }
    }

    /** Sends what is queued now, in the background. */
    @JvmStatic
    fun flush() {
        client?.flush()
    }
}
