import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)

    id("dependency-license-config")

    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.maven.publish)
}

dependencies {
    implementation(project(":common"))
    implementation(libs.androidx.appcompat)
    compileOnly(libs.androidx.ui)
    // Replay uses Compose Android internals and its collection types without shipping Compose.
    compileOnly(libs.androidx.ui.android)
    compileOnly(libs.androidx.foundation)
    compileOnly(libs.androidx.collection.jvm)
    implementation(libs.okhttp)

    // Older than 1.10.0 on purpose, see ComposeWithoutShapesTest
    testImplementation(libs.androidx.foundation)
    testImplementation(libs.androidx.ui)
    testImplementation(libs.mockito.core)
    testImplementation(libs.mockito.kotlin)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.robolectric)
    testImplementation(libs.assertj.core)
    testImplementation(libs.junit)
}

group = "io.bitdrift"

android {
    namespace = "io.bitdrift.capture.replay"

    compileSdk = 37
    buildToolsVersion = "37.0.0"

    defaultConfig {
        minSdk = 23
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlin {
        compilerOptions {
            jvmTarget = JvmTarget.JVM_1_8
            allWarningsAsErrors = true
            // Needed to be able to use INVISIBLE_REFERENCE see https://youtrack.jetbrains.com/issue/KT-67920
            freeCompilerArgs = listOf("-Xdont-warn-on-error-suppression")
        }
    }

    lint {
        quiet = false
        ignoreWarnings = false
        warningsAsErrors = true
        checkAllWarnings = true
        abortOnError = true
        checkDependencies = true
        checkReleaseBuilds = true
        disable.add("GradleDependency")
        disable.add("AndroidGradlePluginVersion")
    }
}

publishing {
    repositories {
        mavenLocal()
    }
}
