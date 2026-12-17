// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Decodes and validates state updates sent by the server. Produces scoped set
 * and clear operations from protobuf values so the SDK can apply them in order
 * and notify the workflow engine.
 */

import type { ClientStateUpdate } from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import { StateScope } from './generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import type { StateValue } from './generated/bitdrift_public/protobuf/state/v1/state_payload_pb.js';

export interface ServerStateChange {
  scope: StateScope;
  key: string;
  value: string | undefined;
}

const supportedScopes = [StateScope.FEATURE_FLAG, StateScope.SYSTEM];

export function isSupportedStateScope(scope: number): boolean {
  return supportedScopes.includes(scope);
}

// Tab state and workflow checkpoints both use "scope:key" identifiers.
export function isStateKey(id: string): boolean {
  return supportedScopes.some((scope) => {
    const prefix = `${scope}:`;
    return id.startsWith(prefix) && id.length > prefix.length;
  });
}

function scalarValue(value: StateValue | undefined): string {
  if (!value) throw new Error('server state value missing');
  const entry = value.valueType;
  switch (entry.case) {
    case 'stringValue':
    case 'intValue':
    case 'boolValue':
      return String(entry.value);
    case 'doubleValue':
      if (Number.isFinite(entry.value)) return String(entry.value);
      break;
    case 'data': {
      const data = entry.value.dataType;
      switch (data.case) {
        case 'stringData':
        case 'intData':
        case 'sintData':
        case 'boolData':
          return String(data.value);
        case 'doubleData':
          if (Number.isFinite(data.value)) return String(data.value);
          break;
      }
      break;
    }
  }
  throw new Error('unsupported server state value');
}

export function parseServerStateUpdates(
  updates: readonly ClientStateUpdate[],
): ServerStateChange[] {
  if (updates.length > 128) throw new Error('server state update limit');
  return updates.map((update) => {
    const entry = update.updateType;
    if (entry.case !== 'setClientState' && entry.case !== 'clearClientState')
      throw new Error('server state update type missing');
    const { scope, stateKey } = entry.value;
    if (!stateKey || stateKey.length > 256 || !isSupportedStateScope(scope))
      throw new Error('unsupported server state scope or key');
    return {
      scope,
      key: stateKey,
      value:
        entry.case === 'setClientState'
          ? scalarValue(entry.value.stateValue)
          : undefined,
    };
  });
}
