// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import org.gradle.api.services.BuildService
import org.gradle.api.services.BuildServiceParameters
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Serializes Gradle tasks that invoke `./bazelw` and copy outputs out of the shared `bazel-bin/`
 * convenience symlink so parallel builds cannot change `bazel-bin`'s configuration mid-copy.
 */
abstract class BazelWorkspaceLock : BuildService<BuildServiceParameters.None>

fun copyBazelNativeLibrary(source: File, destination: File) {
    require(source.isFile) { "Expected Bazel output at ${source.absolutePath}" }
    destination.parentFile?.mkdirs()
    // Bazel outputs are read-only. Keep Gradle's generated copy writable so that a later
    // invocation can replace it after Bazel rebuilds the library.
    if (destination.exists()) {
        destination.setWritable(true)
    }
    Files.copy(source.toPath(), destination.toPath(), StandardCopyOption.REPLACE_EXISTING)
    destination.setReadable(true, false)
    destination.setWritable(true, true)
    destination.setExecutable(true, false)
}
