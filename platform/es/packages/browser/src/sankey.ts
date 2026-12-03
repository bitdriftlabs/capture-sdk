// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Derives the stable ID used to identify a Sankey path in uploads and metrics.
 * Uses the same node encoding and SHA-256 digest as the native client.
 */

/** Native hashes the concatenated UTF-8 node values without separators. */
export async function sankeyPathId(nodes: readonly string[]): Promise<string> {
  const bytes = new TextEncoder().encode(nodes.join(''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('');
}
