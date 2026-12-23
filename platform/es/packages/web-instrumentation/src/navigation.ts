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
export const initNavigationTracking = (capturePageViews = true): void => {
  safeCall(() => {
    let currentUrl = window.location.href;
    const isActive = isAttachmentActive();

    function navigate(method: 'pushState' | 'replaceState' | 'popstate') {
      const toUrl = window.location.href;
      if (currentUrl === toUrl) return;
      const fromUrl = currentUrl;
      currentUrl = toUrl;
      logNavigation(fromUrl, toUrl, method);
      if (capturePageViews) startPageView(toUrl, 'navigation');
    }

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
        safeCall(() => navigate('pushState'));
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
        safeCall(() => navigate('replaceState'));
      },
    );

    // Listen for popstate (back/forward navigation)
    listen(
      window,
      'popstate',
      makeSafe(() => navigate('popstate')),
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
