plugins {
    kotlin("jvm") version "2.0.21" apply false
    kotlin("android") version "2.0.21" apply false
    kotlin("plugin.serialization") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
    id("com.android.library") version "8.7.3" apply false
    id("com.android.application") version "8.7.3" apply false
    id("com.vanniktech.maven.publish") version "0.30.0" apply false
}
allprojects { group = "io.github.kithwire"; version = "0.3.0" }

subprojects {
    plugins.withId("com.vanniktech.maven.publish") {
        extensions.configure<com.vanniktech.maven.publish.MavenPublishBaseExtension> {
            publishToMavenCentral(
                com.vanniktech.maven.publish.SonatypeHost.CENTRAL_PORTAL,
                automaticRelease = true,
            )
            if (
                providers.environmentVariable("ORG_GRADLE_PROJECT_signingInMemoryKey").isPresent ||
                    findProperty("signingInMemoryKey") != null
            ) {
                signAllPublications()
            }
            pom {
                inceptionYear.set("2026")
                url.set("https://github.com/Kithwire/kithwire")
                licenses {
                    license {
                        name.set("The Apache License, Version 2.0")
                        url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
                        distribution.set("repo")
                    }
                }
                developers {
                    developer {
                        id.set("abhinavlal")
                        name.set("Abhinav Lal")
                        url.set("https://github.com/abhinavlal")
                    }
                }
                scm {
                    url.set("https://github.com/Kithwire/kithwire")
                    connection.set("scm:git:git://github.com/Kithwire/kithwire.git")
                    developerConnection.set("scm:git:ssh://git@github.com/Kithwire/kithwire.git")
                }
            }
        }
    }
}
