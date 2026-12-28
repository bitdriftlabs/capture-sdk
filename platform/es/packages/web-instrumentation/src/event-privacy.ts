// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { InstrumentationEvent } from './types.js';

/** Keep relative paths and event names while removing URL details. */
export function sanitizeInstrumentationUrl(value: string): string {
  const [path] = value?.split(/[?#]/, 1) ?? [];
  if (!path) return '';
  try {
    const url = new URL(path, document.baseURI);
    if (['data:', 'blob:', 'javascript:'].includes(url.protocol)) return '';
    if (url.username || url.password) {
      url.username = '';
      url.password = '';
      return url.href;
    }
    return path;
  } catch {
    return '';
  }
}

export function sanitizeEventUrls(
  event: InstrumentationEvent,
): InstrumentationEvent {
  switch (event.type) {
    case 'navigation':
      return {
        ...event,
        fromUrl: sanitizeInstrumentationUrl(event.fromUrl),
        toUrl: sanitizeInstrumentationUrl(event.toUrl),
      };
    case 'networkRequest':
      return {
        ...event,
        url: sanitizeInstrumentationUrl(event.url),
        timing:
          typeof event.timing?.name === 'string'
            ? {
                ...event.timing,
                name: sanitizeInstrumentationUrl(event.timing.name),
              }
            : event.timing,
      };
    case 'pageView':
    case 'resourceError':
    case 'webVital':
      return event.url === undefined
        ? event
        : { ...event, url: sanitizeInstrumentationUrl(event.url) };
    case 'longTask': {
      const { attribution } = event;
      return attribution?.containerSrc === undefined
        ? event
        : {
            ...event,
            attribution: {
              ...attribution,
              containerSrc: sanitizeInstrumentationUrl(
                attribution.containerSrc,
              ),
            },
          };
    }
    default:
      return event;
  }
}
