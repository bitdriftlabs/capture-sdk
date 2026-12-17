// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Manages the browser WebSocket for SDK authentication and binary protobuf
 * messages. Bounds incoming and outgoing queues, sequences responses, and
 * coordinates reconnects, server backoff, and page suspension.
 */

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ApiRequestSchema,
  ApiResponseSchema,
  type ApiRequest,
  type ApiResponse,
  type HandshakeRequest,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';

import {
  frameMuxRecord,
  inflateMuxRecord,
  MUX_HEADER_BYTES,
  MUX_MAX_SERVER_PAYLOAD_BYTES,
  MUX_PROTOCOL,
  MuxRecordDecoder,
  muxProtocols,
} from './mux-record.js';

// The transport also accepts injected sockets without a global WebSocket constructor.
const WEBSOCKET_OPEN_STATE = 1;
const GRPC_UNAUTHENTICATED = 16;

export const DEFAULT_MAX_WEBSOCKET_MESSAGE_BYTES = 1024 * 1024;

export interface TransportOptions {
  url: string;
  apiKey: string;
  handshake: HandshakeRequest;
  onResponse: (response: ApiResponse) => void | Promise<void>;
  onDiagnostic?: (code: string, detail?: string) => void;
  maxMessageBytes?: number;
  maxQueuedMessages?: number;
  maxQueuedBytes?: number;
  maxInboundQueuedMessages?: number;
  maxInboundQueuedBytes?: number;
  maxBufferedBytes?: number;
  createSocket?: (url: string, protocols: string[]) => WebSocket;
}

/** One socket per instance. The owner persists upload work before submitting it here. */
export class WebSocketTransport {
  private socket?: WebSocket;
  private readonly queue: Uint8Array[] = [];
  private readonly inboundQueue: Array<{
    data: unknown;
    socket: WebSocket;
    bytes: number;
    decoder: MuxRecordDecoder;
  }> = [];
  private queuedBytes = 0;
  private inboundQueuedMessages = 0;
  private inboundQueuedBytes = 0;
  private processingInbound = false;
  private connected = false;
  private closed = false;
  private suspended = false;
  private connectionWarning?: 'general' | 'authentication';
  private attempts = 0;
  private retryAfterUntilMs = 0;
  private minimumReconnectIntervalMs = 0;
  private lastActiveDisconnectMs = Number.NEGATIVE_INFINITY;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private readonly maxMessageBytes: number;
  private readonly maxInboundRecordBytes: number;
  private readonly maxQueuedMessages: number;
  private readonly maxQueuedBytes: number;
  private readonly maxInboundQueuedMessages: number;
  private readonly maxInboundQueuedBytes: number;
  private readonly maxBufferedBytes: number;

