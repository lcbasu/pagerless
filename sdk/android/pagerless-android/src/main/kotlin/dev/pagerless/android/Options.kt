package dev.pagerless.android

import dev.pagerless.core.ScrubOptions

/**
 * Settings for [Pagerless.start]. Every field has a working default.
 *
 * Kotlin: `Options().apply { env = "staging" }`. Java: `Options o = new Options(); o.env = "staging";`
 */
class Options {
    /** Name of the app in Pagerless. Default: the package name. */
    @JvmField var service: String? = null

    /** Default: "development" for debuggable builds, else "production". */
    @JvmField var env: String? = null

    /** Default: "<versionName>+<versionCode>". */
    @JvmField var release: String? = null

    /** Extra tags on every event. Yours win over the SDK's. */
    @JvmField var tags: Map<String, String> = emptyMap()

    /** Text to keep or extra patterns to redact. */
    @JvmField var scrub: ScrubOptions = ScrubOptions()

    /** Report uncaught exceptions (written to disk, sent on the next start). */
    @JvmField var captureUncaught: Boolean = true

    /** Report the main thread being blocked for [anrTimeoutMs]. */
    @JvmField var detectAnr: Boolean = true
    @JvmField var anrTimeoutMs: Long = 5_000

    /** Android 11+: report native crashes and ANRs the system recorded for earlier runs. */
    @JvmField var reportExitReasons: Boolean = true

    /** Add a breadcrumb and set the screen when an activity comes to the front. */
    @JvmField var trackActivities: Boolean = true

    /** JobScheduler id for the "send when online" job; change it if your app uses this id. */
    @JvmField var jobId: Int = 0x50474c53

    @JvmField var endpoint: String = "https://events.pagerless.dev/v1/events"

    /** Logs what the SDK does to Logcat (tag "Pagerless"). */
    @JvmField var debug: Boolean = false
}
