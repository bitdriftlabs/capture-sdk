// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Provides the SDK's public entry point and coordinates a browser instance from
 * initialization through shutdown. Connects event staging, session attribution,
 * configuration, filters, workflow evaluation, storage, and upload delivery.
 */

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { base64Encode } from '@bufbuild/protobuf/wire';
import { TabSession } from './session.js';
import { IndexedDbLogStore, MemoryLogStore } from './storage.js';
import { WebSocketTransport } from './transport.js';
import { CaptureUploader } from './upload.js';
import { WorkflowDebugger } from './workflow-debug.js';
import {
  ApiRequestSchema,
  ConfigurationUpdateAckSchema,
  ConfigurationUpdateAck_NackSchema,
  HandshakeRequestSchema,
  RuntimeUpdateSchema,
  StateUpdateRequestSchema,
  StateUpdateRequest_OpaqueEntityUpdateSchema,
  StateUpdateRequest_StartedSessionSchema,
  type ApiResponse,
  type ClientStateUpdate,
  type FlushBuffers,
  type RuntimeUpdate,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import {
  DataSchema,
  LogType,
} from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import { StateScope } from './generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import {
  parseServerStateUpdates,
  type ServerStateChange,
} from './server-state.js';
import { BufferRouter } from './buffer-config.js';
import { FilterChain } from './filter-config.js';
import { BufferConfigListSchema } from './generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import { FiltersConfigurationSchema } from './generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import { BrowserSpan, type SpanOptions } from './span.js';
import {
  CommandRegistry,
  type BrowserCommandSelector,
  type CommandHandler,
} from './command.js';
import {
  DirectCommandController,
  type DirectCommandResult,
} from './direct-command.js';
import { resolveGeneratedFields } from './generated-log.js';
import { sankeyPathId } from './sankey.js';
import {
  resolveMetricTags,
  evaluateMetricTagSets,
  resolveMetricValue,
  selectMetricEffects,
} from './metric-value.js';
import { detectBrowserOs } from './operating-system.js';
import { encodeLiveTailUpload } from './wire.js';
import { buildIssueReport, type IssueLocation } from './issue-report.js';
import {
  REPLAY_FRAME_BUDGET_MS,
  type Recording,
  type ReplayEmitter,
  type ReplayRecorder,
} from './session-replay.js';
import type {
  BrowserLog,
  BrowserOptions,
  BrowserStatus,
  CaptureBatch,
  Fields,
  FieldValue,
  GeneratedLogOutput,
  LogLevel,
  LogStore,
  MetricOutput,
  PendingWorkflowCommand,
  SankeyOutput,
  WorkflowCommitLoss,
} from './types.js';
import { WorkflowEngine, evaluateMatcher } from './workflow.js';
import { RegexEvaluationError, RegexWorker } from './browser-regex.js';
import type {
  Matcher,
  WorkflowDefinition,
  WorkflowEffect,
} from './workflow.js';
import {
  compileLogMatcher,
  compileWorkflows,
  decodeWorkflows,
  encodeWorkflows,
  type WorkflowsConfiguration,
} from './workflow-proto.js';
import type { WorkflowSnapshot } from './workflow.js';

export type {
  BrowserLog,
  BrowserOptions,
  BrowserSessionConfiguration,
  BrowserStatus,
  CaptureBatch,
  Fields,
  GeneratedLogOutput,
  FieldValue,
  LogLevel,
  LogStore,
  MetricOutput,
  PendingWorkflowCommand,
  SankeyOutput,
  WorkflowCommitLoss,
} from './types.js';
export type {
  Matcher,
  ValueMatcher,
  WorkflowAction,
  WorkflowDefinition,
  WorkflowEffect,
  WorkflowSnapshot,
} from './workflow.js';
export { MemoryLogStore, IndexedDbLogStore } from './storage.js';
export { BrowserSpan } from './span.js';
export type { SpanOptions, SpanResult } from './span.js';
export type {
  CommandArgument,
  CommandHandler,
  CommandInvocation,
  CommandResult,
} from './command.js';
export { WorkflowEngine, matches } from './workflow.js';
export { encodeCaptureUpload, encodeMetricUpload } from './wire.js';
export {
  compileWorkflows,
  decodeWorkflows,
  encodeWorkflows,
  WorkflowsConfigurationSchema,
} from './workflow-proto.js';
export type { ReplayRecorder } from './session-replay.js';
export type { WorkflowsConfiguration } from './workflow-proto.js';
export * as WorkflowProto from './generated/bitdrift_public/protobuf/workflow/v1/workflow_pb.js';
export * as LogMatcherProto from './generated/bitdrift_public/protobuf/matcher/v1/log_matcher_pb.js';
export * as ValueMatcherProto from './generated/bitdrift_public/protobuf/value_matcher/v1/value_matcher_pb.js';
export * as ClientApiProto from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';

const instances = new Map<string, Promise<BrowserCapture>>();
const connectionSlot = Symbol.for('@bitdrift/browser/connection-slot');
const connectionWindow = () =>
  window as unknown as Window & Record<symbol, symbol | undefined>;
export const BROWSER_SDK_VERSION = '0.0.0-web-preview';
const MAX_PREINIT_LOGS = 1000;
const MAX_PREINIT_BYTES = 1024 * 1024;
const MAX_FIELD_PROVIDERS = 32;
const REPLAY_ENABLED_KEY = 'session_replay.screens.enabled';
const REPLAY_INTERVAL_KEY = 'session_replay.screens.interval_ms';
const DEFAULT_REPLAY_INTERVAL_MS = 3_000;
const MIN_REPLAY_INTERVAL_MS = 1_000;
const DEFAULT_INACTIVITY_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_LOG_BYTES = 64 * 1024;
const DEFAULT_MAX_WEB_REPLAY_LOG_BYTES = 512 * 1024;
const MAX_PENDING_REPLAY_BYTES = 16 * 1024 * 1024;
const MAX_GENERATED_EVENTS = 64;
const MAX_GENERATED_BYTES = 512 * 1024;
const SHUTDOWN_DRAIN_MS = 2_000;
const MAX_MEMORY_LOG_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FIELDS = 128;
const DEFAULT_MAX_STAGED_LOGS = 1000;
const DEFAULT_MAX_STAGED_BYTES = 1024 * 1024;
const DEFAULT_MAX_STAGED_STATE_CHANGES = 128;
const DEFAULT_MAX_STAGED_STATE_BYTES = 64 * 1024;
const preInitLogs: Array<{
  level: LogLevel;
  message: string;
  fields: Fields;
  timestampMs: number;
  bytes: number;
}> = [];
let preInitBytes = 0;
let preInitDropped = 0;

async function retryAbortedWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'AbortError')
      throw error;
    return write();
  }
}

function namespace(
  options: BrowserOptions,
  endpoint = options.endpoint,
): string {
  // IndexedDB already partitions by origin. Credentials and transport route
  // changes must not strand retained logs or pending uploads for this app.
  const key = `${options.appId}|${endpoint}`;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1)
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return `${options.appId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}-${(hash >>> 0).toString(16)}`;
}

function muxWebSocketUrl(endpoint: string): string {
  const url = new URL('/v1/mux/ws', endpoint);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('endpoint must be an HTTP or HTTPS API URL');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

function installationNamespaces(
  options: BrowserOptions,
  legacyKey: string,
): [string, ...string[]] {
  try {
    const url = new URL(options.endpoint);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (url.href === `${url.origin}/`)
        return [
          namespace(options, url.origin),
          legacyKey,
          namespace(options, url.href),
        ];
      return [namespace(options, url.href), legacyKey];
    }
  } catch {
    // Preserve the existing namespace for non-URL endpoint values.
  }
  return [legacyKey];
}

class FieldLimit extends Error {
  constructor(
    readonly limit: 'bytes' | 'fields',
    readonly attempted: number,
  ) {
    super(`browser field snapshot ${limit} limit`);
  }
}

/** Snapshot JSON data with bounded traversal before allocating an encoded copy. */
function snapshotFields(
  fields: Fields,
  maxBytes = DEFAULT_MAX_LOG_BYTES,
  maxFields = DEFAULT_MAX_FIELDS,
): Fields {
  return copyFields(fields, maxBytes, maxFields).fields;
}

function copyFields(
  fields: Fields,
  maxBytes: number,
  maxFields: number,
  copyValues = true,
) {
  let remaining = maxBytes;
  const charge = (size: number) => {
    remaining -= size;
    if (remaining < 0) throw new FieldLimit('bytes', maxBytes - remaining);
  };
  const seen = new Set<object>();
  const copy = (value: FieldValue, depth: number): FieldValue => {
    charge(typeof value === 'string' ? value.length + 2 : 1);
    if (value === null || typeof value !== 'object')
      return typeof value === 'number' && !Number.isFinite(value)
        ? null
        : value;
    if (depth >= 64 || seen.has(value))
      throw new Error('invalid or deeply nested browser log field');
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > remaining) charge(value.length);
        const result: FieldValue[] | undefined = copyValues ? [] : undefined;
        for (let index = 0; index < value.length; index++) {
          const entry = Object.getOwnPropertyDescriptor(value, index)?.value;
          const field = copy(entry ?? null, depth + 1);
          result?.push(field);
        }
        return result ?? value;
      }
      const result: Fields | undefined = copyValues ? {} : undefined;
      let count = 0;
      for (const key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        if (depth === 0 && ++count > maxFields)
          throw new FieldLimit('fields', count);
        charge(key.length + 3);
        const entry = Object.getOwnPropertyDescriptor(value, key)?.value;
        if (typeof entry === 'bigint') throw new Error('invalid bigint field');
        if (
          entry !== undefined &&
          typeof entry !== 'function' &&
          typeof entry !== 'symbol'
        ) {
          const field = copy(entry, depth + 1);
          if (result)
            Object.defineProperty(result, key, {
              value: field,
              enumerable: true,
              configurable: true,
              writable: true,
            });
        }
      }
      return result ?? value;
    } finally {
      seen.delete(value);
    }
  };
  return { fields: copy(fields, 0) as Fields, remaining };
}

/** Bounded document-memory staging before the first successful browser initialization. */
export function logBeforeInitialize(
  level: LogLevel,
  message: string,
  fields: Fields = {},
): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof message !== 'string' || message.length > MAX_PREINIT_BYTES) {
      preInitDropped += 1;
      return;
    }
    const copy = snapshotFields(fields, MAX_PREINIT_BYTES - message.length);
    const timestampMs = Date.now();
    const bytes = new TextEncoder().encode(
      JSON.stringify({ level, message, fields: copy, timestampMs }),
    ).byteLength;
    if (bytes > MAX_PREINIT_BYTES) {
      preInitDropped += 1;
      return;
    }
    preInitLogs.push({ level, message, fields: copy, timestampMs, bytes });
    preInitBytes += bytes;
    while (
      preInitLogs.length > MAX_PREINIT_LOGS ||
      preInitBytes > MAX_PREINIT_BYTES
    ) {
      preInitBytes -= preInitLogs.shift()!.bytes;
      preInitDropped += 1;
    }
  } catch {
    preInitDropped += 1;
  }
}

/** Browser initialization is explicit; importing this module is safe during SSR. */
export function initialize(options: BrowserOptions): Promise<BrowserCapture> {
  if (typeof window === 'undefined' || typeof crypto === 'undefined')
    return Promise.reject(
      new Error('@bitdrift/browser requires a browser window'),
    );
  if (!options.appId || !options.endpoint || !options.apiKey)
    return Promise.reject(
      new Error('appId, endpoint, and apiKey are required'),
    );
  const sessionConfiguration = options.sessionConfiguration;
  if (
    sessionConfiguration?.initialSessionId !== undefined &&
    typeof sessionConfiguration.initialSessionId !== 'string'
  )
    return Promise.reject(new Error('invalid browser initialSessionId'));
  for (const [name, value, minimum] of [
    ['inactivityTimeoutMs', options.inactivityTimeoutMs, 1],
    [
      'sessionConfiguration.inactivityTimeoutMs',
      sessionConfiguration?.inactivityTimeoutMs ?? undefined,
      1,
    ],
    ['maxStoredBytes', options.maxStoredBytes, 1],
    ['maxLogBytes', options.maxLogBytes, 1],
    ['maxFieldsPerLog', options.maxFieldsPerLog, 1],
    ['maxStagedLogs', options.maxStagedLogs, 1],
    ['maxStagedBytes', options.maxStagedBytes, 1],
    ['maxStagedStateChanges', options.maxStagedStateChanges, 1],
    ['maxStagedStateBytes', options.maxStagedStateBytes, 1],
    ['retentionMs', options.retentionMs, 1],
    ['maxMemoryLogs', options.maxMemoryLogs, 1],
    ['maxPendingMetrics', options.maxPendingMetrics, 0],
    ['maxPendingGeneratedLogs', options.maxPendingGeneratedLogs, 0],
    ['maxPendingSankeys', options.maxPendingSankeys, 0],
    [
      'sessionReplay.intervalMs',
      typeof options.sessionReplay === 'object'
        ? options.sessionReplay?.intervalMs
        : undefined,
      MIN_REPLAY_INTERVAL_MS,
    ],
  ] as const)
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || value < minimum)
    )
      return Promise.reject(new Error(`invalid browser ${name}`));
  const key = namespace(options);
  const current = instances.get(key);
  if (current) return current;
  if (connectionWindow()[connectionSlot])
    return Promise.reject(
      new Error('only one browser Capture SDK instance may run per tab'),
    );
  const ownerToken = Symbol('browser Capture connection owner');
  connectionWindow()[connectionSlot] = ownerToken;
  const diagnosticCounts = new Map<string, number>();
  const onDiagnostic = options.onDiagnostic;
  let deliveringDiagnostic = false;
  const safeOptions: BrowserOptions = {
    ...options,
    onDiagnostic: (code, detail) => {
      if (diagnosticCounts.has(code) || diagnosticCounts.size < 128)
        diagnosticCounts.set(
          code,
          Math.min(
            (diagnosticCounts.get(code) ?? 0) + 1,
            Number.MAX_SAFE_INTEGER,
          ),
        );
      if (!onDiagnostic || deliveringDiagnostic) return;
      deliveringDiagnostic = true;
      try {
        onDiagnostic(code, detail);
      } catch {
        // Application callbacks cannot interrupt SDK initialization or work.
      } finally {
        deliveringDiagnostic = false;
      }
    },
  };
  const pending = BrowserCapture.create(
    safeOptions,
    key,
    diagnosticCounts,
    ownerToken,
  ).catch((error) => {
    instances.delete(key);
    if (connectionWindow()[connectionSlot] === ownerToken)
      delete connectionWindow()[connectionSlot];
    throw error;
  });
  instances.set(key, pending);
  return pending;
}

