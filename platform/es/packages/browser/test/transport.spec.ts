// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Exercises SDK protocol negotiation, bounded record parsing, and response
 * ordering through simulated WebSocket connections, including reconnects.
 */
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { DurationSchema } from '@bufbuild/protobuf/wkt';
import { deflateSync } from 'node:zlib';
import { ClientApiProto as Api } from '../src/index.js';
import { WebSocketTransport } from '../src/transport.js';

import {
  frameMuxRecord,
  inflateMuxRecord,
  MUX_HEADER_BYTES,
  MUX_PROTOCOL,
} from '../src/mux-record.js';

class FakeSocket {
  binaryType = 'blob';
  protocol = MUX_PROTOCOL;
  readyState = 0;
  bufferedAmount = 0;
  onopen?: () => void;
  onmessage?: (event: MessageEvent) => void;
  onerror?: () => void;
  onclose?: () => void;
  sent: Uint8Array[] = [];
  closes = 0;

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  send(data: Uint8Array): void {
    this.sent.push(data.subarray(MUX_HEADER_BYTES));
  }

  receive(response: Api.ApiResponse): void {
    this.receiveBytes(
      frameMuxRecord(toBinary(Api.ApiResponseSchema, response)),
    );
  }

  receiveBytes(bytes: Uint8Array): void {
    this.onmessage?.({
      data: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ),
    } as MessageEvent);
  }

  close(): void {
    this.closes += 1;
    this.readyState = 3;
    this.onclose?.();
  }
}

const handshake = create(Api.HandshakeRequestSchema, {
  sdkInstanceId: 'document-a',
});
const handshakeResponse = create(Api.ApiResponseSchema, {
  responseType: {
    case: 'handshake',
    value: create(Api.HandshakeResponseSchema),
  },
});
const ping = create(Api.ApiRequestSchema, {
  requestType: { case: 'ping', value: create(Api.PingRequestSchema) },
});
const pongResponse = create(Api.ApiResponseSchema, {
  responseType: { case: 'pong', value: create(Api.PongResponseSchema) },
});

