package dev.pagerless.core

/** Posts work to the app's main thread (Android: a Handler on the main Looper). */
fun interface MainThreadPoster {
    fun post(task: Runnable)
}

/**
 * Notices when the main thread stops answering ("Application Not Responding").
 *
 * Every [checkEveryMs] the watchdog posts a tick to the main thread. If the tick has not run
 * [timeoutMs] after it was posted, the main thread's stack is taken and reported once; the next
 * report needs the main thread to recover first. [check] holds all the logic so tests drive it with
 * a fake clock and a fake poster; [start] runs it on a daemon thread.
 */
class AnrWatchdog(
    private val poster: MainThreadPoster,
    private val clock: () -> Long,
    private val mainStack: () -> Array<StackTraceElement>,
    private val onAnr: (stack: Array<StackTraceElement>, blockedMs: Long) -> Unit,
    private val timeoutMs: Long = 5_000,
    private val checkEveryMs: Long = 500,
    /** True while a debugger is attached or the check should otherwise pause. */
    private val paused: () -> Boolean = { false },
) {
    @Volatile
    private var answered = true
    private var postedAt = 0L
    private var reported = false

    @Volatile
    private var thread: Thread? = null

    /** One step. Returns true when this step reported an ANR. */
    @Synchronized
    fun check(): Boolean {
        val now = clock()
        if (answered) {
            answered = false
            reported = false
            postedAt = now
            poster.post(Runnable { answered = true })
            return false
        }
        if (reported || paused()) return false
        val blocked = now - postedAt
        if (blocked < timeoutMs) return false
        reported = true
        try {
            onAnr(mainStack(), blocked)
        } catch (_: Throwable) {
        }
        return true
    }

    @Synchronized
    fun start() {
        if (thread != null) return
        val t = Thread({
            try {
                while (!Thread.currentThread().isInterrupted) {
                    check()
                    Thread.sleep(checkEveryMs)
                }
            } catch (_: InterruptedException) {
            } catch (_: Throwable) {
            }
        }, "pagerless-anr")
        t.isDaemon = true
        thread = t
        t.start()
    }

    @Synchronized
    fun stop() {
        thread?.interrupt()
        thread = null
    }

    companion object {
        const val TYPE = "ApplicationNotResponding"

        fun message(blockedMs: Long): String =
            "The app's main thread was blocked for ${blockedMs / 1000} seconds; Android shows people an \"isn't responding\" dialog."
    }
}

/** Sends an ANR seen by [AnrWatchdog] through [client] (type ApplicationNotResponding, mechanism anr). */
fun reportAnr(client: Client, stack: Array<StackTraceElement>, blockedMs: Long) {
    client.reportError(
        type = AnrWatchdog.TYPE,
        message = AnrWatchdog.message(blockedMs),
        stackText = Stacks.describeFrames(stack),
        frames = stack.map(Frame::of),
        mechanism = "anr",
    )
}
