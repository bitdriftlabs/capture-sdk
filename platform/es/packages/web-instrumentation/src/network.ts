// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  emit,
  createEvent,
  isAttachmentActive,
  onStop,
  patch,
} from './collectors.js';
import { getCurrentPageSpanId, getPageSpanIdAtTime } from './page-view.js';
import { safeCall, makeSafe } from './safe-call.js';
import type { NetworkRequestMessage } from './types.js';

let requestCounter = 0;
let networkAttached = false;

const generateRequestId = (): string => {
  return `req_${Date.now()}_${++requestCounter}`;
};

/**
 * Track JS-initiated requests to avoid double-logging when PerformanceObserver fires.
 * Maps an absolute URL to recent request completion timestamps.
 */
const jsInitiatedRequests = new Map<string, number[]>();

/**
 * Track URLs logged by the PerformanceObserver to prevent resource-errors from double-logging.
 * Maps URL to the timestamp when it was logged.
 */
const observedResources = new Map<string, number>();

/**
 * Track URLs that failed via DOM error events.
 * Maps URL to error metadata for correlation with PerformanceObserver.
 */
const failedResources = new Map<
  string,
  { timestamp: number; resourceType: string; tagName: string }
>();

/**
 * How long to keep a URL in the deduplication set (ms).
 * PerformanceObserver entries typically arrive within a few hundred ms of completion.
 */
const DEDUP_WINDOW_MS = 5000;

/**
 * Hard cap on deduplication map size. If exceeded, the map is cleared entirely
 * to prevent unbounded memory growth under burst traffic.
 */
const MAP_HARD_CAP = 500;

function resourceUrlKey(url: string): string {
  return safeCall(() => new URL(url, document.baseURI).href) ?? url;
}

/** Match Resource Timing's absolute URLs without changing the logged URL. */
const markAsJsInitiated = (key: string): void => {
  const now = Date.now();
  const completions = jsInitiatedRequests.get(key) ?? [];
  completions.push(now);
  jsInitiatedRequests.delete(key);
  jsInitiatedRequests.set(key, completions.slice(-32));
  if (jsInitiatedRequests.size > MAP_HARD_CAP) {
    const oldest = jsInitiatedRequests.keys().next().value;
    if (oldest !== undefined) jsInitiatedRequests.delete(oldest);
  }
};

const wasJsInitiated = (url: string, entryEndTime: number): boolean => {
  const key = resourceUrlKey(url);
  const completions = jsInitiatedRequests.get(key);
  if (!completions) return false;
  const entryWallTime = performance.timeOrigin + entryEndTime;
  const position = completions.findIndex(
    (timestamp) => Math.abs(entryWallTime - timestamp) < DEDUP_WINDOW_MS,
  );
  if (position < 0) return false;
  completions.splice(position, 1);
  if (!completions.length) jsInitiatedRequests.delete(key);
  return true;
};

/**
 * Mark a URL as having been observed by the PerformanceObserver.
 * This allows resource-errors to skip URLs already logged by the network observer.
 */
const markAsObserved = (url: string): void => {
  observedResources.set(url, Date.now());

  if (observedResources.size > MAP_HARD_CAP) {
    observedResources.clear();
  } else if (observedResources.size > 100) {
    const now = Date.now();
    for (const [key, timestamp] of observedResources.entries()) {
      if (now - timestamp > DEDUP_WINDOW_MS) {
        observedResources.delete(key);
      }
    }
  }
};

/**
 * Check if a URL was recently logged by the network observer.
 * Used by resource-errors to avoid double-logging.
 */
export const wasResourceObserved = (url: string): boolean => {
  const timestamp = observedResources.get(url);
  if (timestamp === undefined) {
    return false;
  }

  const timeDiff = Date.now() - timestamp;
  if (timeDiff < DEDUP_WINDOW_MS) {
    return true;
  }

  // Clean up expired entry
  observedResources.delete(url);
  return false;
};

/**
 * Record a resource failure from DOM error events.
 * Called by resource-errors to correlate with PerformanceObserver.
 */
export const markResourceFailed = (
  url: string,
  resourceType: string,
  tagName: string,
): void => {
  failedResources.set(url, {
    timestamp: Date.now(),
    resourceType,
    tagName,
  });

  if (failedResources.size > MAP_HARD_CAP) {
    failedResources.clear();
  } else if (failedResources.size > 100) {
    const now = Date.now();
    for (const [key, entry] of failedResources.entries()) {
      if (now - entry.timestamp > DEDUP_WINDOW_MS) {
        failedResources.delete(key);
      }
    }
  }
};

/**
 * Check if a resource was reported as failed via DOM error events.
 * Consumes the entry if found (one-time check).
 */
const checkResourceFailed = (
  url: string,
): { failed: boolean; resourceType?: string; tagName?: string } => {
  const entry = failedResources.get(url);
  if (entry && Date.now() - entry.timestamp < DEDUP_WINDOW_MS) {
    failedResources.delete(url);
    return {
      failed: true,
      resourceType: entry.resourceType,
      tagName: entry.tagName,
    };
  }
  return { failed: false };
};

