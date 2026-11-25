// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Encodes browser events and workflow metric outputs as the shared client API
 * protobuf messages. Preserves original session and event attribution and
 * converts browser field values to the available wire types.
 */

import { create, toBinary } from '@bufbuild/protobuf';
import {
  ApiRequestSchema,
  LogUploadRequestSchema,
  StatsUploadRequestSchema,
  StatsUploadRequest_SnapshotSchema,
  StatsUploadRequest_Snapshot_AggregatedSchema,
  StatsUploadRequest_UploadReason,
  type ApiRequest,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import {
  ArrayDataSchema,
  BinaryDataSchema,
  DataSchema,
  LogSchema,
  Log_FieldSchema,
  LogType,
  MapDataSchema,
  type Data,
} from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  CounterSchema,
  InlineHistogramValuesSchema,
  MetricSchema,
  MetricsListSchema,
} from './generated/bitdrift_public/protobuf/client/v1/metric_pb.js';
import { TimestampSchema } from '@bufbuild/protobuf/wkt';
import type {
  BrowserLog,
  CaptureBatch,
  FieldValue,
  LogLevel,
  MetricOutput,
} from './types.js';

const levels: Record<LogLevel, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  warning: 3,
  error: 4,
  critical: 5,
};

function data(value: FieldValue, depth = 0): Data {
  if (depth > 16) throw new Error('log field nesting exceeds wire limit');
  if (value === null)
    throw new Error('null log fields require JSON field encoding');
  if (typeof value === 'string')
    return create(DataSchema, { dataType: { case: 'stringData', value } });
  if (typeof value === 'boolean')
    return create(DataSchema, { dataType: { case: 'boolData', value } });
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new Error('non-finite numeric log field');
    if (Number.isSafeInteger(value))
      return create(DataSchema, {
        dataType: {
          case: value >= 0 ? 'intData' : 'sintData',
          value: BigInt(value),
        },
      });
    return create(DataSchema, { dataType: { case: 'doubleData', value } });
  }
  if (Array.isArray(value))
    return create(DataSchema, {
      dataType: {
        case: 'arrayData',
        value: create(ArrayDataSchema, {
          items: value.map((item) => data(item, depth + 1)),
        }),
      },
    });
  return create(DataSchema, {
    dataType: {
      case: 'mapData',
      value: create(MapDataSchema, {
        entries: Object.fromEntries(
          Object.entries(value).map(([key, item]) => [
            key,
            data(item, depth + 1),
          ]),
        ),
      }),
    },
  });
}

function containsNull(value: FieldValue, depth = 0): boolean {
  if (depth > 16) throw new Error('log field nesting exceeds wire limit');
  if (value === null) return true;
  if (Array.isArray(value))
    return value.some((item) => containsNull(item, depth + 1));
  if (typeof value === 'object')
    return Object.values(value).some((item) => containsNull(item, depth + 1));
  return false;
}

function fieldData(value: FieldValue): Data {
  if (!containsNull(value)) return data(value);
  return create(DataSchema, {
    dataType: { case: 'stringData', value: JSON.stringify(value) },
  });
}

function logFieldData(log: BrowserLog, key: string, value: FieldValue): Data {
  if (
    log.logType === LogType.REPLAY &&
    key === 'screen' &&
    typeof value === 'string'
  ) {
    try {
      const payload = Uint8Array.from(atob(value), (byte) =>
        byte.charCodeAt(0),
      );
      if (
        payload.length >= 9 &&
        payload.length % 9 === 0 &&
        payload[0] === 0xf4
      )
        return create(DataSchema, {
          dataType: {
            case: 'binaryData',
            value: create(BinaryDataSchema, { payload }),
          },
        });
    } catch {
      // Filters can replace the screen field. Preserve their replacement as a string.
    }
  }
  return fieldData(value);
}

/** A persisted workflow metric is one stable, independently acknowledged stats upload. */
export function encodeMetricUpload(output: MetricOutput): ApiRequest {
  return encodeMetricBatch([output], output.id);
}

export function encodeMetricBatch(
  output: MetricOutput[],
  uploadUuid: string,
): ApiRequest {
  const nowMs = Date.now();
  return create(ApiRequestSchema, {
    requestType: {
      case: 'statsUpload',
      value: create(StatsUploadRequestSchema, {
        uploadUuid,
        sentAt: create(TimestampSchema, {
          seconds: BigInt(Math.floor(nowMs / 1000)),
          nanos: (nowMs % 1000) * 1_000_000,
        }),
        uploadReason: StatsUploadRequest_UploadReason.EVENT_TRIGGERED,
        snapshot: output.map(encodeMetricSnapshot),
      }),
    },
  });
}

