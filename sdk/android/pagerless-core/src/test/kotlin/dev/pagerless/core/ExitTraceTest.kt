package dev.pagerless.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ExitTraceTest {
    @Test
    fun readsTheMainThreadBlock() {
        val trace = """
            ----- pid 4242 at 2026-10-22 03:08:11 -----
            Cmd line: com.shop.app

            "main" prio=5 tid=1 Blocked
              | group="main" sCount=1 ucsCount=0 flags=1 obj=0x72a4 self=0xb400
              at com.shop.Db.query(Db.kt:12)
              - waiting to lock <0x0a1b2c3d> (a java.lang.Object) held by thread 18
              at com.shop.CartActivity.onResume(CartActivity.kt:40)
              at android.os.Looper.loop(Looper.java:288)
              at com.android.internal.os.ZygoteInit.main(ZygoteInit.java:1000)

            "Signal Catcher" daemon prio=10 tid=2 Runnable
              at com.shop.Other.x(Other.kt:1)
        """.trimIndent()
        val (text, frames) = ExitTrace.mainThread(trace)
        assertEquals(4, frames.size)
        assertEquals(Frame("com.shop.Db", "query", "Db.kt", 12), frames[0])
        assertEquals(
            "\tat com.shop.Db.query(Db.kt:12)\n\tat com.shop.CartActivity.onResume(CartActivity.kt:40)\n" +
                "\tat android.os.Looper.loop(Looper.java:288)\n\tat com.android.internal.os.ZygoteInit.main(ZygoteInit.java:1000)",
            text,
        )
    }

    @Test
    fun nativeFramesAndMissingBlock() {
        assertEquals("" to emptyList<Frame>(), ExitTrace.mainThread("no threads here"))
        val (_, frames) = ExitTrace.mainThread("\"main\" prio=5\n  native: #00 pc 000 /system/lib64/libc.so (syscall+28)\n  at android.os.MessageQueue.nativePollOnce(Native method)\n")
        assertEquals(listOf(Frame("android.os.MessageQueue", "nativePollOnce", "Native method", -1)), frames)
    }
}
