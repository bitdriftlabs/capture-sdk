// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { TextEncoder } from 'node:util';
import {
  startBrowserInstrumentation,
  type QueryParameterCapture,
} from '../src/browser.js';

Object.assign(globalThis, { TextEncoder });

let instrumentation: ReturnType<typeof startBrowserInstrumentation> | undefined;
afterEach(async () => {
  await instrumentation?.stop();
  jest.restoreAllMocks();
});

function target() {
  const end = jest.fn().mockResolvedValue(undefined);
  const log = jest.fn().mockResolvedValue(undefined);
  return { startSpan: jest.fn(() => ({ id: 'sdk-page', end })), log, end };
}

it('waits for backpressured telemetry and the page end before SDK shutdown', async () => {
  const sdk = target();
  instrumentation = startBrowserInstrumentation();
  await instrumentation.attach(sdk);
  const recorded: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let closed = false;
  sdk.log.mockImplementation(async (_level, name, fields) => {
    await blocked;
    if (!closed && name === 'web_error') recorded.push(fields.message);
  });
  sdk.end.mockImplementation(async () => {
    if (!closed) recorded.push('page end');
  });

  window.dispatchEvent(new ErrorEvent('error', { message: 'before stop' }));
  const stopped = instrumentation.stop();
  const shutdown = (async () => {
    await stopped;
    closed = true;
  })();
  try {
    expect(instrumentation.stop()).toBe(stopped);
    window.dispatchEvent(new ErrorEvent('error', { message: 'after stop' }));
    await Promise.resolve();
    expect(closed).toBe(false);
  } finally {
    release();
    await shutdown;
  }
  expect(recorded).toEqual(['before stop', 'page end']);
});

it('reserves the resumed page ID before the backpressured start is submitted', async () => {
  let release!: () => void;
  let blocked: Promise<void> | undefined;
  const start = jest.fn().mockResolvedValue(undefined);
  const sdk = {
    ...target(),
    reserveSpan: jest.fn(() => ({
      id: 'resumed-page',
      start,
      end: jest.fn().mockResolvedValue(undefined),
    })),
    async withLogCapacity<T>(submit: () => T): Promise<T> {
      if (blocked) await blocked;
      return submit();
    },
  };
  const visibility = jest
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue('visible');
  instrumentation = startBrowserInstrumentation();
  await instrumentation.attach(sdk);
  expect(instrumentation.getPageSpanId()).toBe('sdk-page');
  blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(instrumentation.getPageSpanId()).toBeUndefined();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(instrumentation.getPageSpanId()).toBe('resumed-page');
    expect(start).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(start).toHaveBeenCalledTimes(1);
});

it('omits query parameters from startup and live URLs', async () => {
  const sdk = target();
  const oldUrl = window.location.href;
  const oldFetch = window.fetch;
  const fetch = jest.fn().mockResolvedValue({ status: 204, ok: true });
  window.fetch = fetch;
  history.replaceState(null, '', '/start?code=private#fragment');
  const ignoreRequest = jest.fn((url: string) => url.startsWith('/telemetry?'));
  try {
    instrumentation = startBrowserInstrumentation({ ignoreRequest });
    await window.fetch('/telemetry?key=private');
    await window.fetch('/api?token=private#fragment');
    window.dispatchEvent(new ErrorEvent('error', { message: 'startup error' }));

    await instrumentation.attach(sdk);
    expect(ignoreRequest).toHaveBeenCalledWith('/telemetry?key=private');
    expect(sdk.startSpan).toHaveBeenCalledWith('web_page_view', {
      fields: {
        url: window.location.origin + '/start#fragment',
        reason: 'initial',
      },
      startTimeMs: expect.any(Number),
    });
    expect(
      sdk.log.mock.calls.filter(
        ([, message]) => message === 'web_networkRequest',
      ),
    ).toEqual([
      [
        'info',
        'web_networkRequest',
        expect.objectContaining({ url: '/api#fragment' }),
        expect.anything(),
      ],
    ]);
    expect(sdk.log).toHaveBeenCalledWith(
      'error',
      'web_error',
      expect.objectContaining({ message: 'startup error' }),
      expect.anything(),
    );
    history.pushState(null, '', '/next?query=private#fragment?route=keep');
    await instrumentation.stop();
    expect(sdk.log).toHaveBeenCalledWith(
      'info',
      'web_navigation',
      expect.objectContaining({
        fromUrl: window.location.origin + '/start#fragment',
        toUrl: window.location.origin + '/next#fragment?route=keep',
      }),
      expect.anything(),
    );
    expect(sdk.end).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        url: window.location.origin + '/next#fragment?route=keep',
      }),
      expect.any(Number),
    );
  } finally {
    await instrumentation?.stop();
    window.fetch = oldFetch;
    history.replaceState(null, '', oldUrl);
  }
});

