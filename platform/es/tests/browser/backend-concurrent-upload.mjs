import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { connectMux, hostOs } from './mux-wire.mjs';
import {
  ClientApiProto as Api,
  encodeCaptureUpload,
  encodeMetricUpload,
} from '../../packages/browser/dist/index.js';
import { DataSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

const apiKey = process.env.BROWSER_API_KEY;
const url = process.env.BROWSER_BACKEND_WS_URL;
const marker = process.env.BROWSER_CONCURRENT_LOG_MARKER;
const metricId = process.env.BROWSER_CONCURRENT_METRIC_ID;
const metricKind = process.env.BROWSER_CONCURRENT_METRIC_KIND ?? 'counter';
const metricValue = Number(process.env.BROWSER_CONCURRENT_METRIC_VALUE ?? '1');
const debugWorkflowId = process.env.BROWSER_CONCURRENT_DEBUG_WORKFLOW_ID;
const debugStateId =
  process.env.BROWSER_CONCURRENT_DEBUG_STATE_ID ?? 'source-dedup-state';
const debugTransitionIndex = Number(
  process.env.BROWSER_CONCURRENT_DEBUG_TRANSITION_INDEX ?? '0',
);
const debugTransitionCount = Number(
  process.env.BROWSER_CONCURRENT_DEBUG_TRANSITION_COUNT ?? '1',
);
if (!apiKey || !url || Boolean(marker) === Boolean(metricId)) {
  throw new Error(
    'BROWSER_API_KEY, BROWSER_BACKEND_WS_URL, and exactly one concurrent log marker or metric ID are required',
  );
}
if (
  !['counter', 'histogram'].includes(metricKind) ||
  !Number.isFinite(metricValue) ||
  metricValue < 0 ||
  (metricKind === 'counter' && !Number.isSafeInteger(metricValue))
) {
  throw new Error('invalid concurrent metric kind or value');
}
if (
  debugWorkflowId &&
  (!metricId ||
    !Number.isSafeInteger(debugTransitionIndex) ||
    debugTransitionIndex < 0 ||
    debugTransitionIndex > 65534 ||
    !Number.isSafeInteger(debugTransitionCount) ||
    debugTransitionCount < 0)
) {
  throw new Error('invalid concurrent workflow debug input');
}

const data = (value) =>
  create(DataSchema, { dataType: { case: 'stringData', value } });
const sessionId =
  process.env.BROWSER_CONCURRENT_SESSION_ID ?? crypto.randomUUID();
const deviceId =
  process.env.BROWSER_CONCURRENT_DEVICE_ID ?? crypto.randomUUID();
const eventId = process.env.BROWSER_CONCURRENT_EVENT_ID ?? crypto.randomUUID();
const uploadId =
  process.env.BROWSER_CONCURRENT_UPLOAD_ID ?? crypto.randomUUID();
const timestampMs = Number(
  process.env.BROWSER_CONCURRENT_TIMESTAMP_MS ?? Date.now(),
);
if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) {
  throw new Error('invalid concurrent upload timestamp');
}
const upload = metricId
  ? encodeMetricUpload({
      id: uploadId,
      sourceLogId: 'concurrent-upload',
      workflowId: 'backend-smoke',
      sessionId,
      timestampMs,
      name: metricId,
      value: metricValue,
      kind: metricKind,
      status: 'pending',
    })
  : encodeCaptureUpload(
      {
        id: uploadId,
        triggerSessionId: sessionId,
        createdAtMs: timestampMs,
        eventIds: [eventId],
        status: 'pending',
      },
      [
        {
          id: eventId,
          sessionId,
          tabId: crypto.randomUUID(),
          timestampMs,
          level: 'info',
          message: marker,
          fields: { dedup_probe: marker },
          bytes: 100,
        },
      ],
      deviceId,
    );
if (debugWorkflowId) {
  upload.requestType.value.snapshot[0].workflowDebugData[debugWorkflowId] =
    create(Api.DebugDataRequest_WorkflowDebugDataSchema, {
      states: {
        [debugStateId]: create(
          Api.DebugDataRequest_WorkflowStateDebugDataSchema,
          {
            transitions: [
              create(Api.DebugDataRequest_WorkflowTransitionDebugDataSchema, {
                transitionType: {
                  case: 'transitionIndex',
                  value: debugTransitionIndex,
                },
                transitionCount: BigInt(debugTransitionCount),
              }),
            ],
          },
        ),
      },
    });
}
const uploadBytes = toBinary(Api.ApiRequestSchema, upload);
const responseKind = metricId ? 'statsUpload' : 'logUpload';
const pendingError = metricId
  ? 'Web stats upload is already in progress'
  : 'Web log upload is already in progress';

