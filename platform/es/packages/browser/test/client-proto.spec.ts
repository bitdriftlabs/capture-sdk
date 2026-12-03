// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { ClientApiProto as Api } from '../src/index.js';

describe('NET-04 canonical client API envelopes', () => {
  it('round-trips a handshake and upload as separate unframed binary messages', () => {
    const handshake = create(Api.ApiRequestSchema, {
      requestType: {
        case: 'handshake',
        value: create(Api.HandshakeRequestSchema, {
          sdkInstanceId: 'browser-document',
          stateUpdate: create(Api.StateUpdateRequestSchema, {
            startedSessions: [
              create(Api.StateUpdateRequest_StartedSessionSchema, {
                sessionId: 'session-a',
              }),
            ],
          }),
        }),
      },
    });
    const upload = create(Api.ApiRequestSchema, {
      requestType: {
        case: 'logUpload',
        value: create(Api.LogUploadRequestSchema, {
          uploadUuid: 'stable-upload-id',
          bufferUuid: 'browser-buffer',
          protoLogs: [new Uint8Array([1, 2, 3])],
        }),
      },
    });

    const firstMessage = toBinary(Api.ApiRequestSchema, handshake);
    const secondMessage = toBinary(Api.ApiRequestSchema, upload);
    expect(
      fromBinary(Api.ApiRequestSchema, firstMessage).requestType.case,
    ).toBe('handshake');
    expect(
      fromBinary(Api.ApiRequestSchema, secondMessage).requestType.value,
    ).toMatchObject({
      uploadUuid: 'stable-upload-id',
      protoLogs: [new Uint8Array([1, 2, 3])],
    });
  });

  it('decodes configuration responses from the shared wire schema', () => {
    const response = create(Api.ApiResponseSchema, {
      responseType: {
        case: 'configurationUpdate',
        value: create(Api.ConfigurationUpdateSchema, {
          versionNonce: 'version-1',
        }),
      },
    });
    const decoded = fromBinary(
      Api.ApiResponseSchema,
      toBinary(Api.ApiResponseSchema, response),
    );
    expect(decoded.responseType).toMatchObject({
      case: 'configurationUpdate',
      value: { versionNonce: 'version-1' },
    });
  });
});
