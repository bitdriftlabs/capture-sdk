// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import { BufferRouter } from '../src/buffer-config.js';
import {
  ClientApiProto as Api,
  initialize,
  WorkflowProto,
} from '../src/index.js';
import {
  BufferConfigListSchema,
  BufferConfigSchema,
  BufferConfig_BufferFilterSchema,
  LogMatcherSchema,
  LogMatcher_BaseLogMatcherSchema,
  LogMatcher_BaseLogMatcher_TagMatchSchema,
  LogMatcher_BaseLogMatcher_StringMatchType,
} from '../src/generated/bitdrift_public/protobuf/config/v1/config_pb.js';

const storage = (values: Map<string, string>) => ({
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => {
    values.set(key, value);
  },
  removeItem: (key: string) => {
    values.delete(key);
  },
});

function setupBrowser(): (name: string) => void {
  const listeners = new Map<string, Set<() => void>>();
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(new Map()),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(new Map()),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: (name: string, listener: () => void) => {
        const callbacks = listeners.get(name) ?? new Set<() => void>();
        callbacks.add(listener);
        listeners.set(name, callbacks);
      },
      removeEventListener: (name: string, listener: () => void) => {
        listeners.get(name)?.delete(listener);
      },
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: 'entry' },
        entries: () => [{ key: 'entry' }],
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
  return (name) => {
    for (const callback of listeners.get(name) ?? []) callback();
  };
}

function router(): BufferRouter {
  const matcher = create(LogMatcherSchema, {
    matchType: {
      case: 'baseMatcher',
      value: create(LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'tagMatch',
          value: create(LogMatcher_BaseLogMatcher_TagMatchSchema, {
            tagKey: 'route',
            matchType: LogMatcher_BaseLogMatcher_StringMatchType.EXACT,
            matchValue: 'trigger',
          }),
        },
      }),
    },
  });
  return BufferRouter.compile(
    create(BufferConfigListSchema, {
      bufferConfig: [
        create(BufferConfigSchema, {
          id: 'trigger',
          filters: [
            create(BufferConfig_BufferFilterSchema, { filter: matcher }),
          ],
        }),
        create(BufferConfigSchema, { id: 'continuous', type: 1 }),
      ],
    }),
  );
}

function remoteFlush(
  bufferIdList: string[],
  streaming = false,
): Api.ApiResponse {
  return create(Api.ApiResponseSchema, {
    responseType: {
      case: 'flushBuffers',
      value: create(Api.FlushBuffersSchema, {
        bufferIdList,
        streaming: streaming
          ? create(
              WorkflowProto.Workflow_Action_ActionFlushBuffers_StreamingSchema,
              {
                destinationStreamingBufferIds: ['continuous'],
                terminationCriteria: [
                  create(
                    WorkflowProto.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterionSchema,
                    {
                      type: {
                        case: 'logsCount',
                        value: create(
                          WorkflowProto.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterion_LogsCountSchema,
                          { maxLogsCount: 2n },
                        ),
                      },
                    },
                  ),
                ],
              },
            )
          : undefined,
      }),
    },
  });
}

describe('NET-01B/BUF-04 remote buffer flush', () => {
  it('selects committed trigger history and restores a bounded stream after reload', async () => {
    const fire = setupBrowser();
    const diagnostics: string[] = [];
    const options = {
      appId: `remote-flush-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onDiagnostic: (code: string) => diagnostics.push(code),
    };
    let sdk = await initialize(options);
    await sdk.configureWorkflows(
      create(WorkflowProto.WorkflowsConfigurationSchema),
      router(),
    );
    await sdk.log('info', 'old-trigger', { route: 'trigger' });
    await sdk.log('info', 'old-other', { route: 'other' });
    const sessionId = sdk.sessionId;
    const deliver = async (response: Api.ApiResponse) =>
      (
        sdk as unknown as {
          handleTransportResponse(value: Api.ApiResponse): Promise<void>;
        }
      ).handleTransportResponse(response);
    await deliver(remoteFlush(['missing']));
    expect(diagnostics).toContain('remote_flush_failed');
    expect(await sdk.claimCapture()).toBeUndefined();
    await deliver(remoteFlush(['trigger'], true));
    const historical = await sdk.claimCapture();
    expect(historical).toBeDefined();
    expect(historical?.intent).toBeUndefined();
    expect(
      (await sdk.readCapture(historical!)).map((row) => row.message),
    ).toEqual(['old-trigger']);
    await sdk.acknowledgeCapture(historical!.id);

    await sdk.log('info', 'unmatched', { route: 'other' });
    expect(await sdk.claimCapture()).toBeUndefined();
    await sdk.log('info', 'first', { route: 'trigger' });
    const first = await sdk.claimCapture();
    expect((await sdk.readCapture(first!)).map((row) => row.bufferIds)).toEqual(
      [['continuous']],
    );
    await sdk.acknowledgeCapture(first!.id);
    fire('pagehide');
    await sdk.shutdown();

    sdk = await initialize(options);
    expect(sdk.sessionId).toBe(sessionId);
    await sdk.log('info', 'second', { route: 'trigger' });
    const second = await sdk.claimCapture();
    expect(
      (await sdk.readCapture(second!)).map((row) => row.bufferIds),
    ).toEqual([['continuous']]);
    await sdk.acknowledgeCapture(second!.id);
    await sdk.log('info', 'third', { route: 'trigger' });
    expect(await sdk.claimCapture()).toBeUndefined();
    await deliver(remoteFlush(['trigger']));
    const later = await sdk.claimCapture();
    expect((await sdk.readCapture(later!)).map((row) => row.message)).toEqual([
      'old-trigger',
      'third',
    ]);
    await sdk.acknowledgeCapture(later!.id);
    await sdk.shutdown();
  });
});
