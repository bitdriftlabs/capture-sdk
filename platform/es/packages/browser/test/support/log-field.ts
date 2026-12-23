// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type { Log } from '../../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

export function logFieldData(log: Log, key: string) {
  const field = log.fields.find((entry) => entry.key === key);
  if (!field) return undefined;
  if (field.valueType.case !== 'value')
    throw new Error(`Expected a value for log field ${key}`);
  return field.valueType.value.dataType;
}
