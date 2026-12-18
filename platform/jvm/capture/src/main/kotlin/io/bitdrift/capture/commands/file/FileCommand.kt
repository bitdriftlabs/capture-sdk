// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.file

import android.content.Context
import io.bitdrift.capture.commands.IBuiltinCommand
import java.io.File
import kotlin.io.path.Path
import kotlin.io.path.absolute
import kotlin.io.path.relativeToOrNull

internal abstract class FileCommand(
    private val context: Context,
) : IBuiltinCommand {
    override val timeoutMs: Long = 10_000
    override val artifactType: String = "file"

    /** The file at [relativePath] within the cache, the cache itself when null, or null when missing. */
    internal fun subpath(relativePath: String?): File? {
        val cache = context.cacheDir
        if (relativePath == null) {
            return cache
        }

        val path = Path(cache.absolutePath, relativePath)
        if (path.relativeToOrNull(Path(cache.absolutePath)) != null) {
            val file = File(path.absolute().toString())
            try {
                if (file.exists()) {
                    return file
                }
            } catch (_: SecurityException) {
                //
            }
        }
        return null
    }
}
