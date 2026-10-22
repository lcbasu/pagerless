package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ExitReportsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun rec(pid: Int, ts: Long, kind: ExitRecord.Kind) = ExitRecord(pid, ts, kind, null, null)

    @Test
    fun firstStartReportsNothingThenOnlyNewExits() {
        val r = ExitReports(tmp.root)
        val old = rec(1, 100, ExitRecord.Kind.NATIVE_CRASH)
        assertEquals(emptyList<ExitRecord>(), r.take(listOf(old), now = 1_000))
        val fresh = rec(2, 1_500, ExitRecord.Kind.NATIVE_CRASH)
        assertEquals(listOf(fresh), r.take(listOf(fresh, old), now = 2_000))
        assertEquals(emptyList<ExitRecord>(), r.take(listOf(fresh, old), now = 3_000))
    }

    @Test
    fun skipsAnrsTheWatchdogAlreadyReported() {
        val r = ExitReports(tmp.root)
        r.take(emptyList(), now = 0)
        r.markAnrReported(7)
        val seen = rec(7, 10, ExitRecord.Kind.ANR)
        val missed = rec(8, 20, ExitRecord.Kind.ANR)
        val native = rec(7, 30, ExitRecord.Kind.NATIVE_CRASH)
        assertEquals(listOf(missed, native), ExitReports(tmp.root).take(listOf(native, seen, missed), now = 40))
    }

    @Test
    fun reportsThroughTheClient() {
        val sched = FakeScheduler()
        val t = MockTransport()
        val c = Client(ClientConfig(key = "pl_pub_k", service = "s"), ClientDeps(tmp.root, t, sched.clock, fixedRandom(), sched, { }))
        sched.runDue()
        ExitReports.report(c, ExitRecord(9, 1234, ExitRecord.Kind.NATIVE_CRASH, "signal 11 (SIGSEGV)", null))
        sched.runDue()
        val e = t.events(0).single()
        assertEquals(1234L, e["ts"])
        @Suppress("UNCHECKED_CAST")
        assertEquals("native_exit", (e["tags"] as Map<String, String>)["mechanism"])
        @Suppress("UNCHECKED_CAST")
        assertEquals("NativeCrash", (e["error"] as Map<String, Any?>)["type"])
    }
}