  constructor(private readonly options: TransportOptions) {
    const url = new URL(options.url);
    if (
      url.protocol !== 'wss:' &&
      !(
        url.protocol === 'ws:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      )
    )
      throw new Error('browser transport requires wss outside localhost');
    if (url.username || url.password || url.searchParams.has('api_key'))
      throw new Error(
        'browser credentials must not appear in the WebSocket URL',
      );
    this.maxMessageBytes =
      options.maxMessageBytes ?? DEFAULT_MAX_WEBSOCKET_MESSAGE_BYTES;
    this.maxInboundRecordBytes =
      options.maxMessageBytes ?? MUX_MAX_SERVER_PAYLOAD_BYTES;
    this.maxQueuedMessages = options.maxQueuedMessages ?? 256;
    this.maxQueuedBytes = options.maxQueuedBytes ?? 2 * 1024 * 1024;
    this.maxInboundQueuedMessages = options.maxInboundQueuedMessages ?? 128;
    this.maxInboundQueuedBytes =
      options.maxInboundQueuedBytes ??
      2 * (this.maxInboundRecordBytes + MUX_HEADER_BYTES);
    this.maxBufferedBytes = options.maxBufferedBytes ?? 256 * 1024;
  }

  setConfigurationVersionNonce(nonce: string): void {
    this.options.handshake.configurationVersionNonce = nonce;
  }

  setRuntimeVersionNonce(nonce: string): void {
    this.options.handshake.runtimeVersionNonce = nonce;
  }

  setMinimumReconnectIntervalMs(intervalMs: number): void {
    this.minimumReconnectIntervalMs = intervalMs;
  }

  get connectionState():
    | 'connected'
    | 'connecting'
    | 'disconnected'
    | 'suspended'
    | 'closed' {
    if (this.closed) return 'closed';
    if (this.suspended) return 'suspended';
    if (this.connected) return 'connected';
    return this.socket ? 'connecting' : 'disconnected';
  }

  private diagnostic(code: string, detail?: string): void {
    try {
      this.options.onDiagnostic?.(code, detail);
    } catch {
      /* Host callbacks cannot break the transport. */
    }
  }

  private warnConnectionFailure(
    reason: string,
    kind: 'general' | 'authentication' = 'general',
  ): void {
    if (
      this.connectionWarning &&
      (kind === 'general' || this.connectionWarning === 'authentication')
    )
      return;
    this.connectionWarning = kind;
    try {
      console.warn(`[Capture Web] WebSocket connection failed. ${reason}`);
    } catch {
      // An application-provided console method must not interrupt reconnects.
    }
  }

  start(): void {
    if (!this.closed && !this.suspended && !this.socket) this.open();
  }

  send(request: ApiRequest): boolean {
    if (this.closed) return false;
    const frame = this.encodeFrame(request);
    if (!frame) return false;
    if (
      frame.byteLength > this.maxMessageBytes + MUX_HEADER_BYTES ||
      this.queue.length >= this.maxQueuedMessages ||
      this.queuedBytes + frame.byteLength > this.maxQueuedBytes
    ) {
      this.diagnostic('websocket_queue_full');
      return false;
    }
    this.queue.push(frame);
    this.queuedBytes += frame.byteLength;
    this.drain();
    return true;
  }

  /** Sends ephemeral traffic without filling or replaying the transport queue. */
  sendImmediately(request: ApiRequest): boolean {
    const socket = this.socket;
    if (
      !this.connected ||
      socket?.readyState !== WEBSOCKET_OPEN_STATE ||
      this.queue.length ||
      socket.bufferedAmount >= this.maxBufferedBytes
    )
      return false;
    const frame = this.encodeFrame(request);
    if (!frame || frame.byteLength > this.maxMessageBytes + MUX_HEADER_BYTES)
      return false;
    return this.writeFrame(socket, frame);
  }

  private encodeFrame(request: ApiRequest): Uint8Array | undefined {
    try {
      return frameMuxRecord(toBinary(ApiRequestSchema, request));
    } catch (error) {
      this.diagnostic('websocket_encode_failed', String(error));
      return undefined;
    }
  }

  private writeFrame(socket: WebSocket, frame: Uint8Array): boolean {
    try {
      socket.send(frame);
      return true;
    } catch (error) {
      this.diagnostic('websocket_send_failed', String(error));
      socket.close();
      return false;
    }
  }

  suspend(): void {
    this.suspended = true;
    this.clearTimers();
    this.connected = false;
    this.socket?.close();
    this.socket = undefined;
    this.clearInboundQueue();
  }

  resume(): void {
    if (this.closed) return;
    this.suspended = false;
    this.start();
  }

  close(): void {
    this.closed = true;
    this.suspend();
    this.queue.length = 0;
    this.queuedBytes = 0;
  }

  private clearInboundQueue(): void {
    for (const frame of this.inboundQueue) {
      this.inboundQueuedMessages -= 1;
      this.inboundQueuedBytes -= frame.bytes;
    }
    this.inboundQueue.length = 0;
  }

  private open(): void {
    let socket: WebSocket;
    try {
      socket = (
        this.options.createSocket ??
        ((url, protocols) => new WebSocket(url, protocols))
      )(this.options.url, muxProtocols(this.options.apiKey));
    } catch (error) {
      this.diagnostic('websocket_open_failed', String(error));
      this.warnConnectionFailure(
        'The browser could not create the WebSocket. Check the endpoint and browser security policy.',
      );
      this.scheduleReconnect();
      return;
    }
    const decoder = new MuxRecordDecoder(this.maxInboundRecordBytes);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (this.socket !== socket || this.suspended || this.closed) return;
      try {
        if (socket.protocol !== MUX_PROTOCOL) {
          this.diagnostic('websocket_protocol_rejected');
          this.warnConnectionFailure(
            'The endpoint did not negotiate the bitdrift WebSocket protocol.',
          );
          socket.close();
          return;
        }
        const handshake = toBinary(
          ApiRequestSchema,
          create(ApiRequestSchema, {
            requestType: { case: 'handshake', value: this.options.handshake },
          }),
        );
        if (handshake.byteLength > this.maxMessageBytes) {
          this.diagnostic('websocket_handshake_too_large');
          this.warnConnectionFailure(
            'The SDK handshake exceeds the WebSocket message limit.',
          );
          socket.close();
          return;
        }
        socket.send(frameMuxRecord(handshake));
      } catch (error) {
        this.diagnostic('websocket_send_failed', String(error));
        this.warnConnectionFailure('The SDK could not send its handshake.');
        socket.close();
      }
    };
    socket.onmessage = (event: MessageEvent) => {
      this.enqueueInbound(event.data, socket, decoder);
    };
    socket.onerror = () => {
      if (this.socket !== socket || this.suspended || this.closed) return;
      this.diagnostic('websocket_error');
      if (!this.connected)
        this.warnConnectionFailure(
          'The browser did not expose the cause. Check the endpoint, network, Web SDK key, and its allowed origins.',
        );
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      if (this.connected) this.lastActiveDisconnectMs = Date.now();
      this.socket = undefined;
      this.connected = false;
      this.clearInboundQueue();
      this.diagnostic('websocket_closed');
      this.scheduleReconnect();
    };
  }

