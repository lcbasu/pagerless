package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class CrashAndAnrTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val sched = FakeScheduler()

    private fun client(t: Transport = MockTransport()) = Client(
        ClientConfig(key = "pl_pub_k", service = "s"),
        ClientDeps(dir = tmp.root, transport = t, clock = sched.clock, random = fixedRandom(), scheduler = sched, log = { }),
    ).also { sched.runDue() }

    @Test
    fun uncaughtHandlerWritesThenChains() {
        val c = client()
        var chained: Throwable? = null
        val h = UncaughtHandler(c) { _, e -> chained = e }
        val err = RuntimeException("boom")
        h.uncaughtException(Thread.currentThread(), err)
        assertSame(err, chained)
        assertEquals(1, File(tmp.root, "crashes").listFiles()!!.size) // written by the handler above
    }

    @Test
    fun uncaughtHandlerChainsEvenWhenWritingFails() {
        File(tmp.root, "crashes").writeText("a file where the dir should be")
        val c = client()
        var chained = false
        UncaughtHandler(c) { _, _ -> chained = true }.uncaughtException(Thread.currentThread(), RuntimeException())
        assertTrue(chained)
    }

    @Test
    fun installIsIdempotent() {
        val before = Thread.getDefaultUncaughtExceptionHandler()
        try {
            val c = client()
            val a = UncaughtHandler.install(c)
            val b = UncaughtHandler.install(c)
            assertSame(a, b)
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(before)
        }
    }

    private class Harness {
        var now = 0L
        val posted = ArrayList<Runnable>()
        val reports = ArrayList<Long>()
        val stack = arrayOf(StackTraceElement("com.shop.Db", "query", "Db.kt", 12), StackTraceElement("android.os.Looper", "loop", "Looper.java", 1))
        val dog = AnrWatchdog(
            poster = { posted.add(it) },
            clock = { now },
            mainStack = { stack },
            onAnr = { _, blocked -> reports.add(blocked) },
        )

        fun runMain() {
            posted.toList().forEach { it.run() }
            posted.clear()
        }
    }

    @Test
    fun responsiveMainThreadNeverReports() {
        val h = Harness()
        repeat(100) {
            h.dog.check()
            h.now += 500
            h.runMain()
        }
        assertTrue(h.reports.isEmpty())
    }

    @Test
    fun aStallIsReportedOnceAndAgainOnlyAfterRecovery() {
        val h = Harness()
        h.dog.check() // posts a tick
        repeat(9) { h.now += 500; assertFalse(h.dog.check()) } // 4.5 s blocked
        h.now += 500
        assertTrue(h.dog.check()) // 5 s
        repeat(20) { h.now += 500; assertFalse(h.dog.check()) } // still stuck: no second report
        assertEquals(listOf(5_000L), h.reports)
        h.runMain() // recovers
        h.dog.check() // new tick
        h.now += 5_000
        assertTrue(h.dog.check())
        assertEquals(2, h.reports.size)
    }

    @Test
    fun pausedWhileDebugging() {
        var paused = true
        var reported = 0
        var now = 0L
        val dog = AnrWatchdog({ }, { now }, { emptyArray() }, { _, _ -> reported++ }, paused = { paused })
        dog.check(); now = 10_000
        assertFalse(dog.check())
        paused = false
        assertTrue(dog.check())
        assertEquals(1, reported)
    }

    @Test
    fun anrBecomesAnUnhandledErrorWrittenToDiskAndSent() {
        val t = MockTransport()
        val c = client(t)
        val stack = arrayOf(StackTraceElement("com.shop.Db", "query", "Db.kt", 12), StackTraceElement("android.os.Looper", "loop", "Looper.java", 1))
        reportAnr(c, stack, 5_000)
        assertEquals(1, File(tmp.root, "crashes").listFiles()!!.size) // written before returning
        sched.runDue()
        @Suppress("UNCHECKED_CAST")
        val e = t.events(0).single()
        @Suppress("UNCHECKED_CAST")
        val err = e["error"] as Map<String, Any?>
        assertEquals("ApplicationNotResponding", err["type"])
        assertTrue((err["stack"] as String).startsWith("\tat com.shop.Db.query(Db.kt:12)"))
        @Suppress("UNCHECKED_CAST")
        val tags = e["tags"] as Map<String, String>
        assertEquals("anr", tags["mechanism"])
        assertEquals("no", tags["handled"])
        assertEquals(Fingerprint.forError("ApplicationNotResponding", listOf(Frame("com.shop.Db", "query", "Db.kt", 12)), ""), e["fingerprint"])
        assertEquals(0, File(tmp.root, "crashes").listFiles()!!.size) // the dir exists
    }
}
