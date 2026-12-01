package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Same cases as the JavaScript SDK's scrub tests: both must redact the same way. */
class ScrubTest {
    // Fake credentials, assembled at runtime so secret scanners don't flag the test file.
    private val stripeKey = listOf("sk", "live", "51HxYzAbCdEfGhIjKlMn0123").joinToString("_")
    private val restricted = listOf("rk", "test", "51HxYzAbCdEfGhIjKlMn0123").joinToString("_")
    private val openai = "sk-proj-" + "Ab3dEf6hIj9lMn2pQr5tUv8x"
    private val anthropic = "sk-ant-api03-" + "Ab3dEf6hIj9lMn2pQr5tUv8xYz"
    private val github = "ghp_" + "A".repeat(36)
    private val aws = "AKIA" + "IOSFODNN7EXAMPLE"
    private val slack = "xoxb-" + "1234567890-abcdefghij"
    private val pagerless = listOf("pl", "live", "8f2ca91b77d0").joinToString("_")
    private val jwt = "eyJhbGciOiJIUzI1NiJ9." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0" + "." + "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"

    private val cases = listOf(
        Triple("stripe secret key", "Stripe auth failed with $stripeKey", "Stripe auth failed with [key]"),
        Triple("stripe restricted key", "key $restricted rejected", "key [key] rejected"),
        Triple("openai key", "OpenAI: invalid $openai", "OpenAI: invalid [key]"),
        Triple("anthropic key", "x $anthropic y", "x [key] y"),
        Triple("github token", "push with $github", "push with [key]"),
        Triple("aws access key", "creds $aws denied", "creds [key] denied"),
        Triple("slack token", "slack $slack", "slack [key]"),
        Triple("pagerless key", "ingest $pagerless", "ingest [key]"),
        Triple("jwt", "token expired: $jwt", "token expired: [jwt]"),
        Triple("bearer header", "Authorization: Bearer abc.def-ghi_jkl123", "Authorization: [redacted] [redacted]"),
        Triple("bearer inline", "sent Bearer abcdefghijklmnop to api", "sent Bearer [redacted] to api"),
        Triple("password in db url", "connect postgres://admin:hunter2@db.internal:5432/shop failed", "connect postgres://[redacted]@db.internal:5432/shop failed"),
        Triple("token in git url", "fetch https://x-access-token:abc123@github.com/o/r.git", "fetch https://[redacted]@github.com/o/r.git"),
        Triple("password query param", "GET /login?user=maya&password=hunter2&next=/", "GET /login?user=maya&password=[redacted]&next=/"),
        Triple("api_key query param", "https://api.x.dev/v1?api_key=abc123def&q=1", "https://api.x.dev/v1?api_key=[redacted]&q=1"),
        Triple("json secret", "{\"client_secret\": \"s3cr3t value\", \"ok\": true}", "{\"client_secret\": \"[redacted]\", \"ok\": true}"),
        Triple("assignment", "DB_PASSWORD=hunter2 not accepted", "DB_PASSWORD=[redacted] not accepted"),
        Triple("email", "no account for maya.lee+shop@example.co.uk", "no account for [email]"),
        Triple("visa with spaces", "card 4242 4242 4242 4242 declined", "card [card] declined"),
        Triple("mastercard dashes", "card 5555-5555-5555-4444 declined", "card [card] declined"),
        Triple("amex", "card 378282246310005 declined", "card [card] declined"),
        Triple("us phone", "call (415) 555-0132 now", "call [phone] now"),
        Triple("intl phone", "sms to +44 20 7946 0958 failed", "sms to [phone] failed"),
        Triple("e164 phone", "sms to +14155550132 failed", "sms to [phone] failed"),
    )

    private val keep = listOf(
        "epoch ms (passes Luhn sometimes, but no card prefix)" to "at 1792670400000 ms",
        "luhn-invalid card-like number" to "order 4242 4242 4242 4241",
        "stack frame positions" to "at chargeCard (/var/task/route.js:41:17)",
        "java stack frame" to "at com.shop.Cart.add(Cart.kt:42)",
        "version strings" to "next@15.1.0 node v22.22.3",
        "dates and times" to "2026-10-22 03:08:11",
        "plain ids" to "order 1234567 not found",
        "author is not auth" to "author=maya",
        "ports and ips" to "connect ECONNREFUSED 127.0.0.1:5432",
        "uuid" to "id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc",
    )

    @Test
    fun redactsEveryCase() {
        for ((name, input, expected) in cases) assertEquals(name, expected, Scrub.scrubString(input))
    }

    @Test
    fun keepsHarmlessText() {
        for ((name, input) in keep) assertEquals(name, input, Scrub.scrubString(input))
    }

    @Test
    fun allowListKeepsExactValuesAndPatterns() {
        val msg = "contact support@pagerless.dev or maya@example.com"
        assertEquals("contact support@pagerless.dev or [email]", Scrub.scrubString(msg, ScrubOptions(allow = listOf("support@pagerless.dev"))))
        assertEquals("contact support@pagerless.dev or [email]", Scrub.scrubString(msg, ScrubOptions(allowPatterns = listOf(Regex("@pagerless\\.dev$")))))
    }

    @Test
    fun appliesExtraPatterns() {
        assertEquals("tenant [redacted] failed", Scrub.scrubString("tenant ACME-991 failed", ScrubOptions(patterns = listOf(Regex("ACME-\\d+")))))
    }

    @Test
    fun scrubsSecretsInsideStacks() {
        val stack = "Error: auth failed for maya@example.com\n    at login (/app/src/auth.ts:3:1)"
        assertEquals("Error: auth failed for [email]\n    at login (/app/src/auth.ts:3:1)", Scrub.scrubString(stack))
    }

    @Test
    fun keepsDollarSignsAndBackslashesLiterally() {
        assertEquals("price \$5 \\ ok", Scrub.scrubString("price \$5 \\ ok"))
        assertEquals("password=[redacted] \$1", Scrub.scrubString("password=a\$b \$1"))
    }

    @Test
    fun tagsDropSensitiveValuesAndScrubTheRest() {
        val out = Scrub.scrubTags(linkedMapOf("api_key" to "abc", "Authorization" to "x", "plan" to "pro", "user" to "maya@example.com"))
        assertEquals(mapOf("api_key" to "[redacted]", "Authorization" to "[redacted]", "plan" to "pro", "user" to "[email]"), out)
    }

    /** Scrubbing runs inside the app: each pattern must start only where a run starts, never rescan it. */
    @Test(timeout = 60_000)
    fun linearOnLongRuns() {
        val shapes = listOf("s".repeat(100_000), "s.".repeat(50_000), "a-".repeat(50_000), "1".repeat(100_000), "x_".repeat(50_000), "a+".repeat(50_000))
        val started = System.nanoTime()
        for (s in shapes) assertEquals(s, Scrub.scrubString(s))
        assertTrue((System.nanoTime() - started) / 1_000_000 < 5_000)
    }

    @Test
    fun secretsAfterALongRunAreStillRedacted() {
        val run = "s".repeat(20_000)
        assertEquals("$run [email]", Scrub.scrubString("$run maya@example.com"))
        assertEquals("$run.password=[redacted]", Scrub.scrubString("$run.password=hunter2"))
        assertEquals("$run postgres://[redacted]@db.internal/x", Scrub.scrubString("$run postgres://app:pw@db.internal/x"))
    }

    @Test
    fun luhn() {
        assertTrue(Scrub.luhnValid("4242424242424242"))
        assertFalse(Scrub.luhnValid("4242424242424241"))
    }
}
