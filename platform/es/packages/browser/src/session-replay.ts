// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { Fields } from './types.js';

export const REPLAY_FRAME_BUDGET_MS = 8;

export interface Recording {
  /** Opt in to SDK scheduling. Return an encoded screen or skip this frame. */
  captureFrame?(budgetMs: number): Uint8Array | undefined;
  /** Request a fresh baseline for an explicit session capture. */
  takeSnapshot?(): void;
  flush?(): void;
  stop(): void;
}

export interface ReplayEvent {
  timestamp: number;
  fields: Fields;
}

export interface ReplayEmitter {
  (log: ReplayEvent): void;
  /** Hand off a batch for ordered delivery. Resize receives the space left for replay fields. */
  batch?(
    logs: Iterable<ReplayEvent>,
    bytes: number,
    resize?: (fieldBytes: number) => Iterable<ReplayEvent>,
  ): void;
  /** Maximum size of a single rrweb log, including its envelope and fields. */
  maxLogBytes?: number;
}

/** Recorders can emit their own replay events or supply frames on the SDK timer. */
export type ReplayRecorder = (emit: ReplayEmitter) => Recording;
