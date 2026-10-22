# Pagerless for Android

Wake the right person when your Android app breaks. Pagerless reports crashes, ANRs and the errors
you catch, groups repeats, and scrubs secrets and personal data on the device before anything is
stored or sent to [Pagerless](https://pagerless.dev).

Kotlin and Java. Android 5.0+ (API 21). No dependencies. Never blocks the main thread and never
throws into your app.

```kotlin
// app/build.gradle.kts
dependencies {
    implementation("dev.pagerless:pagerless-android:0.1.0")
}
```

## Start

Use a **client key** (`pl_pub_...`): Settings → Ingest keys → New client key. A client key can
only send errors and events, so it is safe inside an app.

```kotlin
import dev.pagerless.android.Pagerless

class ShopApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Pagerless.start(this, "pl_pub_...")
    }
}
```

Java: `Pagerless.start(this, "pl_pub_...");`

Or with no code: add `<meta-data android:name="dev.pagerless.KEY" android:value="pl_pub_..." />`
inside `<application>` in your manifest.

## Use

```kotlin
try {
    checkout(cart)
} catch (e: IOException) {
    Pagerless.capture(e, mapOf("step" to "pay"))
}

Pagerless.event("Payment sheet failed to load")   // "tell" (default) or "log"
Pagerless.breadcrumb("Applied coupon")
Pagerless.setScreen("Checkout")                    // Compose screens, fragments
```

OkHttp: `OkHttpClient.Builder().addInterceptor(PagerlessInterceptor())` adds a breadcrumb per
request (method, path, status, time).

Compose: `implementation("dev.pagerless:pagerless-compose:0.1.0")`, then call
`PagerlessScreen("Checkout")` at the top of each screen.

Settings: `Pagerless.start(this, key, Options().apply { env = "staging"; tags = mapOf("flavor" to "free") })`.
Also `service`, `release`, `detectAnr`, `anrTimeoutMs`, `captureUncaught`, `reportExitReasons`,
`trackActivities`, `scrub`, `debug`.

## What is captured

- Uncaught exceptions: written to disk as the app goes down, sent on the next start. Your other
  crash handlers still run.
- ANRs: the main thread blocked for 5 seconds, with its stack. One report per freeze.
- Android 11+: native crashes and ANRs the system recorded for earlier runs.
- Errors and events you send, with the last 30 breadcrumbs (screens, requests, notes).
- Tags: SDK version, Android version, device model and maker, app version and build.

Events wait in a small queue in app storage (at most 200 or 512 KB, oldest dropped first) and go
out in the background: a couple of seconds after an error, when the app goes to the background
(a JobScheduler job retries once there is a network) and on the next start.

## Privacy

- No Android ID, advertising ID, install ID, user ID, IP address or location is collected.
- Messages, stacks, breadcrumbs, titles and tags are scrubbed on the device: keys and tokens,
  passwords in URLs and query strings, emails, card numbers and phone numbers become `[redacted]`,
  `[key]`, `[email]`, `[card]`, `[phone]`. Tags named like `token` or `password` lose their value.
- Request breadcrumbs keep the path only: no host, query string or body.
- Keep your own words: `Options().apply { scrub = ScrubOptions(allow = listOf("support@shop.dev")) }`.

## Opt out

```kotlin
Pagerless.setEnabled(false)   // remembered; deletes everything not yet sent
Pagerless.setEnabled(true)
```

An empty key also leaves Pagerless off.

## Building and publishing

`./gradlew :pagerless-core:test` runs the core tests with only a JDK. The Android modules need the
Android SDK (`ANDROID_HOME` or `sdk.dir` in `local.properties`). Publishing to Maven Central needs
the Android SDK and the owner's signing key and Central Portal token, read from
`~/.gradle/gradle.properties` or the environment, never from this repo.

## License

MIT
