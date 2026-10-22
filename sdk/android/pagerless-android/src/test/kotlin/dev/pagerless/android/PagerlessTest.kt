package dev.pagerless.android

import android.app.Activity
import android.app.Application
import androidx.test.core.app.ApplicationProvider
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

/** Android glue. Runs on the JVM with Robolectric (needs the Android SDK to build). */
@RunWith(RobolectricTestRunner::class)
class PagerlessTest {
    private val app: Application = ApplicationProvider.getApplicationContext()

    private fun options() = Options().apply {
        detectAnr = false
        captureUncaught = false
        reportExitReasons = false
    }

    @After
    fun tearDown() = Pagerless.resetForTests()

    @Test
    fun startIsIdempotentAndUsesTheAppFacts() {
        Pagerless.start(app, "pl_pub_test123", options())
        val first = Pagerless.client
        assertNotNull(first)
        Pagerless.start(app, "pl_pub_other", options())
        assertSame(first, Pagerless.client)
        val config = first!!.config // asserted non-null above
        assertEquals(app.packageName, config.service)
        assertEquals("pagerless-android/0.1.0", config.sdk)
        assertEquals("Android", config.deviceTags["os"])
        assertFalse(config.deviceTags.keys.any { it.contains("id", ignoreCase = true) })
    }

    @Test
    fun emptyKeyStaysOff() {
        Pagerless.start(app, "  ", options())
        assertEquals(null, Pagerless.client)
        assertFalse(Pagerless.isEnabled())
        Pagerless.capture(RuntimeException("ignored")) // no crash before start
    }

    @Test
    fun activitiesBecomeScreens() {
        Pagerless.start(app, "pl_pub_test123", options())
        val controller = Robolectric.buildActivity(CheckoutActivity::class.java).setup()
        assertEquals("CheckoutActivity", Pagerless.client?.screen)
        controller.pause().stop()
        assertTrue(Pagerless.client?.breadcrumbs?.snapshot().orEmpty().any { it.message == "CheckoutActivity" })
    }

    @Test
    fun okHttpRequestsBecomeBreadcrumbs() {
        Pagerless.start(app, "pl_pub_test123", options())
        val stub = Interceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(404).message("Not Found")
                .body("".toResponseBody()).build()
        }
        var t = 0L
        val http = OkHttpClient.Builder().addInterceptor(PagerlessInterceptor { t.also { t += 7_000_000 } }).addInterceptor(stub).build()
        http.newCall(Request.Builder().url("https://api.shop.dev/v1/orders/42?token=x").build()).execute().close()
        val crumb = Pagerless.client?.breadcrumbs?.snapshot()?.last()
        assertEquals("http", crumb?.category)
        assertEquals("GET /v1/orders/42 404 7ms", crumb?.message)
    }

    @Test
    fun factsBuildReleaseAndTags() {
        val f = AndroidFacts("com.shop", "1.4.0", 42, debuggable = false)
        assertEquals("1.4.0+42", f.release)
        assertEquals(
            mapOf("os" to "Android", "os.version" to "15", "device.model" to "Pixel 8", "device.manufacturer" to "Google", "app.version" to "1.4.0", "app.build" to "42"),
            f.tags("15", "Pixel 8", "Google"),
        )
        assertEquals(mapOf("os" to "Android"), AndroidFacts("p", null, null, true).tags(null, "", null))
    }
}

class CheckoutActivity : Activity()
