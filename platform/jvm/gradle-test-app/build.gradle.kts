import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.apollo.graphql)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.compose.compiler)
    id("com.google.firebase.crashlytics") version "3.0.6" apply false
    id("io.bitdrift.capture-plugin") version "0.25.0" // To verify new changes at capture-plugin use your maven local published version
}

val enableAutoCaptureOkHttpInstrumentation =
    providers
        .gradleProperty("enableAutoCaptureOkHttpInstrumentation")
        .map(String::toBoolean)
        .orElse(true)
        .get()

val autoCaptureOkHttpInstrumentationType =
    providers
        .gradleProperty("autoCaptureOkHttpInstrumentationType")
        .map(String::uppercase)
        .orElse("PROXY")
        .get()

// Used by the android-profiling-e2e skill: each test build needs its own version code so its R8
// mapping can be uploaded without colliding with another build's.
val e2eVersionCode =
    providers
        .gradleProperty("e2eVersionCode")
        .map(String::toInt)
        .orElse(68)
        .get()

// Used by the android-profiling-e2e skill: keep an adb-pullable copy of every profiling trace the
// demo commands upload, so the test can compare it byte for byte with what the backend serves.
val e2eTraceCopy =
    providers
        .gradleProperty("e2eTraceCopy")
        .map(String::toBoolean)
        .orElse(false)
        .get()

require(autoCaptureOkHttpInstrumentationType in setOf("PROXY", "OVERWRITE")) {
    "autoCaptureOkHttpInstrumentationType must be PROXY or OVERWRITE"
}

val requestedDebugVariant =
    gradle.startParameter.taskNames.any { taskName ->
        taskName.contains("Debug", ignoreCase = true)
    }

val enableCrashlyticsPlugin =
    providers
        .gradleProperty("enableCrashlyticsPlugin")
        .map(String::toBoolean)
        .getOrElse(requestedDebugVariant)

if (enableCrashlyticsPlugin) {
    logger.lifecycle("Debug crashlytics plugin enabled")
    pluginManager.apply("com.google.firebase.crashlytics")
} else {
    logger.lifecycle("Release crashlytics plugin disabled")
}

