// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { startBitdrift } from './inject.js';
import { hostPermission, siteKey } from './sites.js';

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.webNavigation.onCommitted.addListener(
  ({ tabId, frameId, documentId, documentLifecycle, url }) => {
    if (frameId !== 0 || documentLifecycle !== 'active') return;
    void startForDocument(tabId, documentId, new URL(url).hostname).catch(
      () => {
        // A tab can close or navigate away while storage or permissions are checked.
        console.debug(
          'Bitdrift could not inject into the configured document.',
        );
      },
    );
  },
  { url: [{ schemes: ['http', 'https'] }] },
);

async function startForDocument(tabId, documentId, domain) {
  const key = siteKey(domain);
  const { [key]: site } = await chrome.storage.local.get(key);
  if (!site || !(await chrome.permissions.contains(hostPermission(domain))))
    return;

  await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    world: 'MAIN',
    injectImmediately: true,
    func: startBitdrift,
    args: [site.apiKey, site.appId, { entityId: site.entityId }],
  });
}
