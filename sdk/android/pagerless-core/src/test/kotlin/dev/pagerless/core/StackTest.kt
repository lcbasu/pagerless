package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StackTest {
    private fun el(c: String, m: String, f: String, l: Int) = StackTraceElement(c, m, f, l)

    @Test
    fun describesAThrowableWithCauses() {
        val root = IllegalArgumentException("bad id 42")
        root.stackTrace = arrayOf(el("com.shop.Db", "load", "Db.kt", 9), el("java.lang.Thread", "run", "Thread.java", 1))
        val top = IllegalStateException("load failed", root)
        top.stackTrace = arrayOf(el("android.os.Handler", "dispatch", "Handler.java", 3), el("java.lang.Thread", "run", "Thread.java", 1))
        val info = Stacks.describe(top)
        assertEquals("java.lang.IllegalStateException", info.type)
        assertEquals("load failed", info.message)
        assertEquals(
            "\tat android.os.Handler.dispatch(Handler.java:3)\n\tat java.lang.Thread.run(Thread.java:1)\n" +
                "Caused by: java.lang.IllegalArgumentException: bad id 42\n\tat com.shop.Db.load(Db.kt:9)\n\t... 1 more",
            info.stackText,
        )
        // No in-app frame on the outer throwable: grouping uses the cause's.
        assertEquals(listOf(Frame("com.shop.Db", "load", "Db.kt", 9)), info.groupingFrames)
    }

    @Test
    fun survivesCauseCycles() {
        val a = RuntimeException("a")
        val b = RuntimeException("b", a)
        a.initCause(b)
        assertTrue(Stacks.describe(a).stackText.contains("Caused by: java.lang.RuntimeException: b"))
    }

    @Test
    fun breadcrumbRingKeepsTheLast30() {
        val b = Breadcrumbs(30)
        repeat(35) { b.add(Breadcrumb(it.toLong(), "note", "n$it")) }
        val s = b.snapshot()
        assertEquals(30, s.size)
        assertEquals("n5", s.first().message)
        assertEquals("n34", s.last().message)
    }

    @Test
    fun breadcrumbLinesAreUtc() {
        assertEquals("03:08:11.250  [screen] Checkout", Breadcrumbs.line(Breadcrumb(1_792_638_491_250L, "screen", "Checkout")))
    }

    @Test
    fun composeTrimsBreadcrumbsFirstThenFrames() {
        val crumbs = (0 until 3).map { Breadcrumb(0, "note", "c$it") }
        val full = Breadcrumbs.compose("frames", crumbs)
        assertEquals("frames\n\nBreadcrumbs (oldest first):\n00:00:00.000  [note] c0\n00:00:00.000  [note] c1\n00:00:00.000  [note] c2", full)
        val oneLess = Breadcrumbs.compose("frames", crumbs, full.length - 1)
        assertTrue(oneLess.endsWith("c2"))
        assertTrue(!oneLess.contains("c0"))
        assertEquals("fram", Breadcrumbs.compose("frames", crumbs, 4))
    }
}
