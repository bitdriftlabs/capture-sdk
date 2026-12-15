import { createServer } from 'node:http';
import { fromBinary } from '@bufbuild/protobuf';
import { WebSocket, WebSocketServer } from 'ws';
import { ClientApiProto as Api } from '../../packages/browser/dist/index.js';
import {
  maxMuxMessageBytes,
  MUX_PROTOCOL,
  onMuxPayload,
  writeMux,
} from './mux-wire.mjs';

const upstreamUrl = process.env.BROWSER_BACKEND_WS_URL;
const port = Number(process.env.PORT ?? 4180);
if (!upstreamUrl) throw new Error('BROWSER_BACKEND_WS_URL is required');

const state = {
  handshakes: [],
  terminalUpdates: [],
  terminalAcks: [],
  droppedTerminalAck: false,
  errors: [],
};
let connectionId = 0;
let withheldConnectionId;
const server = createServer((request, response) => {
  if (request.url !== '/state') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(state));
});
const sockets = new WebSocketServer({
  server,
  maxPayload: maxMuxMessageBytes,
  handleProtocols: (protocols) => protocols.has(MUX_PROTOCOL) && MUX_PROTOCOL,
});
sockets.on('connection', (client, request) => {
  const id = ++connectionId;
  const protocols = request.headers['sec-websocket-protocol']
    ?.split(',')
    .map((protocol) => protocol.trim());
  const upstream = new WebSocket(upstreamUrl, protocols, {
    maxPayload: maxMuxMessageBytes,
    origin: request.headers.origin,
  });
  const queued = [];
  let queuedBytes = 0;
  upstream.on('open', () => {
    for (const payload of queued) writeMux(upstream, payload);
    queued.length = 0;
    queuedBytes = 0;
  });
  onMuxPayload(
    client,
    (data) => {
      try {
        const request = fromBinary(Api.ApiRequestSchema, data);
        if (request.requestType.case === 'handshake')
          state.handshakes.push({
            connectionId: id,
            owner: request.requestType.value.sdkInstanceId,
          });
        if (
          request.requestType.case === 'deviceCommandUpdate' &&
          request.requestType.value.updateSequenceNumber === 2n
        )
          state.terminalUpdates.push({
            connectionId: id,
            commandId: request.requestType.value.commandId,
            outcome: request.requestType.value.updateType.case,
          });
      } catch {
        // The proxy forwards all frames, including unknown protocol versions.
      }
      if (upstream.readyState === WebSocket.OPEN) writeMux(upstream, data);
      else if (
        queued.length < 64 &&
        queuedBytes + data.length <= maxMuxMessageBytes
      ) {
        queued.push(data);
        queuedBytes += data.length;
      } else state.errors.push('upstream queue full');
    },
    (error) => state.errors.push(`client MUX: ${error}`),
  );
  onMuxPayload(
    upstream,
    (data) => {
      try {
        const response = fromBinary(Api.ApiResponseSchema, data);
        if (
          response.responseType.case === 'deviceCommandUpdateAck' &&
          response.responseType.value.updateSequenceNumber === 2n
        ) {
          state.terminalAcks.push({
            connectionId: id,
            commandId: response.responseType.value.commandId,
            disposition: response.responseType.value.disposition,
          });
          withheldConnectionId ??= id;
          if (id === withheldConnectionId) {
            state.droppedTerminalAck = true;
            return;
          }
        }
      } catch {
        // Unknown frames are passed through unchanged.
      }
      if (client.readyState === WebSocket.OPEN) writeMux(client, data);
    },
    (error) => state.errors.push(`upstream MUX: ${error}`),
  );
  client.on('close', () => upstream.close());
  upstream.on('close', () => client.close());
  client.on('error', (error) => state.errors.push(`client socket: ${error}`));
  upstream.on('error', (error) => {
    state.errors.push(`upstream socket: ${error}`);
    client.close();
  });
});
server.listen(port, '127.0.0.1', () =>
  console.log(`Command ACK proxy listening on ws://127.0.0.1:${port}`),
);
