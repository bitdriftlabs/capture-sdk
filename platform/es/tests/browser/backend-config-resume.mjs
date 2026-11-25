import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { WebSocket } from 'ws';
import { connectMux, hostOs } from './mux-wire.mjs';
import { ClientApiProto as Api } from '../../packages/browser/dist/index.js';
import { DataSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

const apiKey = process.env.BROWSER_API_KEY;
const url = process.env.BROWSER_BACKEND_WS_URL;
if (!apiKey || !url)
  throw new Error('BROWSER_API_KEY and BROWSER_BACKEND_WS_URL are required');

const deviceId = crypto.randomUUID();
const stringData = (value) =>
  create(DataSchema, { dataType: { case: 'stringData', value } });

function connection(configurationVersionNonce, observeMs) {
  return new Promise((resolve, reject) => {
    const { socket, sendPayload, onPayload } = connectMux(url, apiKey);
    let handshake = false;
    let opened = false;
    const updates = [];
    const responseTypes = [];
    let observation;
    let settled = false;
    const deadline = setTimeout(
      () =>
        finish(
          new Error(
            `WebSocket probe timed out (resumed=${Boolean(configurationVersionNonce)}, opened=${opened}, handshake=${handshake}, updates=${updates.length}, responses=${responseTypes.join(',')})`,
          ),
        ),
      10_000,
    );

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(observation);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
      if (error) reject(error);
      else resolve({ handshake, updates });
    }

    socket.on('error', finish);
    socket.on('close', (code) => {
      if (!settled) finish(new Error(`backend closed probe socket (${code})`));
    });
    socket.on('open', () => {
      opened = true;
      sendPayload(
        toBinary(
          Api.ApiRequestSchema,
          create(Api.ApiRequestSchema, {
            requestType: {
              case: 'handshake',
              value: create(Api.HandshakeRequestSchema, {
                sdkInstanceId: crypto.randomUUID(),
                configurationVersionNonce,
                staticDeviceMetadata: {
                  app_id: stringData('browser-demo'),
                  app_version: stringData('1.0.0'),
                  platform: stringData('android'),
                  os: stringData(hostOs),
                  sdk_version: stringData('0.0.0-web-preview'),
                  config_version: stringData('41'),
                  device_id: stringData(deviceId),
                },
                stateUpdate: create(Api.StateUpdateRequestSchema, {
                  startedSessions: [
                    create(Api.StateUpdateRequest_StartedSessionSchema, {
                      sessionId: crypto.randomUUID(),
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
      responseTypes.push(response.responseType.case);
      if (response.responseType.case === 'errorShutdown')
        return finish(new Error('backend rejected the WebSocket handshake'));
      if (response.responseType.case === 'handshake') handshake = true;
      if (response.responseType.case === 'configurationUpdate') {
        const update = response.responseType.value;
        updates.push(update.versionNonce);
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
      if (handshake && configurationVersionNonce && !observation)
        observation = setTimeout(() => finish(), observeMs);
      if (
        handshake &&
        !configurationVersionNonce &&
        updates.length &&
        !observation
      )
        observation = setTimeout(() => finish(), 100);
    });
  });
}

const initial = await connection('', 0);
if (!initial.handshake || initial.updates.length !== 1 || !initial.updates[0])
  throw new Error(
    'initial connection did not receive one versioned configuration',
  );
const resumed = await connection(initial.updates[0], 1_500);
if (!resumed.handshake || resumed.updates.length)
  throw new Error('matching configuration nonce caused a redundant update');
console.log(
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      initialConfigurationVersionNonce: initial.updates[0],
      resumedHandshake: resumed.handshake,
      redundantConfigurationUpdates: resumed.updates.length,
    },
    null,
    2,
  ),
);
