// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.webview

/** Controls which query parameters automatic WebView URL fields include. */
sealed interface WebViewQueryParameters {
    /** Omit the query string. */
    data object None : WebViewQueryParameters

    /** Include all query parameters. */
    data object All : WebViewQueryParameters

    /**
     * Include selected query parameters.
     * @property names Case-sensitive, decoded parameter names to capture.
     */
    data class AllowList(
        val names: List<String>,
    ) : WebViewQueryParameters
}
