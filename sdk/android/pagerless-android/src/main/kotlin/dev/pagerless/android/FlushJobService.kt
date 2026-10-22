package dev.pagerless.android

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

/**
 * Backup for the background flush: runs when there is a network, sends what is queued, and asks
 * to run again if something is still waiting. Platform JobScheduler; no WorkManager dependency.
 */
class FlushJobService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val client = Pagerless.client ?: return false
        Thread({
            var again = false
            try {
                client.flushBlocking(TIMEOUT_MS)
                again = client.isEnabled && client.hasQueued()
            } catch (_: Throwable) {
            } finally {
                try {
                    jobFinished(params, again)
                } catch (_: Throwable) {
                }
            }
        }, "pagerless-job").apply { isDaemon = true }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    internal companion object {
        private const val TIMEOUT_MS = 25_000L

        fun schedule(context: Context, jobId: Int) {
            try {
                val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
                val job = JobInfo.Builder(jobId, ComponentName(context, FlushJobService::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .build()
                js.schedule(job)
            } catch (_: Throwable) {
                // Not allowed or not available: the next start sends the queue instead.
            }
        }
    }
}