it.each<{ policy: QueryParameterCapture; expectedQuery: string }>([
  {
    policy: true,
    expectedQuery: '?%70age=2&token=private&page=3&PAGE=4&?page=5&empty=',
  },
  { policy: ['page', 'empty'], expectedQuery: '?%70age=2&page=3&empty=' },
  { policy: [], expectedQuery: '' },
])(
  'uses query policy $policy for page and network URLs',
  async ({ policy, expectedQuery }) => {
    const sdk = target();
    const oldUrl = window.location.href;
    const oldFetch = window.fetch;
    window.fetch = jest.fn().mockResolvedValue({ status: 204, ok: true });
    const queryAndFragment =
      '?%70age=2&token=private&page=3&PAGE=4&?page=5&empty=#fragment';
    history.replaceState(null, '', '/start' + queryAndFragment);

    try {
      instrumentation = startBrowserInstrumentation({
        captureQueryParameters: policy,
      });
      await window.fetch(
        'https://user:secret@example.com/api' + queryAndFragment,
      );
      await window.fetch('/relative?token=private#fragment');
      await window.fetch('/fragment-only#client?route=preview');
      await instrumentation.attach(sdk);

      expect(sdk.startSpan).toHaveBeenCalledWith('web_page_view', {
        fields: {
          url: window.location.origin + '/start' + expectedQuery + '#fragment',
          reason: 'initial',
        },
        startTimeMs: expect.any(Number),
      });
      expect(
        sdk.log.mock.calls
          .filter(([, message]) => message === 'web_networkRequest')
          .map(([, , fields]) => fields.url),
      ).toEqual([
        'https://user:secret@example.com/api' + expectedQuery + '#fragment',
        policy === true
          ? '/relative?token=private#fragment'
          : '/relative#fragment',
        '/fragment-only#client?route=preview',
      ]);
    } finally {
      await instrumentation?.stop();
      window.fetch = oldFetch;
      history.replaceState(null, '', oldUrl);
    }
  },
);

it('records sanitized startup events with timestamps and page links once the SDK is ready', async () => {
  const sdk = target();
  const originalFetch = window.fetch;
  const mockFetch = jest.fn().mockResolvedValue({ status: 200, ok: true });
  window.fetch = mockFetch;
  const originalConsole = jest
    .spyOn(console, 'warn')
    .mockImplementation(() => undefined);
  try {
    instrumentation = startBrowserInstrumentation();
    let finish!: (sdk: ReturnType<typeof target>) => void;
    const attached = instrumentation.attach(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    await window.fetch('/startup?feature=enabled#section');
    now.mockReturnValue(1001);
    window.dispatchEvent(new ErrorEvent('error', { message: 'startup error' }));
    console.warn('startup warning', { details: 'startup args' });
    expect(sdk.log).not.toHaveBeenCalled();

    finish(sdk);
    await attached;
    const startup = sdk.log.mock.calls.filter(([, name]) =>
      ['web_networkRequest', 'web_error', 'web_console'].includes(name),
    );
    expect(startup).toEqual([
      [
        'info',
        'web_networkRequest',
        expect.objectContaining({
          url: '/startup#section',
          _span_parent_id: 'sdk-page',
        }),
        { timestampMs: 1000 },
      ],
      [
        'error',
        'web_error',
        expect.objectContaining({
          message: 'startup error',
          _span_parent_id: 'sdk-page',
        }),
        { timestampMs: 1001 },
      ],
      [
        'warning',
        'web_console',
        expect.objectContaining({
          message: 'startup warning',
          args: ['{"details":"startup args"}'],
        }),
        { timestampMs: 1001 },
      ],
    ]);
    expect(instrumentation.getPageSpanId()).toBe('sdk-page');
    const stopped = instrumentation.stop();
    expect(window.fetch).toBe(mockFetch);
    expect(console.warn).toBe(originalConsole);
    await stopped;
    expect(sdk.end).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new ErrorEvent('error', { message: 'after stop' }));
    expect(
      sdk.log.mock.calls.some(
        ([, , fields]) => fields.message === 'after stop',
      ),
    ).toBe(false);
  } finally {
    await instrumentation?.stop();
    window.fetch = originalFetch;
  }
});

