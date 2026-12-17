// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import {
  ClientStateUpdateSchema,
  ClientStateUpdate_ClearClientStateSchema,
  ClientStateUpdate_SetClientStateSchema,
} from '../src/generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import {
  DataSchema,
  MapDataSchema,
} from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import { StateValueSchema } from '../src/generated/bitdrift_public/protobuf/state/v1/state_payload_pb.js';
import { parseServerStateUpdates } from '../src/server-state.js';

describe('ID-03/WF-04 server-pushed state', () => {
  it('parses scalar set and clear updates while preserving order', () => {
    expect(
      parseServerStateUpdates([
        create(ClientStateUpdateSchema, {
          updateType: {
            case: 'setClientState',
            value: create(ClientStateUpdate_SetClientStateSchema, {
              scope: StateScope.FEATURE_FLAG,
              stateKey: 'experiment',
              stateValue: create(StateValueSchema, {
                valueType: { case: 'stringValue', value: 'enabled' },
              }),
            }),
          },
        }),
        create(ClientStateUpdateSchema, {
          updateType: {
            case: 'setClientState',
            value: create(ClientStateUpdate_SetClientStateSchema, {
              scope: StateScope.SYSTEM,
              stateKey: 'known_entity',
              stateValue: create(StateValueSchema, {
                valueType: {
                  case: 'data',
                  value: create(DataSchema, {
                    dataType: { case: 'boolData', value: true },
                  }),
                },
              }),
            }),
          },
        }),
        create(ClientStateUpdateSchema, {
          updateType: {
            case: 'clearClientState',
            value: create(ClientStateUpdate_ClearClientStateSchema, {
              scope: StateScope.FEATURE_FLAG,
              stateKey: 'experiment',
            }),
          },
        }),
      ]),
    ).toEqual([
      { scope: StateScope.FEATURE_FLAG, key: 'experiment', value: 'enabled' },
      { scope: StateScope.SYSTEM, key: 'known_entity', value: 'true' },
      { scope: StateScope.FEATURE_FLAG, key: 'experiment', value: undefined },
    ]);
  });

  it('rejects unsupported scopes and compound values before applying a batch', () => {
    const invalidScope = create(ClientStateUpdateSchema, {
      updateType: {
        case: 'clearClientState',
        value: create(ClientStateUpdate_ClearClientStateSchema, {
          scope: 2 as StateScope, // Reserved by the shared API.
          stateKey: 'private',
        }),
      },
    });
    expect(() => parseServerStateUpdates([invalidScope])).toThrow(
      'unsupported server state scope',
    );
    const compound = create(ClientStateUpdateSchema, {
      updateType: {
        case: 'setClientState',
        value: create(ClientStateUpdate_SetClientStateSchema, {
          scope: StateScope.FEATURE_FLAG,
          stateKey: 'compound',
          stateValue: create(StateValueSchema, {
            valueType: {
              case: 'data',
              value: create(DataSchema, {
                dataType: {
                  case: 'mapData',
                  value: create(MapDataSchema, { entries: {} }),
                },
              }),
            },
          }),
        }),
      },
    });
    expect(() => parseServerStateUpdates([compound])).toThrow(
      'unsupported server state value',
    );
  });
});
