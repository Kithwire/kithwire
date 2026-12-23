import com.vanniktech.maven.publish.AndroidSingleVariantLibrary

plugins {
    id("com.android.library")
    kotlin("android")
    id("com.vanniktech.maven.publish")
}
android {
    namespace = "io.github.kithwire.uikit"; compileSdk = 35
    defaultConfig { minSdk = 24; testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner" }
    compileOptions { isCoreLibraryDesugaringEnabled = true; sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isIncludeAndroidResources = true }
}
dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    api(project(":chat-core"))
    api("androidx.fragment:fragment-ktx:1.8.5")
    api("androidx.appcompat:appcompat:1.7.0")
    api("androidx.recyclerview:recyclerview:1.3.2")
    implementation("org.commonmark:commonmark:0.33.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    api("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
// Robolectric fetches the Android runtime of each API level its tests run under while the tests
// are running, in one attempt: a failed download fails every UI test. Gradle resolves the runtimes
// instead (its retries, its dependency cache) and the tests run offline. A test under another API
// level needs its runtime listed here: API 24 is @Config(sdk = [24]), API 34 is @Config(sdk = [34]), API 35 the default.
val robolectricRuntimes =
    listOf("7.0.0_r1-robolectric-r1-i7", "14-robolectric-10818077-i7", "15-robolectric-12650502-i7").map { version ->
        configurations
            .detachedConfiguration(
                dependencies.create("org.robolectric:android-all-instrumented:$version")
            )
            .apply { isTransitive = false }
    }
val robolectricRuntimeDir = layout.buildDirectory.dir("robolectric-runtime")
val prepareRobolectricRuntime by
    tasks.registering(Sync::class) {
        robolectricRuntimes.forEach { from(it) }
        into(robolectricRuntimeDir)
    }
tasks.withType<Test>().configureEach {
    dependsOn(prepareRobolectricRuntime)
    systemProperty("robolectric.offline", "true")
    systemProperty("robolectric.dependency.dir", robolectricRuntimeDir.get().asFile.path)
}
mavenPublishing {
    configure(AndroidSingleVariantLibrary(variant = "release", sourcesJar = true, publishJavadocJar = true))
    coordinates(group.toString(), "chat-ui", version.toString())
    pom {
        name.set("Kithwire Chat UI")
        description.set("Android Views UIKit (KithwireChannelFragment, KithwireChannelActivity) for Kithwire.")
    }
}
