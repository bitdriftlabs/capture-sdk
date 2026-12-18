// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Handles commands initiated by the server over the WebSocket. Coordinates
 * invocation, terminal status messages, cancellation, and the IndexedDB
 * outbox that lets a confirmed same-tab reload finish reporting outcomes.
 */

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import type { DeviceCommandRequest } from './generated/bitdrift_public/protobuf/bdtail/v1/bdtail_config_pb.js';
import {
  ApiRequestSchema,
  DeviceCommandResultContextSchema,
  DeviceCommandUpdateSchema,
  DeviceCommandUpdate_AcceptedSchema,
  DeviceCommandUpdate_CompletedSchema,
  DeviceCommandUpdate_Completed_AttachmentSchema,
  DeviceCommandUpdate_Completed_Attachment_NoneSchema,
  DeviceCommandUpdate_FailedSchema,
  DeviceCommandUpdateAck_Disposition,
  type ApiRequest,
  type DeviceCommandUpdate,
  type DeviceCommandUpdateAck,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import { DataSchema } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  compileCommandSelector,
  type BrowserCommandSelector,
} from './command.js';
import type { Fields } from './types.js';

interface Entry {
  selector: BrowserCommandSelector;
  expiresAtMs: number;
  update: DeviceCommandUpdate;
  executing: boolean;
}

export interface DirectCommandResult {
  succeeded: boolean;
  message?: string;
  fields?: Fields;
}

export interface DirectCommandOptions {
  sdkInstanceId: string;
  persistenceKey?: string;
  send: (request: ApiRequest) => boolean;
  connected: () => boolean;
  execute: (
    selector: BrowserCommandSelector,
    commandId: string,
  ) => Promise<DirectCommandResult>;
  onDiagnostic?: (code: string, detail?: string) => void;
  retryMs?: number;
}

function resultContext(fields: Fields, message?: string) {
  const converted = { ...fields, ...(message ? { error: message } : {}) };
  return create(DeviceCommandResultContextSchema, {
    fields: Object.fromEntries(
      Object.entries(converted).map(([key, value]) => [
        key,
        create(DataSchema, {
          dataType:
            typeof value === 'boolean'
              ? { case: 'boolData', value }
              : typeof value === 'number' && Number.isFinite(value)
                ? { case: 'doubleData', value }
                : {
                    case: 'stringData',
                    value:
                      typeof value === 'string' ? value : JSON.stringify(value),
                  },
        }),
      ]),
    ),
  });
}