dependencies {
    implementation(project(":capture"))
    implementation(project(":capture-apollo"))
    implementation(project(":capture-timber"))

    // bom <> versions mappings here https://developer.android.com/develop/ui/compose/bom/bom-mapping
    val composeBom = platform("androidx.compose:compose-bom:2025.12.00") // 1.10.0
    implementation(composeBom)
    androidTestImplementation(composeBom)

    // Compose (managed by BOM)
    implementation("androidx.compose.material3:material3-android")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material:material")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose")
    implementation("androidx.compose.ui:ui-text")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose")
    implementation("androidx.lifecycle:lifecycle-runtime-compose")
    implementation("androidx.navigation:navigation-compose:2.5.3")

    // Other dependencies
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("androidx.navigation:navigation-fragment-ktx:2.5.3")
    implementation("androidx.navigation:navigation-ui-ktx:2.5.3")
    implementation("androidx.preference:preference-ktx:1.2.1")
    implementation("com.apollographql.apollo:apollo-runtime:4.1.0")
    implementation("com.jakewharton.timber:timber:5.0.1")
    implementation("com.google.android.material:material:1.8.0")
    implementation(platform("com.google.firebase:firebase-bom:34.8.0"))
    implementation("com.google.firebase:firebase-crashlytics")
    implementation("com.google.firebase:firebase-crashlytics-ndk")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.squareup.papa:papa:0.26")
    implementation("com.bugsnag:bugsnag-android:6.25.0")
    implementation("io.reactivex.rxjava3:rxandroid:3.0.0")
    implementation("io.reactivex.rxjava3:rxjava:3.0.0")
    implementation("io.sentry:sentry-android:8.35.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.squareup.retrofit2:retrofit:3.0.0")
    implementation("com.squareup.retrofit2:converter-gson:3.0.0")

    debugImplementation("androidx.compose.ui:ui-test-manifest")
    // Raises the floor AGP's consistent resolution pins androidTest to; Espresso <3.7 calls
    // InputManager.getInstance(), removed in Android 17.
    debugImplementation("androidx.test:core:1.7.0")
    debugImplementation("androidx.fragment:fragment-testing:1.6.2")
    debugImplementation("com.squareup.leakcanary:leakcanary-android:2.14")
    debugImplementation("com.github.chuckerteam.chucker:library:4.2.0")
    releaseImplementation("com.github.chuckerteam.chucker:library-no-op:4.2.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation(libs.robolectric)
    testImplementation(libs.mockito.core)
    testImplementation(libs.mockito.kotlin)
    testImplementation(libs.kotlinx.coroutines.test)

    androidTestImplementation(project(":common"))
    androidTestImplementation("com.google.truth:truth:1.1.4")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test:core-ktx:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.ext:junit-ktx:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.tracing:tracing-ktx:1.0.0")
    androidTestImplementation("androidx.tracing:tracing:1.0.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}

android {
    namespace = "io.bitdrift.gradletestapp"
    compileSdk = 37
    buildToolsVersion = "37.0.0"

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    buildFeatures {
        compose = true
        viewBinding = true
        buildConfig = true
    }

    defaultConfig {
        applicationId = "io.bitdrift.gradletestapp"
        minSdk = 23
        targetSdk = 37
        versionCode = e2eVersionCode
        versionName = "3.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("boolean", "E2E_TRACE_COPY", e2eTraceCopy.toString())
        buildConfigField(
            "boolean",
            "ENABLE_AUTO_CAPTURE_OKHTTP_INSTRUMENTATION",
            enableAutoCaptureOkHttpInstrumentation.toString(),
        )
        buildConfigField(
            "String",
            "AUTO_CAPTURE_OKHTTP_INSTRUMENTATION_TYPE",
            "\"$autoCaptureOkHttpInstrumentationType\"",
        )
    }

    packaging {
        jniLibs {
            // Bazel supplies stripped release libraries and unstripped profileable libraries.
            // Preserve those decisions; AGP must not strip either native library a second time.
            keepDebugSymbols += "**/*.so"
        }
    }

    // Run lint checks on every build
    applicationVariants.configureEach {
        val lintTask = tasks.named("lint${name.replaceFirstChar(Char::titlecase)}")
        assembleProvider.get().dependsOn(lintTask)
    }
    lint {
        checkDependencies = true
        checkTestSources = true
        disable.add("GradleDependency")
        disable.add("AndroidGradlePluginVersion")
    }

    signingConfigs {
        // Important: change the keystore for a production deployment
        val userKeystore = File(System.getProperty("user.home"), ".android/debug.keystore")
        val localKeystore = rootProject.file("debug_2.keystore")
        val hasKeyInfo = userKeystore.exists()
        create("release") {
            storeFile = if (hasKeyInfo) userKeystore else localKeystore
            storePassword = if (hasKeyInfo) "android" else System.getenv("compose_store_password")
            keyAlias = if (hasKeyInfo) "androiddebugkey" else System.getenv("compose_key_alias")
            keyPassword = if (hasKeyInfo) "android" else System.getenv("compose_key_password")
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            testProguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "test-proguard-rules.pro")
        }
        release {
            signingConfig = signingConfigs.getByName("release")
            // R8 controls managed-code obfuscation; Bazel emits native symbols separately.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            testProguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "test-proguard-rules.pro")
        }
        create("profileable") {
            initWith(getByName("release"))
            matchingFallbacks += listOf("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Keep managed names for local profiling, independently of Bazel's native strip level.
            proguardFiles("profileable-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlin {
        compilerOptions {
            jvmTarget = JvmTarget.JVM_1_8
        }
    }
}

val bazelWorkspace = file("../../..")
val bazelNativePackage = "platform/jvm/gradle-test-app/src/main/cpp"
val nativeAbi =
    when (val rustTarget = providers.gradleProperty("rust-target").getOrElse("arm64")) {
        "arm64", "arm64-v8a", "aarch64-linux-android" -> "arm64-v8a"
        "arm", "armv7", "armeabi-v7a" -> "armeabi-v7a"
        "x86" -> "x86"
        "x86_64" -> "x86_64"
        else -> throw GradleException("Unsupported Rust Android target: $rustTarget")
    }

val bazelWorkspaceLock =
    gradle.sharedServices.registerIfAbsent("bazelWorkspaceLock", BazelWorkspaceLock::class.java) {
        maxParallelUsages.set(1)
    }

val prebuiltDebugGradleTestAppNativeLib =
    providers
        .gradleProperty("prebuiltDebugGradleTestAppNativeLib")
        .orNull
        ?.takeIf { it.isNotBlank() }
        ?.let { path -> File(path).let { if (it.isAbsolute) it else rootProject.file(path) } }

listOf("debug", "release", "profileable").forEach { buildType ->
    val variantName = buildType.replaceFirstChar(Char::uppercase)
    val taskName = "buildBazel${variantName}Native"
    val packaged = buildType == "release"
    val sourceDir = "bazel-bin/$bazelNativePackage" + if (packaged) "/$nativeAbi" else ""
    val sourceFile = bazelWorkspace.resolve("$sourceDir/libgradletestapp_native.so")
    val destinationFile =
        layout.buildDirectory
            .file("generated/jniLibs/$buildType/$nativeAbi/libgradletestapp_native.so")
            .get()
            .asFile
    val prebuiltLib = if (buildType == "debug") prebuiltDebugGradleTestAppNativeLib else null
    val buildNative: TaskProvider<out Task> =
        if (prebuiltLib != null) {
            tasks.register(taskName) {
                description = "Stage the prebuilt $buildType gradle-test-app native library"
                inputs.file(prebuiltLib)
                outputs.file(destinationFile)
                doLast {
                    copyBazelNativeLibrary(prebuiltLib, destinationFile)
                }
            }
        } else {
            tasks.register<Exec>(taskName) {
                usesService(bazelWorkspaceLock)
                workingDir = bazelWorkspace
                commandLine(
                    "./bazelw",
                    "build",
                    // Linux CI builds remotely; download the outputs copied from bazel-bin below.
                    "--remote_download_toplevel",
                    if (packaged) {
                        "//$bazelNativePackage:gradletestapp_native.debug_info"
                    } else {
                        "//$bazelNativePackage:libgradletestapp_native.so"
                    },
                )
                if (buildType != "debug") {
                    args("--config=release-android")
                }
                if (packaged) {
                    // The default output is stripped; objcopy produces the matching full-symbol DIF.
                    args("--android_platforms=@rules_android//:$nativeAbi", "--output_groups=+objcopy")
                } else {
                    args("--platforms=@rules_android//:$nativeAbi")
                    if (buildType == "debug") {
                        args("--config=android")
                    }
                }
                doLast {
                    copyBazelNativeLibrary(sourceFile, destinationFile)
                }
            }
        }
    android.sourceSets
        .getByName(buildType)
        .jniLibs
        .srcDir(layout.buildDirectory.dir("generated/jniLibs/$buildType"))
    tasks.matching { it.name == "merge${variantName}JniLibFolders" }.configureEach {
        dependsOn(buildNative)
    }
}

afterEvaluate {
    dependencies {
        add("profileableImplementation", "com.github.chuckerteam.chucker:library-no-op:4.2.0")
    }
}

// graphql
apollo {
    service("service") {
        // https://apollo-fullstack-tutorial.herokuapp.com/graphql
        packageName.set("com.example.rocketreserver")
    }
}

bitdrift {
    instrumentation {
        automaticOkHttpInstrumentation = enableAutoCaptureOkHttpInstrumentation
        okHttpInstrumentationType =
            when (autoCaptureOkHttpInstrumentationType) {
                "PROXY" -> PROXY
                "OVERWRITE" -> OVERWRITE
                else -> error("Unsupported OkHttp instrumentation type")
            }

        webViewAutomaticInstrumentationScope = ALL // Use JS_ENABLED to monitor webviews that only have JavaScript enabled
    }
}
