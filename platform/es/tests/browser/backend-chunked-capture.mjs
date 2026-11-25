import { create, toBinary } from '@bufbuild/protobuf';
import { WebSocket } from 'ws';
import { hostOs } from './mux-wire.mjs';
import {
  ClientApiProto as Api,
  MemoryLogStore,
} from '../../packages/browser/dist/index.js';
import { WebSocketTransport } from '../../packages/browser/dist/transport.js';
import { CaptureUploader } from '../../packages/browser/dist/upload.js';
import { DataSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

const apiKey = process.env.BROWSER_API_KEY;
const url = process.env.BROWSER_BACKEND_WS_URL;
if (!apiKey || !url)
  throw new Error('BROWSER_API_KEY and BROWSER_BACKEND_WS_URL are required');

const marker = `chunked-${crypto.randomUUID()}`;
const sessionId = crypto.randomUUID();
const deviceId = crypto.randomUUID();
const logCount = 40;
const leaseMs = 150;
const lostAckChunkIndex = Number(process.env.BROWSER_LOST_ACK_CHUNK_INDEX ?? 0);
if (
  !Number.isInteger(lostAckChunkIndex) ||
  lostAckChunkIndex < 0 ||
  lostAckChunkIndex > 6
)
  throw new Error(
    'BROWSER_LOST_ACK_CHUNK_INDEX must be an integer from 0 to 6',
  );
const diagnostics = [];
let phase = 'setup';
const store = new MemoryLogStore(100, 60_000);
for (let index = 0; index < logCount; index += 1) {
  const message = `${marker}-${index}`;
  await store.append({
    id: crypto.randomUUID(),
    sessionId,
    tabId: deviceId,
    timestampMs: Date.now(),
    order: Date.now() * 1000 + index,
    level: 'info',
    message,
    fields: { chunk_probe: marker, payload: 'x'.repeat(40_000) },
    bytes: 40_200,
  });
}
const batch = await store.capture(sessionId, Date.now());

const data = (value) =>
  create(DataSchema, { dataType: { case: 'stringData', value } });
const handshake = create(Api.HandshakeRequestSchema, {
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
      create(Api.StateUpdateRequest_StartedSessionSchema, { sessionId }),
    ],
  }),
});

function connection(onResponse, onSend) {
  let ready;
  const handshakeReady = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  let transport;
  transport = new WebSocketTransport({
    url,
    apiKey,
    handshake,
    createSocket: (address, protocols) => new WebSocket(address, protocols),
    onDiagnostic: (code, detail) => diagnostics.push({ code, detail }),
    onResponse: (response) => {
      if (response.responseType.case === 'handshake') ready.resolve();
      if (response.responseType.case === 'configurationUpdate')
        transport.send(
          create(Api.ApiRequestSchema, {
            requestType: {
              case: 'configurationUpdateAck',
              value: create(Api.ConfigurationUpdateAckSchema, {
                lastAppliedVersionNonce:
                  response.responseType.value.versionNonce,
              }),
            },
          }),
        );
      if (response.responseType.case === 'errorShutdown')
        ready.reject(new Error(response.responseType.value.grpcMessage));
      onResponse(response);
    },
  });
  const send = (request) => {
    const bytes = toBinary(Api.ApiRequestSchema, request);
    if (bytes.byteLength > 1024 * 1024)
      throw new Error(`oversized browser capture frame: ${bytes.byteLength}`);
    onSend(request, bytes.byteLength);
    return transport.send(request);
  };
  transport.start();
  return { transport, handshakeReady, send };
}

let timeout;
const deadline = new Promise((_, reject) => {
  timeout = setTimeout(
    () =>
      reject(
        new Error(
          `chunked capture backend probe timed out in ${phase}: ${JSON.stringify(diagnostics)}`,
        ),
      ),
    30_000,
  );
});
const wait = (promise) => Promise.race([promise, deadline]);
let first;
let second;
let firstUploader;
let secondUploader;
try {
  phase = 'first handshake';
  let firstAck;
  const firstAckReady = new Promise((resolve, reject) => {
    firstAck = { resolve, reject };
  });
  const firstSent = [];
  let firstAccepted = 0;
  first = connection(
    (response) => {
      if (response.responseType.case !== 'logUpload') return;
      if (response.responseType.value.error)
        firstAck.reject(new Error(response.responseType.value.error));
      else if (firstAccepted === lostAckChunkIndex)
        firstAck.resolve(response.responseType.value.uploadUuid);
      else {
        firstAccepted += 1;
        void firstUploader.onResponse(response).catch(firstAck.reject);
      }
    },
    (request, bytes) => {
      if (request.requestType.case === 'logUpload')
        firstSent.push({ id: request.requestType.value.uploadUuid, bytes });
    },
  );
  await wait(first.handshakeReady);
  phase = 'first ACK';
  firstUploader = new CaptureUploader({
    store: () => store,
    owner: 'first-document',
    bufferUuid: deviceId,
    send: first.send,
    leaseMs,
  });
  await firstUploader.flush();
  const lostAckId = await wait(firstAckReady);
  phase = 'retry handshake';
  if (lostAckId !== firstSent[lostAckChunkIndex]?.id)
    throw new Error('unexpected lost-ACK upload ID');
  // Simulate an ACK lost to document shutdown after server ingestion.
  firstUploader.stop();
  first.transport.close();
  await new Promise((resolve) => setTimeout(resolve, leaseMs + 25));

  let finish;
  const completed = new Promise((resolve, reject) => {
    finish = { resolve, reject };
  });
  const secondSent = new Map();
  const acknowledged = new Set();
  second = connection(
    (response) => {
      if (response.responseType.case !== 'logUpload') return;
      const upload = response.responseType.value;
      if (upload.error) {
        finish.reject(new Error(upload.error));
        return;
      }
      void secondUploader.onResponse(response).then(() => {
        acknowledged.add(upload.uploadUuid);
        const count = [...acknowledged].reduce(
          (sum, id) => sum + (secondSent.get(id)?.logs ?? 0),
          0,
        );
        if (count === logCount) finish.resolve();
      }, finish.reject);
    },
    (request, bytes) => {
      if (request.requestType.case === 'logUpload')
        secondSent.set(request.requestType.value.uploadUuid, {
          logs: request.requestType.value.protoLogs.length,
          bytes,
        });
    },
  );
  await wait(second.handshakeReady);
  phase = 'retry ACKs';
  secondUploader = new CaptureUploader({
    store: () => store,
    owner: 'second-document',
    bufferUuid: deviceId,
    send: second.send,
    leaseMs,
  });
  await secondUploader.flush();
  await wait(completed);
  if (secondSent.size < 2 || !secondSent.has(batch.id))
    throw new Error('capture was not split or first chunk was not retried');
  if (await store.claim('inspector', Date.now(), leaseMs))
    throw new Error('capture manifest remained after all chunk ACKs');
  console.log(
    JSON.stringify({
      marker,
      sessionId,
      captureId: batch.id,
      logCount,
      lostAckChunkIndex,
      lostAckId,
      firstSent,
      retriedChunks: [...secondSent].map(([id, details]) => ({
        id,
        ...details,
      })),
      diagnostics,
    }),
  );
} finally {
  clearTimeout(timeout);
  firstUploader?.stop();
  secondUploader?.stop();
  first?.transport.close();
  second?.transport.close();
}
