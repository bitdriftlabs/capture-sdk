// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import { initialize } from '../packages/browser/src/index.js';
import { FilterChain } from '../packages/browser/src/filter-config.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_RemoveFieldSchema,
} from '../packages/browser/src/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import {
  LogMatcherSchema,
  LogMatcher_BaseLogMatcherSchema,
  LogMatcher_BaseLogMatcher_MessageMatchSchema,
} from '../packages/browser/src/generated/bitdrift_public/protobuf/matcher/v1/log_matcher_pb.js';
import {
  Operator,
  StringValueMatchSchema,
} from '../packages/browser/src/generated/bitdrift_public/protobuf/value_matcher/v1/value_matcher_pb.js';
import { WorkflowsConfigurationSchema } from '../packages/browser/src/generated/bitdrift_public/protobuf/workflow/v1/workflow_pb.js';

export * from '../packages/browser/src/index.js';

export async function configureBenchmarkFilter(
  sdk: Awaited<ReturnType<typeof initialize>>,
): Promise<void> {
  const matcher = create(LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(StringValueMatchSchema, {
              operator: Operator.EQUALS,
              stringValueMatchType: {
                case: 'matchValue',
                value: 'benchmark',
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
                  name: 'payload',
                }),
              },
            }),
          ],
        }),
      ],
    }),
  );
  await sdk.configureWorkflows(
    create(WorkflowsConfigurationSchema),
    undefined,
    filters,
  );
}
