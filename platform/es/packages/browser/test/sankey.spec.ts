// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  ApiResponseSchema,
  SankeyIntentResponseSchema,
  SankeyIntentResponse_UploadImmediatelySchema,
  SankeyIntentResponse_DropSchema,
  SankeyPathUploadResponseSchema,
  type ApiRequest,
} from '../src/generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import {
  WorkflowProto as W,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowEngine,
  compileWorkflows,
  initialize,
} from '../src/index.js';
import { sankeyPathId } from '../src/sankey.js';
import { IndexedDbLogStore, MemoryLogStore } from '../src/storage.js';
import { CaptureUploader } from '../src/upload.js';
import type { BrowserLog, LogStore, SankeyOutput } from '../src/types.js';
import type { WorkflowDefinition } from '../src/workflow.js';

const log = (
  id: string,
  message: string,
  fields: BrowserLog['fields'] = {},
): BrowserLog => ({
  id,
  sessionId: 'session',
  tabId: 'tab',
  timestampMs: 100,
  level: 'info',
  message,
  fields,
  bytes: 100,
});

const definition: WorkflowDefinition = {
  id: 'sankey-workflow',
  execution: 'exclusive',
  states: [
    {
      id: 'start',
      transitions: [
        {
          to: 'loop',
          matcher: {
            type: 'message',
            predicate: { op: 'equals', value: 'start' },
          },
          extractions: [
            {
              type: 'sankey',
              id: 'journey',
              source: { type: 'fixed', value: 'first' },
              limit: 2,
              countsTowardLimit: false,
            },
          ],
        },
      ],
    },
    {
      id: 'loop',
      transitions: [
        {
          to: 'loop',
          matcher: {
            type: 'message',
            predicate: { op: 'equals', value: 'loop' },
          },
          extractions: [
            {
              type: 'sankey',
              id: 'journey',
              source: { type: 'field', key: 'step' },
              limit: 2,
              countsTowardLimit: true,
            },
          ],
        },
        {
          to: 'end',
          matcher: {
            type: 'message',
            predicate: { op: 'equals', value: 'done' },
          },
          actions: [{ type: 'sankey', id: 'journey', tags: { source: 'web' } }],
        },
      ],
    },
    { id: 'end', transitions: [] },
  ],
};

function message(value: string): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value },
            }),
          }),
        },
      }),
    },
  });
}

