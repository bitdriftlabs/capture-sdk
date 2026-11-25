// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import {
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../../packages/browser/src/index.js';
import { FilterChain } from '../../packages/browser/src/filter-config.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_RemoveFieldSchema,
  Filter_Transform_RegexMatchAndSubstituteFieldSchema,
} from '../../packages/browser/src/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';

type ProbeResult = {
  sessionId: string;
  uploadId: string;
  eventId: string;
  publicValue: string;
};

async function until(
  predicate: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('browser filter probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  marker: string,
): Promise<ProbeResult> {
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
  });
  try {
    await until(
      () =>
        sdk.getStatus().connection === 'connected' &&
        (sdk as unknown as { hasWorkflowConfiguration: boolean })
          .hasWorkflowConfiguration,
    );
    const matcher = create(L.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(L.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'messageMatch',
            value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
              stringValueMatch: create(V.StringValueMatchSchema, {
                operator: V.Operator.EQUALS,
                stringValueMatchType: {
                  case: 'matchValue',
                  value: 'browser-filter-probe',
                },
              }),
            }),
          },
        }),
      },
    });
    const filters = FilterChain.compile(
      create(FiltersConfigurationSchema, {
        filters: [
          create(FilterSchema, {
            matcher,
            transforms: [
              create(Filter_TransformSchema, {
                transformType: {
                  case: 'removeField',
                  value: create(Filter_Transform_RemoveFieldSchema, {
                    name: 'secret',
                  }),
                },
              }),
              create(Filter_TransformSchema, {
                transformType: {
                  case: 'regexMatchAndSubstituteField',
                  value: create(
                    Filter_Transform_RegexMatchAndSubstituteFieldSchema,
                    {
                      scrubbingTarget: { case: 'name', value: 'public' },
                      pattern: '^(sensitive)(.*)$',
                      substitution: '<removed>${2}',
                    },
                  ),
                },
              }),
            ],
          }),
        ],
      }),
    );
    await sdk.configureWorkflows(
      create(W.WorkflowsConfigurationSchema),
      undefined,
      filters,
    );
    await sdk.log('info', 'browser-filter-probe', {
      marker,
      secret: `secret-${marker}`,
      public: `sensitive-${marker}`,
    });
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    const log = logs.find((row) => row.message === 'browser-filter-probe');
    if (
      !log ||
      Object.hasOwn(log.fields, 'secret') ||
      log.fields.public !== `<removed>-${marker}`
    )
      throw new Error('browser filter did not redact the captured log');
    const database = (sdk as unknown as { store: { database: IDBDatabase } })
      .store.database;
    await until(
      () =>
        new Promise<boolean>((resolve, reject) => {
          const request = database
            .transaction('captures')
            .objectStore('captures')
            .count();
          request.onsuccess = () => resolve(request.result === 0);
          request.onerror = () => reject(request.error);
        }),
    );
    return {
      sessionId: sdk.sessionId,
      uploadId: batch.id,
      eventId: log.id,
      publicValue: String(log.fields.public),
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserFilterProbe: run });
