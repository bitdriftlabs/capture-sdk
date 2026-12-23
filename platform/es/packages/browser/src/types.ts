// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Defines the browser SDK's public option, log, field, and status types, along
 * with the records and contracts that storage and upload use internally.
 * Provides helpers for resolving fields and validating shared SDK limits.
 */

import { LogMatcher_BaseLogMatcher_LogLevelMatch_LogLevel as ProtocolLogLevel } from './generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import type { WorkflowSnapshot } from './workflow.js';

export type LogLevel =
  | 'trace'
  | 'debug'
  | 'info'
  | 'warning'
  | 'error'
  | 'critical';

export const LOG_LEVEL_VALUES: Readonly<Record<LogLevel, ProtocolLogLevel>> = {
  trace: ProtocolLogLevel.TRACE,
  debug: ProtocolLogLevel.DEBUG,
  info: ProtocolLogLevel.INFO,
  warning: ProtocolLogLevel.WARN,
  error: ProtocolLogLevel.ERROR,
  critical: ProtocolLogLevel.CRITICAL,
};

export type FieldValue =
  | string
  | number
  | boolean
  | null
  | FieldValue[]
  | { [key: string]: FieldValue };
export type Fields = Record<string, FieldValue>;

export interface BrowserLog {
  id: string;
  timestampMs: number;
  /** Monotonic document timestamp used to order events sharing a wall-clock millisecond. */
  order?: number;
  sessionId: string;
  tabId: string;
  parentSessionId?: string;
  previousSessionId?: string;
  level: LogLevel;
  /** Canonical logging LogType; application logs default to NORMAL. */
  logType?: number;
  message: string;
  fields: Fields;
  /** Used for matching, never included in uploaded log fields. */
  matchingFields?: Fields;
  /** Matching-only generated-log identity; excluded from encoded telemetry. */
  generatedLogId?: string;
  bytes: number;
  /** Logical memberships fixed when the event is committed. */
  bufferIds?: string[];
  /** Prevents a recovered log from being transformed again after a page reload. */
  filtersApplied?: boolean;
}

/** Captured fields take priority over matching-only generated-log metadata. */
export function matchableField(
  log: BrowserLog,
  key: string,
): FieldValue | undefined {
  if (Object.prototype.hasOwnProperty.call(log.fields, key))
    return log.fields[key];
  if (
    log.matchingFields &&
    Object.prototype.hasOwnProperty.call(log.matchingFields, key)
  )
    return log.matchingFields[key];
  return key === '_generate_log_id' ? log.generatedLogId : undefined;
}

export interface BrowserSessionConfiguration {
  /** Seeds a fresh tab session. Supply a distinct ID for each tab. */
  initialSessionId?: string;
  /** Defaults to 30 minutes. Set to null to disable inactivity rotation. */
  inactivityTimeoutMs?: number | null;
  onSessionChanged?: (current: string, previous?: string) => void;
}