it('drains a live burst in capture order when the SDK has no log capacity', async () => {
  let release!: () => void;
  const capacity = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sdk = {
    ...target(),
    async withLogCapacity<T>(submit: () => T): Promise<T> {
      await capacity;
      return submit();
    },
  };
  instrumentation = startBrowserInstrumentation({
    collectors: {
      capturePageViews: false,
      captureErrors: true,
    },
  });
  await instrumentation.attach(sdk);

  let submitted = 0;
  const delivered = new Promise<void>((resolve) => {
    sdk.log.mockImplementation(() => {
      if (++submitted === 3) resolve();
      return Promise.resolve();
    });
  });
  const now = jest.spyOn(Date, 'now');
  for (const index of [1, 2, 3]) {
    now.mockReturnValue(2000 + index);
    window.dispatchEvent(new ErrorEvent('error', { message: `live-${index}` }));
  }
  await Promise.resolve();
  expect(sdk.log).not.toHaveBeenCalled();
  release();
  await delivered;
  expect(
    sdk.log.mock.calls.map(([, name, fields, options]) => [
      name,
      fields.message,
      options.timestampMs,
    ]),
  ).toEqual([
    ['web_error', 'live-1', 2001],
    ['web_error', 'live-2', 2002],
    ['web_error', 'live-3', 2003],
  ]);
});

it('records navigation without starting page spans when page views are disabled', async () => {
  const sdk = target();
  const originalReplace = history.replaceState;
  const originalUrl = location.href;
  instrumentation = startBrowserInstrumentation({
    collectors: { capturePageViews: false },
  });
  await instrumentation.attach(sdk);
  try {
    const delivered = new Promise<void>((resolve) => {
      sdk.log.mockImplementation(() => {
        if (sdk.log.mock.calls.length === 3) resolve();
        return Promise.resolve();
      });
    });
    history.pushState({}, '', '/pushed');
    history.replaceState({}, '', '/replaced');
    originalReplace.call(history, {}, '', '/back');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await delivered;

    expect(sdk.startSpan).not.toHaveBeenCalled();
    expect(
      sdk.log.mock.calls.map(([, name, fields]) => [name, fields.method]),
    ).toEqual([
      ['web_navigation', 'pushState'],
      ['web_navigation', 'replaceState'],
      ['web_navigation', 'popstate'],
    ]);
  } finally {
    await instrumentation?.stop();
    originalReplace.call(history, {}, '', originalUrl);
  }
});

