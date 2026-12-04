import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.TaskAction
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
}

abstract class GenerateKotlinBuildConfigTask : DefaultTask() {
    @get:Input
    abstract val debugBuild: Property<Boolean>

    @get:Input
    abstract val watchAppPackage: Property<String>

    @get:Input
    abstract val watchAppFingerprint: Property<String>

    @get:Input
    abstract val spotifyClientId: Property<String>

    @get:Input
    abstract val spotifyRedirectUri: Property<String>

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val targetDir = outputDir.get().asFile.resolve("com/spoticontroller/companion")
        targetDir.mkdirs()
        fun escapeKotlin(value: String): String =
            value.replace("\\", "\\\\").replace("\"", "\\\"").replace("$", "\\$")

        targetDir.resolve("BuildConfig.kt").writeText(
            """
            package com.spoticontroller.companion

            object BuildConfig {
                const val DEBUG: Boolean = ${debugBuild.get()}
                const val WATCH_APP_PACKAGE: String = "${escapeKotlin(watchAppPackage.get())}"
                const val WATCH_APP_FINGERPRINT: String = "${escapeKotlin(watchAppFingerprint.get())}"
                const val SPOTIFY_CLIENT_ID: String = "${escapeKotlin(spotifyClientId.get())}"
                const val SPOTIFY_REDIRECT_URI: String = "${escapeKotlin(spotifyRedirectUri.get())}"
            }
            """.trimIndent() + "\n"
        )
    }
}

val watchAppPackageProp = providers.gradleProperty("WATCH_APP_PACKAGE").orElse("com.spoticontroller.watch")
val watchAppFingerprintProp = providers.gradleProperty("WATCH_APP_FINGERPRINT").orElse("")
val spotifyClientIdProp = providers.gradleProperty("SPOTIFY_CLIENT_ID").orElse("")
val spotifyRedirectUriProp = providers.gradleProperty("SPOTIFY_REDIRECT_URI").orElse("spoticontroller://callback")

val generateDebugBuildConfigKt = tasks.register<GenerateKotlinBuildConfigTask>("generateDebugKotlinBuildConfig") {
    debugBuild.set(true)
    watchAppPackage.set(watchAppPackageProp)
    watchAppFingerprint.set(watchAppFingerprintProp)
    spotifyClientId.set(spotifyClientIdProp)
    spotifyRedirectUri.set(spotifyRedirectUriProp)
    outputDir.set(layout.buildDirectory.dir("generated/source/kotlinBuildConfig/debug"))
}

val generateReleaseBuildConfigKt = tasks.register<GenerateKotlinBuildConfigTask>("generateReleaseKotlinBuildConfig") {
    debugBuild.set(false)
    watchAppPackage.set(watchAppPackageProp)
    watchAppFingerprint.set(watchAppFingerprintProp)
    spotifyClientId.set(spotifyClientIdProp)
    spotifyRedirectUri.set(spotifyRedirectUriProp)
    outputDir.set(layout.buildDirectory.dir("generated/source/kotlinBuildConfig/release"))
}

android {
    namespace = "com.spoticontroller.companion"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.spoticontroller.companion"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    sourceSets {
        getByName("debug") {
            kotlin.srcDir(generateDebugBuildConfigKt.flatMap { it.outputDir })
        }
        getByName("release") {
            kotlin.srcDir(generateReleaseBuildConfigKt.flatMap { it.outputDir })
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.all {
            it.testLogging {
                events("passed", "skipped", "failed")
            }
        }
    }
}

tasks.withType<KotlinCompile>().configureEach {
    if (name.contains("Debug")) {
        dependsOn(generateDebugBuildConfigKt)
    } else if (name.contains("Release")) {
        dependsOn(generateReleaseBuildConfigKt)
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.huawei.hms:wearengine:5.0.3.304")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
