// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { fromBinary } from '@bufbuild/protobuf';
import { LogSchema } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import type { BrowserLog, CaptureBatch } from '../src/types.js';
import { encodeCaptureUpload } from '../src/wire.js';

const batch: CaptureBatch = {
  id: 'stable-upload-id',
  triggerSessionId: 'session-a',
  createdAtMs: 100,
  eventIds: ['one', 'two'],
  status: 'pending',
};

function log(id: string, sessionId: string): BrowserLog {
  return {
    id,
    sessionId,
    tabId: `tab-${id}`,
    timestampMs: 1234,
    level: 'warning',
    message: id,
    fields: {
      count: 7,
      ratio: 1.5,
      negative: -2,
      enabled: true,
      nested: { items: ['a', 2] },
    },
    bytes: 100,
  };
}

describe('LOG-01/LOG-02/BUF-06 canonical capture wire encoding', () => {
  it('encodes every public log level with the native payload value', () => {
    const levels = [
      ['trace', 0],
      ['debug', 1],
      ['info', 2],
      ['warning', 3],
      ['error', 4],
      ['critical', 5],
    ] as const;
    const request = encodeCaptureUpload(
      batch,
      levels.map(([level], index) => ({
        ...log(`level-${index}`, 'session-a'),
        level,
      })),
      'buffer-uuid',
    );
    if (request.requestType.case !== 'logUpload')
      throw new Error('missing upload');
    const decoded = request.requestType.value.protoLogs.map((bytes) =>
      fromBinary(LogSchema, bytes),
    );
    expect(
      decoded.map(({ logLevel, message }) => [message?.dataType, logLevel]),
    ).toEqual(
      levels.map(([, value], index) => [
        { case: 'stringData', value: `level-${index}` },
        value,
      ]),
    );
  });

  it('keeps each source session and stable upload ID in a shared capture', () => {
    const request = encodeCaptureUpload(
      batch,
      [
        { ...log('one', 'session-a'), parentSessionId: 'parent-session' },
        { ...log('two', 'session-b'), previousSessionId: 'previous-session' },
      ],
      'buffer-uuid',
    );
    expect(request.requestType.case).toBe('logUpload');
    if (request.requestType.case !== 'logUpload')
      throw new Error('unreachable');
    expect(request.requestType.value.uploadUuid).toBe('stable-upload-id');
    expect(request.requestType.value.bufferUuid).toBe('buffer-uuid');
    const decoded = request.requestType.value.protoLogs.map((bytes) =>
      fromBinary(LogSchema, bytes),
    );
    expect(decoded.map((row) => row.sessionId)).toEqual([
      'session-a',
      'session-b',
    ]);
    expect(decoded.map((row) => row.logLevel)).toEqual([3, 3]);
    expect(decoded.map((row) => row.timestampUnixMicro)).toEqual([
      1234000n,
      1234000n,
    ]);
    expect(
      decoded[0].fields.find((field) => field.key === 'count')?.value?.dataType,
    ).toEqual({ case: 'intData', value: 7n });
    expect(
      decoded[0].fields.find((field) => field.key === 'ratio')?.value?.dataType,
    ).toEqual({ case: 'doubleData', value: 1.5 });
    expect(
      decoded[0].fields.find((field) => field.key === 'negative')?.value
        ?.dataType,
    ).toEqual({ case: 'sintData', value: -2n });
    expect(
      decoded[0].fields.find((field) => field.key === '_bd_browser_event_id')
        ?.value?.dataType,
    ).toEqual({ case: 'stringData', value: 'one' });
    expect(
      decoded[0].fields.find(
        (field) => field.key === '_bd_browser_parent_session_id',
      )?.value?.dataType,
    ).toEqual({ case: 'stringData', value: 'parent-session' });
    expect(
      decoded[1].fields.find(
        (field) => field.key === '_bd_browser_previous_session_id',
      )?.value?.dataType,
    ).toEqual({ case: 'stringData', value: 'previous-session' });
    expect(
      decoded[0].fields.find((field) => field.key === 'nested')?.value?.dataType
        .case,
    ).toBe('mapData');
    const retry = encodeCaptureUpload(
      batch,
      [
        { ...log('one', 'session-a'), parentSessionId: 'parent-session' },
        { ...log('two', 'session-b'), previousSessionId: 'previous-session' },
      ],
      'buffer-uuid',
    );
    if (retry.requestType.case !== 'logUpload') throw new Error('unreachable');
    expect(retry.requestType.value.protoLogs).toEqual(
      request.requestType.value.protoLogs,
    );
  });

  it('attributes every workflow-captured log to its action for session indexing', () => {
    const workflowBatch: CaptureBatch = {
      ...batch,
      intent: {
        type: 'workflow',
        actionIds: ['workflow-flush-action'],
        bufferId: 'buffer-a',
      },
    };
    const request = encodeCaptureUpload(
      workflowBatch,
      [log('one', 'session-a'), log('two', 'session-b')],
      'buffer-uuid',
    );
    if (request.requestType.case !== 'logUpload')
      throw new Error('missing upload');
    const decoded = request.requestType.value.protoLogs.map((bytes) =>
      fromBinary(LogSchema, bytes),
    );
    expect(decoded.map((row) => [row.sessionId, row.actionIds])).toEqual([
      ['session-a', ['workflow-flush-action']],
      ['session-b', ['workflow-flush-action']],
    ]);

    const explicit = encodeCaptureUpload(
      {
        ...batch,
        intent: { type: 'explicit', id: 'manual-capture', bufferId: 'buffer-a' },
      },
      [log('one', 'session-a')],
      'buffer-uuid',
    );
    if (explicit.requestType.case !== 'logUpload')
      throw new Error('missing explicit upload');
    expect(fromBinary(LogSchema, explicit.requestType.value.protoLogs[0]).actionIds).toEqual([]);
  });

  it('encodes null-containing fields as JSON text when the protobuf has no null variant', () => {
    const request = encodeCaptureUpload(
      batch,
      [
        {
          ...log('one', 'session-a'),
          fields: { empty: null, nested: { items: ['a', null, 2] } },
        },
      ],
      'buffer-uuid',
    );
    if (request.requestType.case !== 'logUpload')
      throw new Error('missing upload');
    const fields = fromBinary(
      LogSchema,
      request.requestType.value.protoLogs[0],
    ).fields;
    expect(fields.find((field) => field.key === 'empty')?.value?.dataType).toEqual({
      case: 'stringData',
      value: 'null',
    });
    expect(fields.find((field) => field.key === 'nested')?.value?.dataType).toEqual({
      case: 'stringData',
      value: '{"items":["a",null,2]}',
    });
  });

  it('rejects reserved browser metadata fields', () => {
    expect(() =>
      encodeCaptureUpload(
        batch,
        [
          {
            ...log('one', 'session-a'),
            fields: { _bd_browser_event_id: 'spoofed' },
          },
        ],
        'buffer-uuid',
      ),
    ).toThrow('reserved browser metadata');
  });
});