export interface BrowserOptions {
  appId: string;
  /** Application version used for backend targeting and metric attribution. */
  appVersion?: string;
  /** Build identifier and optional page-wide exception collection for Issues. */
  issueReporting?: {
    buildId?: string;
    captureUnhandledErrors?: boolean;
  };
  /** Enable a registered replay recorder. intervalMs controls SDK-scheduled frames. */
  sessionReplay?: boolean | 'custom' | { intervalMs?: number };
  /** HTTP or HTTPS API URL. The SDK connects to its standard MUX route by default. */
  endpoint: string;
  /** Override the device-code URL, for example with a same-origin proxy. */
  deviceCodeUrl?: string;
  /** Timeline origin for session URLs when the API endpoint does not use an api.* host. */
  timelineUrl?: string;
  apiKey: string;
  /** Override the MUX WebSocket URL. Set to null to keep logs local. */
  webSocketUrl?: string | null;
  /** Advertise config version 49 for direct command testing on upstream MUX. Use with browser-compatible workflows. */
  experimentalDirectCommands?: boolean;
  /** Same-origin URL of the SDK regex worker for pages with restrictive CSP. */
  regexWorkerUrl?: string;
  sessionConfiguration?: BrowserSessionConfiguration;
  /** Legacy shorthand for sessionConfiguration.inactivityTimeoutMs. */
  inactivityTimeoutMs?: number;
  maxStoredBytes?: number;
  /** Maximum encoded bytes for one application log; defaults to 64 KiB. */
  maxLogBytes?: number;
  /** Maximum top-level fields after provider/persistent/log merging; defaults to 128. */
  maxFieldsPerLog?: number;
  /** Maximum application logs waiting for processing; defaults to 1,000. */
  maxStagedLogs?: number;
  /** Maximum encoded application-log payload bytes waiting for processing; defaults to 1 MiB. */
  maxStagedBytes?: number;
  /** Maximum state/feature-flag changes waiting for processing; defaults to 128. */
  maxStagedStateChanges?: number;
  /** Maximum encoded state/feature-flag payload bytes waiting for processing; defaults to 64 KiB. */
  maxStagedStateBytes?: number;
  retentionMs?: number;
  maxMemoryLogs?: number;
  maxPendingMetrics?: number;
  maxPendingSankeys?: number;
  maxPendingGeneratedLogs?: number;
  /** Legacy shorthand for sessionConfiguration.onSessionChanged. */
  onSessionChanged?: (current: string, previous?: string) => void;
  onDiagnostic?: (code: string, detail?: string) => void;
  onMetric?: (name: string, value: number) => void;
}

export interface BrowserStatus {
  sdkVersion: string;
  connection:
    | 'disabled'
    | 'connecting'
    | 'connected'
    | 'disconnected'
    | 'suspended'
    | 'sleeping'
    | 'closed';
  persistence: 'indexeddb' | 'memory';
  sleeping: boolean;
  /** Document-local counts by diagnostic code, including dropped-event reports. */
  diagnosticCounts: Record<string, number>;
}

export interface CaptureBatch {
  id: string;
  triggerSessionId: string;
  createdAtMs: number;
  eventIds: string[];
  intent?:
    | { type: 'workflow'; actionIds: string[]; bufferId: string }
    | { type: 'explicit'; id: string; bufferId: string };
  status: 'pending' | 'claimed';
  claimedBy?: string;
  leaseUntilMs?: number;
}

export interface MetricOutput {
  id: string;
  sourceLogId: string;
  workflowId: string;
  sessionId: string;
  timestampMs: number;
  name: string;
  value: number;
  kind?: 'counter' | 'histogram';
  tags?: Record<string, string>;
  status: 'pending' | 'claimed';
  claimedBy?: string;
  leaseUntilMs?: number;
  uploadBatchId?: string;
}

export interface SankeyOutput {
  id: string;
  sourceLogId: string;
  sessionId: string;
  timestampMs: number;
  diagramId: string;
  pathId: string;
  nodes: string[];
  isTrimmed: boolean;
  status: 'pending' | 'claimed';
  claimedBy?: string;
  leaseUntilMs?: number;
}

export interface GeneratedLogOutput {
  id: string;
  sourceLogId: string;
  tabId: string;
  sessionId: string;
  parentSessionId?: string;
  previousSessionId?: string;
  timestampMs: number;
  level: LogLevel;
  logType?: number;
  message: string;
  actionId?: string;
  fields: Fields;
  depth: number;
  remainingEvents?: number;
  remainingBytes?: number;
}

export interface PendingWorkflowCommand {
  token: string;
  sourceLogId: string;
  tabId: string;
  sessionId: string;
  parentSessionId?: string;
  previousSessionId?: string;
  startedAtMs: number;
  details: string;
}

export interface WorkflowCommitLoss {
  evictedMetrics: number;
  evictedSankeys: number;
  evictedGeneratedLogs: number;
  evictedCommands: number;
}

export interface IssueReportOutput {
  id: string;
  contents: Uint8Array;
  metadata: Record<string, string>;
  sessionId: string;
  timestampMs: number;
  leaseUntilMs?: number;
}