function compileBrowserWorkflows(
  configuration: WorkflowsConfiguration,
  router?: BufferRouter,
): WorkflowDefinition[] {
  const definitions = compileWorkflows(configuration);
  if (router) {
    for (const definition of definitions)
      for (const state of definition.states)
        for (const transition of state.transitions)
          for (const action of transition.actions ?? []) {
            if (action.type !== 'capture') continue;
            const selected = router.triggerIds(action.bufferIds ?? []);
            if (
              action.bufferIds?.length &&
              selected.length !== action.bufferIds.length
            )
              throw new Error('unknown browser trigger buffer');
            router.validateStreamingIds(action.streamDestinationIds ?? []);
            if (
              action.streamMaxLogs !== undefined &&
              (!selected.length || !action.streamDestinationIds?.length)
            )
              throw new Error(
                'streaming requires trigger and continuous buffers',
              );
            action.bufferIds = selected;
          }
  }
  return definitions;
}

export class BrowserCapture {
  readonly workflows = new WorkflowEngine(undefined, undefined, (error, id) =>
    this.options.onDiagnostic?.(
      'regex_workflow_skipped',
      `${id}: ${error.message}`,
    ),
  );
  private readonly regex: RegexWorker;
  private readonly workflowDebugger = new WorkflowDebugger(
    (debugData) =>
      this.transport?.sendImmediately(
        create(ApiRequestSchema, {
          requestType: { case: 'debugData', value: debugData },
        }),
      ) ?? false,
  );
  private readonly commands = new CommandRegistry();
  private fields: Fields = Object.create(null);
  private collectingFields = false;
  private readonly fieldProviders: Array<() => Fields> = [];
  private readonly activityListener = () => this.session.activity();
  private readonly navigationTarget?: EventTarget;
  private readonly visibilityListener = () => {
    if (document.hidden) {
      if (this.replayRecorder) this.syncReplay();
      return;
    }
    this.session.activity();
    // Let the collector reserve the resumed page span during event dispatch.
    if (this.replayRecorder) queueMicrotask(() => this.syncReplay());
  };
  private readonly pagehideListener = () => {
    this.pageSuspended = true;
    this.stopConnection();
    this.stopReplay();
  };
  private readonly pageshowListener = () => {
    this.pageSuspended = false;
    this.resumeConnection();
    queueMicrotask(() => this.syncReplay());
  };
  private readonly offlineListener = () => this.syncNetworkAvailability();
  private readonly onlineListener = () => this.syncNetworkAvailability();
  private readonly onWindowError = (event: ErrorEvent) => {
    if (typeof event.message !== 'string') return;
    void this.queueError(
      event.error ?? event.message,
      { error_source: 'window.error' },
      {
        path: event.filename,
        line: event.lineno,
        column: event.colno,
      },
    );
  };
  private readonly onUnhandledRejection = (event: PromiseRejectionEvent) => {
    void this.queueError(event.reason, { error_source: 'unhandledrejection' });
  };
  private closed = false;
  private shutdownWork?: Promise<void>;
  private drainAbandoned = false;
  private sleeping = false;
  private pageSuspended = false;
  private networkOffline = false;
  private networkPollTimer?: ReturnType<typeof setTimeout>;
  private replayTimer?: {
    handle: ReturnType<typeof setInterval>;
    intervalMs: number;
    cancelFrame?: () => void;
    initialPending: boolean;
  };
  private replayBackoffUntil = 0;
  private replayRecorder?: ReplayRecorder;
  private activeRecording?: Recording & { emit: ReplayEmitter };
  private lastLogOrder = 0;
  private generatedSinceYield = 0;
  private hasWorkflowConfiguration = false;
  private pending = Promise.resolve();
  private pendingReplayBytes = 0;
  private captureReplayWrites?: (() => Promise<void>)[];
  private stagedLogCount = 0;
  private stagedLogBytes = 0;
  private spanCompletionSlotUsed = false;
  private stagedStateChanges = 0;
  private stagedStateBytes = 0;
  private memoryFallback?: MemoryLogStore;
  private transport?: WebSocketTransport;
  private uploader?: CaptureUploader;
  private directCommands?: DirectCommandController;
  private readonly issueReportStore: LogStore;
  private readonly issueWrites = new Set<Promise<string | undefined>>();
  private readonly reportedErrors = new WeakMap<
    object,
    Promise<string | undefined>
  >();
  private liveTailStreams = new Map<string, Matcher | undefined>();
  private bufferRouter?: BufferRouter;
  private filterChain?: FilterChain;
  private currentEntityId?: string;
  private configurationVersionNonce = '';
  private configurationUpdates: Promise<void> = Promise.resolve();
  private runtimeVersionNonce = '';
  private readonly runtimeValues = new Map<string, boolean | number | string>();
  private readonly serverStateOverrides = new Map<string, ServerStateChange>();
  private readonly preConfigStateOverrides = new Map<
    string,
    ServerStateChange
  >();

  private constructor(
    private readonly options: BrowserOptions,
    private readonly key: string,
    readonly session: TabSession,
    private store: LogStore,
    private readonly diagnosticCounts: ReadonlyMap<string, number>,
    private recoveredCheckpoint?: WorkflowSnapshot,
    private readonly ownerToken?: symbol,
    tabState?: Array<[string, string]>,
  ) {
    this.regex = new RegexWorker(options.regexWorkerUrl);
    this.issueReportStore = store;
    for (const [id, value] of tabState ?? []) {
      const separator = id.indexOf(':');
      if (separator > 0)
        this.workflows.setState(
          Number(id.slice(0, separator)),
          id.slice(separator + 1),
          value,
        );
    }
    for (const name of ['pointerdown', 'keydown', 'touchstart'] as const)
      window.addEventListener(name, this.activityListener, { passive: true });
    for (const name of ['popstate', 'hashchange'] as const)
      window.addEventListener(name, this.activityListener, { passive: true });
    const navigation = (window as Window & { navigation?: EventTarget })
      .navigation;
    if (navigation && typeof navigation.addEventListener === 'function') {
      this.navigationTarget = navigation;
      navigation.addEventListener('navigate', this.activityListener);
    }
    document.addEventListener('visibilitychange', this.visibilityListener);
    window.addEventListener('pagehide', this.pagehideListener);
    window.addEventListener('pageshow', this.pageshowListener);
    window.addEventListener('offline', this.offlineListener);
    window.addEventListener('online', this.onlineListener);
    if (options.issueReporting?.captureUnhandledErrors) {
      window.addEventListener('error', this.onWindowError);
      window.addEventListener('unhandledrejection', this.onUnhandledRejection);
    }
    this.syncNetworkAvailability();
  }

  static async create(
    options: BrowserOptions,
    key: string,
    diagnosticCounts: ReadonlyMap<string, number> = new Map(),
    ownerToken?: symbol,
  ): Promise<BrowserCapture> {
    const webSocketUrl =
      options.webSocketUrl === undefined
        ? muxWebSocketUrl(options.endpoint)
        : options.webSocketUrl;
    let capture: BrowserCapture | undefined;
    const sessionConfig = options.sessionConfiguration;
    const onSessionChanged =
      sessionConfig?.onSessionChanged ?? options.onSessionChanged;
    const session = await TabSession.create(
      key,
      sessionConfig?.inactivityTimeoutMs === null
        ? null
        : (sessionConfig?.inactivityTimeoutMs ??
            options.inactivityTimeoutMs ??
            DEFAULT_INACTIVITY_TIMEOUT_MS),
      (current, previous) => {
        if (capture?.closed) return;
        capture?.commands.cancelAll('session_changed');
        // Reading sessionId during recorder startup can itself expire the session.
        // Only restart an existing recording, or the outer startup would leak one.
        if (capture?.activeRecording) {
          capture.stopReplay();
          capture.syncReplay();
        }
        try {
          onSessionChanged?.(current, previous);
        } catch (error) {
          try {
            options.onDiagnostic?.('session_callback_failed', String(error));
          } catch {
            // Application callbacks cannot interrupt session rotation.
          }
        }
      },
      {
        namespaces: installationNamespaces(options, key),
        onDiagnostic: options.onDiagnostic,
      },
      sessionConfig?.initialSessionId,
    );
    let store: LogStore;
    try {
      store = await IndexedDbLogStore.open(
        key,
        options.maxStoredBytes ?? 10 * 1024 * 1024,
        options.retentionMs ?? 24 * 60 * 60_000,
        options.maxPendingMetrics ?? 1000,
        options.maxPendingGeneratedLogs ?? 1000,
        options.maxPendingSankeys ?? 10,
      );
    } catch (error) {
      options.onDiagnostic?.('indexeddb_unavailable', String(error));
      store = new MemoryLogStore(
        options.maxMemoryLogs ?? 1000,
        options.retentionMs ?? 24 * 60 * 60_000,
        options.maxPendingMetrics ?? 1000,
        options.maxPendingGeneratedLogs ?? 1000,
        options.maxPendingSankeys ?? 10,
        Math.min(
          MAX_MEMORY_LOG_BYTES,
          options.maxStoredBytes ?? MAX_MEMORY_LOG_BYTES,
        ),
      );
    }
    let configuration: Uint8Array | undefined;
    let bufferConfiguration: Uint8Array | undefined;
    let filterConfiguration: Uint8Array | undefined;
    let checkpoint: WorkflowSnapshot | undefined;
    let tabState: Array<[string, string]> | undefined;
    const [
      configurationResult,
      versionResult,
      bufferResult,
      filterResult,
      checkpointResult,
      runtimeResult,
      tabStateResult,
    ] = await Promise.allSettled([
      store.loadWorkflowConfiguration(),
      store.loadWorkflowVersionNonce(),
      store.loadBufferConfiguration(),
      store.loadFilterConfiguration(),
      store.loadWorkflowCheckpoint(session.tabId),
      store.loadRuntimeUpdate(),
      store.loadTabState(session.tabId),
    ]);
    if (configurationResult.status === 'fulfilled')
      configuration = configurationResult.value;
    else
      options.onDiagnostic?.(
        'workflow_configuration_recovery_failed',
        String(configurationResult.reason),
      );
    if (versionResult.status === 'rejected')
      options.onDiagnostic?.(
        'workflow_version_recovery_failed',
        String(versionResult.reason),
      );
    if (bufferResult.status === 'fulfilled')
      bufferConfiguration = bufferResult.value;
    else
      options.onDiagnostic?.(
        'buffer_configuration_recovery_failed',
        String(bufferResult.reason),
      );
    if (filterResult.status === 'fulfilled')
      filterConfiguration = filterResult.value;
    else
      options.onDiagnostic?.(
        'filter_configuration_recovery_failed',
        String(filterResult.reason),
      );
    if (checkpointResult.status === 'fulfilled')
      checkpoint = checkpointResult.value;
    else
      options.onDiagnostic?.(
        'workflow_checkpoint_recovery_failed',
        String(checkpointResult.reason),
      );
    if (tabStateResult.status === 'fulfilled') tabState = tabStateResult.value;
    else
      options.onDiagnostic?.(
        'tab_state_recovery_failed',
        String(tabStateResult.reason),
      );
    capture = new BrowserCapture(
      options,
      key,
      session,
      store,
      diagnosticCounts,
      checkpoint,
      ownerToken,
      tabState,
    );
    if (runtimeResult.status === 'fulfilled' && runtimeResult.value) {
      try {
        capture.applyRuntimeSnapshot(
          fromBinary(RuntimeUpdateSchema, runtimeResult.value),
        );
      } catch (error) {
        options.onDiagnostic?.('cached_runtime_rejected', String(error));
      }
    } else if (runtimeResult.status === 'rejected') {
      options.onDiagnostic?.(
        'runtime_recovery_failed',
        String(runtimeResult.reason),
      );
    }
    if (configuration) {
      try {
        if (
          bufferResult.status === 'rejected' ||
          filterResult.status === 'rejected'
        )
          throw new Error('cached routing/filter configuration unavailable');
        capture.bufferRouter = bufferConfiguration
          ? BufferRouter.compile(
              fromBinary(BufferConfigListSchema, bufferConfiguration),
            )
          : undefined;
        capture.filterChain = filterConfiguration
          ? FilterChain.compile(
              fromBinary(FiltersConfigurationSchema, filterConfiguration),
            )
          : undefined;
        capture.workflows.configure(
          compileBrowserWorkflows(
            decodeWorkflows(configuration),
            capture.bufferRouter,
          ),
        );
        capture.hasWorkflowConfiguration = true;
        capture.restoreCheckpoint();
        await capture.cancelRecoveredCommands();
        await capture.cancelRecoveredActionCommands();
        await capture.drainUnprocessedLogs();
        await capture.drainGeneratedLogs();
        const nonce =
          versionResult.status === 'fulfilled'
            ? versionResult.value
            : undefined;
        if (nonce && nonce.length <= 128)
          capture.configurationVersionNonce = nonce;
        else if (nonce)
          options.onDiagnostic?.('cached_workflow_version_rejected');
      } catch (error) {
        options.onDiagnostic?.('cached_workflow_rejected', String(error));
      }
    }
    if (webSocketUrl) capture.prepareConnection(webSocketUrl);
    const buffered = preInitLogs.splice(0);
    preInitBytes = 0;
    const lost = preInitDropped;
    preInitDropped = 0;
    if (lost) {
      try {
        options.onDiagnostic?.('preinit_log_evicted', String(lost));
      } catch {
        // Diagnostics must not prevent SDK initialization.
      }
    }
    for (const entry of buffered)
      try {
        await capture.record(
          entry.level,
          entry.message,
          entry.fields,
          0,
          undefined,
          undefined,
          entry.timestampMs,
        );
      } catch (error) {
        try {
          options.onDiagnostic?.('preinit_log_failed', String(error));
        } catch {
          // Application callbacks must not prevent later logs from draining.
        }
      }
    capture.resumeConnection();
    capture.syncReplay();
    return capture;
  }