type PersistedEntry = {
  id: string;
  selector: BrowserCommandSelector;
  expiresAtMs: number;
  updateBase64: string;
  executing: boolean;
};

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8_192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function validPersistedSelector(
  value: unknown,
): value is BrowserCommandSelector {
  if (!value || typeof value !== 'object') return false;
  const selector = value as Record<string, unknown>;
  if (
    typeof selector.key !== 'string' ||
    !selector.key ||
    selector.key.length > 128 ||
    !selector.arguments ||
    typeof selector.arguments !== 'object' ||
    Array.isArray(selector.arguments)
  )
    return false;
  const argumentsList = Object.entries(selector.arguments);
  if (argumentsList.length > 100) return false;
  for (const [name, argument] of argumentsList) {
    if (!name || name.length > 128 || !argument || typeof argument !== 'object')
      return false;
    const { kind, value: data } = argument as Record<string, unknown>;
    if (
      !(
        (kind === 'string' && typeof data === 'string') ||
        ((kind === 'uint' || kind === 'sint') &&
          typeof data === 'string' &&
          /^-?\d+$/.test(data)) ||
        (kind === 'double' &&
          typeof data === 'number' &&
          Number.isFinite(data)) ||
        (kind === 'bool' && typeof data === 'boolean') ||
        (kind === 'binary' &&
          Array.isArray(data) &&
          data.length <= 64 * 1024 &&
          data.every(
            (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
          ))
      )
    )
      return false;
  }
  return (
    new TextEncoder().encode(JSON.stringify(selector.arguments)).byteLength <=
    16 * 1024
  );
}

/** Pending updates survive a proven same-tab document handoff with stable IDs. */
export class DirectCommandController {
  private readonly entries = new Map<string, Entry>();
  private readonly seen = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly options: DirectCommandOptions) {
    this.restore();
  }

  private persist(): void {
    if (!this.options.persistenceKey) return;
    try {
      const entries: PersistedEntry[] = [...this.entries].map(
        ([id, entry]) => ({
          id,
          selector: entry.selector,
          expiresAtMs: entry.expiresAtMs,
          updateBase64: encodeBase64(
            toBinary(DeviceCommandUpdateSchema, entry.update),
          ),
          executing: entry.executing,
        }),
      );
      const value = JSON.stringify({
        owner: this.options.sdkInstanceId,
        entries,
        seen: [...this.seen],
      });
      if (value.length > 1_048_576)
        throw new Error('direct command outbox size limit exceeded');
      sessionStorage.setItem(this.options.persistenceKey, value);
    } catch (error) {
      this.diagnostic('direct_command_persistence_failed', String(error));
    }
  }

  private restore(): void {
    if (!this.options.persistenceKey) return;
    try {
      const raw = sessionStorage.getItem(this.options.persistenceKey);
      if (!raw) return;
      if (raw.length > 1_048_576)
        throw new Error('direct command outbox size limit exceeded');
      const parsed = JSON.parse(raw) as {
        owner: string;
        entries: PersistedEntry[];
        seen: string[];
      };
      if (
        parsed.owner !== this.options.sdkInstanceId ||
        !Array.isArray(parsed.entries) ||
        parsed.entries.length > 64 ||
        !Array.isArray(parsed.seen) ||
        parsed.seen.length > 1_024
      )
        throw new Error('invalid direct command outbox');
      const isId = (id: string) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        );
      for (const id of parsed.seen) {
        if (typeof id !== 'string' || !isId(id))
          throw new Error('invalid direct command outbox ID');
        this.seen.add(id);
      }
      for (const row of parsed.entries) {
        if (
          !row ||
          !isId(row.id) ||
          !Number.isFinite(row.expiresAtMs) ||
          row.expiresAtMs <= Date.now() ||
          !validPersistedSelector(row.selector) ||
          typeof row.updateBase64 !== 'string' ||
          row.updateBase64.length > 1_048_576
        )
          continue;
        const update = fromBinary(
          DeviceCommandUpdateSchema,
          decodeBase64(row.updateBase64),
        );
        if (
          update.commandId !== row.id ||
          !(
            (update.updateSequenceNumber === 1n &&
              update.updateType.case === 'accepted') ||
            (update.updateSequenceNumber === 2n &&
              (update.updateType.case === 'completed' ||
                update.updateType.case === 'failed'))
          )
        )
          throw new Error('invalid direct command outbox update');
        if (row.executing && update.updateType.case === 'accepted') {
          update.updateSequenceNumber = 2n;
          update.updateType = {
            case: 'failed',
            value: create(DeviceCommandUpdate_FailedSchema, {
              context: resultContext({}, 'command interrupted by navigation'),
            }),
          };
          this.diagnostic('direct_command_interrupted', row.id);
        }
        this.entries.set(row.id, {
          selector: row.selector,
          expiresAtMs: row.expiresAtMs,
          update,
          executing: false,
        });
        this.seen.add(row.id);
      }
      this.persist();
    } catch (error) {
      this.entries.clear();
      this.seen.clear();
      this.diagnostic('direct_command_outbox_rejected', String(error));
      try {
        sessionStorage.removeItem(this.options.persistenceKey);
      } catch {
        // Browser storage may be disabled.
      }
    }
  }

  private diagnostic(code: string, detail?: string): void {
    try {
      this.options.onDiagnostic?.(code, detail);
    } catch {
      // Host callbacks cannot interrupt command delivery.
    }
  }

  dispatch(commands: DeviceCommandRequest[]): void {
    if (this.closed) return;
    for (const command of commands) {
      if (this.seen.has(command.commandId)) continue;
      if (this.entries.size >= 64 || this.seen.size >= 1_024) {
        this.diagnostic('direct_command_limit');
        break;
      }
      try {
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            command.commandId,
          ) ||
          command.sdkInstanceId !== this.options.sdkInstanceId ||
          !command.expiresAt
        )
          throw new Error('command identity or owner mismatch');
        const expiresAtMs =
          Number(command.expiresAt.seconds) * 1000 +
          command.expiresAt.nanos / 1_000_000;
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now())
          throw new Error('command deadline expired');
        const selector = compileCommandSelector(command.commandSelector);
        this.seen.add(command.commandId);
        this.entries.set(command.commandId, {
          selector,
          expiresAtMs,
          update: create(DeviceCommandUpdateSchema, {
            commandId: command.commandId,
            updateSequenceNumber: 1n,
            updateType: {
              case: 'accepted',
              value: create(DeviceCommandUpdate_AcceptedSchema),
            },
          }),
          executing: false,
        });
      } catch (error) {
        this.diagnostic('direct_command_rejected', String(error));
      }
    }
    this.persist();
    this.flush();
  }

  onAck(ack: DeviceCommandUpdateAck): void {
    const entry = this.entries.get(ack.commandId);
    if (
      !entry ||
      entry.update.updateSequenceNumber !== ack.updateSequenceNumber
    )
      return;
    if (ack.disposition === DeviceCommandUpdateAck_Disposition.RETIRED) {
      this.entries.delete(ack.commandId);
      this.persist();
      this.diagnostic('direct_command_retired', ack.error);
      return;
    }
    if (ack.disposition !== DeviceCommandUpdateAck_Disposition.APPLIED) return;
    if (entry.update.updateType.case === 'accepted') {
      if (entry.executing) return;
      entry.executing = true;
      this.persist();
      void this.execute(ack.commandId, entry);
    } else {
      this.entries.delete(ack.commandId);
      this.persist();
    }
  }

  flush(): void {
    if (this.closed || !this.options.connected()) return;
    let expired = false;
    for (const [id, entry] of this.entries) {
      if (Date.now() >= entry.expiresAtMs) {
        this.entries.delete(id);
        expired = true;
        this.diagnostic('direct_command_expired', id);
        continue;
      }
      if (entry.executing && entry.update.updateType.case === 'accepted')
        continue;
      try {
        this.options.send(
          create(ApiRequestSchema, {
            requestType: { case: 'deviceCommandUpdate', value: entry.update },
          }),
        );
      } catch (error) {
        this.diagnostic('direct_command_send_failed', String(error));
      }
    }
    if (expired) this.persist();
    this.schedule();
  }

  close(preserveOutbox = false): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.entries.clear();
    this.seen.clear();
    if (this.options.persistenceKey && !preserveOutbox)
      try {
        sessionStorage.removeItem(this.options.persistenceKey);
      } catch {
        // Browser storage may be disabled.
      }
  }

  private schedule(): void {
    if (this.timer || !this.entries.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, this.options.retryMs ?? 1_000);
  }

  private async execute(id: string, entry: Entry): Promise<void> {
    let result: DirectCommandResult;
    try {
      result =
        Date.now() >= entry.expiresAtMs
          ? { succeeded: false, message: 'command deadline expired' }
          : await this.options.execute(entry.selector, id);
    } catch (error) {
      result = { succeeded: false, message: String(error) };
    }
    if (this.closed || this.entries.get(id) !== entry) return;
    entry.update = create(DeviceCommandUpdateSchema, {
      commandId: id,
      updateSequenceNumber: 2n,
      updateType: result.succeeded
        ? {
            case: 'completed',
            value: create(DeviceCommandUpdate_CompletedSchema, {
              context: resultContext(result.fields ?? {}),
              attachment: create(
                DeviceCommandUpdate_Completed_AttachmentSchema,
                {
                  attachmentType: {
                    case: 'none',
                    value: create(
                      DeviceCommandUpdate_Completed_Attachment_NoneSchema,
                    ),
                  },
                },
              ),
            }),
          }
        : {
            case: 'failed',
            value: create(DeviceCommandUpdate_FailedSchema, {
              context: resultContext(result.fields ?? {}, result.message),
            }),
          },
    });
    entry.executing = false;
    this.persist();
    this.flush();
  }
}