export type UploadQueue =
  | 'captures'
  | 'metricOutputs'
  | 'sankeyOutputs'
  | 'issueReports';

export interface UploadLease {
  id: string;
  leaseUntilMs?: number;
  claimedBy?: string;
}

export interface LogStore {
  append(log: BrowserLog, storedAtMs?: number): Promise<void>;
  discardLog(id: string): Promise<void>;
  commitWorkflowEvent(
    log: BrowserLog,
    checkpointKey: string,
    checkpoint: WorkflowSnapshot,
    captureCount: number,
    metrics?: MetricOutput[],
    generatedLogs?: GeneratedLogOutput[],
    consumedGeneratedLogId?: string,
    streamCurrentLog?: boolean,
    captureBufferIds?: string[][],
    captureIntents?: CaptureBatch['intent'][],
    persistLog?: boolean,
    sankeys?: SankeyOutput[],
    pendingCommands?: PendingWorkflowCommand[],
    consumedCommandToken?: string,
    captureQueuedAtMs?: number,
  ): Promise<WorkflowCommitLoss>;
  loadPendingWorkflowCommands(tabId: string): Promise<PendingWorkflowCommand[]>;
  loadGeneratedLogs(tabId: string): Promise<GeneratedLogOutput[]>;
  discardGeneratedLog(id: string): Promise<void>;
  loadUnprocessedLogs(tabId: string): Promise<BrowserLog[]>;
  loadWorkflowCheckpoint(key: string): Promise<WorkflowSnapshot | undefined>;
  saveWorkflowCheckpoint(
    key: string,
    snapshot: WorkflowSnapshot,
  ): Promise<void>;
  loadTabState(tabId: string): Promise<Array<[string, string]> | undefined>;
  saveTabState(tabId: string, state: Array<[string, string]>): Promise<void>;
  saveWorkflowConfiguration(
    bytes: Uint8Array,
    bufferBytes?: Uint8Array,
    filterBytes?: Uint8Array,
  ): Promise<void>;
  loadWorkflowConfiguration(): Promise<Uint8Array | undefined>;
  saveWorkflowVersionNonce(nonce: string): Promise<void>;
  loadWorkflowVersionNonce(): Promise<string | undefined>;
  loadBufferConfiguration(): Promise<Uint8Array | undefined>;
  loadFilterConfiguration(): Promise<Uint8Array | undefined>;
  saveRuntimeUpdate(bytes: Uint8Array): Promise<void>;
  loadRuntimeUpdate(): Promise<Uint8Array | undefined>;
  capture(
    triggerSessionId: string,
    nowMs: number,
    intent?: CaptureBatch['intent'],
    selectedBufferIds?: readonly string[],
    checkpointKey?: string,
    checkpoint?: WorkflowSnapshot,
  ): Promise<CaptureBatch>;
  readBatch(batch: CaptureBatch): Promise<BrowserLog[]>;
  claim(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<CaptureBatch | undefined>;
  acknowledge(batchId: string): Promise<void>;
  discardClaimedCapture(claim: UploadLease): Promise<boolean>;
  releaseUnsent(
    queue: UploadQueue,
    claims: readonly UploadLease[],
  ): Promise<void>;
  hasPendingMetrics(): Promise<boolean>;
  claimMetric(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<MetricOutput | undefined>;
  claimMetricBatch(
    owner: string,
    nowMs: number,
    leaseMs: number,
    limit: number,
  ): Promise<MetricOutput[]>;
  acknowledgeMetric(id: string): Promise<void>;
  discardClaimedMetrics(claims: readonly UploadLease[]): Promise<void>;
  acknowledgeMetricBatch(ids: readonly string[]): Promise<void>;
  claimSankey(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<SankeyOutput | undefined>;
  acknowledgeSankey(id: string): Promise<void>;
  enqueueIssueReport(report: IssueReportOutput): Promise<boolean>;
  claimIssueReport(
    nowMs: number,
    leaseMs: number,
  ): Promise<IssueReportOutput | undefined>;
  acknowledgeIssueReport(id: string): Promise<void>;
  close(): void;
}