  get sessionId(): string {
    return this.session.sessionId;
  }

  get sessionUrl(): string | undefined {
    try {
      const endpoint = new URL(
        this.options.timelineUrl ?? this.options.endpoint,
      );
      if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:')
        return undefined;
      if (!this.options.timelineUrl && !endpoint.hostname.startsWith('api.'))
        return undefined;
      if (!this.options.timelineUrl) {
        endpoint.hostname = `timeline.${endpoint.hostname.slice(4)}`;
        endpoint.protocol = 'https:';
        endpoint.port = '';
      }
      endpoint.pathname = `/s/${encodeURIComponent(this.session.sessionId)}`;
      endpoint.search = '?utm_source=sdk';
      endpoint.hash = '';
      return endpoint.toString();
    } catch {
      return undefined;
    }
  }
  get tabId(): string {
    return this.session.tabId;
  }
  get installationId(): string {
    return this.session.installationId;
  }

  /** Request a temporary backend-issued code for this browser installation. */
  async createTemporaryDeviceCode(): Promise<string> {
    if (this.closed) throw new Error('browser SDK is shut down');
    const url = this.options.deviceCodeUrl
      ? new URL(this.options.deviceCodeUrl, window.location.origin)
      : new URL('/v1/device/code', this.options.endpoint);
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new Error('invalid device code URL');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bitdrift-api-key': this.options.apiKey,
        },
        body: JSON.stringify({ device_id: this.installationId }),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok)
        throw new Error(`device code request failed (${response.status})`);
      const result = (await response.json()) as { code?: unknown } | null;
      if (typeof result?.code !== 'string' || !result.code.trim())
        throw new Error('invalid device code response');
      return result.code;
    } finally {
      clearTimeout(timer);
    }
  }

  get parentSessionId(): string | undefined {
    return this.session.parentSessionId;
  }
  get previousSessionId(): string | undefined {
    return this.session.previousSessionId;
  }
  get entityId(): string | undefined {
    return this.currentEntityId;
  }

  getRuntimeValue(key: string): boolean | number | string | undefined {
    return this.runtimeValues.get(key);
  }

  isTracingActive(): boolean {
    return this.workflows.isTracingActive();
  }

  getStatus(): BrowserStatus {
    return {
      sdkVersion: BROWSER_SDK_VERSION,
      connection: this.closed
        ? 'closed'
        : this.sleeping
          ? 'sleeping'
          : (this.transport?.connectionState ?? 'disabled'),
      persistence:
        this.store instanceof IndexedDbLogStore ? 'indexeddb' : 'memory',
      sleeping: this.sleeping,
      diagnosticCounts: Object.fromEntries(this.diagnosticCounts),
    };
  }

  setSleepMode(enabled: boolean): void {
    if (this.closed || this.sleeping === enabled) return;
    this.sleeping = enabled;
    if (enabled) this.stopConnection();
    else this.resumeConnection();
  }

  setEntityId(value: string): void {
    if (!value) {
      this.options.onDiagnostic?.('invalid_entity_id');
      return;
    }
    this.updateEntityId(value);
  }

  clearEntityId(): void {
    this.updateEntityId(undefined);
  }

  setFeatureFlagExposure(
    name: string,
    variant: string | boolean,
  ): Promise<void> {
    if (
      !name ||
      (typeof variant !== 'string' && typeof variant !== 'boolean')
    ) {
      this.options.onDiagnostic?.('invalid_feature_flag_exposure');
      return Promise.resolve();
    }
    return this.enqueueFeatureFlagChange(name, String(variant));
  }

  clearFeatureFlagExposure(name: string): Promise<void> {
    if (!name) return Promise.resolve();
    return this.enqueueFeatureFlagChange(name, undefined);
  }

  private enqueueFeatureFlagChange(
    key: string,
    value: string | undefined,
  ): Promise<void> {
    const scope = StateScope.FEATURE_FLAG;
    if (this.closed) return Promise.resolve();
    this.syncNetworkAvailability();
    if (
      this.stagedStateChanges >=
      (this.options.maxStagedStateChanges ?? DEFAULT_MAX_STAGED_STATE_CHANGES)
    ) {
      this.options.onDiagnostic?.('state_staging_limit', 'count');
      return Promise.resolve();
    }
    const stateBudget =
      (this.options.maxStagedStateBytes ?? DEFAULT_MAX_STAGED_STATE_BYTES) -
      this.stagedStateBytes;
    if (key.length + (value?.length ?? 0) > stateBudget) {
      this.options.onDiagnostic?.('state_staging_limit', 'bytes');
      return Promise.resolve();
    }
    let stagedBytes: number;
    try {
      stagedBytes = new TextEncoder().encode(
        JSON.stringify({ scope, key, value }),
      ).byteLength;
    } catch (error) {
      this.options.onDiagnostic?.(
        'invalid_feature_flag_exposure',
        String(error),
      );
      return Promise.resolve();
    }
    if (
      stagedBytes >
      (this.options.maxStagedStateBytes ?? DEFAULT_MAX_STAGED_STATE_BYTES) -
        this.stagedStateBytes
    ) {
      this.options.onDiagnostic?.('state_staging_limit', 'bytes');
      return Promise.resolve();
    }
    this.stagedStateChanges += 1;
    this.stagedStateBytes += stagedBytes;
    this.pending = this.pending
      .then(async () => {
        if (this.workflows.getState(scope, key) === value) return;
        if (!this.hasWorkflowConfiguration) {
          const previous = this.workflows.getState(scope, key);
          this.workflows.setState(scope, key, value);
          try {
            await this.store.saveTabState(this.session.tabId, [
              ...this.workflows.stateSnapshot(),
            ]);
          } catch (error) {
            this.workflows.setState(scope, key, previous);
            throw error;
          }
          this.preConfigStateOverrides.set(JSON.stringify([scope, key]), {
            scope,
            key,
            value,
          });
          this.serverStateOverrides.delete(JSON.stringify([scope, key]));
          return;
        }
        const timestampMs = Date.now();
        const trigger: BrowserLog = {
          id: crypto.randomUUID(),
          timestampMs,
          sessionId: this.session.sessionId,
          tabId: this.session.tabId,
          level: 'debug',
          message: '',
          fields: snapshotFields(this.fields),
          bytes: 0,
        };
        await this.record('debug', '', {}, 0, undefined, trigger, undefined, {
          scope,
          key,
          value,
        });
        this.serverStateOverrides.delete(JSON.stringify([scope, key]));
        await this.store.saveTabState(this.session.tabId, [
          ...this.workflows.stateSnapshot(),
        ]);
      })
      .finally(() => {
        this.stagedStateChanges -= 1;
        this.stagedStateBytes -= stagedBytes;
      })
      .catch((error) => {
        this.options.onDiagnostic?.('state_change_failed', String(error));
      });
    return this.pending;
  }

  private updateEntityId(value: string | undefined): void {
    if (this.currentEntityId === value) return;
    this.currentEntityId = value;
    this.sendEntityUpdate();
  }

  private sendEntityUpdate(): void {
    this.transport?.send(
      create(ApiRequestSchema, {
        requestType: {
          case: 'stateUpdate',
          value: create(StateUpdateRequestSchema, {
            opaqueEntityUpdate: create(
              StateUpdateRequest_OpaqueEntityUpdateSchema,
              {
                opaqueEntityId: this.currentEntityId,
              },
            ),
          }),
        },
      }),
    );
  }

  addField(key: string, value: Fields[string]): void {
    try {
      this.fields = this.mergeFields(this.logBudget, this.fields, {
        [key]: value,
      });
    } catch (error) {
      this.options.onDiagnostic?.('invalid_persistent_field', String(error));
    }
  }
  removeField(key: string): void {
    delete this.fields[key];
  }
  startNewSession(sessionId?: string): string {
    return this.session.newSession(Date.now(), sessionId);
  }

  registerCommand(key: string, handler: CommandHandler): () => void {
    try {
      return this.commands.register(key, handler);
    } catch (error) {
      try {
        this.options.onDiagnostic?.(
          'command_registration_rejected',
          String(error),
        );
      } catch {
        // Application callbacks cannot break command registration.
      }
      return () => undefined;
    }
  }

  unregisterCommand(key: string): boolean {
    return this.commands.unregister(key);
  }
  private restoreCheckpoint(): boolean {
    if (!this.recoveredCheckpoint) return false;
    const restored = this.workflows.restore(
      this.recoveredCheckpoint,
      this.session.sessionId,
    );
    if (!restored) this.options.onDiagnostic?.('workflow_checkpoint_ignored');
    this.recoveredCheckpoint = undefined;
    return restored;
  }

  private async applyServerStateChanges(
    changes: readonly ServerStateChange[],
    remember = true,
  ): Promise<void> {
    if (this.drainAbandoned || !changes.length) return;
    const before = this.workflows.snapshot();
    const previousOverrides = new Map(this.serverStateOverrides);
    try {
      for (const change of changes) {
        this.workflows.setState(change.scope, change.key, change.value);
        if (remember)
          this.serverStateOverrides.set(
            JSON.stringify([change.scope, change.key]),
            change,
          );
      }
      await this.store.saveWorkflowCheckpoint(
        this.session.tabId,
        this.workflows.snapshot(),
      );
      if (this.drainAbandoned) return;
      try {
        await this.store.saveTabState(this.session.tabId, [
          ...this.workflows.stateSnapshot(),
        ]);
      } catch (error) {
        this.options.onDiagnostic?.('tab_state_not_persisted', String(error));
      }
    } catch (error) {
      this.workflows.restore(before, before.sessionId);
      this.serverStateOverrides.clear();
      for (const [key, change] of previousOverrides)
        this.serverStateOverrides.set(key, change);
      throw error;
    }
  }

  configureWorkflows(
    configuration: WorkflowsConfiguration | Uint8Array,
    router?: BufferRouter,
    filters?: FilterChain,
    serverUpdates: readonly ClientStateUpdate[] = [],
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    const serverChanges = parseServerStateUpdates(serverUpdates);
    const parsed =
      configuration instanceof Uint8Array
        ? decodeWorkflows(configuration)
        : configuration;
    const definitions = compileBrowserWorkflows(parsed, router);
    // Reject invalid graphs before replacing the last usable cached configuration.
    new WorkflowEngine().configure(definitions);
    const bytes =
      configuration instanceof Uint8Array
        ? configuration
        : encodeWorkflows(parsed);
    const operation = this.pending.then(async () => {
      if (this.drainAbandoned) return;
      await this.store.saveWorkflowConfiguration(
        bytes,
        router?.toBytes(),
        filters?.toBytes(),
      );
      if (this.drainAbandoned) return;
      this.configurationVersionNonce = '';
      this.transport?.setConfigurationVersionNonce('');
      this.liveTailStreams.clear();
      this.workflows.configure(definitions);
      this.bufferRouter = router;
      this.filterChain = filters;
      this.hasWorkflowConfiguration = true;
      if (this.restoreCheckpoint()) {
        await this.applyServerStateChanges([
          ...this.serverStateOverrides.values(),
        ]);
        await this.applyServerStateChanges(
          [...this.preConfigStateOverrides.values()],
          false,
        );
      }
      this.preConfigStateOverrides.clear();
      await this.applyServerStateChanges(serverChanges);
      await this.drainUnprocessedLogs();
      await this.drainGeneratedLogs();
    });
    this.pending = operation.catch((error) => {
      this.options.onDiagnostic?.(
        'workflow_config_not_persisted',
        String(error),
      );
    });
    return operation;
  }

  /** Temporary local format; server-delivered workflows use configureWorkflows. */
  configurePreviewWorkflows(definitions: WorkflowDefinition[]): void {
    if (this.closed) return;
    const snapshot = structuredClone(definitions);
    new WorkflowEngine().configure(snapshot);
    this.pending = this.pending.then(() => {
      if (this.drainAbandoned) return;
      this.workflows.configure(snapshot);
      this.hasWorkflowConfiguration = true;
    });
  }

  /** Evaluate synchronous dynamic fields at each log call; earlier providers win. */
  addFieldProvider(provider: () => Fields): () => void {
    if (
      this.closed ||
      typeof provider !== 'function' ||
      this.fieldProviders.length >= MAX_FIELD_PROVIDERS
    ) {
      try {
        this.options.onDiagnostic?.('field_provider_rejected');
      } catch {
        // Host callbacks must not break the application.
      }
      return () => undefined;
    }
    this.fieldProviders.push(provider);
    return () => {
      const index = this.fieldProviders.indexOf(provider);
      if (index >= 0) this.fieldProviders.splice(index, 1);
    };
  }

  private get logBudget(): number {
    return Math.min(
      this.options.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES,
      this.options.maxStoredBytes ?? 10 * 1024 * 1024,
    );
  }

  private get webReplayLogBudget(): number {
    return Math.min(
      this.options.maxLogBytes ?? DEFAULT_MAX_WEB_REPLAY_LOG_BYTES,
      this.options.maxStoredBytes ?? DEFAULT_MAX_WEB_REPLAY_LOG_BYTES,
    );
  }

  private logBudgetFor(logType: number | undefined, fields: Fields): number {
    return logType === LogType.REPLAY && typeof fields.rrweb === 'string'
      ? this.webReplayLogBudget
      : this.logBudget;
  }

  private mergeFields(maxBytes: number, ...sources: Fields[]): Fields {
    const maxFields = this.options.maxFieldsPerLog ?? DEFAULT_MAX_FIELDS;
    const merged: Fields = Object.create(null);
    let count = 0;
    for (const source of sources)
      for (const key in source) {
        const descriptor = Object.getOwnPropertyDescriptor(source, key);
        if (!descriptor || !('value' in descriptor)) continue;
        if (!(key in merged) && ++count > maxFields)
          throw new FieldLimit('fields', count);
        merged[key] = descriptor.value;
      }
    return snapshotFields(merged, maxBytes, maxFields);
  }

  log(
    level: LogLevel,
    message: string,
    fields: Fields = {},
    options?: { timestampMs: number },
  ): Promise<void> {
    const timestampMs = options?.timestampMs;
    return this.enqueueLog(
      level,
      message,
      fields,
      undefined,
      Number.isFinite(timestampMs) ? timestampMs : undefined,
    );
  }

  /** Let an add-on submit the next record after the log queue drains. */
  async withLogCapacity<T>(submit: () => T): Promise<T> {
    while (
      (this.stagedLogCount || this.pendingReplayBytes) &&
      !this.drainAbandoned
    ) {
      await this.pending;
    }
    return submit();
  }

  startSpan(name: string, options: SpanOptions = {}): BrowserSpan | undefined {
    return this.createSpan(name, options, false);
  }

  /** Reserve a span ID now and let the collector submit its start in order. */
  reserveSpan(
    name: string,
    options: SpanOptions = {},
  ): BrowserSpan | undefined {
    return this.createSpan(name, options, true);
  }

  private createSpan(
    name: string,
    options: SpanOptions,
    deferStart: boolean,
  ): BrowserSpan | undefined {
    if (
      this.closed ||
      !name ||
      (options.startTimeMs !== undefined &&
        !Number.isFinite(options.startTimeMs)) ||
      (options.parentSpanId !== undefined && !options.parentSpanId)
    ) {
      this.options.onDiagnostic?.('invalid_span');
      return undefined;
    }
    try {
      const fields = this.mergeFields(this.logBudget, options.fields ?? {});
      return new BrowserSpan(
        name,
        (eventFields, timestampMs) =>
          this.enqueueLog(
            options.level ?? 'info',
            '',
            eventFields,
            LogType.SPAN,
            timestampMs,
          ),
        { ...options, fields },
        deferStart,
      );
    } catch (error) {
      this.options.onDiagnostic?.('invalid_span', String(error));
      return undefined;
    }
  }

  private enqueueLog(
    level: LogLevel,
    message: string,
    fields: Fields,
    logType?: number,
    originalTimestampMs?: number,
    suppressCommandEffects = false,
    commandPhase?: 'start' | 'completion' | 'cancelled',
    commandToken?: string,
    attribution?: Pick<
      BrowserLog,
      'sessionId' | 'tabId' | 'parentSessionId' | 'previousSessionId'
    >,
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.syncNetworkAvailability();
    const maxStagedLogs = this.options.maxStagedLogs ?? DEFAULT_MAX_STAGED_LOGS;
    const maxStagedBytes =
      this.options.maxStagedBytes ?? DEFAULT_MAX_STAGED_BYTES;
    // A start can occupy the last slot. Allow one terminal record to queue
    // behind it, still bounded by the per-record staging budget.
    const canUseCompletionSlot =
      logType === LogType.SPAN &&
      fields._span_type === 'end' &&
      !this.spanCompletionSlotUsed;
    if (this.stagedLogCount >= maxStagedLogs && !canUseCompletionSlot) {
      this.options.onDiagnostic?.('log_staging_limit', 'count');
      return Promise.resolve();
    }
    const stagingBudget = canUseCompletionSlot
      ? maxStagedBytes
      : maxStagedBytes - this.stagedLogBytes;
    const entry = this.prepareLog(
      level,
      message,
      fields,
      logType,
      stagingBudget,
    );
    if (!entry) return Promise.resolve();
    const { fields: eventFields, bytes: stagedBytes } = entry;
    const exceedsCount = this.stagedLogCount >= maxStagedLogs;
    const usesCompletionSlot =
      exceedsCount || stagedBytes > maxStagedBytes - this.stagedLogBytes;
    if (
      usesCompletionSlot &&
      (!canUseCompletionSlot || this.spanCompletionSlotUsed)
    ) {
      this.options.onDiagnostic?.(
        'log_staging_limit',
        exceedsCount ? 'count' : 'bytes',
      );
      return Promise.resolve();
    }
    if (usesCompletionSlot) this.spanCompletionSlotUsed = true;
    this.stagedLogCount += 1;
    this.stagedLogBytes += stagedBytes;
    const replayFlushed =
      logType !== LogType.REPLAY && this.workflows.hasCaptureActions;
    if (replayFlushed) this.enqueueReplayFlush();
    this.pending = this.pending
      .then(() =>
        this.record(
          level,
          message,
          eventFields,
          0,
          undefined,
          undefined,
          originalTimestampMs,
          undefined,
          logType,
          suppressCommandEffects,
          commandPhase,
          commandToken,
          attribution,
          replayFlushed,
        ),
      )
      .finally(() => {
        this.stagedLogCount -= 1;
        this.stagedLogBytes -= stagedBytes;
        if (usesCompletionSlot) this.spanCompletionSlotUsed = false;
      })
      .catch((error) => {
        this.options.onDiagnostic?.('log_failed', String(error));
      });
    return this.pending;
  }

  private collectFieldProviders(): Fields {
    const provided: Fields = Object.create(null);
    if (this.collectingFields) return provided;
    this.collectingFields = true;
    let remainingBytes = this.logBudget;
    let remainingFields = this.options.maxFieldsPerLog ?? DEFAULT_MAX_FIELDS;
    try {
      // Snapshot each provider's new fields before another callback can mutate them.
      for (const provider of this.fieldProviders.slice()) {
        try {
          const source = provider();
          const unseen: Fields = Object.create(null);
          let count = 0;
          for (const key in source) {
            if (key in provided) continue;
            const descriptor = Object.getOwnPropertyDescriptor(source, key);
            if (!descriptor || !('value' in descriptor)) continue;
            if (++count > remainingFields)
              throw new FieldLimit('fields', count);
            unseen[key] = descriptor.value;
          }
          if (!count) continue;
          const snapshot = copyFields(unseen, remainingBytes, remainingFields);
          Object.assign(provided, snapshot.fields);
          remainingBytes = snapshot.remaining;
          remainingFields -= Object.keys(snapshot.fields).length;
        } catch (error) {
          this.options.onDiagnostic?.('field_provider_failed', String(error));
        }
      }
    } finally {
      this.collectingFields = false;
    }
    return provided;
  }

  private prepareLog(
    level: LogLevel,
    message: string,
    fields: Fields,
    logType: number | undefined,
    stagingBudget: number,
    commonFields?: Fields,
  ): { fields: Fields; bytes: number } | undefined {
    if (typeof message !== 'string') {
      this.options.onDiagnostic?.('invalid_log');
      return;
    }
    const logBudget = this.logBudgetFor(logType, fields);
    if (message.length > logBudget) {
      this.options.onDiagnostic?.('log_too_large', String(message.length));
      return;
    }
    if (message.length > stagingBudget) {
      this.options.onDiagnostic?.('log_staging_limit', 'bytes');
      return;
    }
    const fieldBudget = Math.min(stagingBudget, logBudget) - message.length;
    let eventFields: Fields;
    try {
      eventFields = commonFields
        ? this.mergeFields(fieldBudget, commonFields, fields)
        : this.mergeFields(
            fieldBudget,
            this.collectFieldProviders(),
            this.fields,
            fields,
          );
    } catch (error) {
      if (error instanceof FieldLimit) {
        if (error.limit === 'bytes' && stagingBudget < logBudget)
          this.options.onDiagnostic?.('log_staging_limit', 'bytes');
        else
          this.options.onDiagnostic?.(
            error.limit === 'fields' ? 'log_field_limit' : 'log_too_large',
            String(error.attempted),
          );
        return;
      }
      this.options.onDiagnostic?.('invalid_fields', String(error));
      // Persistent fields are already a bounded snapshot. Copy the top level
      // because filters may assign and delete fields while recording this log.
      eventFields = { ...(commonFields ?? this.fields) };
    }
    let stagedBytes: number;
    try {
      stagedBytes = new TextEncoder().encode(
        JSON.stringify({ level, message, fields: eventFields }),
      ).byteLength;
    } catch (error) {
      this.options.onDiagnostic?.('invalid_log', String(error));
      return;
    }
    if (stagedBytes > stagingBudget) {
      this.options.onDiagnostic?.('log_staging_limit', 'bytes');
      return;
    }
    return { fields: eventFields, bytes: stagedBytes };
  }

  /** Validate the transformed row before matching, persistence, or upload. */
  private async validateRetainedLog(
    log: BrowserLog,
    pendingOutput: GeneratedLogOutput | undefined,
    existingLog: BrowserLog | undefined,
    stateChange: boolean,
    checkFieldBudget: boolean,
  ): Promise<boolean> {
    const maxFields = this.options.maxFieldsPerLog ?? DEFAULT_MAX_FIELDS;
    const maxBytes = this.logBudgetFor(log.logType, log.fields);
    let limit: 'bytes' | 'fields' | undefined;
    let attempted = 0;
    try {
      if (log.message.length > maxBytes)
        throw new FieldLimit('bytes', log.message.length);
      // Bound traversal before serialization. Filters can add fields or copy a
      // large value into many fields after the original log was admitted.
      if (checkFieldBudget) {
        const { remaining } = copyFields(
          log.fields,
          maxBytes - log.message.length,
          maxFields,
          false,
        );
        if (log.matchingFields)
          copyFields(log.matchingFields, remaining, Infinity, false);
      } else {
        const fields = Object.keys(log.fields).length;
        if (fields > maxFields) throw new FieldLimit('fields', fields);
      }
      log.bytes = 0;
      const baseBytes = new TextEncoder().encode(
        JSON.stringify(log),
      ).byteLength;
      // Include the serialized digits of the final byte count itself.
      const estimate = baseBytes + String(baseBytes).length - 1;
      log.bytes = baseBytes + String(estimate).length - 1;
      if (log.bytes > maxBytes) throw new FieldLimit('bytes', log.bytes);
      return true;
    } catch (error) {
      if (!(error instanceof FieldLimit)) throw error;
      limit = error.limit;
      attempted = error.attempted;
    }
    this.options.onDiagnostic?.(
      (pendingOutput ? 'generated_log_' : 'log_') +
        (limit === 'fields' ? 'field_limit' : 'too_large'),
      String(attempted),
    );
    if (pendingOutput) await this.store.discardGeneratedLog(pendingOutput.id);
    else if (existingLog && !stateChange) await this.store.discardLog(log.id);
    return false;
  }

  private async record(
    level: LogLevel,
    message: string,
    fields: Fields,
    depth: number,
    pendingOutput?: GeneratedLogOutput,
    existingLog?: BrowserLog,
    originalTimestampMs?: number,
    stateChange?: { scope: number; key: string; value: string | undefined },
    manualLogType?: number,
    suppressCommandEffects = false,
    commandPhase?: 'start' | 'completion' | 'cancelled',
    commandToken?: string,
    attribution?: Pick<
      BrowserLog,
      'sessionId' | 'tabId' | 'parentSessionId' | 'previousSessionId'
    >,
    replayFlushed = false,
  ): Promise<void> {
    if (pendingOutput && ++this.generatedSinceYield >= 8) {
      this.generatedSinceYield = 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (this.drainAbandoned) return;
    if (
      this.workflows.hasCaptureActions &&
      !replayFlushed &&
      (existingLog?.logType ?? pendingOutput?.logType ?? manualLogType) !==
        LogType.REPLAY
    )
      await this.writeCapturedReplay(this.collectReplayWrites());
    if (this.drainAbandoned) return;
    const nowMs =
      existingLog?.timestampMs ??
      pendingOutput?.timestampMs ??
      originalTimestampMs ??
      Date.now();
    const log: BrowserLog = existingLog ?? {
      id: pendingOutput?.id ?? crypto.randomUUID(),
      timestampMs: nowMs,
      order: this.nextLogOrder(nowMs),
      sessionId:
        pendingOutput?.sessionId ??
        attribution?.sessionId ??
        this.session.sessionId,
      tabId: pendingOutput?.tabId ?? attribution?.tabId ?? this.session.tabId,
      parentSessionId: pendingOutput
        ? pendingOutput.parentSessionId
        : attribution
          ? attribution.parentSessionId
          : this.session.parentSessionId,
      previousSessionId: pendingOutput
        ? pendingOutput.previousSessionId
        : attribution
          ? attribution.previousSessionId
          : this.session.previousSessionId,
      level,
      logType: pendingOutput?.logType ?? manualLogType,
      generatedLogId: pendingOutput?.actionId,
      message,
      fields,
      bytes: 0,
    };
    const evaluate = this.regex.evaluation();
    const filters =
      !stateChange && !log.filtersApplied ? this.filterChain : undefined;
    try {
      if (!stateChange && !log.filtersApplied) {
        if (filters)
          await evaluate(filters.evaluate(log, this.workflows.stateSnapshot()));
        if (this.hasWorkflowConfiguration) log.filtersApplied = true;
      }
    } catch (error) {
      if (this.drainAbandoned) return;
      this.options.onDiagnostic?.('regex_event_dropped', String(error));
      if (pendingOutput) await this.store.discardGeneratedLog(pendingOutput.id);
      else if (existingLog && !stateChange)
        await this.store.discardLog(existingLog.id);
      return;
    }
    if (this.drainAbandoned) return;
    if (!stateChange && !log.bufferIds && this.bufferRouter)
      log.bufferIds = await evaluate(
        this.bufferRouter.evaluate(log, (error, id) =>
          this.options.onDiagnostic?.(
            error instanceof RegexEvaluationError
              ? 'regex_buffer_skipped'
              : 'buffer_tag_skipped',
            `${id}: ${error.message}`,
          ),
        ),
      );
    if (this.drainAbandoned) return;
    const originalBytes = log.bytes;
    if (
      !(await this.validateRetainedLog(
        log,
        pendingOutput,
        existingLog,
        !!stateChange,
        !!(filters || existingLog || pendingOutput),
      ))
    )
      return;
    if (this.drainAbandoned) return;
    if (!stateChange && !existingLog) await this.maybeTailLog(log, evaluate);
    if (this.drainAbandoned) return;
    if (!this.hasWorkflowConfiguration && !this.workflows.hasActiveStreams()) {
      const storedAtMs = Date.now();
      try {
        await retryAbortedWrite(async () => {
          if (!this.drainAbandoned) await this.store.append(log, storedAtMs);
        });
      } catch (error) {
        if (this.drainAbandoned) return;
        this.options.onDiagnostic?.('storage_fallback', String(error));
        this.memoryFallback ??= new MemoryLogStore(
          this.options.maxMemoryLogs ?? 1000,
          this.options.retentionMs ?? 24 * 60 * 60_000,
          this.options.maxPendingMetrics ?? 1000,
          this.options.maxPendingGeneratedLogs ?? 1000,
          this.options.maxPendingSankeys ?? 10,
          Math.min(
            MAX_MEMORY_LOG_BYTES,
            this.options.maxStoredBytes ?? MAX_MEMORY_LOG_BYTES,
          ),
        );
        this.store = this.memoryFallback;
        await this.store.append(log, storedAtMs);
      }
      return;
    }
    const before = this.workflows.snapshot();
    const originalBufferIds = log.bufferIds?.slice();
    const processingNowMs = Date.now();
    let effects: WorkflowEffect[];
    try {
      effects = await evaluate(
        stateChange
          ? this.workflows.evaluateStateChange(
              stateChange.scope,
              stateChange.key,
              stateChange.value,
              log,
              processingNowMs,
            )
          : commandPhase && commandToken
            ? this.workflows.evaluateCommandTelemetry(
                log,
                commandPhase,
                commandToken,
                processingNowMs,
              )
            : this.workflows.evaluateLog(log, processingNowMs),
      );
    } catch (error) {
      this.workflows.restore(before, before.sessionId);
      throw error;
    }
    if (this.drainAbandoned) return;
    if (this.bufferRouter) {
      const routed = new Set(log.bufferIds ?? []);
      let changed = false;
      for (const effect of effects) {
        if (effect.action.type !== 'stream') continue;
        for (const id of effect.action.sourceBufferIds ?? []) {
          routed.delete(id);
          changed = true;
        }
        for (const id of effect.action.destinationBufferIds ?? []) {
          routed.add(id);
          changed = true;
        }
      }
      if (changed) {
        log.bufferIds = [...routed];
        if (
          !(await this.validateRetainedLog(
            log,
            pendingOutput,
            existingLog,
            !!stateChange,
            false,
          ))
        ) {
          this.workflows.restore(before, before.sessionId);
          return;
        }
      }
    }
    const checkpoint = this.workflows.snapshot();
    const captureCount = effects.filter(
      (effect) => effect.action.type === 'capture',
    ).length;
    const captureBufferIds = this.bufferRouter
      ? effects.flatMap((effect) =>
          effect.action.type === 'capture'
            ? [this.bufferRouter!.triggerIds(effect.action.bufferIds ?? [])]
            : [],
        )
      : undefined;
    let captureIndex = 0;
    const captureIntents: CaptureBatch['intent'][] = effects.flatMap(
      (effect) => {
        if (effect.action.type !== 'capture') return [];
        const index = captureIndex++;
        return [
          {
            type: 'workflow' as const,
            actionIds: [effect.action.id ?? `${effect.workflowId}:${index}`],
            bufferId: captureBufferIds?.[index]?.[0] ?? '',
          },
        ];
      },
    );
    const streamCurrentLog = effects.some(
      (effect) => effect.action.type === 'stream',
    );
    const metrics: MetricOutput[] = [];
    const metricEffects = selectMetricEffects(effects, (id) =>
      this.workflows.executionOf(id),
    );
    for (const [index, effect] of metricEffects.entries()) {
      const action = effect.action;
      const value = resolveMetricValue(action, effect.trigger);
      if (value === undefined) continue;
      if (this.drainAbandoned) return;
      let resolved;
      try {
        resolved = await evaluate(
          evaluateMetricTagSets(
            action,
            effect.trigger,
            (scope, key) => this.workflows.getState(scope, key),
            (scope) => this.workflows.stateEntries(scope),
          ),
        );
      } catch (error) {
        this.options.onDiagnostic?.('regex_metric_dropped', String(error));
        continue;
      }
      if (resolved.truncated)
        this.options.onDiagnostic?.('metric_multi_tag_limit');
      for (const [tagIndex, tags] of resolved.tags.entries())
        metrics.push({
          id: action.multiTag
            ? `${log.id}:metric:${index}:${tagIndex}`
            : `${log.id}:metric:${index}`,
          sourceLogId: log.id,
          workflowId: effect.workflowId,
          sessionId: log.sessionId,
          timestampMs: log.timestampMs,
          name: action.name,
          value,
          kind: action.kind ?? 'counter',
          tags,
          status: 'pending' as const,
        });
    }
    const sankeys: SankeyOutput[] = [];
    const seenSankeys = new Set<string>();
    for (const [index, effect] of effects.entries()) {
      if (effect.action.type !== 'sankey' || !effect.sankeyPath) continue;
      const nodes = effect.sankeyPath.nodes;
      const action = effect.action;
      const signature = JSON.stringify([action, nodes]);
      if (seenSankeys.has(signature)) continue;
      seenSankeys.add(signature);
      const pathId = await sankeyPathId(nodes);
      const tags = resolveMetricTags(action, effect.trigger, (scope, key) =>
        this.workflows.getState(scope, key),
      );
      metrics.push({
        id: `${log.id}:sankey-metric:${index}`,
        sourceLogId: log.id,
        workflowId: effect.workflowId,
        sessionId: log.sessionId,
        timestampMs: log.timestampMs,
        name: action.id,
        value: 1,
        kind: 'counter',
        tags: { ...tags, _path_id: pathId },
        status: 'pending',
      });
      if (nodes.some((node) => !node)) continue;
      sankeys.push({
        id: `${log.id}:sankey:${index}`,
        sourceLogId: log.id,
        sessionId: log.sessionId,
        timestampMs: log.timestampMs,
        diagramId: action.id,
        pathId,
        nodes,
        isTrimmed: effect.sankeyPath.isTrimmed,
        status: 'pending',
      });
    }
    const generatedActionIds = new Set<string>();
    const generatedLogs: GeneratedLogOutput[] = [];
    let generationEvents = pendingOutput
      ? (pendingOutput.remainingEvents ?? 0)
      : MAX_GENERATED_EVENTS;
    let generationBytes = pendingOutput
      ? (pendingOutput.remainingBytes ?? 0)
      : MAX_GENERATED_BYTES;
    let generationLimited = false;
    for (const [index, effect] of effects.entries()) {
      const action = effect.action;
      if (action.type !== 'generatedLog') continue;
      if (action.id && generatedActionIds.has(action.id)) continue;
      if (action.id) generatedActionIds.add(action.id);
      if (depth >= 8 || generationEvents === 0 || generationBytes === 0) {
        generationLimited = true;
        break;
      }
      try {
        if (action.message.length > this.logBudget)
          throw new FieldLimit('bytes', action.message.length);
        const output: GeneratedLogOutput = {
          id: `${log.id}:generated:${index}`,
          sourceLogId: log.id,
          tabId: log.tabId,
          sessionId: log.sessionId,
          parentSessionId: log.parentSessionId,
          previousSessionId: log.previousSessionId,
          timestampMs: log.timestampMs,
          level: 'debug',
          logType: action.logType,
          message: action.message,
          actionId: action.id,
          fields: this.mergeFields(
            this.logBudget - action.message.length,
            this.fields,
            action.fields ?? {},
            resolveGeneratedFields(
              log,
              action.generatedFields ?? [],
              effect.savedFields,
              effect.savedTimestamps,
            ),
          ),
          depth: depth + 1,
          remainingEvents: 0,
          remainingBytes: 0,
        };
        // Reserve room for the remaining budget counters written with each output.
        const bytes = new TextEncoder().encode(
          JSON.stringify(output),
        ).byteLength;
        if (bytes > this.logBudget) throw new FieldLimit('bytes', bytes);
        if (bytes + 16 > generationBytes) {
          generationLimited = true;
          continue;
        }
        generationEvents--;
        generationBytes -= bytes + 16;
        generatedLogs.push(output);
      } catch (error) {
        if (!(error instanceof FieldLimit)) throw error;
        this.options.onDiagnostic?.(
          error.limit === 'fields'
            ? 'generated_log_field_limit'
            : 'generated_log_too_large',
          String(error.attempted),
        );
      }
    }
    if (generationLimited) this.options.onDiagnostic?.('generated_log_limit');
    // Partition the remaining budget. Each persisted child owns a disjoint
    // share, so restoring siblings after a reload cannot reset the root budget.
    for (const [index, output] of generatedLogs.entries()) {
      const childrenLeft = generatedLogs.length - index;
      output.remainingEvents = Math.ceil(generationEvents / childrenLeft);
      output.remainingBytes = Math.ceil(generationBytes / childrenLeft);
      generationEvents -= output.remainingEvents;
      generationBytes -= output.remainingBytes;
    }
    const pendingCommands: PendingWorkflowCommand[] = effects.flatMap(
      (effect, index) => {
        if (
          suppressCommandEffects ||
          effect.action.type !== 'runCommand' ||
          effect.action.token
        )
          return [];
        const token = `${log.id}:command:${index}`;
        effect.action.token = token;
        return [
          {
            token,
            sourceLogId: log.id,
            tabId: log.tabId,
            sessionId: log.sessionId,
            parentSessionId: log.parentSessionId,
            previousSessionId: log.previousSessionId,
            startedAtMs: processingNowMs,
            details: JSON.stringify({
              key: effect.action.selector.key,
              args: effect.action.selector.arguments,
            }),
          },
        ];
      },
    );
    if (this.drainAbandoned) return;
    let loss: WorkflowCommitLoss;
    try {
      const committed = await retryAbortedWrite(async () => {
        if (this.drainAbandoned) return;
        return this.store.commitWorkflowEvent(
          log,
          this.session.tabId,
          checkpoint,
          captureCount,
          metrics,
          generatedLogs,
          pendingOutput?.id,
          streamCurrentLog,
          captureBufferIds,
          captureIntents,
          !stateChange,
          sankeys,
          pendingCommands,
          commandPhase && commandPhase !== 'start' ? commandToken : undefined,
          processingNowMs,
        );
      });
      if (!committed) return;
      loss = committed;
    } catch (error) {
      if (this.drainAbandoned) return;
      if (pendingOutput || (existingLog && !stateChange)) {
        this.workflows.restore(before, before.sessionId);
        log.bufferIds = originalBufferIds;
        log.bytes = originalBytes;
        throw error;
      }
      this.options.onDiagnostic?.('storage_fallback', String(error));
      this.memoryFallback ??= new MemoryLogStore(
        this.options.maxMemoryLogs ?? 1000,
        this.options.retentionMs ?? 24 * 60 * 60_000,
        this.options.maxPendingMetrics ?? 1000,
        this.options.maxPendingGeneratedLogs ?? 1000,
        this.options.maxPendingSankeys ?? 10,
        Math.min(
          MAX_MEMORY_LOG_BYTES,
          this.options.maxStoredBytes ?? MAX_MEMORY_LOG_BYTES,
        ),
      );
      await this.memoryFallback.saveWorkflowConfiguration(
        new Uint8Array(),
        this.bufferRouter?.toBytes(),
        this.filterChain?.toBytes(),
      );
      this.store = this.memoryFallback;
      loss = await this.store.commitWorkflowEvent(
        log,
        this.session.tabId,
        checkpoint,
        captureCount,
        metrics,
        generatedLogs,
        undefined,
        streamCurrentLog,
        captureBufferIds,
        captureIntents,
        !stateChange,
        sankeys,
        pendingCommands,
        commandPhase && commandPhase !== 'start' ? commandToken : undefined,
        processingNowMs,
      );
    }
    if (this.drainAbandoned) return;
    if (loss.evictedMetrics > 0)
      this.options.onDiagnostic?.(
        'metric_output_evicted',
        String(loss.evictedMetrics),
      );
    if (loss.evictedSankeys > 0)
      this.options.onDiagnostic?.(
        'sankey_output_evicted',
        String(loss.evictedSankeys),
      );
    if (loss.evictedGeneratedLogs > 0)
      this.options.onDiagnostic?.(
        'generated_log_output_evicted',
        String(loss.evictedGeneratedLogs),
      );
    if (loss.evictedCommands > 0)
      this.options.onDiagnostic?.(
        'workflow_command_output_evicted',
        String(loss.evictedCommands),
      );
    try {
      await evaluate(
        this.workflowDebugger.evaluate(log, processingNowMs, stateChange),
      );
    } catch (error) {
      this.workflowDebugger.stop();
      this.options.onDiagnostic?.('workflow_debug_failed', String(error));
    }
    if (captureCount > 0 || streamCurrentLog) void this.uploader?.flush();
    if (metrics.length > 0) void this.uploader?.flushMetric();
    if (sankeys.length > 0) void this.uploader?.flushSankey();
    for (const metric of metrics)
      try {
        this.options.onMetric?.(metric.name, metric.value);
      } catch (error) {
        this.options.onDiagnostic?.('metric_callback_failed', String(error));
      }
    if (!this.closed && !suppressCommandEffects)
      for (const effect of effects)
        if (effect.action.type === 'runCommand')
          void this.executeWorkflowCommand(
            effect.action.selector,
            effect.action.token,
            effect.trigger,
          );
    for (const output of generatedLogs) {
      try {
        await this.record(
          output.level,
          output.message,
          output.fields,
          output.depth,
          output,
        );
      } catch (error) {
        this.options.onDiagnostic?.('generated_log_failed', String(error));
      }
    }
  }

  private async executeWorkflowCommand(
    selector: BrowserCommandSelector,
    token?: string,
    trigger?: Pick<
      BrowserLog,
      'sessionId' | 'tabId' | 'parentSessionId' | 'previousSessionId'
    >,
  ): Promise<DirectCommandResult> {
    const id = token ?? crypto.randomUUID();
    const startedAt = Date.now();
    const details = JSON.stringify({
      key: selector.key,
      args: selector.arguments,
    });
    const common = {
      _span_id: id,
      _span_name: '_device_command',
      _command_details: details,
    };
    const attribution = trigger
      ? {
          sessionId: trigger.sessionId,
          tabId: trigger.tabId,
          parentSessionId: trigger.parentSessionId,
          previousSessionId: trigger.previousSessionId,
        }
      : undefined;
    try {
      await this.enqueueLog(
        'info',
        'Command started',
        { ...common, _span_type: 'start' },
        LogType.SPAN,
        startedAt,
        true,
        'start',
        id,
        attribution,
      );
      const result =
        trigger && trigger.sessionId !== this.session.sessionId
          ? {
              succeeded: false,
              message: 'command canceled',
              cancellationReason: 'session_changed',
            }
          : await this.commands.run(selector, id);
      let fields: Fields;
      try {
        fields = snapshotFields(result.fields ?? {});
        if (
          Object.keys(fields).length > 100 ||
          new TextEncoder().encode(JSON.stringify(fields)).byteLength >
            32 * 1024
        )
          throw new Error('command result field limit');
      } catch (error) {
        fields = {};
        result.succeeded = false;
        result.message = `invalid command fields: ${String(error)}`;
      }
      for (const key of Object.keys(fields))
        if (
          key.startsWith('_command_') ||
          key.startsWith('_span_') ||
          key.startsWith('_workflow_command_') ||
          key === '_duration_ms' ||
          key === '_result'
        )
          delete fields[key];
      await this.enqueueLog(
        result.succeeded ? 'info' : 'error',
        'Command completed',
        {
          ...fields,
          ...common,
          _span_type: 'end',
          _duration_ms: String(Math.max(0, Date.now() - startedAt)),
          _result: result.cancellationReason
            ? 'canceled'
            : result.succeeded
              ? 'success'
              : 'failure',
          ...(result.cancellationReason
            ? { _command_cancellation_reason: result.cancellationReason }
            : {}),
          ...(result.message
            ? { _command_message: result.message.slice(0, 1024) }
            : {}),
        },
        LogType.SPAN,
        undefined,
        true,
        result.cancellationReason ? 'cancelled' : 'completion',
        id,
        attribution,
      );
      return {
        succeeded: result.succeeded,
        message: result.message,
        fields,
      };
    } catch (error) {
      this.options.onDiagnostic?.('workflow_command_failed', String(error));
      return { succeeded: false, message: String(error) };
    }
  }

  private async cancelRecoveredCommands(): Promise<void> {
    for (const pending of this.workflows.pendingCommandTokens()) {
      const before = this.workflows.snapshot();
      if (!this.workflows.cancelPendingCommand(pending.token)) continue;
      const nowMs = Date.now();
      try {
        await this.record(
          'warning',
          'Command completed',
          {
            _span_id: pending.token,
            _span_name: '_device_command',
            _span_type: 'end',
            _command_details: pending.details,
            _duration_ms: String(Math.max(0, nowMs - pending.startedAtMs)),
            _result: 'canceled',
            _command_cancellation_reason: 'sdk_restart',
          },
          0,
          undefined,
          undefined,
          nowMs,
          undefined,
          LogType.SPAN,
          true,
          'cancelled',
          pending.token,
        );
      } catch (error) {
        this.workflows.restore(before);
        this.options.onDiagnostic?.(
          'workflow_command_recovery_failed',
          String(error),
        );
        break;
      }
    }
  }

  private async cancelRecoveredActionCommands(): Promise<void> {
    const pending = await this.store.loadPendingWorkflowCommands(
      this.session.tabId,
    );
    for (const command of pending) {
      const nowMs = Date.now();
      try {
        await this.record(
          'warning',
          'Command completed',
          {
            _span_id: command.token,
            _span_name: '_device_command',
            _span_type: 'end',
            _command_details: command.details,
            _duration_ms: String(Math.max(0, nowMs - command.startedAtMs)),
            _result: 'canceled',
            _command_cancellation_reason: 'sdk_restart',
          },
          0,
          undefined,
          undefined,
          nowMs,
          undefined,
          LogType.SPAN,
          true,
          'cancelled',
          command.token,
          command,
        );
      } catch (error) {
        this.options.onDiagnostic?.(
          'workflow_command_recovery_failed',
          String(error),
        );
        break;
      }
    }
  }

  private async drainGeneratedLogs(): Promise<void> {
    if (this.drainAbandoned) return;
    const pending = await this.store.loadGeneratedLogs(this.session.tabId);
    for (const output of pending) {
      if (this.drainAbandoned) break;
      try {
        await this.record(
          output.level,
          output.message,
          output.fields,
          output.depth,
          output,
        );
      } catch (error) {
        this.options.onDiagnostic?.(
          'generated_log_recovery_failed',
          String(error),
        );
      }
    }
  }

  private async drainUnprocessedLogs(): Promise<void> {
    if (this.drainAbandoned) return;
    const pending = await this.store.loadUnprocessedLogs(this.session.tabId);
    for (const log of pending) {
      if (this.drainAbandoned) break;
      try {
        await this.record(
          log.level,
          log.message,
          log.fields,
          0,
          undefined,
          log,
        );
      } catch (error) {
        this.options.onDiagnostic?.('workflow_backlog_failed', String(error));
        break;
      }
    }
  }

  private nextLogOrder(nowMs: number): number {
    const preciseMs =
      typeof performance !== 'undefined' &&
      Number.isFinite(performance.timeOrigin) &&
      typeof performance.now === 'function'
        ? performance.timeOrigin + performance.now()
        : nowMs;
    this.lastLogOrder = Math.max(
      this.lastLogOrder + 1,
      Math.trunc(preciseMs * 1000),
    );
    return this.lastLogOrder;
  }

  async capture(): Promise<CaptureBatch> {
    this.syncNetworkAvailability();
    try {
      this.activeRecording?.flush?.();
    } catch (error) {
      this.options.onDiagnostic?.(
        'session_replay_capture_failed',
        String(error),
      );
    }
    await this.pending;
    // Manual captures need a baseline even when older replay logs were evicted.
    // Drain earlier logs first to make room for the snapshot in the staging queue.
    if (this.activeRecording?.takeSnapshot) {
      try {
        this.activeRecording.takeSnapshot();
        this.activeRecording?.flush?.();
      } catch (error) {
        this.options.onDiagnostic?.(
          'session_replay_capture_failed',
          String(error),
        );
      }
      await this.pending;
    }
    const sessionId = this.session.sessionId;
    const nowMs = Date.now();
    const batch = await retryAbortedWrite(() =>
      this.store.capture(sessionId, nowMs, {
        type: 'explicit',
        id: 'browser-explicit-capture',
        bufferId: '',
      }),
    );
    void this.uploader?.flush();
    return batch;
  }

  /** Queue a first-class issue report for an error handled by the application. */
  reportError(
    error: unknown,
    fields: Fields = {},
  ): Promise<string | undefined> {
    return this.queueError(error, fields);
  }

  private queueError(
    error: unknown,
    fields: Fields,
    location?: IssueLocation,
  ): Promise<string | undefined> {
    if (this.closed || !this.options.issueReporting)
      return Promise.resolve(undefined);
    const key = typeof error === 'object' && error !== null ? error : undefined;
    const previous = key && this.reportedErrors.get(key);
    if (previous) return previous;
    if (this.issueWrites.size >= 32) {
      this.options.onDiagnostic?.('issue_report_queue_full');
      return Promise.resolve(undefined);
    }
    const write = this.persistIssue(error, fields, location);
    this.issueWrites.add(write);
    if (key) this.reportedErrors.set(key, write);
    void write.then((id) => {
      this.issueWrites.delete(write);
      if (key && !id) this.reportedErrors.delete(key);
    });
    return write;
  }

  private async persistIssue(
    error: unknown,
    fields: Fields,
    location?: IssueLocation,
  ): Promise<string | undefined> {
    try {
      const appVersion = this.options.appVersion || 'unknown';
      const report = buildIssueReport(
        error,
        fields,
        {
          appId: this.options.appId,
          appVersion,
          buildId: this.options.issueReporting?.buildId || appVersion,
          sdkVersion: BROWSER_SDK_VERSION,
          sessionId: this.session.sessionId,
          timestampMs: Date.now(),
        },
        location,
      );
      if (!(await this.issueReportStore.enqueueIssueReport(report))) {
        this.options.onDiagnostic?.('issue_report_queue_full');
        return undefined;
      }
      this.options.onDiagnostic?.('issue_report_queued', report.id);
      void this.uploader?.flushIssues();
      return report.id;
    } catch (cause) {
      this.options.onDiagnostic?.('issue_report_enqueue_failed', String(cause));
      return undefined;
    }
  }

  async claimCapture(leaseMs = 30_000): Promise<CaptureBatch | undefined> {
    return this.store.claim(this.session.documentId, Date.now(), leaseMs);
  }

  async readCapture(batch: CaptureBatch): Promise<BrowserLog[]> {
    return this.store.readBatch(batch);
  }
  async acknowledgeCapture(batchId: string): Promise<void> {
    return this.store.acknowledge(batchId);
  }

  /** Wait for workflow configuration and drain the metric queue before leaving the page. */
  async flushMetrics(timeoutMs = 4_000): Promise<boolean> {
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2_147_483_647
    )
      throw new Error('invalid metric flush timeout');
    const uploader = this.uploader;
    if (!uploader || this.closed) return false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(false);
      }, timeoutMs);
    });
    const drain = async () => {
      while (!timedOut && !this.closed) {
        await this.pending;
        if (timedOut || this.closed) return false;
        if (this.hasWorkflowConfiguration) {
          const pending = await this.store.hasPendingMetrics();
          if (timedOut || this.closed) return false;
          if (!pending) return true;
          void uploader.flushMetric(4, 32);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    try {
      return await Promise.race([timeout, drain()]);
    } finally {
      clearTimeout(timer);
    }
  }

  async claimMetric(leaseMs = 30_000): Promise<MetricOutput | undefined> {
    await this.pending;
    return this.store.claimMetric(this.session.documentId, Date.now(), leaseMs);
  }

  async acknowledgeMetric(id: string): Promise<void> {
    return this.store.acknowledgeMetric(id);
  }

  private async maybeTailLog(
    log: BrowserLog,
    evaluate: ReturnType<RegexWorker['evaluation']>,
  ): Promise<void> {
    const transport = this.transport;
    if (
      !this.liveTailStreams.size ||
      transport?.connectionState !== 'connected'
    )
      return;
    const subscriptions = this.liveTailStreams;
    const streamIds: string[] = [];
    try {
      const state = this.workflows.stateSnapshot();
      for (const [id, matcher] of subscriptions) {
        try {
          if (
            !matcher ||
            (await evaluate(evaluateMatcher(log, matcher, undefined, state)))
          )
            streamIds.push(id);
        } catch (error) {
          if (!(error instanceof RegexEvaluationError)) throw error;
          this.options.onDiagnostic?.(
            'regex_live_tail_skipped',
            `${id}: ${error.message}`,
          );
        }
      }
      if (
        streamIds.length &&
        subscriptions === this.liveTailStreams &&
        streamIds.every((id) => subscriptions.has(id)) &&
        !transport.sendImmediately(encodeLiveTailUpload(log, streamIds))
      )
        this.options.onDiagnostic?.('live_tail_log_dropped');
    } catch (error) {
      this.options.onDiagnostic?.('live_tail_log_failed', String(error));
    }
  }

  private prepareConnection(url: string): void {
    try {
      const stringData = (value: string) =>
        create(DataSchema, {
          dataType: { case: 'stringData', value },
        });
      const transport = new WebSocketTransport({
        url,
        apiKey: this.options.apiKey,
        handshake: create(HandshakeRequestSchema, {
          sdkInstanceId: this.session.commandOwnerId,
          configurationVersionNonce: this.configurationVersionNonce,
          runtimeVersionNonce: this.runtimeVersionNonce,
          staticDeviceMetadata: {
            app_id: stringData(this.options.appId),
            app_version: stringData(this.options.appVersion ?? 'unknown'),
            platform: stringData('web'),
            os: stringData(detectBrowserOs(window.navigator)),
            sdk_version: stringData(BROWSER_SDK_VERSION),
            _session_replay_enabled: stringData(
              String(!!this.options.sessionReplay),
            ),
            // Upstream MUX gates direct commands on version 49. Keep the default
            // below the native report-rule floor until Web can handle those rules.
            config_version: stringData(
              this.options.experimentalDirectCommands ? '49' : '41',
            ),
            device_id: stringData(this.session.installationId),
          },
          stateUpdate: create(StateUpdateRequestSchema, {
            opaqueEntityUpdate: create(
              StateUpdateRequest_OpaqueEntityUpdateSchema,
              {
                opaqueEntityId: this.currentEntityId,
              },
            ),
            startedSessions: [
              create(StateUpdateRequest_StartedSessionSchema, {
                sessionId: this.session.sessionId,
              }),
            ],
          }),
        }),
        onResponse: (response) => this.handleTransportResponse(response),
        onDiagnostic: this.options.onDiagnostic,
      });
      this.transport = transport;
      transport.setMinimumReconnectIntervalMs(
        Number(this.runtimeValues.get('api.min_reconnect_interval_ms') ?? 0),
      );
      this.uploader = new CaptureUploader({
        store: () => this.store,
        issueReportStore: this.options.issueReporting
          ? this.issueReportStore
          : undefined,
        owner: this.session.documentId,
        bufferUuid: this.session.installationId,
        send: (request) => transport.send(request),
        connected: () => transport.connectionState === 'connected',
        onTick: () => this.syncNetworkAvailability(),
        onDiagnostic: this.options.onDiagnostic,
      });
      this.directCommands = new DirectCommandController({
        sdkInstanceId: this.session.commandOwnerId,
        persistenceKey: `bitdrift-direct-commands-${this.key}-${this.session.commandOwnerId}`,
        send: (request) => transport.send(request),
        connected: () => transport.connectionState === 'connected',
        execute: (selector, commandId) =>
          this.executeWorkflowCommand(selector, commandId, {
            sessionId: this.session.sessionId,
            tabId: this.session.tabId,
            parentSessionId: this.session.parentSessionId,
            previousSessionId: this.session.previousSessionId,
          }),
        onDiagnostic: this.options.onDiagnostic,
      });
    } catch (error) {
      this.options.onDiagnostic?.(
        'websocket_configuration_rejected',
        String(error),
      );
    }
  }

  private async handleTransportResponse(response: ApiResponse): Promise<void> {
    if (this.closed) return;
    if (response.responseType.case === 'handshake') {
      this.liveTailStreams.clear();
      this.workflowDebugger.stop();
      this.uploader?.wake();
    }
    try {
      await this.uploader?.onResponse(response);
      if (this.closed) return;
      if (response.responseType.case === 'handshake') {
        try {
          const changes = parseServerStateUpdates(
            response.responseType.value.clientStateUpdates,
          );
          const operation = this.pending.then(() =>
            this.applyServerStateChanges(changes),
          );
          this.pending = operation.catch((error) => {
            this.options.onDiagnostic?.(
              'server_state_update_failed',
              String(error),
            );
          });
          await this.pending;
        } catch (error) {
          this.options.onDiagnostic?.(
            'server_state_update_rejected',
            String(error),
          );
        }
        this.directCommands?.flush();
        return;
      }
      if (response.responseType.case === 'deviceCommandUpdateAck') {
        this.directCommands?.onAck(response.responseType.value);
        return;
      }
      if (response.responseType.case === 'runtimeUpdate') {
        const update = response.responseType.value;
        const operation = this.pending.then(() =>
          this.applyRuntimeUpdate(update),
        );
        this.pending = operation.catch((error) => {
          this.options.onDiagnostic?.('runtime_update_failed', String(error));
        });
        await this.pending;
        return;
      }
      if (response.responseType.case === 'flushBuffers') {
        const flush = response.responseType.value;
        this.enqueueReplayFlush();
        const operation = this.pending.then(() => this.applyRemoteFlush(flush));
        this.pending = operation.catch((error) => {
          this.options.onDiagnostic?.('remote_flush_failed', String(error));
        });
        await this.pending;
        return;
      }
      if (response.responseType.case !== 'configurationUpdate') return;
      const update = response.responseType.value;
      const operation = this.configurationUpdates.then(async () => {
        if (this.closed) return;
        this.liveTailStreams.clear();
        try {
          if (!update.versionNonce || update.versionNonce.length > 128)
            throw new Error('invalid browser workflow configuration nonce');
          if (update.updateType.case !== 'stateOfTheWorld')
            throw new Error('missing state-of-the-world configuration');
          const world = update.updateType.value;
          const streams = world.bdtailConfiguration?.activeStreams ?? [];
          const directStreams = streams.filter(
            (stream) => stream.deviceCommand,
          );
          if (
            directStreams.some(
              (stream) => stream.streamId !== stream.deviceCommand?.commandId,
            )
          )
            throw new Error('unsupported browser configuration component');
          const liveStreams = new Map<string, Matcher | undefined>();
          for (const stream of streams) {
            if (stream.deviceCommand) continue;
            try {
              if (!stream.streamId) throw new Error('missing stream ID');
              liveStreams.set(
                stream.streamId,
                stream.matcher ? compileLogMatcher(stream.matcher) : undefined,
              );
            } catch (error) {
              this.options.onDiagnostic?.(
                'live_tail_matcher_rejected',
                String(error),
              );
            }
          }
          if (!world.workflowsConfiguration)
            throw new Error('missing workflows configuration');
          const router = world.bufferConfigList?.bufferConfig.length
            ? BufferRouter.compile(world.bufferConfigList)
            : undefined;
          const filters = world.filtersConfiguration?.filters.length
            ? FilterChain.compile(world.filtersConfiguration)
            : undefined;
          await this.configureWorkflows(
            world.workflowsConfiguration,
            router,
            filters,
            update.clientStateUpdates,
          );
          if (this.closed) return;
          try {
            const debug = world.debugWorkflows;
            const definitions = debug
              ? compileBrowserWorkflows(
                  {
                    ...debug,
                    workflows: [
                      ...new Map(
                        debug.workflows.map((workflow) => [
                          workflow.id,
                          workflow,
                        ]),
                      ).values(),
                    ],
                  },
                  router,
                )
              : [];
            this.workflowDebugger.start(
              definitions,
              this.workflows.stateSnapshot(),
            );
          } catch (error) {
            this.workflowDebugger.stop();
            this.options.onDiagnostic?.(
              'debug_workflows_rejected',
              String(error),
            );
          }
          // Tail subscriptions are connection-scoped. Request a fresh snapshot
          // after reconnecting or reloading when this snapshot included them.
          const reconnectNonce =
            directStreams.length === streams.length &&
            !world.debugWorkflows?.workflows.length
              ? update.versionNonce
              : '';
          await this.store.saveWorkflowVersionNonce(reconnectNonce);
          if (this.closed) return;
          this.configurationVersionNonce = reconnectNonce;
          this.transport?.setConfigurationVersionNonce(reconnectNonce);
          this.liveTailStreams = liveStreams;
          this.transport?.send(
            create(ApiRequestSchema, {
              requestType: {
                case: 'configurationUpdateAck',
                value: create(ConfigurationUpdateAckSchema, {
                  lastAppliedVersionNonce: update.versionNonce,
                }),
              },
            }),
          );
          this.directCommands?.dispatch(
            directStreams.flatMap((stream) =>
              stream.deviceCommand ? [stream.deviceCommand] : [],
            ),
          );
        } catch (error) {
          this.options.onDiagnostic?.(
            'websocket_configuration_rejected',
            String(error),
          );
          this.transport?.send(
            create(ApiRequestSchema, {
              requestType: {
                case: 'configurationUpdateAck',
                value: create(ConfigurationUpdateAckSchema, {
                  nack: create(ConfigurationUpdateAck_NackSchema, {
                    versionNonce: update.versionNonce,
                    errorDetails: String(error),
                  }),
                }),
              },
            }),
          );
        }
      });
      this.configurationUpdates = operation.catch((error) => {
        this.options.onDiagnostic?.(
          'websocket_configuration_update_failed',
          String(error),
        );
      });
      await this.configurationUpdates;
    } catch (error) {
      this.options.onDiagnostic?.('websocket_response_failed', String(error));
    }
  }

  private async applyRemoteFlush(flush: FlushBuffers): Promise<void> {
    if (this.closed) return;
    if (flush.bufferIdList.length > 128)
      throw new Error('remote flush buffer limit exceeded');
    if (flush.bufferIdList.length && !this.bufferRouter)
      throw new Error('remote flush requires configured buffers');
    const sourceIds = this.bufferRouter?.triggerIds(flush.bufferIdList);
    if (
      flush.bufferIdList.length &&
      sourceIds?.length !== new Set(flush.bufferIdList).size
    )
      throw new Error('unknown remote trigger buffer');
    if (this.bufferRouter && !sourceIds?.length) return;

    let destinationIds: string[] | undefined;
    let remaining: number | undefined;
    if (flush.streaming) {
      if (!this.bufferRouter || !sourceIds?.length)
        throw new Error('remote streaming requires trigger buffers');
      destinationIds = flush.streaming.destinationStreamingBufferIds;
      this.bufferRouter.validateStreamingIds(destinationIds);
      if (!destinationIds.length)
        throw new Error('remote streaming requires a continuous buffer');
      for (const criterion of flush.streaming.terminationCriteria) {
        if (criterion.type.case !== 'logsCount')
          throw new Error('unsupported remote streaming termination');
        const count = criterion.type.value.maxLogsCount;
        if (count === 0n || count > BigInt(Number.MAX_SAFE_INTEGER))
          throw new Error('invalid remote streaming log count');
        remaining = Math.min(
          remaining ?? Number.MAX_SAFE_INTEGER,
          Number(count),
        );
      }
    }

    const sessionId = this.session.sessionId;
    const before = this.workflows.snapshot();
    if (destinationIds)
      this.workflows.startRemoteStream(
        crypto.randomUUID(),
        sessionId,
        sourceIds ?? [],
        destinationIds,
        remaining,
      );
    try {
      await this.store.capture(
        sessionId,
        Date.now(),
        undefined,
        sourceIds,
        destinationIds ? this.session.tabId : undefined,
        destinationIds ? this.workflows.snapshot() : undefined,
      );
    } catch (error) {
      this.workflows.restore(before);
      throw error;
    }
    void this.uploader?.flush();
  }

  private parseRuntimeSnapshot(
    update: RuntimeUpdate,
  ): Map<string, boolean | number | string> {
    if (!update.versionNonce || update.versionNonce.length > 128)
      throw new Error('invalid runtime version nonce');
    const entries = Object.entries(update.runtime?.values ?? {});
    if (entries.length > 256) throw new Error('runtime entry limit exceeded');
    const next = new Map<string, boolean | number | string>();
    for (const [key, value] of entries) {
      if (!key || key.length > 128 || !value.type.case)
        throw new Error('invalid runtime key or value');
      const candidate = value.type.value;
      if (typeof candidate === 'string' && candidate.length > 1024)
        throw new Error('runtime string limit exceeded');
      if (
        key === 'api.min_reconnect_interval_ms' &&
        (value.type.case !== 'uintValue' ||
          typeof candidate !== 'number' ||
          !Number.isInteger(candidate) ||
          candidate > 2_147_483_647)
      )
        throw new Error('invalid minimum reconnect interval');
      next.set(key, candidate);
    }
    return next;
  }

  private applyRuntimeSnapshot(update: RuntimeUpdate): void {
    const next = this.parseRuntimeSnapshot(update);
    this.runtimeValues.clear();
    for (const [key, value] of next) this.runtimeValues.set(key, value);
    this.runtimeVersionNonce = update.versionNonce;
    this.transport?.setMinimumReconnectIntervalMs(
      Number(next.get('api.min_reconnect_interval_ms') ?? 0),
    );
  }

  private async applyRuntimeUpdate(update: RuntimeUpdate): Promise<void> {
    try {
      const bytes = toBinary(RuntimeUpdateSchema, update);
      if (bytes.byteLength > 64 * 1024)
        throw new Error('runtime update byte limit exceeded');
      // Validate before persistence; an ACK means the next tab document can reload it.
      this.parseRuntimeSnapshot(update);
      await this.store.saveRuntimeUpdate(bytes);
      this.applyRuntimeSnapshot(update);
      this.syncReplay();
      this.transport?.setRuntimeVersionNonce(update.versionNonce);
      this.transport?.send(
        create(ApiRequestSchema, {
          requestType: {
            case: 'runtimeUpdateAck',
            value: create(ConfigurationUpdateAckSchema, {
              lastAppliedVersionNonce: update.versionNonce,
            }),
          },
        }),
      );
    } catch (error) {
      this.options.onDiagnostic?.('websocket_runtime_rejected', String(error));
      this.transport?.send(
        create(ApiRequestSchema, {
          requestType: {
            case: 'runtimeUpdateAck',
            value: create(ConfigurationUpdateAckSchema, {
              lastAppliedVersionNonce: this.runtimeVersionNonce,
              nack: create(ConfigurationUpdateAck_NackSchema, {
                versionNonce: update.versionNonce,
                errorDetails: String(error),
              }),
            }),
          },
        }),
      );
    }
  }

  private stopConnection(): void {
    this.uploader?.pause();
    this.transport?.suspend();
    this.workflowDebugger.stop();
  }

  /** Attach a recorder for opted-in sessions. Unregistering stops all replay capture. */
  registerReplayRecorder(start: ReplayRecorder): () => void {
    if (this.closed || this.replayRecorder)
      throw new Error('Cannot register a replay recorder');
    this.replayRecorder = start;
    this.syncReplay();
    let registered = true;
    return () => {
      if (!registered || this.replayRecorder !== start) return;
      registered = false;
      this.replayRecorder = undefined;
      this.stopReplay();
    };
  }

  private collectReplayWrites(): (() => Promise<void>)[] {
    const writes: (() => Promise<void>)[] = [];
    const flush = this.activeRecording?.flush;
    if (!flush || this.captureReplayWrites) return writes;
    this.captureReplayWrites = writes;
    try {
      flush();
    } catch (error) {
      this.options.onDiagnostic?.(
        'session_replay_capture_failed',
        String(error),
      );
    } finally {
      this.captureReplayWrites = undefined;
    }
    return writes;
  }

  private enqueueReplayFlush(): void {
    // Collect at submission so later replay cannot enter this capture. Write
    // ahead of the trigger without using its reserved log staging slot.
    const writes = this.collectReplayWrites();
    if (!writes.length) return;
    const drain = () => this.writeCapturedReplay(writes);
    this.pending = this.pending.then(drain, drain);
  }

  private async writeCapturedReplay(
    writes: (() => Promise<void>)[],
  ): Promise<void> {
    for (const write of writes) {
      try {
        await write();
      } catch (error) {
        this.options.onDiagnostic?.(
          'session_replay_capture_failed',
          String(error),
        );
      }
    }
  }

  private syncReplay(): void {
    const replay = this.options.sessionReplay;
    if (
      !replay ||
      this.closed ||
      this.pageSuspended ||
      !this.replayRecorder ||
      document.hidden ||
      this.runtimeValues.get(REPLAY_ENABLED_KEY) === false
    ) {
      this.stopReplay();
      return;
    }
    if (!this.activeRecording) {
      // stop() may synchronously flush a final batch after the session rotates.
      const { sessionId, tabId, parentSessionId, previousSessionId } =
        this.session;
      const attribution = {
        sessionId,
        tabId,
        parentSessionId,
        previousSessionId,
      };
      let active = true;
      try {
        const enqueueReplay = (timestamp: number, fields: Fields) =>
          this.enqueueLog(
            'info',
            'Screen captured',
            fields,
            LogType.REPLAY,
            timestamp,
            false,
            undefined,
            undefined,
            attribution,
          );
        const stagingBudget =
          this.options.maxStagedBytes ?? DEFAULT_MAX_STAGED_BYTES;
        const recordReplay = (timestamp: number, fields: Fields) =>
          this.record(
            'info',
            'Screen captured',
            fields,
            0,
            undefined,
            undefined,
            timestamp,
            undefined,
            LogType.REPLAY,
            false,
            undefined,
            undefined,
            attribution,
          );
        const emit: ReplayEmitter = ({ timestamp, fields }) => {
          if (!active || this.closed || !Number.isFinite(timestamp)) return;
          if (!this.captureReplayWrites) {
            void enqueueReplay(timestamp, fields);
            return;
          }
          const entry = this.prepareLog(
            'info',
            'Screen captured',
            fields,
            LogType.REPLAY,
            stagingBudget,
          );
          if (!entry) return;
          if (
            entry.bytes + this.pendingReplayBytes >
            MAX_PENDING_REPLAY_BYTES
          ) {
            this.options.onDiagnostic?.(
              'session_replay_capture_failed',
              'replay_batch_limit',
            );
            return;
          }
          this.pendingReplayBytes += entry.bytes;
          this.captureReplayWrites.push(async () => {
            try {
              await recordReplay(timestamp, entry.fields);
            } finally {
              this.pendingReplayBytes -= entry.bytes;
            }
          });
        };
        const maxLogBytes = Math.min(this.webReplayLogBudget, stagingBudget);
        emit.maxLogBytes = maxLogBytes;
        emit.batch = (logs, bytes, resize) => {
          if (!active || this.closed) return;
          let commonFields: Fields;
          let contextBytes: number;
          try {
            commonFields = this.mergeFields(
              maxLogBytes,
              this.collectFieldProviders(),
              this.fields,
            );
            contextBytes = new TextEncoder().encode(
              JSON.stringify(commonFields),
            ).byteLength;
          } catch (error) {
            this.options.onDiagnostic?.(
              'session_replay_capture_failed',
              String(error),
            );
            return;
          }
          const queuedBytes = bytes + contextBytes;
          if (
            bytes <= 0 ||
            !Number.isSafeInteger(bytes) ||
            queuedBytes + this.pendingReplayBytes > MAX_PENDING_REPLAY_BYTES
          ) {
            this.options.onDiagnostic?.(
              'session_replay_capture_failed',
              'replay_batch_limit',
            );
            return;
          }
          this.pendingReplayBytes += queuedBytes;
          // Reserve one FIFO job for the whole batch, so a workflow triggered
          // by a later log cannot capture between two parts of a baseline.
          // Only one encoded part is materialized at a time.
          const writeBatch = async () => {
            try {
              let parts = logs;
              if (resize) {
                // Use routing in effect when this job runs and fields captured when it was queued.
                const envelopeBytes = new TextEncoder().encode(
                  JSON.stringify({
                    id: '0'.repeat(36),
                    timestampMs: Number.MAX_SAFE_INTEGER,
                    order: Number.MAX_SAFE_INTEGER,
                    ...attribution,
                    level: 'info',
                    logType: LogType.REPLAY,
                    message: 'Screen captured',
                    fields: {},
                    bytes: maxLogBytes,
                    filtersApplied: this.hasWorkflowConfiguration || undefined,
                  } satisfies BrowserLog),
                ).byteLength;
                const fieldBytes =
                  maxLogBytes -
                  envelopeBytes -
                  (contextBytes - 2) -
                  (this.bufferRouter?.logRoutingBytes ?? 0);
                parts = resize(fieldBytes);
              }
              for (const { timestamp, fields } of parts) {
                if (this.drainAbandoned) return;
                if (!Number.isFinite(timestamp)) continue;
                const entry = this.prepareLog(
                  'info',
                  'Screen captured',
                  fields,
                  LogType.REPLAY,
                  stagingBudget,
                  commonFields,
                );
                if (!entry) return;
                await recordReplay(timestamp, entry.fields);
              }
            } catch (error) {
              this.options.onDiagnostic?.(
                'session_replay_capture_failed',
                String(error),
              );
            } finally {
              this.pendingReplayBytes -= queuedBytes;
            }
          };
          if (this.captureReplayWrites)
            this.captureReplayWrites.push(writeBatch);
          else this.pending = this.pending.then(writeBatch, writeBatch);
        };
        const recording = this.replayRecorder(emit);
        this.activeRecording = {
          emit,
          captureFrame: recording.captureFrame?.bind(recording),
          flush: recording.flush?.bind(recording),
          takeSnapshot: recording.takeSnapshot?.bind(recording),
          stop: () => {
            try {
              recording.stop();
            } finally {
              active = false;
            }
          },
        };
      } catch (error) {
        active = false;
        this.options.onDiagnostic?.(
          'session_replay_capture_failed',
          String(error),
        );
      }
    }
    // Event-driven recorders manage their own cadence and never need a frame timer.
    if (!this.activeRecording?.captureFrame) return;
    const serverInterval = this.runtimeValues.get(REPLAY_INTERVAL_KEY);
    const localInterval =
      typeof replay === 'object' ? replay.intervalMs : undefined;
    const intervalMs = Math.min(
      2_147_483_647,
      Math.max(
        MIN_REPLAY_INTERVAL_MS,
        typeof serverInterval === 'number' && serverInterval > 0
          ? serverInterval
          : (localInterval ?? DEFAULT_REPLAY_INTERVAL_MS),
      ),
    );
    if (this.replayTimer?.intervalMs === intervalMs) return;
    const needsInitial = !this.replayTimer || this.replayTimer.initialPending;
    this.clearReplayTimer();
    this.replayTimer = {
      handle: setInterval(() => this.scheduleReplayFrame(false), intervalMs),
      intervalMs,
      initialPending: needsInitial,
    };
    if (needsInitial) this.scheduleReplayFrame(true);
  }

  private scheduleReplayFrame(initial: boolean): void {
    const timer = this.replayTimer;
    if (
      !timer ||
      timer.cancelFrame ||
      document.hidden ||
      performance.now() < this.replayBackoffUntil
    )
      return;
    const run = (availableMs: number) => {
      timer.cancelFrame = undefined;
      timer.initialPending = false;
      if (this.replayTimer !== timer || document.hidden || availableMs <= 0)
        return;
      // Expiry schedules a fresh initial frame. Rechecking that initial frame
      // could rotate forever when the idle delay exceeds the session timeout.
      if (!initial) this.session.rotateIfExpired();
      if (this.replayTimer !== timer) return;
      this.recordReplayFrame(Math.min(availableMs, REPLAY_FRAME_BUDGET_MS));
    };
    if (
      typeof window.requestIdleCallback === 'function' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      const handle = window.requestIdleCallback((deadline) =>
        run(deadline.timeRemaining()),
      );
      timer.cancelFrame = () => window.cancelIdleCallback(handle);
    } else if (initial) {
      const handle = setTimeout(() => run(REPLAY_FRAME_BUDGET_MS), 0);
      timer.cancelFrame = () => clearTimeout(handle);
    } else {
      run(REPLAY_FRAME_BUDGET_MS);
    }
  }

  private recordReplayFrame(budgetMs: number): void {
    try {
      const recording = this.activeRecording;
      if (!recording?.captureFrame) return;
      const start = performance.now();
      const frame = recording.captureFrame(budgetMs);
      if (this.activeRecording !== recording) return;
      const duration = performance.now() - start;
      // A browser layout read can outlast a cooperative slice. Back off on
      // expensive pages so the next interval does not repeat the same work.
      if (duration >= REPLAY_FRAME_BUDGET_MS * 2)
        this.replayBackoffUntil = performance.now() + 10_000;
      if (!frame?.length) return;
      recording.emit({
        timestamp: Date.now(),
        fields: {
          screen: base64Encode(frame),
          _duration_ms: String(Math.round(duration)),
        },
      });
    } catch (error) {
      this.options.onDiagnostic?.(
        'session_replay_capture_failed',
        String(error),
      );
    }
  }

  private stopReplay(): void {
    this.clearReplayTimer();
    const recording = this.activeRecording;
    this.activeRecording = undefined;
    try {
      recording?.stop();
    } catch (error) {
      this.options.onDiagnostic?.(
        'session_replay_capture_failed',
        String(error),
      );
    }
  }

  private clearReplayTimer(): void {
    if (this.replayTimer) {
      clearInterval(this.replayTimer.handle);
      this.replayTimer.cancelFrame?.();
    }
    this.replayTimer = undefined;
  }

  private syncNetworkAvailability(): void {
    if (this.closed) return;
    const offline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    if (offline !== this.networkOffline) {
      this.networkOffline = offline;
      if (offline) this.stopConnection();
      else this.resumeConnection();
    }
    // Firefox can update navigator.onLine without dispatching online/offline.
    if (offline && !this.networkPollTimer)
      this.networkPollTimer = setTimeout(() => {
        this.networkPollTimer = undefined;
        this.syncNetworkAvailability();
      }, 1_000);
    if (!offline && this.networkPollTimer) {
      clearTimeout(this.networkPollTimer);
      this.networkPollTimer = undefined;
    }
  }
  private resumeConnection(): void {
    if (
      this.closed ||
      this.sleeping ||
      this.pageSuspended ||
      this.networkOffline
    )
      return;
    this.transport?.resume();
    this.uploader?.start();
  }

  shutdown(): Promise<void> {
    if (!this.shutdownWork) {
      this.stopReplay();
      this.replayRecorder = undefined;
      this.closed = true;
      this.shutdownWork = Promise.resolve().then(() => this.finishShutdown());
    }
    return this.shutdownWork;
  }

  private async finishShutdown(): Promise<void> {
    this.workflowDebugger.stop();
    window.removeEventListener('error', this.onWindowError);
    window.removeEventListener('unhandledrejection', this.onUnhandledRejection);
    if (this.networkPollTimer) clearTimeout(this.networkPollTimer);
    this.networkPollTimer = undefined;
    this.transport?.close();
    this.uploader?.stop();
    for (const name of ['pointerdown', 'keydown', 'touchstart'] as const)
      window.removeEventListener(name, this.activityListener);
    for (const name of ['popstate', 'hashchange'] as const)
      window.removeEventListener(name, this.activityListener);
    this.navigationTarget?.removeEventListener(
      'navigate',
      this.activityListener,
    );
    document.removeEventListener('visibilitychange', this.visibilityListener);
    window.removeEventListener('pagehide', this.pagehideListener);
    window.removeEventListener('pageshow', this.pageshowListener);
    window.removeEventListener('offline', this.offlineListener);
    window.removeEventListener('online', this.onlineListener);
    this.session.close();
    this.commands.close();
    this.directCommands?.close();
    const drain = async () => {
      await this.configurationUpdates;
      await this.pending;
      await Promise.all(this.issueWrites);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        drain(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.drainAbandoned = true;
            this.options.onDiagnostic?.('shutdown_drain_timeout');
            resolve();
          }, SHUTDOWN_DRAIN_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      this.regex.close();
      this.store.close();
      if (this.issueReportStore !== this.store) this.issueReportStore.close();
      instances.delete(this.key);
      if (connectionWindow()[connectionSlot] === this.ownerToken)
        delete connectionWindow()[connectionSlot];
    }
  }
}
