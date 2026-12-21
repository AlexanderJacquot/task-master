import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// The app's version is the workspace's (Cargo.toml), so a tag names one version on every
// platform. versionCode must grow with every release for Android to update in place:
// 0.41.0 is 4100, 1.2.3 is 10203.
val workspaceVersion: String =
    rootDir.resolve("../../Cargo.toml").readLines()
        .first { it.startsWith("version = ") }
        .substringAfter('"').substringBefore('"')
val workspaceVersionCode: Int =
    workspaceVersion.split('.').map { it.toInt() }.let { (major, minor, patch) ->
        require(minor < 100 && patch < 100) { "versionCode leaves two digits each to minor and patch" }
        major * 10_000 + minor * 100 + patch
    }

// The release key (ADR 053): one key for the app's whole life, or Android refuses the
// update. Its properties file is outside the repo: TM_ANDROID_SIGNING, else
// ~/.config/task-master/android-signing.properties (storeFile, storePassword, keyAlias,
// keyPassword). Without it a release build is left unsigned.
val signingFile: File =
    System.getenv("TM_ANDROID_SIGNING")?.let(::File)
        ?: File(System.getProperty("user.home"), ".config/task-master/android-signing.properties")
val signing: Properties? =
    signingFile.takeIf { it.isFile }?.let { file -> Properties().apply { file.inputStream().use(::load) } }

android {
    namespace = "space.solarnexus.taskmaster"
    // Exactly what devenv.nix installs: the SDK in the Nix store is read-only.
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    buildToolsVersion = "37.0.0"
    ndkVersion = "29.0.14206865"

    defaultConfig {
        // Permanent once installed anywhere: Android ties updates and data to it.
        applicationId = "space.solarnexus.taskmaster"
        minSdk = 29
        targetSdk = 36
        versionName = workspaceVersion
        versionCode = workspaceVersionCode
        // crates/mobile is built for 64-bit ARM only (scripts/android/build-rust.sh).
        ndk { abiFilters += "arm64-v8a" }
    }

    signingConfigs {
        if (signing != null) {
            create("release") {
                storeFile = File(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            // Installs beside the release build, so trying a change keeps the real data.
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            // R8 drops the unused code (most of the icon set) and resources: 58 MB → see
            // docs/android.md. JNA reaches the generated bindings by reflection, so
            // proguard-rules.pro keeps them whole.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// crates/mobile and its Kotlin bindings, before anything is compiled. `-PskipRust` uses
// what the last run left (src/main/jniLibs, src/main/java/uniffi).
val ndkDirectory = androidComponents.sdkComponents.ndkDirectory
val buildRust = tasks.register<Exec>("buildRust") {
    description = "Builds crates/mobile for Android and generates its Kotlin bindings"
    workingDir = rootDir.resolve("../..")
    commandLine("scripts/android/build-rust.sh")
    environment("ANDROID_NDK_ROOT", ndkDirectory.get().asFile.absolutePath)
    // No outputs declared, so Gradle always runs it: Cargo knows what changed.
    enabled = !providers.gradleProperty("skipRust").isPresent
}
tasks.named("preBuild") { dependsOn(buildRust) }

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.process)
    implementation(libs.navigation.compose)
    implementation(libs.core.ktx)
    implementation(libs.browser)
    implementation(libs.coroutines.android)
    implementation(libs.jna) { artifact { type = "aar" } }
    debugImplementation(libs.compose.ui.tooling)
    testImplementation(libs.junit)
}
