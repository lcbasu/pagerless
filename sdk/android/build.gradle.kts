buildscript {
    configurations.classpath {
        // Annotation-only dependency of the Kotlin Gradle plugin; pinned so one version is used across plugins.
        resolutionStrategy.force("com.google.errorprone:error_prone_annotations:2.41.0")
    }
}

plugins {
    kotlin("jvm") version "2.4.21" apply false
    kotlin("plugin.compose") version "2.4.21" apply false
    id("com.android.library") version "9.4.1" apply false
}

allprojects {
    group = providers.gradleProperty("GROUP").get()
    version = providers.gradleProperty("VERSION_NAME").get()
}

// After `publishAllPublicationsToCentralRepository`, asks the Central Portal to take the staged
// upload for release (Portal OSSRH Staging API). Credentials as in gradle/publishing.gradle.kts.
tasks.register("releaseToCentral") {
    group = "publishing"
    description = "Hands the staged upload to the Central Portal for release."
    doLast {
        fun secret(prop: String, env: String): String =
            (findProperty(prop) as String?)?.takeIf { it.isNotBlank() } ?: System.getenv(env)?.takeIf { it.isNotBlank() }
                ?: throw GradleException("Missing $prop (Gradle property) or $env (environment).")
        val token = java.util.Base64.getEncoder().encodeToString(
            "${secret("centralUsername", "CENTRAL_USERNAME")}:${secret("centralPassword", "CENTRAL_PASSWORD")}".toByteArray(),
        )
        val url = java.net.URI("https://ossrh-staging-api.central.sonatype.com/manual/upload/defaultRepository/dev.pagerless").toURL()
        val conn = url.openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.setRequestProperty("Authorization", "Bearer $token")
        val status = conn.responseCode
        if (status !in 200..299) throw GradleException("Central Portal refused the release (HTTP $status).")
        logger.lifecycle("Uploaded to the Central Portal. Publish it at central.sonatype.com → Deployments.")
    }
}
