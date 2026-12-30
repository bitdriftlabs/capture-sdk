// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { InstrumentationConfig, QueryParameterCapture } from '../../es/packages/web-instrumentation/src/types.js';
import type { AnyBridgeMessage, CustomLogMessage } from './types';

/**
 * Platform-agnostic bridge for communicating with native code.
 * Detects iOS (WKWebView) vs Android (WebView) and routes messages accordingly.
 */

interface AndroidBridge {
    postMessage(message: string): void;
}

interface IOSBridge {
    postMessage(message: unknown): void;
}

declare global {
    interface Window {
        // Extend Window interface for our guard flag
        __bitdriftBridgeInitialized?: boolean;
        // Android bridge
        BitdriftLogger?: AndroidBridge;
        // iOS bridge
        webkit?: {
            messageHandlers?: {
                BitdriftLogger?: IOSBridge;
            };
        };
        // Our global namespace
        bitdrift?: Partial<{
            config: InstrumentationConfig & { captureQueryParameters?: QueryParameterCapture };
            log: {
                (message: AnyBridgeMessage): void;
                (level: CustomLogMessage['level'], message: string, fields: CustomLogMessage['fields']): void;
            };
        }>;
    }
}
