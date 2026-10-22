// Pagerless Android SDK.
//
// pagerless-core is plain Kotlin/JVM and builds anywhere with a JDK. The Android modules need the
// Android SDK (ANDROID_HOME, ANDROID_SDK_ROOT or sdk.dir in local.properties); without it they are
// left out so `./gradlew :pagerless-core:test` still runs.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    resolutionStrategy {
        eachPlugin {
            if (requested.id.id == "com.android.library") {
                useModule("com.android.tools.build:gradle:${requested.version}")
            }
        }
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "pagerless-android-sdk"

include(":pagerless-core")

fun androidSdkPresent(): Boolean {
    if (!System.getenv("ANDROID_HOME").isNullOrBlank()) return true
    if (!System.getenv("ANDROID_SDK_ROOT").isNullOrBlank()) return true
    val local = file("local.properties")
    return local.exists() && local.readLines().any { it.trim().startsWith("sdk.dir=") }
}

if (androidSdkPresent()) {
    include(":pagerless-android", ":pagerless-compose")
} else {
    logger.lifecycle("Android SDK not found: building pagerless-core only.")
}