/**
 * Try to get resource timing data for a URL.
 * Uses getEntriesByName for O(1) lookup instead of scanning all entries.
 */
const getResourceTiming = (url: string): NetworkRequestMessage['timing'] => {
  return safeCall(() => {
    if (typeof performance === 'undefined' || !performance.getEntriesByName) {
      return undefined;
    }

    const entries = performance.getEntriesByName(
      url,
      'resource',
    ) as PerformanceResourceTiming[];
    // Return the most recent entry for this URL
    return entries.length > 0
      ? entries[entries.length - 1].toJSON()
      : undefined;
  });
};

/**
 * Intercept fetch requests
 */
const interceptFetch = (): void => {
  safeCall(() => {
    const originalFetch = window.fetch;

    if (!originalFetch) {
      return;
    }

    const isActive = isAttachmentActive();
    patch(
      window,
      'fetch',
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        if (!isActive()) return originalFetch.call(window, input, init);
        const requestId = generateRequestId();
        const startTime = performance.now();
        const parentSpanId = getCurrentPageSpanId() ?? undefined;

        // Extract URL and method safely
        const { url, method } = safeCall(() => {
          let u: string;
          let m: string;
          if (typeof Request !== 'undefined' && input instanceof Request) {
            u = input.url;
            m = init?.method ?? input.method;
          } else {
            u = input.toString();
            m = init?.method ?? 'GET';
          }
          return { url: u, method: m };
        }) ?? { url: '', method: 'GET' };

        // Skip data/blob URLs — they can be megabytes and aren't useful to log
        if (url.startsWith('data:') || url.startsWith('blob:')) {
          return originalFetch.call(window, input, init);
        }

        const timingUrl = resourceUrlKey(url);
        try {
          const response = await originalFetch.call(window, input, init);

          // Log in a safe wrapper - don't let logging errors affect the response
          safeCall(() => {
            if (!isActive()) return;
            const endTime = performance.now();

            // Mark as JS-initiated before logging to prevent PerformanceObserver duplicate
            markAsJsInitiated(timingUrl);

            const message = createEvent({
              type: 'networkRequest',
              parentSpanId,
              requestId,
              method: method.toUpperCase(),
              url,
              statusCode: response.status,
              durationMs: Math.round(endTime - startTime),
              success: response.ok,
              requestType: 'fetch',
              timing: getResourceTiming(timingUrl),
            });

            emit(message);
          });

          return response;
        } catch (error) {
          // Log in a safe wrapper - don't let logging errors affect error propagation
          safeCall(() => {
            if (!isActive()) return;
            const endTime = performance.now();

            // Mark as JS-initiated before logging to prevent PerformanceObserver duplicate
            markAsJsInitiated(timingUrl);

            const message = createEvent({
              type: 'networkRequest',
              parentSpanId,
              requestId,
              method: method.toUpperCase(),
              url,
              statusCode: 0,
              durationMs: Math.round(endTime - startTime),
              success: false,
              error: error instanceof Error ? error.message : String(error),
              requestType: 'fetch',
              timing: getResourceTiming(timingUrl),
            });

            emit(message);
          });

          throw error;
        }
      },
    );
  });
};

/**
 * Intercept XMLHttpRequest
 */
const interceptXHR = (): void => {
  safeCall(() => {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    const isActive = isAttachmentActive();
    const requests = new WeakMap<
      XMLHttpRequest,
      { method: string; url: string; timingUrl: string; requestId: string }
    >();
    patch(
      XMLHttpRequest.prototype,
      'open',
      function (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async: boolean = true,
        username?: string | null,
        password?: string | null,
      ): void {
        if (isActive())
          safeCall(() => {
            requests.delete(this);
            const urlStr = url.toString();
            if (urlStr.startsWith('data:') || urlStr.startsWith('blob:'))
              return;
            requests.set(this, {
              method: method.toUpperCase(),
              url: urlStr,
              timingUrl: resourceUrlKey(urlStr),
              requestId: generateRequestId(),
            });
          });
        originalOpen.call(this, method, url, async, username, password);
      },
    );

    patch(
      XMLHttpRequest.prototype,
      'send',
      function (
        this: XMLHttpRequest,
        body?: Document | XMLHttpRequestBodyInit | null,
      ): void {
        const xhr = this;
        const info = isActive() ? requests.get(xhr) : undefined;

        if (!info) {
          originalSend.call(this, body);
          return;
        }

        const startTime = performance.now();
        const parentSpanId = getCurrentPageSpanId() ?? undefined;

        const handleComplete = makeSafe((): void => {
          removeListeners();
          if (!isActive()) return;
          const endTime = performance.now();

          // Mark as JS-initiated before logging to prevent PerformanceObserver duplicate
          markAsJsInitiated(info.timingUrl);

          const message = createEvent({
            type: 'networkRequest',
            parentSpanId,
            requestId: info.requestId,
            method: info.method,
            url: info.url,
            statusCode: xhr.status,
            durationMs: Math.round(endTime - startTime),
            success: xhr.status >= 200 && xhr.status < 400,
            requestType: 'xmlhttprequest',
            timing: getResourceTiming(info.timingUrl),
          });

          emit(message);
        });

        const handleError = makeSafe((): void => {
          removeListeners();
          if (!isActive()) return;
          const endTime = performance.now();

          // Mark as JS-initiated before logging to prevent PerformanceObserver duplicate
          markAsJsInitiated(info.timingUrl);

          const message = createEvent({
            type: 'networkRequest',
            parentSpanId,
            requestId: info.requestId,
            method: info.method,
            url: info.url,
            statusCode: 0,
            durationMs: Math.round(endTime - startTime),
            success: false,
            error: 'Network error',
            requestType: 'xmlhttprequest',
          });

          emit(message);
        });

        const removeListeners = () => {
          xhr.removeEventListener('load', handleComplete);
          xhr.removeEventListener('error', handleError);
          xhr.removeEventListener('abort', handleError);
          xhr.removeEventListener('timeout', handleError);
        };
        xhr.addEventListener('load', handleComplete);
        xhr.addEventListener('error', handleError);
        xhr.addEventListener('abort', handleError);
        xhr.addEventListener('timeout', handleError);

        try {
          originalSend.call(this, body);
        } catch (error) {
          removeListeners();
          throw error;
        }
      },
    );
  });
};

