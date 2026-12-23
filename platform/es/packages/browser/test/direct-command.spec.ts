// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { TimestampSchema } from '@bufbuild/protobuf/wkt';
import {
  ClientApiProto as Api,
  initialize,
  WorkflowProto as W,
} from '../src/index.js';
import { DirectCommandController } from '../src/direct-command.js';
import {
  BdTailConfigurationsSchema,
  BdTailStreamSchema,
  DeviceCommandRequestSchema,
} from '../src/generated/bitdrift_public/protobuf/bdtail/v1/bdtail_config_pb.js';
import {
  WorkflowCommandSelectorSchema,
  WorkflowCommandSelector_RegisteredCommandSchema,
} from '../src/generated/bitdrift_public/protobuf/workflow/v1/workflow_command_pb.js';

import {
  frameMuxRecord,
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
  onclose?: () => void;
  sent: Uint8Array[] = [];
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  send(bytes: Uint8Array): void {
    this.sent.push(bytes.subarray(MUX_HEADER_BYTES));
  }
  receive(response: Api.ApiResponse): void {
    const bytes = frameMuxRecord(toBinary(Api.ApiResponseSchema, response));
    this.onmessage?.({
      data: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ),
    } as MessageEvent);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  requests(kind: string): Api.ApiRequest[] {
    return this.sent.slice(1).flatMap((bytes) => {
      const request = fromBinary(Api.ApiRequestSchema, bytes);
      return request.requestType.case === kind ? [request] : [];
    });
  }
}

function globals(): FakeSocket[] {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(local),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(session),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: 'entry' },
        entries: () => [{ key: 'entry' }],
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
  const sockets: FakeSocket[] = [];
  Object.defineProperty(globalThis, 'WebSocket', {
    value: class {
      constructor() {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      }
    },
    configurable: true,
  });
  return sockets;
}

async function waitFor(socket: FakeSocket, kind: string, count = 1) {
  for (let i = 0; i < 50; i += 1) {
    const requests = socket.requests(kind);
    if (requests.length >= count) return requests;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`missing ${kind}`);
}