  private enqueueInbound(
    data: unknown,
    socket: WebSocket,
    decoder: MuxRecordDecoder,
  ): void {
    if (this.socket !== socket) return;
    const bytes =
      data instanceof ArrayBuffer
        ? data.byteLength
        : data instanceof Blob
          ? data.size
          : undefined;
    if (
      bytes === undefined ||
      bytes > this.maxInboundRecordBytes + MUX_HEADER_BYTES
    ) {
      this.diagnostic(
        'websocket_response_rejected',
        'invalid or oversized binary WebSocket message',
      );
      socket.close();
      return;
    }
    if (
      this.inboundQueuedMessages >= this.maxInboundQueuedMessages ||
      bytes > this.maxInboundQueuedBytes - this.inboundQueuedBytes
    ) {
      this.diagnostic('websocket_receive_queue_full');
      socket.close();
      return;
    }
    this.inboundQueue.push({ data, socket, bytes, decoder });
    this.inboundQueuedMessages += 1;
    this.inboundQueuedBytes += bytes;
    void this.processInbound();
  }

  private async processInbound(): Promise<void> {
    if (this.processingInbound) return;
    this.processingInbound = true;
    try {
      while (this.inboundQueue.length) {
        const frame = this.inboundQueue.shift()!;
        try {
          await this.receive(frame.data, frame.socket, frame.decoder);
        } finally {
          this.inboundQueuedMessages -= 1;
          this.inboundQueuedBytes -= frame.bytes;
        }
      }
    } finally {
      this.processingInbound = false;
    }
  }

