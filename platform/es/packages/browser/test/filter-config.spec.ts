// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Exercises delivered filter configuration, transform ordering, and changes
 * to captured fields and matching-only data before workflow processing.
 */
import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import { FilterChain } from '../src/filter-config.js';
import { BufferRouter } from '../src/buffer-config.js';
import { BufferConfigListSchema } from '../src/generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_CaptureFieldSchema,
  Filter_Transform_RemoveFieldSchema,
  Filter_Transform_SetFieldSchema,
  Filter_Transform_SetField_SetFieldValueSchema,
  Filter_Transform_SetField_SetFieldValue_ExistingFieldSchema,
  Filter_Transform_SetField_FieldType,
  Filter_Transform_RegexMatchAndSubstituteFieldSchema,
  Filter_Transform_RegexMatchAndSubstituteField_GlobalScrubSchema,
  type Filter_Transform,
} from '../src/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import type { BrowserLog } from '../src/types.js';

function messageMatcher(value: string): L.LogMatcher {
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

function fieldMatcher(name: string, value: string): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'tagMatch',
          value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
            tagKey: name,
            valueMatch: {
              case: 'stringValueMatch',
              value: create(V.StringValueMatchSchema, {
                operator: V.Operator.EQUALS,
                stringValueMatchType: { case: 'matchValue', value },
              }),
            },
          }),
        },
      }),
    },
  });
}

function setField(
  name: string,
  value: string,
  fieldType = Filter_Transform_SetField_FieldType.CAPTURED,
  allowOverride = true,
): Filter_Transform {
  return create(Filter_TransformSchema, {
    transformType: {
      case: 'setField',
      value: create(Filter_Transform_SetFieldSchema, {
        name,
        fieldType,
        allowOverride,
        value: create(Filter_Transform_SetField_SetFieldValueSchema, {
          value: { case: 'stringValue', value },
        }),
      }),
    },
  });
}

function removeField(name: string): Filter_Transform {
  return create(Filter_TransformSchema, {
    transformType: {
      case: 'removeField',
      value: create(Filter_Transform_RemoveFieldSchema, { name }),
    },
  });
}

function chain(transforms: Filter_Transform[]): FilterChain {
  return FilterChain.compile(
    create(FiltersConfigurationSchema, {
      filters: [
        create(FilterSchema, {
          matcher: messageMatcher('go'),
          transforms,
        }),
      ],
    }),
  );
}

function log(): BrowserLog {
  return {
    id: 'event',
    timestampMs: 1,
    sessionId: 'session',
    tabId: 'tab',
    level: 'info',
    message: 'go',
    fields: { secret: 'private', source: 'captured', kept: 'original' },
    matchingFields: { transient: 'match-only' },
    bytes: 0,
  };
}

