// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Verifies mux OS metadata inference for browsers with platform hints, browsers
 * with legacy signals, and iPadOS devices that present a desktop user agent.
 */
import { detectBrowserOs } from '../src/operating-system.js';

describe('NET-04 host operating system metadata', () => {
  it.each([
    ['Windows', 'windows'],
    ['macOS', 'macos'],
    ['Android', 'android'],
    ['iOS', 'ios'],
    ['Chrome OS', 'chromeos'],
    ['Linux', 'linux'],
  ])('uses the reported %s platform hint', (platform, expected) => {
    expect(
      detectBrowserOs({
        userAgentData: { platform },
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      }),
    ).toBe(expected);
  });

  it.each([
    ['Mozilla/5.0 (Linux; Android 10; K)', 'android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'ios'],
    ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 'ipados'],
    ['Mozilla/5.0 (X11; CrOS x86_64 16000.0.0)', 'chromeos'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'macos'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'windows'],
  ])(
    'uses the user agent when a platform hint is unavailable',
    (userAgent, expected) => {
      expect(detectBrowserOs({ userAgent })).toBe(expected);
    },
  );

  it('recognizes desktop mode on iPadOS', () => {
    expect(
      detectBrowserOs({
        platform: 'MacIntel',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        maxTouchPoints: 5,
      }),
    ).toBe('ipados');
  });

  it('falls back to the legacy platform or reports unknown', () => {
    expect(detectBrowserOs({ platform: 'Win32' })).toBe('windows');
    expect(detectBrowserOs({ platform: 'Linux x86_64' })).toBe('linux');
    expect(detectBrowserOs({ platform: 'Other' })).toBe('unknown');
    expect(detectBrowserOs()).toBe('unknown');
  });
});
