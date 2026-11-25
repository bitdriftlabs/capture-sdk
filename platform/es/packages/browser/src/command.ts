// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Owns the registry for application-provided command handlers. Compiles
 * command selectors and resolves registrations, then invokes handlers with
 * typed arguments, concurrency limits, deadlines, and cancellation.
 */

import type { WorkflowCommandSelector } from './generated/bitdrift_public/protobuf/workflow/v1/workflow_command_pb.js';
import type { Fields } from './types.js';

export type CommandArgument = string | number | boolean | bigint | Uint8Array;
export interface CommandInvocation {
  id: string;
  arguments: Readonly<Record<string, CommandArgument>>;
  signal: AbortSignal;
}
export interface CommandResult {
  message?: string;
  fields?: Fields;
}
export type CommandHandler = (
  invocation: CommandInvocation,
) => CommandResult | Promise<CommandResult>;

type EncodedArgument =
  | { kind: 'string'; value: string }
  | { kind: 'uint' | 'sint'; value: string }
  | { kind: 'double'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'binary'; value: number[] };

export interface BrowserCommandSelector {
  key: string;
  arguments: Record<string, EncodedArgument>;
}

export function compileCommandSelector(
  selector: WorkflowCommandSelector | undefined,
): BrowserCommandSelector {
  if (selector?.commandSelector.case !== 'registeredCommand')
    throw new Error('browser command requires a registered JavaScript handler');
  const key = selector.commandSelector.value.registeredCommandId;
  if (!key || key.length > 128) throw new Error('invalid browser command key');
  const values = Object.entries(selector.arguments);
  if (values.length > 100) throw new Error('browser command argument limit');
  const args: Record<string, EncodedArgument> = {};
  for (const [name, data] of values) {
    if (!name || name.length > 128)
      throw new Error('invalid browser command argument name');
    const entry = data.dataType;
    switch (entry.case) {
      case 'stringData':
        args[name] = { kind: 'string', value: entry.value };
        break;
      case 'intData':
      case 'sintData':
        args[name] = {
          kind: entry.case === 'intData' ? 'uint' : 'sint',
          value: entry.value.toString(),
        };
        break;
      case 'doubleData':
        if (!Number.isFinite(entry.value))
          throw new Error('invalid browser command double');
        args[name] = { kind: 'double', value: entry.value };
        break;
      case 'boolData':
        args[name] = { kind: 'bool', value: entry.value };
        break;
      case 'binaryData':
        if (entry.value.payload.byteLength > 64 * 1024)
          throw new Error('browser command binary argument limit');
        args[name] = {
          kind: 'binary',
          value: [...entry.value.payload],
        };
        break;
      default:
        throw new Error('unsupported browser command argument type');
    }
  }
  if (new TextEncoder().encode(JSON.stringify(args)).byteLength > 16 * 1024)
    throw new Error('browser command argument byte limit');
  return { key, arguments: args };
}

function decodeArguments(
  selector: BrowserCommandSelector,
): Record<string, CommandArgument> {
  const result: Record<string, CommandArgument> = {};
  for (const [key, entry] of Object.entries(selector.arguments)) {
    result[key] =
      entry.kind === 'uint' || entry.kind === 'sint'
        ? BigInt(entry.value)
        : entry.kind === 'binary'
          ? new Uint8Array(entry.value)
          : entry.value;
  }
  return result;
}

export class CommandRegistry {
  private readonly handlers = new Map<string, CommandHandler>();
  private readonly running = new Map<string, AbortController>();
  private readonly cancellationReasons = new WeakMap<AbortController, string>();
  private closed = false;

  constructor(private readonly timeoutMs = 5_000) {}

  register(key: string, handler: CommandHandler): () => void {
    if (
      !key ||
      key.length > 128 ||
      typeof handler !== 'function' ||
      (this.handlers.size >= 32 && !this.handlers.has(key)) ||
      this.closed
    )
      throw new Error('browser command registration rejected');
    this.handlers.set(key, handler);
    return () => {
      if (this.handlers.get(key) === handler) this.handlers.delete(key);
    };
  }

  unregister(key: string): boolean {
    return this.handlers.delete(key);
  }

  async run(
    selector: BrowserCommandSelector,
    id: string,
  ): Promise<{
    succeeded: boolean;
    message?: string;
    fields?: Fields;
    cancellationReason?: string;
  }> {
    const handler = this.handlers.get(selector.key);
    if (!handler) return { succeeded: false, message: 'command unknown' };
    if (this.running.has(selector.key) || this.running.size >= 10)
      return { succeeded: false, message: 'command busy' };
    const controller = new AbortController();
    this.running.set(selector.key, controller);
    const deadline = setTimeout(() => {
      if (controller.signal.aborted) return;
      this.cancellationReasons.set(controller, 'timeout');
      controller.abort();
    }, this.timeoutMs);
    let cancel!: () => void;
    const canceled = new Promise<undefined>((resolve) => {
      cancel = () => resolve(undefined);
      controller.signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() =>
          controller.signal.aborted
            ? undefined
            : handler({
                id,
                arguments: decodeArguments(selector),
                signal: controller.signal,
              }),
        ),
        canceled,
      ]);
      if (controller.signal.aborted)
        return {
          succeeded: false,
          message:
            this.cancellationReasons.get(controller) === 'timeout'
              ? 'command timed out'
              : 'command canceled',
          cancellationReason:
            this.cancellationReasons.get(controller) === 'timeout'
              ? undefined
              : this.cancellationReasons.get(controller),
        };
      return {
        succeeded: true,
        message: result?.message,
        fields: result?.fields,
      };
    } catch (error) {
      return { succeeded: false, message: String(error) };
    } finally {
      clearTimeout(deadline);
      controller.signal.removeEventListener('abort', cancel);
      this.running.delete(selector.key);
    }
  }

  close(): void {
    this.closed = true;
    this.cancelAll('sdk_shutdown');
    this.handlers.clear();
  }

  cancelAll(reason: string): void {
    for (const controller of this.running.values()) {
      if (controller.signal.aborted) continue;
      this.cancellationReasons.set(controller, reason);
      controller.abort();
    }
  }
}
