package dev.pagerless.core

import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit

/** Something that can be called off. */
fun interface Cancelable {
    fun cancel()
}

/**
 * Runs the SDK's work on one background thread, in order. Tests inject a fake that runs tasks
 * when they advance a fake clock.
 */
interface Scheduler {
    fun execute(task: () -> Unit)

    fun schedule(delayMs: Long, task: () -> Unit): Cancelable
}

/** The default [Scheduler]: one daemon thread named "pagerless". */
class ThreadScheduler : Scheduler {
    private val exec: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor(
        ThreadFactory { r ->
            Thread(r, "pagerless").apply {
                isDaemon = true
                priority = Thread.MIN_PRIORITY
            }
        },
    )

    override fun execute(task: () -> Unit) {
        try {
            exec.execute(safe(task))
        } catch (_: Exception) {
            // Shut down: nothing more to do.
        }
    }

    override fun schedule(delayMs: Long, task: () -> Unit): Cancelable = try {
        val f = exec.schedule(safe(task), maxOf(0, delayMs), TimeUnit.MILLISECONDS)
        Cancelable { f.cancel(false) }
    } catch (_: Exception) {
        Cancelable { }
    }

    private fun safe(task: () -> Unit) = Runnable {
        try {
            task()
        } catch (_: Throwable) {
            // Never let SDK work take the app down.
        }
    }
}
