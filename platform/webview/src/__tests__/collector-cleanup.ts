// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

// The setup hook and dynamically imported collectors must share cleanup across vi.resetModules().
const state = globalThis as typeof globalThis & { __stopWebViewTestCollectors?: () => void };

export function trackCollectorCleanup(cleanup: () => void): void {
    state.__stopWebViewTestCollectors = cleanup;
}

export function clearTestCollectors(): void {
    state.__stopWebViewTestCollectors?.();
    delete state.__stopWebViewTestCollectors;
}
