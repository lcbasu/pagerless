// Optional Jetpack Compose helper. Needs the Android SDK to build.
plugins {
    id("com.android.library")
    kotlin("plugin.compose")
}

android {
    namespace = "dev.pagerless.compose"
    compileSdk = 35
    defaultConfig { minSdk = 21 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures { compose = true }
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
    api(project(":pagerless-android"))
    // The app brings its own Compose.
    compileOnly("androidx.compose.runtime:runtime:1.7.0")
}

apply(plugin = "maven-publish")
afterEvaluate {
    configure<PublishingExtension> {
        publications {
            create<MavenPublication>("maven") {
                artifactId = "pagerless-compose"
                from(components["release"])
            }
        }
    }
}
apply(from = rootProject.file("gradle/publishing.gradle.kts"))
