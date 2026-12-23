// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.webkit.WebView

// Keep the call site in the app variant so the Capture Gradle plugin instruments it.
internal fun loadWebViewTestPage(
    webView: WebView,
    url: String,
) {
    webView.loadUrl(url)
}