function connect() {
  const { socket, sendPayload, onPayload } = connectMux(url, apiKey);
  let ready;
  let answer;
  let configuration;
  const readyPromise = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  const waitForResponse = () =>
    new Promise((resolve, reject) => {
      answer = { resolve, reject };
    });
  const configurationPromise = debugWorkflowId
    ? new Promise((resolve, reject) => {
        configuration = { resolve, reject };
      })
    : Promise.resolve([]);
  socket.on('open', () => {
    sendPayload(
      toBinary(
        Api.ApiRequestSchema,
        create(Api.ApiRequestSchema, {
          requestType: {
            case: 'handshake',
            value: create(Api.HandshakeRequestSchema, {
              sdkInstanceId: crypto.randomUUID(),
              staticDeviceMetadata: {
                app_id: data('browser-demo'),
                app_version: data('1.0.0'),
                platform: data('android'),
                os: data(hostOs),
                sdk_version: data('0.0.0-web-preview'),
                config_version: data('41'),
                device_id: data(deviceId),
              },
              stateUpdate: create(Api.StateUpdateRequestSchema, {
                startedSessions: [
                  create(Api.StateUpdateRequest_StartedSessionSchema, {
                    sessionId,
                  }),
                ],
              }),
            }),
          },
        }),
      ),
    );
  });
  onPayload((bytes) => {
    const response = fromBinary(Api.ApiResponseSchema, bytes);
    if (response.responseType.case === 'handshake') ready.resolve();
    if (response.responseType.case === 'configurationUpdate') {
      if (configuration) {
        const update = response.responseType.value.updateType;
        configuration.resolve(
          update.case === 'stateOfTheWorld'
            ? (update.value.workflowsConfiguration?.workflows ?? []).map(
                (workflow) => workflow.id,
              )
            : [],
        );
      }
      sendPayload(
        toBinary(
          Api.ApiRequestSchema,
          create(Api.ApiRequestSchema, {
            requestType: {
              case: 'configurationUpdateAck',
              value: create(Api.ConfigurationUpdateAckSchema, {
                lastAppliedVersionNonce:
                  response.responseType.value.versionNonce,
              }),
            },
          }),
        ),
      );
    }
    if (response.responseType.case === responseKind)
      answer?.resolve(response.responseType.value);
    if (response.responseType.case === 'errorShutdown')
      answer?.reject(new Error('Server closed mux stream'));
  });
  socket.on('error', (error) => {
    ready.reject(error);
    answer?.reject(error);
    configuration?.reject(error);
  });
  socket.on('close', () => {
    ready.reject(new Error('Socket closed before handshake'));
    answer?.reject(new Error('Socket closed before upload response'));
    configuration?.reject(new Error('Socket closed before configuration'));
  });
  return {
    socket,
    sendPayload,
    ready: readyPromise,
    configuration: configurationPromise,
    waitForResponse,
  };
}

const clients = [connect(), connect()];
const deadline = setTimeout(() => {
  for (const client of clients) client.socket.terminate();
}, 15_000);
try {
  await Promise.all(clients.map((client) => client.ready));
  if (debugWorkflowId) {
    const delivered = await Promise.all(
      clients.map((client) => client.configuration),
    );
    if (delivered.some((ids) => !ids.includes(debugWorkflowId))) {
      throw new Error(
        `Workflow ${debugWorkflowId} was not delivered to both Web clients`,
      );
    }
  }
  const firstResponses = clients.map((client) => client.waitForResponse());
  for (const client of clients) client.sendPayload(uploadBytes);
  const initial = await Promise.all(firstResponses);
  if (
    initial.some(
      (response) => response.uploadUuid !== upload.requestType.value.uploadUuid,
    )
  ) {
    throw new Error('Server replied with an unexpected upload UUID');
  }
  if (initial.every((response) => response.error)) {
    throw new Error(
      `Both concurrent uploads failed: ${initial.map((response) => response.error).join('; ')}`,
    );
  }
  const retries = [];
  for (const [index, response] of initial.entries()) {
    if (!response.error) continue;
    if (response.error !== pendingError) throw new Error(response.error);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const responsePromise = clients[index].waitForResponse();
    clients[index].sendPayload(uploadBytes);
    const retried = await responsePromise;
    if (
      retried.error ||
      retried.uploadUuid !== upload.requestType.value.uploadUuid
    ) {
      throw new Error(`Retry failed: ${retried.error}`);
    }
    retries.push('ack');
  }
  console.log(
    JSON.stringify({
      sessionId,
      deviceId,
      timestampMs,
      eventId: marker ? eventId : undefined,
      uploadId: upload.requestType.value.uploadUuid,
      marker,
      metricId,
      metricKind: metricId ? metricKind : undefined,
      metricValue: metricId ? metricValue : undefined,
      debugWorkflowId,
      debugStateId: debugWorkflowId ? debugStateId : undefined,
      debugTransitionIndex: debugWorkflowId ? debugTransitionIndex : undefined,
      debugTransitionCount: debugWorkflowId ? debugTransitionCount : undefined,
      responses: initial.map((response) => response.error || 'ack'),
      retries,
    }),
  );
} finally {
  clearTimeout(deadline);
  for (const client of clients) client.socket.close();
}
