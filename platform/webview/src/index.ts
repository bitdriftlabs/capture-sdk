// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
    getCurrentPageSpanId,
    safeCall,
    sanitizeInstrumentationUrl,
    startInstrumentation,
} from '../../es/packages/web-instrumentation/src/index.js';
import { createMessage, initBridge, isAnyBridgeMessage, log, pristine, registerPageViewSpanIdProvider } from './bridge';

/**
 * Main entry point for the Bitdrift WebView SDK.
 * This runs immediately when injected into a WebView.
 */
const init = (config?: Exclude<(typeof window)['bitdrift'], undefined>['config']): void => {
    safeCall(() => {
        // Guard against multiple initializations (e.g., script injected twice)
        if (window.__bitdriftBridgeInitialized) return;
        window.__bitdriftBridgeInitialized = true;

        window.bitdrift = window.bitdrift || {};
        window.bitdrift.config = config;
        const { captureQueryParameters, ...collectors } = config ?? {};

        // Initialize the bridge first
        if (!initBridge()) {
            // Bail if bridge initialization failed (e.g., unsupported platform, or incomplete injection)
            return;
        }

        // Send bridge ready signal immediately
        log(
            createMessage({
                type: 'bridgeReady',
                url: sanitizeInstrumentationUrl(window.location.href, captureQueryParameters),
                instrumentationConfig: window.bitdrift.config,
            }),
        );

        registerPageViewSpanIdProvider(getCurrentPageSpanId);
        startInstrumentation(collectors, (event) => log({ tag: 'bitdrift-webview-sdk', v: 1, ...event }), {
            captureQueryParameters,
            originalConsole: pristine.console,
            ignoreConsole: isAnyBridgeMessage,
            onInstall: (event) => log(createMessage({ type: 'internalAutoInstrumentation', event })),
        });
    });
};

// Run immediately
init(/* @magic __BITDRIFT_WEBVIEW_CONFIG_PLACEHOLDER__ */);