describe('CMD-01 direct server command protocol', () => {
  it('waits for an Applied acceptance ACK, executes once, and sends a terminal update', async () => {
    const sockets = globals();
    const sdk = await initialize({
      appId: `direct-command-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: 'wss://example.test/v1/mux/ws',
      apiKey: 'test-key',
    });
    const socket = sockets[0];
    socket.open();
    const handshake = fromBinary(Api.ApiRequestSchema, socket.sent[0]);
    if (handshake.requestType.case !== 'handshake')
      throw new Error('missing handshake');
    const owner = handshake.requestType.value.sdkInstanceId;
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const commandId = crypto.randomUUID();
    const command = create(DeviceCommandRequestSchema, {
      commandId,
      sdkInstanceId: owner,
      expiresAt: create(TimestampSchema, {
        seconds: BigInt(Math.ceil(Date.now() / 1000) + 60),
      }),
      commandSelector: create(WorkflowCommandSelectorSchema, {
        commandSelector: {
          case: 'registeredCommand',
          value: create(WorkflowCommandSelector_RegisteredCommandSchema, {
            registeredCommandId: 'lookup',
          }),
        },
      }),
    });
    let calls = 0;
    sdk.registerCommand('lookup', () => {
      calls += 1;
      return { fields: { item: '42' } };
    });
    const configuration = create(Api.ApiResponseSchema, {
      responseType: {
        case: 'configurationUpdate',
        value: create(Api.ConfigurationUpdateSchema, {
          versionNonce: 'command-v1',
          updateType: {
            case: 'stateOfTheWorld',
            value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
              workflowsConfiguration: create(W.WorkflowsConfigurationSchema),
              bdtailConfiguration: create(BdTailConfigurationsSchema, {
                activeStreams: [
                  create(BdTailStreamSchema, {
                    streamId: commandId,
                    deviceCommand: command,
                  }),
                ],
              }),
            }),
          },
        }),
      },
    });
    socket.receive(configuration);
    await waitFor(socket, 'configurationUpdateAck');
    const accepted = (await waitFor(socket, 'deviceCommandUpdate'))[0];
    expect(accepted.requestType.case).toBe('deviceCommandUpdate');
    if (accepted.requestType.case !== 'deviceCommandUpdate')
      throw new Error('missing accepted update');
    expect(accepted.requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 1n,
      updateType: { case: 'accepted' },
    });
    expect(calls).toBe(0);
    socket.receive(configuration);
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(calls).toBe(0);
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'deviceCommandUpdateAck',
          value: create(Api.DeviceCommandUpdateAckSchema, {
            commandId,
            updateSequenceNumber: 1n,
            disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
          }),
        },
      }),
    );
    let terminal: Api.DeviceCommandUpdate | undefined;
    for (let i = 0; i < 50 && !terminal; i += 1) {
      for (const request of socket.requests('deviceCommandUpdate'))
        if (
          request.requestType.case === 'deviceCommandUpdate' &&
          request.requestType.value.updateSequenceNumber === 2n
        )
          terminal = request.requestType.value;
      if (!terminal) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(calls).toBe(1);
    expect(terminal).toMatchObject({
      commandId,
      updateSequenceNumber: 2n,
      updateType: { case: 'completed' },
    });
    if (terminal?.updateType.case !== 'completed')
      throw new Error('missing completed update');
    expect(terminal.updateType.value.context?.fields.item?.dataType).toEqual({
      case: 'stringData',
      value: '42',
    });
    expect(terminal.updateType.value.attachment?.attachmentType.case).toBe(
      'none',
    );
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'deviceCommandUpdateAck',
          value: create(Api.DeviceCommandUpdateAckSchema, {
            commandId,
            updateSequenceNumber: 2n,
            disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
          }),
        },
      }),
    );
    socket.receive(configuration);
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(calls).toBe(1);
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(
      logs.filter((log) => log.message === 'Command completed'),
    ).toHaveLength(1);
    await sdk.shutdown();
  });

  it('retries a retryable update and stops after server retirement', async () => {
    const commandId = crypto.randomUUID();
    const sent: Api.ApiRequest[] = [];
    let calls = 0;
    const controller = new DirectCommandController({
      sdkInstanceId: 'owner',
      connected: () => true,
      send: (request) => {
        sent.push(request);
        return true;
      },
      execute: async () => {
        calls += 1;
        return { succeeded: false, message: 'expected failure' };
      },
      retryMs: 10,
    });
    controller.dispatch([
      create(DeviceCommandRequestSchema, {
        commandId,
        sdkInstanceId: 'owner',
        expiresAt: create(TimestampSchema, {
          seconds: BigInt(Math.ceil(Date.now() / 1000) + 60),
        }),
        commandSelector: create(WorkflowCommandSelectorSchema, {
          commandSelector: {
            case: 'registeredCommand',
            value: create(WorkflowCommandSelector_RegisteredCommandSchema, {
              registeredCommandId: 'lookup',
            }),
          },
        }),
      }),
    ]);
    expect(sent[0].requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 1n,
    });
    controller.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 1n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.RETRYABLE,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(calls).toBe(0);
    controller.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 1n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(calls).toBe(1);
    expect(sent.at(-1)?.requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 2n,
      updateType: { case: 'failed' },
    });
    controller.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 2n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.RETIRED,
      }),
    );
    const count = sent.length;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sent).toHaveLength(count);
    controller.close();
  });

  it('retries a completed update after a same-owner document handoff without re-executing', async () => {
    globals();
    const owner = crypto.randomUUID();
    const commandId = crypto.randomUUID();
    const persistenceKey = `direct-command-test-${crypto.randomUUID()}`;
    const command = create(DeviceCommandRequestSchema, {
      commandId,
      sdkInstanceId: owner,
      expiresAt: create(TimestampSchema, {
        seconds: BigInt(Math.ceil(Date.now() / 1000) + 60),
      }),
      commandSelector: create(WorkflowCommandSelectorSchema, {
        commandSelector: {
          case: 'registeredCommand',
          value: create(WorkflowCommandSelector_RegisteredCommandSchema, {
            registeredCommandId: 'lookup',
          }),
        },
      }),
    });
    const firstSent: Api.ApiRequest[] = [];
    let calls = 0;
    const first = new DirectCommandController({
      sdkInstanceId: owner,
      persistenceKey,
      connected: () => true,
      send: (request) => (firstSent.push(request), true),
      execute: async () => {
        calls += 1;
        return { succeeded: true, fields: { item: '42' } };
      },
    });
    first.dispatch([command]);
    first.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 1n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(firstSent.at(-1)?.requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 2n,
      updateType: { case: 'completed' },
    });
    first.close(true);
    const recoveredSent: Api.ApiRequest[] = [];
    const recovered = new DirectCommandController({
      sdkInstanceId: owner,
      persistenceKey,
      connected: () => true,
      send: (request) => (recoveredSent.push(request), true),
      execute: async () => {
        calls += 1;
        return { succeeded: false };
      },
    });
    recovered.flush();
    expect(recoveredSent[0]?.requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 2n,
      updateType: { case: 'completed' },
    });
    recovered.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 2n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
      }),
    );
    recovered.dispatch([command]);
    expect(calls).toBe(1);
    expect(recoveredSent).toHaveLength(1);
    recovered.close();
  });

  it('reports an interrupted handler after handoff without invoking it twice', () => {
    globals();
    const owner = crypto.randomUUID();
    const commandId = crypto.randomUUID();
    const persistenceKey = `direct-command-test-${crypto.randomUUID()}`;
    const command = create(DeviceCommandRequestSchema, {
      commandId,
      sdkInstanceId: owner,
      expiresAt: create(TimestampSchema, {
        seconds: BigInt(Math.ceil(Date.now() / 1000) + 60),
      }),
      commandSelector: create(WorkflowCommandSelectorSchema, {
        commandSelector: {
          case: 'registeredCommand',
          value: create(WorkflowCommandSelector_RegisteredCommandSchema, {
            registeredCommandId: 'lookup',
          }),
        },
      }),
    });
    let calls = 0;
    const first = new DirectCommandController({
      sdkInstanceId: owner,
      persistenceKey,
      connected: () => true,
      send: () => true,
      execute: () => {
        calls += 1;
        return new Promise(() => undefined);
      },
    });
    first.dispatch([command]);
    first.onAck(
      create(Api.DeviceCommandUpdateAckSchema, {
        commandId,
        updateSequenceNumber: 1n,
        disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
      }),
    );
    first.close(true);
    const recoveredSent: Api.ApiRequest[] = [];
    const recovered = new DirectCommandController({
      sdkInstanceId: owner,
      persistenceKey,
      connected: () => true,
      send: (request) => (recoveredSent.push(request), true),
      execute: async () => {
        calls += 1;
        return { succeeded: true };
      },
    });
    recovered.flush();
    expect(recoveredSent[0]?.requestType.value).toMatchObject({
      commandId,
      updateSequenceNumber: 2n,
      updateType: { case: 'failed' },
    });
    expect(calls).toBe(1);
    recovered.close();
  });
});
