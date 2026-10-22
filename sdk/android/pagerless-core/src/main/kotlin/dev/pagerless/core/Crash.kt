package dev.pagerless.core

/**
 * Reports uncaught exceptions: writes the event to disk synchronously (it is sent on the next
 * start), then hands the crash to the handler that was installed before, so the app still crashes
 * the way it would have. Never swallows a crash.
 */
class UncaughtHandler(
    private val client: Client,
    private val previous: Thread.UncaughtExceptionHandler?,
) : Thread.UncaughtExceptionHandler {
    @Volatile
    private var handling = false

    override fun uncaughtException(thread: Thread, error: Throwable) {
        if (!handling) {
            handling = true
            try {
                client.writeFatal(error, "uncaught")
            } catch (_: Throwable) {
            } finally {
                handling = false
            }
        }
        if (previous != null) {
            previous.uncaughtException(thread, error)
        } else {
            System.err.print("Exception in thread \"${thread.name}\" ")
            error.printStackTrace()
        }
    }

    companion object {
        /** Installs the handler in front of the current default one. Installing twice is a no-op. */
        fun install(client: Client): UncaughtHandler {
            val current = Thread.getDefaultUncaughtExceptionHandler()
            if (current is UncaughtHandler) return current
            val h = UncaughtHandler(client, current)
            Thread.setDefaultUncaughtExceptionHandler(h)
            return h
        }
    }
}
