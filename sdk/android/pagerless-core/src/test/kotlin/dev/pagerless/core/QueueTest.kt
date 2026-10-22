package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class QueueTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun ev(i: Int, pad: Int = 0) = Event(id = "evt_%024d".format(i), type = "custom", ts = i.toLong(), service = "s", env = "production", title = "t$i" + "x".repeat(pad))

    @Test
    fun persistsAcrossInstances() {
        val f = File(tmp.root, "q/queue.json")
        EventQueue(f).apply { add(ev(1)); add(ev(2)) }
        val again = EventQueue(f)
        assertEquals(listOf("t1", "t2"), again.peek().map { it.title })
        again.remove(listOf(ev(1).id))
        assertEquals(listOf("t2"), EventQueue(f).peek().map { it.title })
    }

    @Test
    fun dropsTheOldestPastTheEventCap() {
        val q = EventQueue(File(tmp.root, "queue.json"), maxEvents = 200)
        repeat(205) { q.add(ev(it)) }
        assertEquals(200, q.size)
        assertEquals(5, q.dropped)
        assertEquals("t5", q.peek(1).single().title)
    }

    @Test
    fun dropsTheOldestPastTheByteCap() {
        val q = EventQueue(File(tmp.root, "queue.json"), maxBytes = 2_000)
        repeat(10) { q.add(ev(it, pad = 300)) }
        assertTrue(q.totalBytes <= 2_000)
        assertTrue(q.dropped > 0)
        assertEquals(10, q.size + q.dropped)
        assertEquals("t9", q.peek().last().title?.take(2))
    }

    @Test
    fun droppedCounterPersistsAndResets() {
        val f = File(tmp.root, "queue.json")
        val q = EventQueue(f, maxEvents = 1)
        q.add(ev(1)); q.add(ev(2))
        assertEquals(1, EventQueue(f, maxEvents = 1).dropped)
        q.resetDropped(1)
        assertEquals(0, EventQueue(f, maxEvents = 1).dropped)
    }

    @Test
    fun peekRespectsCountAndBodySize() {
        val q = EventQueue(File(tmp.root, "queue.json"))
        repeat(10) { q.add(ev(it, pad = 100)) }
        assertEquals(3, q.peek(maxCount = 3).size)
        val one = ev(0, pad = 100).toJson().length
        assertEquals(2, q.peek(maxBodyBytes = EventQueue.BODY_OVERHEAD + 2 * (one + 1)).size)
    }

    @Test
    fun ignoresACorruptFileAndClears() {
        val f = File(tmp.root, "queue.json")
        f.writeText("{not json")
        val q = EventQueue(f)
        assertEquals(0, q.size)
        q.add(ev(1))
        assertTrue(f.exists())
        q.clear()
        assertFalse(f.exists())
        assertEquals(0, EventQueue(f).size)
    }
}