  private async receive(
    data: unknown,
    socket: WebSocket,
    decoder: MuxRecordDecoder,
  ): Promise<void> {
    if (this.socket !== socket) return;
    try {
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(await (data as Blob).arrayBuffer());
      if (this.socket !== socket) return;
      for (const record of decoder.push(bytes)) {
        const payload = record.compressed
          ? await inflateMuxRecord(record.payload, this.maxInboundRecordBytes)
          : record.payload;
        if (this.socket !== socket) return;
        await this.handleResponse(
          fromBinary(ApiResponseSchema, payload),
          socket,
        );
      }
    } catch (error) {
      if (this.socket !== socket) return;
      this.diagnostic('websocket_response_rejected', String(error));
      socket.close();
    }
  }

  private async handleResponse(
    response: ApiResponse,
    socket: WebSocket,
  ): Promise<void> {
    if (!response.responseType.case) throw new Error('empty API response');
    if (response.responseType.case === 'handshake') {
      this.connected = true;
      this.connectionWarning = undefined;
      this.attempts = 0;
      this.retryAfterUntilMs = 0;
      this.drain();
    }
    if (response.responseType.case === 'errorShutdown') {
      const shutdown = response.responseType.value;
      const connecting = !this.connected;
      const duration = shutdown.rateLimited?.retryAfter;
      if (duration) {
        const delay = Math.max(
          0,
          Number(duration.seconds) * 1000 + duration.nanos / 1_000_000,
        );
        this.retryAfterUntilMs = Math.max(
          this.retryAfterUntilMs,
          Date.now() +
            (Number.isFinite(delay) ? delay : Number.MAX_SAFE_INTEGER),
        );
      }
      if (this.connected) this.lastActiveDisconnectMs = Date.now();
      this.connected = false;
      this.diagnostic(
        'websocket_server_shutdown',
        `${shutdown.grpcStatus}: ${shutdown.grpcMessage}`,
      );
      if (shutdown.grpcStatus === GRPC_UNAUTHENTICATED) {
        this.suspended = true;
        this.diagnostic('websocket_authentication_rejected');
        this.warnConnectionFailure(
          `bitdrift rejected authentication (gRPC ${GRPC_UNAUTHENTICATED}). Verify the Web SDK key and that it allows this page’s origin.`,
          'authentication',
        );
      } else if (connecting) {
        this.warnConnectionFailure(
          `bitdrift closed the connection during the handshake (gRPC ${shutdown.grpcStatus}).`,
        );
      }
    }
    try {
      const processing = this.options.onResponse(response);
      if (processing) await processing;
    } catch (error) {
      this.diagnostic('websocket_response_handler_failed', String(error));
    }
    if (response.responseType.case === 'errorShutdown') socket.close();
  }

  private drain(): void {
    const socket = this.socket;
    if (
      !this.connected ||
      !socket ||
      socket.readyState !== WEBSOCKET_OPEN_STATE
    )
      return;
    while (this.queue.length && socket.bufferedAmount < this.maxBufferedBytes) {
      const frame = this.queue.shift()!;
      this.queuedBytes -= frame.byteLength;
      if (!this.writeFrame(socket, frame)) return;
    }
    if (this.queue.length && !this.drainTimer) {
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined;
        this.drain();
      }, 50);
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.suspended || this.reconnectTimer) return;
    const exponential = Math.min(30_000, 250 * 2 ** Math.min(this.attempts, 7));
    const delay = Math.min(
      2_147_483_647,
      Math.max(
        exponential,
        this.retryAfterUntilMs - Date.now(),
        this.lastActiveDisconnectMs +
          this.minimumReconnectIntervalMs -
          Date.now(),
      ),
    );
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (
        Date.now() < this.retryAfterUntilMs ||
        Date.now() <
          this.lastActiveDisconnectMs + this.minimumReconnectIntervalMs
      )
        this.scheduleReconnect();
      else this.start();
    }, delay);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.reconnectTimer = undefined;
    this.drainTimer = undefined;
  }
}
