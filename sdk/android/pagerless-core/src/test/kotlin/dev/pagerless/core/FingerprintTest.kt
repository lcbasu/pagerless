package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FingerprintTest {
    private val appFrames = listOf(
        Frame("android.view.View", "performClick", "View.java", 7000),
        Frame("com.shop.Cart", "add", "Cart.kt", 42),
        Frame("com.shop.CheckoutActivity", "onClick", "CheckoutActivity.kt", 18),
        Frame("dev.pagerless.core.Client", "capture", "Client.kt", 1),
    )

    @Test
    fun matchesTheSharedAlgorithm() {
        // Vector computed independently: sha256("error\0<type>\0\0" + fn\0file\0 per in-app frame)[0:32].
        assertEquals("d08ae02fdd4a4a6960d804972ffbf875", Fingerprint.forError("java.lang.IllegalStateException", appFrames, "anything"))
    }

    @Test
    fun ignoresLineNumbersAndMessages() {
        val moved = appFrames.map { it.copy(line = it.line + 10) }
        assertEquals(
            Fingerprint.forError("T", appFrames, "order 1"),
            Fingerprint.forError("T", moved, "order 2"),
        )
    }

    @Test
    fun usesTheNormalizedMessageWithoutInAppFrames() {
        val frames = listOf(Frame("java.lang.Thread", "run", "Thread.java", 1))
        assertEquals("4ff21c58579ba54c5deb387d15a797c7", Fingerprint.forError("java.lang.OutOfMemoryError", frames, "Failed to allocate 4096 bytes for \"bitmap\""))
    }

    @Test
    fun usesOnlyTheFirstFiveInAppFrames() {
        val many = (1..8).map { Frame("com.app.C$it", "m", "C$it.kt", it) }
        val changedSixth = many.toMutableList().also { it[5] = Frame("com.app.Other", "x", "Other.kt", 1) }
        assertEquals(Fingerprint.forError("T", many, ""), Fingerprint.forError("T", changedSixth, ""))
        val changedFifth = many.toMutableList().also { it[4] = Frame("com.app.Other", "x", "Other.kt", 1) }
        assertNotEquals(Fingerprint.forError("T", many, ""), Fingerprint.forError("T", changedFifth, ""))
    }

    @Test
    fun customEvents() {
        assertEquals("0fe2551d0e1c495b9ddbaebe540be184", Fingerprint.forCustom("Refunds paused"))
    }

    @Test
    fun inAppRules() {
        for (c in listOf("java.lang.Thread", "javax.net.ssl.X", "kotlin.collections.A", "kotlinx.coroutines.B", "android.os.Handler",
            "androidx.fragment.F", "com.android.internal.os.ZygoteInit", "dalvik.system.VMStack", "libcore.io.IoBridge",
            "sun.misc.Unsafe", "jdk.internal.X", "com.google.android.material.B", "dev.pagerless.core.Client")) {
            assertFalse(c, isInApp(c))
        }
        assertTrue(isInApp("com.shop.Cart"))
        assertTrue(isInApp("okhttp3.RealCall"))
    }

    @Test
    fun lambdaCountersDoNotSplitGroups() {
        assertEquals("com.shop.MainActivity\$onCreate.invoke", normalizeFunction("com.shop.MainActivity\$onCreate\$1.invoke"))
        assertEquals("com.shop.A.lambda", normalizeFunction("com.shop.A.lambda\$3"))
        assertEquals("com.shop.A.onCreate\$lambda", normalizeFunction("com.shop.A.onCreate\$lambda-2"))
    }

    @Test
    fun normalizeMessageLikeTheJsSdk() {
        assertEquals("<uuid> at <hex> or <hex> said <str> <n> times", normalizeMessage("7f9c1e2a-1b2c-4d5e-8f90-123456789abc at 0xDEADbeef or deadbeefcafe1234 said 'hi' 3.5 times"))
        assertEquals(200, normalizeMessage("x".repeat(300)).length)
    }
}
