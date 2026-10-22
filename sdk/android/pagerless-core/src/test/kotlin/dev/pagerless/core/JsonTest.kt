package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class JsonTest {
    @Test
    fun roundTripsNestedValues() {
        val v = linkedMapOf("a" to 1L, "b" to listOf(true, false, null), "c" to "x\"y\\z\n\t\u0001é😀", "d" to 1.5)
        val text = Json.encode(v)
        assertEquals("""{"a":1,"b":[true,false,null],"c":"x\"y\\z\n\t\u0001é😀","d":1.5}""", text)
        assertEquals(v, Json.decode(text))
    }

    @Test
    fun decodesWhitespaceEscapesAndNumbers() {
        val v = Json.decode(""" { "k" : [ 1 , -2.5e1 , "é\/" ] } """)
        assertEquals(mapOf("k" to listOf(1L, -25.0, "é/")), v)
    }

    @Test
    fun rejectsMalformedInput() {
        for (bad in listOf("{", "[1,]", "{\"a\" 1}", "nul", "\"abc", "1 2")) {
            assertTrue(bad, runCatching { Json.decode(bad) }.exceptionOrNull() is JsonException)
        }
    }

    @Test
    fun eventRoundTripLeavesOutEmptyOptionals() {
        val e = Event(id = "evt_0123456789abcdef01234567", type = "error", ts = 5, service = "s", env = "production",
            error = ErrorInfo("T", "m"), tags = mapOf("k" to "v"))
        assertEquals(
            """{"v":1,"id":"evt_0123456789abcdef01234567","type":"error","ts":5,"service":"s","env":"production","count":1,"error":{"type":"T","message":"m"},"tags":{"k":"v"}}""",
            e.toJson(),
        )
        assertEquals(e, Event.fromJson(e.toJson()))
    }
}
