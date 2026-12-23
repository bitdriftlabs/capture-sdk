// Node-side mux wire helpers for the simulator and local backend probes.
import { platform } from 'node:os';
import { deflateSync, inflateSync } from 'node:zlib';
import { WebSocket } from 'ws';
import { detectBrowserOs } from '../../packages/browser/dist/operating-system.js';
import {
  frameMuxRecord,
  MUX_HEADER_BYTES,
  MUX_MAX_SERVER_PAYLOAD_BYTES,
  MUX_PROTOCOL,
  MuxRecordDecoder,
  muxProtocols,
} from '../../packages/browser/dist/mux-record.js';

export { MUX_PROTOCOL, muxProtocols };
export const hostOs = detectBrowserOs({ platform: platform() });
export const maxMuxMessageBytes =
  MUX_MAX_SERVER_PAYLOAD_BYTES + MUX_HEADER_BYTES;

export function writeMux(socket, payload, compressed = false) {
  socket.send(
    frameMuxRecord(compressed ? deflateSync(payload) : payload, compressed),
  );
}

export function onMuxPayload(socket, onPayload, onError) {
  const decoder = new MuxRecordDecoder(MUX_MAX_SERVER_PAYLOAD_BYTES);
  socket.on('message', (chunk, isBinary) => {
    try {
      if (!isBinary) throw new Error('expected a binary MUX message');
      for (const record of decoder.push(chunk)) {
        onPayload(
          record.compressed
            ? inflateSync(record.payload, {
                maxOutputLength: MUX_MAX_SERVER_PAYLOAD_BYTES,
              })
            : record.payload,
        );
      }
    } catch (error) {
      onError(error);
      socket.close();
    }
  });
}

export function createMuxSocket(url, protocols) {
  return new WebSocket(url, protocols, {
    maxPayload: maxMuxMessageBytes,
    origin: process.env.BROWSER_ORIGIN ?? 'http://127.0.0.1:4175',
  });
}

export function connectMux(url, apiKey) {
  const socket = createMuxSocket(url, muxProtocols(apiKey));
  return {
    socket,
    sendPayload: (payload) => writeMux(socket, payload),
    onPayload: (handler, onError) =>
      onMuxPayload(
        socket,
        handler,
        onError ?? ((error) => socket.emit('error', error)),
      ),
  };
}
