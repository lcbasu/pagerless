package dev.pagerless.core

import java.io.IOException
import kotlin.random.Random

/** A clock and a scheduler that only move when the test says so. */
class FakeScheduler(var now: Long = 1_792_670_400_000L) : Scheduler {
    private class Job(val at: Long, val seq: Long, val task: () -> Unit) {
        var cancelled = false
    }

    private val jobs = ArrayList<Job>()
    private var seq = 0L
    val clock: () -> Long = { now }

    override fun execute(task: () -> Unit) {
        jobs.add(Job(now, seq++, task))
    }

    override fun schedule(delayMs: Long, task: () -> Unit): Cancelable {
        val j = Job(now + maxOf(0, delayMs), seq++, task)
        jobs.add(j)
        return Cancelable { j.cancelled = true }
    }

    /** Runs everything due now (including work that due work adds). */
    fun runDue() {
        while (true) {
            val next = jobs.filter { !it.cancelled && it.at <= now }.minWithOrNull(compareBy<Job>({ it.at }, { it.seq })) ?: break
            jobs.remove(next)
            next.task()
        }
        jobs.removeAll { it.cancelled }
    }

    /** Moves time forward by [ms], running jobs as their time comes. */
    fun advance(ms: Long) {
        val end = now + ms
        runDue()
        while (true) {
            val next = jobs.filter { !it.cancelled && it.at <= end }.minByOrNull { it.at } ?: break
            now = maxOf(now, next.at)
            runDue()
        }
        now = end
        runDue()
    }

    fun pendingDelays(): List<Long> = jobs.filter { !it.cancelled }.map { it.at - now }.sorted()
}

/** Records requests and answers from a script of responses. */
class MockTransport(vararg script: Any) : Transport {
    val requests = ArrayList<Triple<String, Map<String, String>, String>>()
    private val responses = ArrayDeque<Any>(script.toList())
    var fallback: Any = HttpResult(202)

    override fun post(url: String, headers: Map<String, String>, body: ByteArray): HttpResult {
        requests.add(Triple(url, headers, String(body, Charsets.UTF_8)))
        val r = if (responses.isEmpty()) fallback else responses.removeFirst()
        if (r is IOException) throw r
        return r as HttpResult
    }

    /** The events of request [i], parsed. */
    @Suppress("UNCHECKED_CAST")
    fun events(i: Int): List<Map<String, Any?>> = (Json.decode(requests[i].third) as Map<String, Any?>)["events"] as List<Map<String, Any?>>
}

/** Random that is the same every run. */
fun fixedRandom(): Random = Random(42)
