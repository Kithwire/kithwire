package io.github.kithwire.uikit

/** Distinct manifest identity so host FileProviders never collide with the SDK. */
class KithwireFileProvider : androidx.core.content.FileProvider(R.xml.kithwire_file_paths)