/**
 * Initialize PerformanceObserver to capture browser-initiated resource loads
 * (images, CSS, scripts, etc.) that weren't made via JS fetch/XHR.
 */
const initResourceObserver = (minimumStartTime: number): void => {
  if (typeof PerformanceObserver === 'undefined') {
    return;
  }

  try {
    const isActive = isAttachmentActive();
    const observer = new PerformanceObserver(
      makeSafe((list) => {
        const entries = list.getEntries() as PerformanceResourceTiming[];

        // Defer processing to allow any pending DOM error events to fire first.
        // DOM error events are synchronous, but we can't guarantee they've been
        // dispatched before PerformanceObserver fires across all browsers.
        // queueMicrotask ensures we run after the current task completes.
        queueMicrotask(
          makeSafe(() => {
            if (!isActive()) return;
            for (const resourceEntry of entries) {
              safeCall(() => {
                if (resourceEntry.startTime < minimumStartTime) return;

                // Skip if this was already captured via fetch/XHR interception
                if (
                  ['fetch', 'xmlhttprequest'].includes(
                    resourceEntry.initiatorType,
                  ) &&
                  wasJsInitiated(resourceEntry.name, resourceEntry.responseEnd)
                ) {
                  return;
                }

                // Skip data URLs and blob URLs (usually internal/generated)
                if (
                  resourceEntry.name.startsWith('data:') ||
                  resourceEntry.name.startsWith('blob:')
                ) {
                  return;
                }

                const durationMs = Math.round(
                  resourceEntry.responseEnd - resourceEntry.startTime,
                );

                // responseStatus is not supported in Safari (as of 2025)
                const statusCode =
                  (
                    resourceEntry as PerformanceResourceTiming & {
                      responseStatus?: number;
                    }
                  ).responseStatus ?? 0;

                // Determine success based on HTTP status code when available.
                // If statusCode > 0, use it directly (200-399 = success).
                // If statusCode = 0 (unsupported browser like Safari):
                //   - Check if the DOM error handler reported this URL as failed.
                //   - By deferring with queueMicrotask, we ensure synchronous error
                //     handlers have had a chance to call markResourceFailed().
                //   - If not found in failed set, assume success since no error was reported.
                const failureInfo =
                  statusCode === 0
                    ? checkResourceFailed(resourceEntry.name)
                    : { failed: false };
                const success =
                  statusCode > 0
                    ? statusCode >= 200 && statusCode < 400
                    : !failureInfo.failed;

                const message = createEvent({
                  type: 'networkRequest',
                  parentSpanId:
                    getPageSpanIdAtTime(resourceEntry.startTime) ?? undefined,
                  requestId: generateRequestId(),
                  method: 'GET', // Browser resource loads are typically GET
                  url: resourceEntry.name,
                  statusCode,
                  durationMs,
                  success,
                  requestType: resourceEntry.initiatorType,
                  timing: resourceEntry.toJSON?.() ?? resourceEntry,
                });

                // Mark as observed so resource-errors doesn't double-log
                markAsObserved(resourceEntry.name);

                emit(message);
              });
            }
          }),
        );
      }),
    );

    observer.observe({ type: 'resource', buffered: false });
    onStop(() => observer.disconnect());
  } catch (_error) {
    // TODO (Jackson): Log internal warning: PerformanceObserver not supported or resource type not available
  }
};

/**
 * Initialize network interception for both fetch and XHR,
 * plus PerformanceObserver for browser-initiated resources.
 */
export const initNetworkInterceptor = (): void => {
  // The first attachment can see resources already loading at startup. After
  // a restart, a new observer also receives completions from older attachments.
  const minimumStartTime = networkAttached ? performance.now() : 0;
  networkAttached = true;
  interceptFetch();
  interceptXHR();
  initResourceObserver(minimumStartTime);
  onStop(() => {
    jsInitiatedRequests.clear();
    observedResources.clear();
    failedResources.clear();
  });
};