function browserGlobals(): void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (items: Map<string, string>) => ({
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(local),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(session),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      location: { origin: 'https://example.test' },
      opener: null,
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
}

describe('LOG-07 configured filter transforms', () => {
  it('applies ordered remove, set, and capture transforms without uploading matching-only fields', () => {
    const filter = chain([
      removeField('secret'),
      setField('secret', '<removed>'),
      setField(
        'kept',
        'ignored',
        Filter_Transform_SetField_FieldType.CAPTURED,
        false,
      ),
      setField(
        'route',
        'internal',
        Filter_Transform_SetField_FieldType.MATCHING_ONLY,
      ),
      create(Filter_TransformSchema, {
        transformType: {
          case: 'captureField',
          value: create(Filter_Transform_CaptureFieldSchema, {
            name: 'transient',
          }),
        },
      }),
    ]);
    const event = log();
    filter.apply(event, new Map());
    expect(event.fields).toEqual({
      source: 'captured',
      kept: 'original',
      secret: '<removed>',
      transient: 'match-only',
    });
    expect(event.matchingFields).toEqual({ route: 'internal' });
  });

  it('rejects unsupported regex substitution syntax before applying a configuration', () => {
    expect(() =>
      chain([
        create(Filter_TransformSchema, {
          transformType: {
            case: 'regexMatchAndSubstituteField',
            value: create(Filter_Transform_RegexMatchAndSubstituteFieldSchema, {
              scrubbingTarget: { case: 'name', value: 'secret' },
              pattern: '(',
              substitution: '<removed>',
            }),
          },
        }),
      ]),
    ).toThrow(SyntaxError);
  });

  it('scrubs a captured and matching-only field using browser regex replace-all', () => {
    const filter = chain([
      create(Filter_TransformSchema, {
        transformType: {
          case: 'regexMatchAndSubstituteField',
          value: create(Filter_Transform_RegexMatchAndSubstituteFieldSchema, {
            scrubbingTarget: { case: 'name', value: 'secret' },
            pattern: 'private(?= |$)',
            substitution: '<removed>',
          }),
        },
      }),
    ]);
    const event = log();
    event.fields.secret = 'private and private';
    event.matchingFields = { secret: 'private matching' };
    filter.apply(event, new Map());
    expect(event.fields.secret).toBe('<removed> and <removed>');
    expect(event.matchingFields.secret).toBe('<removed> matching');
  });

  it('scrubs the message and all string fields except global exclusions', () => {
    const filter = chain([
      create(Filter_TransformSchema, {
        transformType: {
          case: 'regexMatchAndSubstituteField',
          value: create(Filter_Transform_RegexMatchAndSubstituteFieldSchema, {
            scrubbingTarget: {
              case: 'globalScrub',
              value: create(
                Filter_Transform_RegexMatchAndSubstituteField_GlobalScrubSchema,
                { ignoredFields: ['kept'] },
              ),
            },
            pattern: 'private',
            substitution: '<removed>',
          }),
        },
      }),
    ]);
    const event = log();
    event.message = 'go private';
    event.fields.kept = 'private untouched';
    event.matchingFields = { transient: 'private match' };
    filter.apply(event, new Map());
    expect(event.message).toBe('go private');
    expect(event.fields.secret).toBe('private');
    expect(event.fields.kept).toBe('private untouched');
    expect(event.matchingFields.transient).toBe('private match');

    // A matching filter evaluates against the original message before transforms.
    const matching = FilterChain.compile(
      create(FiltersConfigurationSchema, {
        filters: [
          create(FilterSchema, {
            matcher: messageMatcher('go private'),
            transforms: [
              create(Filter_TransformSchema, {
                transformType: {
                  case: 'regexMatchAndSubstituteField',
                  value: create(
                    Filter_Transform_RegexMatchAndSubstituteFieldSchema,
                    {
                      scrubbingTarget: {
                        case: 'globalScrub',
                        value: create(
                          Filter_Transform_RegexMatchAndSubstituteField_GlobalScrubSchema,
                          { ignoredFields: ['kept'] },
                        ),
                      },
                      pattern: 'private',
                      substitution: '<removed>',
                    },
                  ),
                },
              }),
            ],
          }),
        ],
      }),
    );
    matching.apply(event, new Map());
    expect(event.message).toBe('go <removed>');
    expect(event.fields.secret).toBe('<removed>');
    expect(event.fields.kept).toBe('private untouched');
    expect(event.matchingFields.transient).toBe('<removed> match');
  });

  it('scrubs only the message body when selected', () => {
    const filter = FilterChain.compile(
      create(FiltersConfigurationSchema, {
        filters: [
          create(FilterSchema, {
            matcher: messageMatcher('go private'),
            transforms: [
              create(Filter_TransformSchema, {
                transformType: {
                  case: 'regexMatchAndSubstituteField',
                  value: create(
                    Filter_Transform_RegexMatchAndSubstituteFieldSchema,
                    {
                      scrubbingTarget: { case: 'messageBody', value: true },
                      pattern: 'private',
                      substitution: '<removed>',
                    },
                  ),
                },
              }),
            ],
          }),
        ],
      }),
    );
    const event = log();
    event.message = 'go private';
    filter.apply(event, new Map());
    expect(event.message).toBe('go <removed>');
    expect(event.fields.secret).toBe('private');
  });

  it('lets a later filter match a matching-only field from an earlier filter', () => {
    const filter = FilterChain.compile(
      create(FiltersConfigurationSchema, {
        filters: [
          create(FilterSchema, {
            matcher: messageMatcher('go'),
            transforms: [
              setField(
                'route',
                'internal',
                Filter_Transform_SetField_FieldType.MATCHING_ONLY,
              ),
            ],
          }),
          create(FilterSchema, {
            matcher: fieldMatcher('route', 'internal'),
            transforms: [setField('matched', 'yes')],
          }),
        ],
      }),
    );
    const event = log();
    filter.apply(event, new Map());
    expect(event.fields.matched).toBe('yes');
    expect(event.fields).not.toHaveProperty('route');
    expect(event.matchingFields?.route).toBe('internal');
  });

  it('copies string fields and message text while leaving unmatched logs unchanged', () => {
    const filter = chain([
      create(Filter_TransformSchema, {
        transformType: {
          case: 'setField',
          value: create(Filter_Transform_SetFieldSchema, {
            name: 'copied',
            fieldType: Filter_Transform_SetField_FieldType.CAPTURED,
            allowOverride: true,
            value: create(Filter_Transform_SetField_SetFieldValueSchema, {
              value: {
                case: 'existingField',
                value: create(
                  Filter_Transform_SetField_SetFieldValue_ExistingFieldSchema,
                  { name: 'source' },
                ),
              },
            }),
          }),
        },
      }),
      create(Filter_TransformSchema, {
        transformType: {
          case: 'setField',
          value: create(Filter_Transform_SetFieldSchema, {
            name: 'body',
            fieldType: Filter_Transform_SetField_FieldType.CAPTURED,
            allowOverride: true,
            value: create(Filter_Transform_SetField_SetFieldValueSchema, {
              value: {
                case: 'existingField',
                value: create(
                  Filter_Transform_SetField_SetFieldValue_ExistingFieldSchema,
                  { name: '_message' },
                ),
              },
            }),
          }),
        },
      }),
      create(Filter_TransformSchema, {
        transformType: {
          case: 'setField',
          value: create(Filter_Transform_SetFieldSchema, {
            name: 'level',
            fieldType: Filter_Transform_SetField_FieldType.CAPTURED,
            allowOverride: true,
            value: create(Filter_Transform_SetField_SetFieldValueSchema, {
              value: {
                case: 'existingField',
                value: create(
                  Filter_Transform_SetField_SetFieldValue_ExistingFieldSchema,
                  { name: 'log_level' },
                ),
              },
            }),
          }),
        },
      }),
    ]);
    const matched = log();
    filter.apply(matched, new Map());
    expect(matched.fields).toMatchObject({
      copied: 'captured',
      body: 'go',
      level: '2',
    });
    const unmatched = { ...log(), message: 'other' };
    filter.apply(unmatched, new Map());
    expect(unmatched.fields).not.toHaveProperty('copied');
    expect(unmatched.fields).not.toHaveProperty('body');
    expect(unmatched.fields).not.toHaveProperty('level');
  });

  it('filters retained backlog and restores the filter across a document restart', async () => {
    browserGlobals();
    const options = {
      appId: `filter-${crypto.randomUUID()}`,
      endpoint: 'https://api.example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    const sdk = await initialize(options);
    await sdk.log('info', 'go', { secret: 'before-config' });
    await sdk.configureWorkflows(
      create(W.WorkflowsConfigurationSchema),
      undefined,
      chain([removeField('secret'), setField('safe', 'yes')]),
    );
    const first = await sdk.capture();
    expect(await sdk.readCapture(first)).toEqual([
      expect.objectContaining({
        message: 'go',
        fields: { safe: 'yes' },
        filtersApplied: true,
      }),
    ]);
    await sdk.shutdown();

    const resumed = await initialize(options);
    await resumed.log('info', 'go', { secret: 'after-restart' });
    const second = await resumed.capture();
    const events = await resumed.readCapture(second);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.fields)).toEqual([
      { safe: 'yes' },
      { safe: 'yes' },
    ]);
    await resumed.shutdown();
  });
});

