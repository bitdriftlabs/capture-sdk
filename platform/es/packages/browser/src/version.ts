// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Implements the native SDK's version ordering for workflow predicates.
 * Compares version components using the workflow contract, including version
 * strings that do not follow standard semantic versioning.
 */

/** Mirrors shared-core/bd-log-matcher/src/version.rs, including non-semver ordering. */
export function compareVersions(left: string, right: string): number {
  const a = segments(left);
  const b = segments(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const comparison = compareSegment(a[index] ?? 0, b[index] ?? 0);
    if (comparison !== 0) return comparison;
  }
  return 0;
}

function segments(version: string): Array<number | string> {
  const core = version.split('-')[0].split('+')[0];
  return core.split('.').map((segment) => {
    if (!/^\+?\d+$/.test(segment)) return segment;
    const parsed = Number(segment);
    return Number.isInteger(parsed) && parsed <= 0xffffffff ? parsed : segment;
  });
}

function compareSegment(left: number | string, right: number | string): number {
  if (typeof left === 'number' && typeof right === 'number')
    return Math.sign(left - right);
  return compareUtf8(String(left), String(right));
}

function compareUtf8(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return Math.sign(a[index] - b[index]);
  }
  return Math.sign(a.length - b.length);
}
