plugins { id("com.android.application"); kotlin("android") }
android {
    namespace = "io.github.kithwire.sample"; compileSdk = 35
    defaultConfig { testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"; applicationId = "io.github.kithwire.sample"; minSdk = 24; targetSdk = 35; versionCode = 1; versionName = "0.2.0" }
    compileOptions { isCoreLibraryDesugaringEnabled = true; sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")

    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4"); implementation(project(":chat-ui")) }
