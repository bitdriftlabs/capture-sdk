// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { emit, createEvent, onStop, isAttachmentActive } from './collectors.js';
import { makeSafe, safeCall } from './safe-call.js';

let hasObservedLongTasks = false;

/**
 * Initialize long task monitoring using PerformanceObserver.
 * Long tasks are tasks that block the main thread for > 50ms.
 */
export const initLongTaskMonitoring = (): void => {
  if (typeof PerformanceObserver === 'undefined') {
    return;
  }

  try {
    const isActive = isAttachmentActive();
    // Keep startup history on the first attachment. On restart, also exclude
    // tasks that began before this attachment but are delivered live.
    const buffered = !hasObservedLongTasks;
    const minimumStartTime = buffered ? 0 : performance.now();
    const observer = new PerformanceObserver(
      makeSafe((list) => {
        if (!isActive()) return;
        for (const entry of list.getEntries()) {
          if (entry.startTime < minimumStartTime) continue;
          safeCall(() => {
            const taskEntry = entry as PerformanceEntry & {
              attribution?: {
                name?: string;
                containerType?: string;
                containerSrc?: string;
                containerId?: string;
                containerName?: string;
              }[];
            };

            const attribution = taskEntry.attribution?.[0];

            const message = createEvent({
              type: 'longTask',
              durationMs: entry.duration,
              startTime: entry.startTime,
              attribution: attribution,
            });
            emit(message);
          });
        }
      }),
    );

    observer.observe({ type: 'longtask', buffered });
    hasObservedLongTasks = true;
    onStop(() => observer.disconnect());
  } catch {
    // Long task observer not supported
  }
};
