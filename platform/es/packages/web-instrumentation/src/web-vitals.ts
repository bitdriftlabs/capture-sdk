// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  onLCP,
  onCLS,
  onINP,
  onFCP,
  onTTFB,
  type MetricType,
} from 'web-vitals';
import { emit, createEvent, collectorOptions, onStop } from './collectors.js';
import { filterUrlQuery } from './query-parameters.js';
import { safeCall, makeSafe } from './safe-call.js';
import type { QueryParameterCapture } from './types.js';
import {
  getCurrentPageSpanId,
  getLatestPageSpanId,
  getPageSpanIdAtTime,
} from './page-view.js';

const MAX_RETAINED_METRIC_PARENTS = 512;
let report: ((metric: MetricType) => void) | undefined;
let installed = false;

type NotRestoredReasons = {
  url?: string | null;
  src?: string | null;
  children?: readonly NotRestoredReasons[] | null;
  toJSON?: () => NotRestoredReasons;
};

function filterNotRestoredReasons(
  entry: NotRestoredReasons,
  captureQueryParameters?: QueryParameterCapture,
): NotRestoredReasons {
  // Navigation timing snapshots can still contain native, prototype-backed entries.
  const snapshot = { ...(entry.toJSON?.() ?? entry) };
  if (typeof snapshot.url === 'string')
    snapshot.url = filterUrlQuery(snapshot.url, captureQueryParameters);
  if (typeof snapshot.src === 'string')
    snapshot.src = filterUrlQuery(snapshot.src, captureQueryParameters);
  if (snapshot.children) {
    snapshot.children = snapshot.children.map((child) =>
      filterNotRestoredReasons(child, captureQueryParameters),
    );
  }
  return snapshot;
}

export const makeCloneableMetric = (
  metric: MetricType,
  captureQueryParameters?: QueryParameterCapture,
): MetricType => {
  const { entries, ...rest } = metric;
  // The Metric object from web-vitals contains some cloneable properties, namely PerformanceResourceTiming instances, which have circular references and non-enumerable properties that cause issues when we try to serialize the metric to send it across the native bridge. To work around this, we create a shallow clone of the metric object that only includes the enumerable properties, which are sufficient for our use case.
  return {
    ...rest,
    entries: metric.entries.map((entry) => {
      const snapshot = entry.toJSON();
      if (
        (entry.entryType === 'resource' || entry.entryType === 'navigation') &&
        typeof snapshot.name === 'string'
      ) {
        snapshot.name = filterUrlQuery(snapshot.name, captureQueryParameters);
      }
      if (typeof snapshot.url === 'string') {
        snapshot.url = filterUrlQuery(snapshot.url, captureQueryParameters);
      }
      if (
        entry.entryType === 'navigation' &&
        snapshot.notRestoredReasons &&
        captureQueryParameters !== true
      ) {
        snapshot.notRestoredReasons = filterNotRestoredReasons(
          snapshot.notRestoredReasons,
          captureQueryParameters,
        );
      }
      return snapshot;
    }),
  };
};

/**
 * Initialize Core Web Vitals monitoring using the web-vitals library.
 * Reports: LCP, CLS, INP, FCP, TTFB
 */
export const initWebVitals = (): void => {
  safeCall(() => {
    // Metrics without entries still belong to the document in which monitoring began.
    const initialPageSpanId = getCurrentPageSpanId();
    const metricParentSpanIds = new Map<string, string>();
    const minimumStartTime = installed ? performance.now() : undefined;

    report = makeSafe((metric: MetricType): void => {
      // The shared observers may still report work from before this attachment.
      // Without entries, a metric cannot be dated after a restart.
      if (
        minimumStartTime !== undefined &&
        (!metric.entries.length ||
          metric.entries.some((entry) => entry.startTime < minimumStartTime))
      )
        return;

      let parentSpanId = metricParentSpanIds.get(metric.id) ?? null;
      if (!parentSpanId) {
        const firstEntry = metric.entries[0];
        parentSpanId = firstEntry
          ? getPageSpanIdAtTime(firstEntry.startTime)
          : metric.navigationType === 'back-forward-cache'
            ? getLatestPageSpanId()
            : initialPageSpanId;

        if (parentSpanId) {
          metricParentSpanIds.set(metric.id, parentSpanId);
          if (metricParentSpanIds.size > MAX_RETAINED_METRIC_PARENTS) {
            const oldestMetricId = metricParentSpanIds.keys().next().value;
            if (oldestMetricId) {
              metricParentSpanIds.delete(oldestMetricId);
            }
          }
        }
      }
      const message = createEvent({
        type: 'webVital',
        metric: makeCloneableMetric(
          metric,
          collectorOptions()?.captureQueryParameters,
        ),
        ...(parentSpanId && { parentSpanId }),
        url: `${window.location.origin}${window.location.pathname}${window.location.search}`,
      });
      emit(message);
    });

    onStop(() => {
      report = undefined;
    });
    // web-vitals installs document-lifetime observers without exposing teardown.
    if (installed) return;
    installed = true;
    const reportMetric = (metric: MetricType) => report?.(metric);

    // Report all Core Web Vitals
    // Using reportAllChanges: false (default) to get final values
    onLCP(reportMetric);
    onCLS(reportMetric);
    onINP(reportMetric);
    onFCP(reportMetric);
    onTTFB(reportMetric);
  });
};
