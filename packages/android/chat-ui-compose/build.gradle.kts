import com.vanniktech.maven.publish.AndroidSingleVariantLibrary

plugins {
    id("com.android.library")
    kotlin("android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.vanniktech.maven.publish")
}
android {
    namespace = "io.github.kithwire.uikit.compose"; compileSdk = 35
    defaultConfig { minSdk = 24 }
    compileOptions { isCoreLibraryDesugaringEnabled = true; sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
}
dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    api(project(":chat-ui"))
    api("androidx.compose.ui:ui:1.7.6")
    api("androidx.compose.foundation:foundation:1.7.6")
}
mavenPublishing {
    configure(AndroidSingleVariantLibrary(variant = "release", sourcesJar = true, publishJavadocJar = true))
    coordinates(group.toString(), "chat-ui-compose", version.toString())
    pom {
        name.set("Kithwire Chat UI Compose")
        description.set("Jetpack Compose wrapper (KithwireChannelScreen) for Kithwire.")
    }
}