it('discards pre-configuration logs whose scrub fails when the worker is blocked', async () => {
  browserGlobals();
  const OriginalWorker = globalThis.Worker;
  globalThis.Worker = class extends OriginalWorker {
    constructor(url: string | URL) {
      super(url);
      throw new DOMException('worker blocked', 'SecurityError');
    }
  };
  const sdk = await initialize({
    appId: `blocked-worker-scrub-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
  });
  try {
    await sdk.log('info', 'go', { secret: 'private' });
    const queued = await sdk.capture();
    const scrub = chain([
      create(Filter_TransformSchema, {
        transformType: {
          case: 'regexMatchAndSubstituteField',
          value: create(Filter_Transform_RegexMatchAndSubstituteFieldSchema, {
            scrubbingTarget: { case: 'name', value: 'secret' },
            pattern: 'private',
            substitution: '<removed>',
          }),
        },
      }),
    ]);
    await sdk.configureWorkflows(
      create(W.WorkflowsConfigurationSchema),
      undefined,
      scrub,
    );
    expect(await sdk.readCapture(queued)).toEqual([]);
    await sdk.log('info', 'go', { secret: 'another private value' });
    await sdk.log('info', 'later');
    expect(
      (await sdk.readCapture(await sdk.capture())).map((log) => log.message),
    ).toEqual(['later']);
    expect(sdk.getStatus().diagnosticCounts.regex_event_dropped).toBe(2);
  } finally {
    await sdk.shutdown();
    globalThis.Worker = OriginalWorker;
  }
});

it('scrubs the entire backlog even when an exact buffer tag cannot be converted', async () => {
  browserGlobals();
  const sdk = await initialize({
    appId: `backlog-tag-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
  });
  const buffers = BufferRouter.compile(
    create(BufferConfigListSchema, {
      bufferConfig: [
        {
          id: 'tag',
          type: 0,
          filters: [
            {
              filter: {
                matchType: {
                  case: 'baseMatcher',
                  value: {
                    matchType: {
                      case: 'tagMatch',
                      value: {
                        tagKey: 'context',
                        matchType: 0,
                        matchValue: 'checkout',
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    }),
  );
  try {
    await sdk.log('info', 'go', {
      context: { toString: 'label' },
      annotation: 'private',
    });
    await sdk.log('info', 'go', { context: 'checkout', annotation: 'private' });
    const existing = await sdk.capture();
    await sdk.configureWorkflows(
      create(W.WorkflowsConfigurationSchema),
      buffers,
      chain([removeField('annotation')]),
    );
    const logs = await sdk.readCapture(existing);
    expect(
      logs.map(({ fields, bufferIds, filtersApplied }) => ({
        fields,
        bufferIds,
        filtersApplied,
      })),
    ).toEqual([
      {
        fields: { context: { toString: 'label' } },
        bufferIds: [],
        filtersApplied: true,
      },
      {
        fields: { context: 'checkout' },
        bufferIds: ['tag'],
        filtersApplied: true,
      },
    ]);
    expect(sdk.getStatus().diagnosticCounts.buffer_tag_skipped).toBe(1);
    expect(
      sdk.getStatus().diagnosticCounts.workflow_backlog_failed,
    ).toBeUndefined();
  } finally {
    await sdk.shutdown();
  }
});

it.each(['IndexedDB', 'memory'])(
  'enforces field and exact byte budgets on transformed backlog rows in %s',
  async (backend) => {
    browserGlobals();
    const open =
      backend === 'memory'
        ? jest.spyOn(indexedDB, 'open').mockImplementation(() => {
            throw new DOMException('storage blocked', 'SecurityError');
          })
        : undefined;
    try {
      const sdk = await initialize({
        appId: `backlog-size-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        maxStoredBytes: 1024,
        maxLogBytes: 1024,
        maxFieldsPerLog: 2,
      });
      try {
        await sdk.log('info', 'large');
        await sdk.log('info', 'many');
        await sdk.log('info', 'healthy');
        const existing = await sdk.capture();
        const filters = FilterChain.compile(
          create(FiltersConfigurationSchema, {
            filters: [
              {
                matcher: messageMatcher('large'),
                transforms: [setField('payload', 'é'.repeat(8192))],
              },
              {
                matcher: messageMatcher('many'),
                transforms: [
                  setField('one', 'x'),
                  setField('two', 'x'),
                  setField('three', 'x'),
                ],
              },
              {
                matcher: messageMatcher('healthy'),
                transforms: [setField('payload', 'é'.repeat(80))],
              },
            ],
          }),
        );
        await sdk.configureWorkflows(
          create(W.WorkflowsConfigurationSchema),
          undefined,
          filters,
        );
        const logs = await sdk.readCapture(existing);
        expect(logs).toMatchObject([
          {
            message: 'healthy',
            fields: { payload: 'é'.repeat(80) },
            filtersApplied: true,
          },
        ]);
        expect(logs[0].bytes).toBe(
          new TextEncoder().encode(JSON.stringify(logs[0])).byteLength,
        );
        expect(sdk.getStatus().diagnosticCounts).toMatchObject({
          log_too_large: 1,
          log_field_limit: 1,
        });
      } finally {
        await sdk.shutdown();
      }
    } finally {
      open?.mockRestore();
    }
  },
);
