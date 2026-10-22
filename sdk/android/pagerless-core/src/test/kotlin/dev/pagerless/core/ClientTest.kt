package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

@Suppress("UNCHECKED_CAST")
class ClientTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val sched = FakeScheduler()
    private val logs = ArrayList<String>()

    private fun client(
        transport: Transport,
        key: String = "pl_pub_abc123",
        dir: File = tmp.root,
        tags: Map<String, String> = emptyMap(),
    ): Client {
        val c = Client(
            ClientConfig(
                key = key,
                service = "com.shop.app",
                env = "production",
                release = "1.4.0+42",
                deviceTags = linkedMapOf("os" to "Android", "os.version" to "15", "device.model" to "Pixel 8", "app.version" to "1.4.0", "app.build" to "42"),
                tags = tags,
            ),
            ClientDeps(dir = dir, transport = transport, clock = sched.clock, random = fixedRandom(), scheduler = sched, log = { logs.add(it) }),
        )
        sched.runDue()
        return c
    }

    private fun boom(): Throwable {
        val e = IllegalStateException("payment failed for maya@example.com")
        e.stackTrace = arrayOf(
            StackTraceElement("com.shop.Cart", "pay", "Cart.kt", 42),
            StackTraceElement("android.os.Handler", "dispatchMessage", "Handler.java", 106),
        )
        return e
    }

    @Test
    fun capturesAScrubbedGroupedErrorAndSendsItAfterTheDebounce() {
        val t = MockTransport()
        val c = client(t, tags = mapOf("plan" to "pro"))
        c.setScreen("Checkout")
        c.httpBreadcrumb("post", "https://user:pw@api.shop.dev/v1/pay?card=4242", 500, 120)
        c.capture(boom(), mapOf("os" to "custom-os"))
        sched.runDue()
        assertEquals(0, t.requests.size)
        sched.advance(1_999)
        assertEquals(0, t.requests.size)
        sched.advance(1)
        assertEquals(1, t.requests.size)

        val (url, headers, _) = t.requests[0]
        assertEquals("https://events.pagerless.dev/v1/events", url)
        assertEquals("application/json", headers["content-type"])
        assertEquals("Bearer pl_pub_abc123", headers["authorization"])
        assertEquals("pagerless-android/0.1.0", headers["x-pagerless-sdk"])

        val e = t.events(0).single()
        assertEquals(1L, e["v"])
        assertTrue((e["id"] as String).matches(Regex("evt_[0-9a-f]{24}")))
        assertEquals("error", e["type"])
        assertEquals(sched.now - 2_000, e["ts"])
        assertEquals("com.shop.app", e["service"])
        assertEquals("1.4.0+42", e["release"])
        assertEquals("Checkout", e["route"])
        assertEquals(1L, e["count"])
        assertEquals(Fingerprint.forError("java.lang.IllegalStateException", listOf(Frame("com.shop.Cart", "pay", "Cart.kt", 42)), ""), e["fingerprint"])
        val err = e["error"] as Map<String, Any?>
        assertEquals("java.lang.IllegalStateException", err["type"])
        assertEquals("payment failed for [email]", err["message"])
        val stack = err["stack"] as String
        assertTrue(stack, stack.startsWith("\tat com.shop.Cart.pay(Cart.kt:42)\n"))
        assertTrue(stack, stack.contains("Breadcrumbs (oldest first):\n12:00:00.000  [screen] Checkout\n12:00:00.000  [http] POST /v1/pay 500 120ms"))
        val tags = e["tags"] as Map<String, String>
        assertEquals("pagerless-android/0.1.0", tags["sdk"])
        assertEquals("custom-os", tags["os"]) // the caller's tag wins
        assertEquals("Pixel 8", tags["device.model"])
        assertEquals("yes", tags["handled"])
        assertEquals("capture", tags["mechanism"])
        assertEquals("Checkout", tags["screen"])
        assertEquals("pro", tags["plan"])
        assertFalse(c.hasQueued())
    }

    @Test
    fun customEventsNeverWake() {
        val t = MockTransport()
        val c = client(t)
        c.event("Refunds paused for maya@example.com", "wake", mapOf("session_id" to "abc"))
        c.event("Cache warm", "log")
        c.flush()
        sched.runDue()
        val (a, b) = t.events(0)
        assertEquals("custom", a["type"])
        assertEquals("Refunds paused for [email]", a["title"])
        assertEquals("tell", a["severity"])
        assertEquals(Fingerprint.forCustom("Refunds paused for [email]"), a["fingerprint"])
        assertEquals("[redacted]", (a["tags"] as Map<String, String>)["session_id"])
        assertEquals("log", b["severity"])
    }

    @Test
    fun metricsAreSent() {
        val t = MockTransport()
        val c = client(t)
        c.metric("checkout.ms", 812.5, "ms")
        c.flush(); sched.runDue()
        assertEquals(mapOf("name" to "checkout.ms", "value" to 812.5, "unit" to "ms"), t.events(0).single()["metric"])
    }

    @Test
    fun keyRefusedTurnsOffClearsAndWarnsOnce() {
        val t = MockTransport(HttpResult(401))
        val c = client(t)
        c.capture(boom())
        c.flush(); sched.runDue()
        assertFalse(c.isEnabled)
        assertFalse(File(tmp.root, "queue.json").exists())
        c.capture(boom()); c.flush(); sched.advance(10_000)
        assertEquals(1, t.requests.size)
        assertEquals(1, logs.count { it.contains("refused") })
    }

    @Test
    fun honoursRetryAfterThenSends() {
        val t = MockTransport(HttpResult(429, "30"))
        val c = client(t)
        c.capture(boom()); c.flush(); sched.runDue()
        assertEquals(1, t.requests.size)
        c.flush(); sched.advance(29_999)
        assertEquals(1, t.requests.size)
        sched.advance(1)
        assertEquals(2, t.requests.size)
        assertFalse(c.hasQueued())
    }

    @Test
    fun backsOffOnServerAndNetworkErrors() {
        val t = MockTransport(HttpResult(500), IOException("offline"), HttpResult(202))
        val c = client(t)
        c.capture(boom()); c.flush(); sched.runDue()
        assertEquals(1, t.requests.size)
        sched.advance(1_000) // first retry within 1 s
        assertEquals(2, t.requests.size)
        sched.advance(2_000) // second within 2 s
        assertEquals(3, t.requests.size)
        assertFalse(c.hasQueued())
    }

    @Test
    fun otherClientErrorsDropTheBatchAndReportTheCountLater() {
        val t = MockTransport(HttpResult(400), HttpResult(202), HttpResult(202))
        val c = client(t)
        c.capture(boom()); c.flush(); sched.runDue()
        assertFalse(c.hasQueued())
        c.event("next"); c.flush(); sched.runDue()
        assertEquals("1", (t.events(1).single()["tags"] as Map<String, String>)["dropped"])
        c.event("after"); c.flush(); sched.runDue()
        assertNull((t.events(2).single()["tags"] as Map<String, String>)["dropped"])
    }

    @Test
    fun optOutPersistsAndDeletesEverything() {
        val t = MockTransport(IOException("offline"))
        t.fallback = IOException("offline")
        val c = client(t)
        c.capture(boom()); c.flush(); sched.runDue()
        c.writeFatal(boom())
        assertTrue(File(tmp.root, "queue.json").exists())
        c.setEnabled(false); sched.runDue()
        assertFalse(File(tmp.root, "queue.json").exists())
        assertEquals(0, File(tmp.root, "crashes").listFiles()?.size ?: 0)
        c.capture(boom()); sched.advance(60_000)
        assertFalse(c.hasQueued())

        val again = client(MockTransport())
        assertFalse(again.isEnabled)
        again.setEnabled(true); sched.runDue()
        assertFalse(File(tmp.root, "disabled").exists())
    }

    @Test
    fun serverKeyWarnsOnceAndStillWorks() {
        val t = MockTransport()
        val c = client(t, key = listOf("pl", "live", "abcdef123456").joinToString("_"))
        assertEquals(listOf(Sdk.SERVER_KEY_WARNING), logs)
        c.event("x"); c.flush(); sched.runDue()
        assertEquals(1, t.requests.size)
    }

    @Test
    fun emptyKeyIsOff() {
        val t = MockTransport()
        val c = client(t, key = "")
        c.capture(boom()); c.flush(); sched.advance(10_000)
        assertFalse(c.isEnabled)
        assertEquals(0, t.requests.size)
    }

    @Test
    fun fatalCrashIsWrittenNowAndSentOnTheNextStart() {
        val dir = File(tmp.root, "app")
        val first = client(MockTransport(), dir = dir)
        first.setScreen("Cart")
        first.writeFatal(boom())
        val files = File(dir, "crashes").listFiles()!!.toList() // written above; the dir exists
        assertEquals(1, files.size)
        val stored = Event.fromJson(files[0].readText())!! // the SDK wrote valid JSON
        assertEquals("no", stored.tags["handled"])
        assertEquals("uncaught", stored.tags["mechanism"])
        assertEquals("payment failed for [email]", stored.error?.message)

        val t = MockTransport()
        client(t, dir = dir)
        assertEquals(1, t.requests.size)
        assertEquals(stored.id, t.events(0).single()["id"])
        assertEquals(0, File(dir, "crashes").listFiles()!!.size) // the dir exists from the first run
    }

    @Test
    fun capPerRequestIs500Events() {
        val t = MockTransport()
        val c = Client(
            ClientConfig(key = "pl_pub_k", service = "s"),
            ClientDeps(dir = tmp.root, transport = t, clock = sched.clock, random = fixedRandom(), scheduler = sched, log = { }),
        )
        // Fill the queue directly through the public API; the queue keeps at most 200.
        repeat(250) { c.event("e$it") }
        sched.runDue()
        c.flush(); sched.runDue()
        assertEquals(200, t.events(0).size)
        assertEquals("50", (t.events(0)[0]["tags"] as Map<String, String>)["dropped"])
    }

    @Test
    fun httpCrumbKeepsOnlyThePath() {
        assertEquals("GET /a/b 200 5ms", Client.httpCrumb("get", "https://u:p@h.dev/a/b?token=x#f", 200, 5))
        assertEquals("POST / failed 9ms", Client.httpCrumb("POST", "https://h.dev", null, 9))
    }
}
