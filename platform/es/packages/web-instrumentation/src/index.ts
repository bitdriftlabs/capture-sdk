// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  bindCollectors,
  type CollectorOptions,
  type EventSink,
} from './collectors.js';
import { initConsoleCapture } from './console-capture.js';
import {
  initErrorMonitoring,
  initPromiseRejectionMonitoring,
} from './error.js';
import { initLongTaskMonitoring } from './long-tasks.js';
import { initNavigationTracking } from './navigation.js';
import { initNetworkInterceptor } from './network.js';
import {
  endPageView,
  getCurrentPageSpanId,
  initPageViewTracking,
  resetPageViews,
} from './page-view.js';
import { initResourceErrorMonitoring } from './resource-errors.js';
import { safeCall } from './safe-call.js';
import { initUserInteractionMonitoring } from './user-interactions.js';
import { initWebVitals } from './web-vitals.js';
import type { InstrumentationConfig } from './types.js';

export type { EventSink } from './collectors.js';
export type {
  InstrumentationConfig,
  InstrumentationEvent,
  InstrumentationEventSanitizer,
  QueryParameterCapture,
} from './types.js';
export { safeCall, truncate } from './safe-call.js';
export { getCurrentPageSpanId } from './page-view.js';
export { sanitizeInstrumentationUrl } from './event-privacy.js';

const installers = {
  capturePageViews: initPageViewTracking,
  captureNetworkRequests: initNetworkInterceptor,
  captureNavigationEvents: (config: InstrumentationConfig) =>
    initNavigationTracking(config.capturePageViews === true),
  captureWebVitals: initWebVitals,
  captureLongTasks: initLongTaskMonitoring,
  captureConsoleLogs: initConsoleCapture,
  captureUserInteractions: initUserInteractionMonitoring,
  captureErrors() {
    safeCall(initResourceErrorMonitoring);
    safeCall(initPromiseRejectionMonitoring);
    safeCall(initErrorMonitoring);
  },
} satisfies Record<
  keyof InstrumentationConfig,
  (config: InstrumentationConfig) => void
>;

export const allCollectors = Object.fromEntries(
  Object.keys(installers).map((name) => [name, true]),
) as Required<InstrumentationConfig>;

export function startInstrumentation(
  config: InstrumentationConfig,
  sink: EventSink,
  options: Omit<CollectorOptions, 'getPageSpanId'> & {
    onInstall?: (collector: keyof InstrumentationConfig) => void;
  } = {},
): { stop: () => void; getPageSpanId: () => string | null } {
  if (typeof window === 'undefined')
    throw new Error('bitdrift instrumentation requires a browser window');
  const { onInstall, ...collectorOptions } = options;
  const dispose = bindCollectors(sink, {
    ...collectorOptions,
    getPageSpanId: getCurrentPageSpanId,
  });
  for (const name of Object.keys(
    installers,
  ) as (keyof InstrumentationConfig)[]) {
    if (!config[name]) continue;
    safeCall(() => installers[name](config));
    safeCall(() => onInstall?.(name));
  }

  let stopped = false;
  return {
    getPageSpanId: () => (stopped ? null : getCurrentPageSpanId()),
    stop() {
      if (stopped) return;
      stopped = true;
      endPageView('unload');
      dispose();
      resetPageViews();
    },
  };
}
