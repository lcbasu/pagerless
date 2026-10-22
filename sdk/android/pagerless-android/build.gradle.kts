// Android library (AGP 9, built-in Kotlin). Needs the Android SDK to build.
plugins {
    id("com.android.library")
}

android {
    namespace = "dev.pagerless.android"
    compileSdk = 35

    defaultConfig {
        minSdk = 21
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    publishing {
        singleVariant("release") {
            withSourcesJar()
            withJavadocJar()
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_1_8)
    }
}

dependencies {
    api(project(":pagerless-core"))
    // Optional: only apps that use OkHttp load PagerlessInterceptor.
    compileOnly("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("com.squareup.okhttp3:okhttp:4.12.0")
}

apply(plugin = "maven-publish")
afterEvaluate {
    configure<PublishingExtension> {
        publications {
            create<MavenPublication>("maven") {
                artifactId = "pagerless-android"
                from(components["release"])
            }
        }
    }
}
apply(from = rootProject.file("gradle/publishing.gradle.kts"))
