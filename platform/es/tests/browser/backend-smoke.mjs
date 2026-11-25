import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { connectMux, hostOs } from './mux-wire.mjs';
import {
  ClientApiProto as Api,
  encodeCaptureUpload,
  encodeMetricUpload,
  compileWorkflows,
} from '../../packages/browser/dist/index.js';
import { BufferRouter } from '../../packages/browser/dist/buffer-config.js';
import { FilterChain } from '../../packages/browser/dist/filter-config.js';
import { DataSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

const apiKey = process.env.BROWSER_API_KEY;
const url = process.env.BROWSER_BACKEND_WS_URL;
const expectedCaptureActionId = process.env.BROWSER_EXPECT_CAPTURE_ACTION_ID;
const expectedSankeyActionId = process.env.BROWSER_EXPECT_SANKEY_ACTION_ID;
const dedupMetricId = process.env.BROWSER_DEDUP_METRIC_ID;
const forceDuplicateMetricDelivery =
  process.env.BROWSER_FORCE_DUPLICATE_METRIC_DELIVERY === '1';
const levelMarker = process.env.BROWSER_LOG_LEVELS_MARKER;
const structuredMarker = process.env.BROWSER_STRUCTURED_LOG_MARKER;
const dedupLogMarker =
  process.env.BROWSER_DEDUP_LOG_MARKER ?? levelMarker ?? structuredMarker;
const forceDuplicateLogDelivery =
  process.env.BROWSER_FORCE_DUPLICATE_LOG_DELIVERY === '1';
if (!apiKey || !url) {
  throw new Error('BROWSER_API_KEY and BROWSER_BACKEND_WS_URL are required');
}
if (forceDuplicateLogDelivery && !dedupLogMarker)
  throw new Error(
    'forced duplicate delivery requires BROWSER_DEDUP_LOG_MARKER',
  );
if (forceDuplicateMetricDelivery && !dedupMetricId)
  throw new Error(
    'forced duplicate metric delivery requires BROWSER_DEDUP_METRIC_ID',
  );

const data = (value) =>
  create(DataSchema, {
    dataType: { case: 'stringData', value },
  });
const { socket, sendPayload, onPayload } = connectMux(url, apiKey);
let sawHandshake = false;
let sawConfiguration = false;
let metricRequest;
let metricResponses = 0;
let firstMetricUploadId;
let logRequest;
let logResponses = 0;
let firstLogUploadId;
let logEventIds = [];
const sessionId = crypto.randomUUID();
const deviceId = crypto.randomUUID();
const deadline = setTimeout(() => {
  console.error(
    'Timed out waiting for handshake, configuration, or metric acknowledgements',
  );
  socket.terminate();
  process.exitCode = 1;
}, 15_000);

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
  sawHandshake ||= response.responseType.case === 'handshake';
  if (response.responseType.case === 'configurationUpdate') {
    const update = response.responseType.value;
    const workflows =
      update.updateType.case === 'stateOfTheWorld'
        ? (update.updateType.value.workflowsConfiguration?.workflows ?? [])
        : [];
    if (update.updateType.case === 'stateOfTheWorld') {
      const world = update.updateType.value;
      if (world.bufferConfigList?.bufferConfig.length)
        BufferRouter.compile(world.bufferConfigList);
      if (world.filtersConfiguration?.filters.length)
        FilterChain.compile(world.filtersConfiguration);
      if (world.workflowsConfiguration)
        compileWorkflows(world.workflowsConfiguration);
      console.log(
        `Configuration components: buffers=${world.bufferConfigList?.bufferConfig.length ?? 0}, filters=${world.filtersConfiguration?.filters.length ?? 0}, bdtail=${Boolean(world.bdtailConfiguration)}, debug=${Boolean(world.debugWorkflows)}, clientState=${update.clientStateUpdates.length}`,
      );
      console.log(
        `Client workflow IDs: ${JSON.stringify(workflows.map((workflow) => workflow.id))}`,
      );
      console.log(
        `Client workflow states: ${JSON.stringify(workflows.map((workflow) => ({ id: workflow.id, states: workflow.states.map((state) => state.id) })))}`,
      );
      console.log(
        `Buffers: ${JSON.stringify(world.bufferConfigList?.bufferConfig.map((buffer) => ({ id: buffer.id, type: buffer.type, filterCount: buffer.filters.length, hasContextMatcher: Boolean(buffer.contextMatcher), hasBufferSizes: Boolean(buffer.bufferSizes) })) ?? [])}`,
      );
      console.log(
        `Capture actions: ${JSON.stringify(workflows.flatMap((workflow) => workflow.states.flatMap((state) => state.transitions.flatMap((transition) => transition.actions.filter((action) => action.actionType.case === 'actionFlushBuffers').map((action) => ({ bufferIds: action.actionType.value.bufferIds, destinationIds: action.actionType.value.streaming?.destinationStreamingBufferIds ?? [], terminationCriteria: action.actionType.value.streaming?.terminationCriteria.length ?? 0 }))))))}`,
      );
      console.log(
        `Metric action IDs: ${JSON.stringify(workflows.flatMap((workflow) => workflow.states.flatMap((state) => state.transitions.flatMap((transition) => transition.actions.filter((action) => action.actionType.case === 'actionEmitMetric').map((action) => action.actionType.value.id)))))}`,
      );
      console.log(
        `Sankey action IDs: ${JSON.stringify(workflows.flatMap((workflow) => workflow.states.flatMap((state) => state.transitions.flatMap((transition) => transition.actions.filter((action) => action.actionType.case === 'actionEmitSankeyDiagram').map((action) => action.actionType.value.id)))))}`,
      );
    }
    const hasCaptureAction = workflows.some((workflow) =>
      workflow.states.some((state) =>
        state.transitions.some((transition) =>
          transition.actions.some(
            (action) =>
              action.actionType.case === 'actionFlushBuffers' &&
              action.actionType.value.id === expectedCaptureActionId,
          ),
        ),
      ),
    );
    const hasSankeyAction = workflows.some((workflow) =>
      workflow.states.some((state) =>
        state.transitions.some((transition) =>
          transition.actions.some(
            (action) =>
              action.actionType.case === 'actionEmitSankeyDiagram' &&
              action.actionType.value.id === expectedSankeyActionId,
          ),
        ),
      ),
    );
    console.log(`Configuration workflow count: ${workflows.length}`);
    sawConfiguration ||=
      (!expectedCaptureActionId || hasCaptureAction) &&
      (!expectedSankeyActionId || hasSankeyAction);
    sendPayload(
      toBinary(
        Api.ApiRequestSchema,
        create(Api.ApiRequestSchema, {
          requestType: {
            case: 'configurationUpdateAck',
            value: create(Api.ConfigurationUpdateAckSchema, {
              lastAppliedVersionNonce: update.versionNonce,
            }),
          },
        }),
      ),
    );
  }
  if (response.responseType.case === 'errorShutdown') {
    console.error('Server shut down the WebSocket mux stream');
    process.exitCode = 1;
    socket.close();
    return;
  }
  if (response.responseType.case === 'statsUpload' && metricRequest) {
    const upload = response.responseType.value;
    if (
      upload.error ||
      upload.metricsDropped ||
      upload.uploadUuid !== metricRequest.requestType.value.uploadUuid
    ) {
      console.error(
        `Metric upload rejected: ${upload.error || upload.metricsDropped}`,
      );
      process.exitCode = 1;
      socket.close();
      return;
    }
    metricResponses += 1;
    if (metricResponses === 1) {
      if (forceDuplicateMetricDelivery)
        metricRequest.requestType.value.uploadUuid = crypto.randomUUID();
      sendPayload(toBinary(Api.ApiRequestSchema, metricRequest));
    }
  }
  if (response.responseType.case === 'logUpload' && logRequest) {
    const upload = response.responseType.value;
    if (
      upload.error ||
      upload.uploadUuid !== logRequest.requestType.value.uploadUuid
    ) {
      console.error(`Log upload rejected: ${upload.error}`);
      process.exitCode = 1;
      socket.close();
      return;
    }
    logResponses += 1;
    if (logResponses === 1) {
      if (forceDuplicateLogDelivery)
        logRequest.requestType.value.uploadUuid = crypto.randomUUID();
      sendPayload(toBinary(Api.ApiRequestSchema, logRequest));
    }
  }
  if (sawHandshake && sawConfiguration) {
    if (dedupMetricId && !metricRequest) {
      metricRequest = encodeMetricUpload({
        id: crypto.randomUUID(),
        sourceLogId: 'backend-smoke',
        workflowId: 'backend-smoke',
        sessionId: 'backend-smoke',
        timestampMs: Date.now(),
        name: dedupMetricId,
        value: 1,
        status: 'pending',
      });
      firstMetricUploadId = metricRequest.requestType.value.uploadUuid;
      sendPayload(toBinary(Api.ApiRequestSchema, metricRequest));
      return;
    }
    if (dedupMetricId && metricResponses < 2) return;
    if (dedupLogMarker && !logRequest) {
      const eventId = crypto.randomUUID();
      const log = {
        id: eventId,
        sessionId,
        tabId: crypto.randomUUID(),
        timestampMs: Date.now(),
        level: 'info',
        message: dedupLogMarker,
        fields: structuredMarker
          ? {
              count: 7,
              ratio: 1.5,
              negative: -2,
              enabled: true,
              nullable: null,
              nested: { items: ['a', null, 2] },
            }
          : { dedup_probe: dedupLogMarker },
        bytes: 100,
      };
      const logs = levelMarker
        ? ['trace', 'debug', 'info', 'warning', 'error', 'critical'].map(
            (level) => ({
              ...log,
              id: crypto.randomUUID(),
              level,
              message: `${levelMarker}-${level}`,
            }),
          )
        : [log];
      logEventIds = logs.map(({ id }) => id);
      logRequest = encodeCaptureUpload(
        {
          id: crypto.randomUUID(),
          triggerSessionId: sessionId,
          createdAtMs: Date.now(),
          eventIds: logs.map(({ id }) => id),
          status: 'pending',
        },
        logs,
        deviceId,
      );
      firstLogUploadId = logRequest.requestType.value.uploadUuid;
      sendPayload(toBinary(Api.ApiRequestSchema, logRequest));
      return;
    }
    if (dedupLogMarker && logResponses < 2) return;
    if (dedupMetricId)
      console.log(
        `Metric upload IDs ${firstMetricUploadId},${metricRequest.requestType.value.uploadUuid} acknowledged: metricId=${dedupMetricId} forcedDuplicateDelivery=${forceDuplicateMetricDelivery}`,
      );
    if (dedupLogMarker)
      console.log(
        `Log upload IDs ${firstLogUploadId},${logRequest.requestType.value.uploadUuid} acknowledged: session=${sessionId} marker=${dedupLogMarker} eventIds=${logEventIds.join(',')} forcedDuplicateDelivery=${forceDuplicateLogDelivery}`,
      );
    console.log(
      `WebSocket handshake and configuration received${expectedCaptureActionId ? ' with expected capture action' : ''}`,
    );
    clearTimeout(deadline);
    socket.close();
  }
});

socket.on('error', (error) => {
  console.error(`WebSocket failed: ${error.message}`);
  process.exitCode = 1;
  clearTimeout(deadline);
});
socket.on('close', () => {
  clearTimeout(deadline);
  if (
    !sawHandshake ||
    !sawConfiguration ||
    (dedupMetricId && metricResponses < 2) ||
    (dedupLogMarker && logResponses < 2)
  )
    process.exitCode = 1;
});
