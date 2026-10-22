// Shared Maven Central publishing for every module. Applied by each module after it has declared
// its `maven` publication. Nothing secret lives in the repo: credentials and the signing key come
// from Gradle properties (~/.gradle/gradle.properties) or environment variables.
//
//   centralUsername / CENTRAL_USERNAME      Central Portal user token name
//   centralPassword / CENTRAL_PASSWORD      Central Portal user token password
//   signingKey      / SIGNING_KEY           ASCII-armored private key (in-memory signing)
//   signingPassword / SIGNING_PASSWORD      its passphrase
// Without signingKey the local gpg agent is used (`gpg` on PATH, signing.gnupg.keyName set).

apply(plugin = "maven-publish")
apply(plugin = "signing")

fun secret(prop: String, env: String): String? =
    (findProperty(prop) as String?)?.takeIf { it.isNotBlank() } ?: System.getenv(env)?.takeIf { it.isNotBlank() }

configure<PublishingExtension> {
    publications.withType<MavenPublication>().configureEach {
        pom {
            name.set(artifactId)
            description.set("Pagerless for Android: crash, ANR and error reporting that wakes the right person.")
            url.set("https://pagerless.dev")
            licenses {
                license {
                    name.set("MIT License")
                    url.set("https://pagerless.dev/license")
                }
            }
            developers {
                developer {
                    id.set("pagerless")
                    name.set("Pagerless")
                    url.set("https://pagerless.dev")
                }
            }
            scm {
                url.set("https://pagerless.dev")
            }
        }
    }
    repositories {
        // Central Portal's OSSRH-compatible staging endpoint. `make publish-sdk-android` then asks
        // the Portal to pick the staged upload up for release.
        maven {
            name = "central"
            url = uri("https://ossrh-staging-api.central.sonatype.com/service/local/staging/deploy/maven2/")
            credentials {
                username = secret("centralUsername", "CENTRAL_USERNAME")
                password = secret("centralPassword", "CENTRAL_PASSWORD")
            }
        }
        // For checking the published files without uploading: ./gradlew publishAllPublicationsToStagingRepository
        maven {
            name = "staging"
            url = uri(rootProject.layout.buildDirectory.dir("staging-repo"))
        }
    }
}

configure<SigningExtension> {
    val key = secret("signingKey", "SIGNING_KEY")
    if (key != null) {
        useInMemoryPgpKeys(key, secret("signingPassword", "SIGNING_PASSWORD") ?: "")
    } else {
        useGpgCmd()
    }
    sign(the<PublishingExtension>().publications)
}

// Only uploads to Central are signed; local and staging builds work without a key.
fun uploadingToCentral(): Boolean = gradle.taskGraph.allTasks.any { it.name.contains("ToCentralRepository") }
tasks.withType<Sign>().configureEach {
    onlyIf("only uploads to Maven Central are signed") { uploadingToCentral() }
}
