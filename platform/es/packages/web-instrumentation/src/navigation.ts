// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  emit,
  createEvent,
  listen,
  isAttachmentActive,
  patch,
} from './collectors.js';
import { safeCall, makeSafe } from './safe-call.js';
import { startPageView } from './page-view.js';

/**
 * Initialize SPA navigation tracking via History API
 */
export const initNavigationTracking = (): void => {
  safeCall(() => {
    let currentUrl = window.location.href;
    const isActive = isAttachmentActive();

    // Intercept pushState
    const originalPushState = history.pushState;
    patch(
      history,
      'pushState',
      function (
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ): void {
        originalPushState.call(this, data, unused, url);
        if (!isActive()) return;
        safeCall(() => {
          const fromUrl = currentUrl;
          const toUrl = window.location.href;

          if (fromUrl !== toUrl) {
            currentUrl = toUrl;
            logNavigation(fromUrl, toUrl, 'pushState');
            // Start new page view span for SPA navigation
            startPageView(toUrl, 'navigation');
          }
        });
      },
    );

    // Intercept replaceState
    const originalReplaceState = history.replaceState;
    patch(
      history,
      'replaceState',
      function (
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ): void {
        originalReplaceState.call(this, data, unused, url);
        if (!isActive()) return;
        safeCall(() => {
          const fromUrl = currentUrl;
          const toUrl = window.location.href;

          if (fromUrl !== toUrl) {
            currentUrl = toUrl;
            logNavigation(fromUrl, toUrl, 'replaceState');
            // Start new page view span for SPA navigation
            startPageView(toUrl, 'navigation');
          }
        });
      },
    );

    // Listen for popstate (back/forward navigation)
    listen(
      window,
      'popstate',
      makeSafe(() => {
        const fromUrl = currentUrl;
        const toUrl = window.location.href;

        if (fromUrl !== toUrl) {
          currentUrl = toUrl;
          logNavigation(fromUrl, toUrl, 'popstate');
          // Start new page view span for back/forward navigation
          startPageView(toUrl, 'navigation');
        }
      }),
    );
  });
};

const logNavigation = (
  fromUrl: string,
  toUrl: string,
  method: 'pushState' | 'replaceState' | 'popstate',
): void => {
  const message = createEvent({
    type: 'navigation',
    fromUrl,
    toUrl,
    method,
  });
  emit(message);
};
