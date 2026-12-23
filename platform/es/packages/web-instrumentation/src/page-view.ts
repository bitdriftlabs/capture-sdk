// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { emit, createEvent, listen } from './collectors.js';
import { generateId } from './id.js';
import { safeCall, makeSafe } from './safe-call.js';

/** Current page view span ID */
let currentPageSpanId: string | null = null;

/** Most recently ended page view span ID, retained for delayed telemetry such as final Web Vitals. */
let lastPageSpanId: string | null = null;

/** Start time of current page view (epoch ms) */
let pageViewStartTimeMs: number = 0;

/** Page intervals use the same time origin as PerformanceEntry.startTime. */
const pageSpans: { id: string; startTime: number; endTime?: number }[] = [];
const MAX_RETAINED_PAGE_SPANS = 256;

/**
 * Get the current page view span ID.
 * Can be used by other modules to nest their spans/logs under the current page view.
 */
export const getCurrentPageSpanId = (): string | null => {
  return currentPageSpanId;
};

/**
 * Get the active page view span ID, or the most recently ended one when telemetry is reported
 * after the page view lifecycle listener has run.
 */
export const getLatestPageSpanId = (): string | null => {
  return currentPageSpanId ?? lastPageSpanId;
};

/** Find the page view in which a browser performance entry began. */
export const getPageSpanIdAtTime = (startTime: number): string | null => {
  if (!Number.isFinite(startTime) || startTime < 0) {
    return null;
  }

  for (let i = pageSpans.length - 1; i >= 0; i--) {
    const pageSpan = pageSpans[i];
    if (startTime >= pageSpan.startTime) {
      return pageSpan.endTime === undefined || startTime <= pageSpan.endTime
        ? pageSpan.id
        : null;
    }
  }

  return null;
};

/**
 * Start a new page view span.
 * This will end any existing page view span first.
 *
 * For the initial page view, we use performance.timeOrigin as the start time
 * so that web vitals (which are measured from navigation start) fall within
 * the page view span.
 */
export const startPageView = (
  url: string,
  reason: 'initial' | 'navigation' = 'navigation',
): void => {
  safeCall(() => {
    // End previous page view if exists
    if (currentPageSpanId) {
      endPageView('navigation');
    }

    currentPageSpanId = generateId();

    // For initial page view, use navigation start time (performance.timeOrigin)
    // For SPA navigations, use current time
    if (reason === 'initial') {
      pageViewStartTimeMs = Math.round(performance.timeOrigin);
    } else {
      pageViewStartTimeMs = Date.now();
    }

    pageSpans.push({
      id: currentPageSpanId,
      startTime: reason === 'initial' ? 0 : performance.now(),
    });
    if (pageSpans.length > MAX_RETAINED_PAGE_SPANS) {
      pageSpans.shift();
    }

    const message = createEvent({
      type: 'pageView',
      action: 'start',
      spanId: currentPageSpanId,
      url,
      reason,
      // Use our calculated start time, not Date.now()
      timestamp: pageViewStartTimeMs,
    });
    emit(message);
  });
};

/**
 * End the current page view span.
 */
export const endPageView = (
  reason: 'navigation' | 'unload' | 'hidden',
): void => {
  safeCall(() => {
    if (!currentPageSpanId) {
      return;
    }

    const now = Date.now();
    const durationMs = now - pageViewStartTimeMs;
    const currentPageSpan = pageSpans[pageSpans.length - 1];
    if (currentPageSpan?.id === currentPageSpanId) {
      currentPageSpan.endTime = performance.now();
    }

    const message = createEvent({
      type: 'pageView',
      action: 'end',
      spanId: currentPageSpanId,
      url: window.location.href,
      reason,
      durationMs,
      timestamp: now,
    });
    emit(message);

    lastPageSpanId = currentPageSpanId;
    currentPageSpanId = null;
    pageViewStartTimeMs = 0;
  });
};

/**
 * Log a lifecycle event within the current page view.
 */
const logLifecycleEvent = (
  event: 'DOMContentLoaded' | 'load' | 'visibilitychange',
  details?: Record<string, string>,
): void => {
  safeCall(() => {
    const message = createEvent({
      type: 'lifecycle',
      event,
      performanceTime: performance.now(),
      ...details,
    });
    emit(message);
  });
};

/**
 * Initialize page view tracking.
 * This sets up the initial page view and lifecycle event listeners.
 */
export const initPageViewTracking = (): void => {
  safeCall(() => {
    // Start initial page view
    startPageView(window.location.href, 'initial');

    // Track DOMContentLoaded
    if (document.readyState === 'loading') {
      listen(
        document,
        'DOMContentLoaded',
        makeSafe(() => {
          logLifecycleEvent('DOMContentLoaded');
        }),
      );
    } else {
      // Already loaded, log immediately with note
      logLifecycleEvent('DOMContentLoaded');
    }

    // Track window load
    if (document.readyState !== 'complete') {
      listen(
        window,
        'load',
        makeSafe(() => {
          logLifecycleEvent('load');
        }),
      );
    } else {
      // Already loaded
      logLifecycleEvent('load');
    }

    // Track visibility changes
    listen(
      document,
      'visibilitychange',
      makeSafe(() => {
        logLifecycleEvent('visibilitychange', {
          visibilityState: document.visibilityState,
        });

        // End page view when hidden (user switched tabs/apps)
        // This ensures CLS/INP are captured before the page is hidden
        if (document.visibilityState === 'hidden') {
          endPageView('hidden');
        } else if (
          document.visibilityState === 'visible' &&
          !currentPageSpanId
        ) {
          // Resume page view when becoming visible again
          startPageView(window.location.href, 'navigation');
        }
      }),
    );

    // Track page unload
    listen(window, 'pageshow', () => {
      if (document.visibilityState === 'visible' && !currentPageSpanId)
        startPageView(window.location.href, 'navigation');
    });
    listen(
      window,
      'pagehide',
      makeSafe(() => {
        endPageView('unload');
      }),
    );

    // Fallback for browsers that don't support pagehide
    listen(
      window,
      'beforeunload',
      makeSafe(() => {
        endPageView('unload');
      }),
    );
  });
};

export const resetPageViews = (): void => {
  currentPageSpanId = null;
  lastPageSpanId = null;
  pageViewStartTimeMs = 0;
  pageSpans.length = 0;
};
