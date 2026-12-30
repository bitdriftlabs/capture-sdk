// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { MetricType } from 'web-vitals';

export interface InstrumentationConfig {
  captureConsoleLogs?: boolean;
  captureErrors?: boolean;
  captureNetworkRequests?: boolean;
  captureNavigationEvents?: boolean;
  capturePageViews?: boolean;
  captureWebVitals?: boolean;
  captureLongTasks?: boolean;
  captureUserInteractions?: boolean;
}

/** Capture all query parameters, only the listed names, or none. */
export type QueryParameterCapture = boolean | readonly string[];

type ResourceTiming = Omit<
  PerformanceResourceTiming,
  'toJSON' | 'serverTiming'
> & {
  serverTiming?: PerformanceResourceTiming['serverTiming'];
};

interface InstrumentationEventBase {
  timestamp: number;
  parentSpanId?: string;
}

/**
 * Core Web Vitals and other performance metrics
 */
export interface WebVitalMessage extends InstrumentationEventBase {
  type: 'webVital';
  metric: MetricType;
  url?: string;
}

/**
 * Network request captured via fetch/XHR interception
 */
export interface NetworkRequestMessage extends InstrumentationEventBase {
  type: 'networkRequest';
  /** Unique identifier for correlating start/end */
  requestId: string;
  /** HTTP method */
  method: string;
  /** Request URL */
  url: string;
  /** HTTP status code (0 if request failed) */
  statusCode: number;
  /** Request duration in milliseconds */
  durationMs: number;
  /** Whether the request succeeded */
  success: boolean;
  /** Error message if request failed */
  error?: string;
  /** Request type: 'fetch' | 'xhr' */
  requestType: PerformanceResourceTiming['initiatorType'];
  /** Resource timing data if available */
  timing?: ResourceTiming;
}

/**
 * Detailed timing from Resource Timing API
 */
export interface ResourceTimingData {
  /** DNS lookup time */
  dnsMs?: number;
  /** TCP connection time */
  connectMs?: number;
  /** TLS handshake time */
  tlsMs?: number;
  /** Time to first byte */
  ttfbMs?: number;
  /** Response download time */
  downloadMs?: number;
  /** Total transfer size in bytes */
  transferSize?: number;
}

/**
 * SPA navigation event via History API
 */
export interface NavigationMessage extends InstrumentationEventBase {
  type: 'navigation';
  /** Previous URL */
  fromUrl: string;
  /** New URL */
  toUrl: string;
  /** Navigation method: 'pushState' | 'replaceState' | 'popstate' */
  method: 'pushState' | 'replaceState' | 'popstate';
}

/**
 * JavaScript error captured
 */
export interface ErrorMessage extends InstrumentationEventBase {
  type: 'error';
  /** Error name (e.g., "TypeError", "ReferenceError") */
  name: string;
  /** Error message */
  message?: string;
}

/**
 * Page view span for grouping events within a page session
 */
export interface PageViewMessage extends InstrumentationEventBase {
  type: 'pageView';
  /** Action: start or end of page view */
  action: 'start' | 'end';
  /** Unique span ID for this page view */
  spanId: string;
  /** URL of the page */
  url: string;
  /** Reason for the page view event */
  reason: 'initial' | 'navigation' | 'unload' | 'hidden';
  /** Duration of page view in ms (only on end) */
  durationMs?: number;
}

/**
 * Lifecycle events within a page view
 */
export interface LifecycleMessage extends InstrumentationEventBase {
  type: 'lifecycle';
  /** Lifecycle event type */
  event: 'DOMContentLoaded' | 'load' | 'visibilitychange';
  /** Performance time when event occurred */
  performanceTime: number;
  /** Visibility state (for visibilitychange) */
  visibilityState?: string;
}

/**
 * Long task detected (blocking main thread > 50ms)
 */
export interface LongTaskMessage extends InstrumentationEventBase {
  type: 'longTask';
  /** Duration of the long task in ms */
  durationMs: number;
  /** Start time relative to navigation start */
  startTime: number;
  /** Attribution data for the long task */
  attribution?: {
    name?: string;
    containerType?: string;
    containerSrc?: string;
    containerId?: string;
    containerName?: string;
  };
}

/**
 * Resource loading failure (images, scripts, stylesheets, etc.)
 */
export interface ResourceErrorMessage extends InstrumentationEventBase {
  type: 'resourceError';
  /** Type of resource that failed */
  resourceType: string;
  /** URL of the failed resource */
  url: string;
  /** Tag name of the element */
  tagName: string;
}

/**
 * Console message captured
 */
export interface ConsoleMessage extends InstrumentationEventBase {
  type: 'console';
  /** Console method: log, warn, error, info, debug, trace */
  level: 'log' | 'warn' | 'error' | 'info' | 'debug' | 'trace';
  /** Console message content */
  message: string;
  /** Additional arguments passed to console */
  args?: string[];
}

/**
 * Unhandled promise rejection
 */
export interface PromiseRejectionMessage extends InstrumentationEventBase {
  type: 'promiseRejection';
  /** Rejection reason/message */
  reason?: string;
}

/**
 * User interaction event
 */
export interface UserInteractionMessage extends InstrumentationEventBase {
  type: 'userInteraction';
  /** Interaction type */
  interactionType: 'click' | 'rageClick';
  /** Target element tag name */
  tagName: string;
  /** Target element ID if present */
  elementId?: string;
  /** Target element classes */
  className?: string;
  /** Text content (truncated) */
  textContent?: string;
  /** Whether the element is typically clickable */
  isClickable: boolean;
  /** Click count (for rage clicks) */
  clickCount?: number;
  /** Time window for rage clicks in ms */
  timeWindowMs?: number;
  /** Actual duration of the rage click time window in ms */
  duration?: number;
}

export type InstrumentationEventSanitizer = (
  event: InstrumentationEvent,
) => InstrumentationEvent | undefined;

export type InstrumentationEvent =
  | WebVitalMessage
  | NetworkRequestMessage
  | NavigationMessage
  | PageViewMessage
  | LifecycleMessage
  | ErrorMessage
  | LongTaskMessage
  | ResourceErrorMessage
  | ConsoleMessage
  | PromiseRejectionMessage
  | UserInteractionMessage;