async function settleResponses(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

describe('NET-04 browser WebSocket transport', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('NET-04 drops compressed records that expand past the configured limit', async () => {
    jest.useRealTimers();
    const compressed = deflateSync(new Uint8Array(1024));
    expect(compressed.byteLength).toBeLessThan(100);
    await expect(inflateMuxRecord(compressed, 100)).rejects.toThrow(
      'inflated MUX record exceeds size limit',
    );
  });

  it('offers the credential subprotocol and sends a canonical protobuf handshake, and waits for its response before queued work', () => {
    const sockets: FakeSocket[] = [];
    const responses: Api.ApiResponse[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: (response) => responses.push(response),
      createSocket: (_url, protocols) => {
        expect(protocols).toEqual([MUX_PROTOCOL, 'bitdrift.sdk-key.c2VjcmV0']);
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.start();
    transport.start();
    expect(sockets).toHaveLength(1);
    expect(transport.send(ping)).toBe(true);
    sockets[0].open();
    expect(
      fromBinary(Api.ApiRequestSchema, sockets[0].sent[0]).requestType.case,
    ).toBe('handshake');
    expect(sockets[0].sent).toHaveLength(1);
    sockets[0].receive(handshakeResponse);
    expect(sockets[0].sent).toHaveLength(2);
    expect(
      fromBinary(Api.ApiRequestSchema, sockets[0].sent[1]).requestType.case,
    ).toBe('ping');
    expect(responses).toHaveLength(1);
    transport.close();
  });

  it('rejects insecure remote URLs and bounds queued messages', () => {
    expect(
      () =>
        new WebSocketTransport({
          url: 'ws://example.test/v1/mux/ws',
          apiKey: 'secret',
          handshake,
          onResponse: () => undefined,
        }),
    ).toThrow('requires wss');
    const diagnostics: string[] = [];
    const transport = new WebSocketTransport({
      url: 'ws://localhost:8080/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      onDiagnostic: (code) => diagnostics.push(code),
      maxQueuedBytes: 1,
    });
    expect(transport.send(ping)).toBe(false);
    expect(diagnostics).toContain('websocket_queue_full');
    transport.close();

    const countBounded = new WebSocketTransport({
      url: 'ws://localhost:8080/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      onDiagnostic: (code) => diagnostics.push(code),
      maxQueuedMessages: 1,
    });
    expect(countBounded.send(ping)).toBe(true);
    expect(countBounded.send(ping)).toBe(false);
    expect(
      diagnostics.filter((code) => code === 'websocket_queue_full'),
    ).toHaveLength(2);
    countBounded.close();
  });

  it('NET-04 reads a split record followed by a second record in the same message', async () => {
    const socket = new FakeSocket();
    const handled: string[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: (response) => {
        handled.push(response.responseType.case);
      },
      createSocket: () => socket as unknown as WebSocket,
    });
    transport.start();
    socket.open();

    const first = frameMuxRecord(
      toBinary(Api.ApiResponseSchema, handshakeResponse),
    );
    const second = frameMuxRecord(
      toBinary(Api.ApiResponseSchema, pongResponse),
    );
    socket.receiveBytes(first.subarray(0, 3));
    expect(handled).toEqual([]);
    socket.receiveBytes(Uint8Array.from([...first.subarray(3), ...second]));
    await settleResponses();
    expect(handled).toEqual(['handshake', 'pong']);
    transport.close();
  });

  it('reconnects after interruption and respects bufferedAmount before draining', () => {
    const sockets: FakeSocket[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      maxBufferedBytes: 1,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.start();
    sockets[0].open();
    sockets[0].bufferedAmount = 2;
    sockets[0].receive(handshakeResponse);
    expect(transport.send(ping)).toBe(true);
    expect(sockets[0].sent).toHaveLength(1);
    sockets[0].bufferedAmount = 0;
    jest.advanceTimersByTime(50);
    expect(sockets[0].sent).toHaveLength(2);
    sockets[0].close();
    jest.advanceTimersByTime(250);
    expect(sockets).toHaveLength(2);
    transport.suspend();
    jest.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(2);
    transport.resume();
    expect(sockets).toHaveLength(3);
    transport.close();
  });

  it('NET-01A applies a runtime minimum interval after an active socket disconnects', async () => {
    const sockets: FakeSocket[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.setMinimumReconnectIntervalMs(1_000);
    transport.start();
    sockets[0].open();
    sockets[0].receive(handshakeResponse);
    await settleResponses();
    sockets[0].close();
    jest.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    transport.setMinimumReconnectIntervalMs(2_000);
    sockets[1].open();
    sockets[1].receive(handshakeResponse);
    await settleResponses();
    sockets[1].close();
    jest.advanceTimersByTime(1_999);
    expect(sockets).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    transport.close();
  });

  it('INIT-06 clears queued drain and reconnect work on close', () => {
    const sockets: FakeSocket[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      maxBufferedBytes: 1,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.start();
    sockets[0].open();
    sockets[0].bufferedAmount = 2;
    sockets[0].receive(handshakeResponse);
    expect(transport.send(ping)).toBe(true);
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    transport.close();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);

    const reconnect = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    reconnect.start();
    sockets[1].close();
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    reconnect.close();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(2);
  });

  it('warns once across failed connection attempts until a handshake succeeds', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const sockets: FakeSocket[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'test-credential',
      handshake,
      onResponse: () => undefined,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.start();
    sockets[0].onerror?.();
    sockets[0].close();
    jest.advanceTimersByTime(250);
    sockets[1].onerror?.();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Web SDK key');
    expect(warn.mock.calls[0][0]).not.toContain('test-credential');
    sockets[1].close();
    jest.advanceTimersByTime(500);
    sockets[2].open();
    sockets[2].receive(handshakeResponse);
    expect(transport.connectionState).toBe('connected');
    sockets[2].close();
    jest.advanceTimersByTime(250);
    sockets[3].onerror?.();
    expect(warn).toHaveBeenCalledTimes(2);
    transport.close();
  });

  it('honors server retry-after and stops retrying rejected credentials', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const sockets: FakeSocket[] = [];
    const diagnostics: string[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: () => undefined,
      onDiagnostic: (code) => diagnostics.push(code),
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    transport.start();
    sockets[0].open();
    sockets[0].receive(handshakeResponse);
    sockets[0].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'errorShutdown',
          value: create(Api.ErrorShutdownSchema, {
            grpcStatus: 8,
            grpcMessage: 'rate limited',
            rateLimited: create(Api.RateLimitedSchema, {
              retryAfter: create(DurationSchema, { seconds: 5n }),
            }),
          }),
        },
      }),
    );
    await settleResponses();
    expect(sockets[0].closes).toBe(1);
    jest.advanceTimersByTime(4999);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    sockets[1].onerror?.();
    sockets[1].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'errorShutdown',
          value: create(Api.ErrorShutdownSchema, {
            grpcStatus: 16,
            grpcMessage: 'rejected secret',
          }),
        },
      }),
    );
    await settleResponses();
    expect(diagnostics).toContain('websocket_authentication_rejected');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1][0]).toContain(
      'bitdrift rejected authentication (gRPC 16)',
    );
    expect(warn.mock.calls[1][0]).not.toContain('secret');
    jest.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
    transport.close();
  });

  it('closes on oversized incoming frames without invoking host handlers', () => {
    const socket = new FakeSocket();
    const onResponse = jest.fn();
    const diagnostics: string[] = [];
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse,
      onDiagnostic: (code) => diagnostics.push(code),
      maxMessageBytes: 100,
      createSocket: () => socket as unknown as WebSocket,
    });
    transport.start();
    socket.open();
    socket.onmessage?.({ data: new ArrayBuffer(106) } as MessageEvent);
    expect(socket.closes).toBe(1);
    expect(onResponse).not.toHaveBeenCalled();
    expect(diagnostics).toContain('websocket_response_rejected');
    transport.close();
  });

  it('NET-04 waits for an async response handler before processing the next binary frame', async () => {
    const socket = new FakeSocket();
    const handled: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      onResponse: async (response) => {
        handled.push(response.responseType.case);
        if (response.responseType.case === 'handshake') await gate;
      },
      createSocket: () => socket as unknown as WebSocket,
    });
    transport.start();
    socket.open();
    socket.receive(handshakeResponse);
    socket.receive(pongResponse);
    expect(handled).toEqual(['handshake']);
    release();
    await settleResponses();
    expect(handled).toEqual(['handshake', 'pong']);
    transport.close();
  });

  it('NET-04 closes an overloaded inbound queue and discards queued frames', async () => {
    const socket = new FakeSocket();
    const diagnostics: string[] = [];
    const handled: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      maxInboundQueuedBytes:
        toBinary(Api.ApiResponseSchema, handshakeResponse).byteLength +
        toBinary(Api.ApiResponseSchema, pongResponse).byteLength +
        2 * MUX_HEADER_BYTES,
      onResponse: async (response) => {
        handled.push(response.responseType.case);
        if (response.responseType.case === 'handshake') await gate;
      },
      onDiagnostic: (code) => diagnostics.push(code),
      createSocket: () => socket as unknown as WebSocket,
    });
    transport.start();
    socket.open();
    socket.receive(handshakeResponse);
    socket.receive(pongResponse);
    socket.receive(pongResponse);
    expect(socket.closes).toBe(1);
    expect(diagnostics).toContain('websocket_receive_queue_full');
    release();
    await settleResponses();
    expect(handled).toEqual(['handshake']);
    transport.close();
  });

  it('NET-04 bounds inbound message count even when frames are small', async () => {
    const socket = new FakeSocket();
    const diagnostics: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = new WebSocketTransport({
      url: 'wss://example.test/v1/mux/ws',
      apiKey: 'secret',
      handshake,
      maxInboundQueuedMessages: 2,
      onResponse: async (response) => {
        if (response.responseType.case === 'handshake') await gate;
      },
      onDiagnostic: (code) => diagnostics.push(code),
      createSocket: () => socket as unknown as WebSocket,
    });
    transport.start();
    socket.open();
    socket.receive(handshakeResponse);
    socket.receive(pongResponse);
    socket.receive(pongResponse);
    expect(socket.closes).toBe(1);
    expect(diagnostics).toContain('websocket_receive_queue_full');
    release();
    await settleResponses();
    transport.close();
  });
});
