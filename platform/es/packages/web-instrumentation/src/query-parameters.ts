// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { InstrumentationEvent, QueryParameterCapture } from './types.js';

/** Remove excluded query parameters while preserving the rest of the URL. */
export function filterUrlQuery(
  value: string,
  captureQueryParameters?: QueryParameterCapture,
): string {
  if (captureQueryParameters === true) return value;

  const queryStart = value.indexOf('?');
  const fragmentStart = value.indexOf('#');
  if (queryStart === -1 || (fragmentStart !== -1 && queryStart > fragmentStart))
    return value;

  const beforeQuery = value.slice(0, queryStart);
  const fragment = fragmentStart === -1 ? '' : value.slice(fragmentStart);
  if (!Array.isArray(captureQueryParameters) || !captureQueryParameters.length)
    return beforeQuery + fragment;

  const queryEnd = fragmentStart === -1 ? value.length : fragmentStart;
  const allowedQuery = value
    .slice(queryStart + 1, queryEnd)
    .split('&')
    .filter((parameter) => {
      // The leading '?' preserves a literal '?' inside the parameter name.
      const [name] = new URLSearchParams(`?${parameter}`).keys();
      return name !== undefined && captureQueryParameters.includes(name);
    })
    .join('&');
  return allowedQuery
    ? `${beforeQuery}?${allowedQuery}${fragment}`
    : beforeQuery + fragment;
}

export function filterEventQueryParameters(
  event: InstrumentationEvent,
  captureQueryParameters?: QueryParameterCapture,
): InstrumentationEvent {
  if (captureQueryParameters === true) return event;
  const filterUrl = (url: string) =>
    filterUrlQuery(url, captureQueryParameters);
  switch (event.type) {
    case 'navigation':
      return {
        ...event,
        fromUrl: filterUrl(event.fromUrl),
        toUrl: filterUrl(event.toUrl),
      };
    case 'networkRequest':
      return {
        ...event,
        url: filterUrl(event.url),
        timing:
          typeof event.timing?.name === 'string'
            ? {
                ...event.timing,
                name: filterUrl(event.timing.name),
              }
            : event.timing,
      };
    case 'pageView':
    case 'resourceError':
    case 'webVital':
      return event.url === undefined
        ? event
        : { ...event, url: filterUrl(event.url) };
    case 'longTask': {
      const { attribution } = event;
      if (attribution?.containerSrc === undefined) return event;
      const containerSrc = filterUrl(attribution.containerSrc);
      if (containerSrc === attribution.containerSrc) return event;

      // Native attribution entries serialize fields backed by prototype getters.
      return {
        ...event,
        attribution: {
          ...(attribution.toJSON?.() ?? attribution),
          containerSrc,
        },
      };
    }
    default:
      return event;
  }
}