it('drops late request timing after restart and keeps resources from the first attachment', async () => {
  const originalFetch = window.fetch;
  const originalObserver = window.PerformanceObserver;
  let observeResources!: (
    entries: Partial<PerformanceResourceTiming>[],
  ) => void;
  window.PerformanceObserver = jest.fn(
    (callback: PerformanceObserverCallback) => ({
      observe(options: PerformanceObserverInit) {
        if (options.type !== 'resource') return;
        observeResources = (entries) =>
          callback(
            { getEntries: () => entries } as PerformanceObserverEntryList,
            {} as PerformanceObserver,
          );
      },
      disconnect() {},
    }),
  ) as unknown as typeof PerformanceObserver;
  let finish!: (response: Response) => void;
  window.fetch = jest.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    await jest.isolateModulesAsync(async () => {
      const { startBrowserInstrumentation } = await import('../src/browser.js');
      const now = jest.spyOn(performance, 'now').mockReturnValue(100);
      const setup = { collectors: { captureNetworkRequests: true } };
      const urls = (sdk: ReturnType<typeof target>) =>
        sdk.log.mock.calls
          .filter(([, name]) => name === 'web_networkRequest')
          .map(([, , fields]) => fields.url);
      const resource = (
        name: string,
        startTime: number,
        initiatorType: string,
      ) => ({
        name,
        startTime,
        responseEnd: 400,
        initiatorType,
      });

      const first = target();
      instrumentation = startBrowserInstrumentation(setup);
      await instrumentation.attach(first);
      observeResources([
        resource('https://example.test/preexisting.png', 50, 'img'),
      ]);
      // Resource Timing defers to correlate DOM errors before forwarding.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(urls(first)).toEqual(['https://example.test/preexisting.png']);

      now.mockReturnValue(150);
      const oldRequest = window.fetch('https://example.test/old-request');
      await instrumentation.stop();
      now.mockReturnValue(300);
      const second = target();
      instrumentation = startBrowserInstrumentation(setup);
      await instrumentation.attach(second);
      finish({ status: 200, ok: true } as Response);
      await oldRequest;
      observeResources([
        resource('https://example.test/old-request', 150, 'fetch'),
        resource('https://example.test/old-xhr', 170, 'xmlhttprequest'),
        resource('https://example.test/current.png', 350, 'img'),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(urls(second)).toEqual(['https://example.test/current.png']);
    });
  } finally {
    await instrumentation?.stop();
    window.fetch = originalFetch;
    window.PerformanceObserver = originalObserver;
  }
});

it('captures startup long tasks once and parents new tasks to the restarted page', async () => {
  const originalObserver = window.PerformanceObserver;
  const previousTask = { startTime: 50, duration: 65 };
  let deliverLongTasks!: (entries: Partial<PerformanceEntry>[]) => void;
  window.PerformanceObserver = jest.fn(
    (callback: PerformanceObserverCallback) => ({
      observe(options: PerformanceObserverInit) {
        if (options.type !== 'longtask') return;
        deliverLongTasks = (entries) =>
          callback(
            { getEntries: () => entries } as PerformanceObserverEntryList,
            {} as PerformanceObserver,
          );
        if (options.buffered) deliverLongTasks([previousTask]);
      },
      disconnect() {},
    }),
  ) as unknown as typeof PerformanceObserver;

  try {
    await jest.isolateModulesAsync(async () => {
      const { startBrowserInstrumentation } = await import('../src/browser.js');
      const now = jest.spyOn(performance, 'now').mockReturnValue(100);
      const longTasks = (sdk: ReturnType<typeof target>) =>
        sdk.log.mock.calls
          .filter(([, name]) => name === 'web_longTask')
          .map(([, , fields]) => [fields.startTime, fields._span_parent_id]);

      const first = target();
      instrumentation = startBrowserInstrumentation();
      await instrumentation.attach(first);
      expect(longTasks(first)).toEqual([[50, 'sdk-page']]);
      await instrumentation.stop();

      now.mockReturnValue(300);
      const second = target();
      second.startSpan.mockReturnValue({
        id: 'restarted-page',
        end: second.end,
      });
      instrumentation = startBrowserInstrumentation();
      deliverLongTasks([
        { startTime: 280, duration: 60 },
        { startTime: 350, duration: 70 },
      ]);
      await instrumentation.attach(second);
      expect(longTasks(second)).toEqual([[350, 'restarted-page']]);
    });
  } finally {
    await instrumentation?.stop();
    window.PerformanceObserver = originalObserver;
  }
});

it('prefers init.method over Request.method when intercepting fetch', async () => {
  const sdk = target();
  const oldFetch = window.fetch;
  const oldRequest = globalThis.Request;
  if (typeof globalThis.Request === 'undefined') {
    class FakeRequest {
      url: string;
      method: string;
      constructor(url: string, init?: RequestInit) {
        this.url = url;
        this.method = (init?.method ?? 'GET').toUpperCase();
      }
    }
    globalThis.Request = FakeRequest as unknown as typeof Request;
  }
  window.fetch = jest.fn().mockResolvedValue({ status: 200, ok: true });

  try {
    instrumentation = startBrowserInstrumentation();
    await instrumentation.attach(sdk);

    await window.fetch(
      new Request('https://example.com/override', { method: 'GET' }),
      { method: 'post' },
    );
    await window.fetch(
      new Request('https://example.com/fallback-no-init', { method: 'PUT' }),
    );
    await window.fetch(
      new Request('https://example.com/fallback-init', { method: 'DELETE' }),
      { headers: { 'X-Test': '1' } },
    );

    const methods = sdk.log.mock.calls
      .filter(([, message]) => message === 'web_networkRequest')
      .map(([, , fields]) => [fields.url, fields.method]);

    expect(methods).toEqual([
      ['https://example.com/override', 'POST'],
      ['https://example.com/fallback-no-init', 'PUT'],
      ['https://example.com/fallback-init', 'DELETE'],
    ]);
  } finally {
    await instrumentation?.stop();
    window.fetch = oldFetch;
    globalThis.Request = oldRequest;
  }
});
