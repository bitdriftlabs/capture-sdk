// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { bindCollectors } from '../../../es/packages/web-instrumentation/src/collectors.js';
import { getCurrentPageSpanId, resetPageViews } from '../../../es/packages/web-instrumentation/src/page-view.js';
import { isAnyBridgeMessage, log, pristine, registerPageViewSpanIdProvider } from '../bridge';
import { trackCollectorCleanup } from './collector-cleanup';

registerPageViewSpanIdProvider(getCurrentPageSpanId);
const stop = bindCollectors((event) => log({ tag: 'bitdrift-webview-sdk', v: 1, ...event }), {
    getPageSpanId: getCurrentPageSpanId,
    ignoreConsole: isAnyBridgeMessage,
    originalConsole: pristine.console,
});
trackCollectorCleanup(() => {
    stop();
    resetPageViews();
});

export * from '../../../es/packages/web-instrumentation/src/console-capture.js';
export * from '../../../es/packages/web-instrumentation/src/error.js';
export * from '../../../es/packages/web-instrumentation/src/long-tasks.js';
export * from '../../../es/packages/web-instrumentation/src/navigation.js';
export * from '../../../es/packages/web-instrumentation/src/network.js';
export * from '../../../es/packages/web-instrumentation/src/page-view.js';
export * from '../../../es/packages/web-instrumentation/src/resource-errors.js';
export * from '../../../es/packages/web-instrumentation/src/user-interactions.js';
export * from '../../../es/packages/web-instrumentation/src/web-vitals.js';