describe('OUT-02 workflow Sankey paths', () => {
  it('matches the Rust SHA-256 path identifier and recovers FIFO trimming', async () => {
    expect(
      await sankeyPathId([
        'first_extracted',
        'loop',
        'loop',
        'field_to_extract_value',
      ]),
    ).toBe('8fdd001f37bfc8125d8f4704543fd6f3c089593d1b3c277f9eaa927c899f9aaa');
    const first = new WorkflowEngine();
    first.configure([definition]);
    first.process(log('start', 'start'));
    first.process(log('one', 'loop', { step: 'one' }));
    const recovered = new WorkflowEngine();
    recovered.configure([definition]);
    expect(recovered.restore(first.snapshot(), 'session')).toBe(true);
    recovered.process(log('two', 'loop', { step: 'two' }));
    recovered.process(log('three', 'loop', { step: 'three' }));
    const effects = recovered.process(log('done', 'done'));
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      action: { type: 'sankey', id: 'journey' },
      sankeyPath: { nodes: ['first', 'two', 'three'], isTrimmed: true },
    });
  });

  it('compiles canonical Sankey actions and value-extraction extensions', () => {
    const config = create(W.WorkflowsConfigurationSchema, {
      workflows: [
        create(W.WorkflowSchema, {
          id: 'canonical-sankey',
          execution: create(W.Workflow_ExecutionSchema, {
            executionType: {
              case: 'executionExclusive',
              value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
            },
          }),
          states: [
            create(W.Workflow_StateSchema, {
              id: 'start',
              transitions: [
                create(W.Workflow_TransitionSchema, {
                  targetStateId: 'middle',
                  rule: create(W.Workflow_RuleSchema, {
                    ruleType: {
                      case: 'ruleLogMatch',
                      value: create(W.Workflow_RuleLogMatchSchema, {
                        logMatcher: message('start'),
                        count: 1,
                      }),
                    },
                  }),
                  extensions: [
                    create(W.Workflow_TransitionExtensionSchema, {
                      extensionType: {
                        case: 'sankeyDiagramValueExtraction',
                        value: create(
                          W.Workflow_TransitionExtension_SankeyDiagramValueExtractionSchema,
                          {
                            sankeyDiagramId: 'journey',
                            valueType: { case: 'fixed', value: 'first' },
                            countsTowardSankeyExtractionLimit: false,
                          },
                        ),
                      },
                    }),
                  ],
                }),
              ],
            }),
            create(W.Workflow_StateSchema, {
              id: 'middle',
              transitions: [
                create(W.Workflow_TransitionSchema, {
                  targetStateId: 'end',
                  rule: create(W.Workflow_RuleSchema, {
                    ruleType: {
                      case: 'ruleLogMatch',
                      value: create(W.Workflow_RuleLogMatchSchema, {
                        logMatcher: message('done'),
                        count: 1,
                      }),
                    },
                  }),
                  actions: [
                    create(W.Workflow_ActionSchema, {
                      actionType: {
                        case: 'actionEmitSankeyDiagram',
                        value: create(
                          W.Workflow_Action_ActionEmitSankeyDiagramSchema,
                          { id: 'journey', limit: 2 },
                        ),
                      },
                    }),
                  ],
                }),
              ],
            }),
            create(W.Workflow_StateSchema, { id: 'end' }),
          ],
        }),
      ],
    });
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(config));
    engine.process(log('first', 'start'));
    expect(engine.process(log('last', 'done'))[0].sankeyPath).toEqual({
      nodes: ['first'],
      isTrimmed: false,
    });
  });

  it('commits a path with its workflow checkpoint and retries the same upload ID', async () => {
    const namespace = `sankey-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 100_000, 100_000);
    const engine = new WorkflowEngine();
    engine.configure([definition]);
    const output: SankeyOutput = {
      id: 'stable-upload',
      sourceLogId: 'done',
      sessionId: 'session',
      timestampMs: 100,
      diagramId: 'journey',
      pathId: 'path-hash',
      nodes: ['first', 'last'],
      isTrimmed: false,
      status: 'pending',
    };
    await first.commitWorkflowEvent(
      log('done', 'done'),
      'tab',
      engine.snapshot(),
      0,
      [],
      [],
      undefined,
      false,
      undefined,
      undefined,
      true,
      [output],
    );
    first.close();
    const recovered = await IndexedDbLogStore.open(namespace, 100_000, 100_000);
    expect(await recovered.loadWorkflowCheckpoint('tab')).toEqual(
      engine.snapshot(),
    );
    const sent: ApiRequest[] = [];
    const uploader = new CaptureUploader({
      store: () => recovered,
      owner: 'tab',
      bufferUuid: 'buffer',
      send: (request) => {
        sent.push(request);
        return true;
      },
      leaseMs: 1,
    });
    await uploader.flushSankey();
    expect(sent[0].requestType).toMatchObject({
      case: 'sankeyIntent',
      value: { intentUuid: 'stable-upload', pathId: 'path-hash' },
    });
    await uploader.onResponse(
      create(ApiResponseSchema, {
        responseType: {
          case: 'sankeyIntentResponse',
          value: create(SankeyIntentResponseSchema, {
            intentUuid: 'stable-upload',
            decision: {
              case: 'uploadImmediately',
              value: create(SankeyIntentResponse_UploadImmediatelySchema),
            },
          }),
        },
      }),
    );
    expect(sent[1].requestType).toMatchObject({
      case: 'sankeyPathUpload',
      value: {
        uploadUuid: 'stable-upload',
        id: 'journey',
        nodes: [{ extractedValue: 'first' }, { extractedValue: 'last' }],
      },
    });
    await uploader.onResponse(
      create(ApiResponseSchema, {
        responseType: {
          case: 'sankeyDiagramUpload',
          value: create(SankeyPathUploadResponseSchema, {
            uploadUuid: 'stable-upload',
          }),
        },
      }),
    );
    expect(
      await recovered.claimSankey('other', Date.now() + 10, 1),
    ).toBeUndefined();
    recovered.close();
  });

  it('bounds the pending path queue with explicit loss accounting', async () => {
    const store = new MemoryLogStore(10, 1000, 1000, 1000, 1);
    const engine = new WorkflowEngine();
    engine.configure([definition]);
    const base: SankeyOutput = {
      id: 'first',
      sourceLogId: 'one',
      sessionId: 'session',
      timestampMs: 100,
      diagramId: 'journey',
      pathId: 'path',
      nodes: ['first'],
      isTrimmed: false,
      status: 'pending',
    };
    expect(
      await store.commitWorkflowEvent(
        log('one', 'done'),
        'tab',
        engine.snapshot(),
        0,
        [],
        [],
        undefined,
        false,
        undefined,
        undefined,
        true,
        [base, { ...base, id: 'second', sourceLogId: 'two' }],
      ),
    ).toMatchObject({ evictedSankeys: 1 });
    expect((await store.claimSankey('tab', 100, 10))?.id).toBe('second');
  });

  it('retries a lost intent with stable identity and honors an explicit drop', async () => {
    const store = new MemoryLogStore(10, 1000);
    const engine = new WorkflowEngine();
    engine.configure([definition]);
    const output: SankeyOutput = {
      id: 'stable-intent',
      sourceLogId: 'done',
      sessionId: 'session',
      timestampMs: 100,
      diagramId: 'journey',
      pathId: 'path',
      nodes: ['first'],
      isTrimmed: false,
      status: 'pending',
    };
    await store.commitWorkflowEvent(
      log('done', 'done'),
      'tab',
      engine.snapshot(),
      0,
      [],
      [],
      undefined,
      false,
      undefined,
      undefined,
      true,
      [output],
    );
    const sent: ApiRequest[] = [];
    const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const uploader = new CaptureUploader({
        store: () => store,
        owner: 'first-tab',
        bufferUuid: 'buffer',
        leaseMs: 10,
        send: (request) => {
          sent.push(request);
          return true;
        },
      });
      await uploader.flushSankey();
      clock.mockReturnValue(111);
      await uploader.flushSankey();
      expect(sent.map((request) => request.requestType.case)).toEqual([
        'sankeyIntent',
        'sankeyIntent',
      ]);
      expect(sent[0].requestType).toMatchObject(sent[1].requestType);
      await uploader.onResponse(
        create(ApiResponseSchema, {
          responseType: {
            case: 'sankeyIntentResponse',
            value: create(SankeyIntentResponseSchema, {
              intentUuid: 'stable-intent',
              decision: {
                case: 'drop',
                value: create(SankeyIntentResponse_DropSchema),
              },
            }),
          },
        }),
      );
      expect(await store.claimSankey('other', 200, 10)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('atomically emits the path counter and durable upload from SDK log processing', async () => {
    const values = new Map<string, string>();
    const browserStorage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: browserStorage,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: browserStorage,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'window', {
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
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
    const sdk = await initialize({
      appId: `sankey-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    sdk.configurePreviewWorkflows([definition]);
    await sdk.log('info', 'start');
    await sdk.log('info', 'loop', { step: 'one' });
    await sdk.log('info', 'done');
    const metric = await sdk.claimMetric();
    const path = await (
      sdk as unknown as { store: LogStore }
    ).store.claimSankey('test', Date.now(), 1000);
    expect(path).toMatchObject({
      diagramId: 'journey',
      nodes: ['first', 'one'],
    });
    expect(metric).toMatchObject({
      name: 'journey',
      value: 1,
      tags: { source: 'web', _path_id: path?.pathId },
    });
    await sdk.shutdown();
  });
});
