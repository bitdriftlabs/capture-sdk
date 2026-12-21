// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { TextEncoder } from 'node:util';
import { startBrowserInstrumentation } from '../src/browser.js';

Object.assign(globalThis, { TextEncoder });

let instrumentation: ReturnType<typeof startBrowserInstrumentation> | undefined;
afterEach(() => {
  instrumentation?.stop();
  jest.restoreAllMocks();
});

function target() {
  const end = jest.fn().mockResolvedValue(undefined);
  const log = jest.fn().mockResolvedValue(undefined);
  return { startSpan: jest.fn(() => ({ id: 'sdk-page', end })), log, end };
}

it('records full startup events with timestamps and page links once the SDK is ready', async () => {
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
          url: '/startup?feature=enabled#section',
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
    instrumentation.stop();
    expect(window.fetch).toBe(mockFetch);
    expect(console.warn).toBe(originalConsole);
    expect(sdk.end).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new ErrorEvent('error', { message: 'after stop' }));
    expect(
      sdk.log.mock.calls.some(
        ([, , fields]) => fields.message === 'after stop',
      ),
    ).toBe(false);
  } finally {
    instrumentation?.stop();
    window.fetch = originalFetch;
  }
});

it('never sends a fetch completed after detach to a new attachment', async () => {
  const originalFetch = window.fetch;
  let finish!: (response: Response) => void;
  window.fetch = jest.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const sdk = target();
    instrumentation = startBrowserInstrumentation();
    const oldRequest = window.fetch('/old-request');
    instrumentation.stop();
    instrumentation = startBrowserInstrumentation();
    await instrumentation.attach(sdk);
    finish({ status: 200, ok: true } as Response);
    await oldRequest;
    expect(
      sdk.log.mock.calls.some(([, name]) => name === 'web_networkRequest'),
    ).toBe(false);
  } finally {
    instrumentation?.stop();
    window.fetch = originalFetch;
  }
});