function encodeMetricSnapshot(output: MetricOutput) {
  if (
    !output.id ||
    !output.name ||
    !Number.isFinite(output.value) ||
    output.value < 0 ||
    ((output.kind ?? 'counter') === 'counter' &&
      !Number.isSafeInteger(output.value)) ||
    !Number.isFinite(output.timestampMs) ||
    output.timestampMs < 0
  )
    throw new Error('invalid workflow metric');
  const at = create(TimestampSchema, {
    seconds: BigInt(Math.floor(output.timestampMs / 1000)),
    nanos: Math.trunc(output.timestampMs % 1000) * 1_000_000,
  });
  return create(StatsUploadRequest_SnapshotSchema, {
    snapshotType: {
      case: 'metrics',
      value: create(MetricsListSchema, {
        metric: [
          create(MetricSchema, {
            metricNameType: { case: 'metricId', value: output.name },
            tags: output.tags ?? {},
            data:
              output.kind === 'histogram'
                ? {
                    case: 'inlineHistogramValues',
                    value: create(InlineHistogramValuesSchema, {
                      values: [output.value],
                    }),
                  }
                : {
                    case: 'counter',
                    value: create(CounterSchema, {
                      value: BigInt(output.value),
                    }),
                  },
          }),
        ],
      }),
    },
    occurredAt: {
      case: 'aggregated',
      value: create(StatsUploadRequest_Snapshot_AggregatedSchema, {
        periodStart: at,
        periodEnd: at,
      }),
    },
  });
}

function encodeLog(
  log: BrowserLog,
  routing: { actionIds?: string[]; streamIds?: string[] },
): Uint8Array {
  if (!Number.isFinite(log.timestampMs) || log.timestampMs < 0)
    throw new Error('invalid log timestamp');
  if (
    '_bd_browser_event_id' in log.fields ||
    '_bd_browser_tab_id' in log.fields ||
    '_bd_browser_parent_session_id' in log.fields ||
    '_bd_browser_previous_session_id' in log.fields
  )
    throw new Error('reserved browser metadata field');
  return toBinary(
    LogSchema,
    create(LogSchema, {
      timestampUnixMicro: BigInt(Math.trunc(log.timestampMs)) * 1000n,
      logLevel: levels[log.level],
      logType: log.logType ?? 0,
      message: data(log.message),
      sessionId: log.sessionId,
      actionIds: routing.actionIds,
      streamIds: routing.streamIds,
      fields: [
        ...Object.entries(log.fields).map(([key, value]) =>
          create(Log_FieldSchema, {
            key,
            value: logFieldData(log, key, value),
          }),
        ),
        create(Log_FieldSchema, {
          key: '_bd_browser_event_id',
          value: data(log.id),
        }),
        create(Log_FieldSchema, {
          key: '_bd_browser_tab_id',
          value: data(log.tabId),
        }),
        ...(log.parentSessionId
          ? [
              create(Log_FieldSchema, {
                key: '_bd_browser_parent_session_id',
                value: data(log.parentSessionId),
              }),
            ]
          : []),
        ...(log.previousSessionId
          ? [
              create(Log_FieldSchema, {
                key: '_bd_browser_previous_session_id',
                value: data(log.previousSessionId),
              }),
            ]
          : []),
      ],
    }),
  );
}

/** Preserve each log's original session while using one stable capture upload ID. */
export function encodeCaptureUpload(
  batch: CaptureBatch,
  logs: BrowserLog[],
  bufferUuid: string,
): ApiRequest {
  if (!batch.id || !bufferUuid)
    throw new Error('capture and buffer IDs are required');
  // Loop API indexes captured sessions from action IDs on the uploaded logs.
  const actionIds =
    batch.intent?.type === 'workflow' ? batch.intent.actionIds : [];
  const protoLogs = logs.map((log) => encodeLog(log, { actionIds }));
  return create(ApiRequestSchema, {
    requestType: {
      case: 'logUpload',
      value: create(LogUploadRequestSchema, {
        uploadUuid: batch.id,
        bufferUuid,
        protoLogs,
      }),
    },
  });
}

/** Live logs go only to the server's tail stream and never use capture storage. */
export function encodeLiveTailUpload(
  log: BrowserLog,
  streamIds: string[],
): ApiRequest {
  return create(ApiRequestSchema, {
    requestType: {
      case: 'logUpload',
      value: create(LogUploadRequestSchema, {
        uploadUuid: log.id,
        bufferUuid: 'streamed',
        ackless: true,
        protoLogs: [encodeLog(log, { streamIds })],
      }),
    },
  });
}
