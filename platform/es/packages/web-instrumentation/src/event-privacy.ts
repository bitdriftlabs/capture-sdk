// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { InstrumentationEvent, QueryParameterCapture } from './types.js';

/** Keep relative paths while removing credentials, fragments, and excluded parameters. */
export function sanitizeInstrumentationUrl(
  value: string,
  captureQueryParameters?: QueryParameterCapture,
): string {
  const withoutFragment = value?.split('#', 1)[0];
  if (!withoutFragment) return '';
  const queryStart = withoutFragment.indexOf('?');
  let path =
    queryStart === -1 ? withoutFragment : withoutFragment.slice(0, queryStart);
  try {
    const url = new URL(path || withoutFragment, document.baseURI);
    if (['data:', 'blob:', 'javascript:'].includes(url.protocol)) return '';
    if (url.username || url.password) {
      url.username = '';
      url.password = '';
      url.search = '';
      path = url.href;
    }

    if (queryStart === -1) return path;
    const query = withoutFragment.slice(queryStart + 1);
    if (!query) return path;
    if (captureQueryParameters === true) return `${path}?${query}`;
    if (
      !Array.isArray(captureQueryParameters) ||
      !captureQueryParameters.length
    )
      return path;

    const allowedQuery = query
      .split('&')
      .filter((parameter) => {
        // Add the leading '?' so a '?' in the parameter name is decoded as part of the name.
        const [name] = new URLSearchParams(`?${parameter}`).keys();
        return name !== undefined && captureQueryParameters.includes(name);
      })
      .join('&');
    return allowedQuery ? `${path}?${allowedQuery}` : path;
  } catch {
    return '';
  }
}

export function sanitizeEventUrls(
  event: InstrumentationEvent,
  captureQueryParameters?: QueryParameterCapture,
): InstrumentationEvent {
  const sanitizeUrl = (url: string) =>
    sanitizeInstrumentationUrl(url, captureQueryParameters);
  switch (event.type) {
    case 'navigation':
      return {
        ...event,
        fromUrl: sanitizeUrl(event.fromUrl),
        toUrl: sanitizeUrl(event.toUrl),
      };
    case 'networkRequest':
      return {
        ...event,
        url: sanitizeUrl(event.url),
        timing:
          typeof event.timing?.name === 'string'
            ? {
                ...event.timing,
                name: sanitizeUrl(event.timing.name),
              }
            : event.timing,
      };
    case 'pageView':
    case 'resourceError':
    case 'webVital':
      return event.url === undefined
        ? event
        : { ...event, url: sanitizeUrl(event.url) };
    case 'longTask': {
      const { attribution } = event;
      return attribution?.containerSrc === undefined
        ? event
        : {
            ...event,
            attribution: {
              ...attribution,
              containerSrc: sanitizeUrl(attribution.containerSrc),
            },
          };
    }
    default:
      return event;
  }
}
