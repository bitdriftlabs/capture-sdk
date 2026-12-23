// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Resolves the host operating system for mux handshake metadata. Uses browser
 * platform hints with user agent and legacy platform fallbacks, independently
 * of the platform label used for workflow targeting.
 */

interface PlatformSignals {
  userAgentData?: { platform?: string };
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

function parseOs(value: string): string | undefined {
  if (/\b(?:ipados|ipad)\b/i.test(value)) return 'ipados';
  if (/\b(?:ios|iphone|ipod)\b/i.test(value)) return 'ios';
  if (/\b(?:windows|win32|win64)\b/i.test(value)) return 'windows';
  if (/\bandroid\b/i.test(value)) return 'android';
  if (/\b(?:chrome\s?os|cros)\b/i.test(value)) return 'chromeos';
  if (/\b(?:macos|mac os x|macintosh|macintel|darwin)\b/i.test(value))
    return 'macos';
  if (/\blinux\b/i.test(value)) return 'linux';
  return /\b(freebsd|openbsd|netbsd)\b/i.exec(value)?.[1].toLowerCase();
}

export function detectBrowserOs(signals?: PlatformSignals): string {
  const {
    userAgentData,
    userAgent = '',
    platform = '',
    maxTouchPoints = 0,
  } = signals ?? {};
  // iPadOS can report a desktop Mac user agent and legacy platform.
  if (
    platform === 'MacIntel' &&
    maxTouchPoints > 1 &&
    /\bMacintosh\b/.test(userAgent)
  )
    return 'ipados';

  return (
    parseOs(userAgentData?.platform ?? '') ??
    parseOs(userAgent) ??
    parseOs(platform) ??
    'unknown'
  );
}
