package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class BackoffTest {
    private val now = 1_792_670_400_000L // 2026-10-22T12:00:00Z

    @Test
    fun fullJitterStaysInBounds() {
        val r = Random(1)
        repeat(200) {
            val f = 1 + it % 20
            val d = Backoff.delayMs(f, r)
            assertTrue(d >= 500)
            assertTrue(d <= minOf(300_000L, 1000L shl (f - 1)))
        }
    }

    @Test
    fun retryAfterSecondsDatesAndCap() {
        assertEquals(30_000L, Backoff.parseRetryAfter("30", now))
        assertEquals(300_000L, Backoff.parseRetryAfter("9999", now))
        assertEquals(120_000L, Backoff.parseRetryAfter("Thu, 22 Oct 2026 12:02:00 GMT", now))
        assertEquals(0L, Backoff.parseRetryAfter("Wed, 21 Oct 2026 00:00:00 GMT", now))
        assertNull(Backoff.parseRetryAfter("soon", now))
        assertNull(Backoff.parseRetryAfter(null, now))
    }

    @Test
    fun classifiesResponses() {
        val r = Random(1)
        assertEquals(Outcome.Sent, Backoff.classify(HttpResult(202), 1, now, r))
        assertEquals(Outcome.KeyRefused, Backoff.classify(HttpResult(401), 1, now, r))
        assertEquals(Outcome.KeyRefused, Backoff.classify(HttpResult(403), 1, now, r))
        assertEquals(Outcome.Retry(7_000), Backoff.classify(HttpResult(429, "7"), 1, now, r))
        assertEquals(Outcome.Retry(7_000), Backoff.classify(HttpResult(503, "7"), 1, now, r))
        assertTrue(Backoff.classify(HttpResult(500), 1, now, r) is Outcome.Retry)
        assertTrue(Backoff.classify(HttpResult(408), 1, now, r) is Outcome.Retry)
        assertTrue(Backoff.classify(null, 1, now, r) is Outcome.Retry)
        assertEquals(Outcome.Drop, Backoff.classify(HttpResult(400), 1, now, r))
        assertEquals(Outcome.Drop, Backoff.classify(HttpResult(413), 1, now, r))
    }
}
