// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Stores retained events, accepted configuration, workflow progress, and
 * pending uploads in IndexedDB, with bounded memory storage as a fallback.
 * Implements retention, transactional capture selection, checkpoints, and
 * leases for work that another tab can recover.
 */

import type {
  BrowserLog,
  CaptureBatch,
  GeneratedLogOutput,
  IssueReportOutput,
  LogStore,
  MetricOutput,
  PendingWorkflowCommand,
  SankeyOutput,
  WorkflowCommitLoss,
  UploadLease,
  UploadQueue,
} from './types.js';
import type { WorkflowSnapshot } from './workflow.js';
import { fromBinary } from '@bufbuild/protobuf';
import { BufferConfigListSchema } from './generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import { isStateKey } from './server-state.js';
import { LogType } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        transaction.error ??
          new DOMException('IndexedDB transaction aborted', 'AbortError'),
      );
  });
}

function openDatabase(
  name: string,
  version: number,
  upgrade: (database: IDBDatabase, transaction: IDBTransaction) => void,
): Promise<IDBDatabase> {
  const request = indexedDB.open(name, version);
  request.onupgradeneeded = () => upgrade(request.result, request.transaction!);
  return new Promise((resolve, reject) => {
    let blocked = false;
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) database.close();
      else {
        database.onversionchange = () => database.close();
        resolve(database);
      }
    };
    request.onerror = () =>
      reject(request.error ?? new Error('browser IndexedDB open failed'));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('browser IndexedDB upgrade blocked'));
    };
  });
}

/** Installs one ID per app and endpoint even when two tabs start together. */
export async function resolveInstallationId(
  namespaces: readonly [string, ...string[]],
  onDiagnostic?: (code: string) => void,
): Promise<string> {
  const keys = namespaces.map(
    (namespace) => `bitdrift-installation-${namespace}`,
  );
  const key = keys[0];
  let legacyId: string | undefined;
  try {
    for (const storageKey of keys) {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        legacyId = stored;
        break;
      }
    }
  } catch {
    // Browsers may allow IndexedDB even when localStorage is denied.
  }
  let id = legacyId ?? crypto.randomUUID();
  let storedInDatabase = false;
  try {
    const database = await openDatabase('bitdrift-installations', 1, (db) =>
      db.createObjectStore('ids'),
    );
    try {
      const transaction = database.transaction('ids', 'readwrite');
      const ids = transaction.objectStore('ids');
      const request = ids.get(key);
      request.onsuccess = () => {
        const existing = request.result;
        if (typeof existing === 'string' && existing) id = existing;
        else ids.put(id, key);
      };
      await transactionDone(transaction);
      storedInDatabase = true;
    } finally {
      database.close();
    }
  } catch {
    // Keep the localStorage fallback usable when IndexedDB is unavailable.
  }
  try {
    if (localStorage.getItem(key) !== id) localStorage.setItem(key, id);
  } catch {
    if (!storedInDatabase && !legacyId)
      onDiagnostic?.('installation_id_not_persisted');
  }
  return id;
}

function sortCommittedLogs(logs: BrowserLog[]): BrowserLog[] {
  return logs.sort(
    (left, right) =>
      (left.order ?? left.timestampMs * 1000) -
        (right.order ?? right.timestampMs * 1000) ||
      left.id.localeCompare(right.id),
  );
}

function captureBufferLimits(configuration?: Uint8Array): Map<string, number> {
  const limits = new Map<string, number>();
  if (configuration)
    for (const buffer of fromBinary(BufferConfigListSchema, configuration)
      .bufferConfig)
      if (buffer.bufferSizes)
        limits.set(buffer.id, buffer.bufferSizes.nonVolatileBufferSizeBytes);
  return limits;
}

function manifestIdBytes(id: string): number {
  return 16 + id.length * 2;
}

function capturedEventIds(
  ordered: BrowserLog[],
  limits: Map<string, number>,
  selectedBufferIds?: readonly string[],
  maxBytes = Infinity,
): string[] | undefined {
  ordered = coherentReplayHistory(ordered);
  let bytes = 0;
  if (selectedBufferIds === undefined) {
    const ids: string[] = [];
    for (const log of ordered) {
      bytes += manifestIdBytes(log.id);
      if (bytes > maxBytes) return;
      ids.push(log.id);
    }
    return ids;
  }
  const selected = new Set<string>();
  for (const bufferId of selectedBufferIds) {
    const limit = limits.get(bufferId);
    let bufferBytes = 0;
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      const log = ordered[index];
      if (!log.bufferIds?.includes(bufferId)) continue;
      if (limit !== undefined && bufferBytes + log.bytes > limit) break;
      bufferBytes += log.bytes;
      if (selected.has(log.id)) continue;
      bytes += manifestIdBytes(log.id);
      if (bytes > maxBytes) return;
      selected.add(log.id);
    }
  }
  return coherentReplayHistory(
    ordered.filter((log) => selected.has(log.id)),
  ).map((log) => log.id);
}

function selectCaptureHistory(
  logs: BrowserLog[],
  cutoff: number,
): BrowserLog[] {
  return sortCommittedLogs(logs.filter((log) => log.timestampMs >= cutoff));
}

function workflowManifests(
  log: BrowserLog,
  history: BrowserLog[],
  limits: Map<string, number>,
  createdAtMs: number,
  captureCount: number,
  selected?: string[][],
  intents?: CaptureBatch['intent'][],
): CaptureBatch[] {
  const batches: CaptureBatch[] = [];
  const selections = new Map<
    string,
    { eventIds: string[]; bytes: number } | { rejectedAtBytes: number }
  >();
  let remainingBytes = MAX_CAPTURE_MANIFEST_BYTES;
  for (
    let index = 0;
    index < Math.min(captureCount, MAX_CAPTURE_MANIFESTS);
    index++
  ) {
    const batch: CaptureBatch = {
      id: crypto.randomUUID(),
      triggerSessionId: log.sessionId,
      createdAtMs,
      eventIds: [],
      intent: intents?.[index],
      status: 'pending',
    };
    const overhead = manifestBytes(batch);
    if (overhead > remainingBytes) continue;
    const bufferIds = selected?.[index];
    const key = JSON.stringify(bufferIds ?? null);
    const availableBytes = remainingBytes - overhead;
    let selection = selections.get(key);
    if (
      selection === undefined ||
      ('rejectedAtBytes' in selection &&
        availableBytes > selection.rejectedAtBytes)
    ) {
      const eventIds = capturedEventIds(
        history,
        limits,
        bufferIds,
        availableBytes,
      );
      selection = eventIds
        ? {
            eventIds,
            bytes: eventIds.reduce((sum, id) => sum + manifestIdBytes(id), 0),
          }
        : { rejectedAtBytes: availableBytes };
      selections.set(key, selection);
    }
    if ('rejectedAtBytes' in selection || selection.bytes > availableBytes)
      continue;
    batch.eventIds = selection.eventIds.slice();
    remainingBytes -= overhead + selection.bytes;
    batches.push(batch);
  }
  return batches;
}

function boundedTabState(value: unknown): Array<[string, string]> {
  if (
    !Array.isArray(value) ||
    value.length > 256 ||
    value.some(
      (entry) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        !isStateKey(entry[0]) ||
        entry[0].length > 512 ||
        typeof entry[1] !== 'string' ||
        entry[1].length > 16_384,
    ) ||
    new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024
  )
    throw new Error('invalid or oversized browser tab state');
  return value.map(([key, state]) => [key, state]);
}

const MAX_CAPTURE_MANIFESTS = 64;
const MAX_CAPTURE_MANIFEST_BYTES = 4 * 1024 * 1024;
const CAPTURE_MANIFEST_RETENTION_MS = 24 * 60 * 60_000;

function manifestBytes(batch: CaptureBatch): number {
  const intent = batch.intent;
  return (
    512 +
    2 *
      (batch.id.length +
        batch.triggerSessionId.length +
        (intent?.bufferId.length ?? 0) +
        (intent?.type === 'explicit' ? intent.id.length : 0)) +
    batch.eventIds.reduce((sum, id) => sum + manifestIdBytes(id), 0) +
    (intent?.type === 'workflow'
      ? intent.actionIds.reduce((sum, id) => sum + manifestIdBytes(id), 0)
      : 0)
  );
}

function visitCursor<T>(
  request: IDBRequest<IDBCursorWithValue | null>,
  visit: (value: T, cursor: IDBCursorWithValue) => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      try {
        if (cursor && visit(cursor.value as T, cursor)) cursor.continue();
        else resolve();
      } catch (error) {
        reject(error);
      }
    };
  });
}

const MAX_RETAINED_TAB_STATES = 128;
const MAX_RETAINED_WORKFLOW_CHECKPOINTS = 128;
const MAX_PENDING_WORKFLOW_COMMANDS = 1000;
const MAX_PENDING_ISSUE_REPORTS = 32;
const ISSUE_REPORT_RETENTION_MS = 24 * 60 * 60_000;
const METRIC_BATCH_TARGET_BYTES = 128 * 1024;

function claimMetricBatch(
  metrics: MetricOutput[],
  owner: string,
  nowMs: number,
  leaseMs: number,
  limit: number,
): MetricOutput[] {
  const first = metrics.find(
    (item) => item.status === 'pending' || (item.leaseUntilMs ?? 0) <= nowMs,
  );
  if (!first) return [];
  let batch = [first];
  if (first.uploadBatchId) {
    // A retry keeps the original membership and upload UUID after a lost ACK.
    batch = metrics.filter(
      (item) => item.uploadBatchId === first.uploadBatchId,
    );
  } else if (first.status === 'pending' && limit > 1) {
    batch = [];
    let estimatedBytes = 0;
    for (const metric of metrics) {
      if (metric.status !== 'pending') continue;
      const bytes =
        (metric.name.length + JSON.stringify(metric.tags ?? {}).length) * 4 +
        128;
      if (batch.length && estimatedBytes + bytes > METRIC_BATCH_TARGET_BYTES)
        break;
      batch.push(metric);
      estimatedBytes += bytes;
      if (batch.length === limit) break;
    }
  }
  const uploadBatchId =
    first.uploadBatchId ?? (batch.length > 1 ? crypto.randomUUID() : undefined);
  for (const metric of batch) {
    metric.status = 'claimed';
    metric.claimedBy = owner;
    metric.leaseUntilMs = nowMs + leaseMs;
    if (uploadBatchId) metric.uploadBatchId = uploadBatchId;
  }
  return batch;
}

// During size-based eviction, keep recent replay data within a bounded share
// of the existing store. Replay uses the same age limit as all other logs.
const WEB_REPLAY_RETENTION_SHARE = 0.25;

function isSingleRecordWebReplay(log: BrowserLog): boolean {
  return (
    log.logType === LogType.REPLAY &&
    typeof log.fields.rrweb_recording_id === 'string' &&
    typeof log.fields.rrweb === 'string' &&
    log.fields.rrweb_part === '0' &&
    log.fields.rrweb_parts === '1'
  );
}

function replayChains(logs: BrowserLog[]) {
  const managed = new Set<string>();
  const groups = new Map<
    string,
    { baseline: number; batches: Map<number, BrowserLog[]> }
  >();
  for (const log of logs) {
    const {
      rrweb_recording_id: recording,
      rrweb_baseline: anchor,
      rrweb_sequence: sequence,
    } = log.fields;
    if (
      log.logType !== LogType.REPLAY ||
      typeof recording !== 'string' ||
      typeof anchor !== 'string'
    )
      continue;
    managed.add(log.id);
    const baseline = Number(anchor);
    const index = Number(sequence);
    if (
      !Number.isSafeInteger(baseline) ||
      baseline < 0 ||
      !Number.isSafeInteger(index) ||
      index < baseline
    )
      continue;
    const key = JSON.stringify([log.sessionId, recording, baseline]);
    let group = groups.get(key);
    if (!group) {
      group = { baseline, batches: new Map() };
      groups.set(key, group);
    }
    let batch = group.batches.get(index);
    if (!batch) {
      batch = [];
      group.batches.set(index, batch);
    }
    batch.push(log);
  }
  const chains: BrowserLog[][][] = [];
  for (const { baseline, batches } of groups.values()) {
    const chain: BrowserLog[][] = [];
    for (let index = baseline; batches.has(index); index++) {
      const batch = batches.get(index)!;
      const parts = String(batch.length);
      const seen = new Set<number>();
      for (const log of batch) {
        const part = Number(log.fields.rrweb_part);
        if (
          typeof log.fields.rrweb !== 'string' ||
          log.fields.rrweb_parts !== parts ||
          !Number.isSafeInteger(part) ||
          part < 0 ||
          part >= batch.length
        )
          break;
        seen.add(part);
      }
      if (seen.size !== batch.length) break;
      chain.push(batch);
    }
    if (chain.length) chains.push(chain);
  }
  return { managed, chains };
}

function coherentReplayHistory(logs: BrowserLog[]): BrowserLog[] {
  const { managed, chains } = replayChains(logs);
  if (!managed.size) return logs;
  const playable = new Set(chains.flat(2).map(({ id }) => id));
  return logs.filter(({ id }) => !managed.has(id) || playable.has(id));
}

function preferredReplayLogs(
  logs: BrowserLog[],
  protectedIds: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  bytes: number,
  count = Infinity,
): Set<string> {
  const { managed, chains } = replayChains(logs);
  for (const log of logs) {
    if (
      !managed.has(log.id) &&
      isSingleRecordWebReplay(log) &&
      !protectedIds.has(log.id)
    )
      chains.push([[log]]);
  }
  chains.sort((a, b) => b.at(-1)![0].timestampMs - a.at(-1)![0].timestampMs);
  const preferred = new Set<string>();
  for (const chain of chains) {
    for (const batch of chain) {
      const unprotected = batch.filter(({ id }) => !protectedIds.has(id));
      const batchBytes = unprotected.reduce((sum, log) => sum + log.bytes, 0);
      if (batchBytes > bytes || unprotected.length > count) break;
      bytes -= batchBytes;
      count -= unprotected.length;
      for (const { id } of unprotected) preferred.add(id);
    }
  }
  return preferred;
}

function matchesLease(
  row:
    | CaptureBatch
    | MetricOutput
    | SankeyOutput
    | IssueReportOutput
    | undefined,
  claim: UploadLease,
): row is CaptureBatch | MetricOutput | SankeyOutput | IssueReportOutput {
  return (
    row !== undefined &&
    claim.leaseUntilMs !== undefined &&
    row.leaseUntilMs === claim.leaseUntilMs &&
    ('claimedBy' in row ? row.claimedBy : undefined) === claim.claimedBy
  );
}

function clearLease(
  row:
    | CaptureBatch
    | MetricOutput
    | SankeyOutput
    | IssueReportOutput
    | undefined,
  claim: UploadLease,
): boolean {
  if (!matchesLease(row, claim)) return false;
  if ('status' in row) row.status = 'pending';
  if ('claimedBy' in row) delete row.claimedBy;
  delete row.leaseUntilMs;
  return true;
}

export class MemoryLogStore implements LogStore {
  private readonly logs = new Map<string, BrowserLog>();
  private logBytes = 0;
  private readonly batches = new Map<string, CaptureBatch>();
  private readonly checkpoints = new Map<string, WorkflowSnapshot>();
  private readonly tabStates = new Map<string, Array<[string, string]>>();
  private readonly metrics = new Map<string, MetricOutput>();
  private readonly sankeys = new Map<string, SankeyOutput>();
  private readonly issues = new Map<string, IssueReportOutput>();
  private readonly generated = new Map<string, GeneratedLogOutput>();
  private readonly commands = new Map<string, PendingWorkflowCommand>();
  private readonly processed = new Set<string>();
  private configuration?: Uint8Array;
  private configurationVersionNonce?: string;
  private bufferConfiguration?: Uint8Array;
  private filterConfiguration?: Uint8Array;
  private runtime?: Uint8Array;

  constructor(
    private readonly maxLogs: number,
    private readonly retentionMs: number,
    private readonly maxPendingMetrics = 1000,
    private readonly maxPendingGeneratedLogs = 1000,
    private readonly maxPendingSankeys = 10,
    private readonly maxBytes = 2 * 1024 * 1024,
  ) {}

  async append(log: BrowserLog, storedAtMs = log.timestampMs): Promise<void> {
    this.logBytes += log.bytes - (this.logs.get(log.id)?.bytes ?? 0);
    this.logs.set(log.id, log);
    this.prune(storedAtMs);
  }

  async discardLog(id: string): Promise<void> {
    this.evict(id);
  }

  private prune(nowMs: number): void {
    for (const [id, batch] of this.batches)
      if (batch.createdAtMs < nowMs - CAPTURE_MANIFEST_RETENTION_MS)
        this.batches.delete(id);
    let protectedIds = new Set(
      [...this.batches.values()].flatMap((batch) => batch.eventIds),
    );
    for (const [id, candidate] of this.logs) {
      if (
        candidate.timestampMs < nowMs - this.retentionMs &&
        !protectedIds.has(id)
      )
        this.evict(id);
    }
    const overLimit = () =>
      this.logs.size > this.maxLogs || this.logBytes > this.maxBytes;
    if (!overLimit()) return;
    const preferredReplayIds = preferredReplayLogs(
      [...this.logs.values()],
      protectedIds,
      this.maxBytes * WEB_REPLAY_RETENTION_SHARE,
      Math.floor(this.maxLogs * WEB_REPLAY_RETENTION_SHARE),
    );
    while (overLimit()) {
      for (const id of this.logs.keys()) {
        if (protectedIds.has(id) || preferredReplayIds.has(id)) continue;
        this.evict(id);
        if (!overLimit()) return;
      }
      // Release the replay preference before evicting any pending capture.
      if (preferredReplayIds.size) {
        preferredReplayIds.clear();
        continue;
      }
      const oldestBatch = this.batches.keys().next().value;
      if (oldestBatch === undefined) break;
      this.batches.delete(oldestBatch);
      protectedIds = new Set(
        [...this.batches.values()].flatMap((batch) => batch.eventIds),
      );
    }
  }

  async commitWorkflowEvent(
    log: BrowserLog,
    checkpointKey: string,
    checkpoint: WorkflowSnapshot,
    captureCount: number,
    metrics: MetricOutput[] = [],
    generatedLogs: GeneratedLogOutput[] = [],
    consumedGeneratedLogId?: string,
    streamCurrentLog = false,
    captureBufferIds?: string[][],
    captureIntents?: CaptureBatch['intent'][],
    persistLog = true,
    sankeys: SankeyOutput[] = [],
    pendingCommands: PendingWorkflowCommand[] = [],
    consumedCommandToken?: string,
    captureQueuedAtMs = log.timestampMs,
  ): Promise<WorkflowCommitLoss> {
    const copy = structuredClone(checkpoint);
    const generatedCopies = structuredClone(generatedLogs);
    if (persistLog) await this.append(log, captureQueuedAtMs);
    if (captureCount > 0) {
      const batches = workflowManifests(
        log,
        selectCaptureHistory(
          [...this.logs.values()],
          log.timestampMs - this.retentionMs,
        ),
        captureBufferLimits(this.bufferConfiguration),
        captureQueuedAtMs,
        captureCount,
        captureBufferIds,
        captureIntents,
      );
      for (const batch of batches) this.retainManifest(batch);
    }
    if (streamCurrentLog && captureCount === 0) {
      const id = crypto.randomUUID();
      this.retainManifest({
        id,
        triggerSessionId: log.sessionId,
        createdAtMs: captureQueuedAtMs,
        eventIds: [log.id],
        status: 'pending',
      });
    }
    this.checkpoints.set(checkpointKey, copy);
    if (persistLog) this.processed.add(log.id);
    for (const output of generatedCopies) this.generated.set(output.id, output);
    if (consumedGeneratedLogId) this.generated.delete(consumedGeneratedLogId);
    for (const command of pendingCommands)
      this.commands.set(command.token, structuredClone(command));
    if (consumedCommandToken) this.commands.delete(consumedCommandToken);
    let evictedCommands = 0;
    while (this.commands.size > MAX_PENDING_WORKFLOW_COMMANDS) {
      const oldest = this.commands.keys().next().value;
      if (oldest === undefined) break;
      this.commands.delete(oldest);
      evictedCommands += 1;
    }
    let evictedGeneratedLogs = 0;
    while (this.generated.size > this.maxPendingGeneratedLogs) {
      const oldest = this.generated.keys().next().value;
      if (oldest === undefined) break;
      this.generated.delete(oldest);
      evictedGeneratedLogs += 1;
    }
    for (const metric of metrics)
      if (!this.metrics.has(metric.id))
        this.metrics.set(metric.id, { ...metric });
    let dropped = 0;
    while (this.metrics.size > this.maxPendingMetrics) {
      const oldest = this.metrics.keys().next().value;
      if (oldest === undefined) break;
      this.metrics.delete(oldest);
      dropped += 1;
    }
    for (const sankey of sankeys)
      if (!this.sankeys.has(sankey.id))
        this.sankeys.set(sankey.id, structuredClone(sankey));
    let evictedSankeys = 0;
    while (this.sankeys.size > this.maxPendingSankeys) {
      const oldest = this.sankeys.keys().next().value;
      if (oldest === undefined) break;
      this.sankeys.delete(oldest);
      evictedSankeys += 1;
    }
    return {
      evictedMetrics: dropped,
      evictedSankeys,
      evictedGeneratedLogs,
      evictedCommands,
    };
  }

  async loadPendingWorkflowCommands(
    tabId: string,
  ): Promise<PendingWorkflowCommand[]> {
    return [...this.commands.values()]
      .filter((command) => command.tabId === tabId)
      .map((command) => structuredClone(command));
  }

  async loadGeneratedLogs(tabId: string): Promise<GeneratedLogOutput[]> {
    return [...this.generated.values()]
      .filter((output) => output.tabId === tabId)
      .map((output) => structuredClone(output));
  }

  async discardGeneratedLog(id: string): Promise<void> {
    this.generated.delete(id);
  }

  async loadUnprocessedLogs(tabId: string): Promise<BrowserLog[]> {
    return [...this.logs.values()]
      .filter((log) => log.tabId === tabId && !this.processed.has(log.id))
      .sort(
        (a, b) =>
          (a.order ?? a.timestampMs * 1000) -
            (b.order ?? b.timestampMs * 1000) || a.id.localeCompare(b.id),
      )
      .map((log) => structuredClone(log));
  }

  async loadWorkflowCheckpoint(
    key: string,
  ): Promise<WorkflowSnapshot | undefined> {
    const checkpoint = this.checkpoints.get(key);
    return checkpoint && structuredClone(checkpoint);
  }

  async saveWorkflowCheckpoint(
    key: string,
    snapshot: WorkflowSnapshot,
  ): Promise<void> {
    this.checkpoints.set(key, structuredClone(snapshot));
  }

  async loadTabState(
    tabId: string,
  ): Promise<Array<[string, string]> | undefined> {
    const state = this.tabStates.get(tabId);
    return state && boundedTabState(state);
  }

  async saveTabState(
    tabId: string,
    state: Array<[string, string]>,
  ): Promise<void> {
    this.tabStates.set(tabId, boundedTabState(state));
  }

  async saveWorkflowConfiguration(
    bytes: Uint8Array,
    bufferBytes?: Uint8Array,
    filterBytes?: Uint8Array,
  ): Promise<void> {
    this.configuration = bytes.slice();
    this.configurationVersionNonce = undefined;
    this.bufferConfiguration = bufferBytes?.slice();
    this.filterConfiguration = filterBytes?.slice();
  }

  async loadWorkflowConfiguration(): Promise<Uint8Array | undefined> {
    return this.configuration?.slice();
  }

  async saveWorkflowVersionNonce(nonce: string): Promise<void> {
    this.configurationVersionNonce = nonce;
  }

  async loadWorkflowVersionNonce(): Promise<string | undefined> {
    return this.configurationVersionNonce;
  }

  async loadBufferConfiguration(): Promise<Uint8Array | undefined> {
    return this.bufferConfiguration?.slice();
  }

  async loadFilterConfiguration(): Promise<Uint8Array | undefined> {
    return this.filterConfiguration?.slice();
  }

  async saveRuntimeUpdate(bytes: Uint8Array): Promise<void> {
    this.runtime = bytes.slice();
  }

  async loadRuntimeUpdate(): Promise<Uint8Array | undefined> {
    return this.runtime?.slice();
  }

  private evict(id: string): void {
    this.logBytes -= this.logs.get(id)?.bytes ?? 0;
    this.logs.delete(id);
    this.processed.delete(id);
  }

  private retainManifest(batch: CaptureBatch): void {
    this.batches.set(batch.id, batch);
    this.pruneManifests(batch.createdAtMs);
  }

  private pruneManifests(nowMs: number): void {
    let bytes = 0;
    let count = 0;
    for (const [id, batch] of [...this.batches].reverse()) {
      const size = manifestBytes(batch);
      if (
        batch.createdAtMs < nowMs - CAPTURE_MANIFEST_RETENTION_MS ||
        count >= MAX_CAPTURE_MANIFESTS ||
        bytes + size > MAX_CAPTURE_MANIFEST_BYTES
      ) {
        this.batches.delete(id);
      } else {
        count++;
        bytes += size;
      }
    }
  }

  async capture(
    triggerSessionId: string,
    nowMs: number,
    intent?: CaptureBatch['intent'],
    selectedBufferIds?: readonly string[],
    checkpointKey?: string,
    checkpoint?: WorkflowSnapshot,
  ): Promise<CaptureBatch> {
    this.prune(nowMs);
    const batch: CaptureBatch = {
      id: crypto.randomUUID(),
      triggerSessionId,
      createdAtMs: nowMs,
      eventIds: capturedEventIds(
        selectCaptureHistory([...this.logs.values()], nowMs - this.retentionMs),
        captureBufferLimits(this.bufferConfiguration),
        selectedBufferIds,
      )!,
      intent,
      status: 'pending',
    };
    this.retainManifest(batch);
    if (checkpointKey && checkpoint)
      this.checkpoints.set(checkpointKey, structuredClone(checkpoint));
    return batch;
  }

  async readBatch(batch: CaptureBatch): Promise<BrowserLog[]> {
    return batch.eventIds.flatMap((id) => {
      const log = this.logs.get(id);
      return log ? [log] : [];
    });
  }

  async claim(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<CaptureBatch | undefined> {
    this.pruneManifests(nowMs);
    for (const batch of this.batches.values()) {
      if (batch.status === 'pending' || (batch.leaseUntilMs ?? 0) <= nowMs) {
        batch.status = 'claimed';
        batch.claimedBy = owner;
        batch.leaseUntilMs = nowMs + leaseMs;
        return { ...batch };
      }
    }
    return undefined;
  }

  async releaseUnsent(
    queue: UploadQueue,
    claims: readonly UploadLease[],
  ): Promise<void> {
    const rows = {
      captures: this.batches,
      metricOutputs: this.metrics,
      sankeyOutputs: this.sankeys,
      issueReports: this.issues,
    }[queue];
    for (const claim of claims) clearLease(rows.get(claim.id), claim);
  }

  async discardClaimedCapture(claim: UploadLease): Promise<boolean> {
    return (
      matchesLease(this.batches.get(claim.id), claim) &&
      this.batches.delete(claim.id)
    );
  }

  async acknowledge(batchId: string): Promise<void> {
    this.batches.delete(batchId);
  }
  async hasPendingMetrics(): Promise<boolean> {
    return this.metrics.size > 0;
  }

  async claimMetric(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<MetricOutput | undefined> {
    for (const metric of this.metrics.values()) {
      if (metric.uploadBatchId) continue;
      if (metric.status === 'pending' || (metric.leaseUntilMs ?? 0) <= nowMs) {
        metric.status = 'claimed';
        metric.claimedBy = owner;
        metric.leaseUntilMs = nowMs + leaseMs;
        return { ...metric };
      }
    }
    return undefined;
  }
  async claimMetricBatch(
    owner: string,
    nowMs: number,
    leaseMs: number,
    limit: number,
  ): Promise<MetricOutput[]> {
    return claimMetricBatch(
      [...this.metrics.values()],
      owner,
      nowMs,
      leaseMs,
      limit,
    ).map((metric) => ({ ...metric }));
  }

  async acknowledgeMetric(id: string): Promise<void> {
    this.metrics.delete(id);
  }
  async discardClaimedMetrics(claims: readonly UploadLease[]): Promise<void> {
    for (const claim of claims) {
      if (matchesLease(this.metrics.get(claim.id), claim))
        this.metrics.delete(claim.id);
    }
  }
  async acknowledgeMetricBatch(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.metrics.delete(id);
  }
  async claimSankey(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<SankeyOutput | undefined> {
    for (const sankey of this.sankeys.values()) {
      if (sankey.status === 'pending' || (sankey.leaseUntilMs ?? 0) <= nowMs) {
        sankey.status = 'claimed';
        sankey.claimedBy = owner;
        sankey.leaseUntilMs = nowMs + leaseMs;
        return structuredClone(sankey);
      }
    }
    return undefined;
  }
  async acknowledgeSankey(id: string): Promise<void> {
    this.sankeys.delete(id);
  }
  async enqueueIssueReport(report: IssueReportOutput): Promise<boolean> {
    this.pruneIssueReports(report.timestampMs);
    if (this.issues.size >= MAX_PENDING_ISSUE_REPORTS) return false;
    this.issues.set(report.id, report);
    return true;
  }

  async claimIssueReport(
    nowMs: number,
    leaseMs: number,
  ): Promise<IssueReportOutput | undefined> {
    this.pruneIssueReports(nowMs);
    for (const report of this.issues.values()) {
      if ((report.leaseUntilMs ?? 0) > nowMs) continue;
      report.leaseUntilMs = nowMs + leaseMs;
      return { ...report };
    }
    return undefined;
  }

  async acknowledgeIssueReport(id: string): Promise<void> {
    this.issues.delete(id);
  }

  private pruneIssueReports(nowMs: number): void {
    for (const report of this.issues.values())
      if (nowMs - report.timestampMs >= ISSUE_REPORT_RETENTION_MS)
        this.issues.delete(report.id);
  }

  close(): void {
    /* Memory state is released with the SDK instance. */
  }
}

type RetainedLogTotal = { total: number; protectedRevision?: string };
type ManifestTotal = { total: number; revision?: string };

/** One same-origin database per app and endpoint. Capture selection and claims are transactions. */
export class IndexedDbLogStore implements LogStore {
  private nextAgePruneAt = 0;
  private nextManifestExpiryCheck = 0;
  private protectedLogIds?: {
    revision: string;
    ids: ReadonlyMap<string, number>;
  };
  private constructor(
    private readonly database: IDBDatabase,
    private readonly maxStoredBytes: number,
    private readonly retentionMs: number,
    private readonly maxPendingMetrics = 1000,
    private readonly maxPendingGeneratedLogs = 1000,
    private readonly maxPendingSankeys = 10,
  ) {}

  static async open(
    namespace: string,
    maxStoredBytes: number,
    retentionMs: number,
    maxPendingMetrics = 1000,
    maxPendingGeneratedLogs = 1000,
    maxPendingSankeys = 10,
  ): Promise<IndexedDbLogStore> {
    const database = await openDatabase(
      `bitdrift-browser-${namespace}`,
      10,
      (db, transaction) => {
        if (!db.objectStoreNames.contains('logs')) {
          const logs = db.createObjectStore('logs', { keyPath: 'id' });
          logs.createIndex('time', 'timestampMs');
        }
        const logs = transaction.objectStore('logs');
        if (!logs.indexNames.contains('replay'))
          logs.createIndex('replay', 'fields.rrweb_recording_id');
        if (!db.objectStoreNames.contains('captures'))
          db.createObjectStore('captures', { keyPath: 'id' });
        const captures = transaction.objectStore('captures');
        if (!captures.indexNames.contains('createdAt'))
          captures.createIndex('createdAt', 'createdAtMs');
        if (!db.objectStoreNames.contains('configuration'))
          db.createObjectStore('configuration', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('workflowState'))
          db.createObjectStore('workflowState', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('metricOutputs'))
          db.createObjectStore('metricOutputs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sankeyOutputs'))
          db.createObjectStore('sankeyOutputs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('generatedLogs'))
          db.createObjectStore('generatedLogs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('workflowCommands'))
          db.createObjectStore('workflowCommands', { keyPath: 'token' });
        if (!db.objectStoreNames.contains('workflowProcessed'))
          db.createObjectStore('workflowProcessed', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('issueReports'))
          db.createObjectStore('issueReports', { keyPath: 'id' });
      },
    );
    const store = new IndexedDbLogStore(
      database,
      maxStoredBytes,
      retentionMs,
      maxPendingMetrics,
      maxPendingGeneratedLogs,
      maxPendingSankeys,
    );
    try {
      const now = Date.now();
      const tx = database.transaction(
        ['captures', 'configuration'],
        'readwrite',
      );
      await store.manifestTotal(tx);
      await transactionDone(tx);
      await store.pruneWorkflowState(now);
      return store;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  private async pruneWorkflowState(nowMs: number): Promise<void> {
    const tx = this.database.transaction('workflowState', 'readwrite');
    const states = tx.objectStore('workflowState');
    const snapshots: Array<{
      key: string;
      kind: 'tab' | 'checkpoint';
      savedAtMs: number;
    }> = [];
    const cursor = states.openCursor();
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (row) {
        const key = String(row.key);
        const kind = key.startsWith('tab-state:')
          ? 'tab'
          : typeof row.value?.snapshot?.configurationSignature === 'string' &&
              Array.isArray(row.value?.snapshot?.runs)
            ? 'checkpoint'
            : undefined;
        if (!kind) {
          row.continue();
          return;
        }
        // Older preview rows had no timestamp. Stamp them on first open so
        // an SDK update does not discard a still-usable tab's state.
        const savedAtMs =
          typeof row.value.savedAtMs === 'number' &&
          Number.isFinite(row.value.savedAtMs)
            ? row.value.savedAtMs
            : nowMs;
        if (row.value.savedAtMs !== savedAtMs)
          states.put({ ...row.value, savedAtMs });
        snapshots.push({
          key,
          kind,
          savedAtMs,
        });
        row.continue();
        return;
      }
      for (const [kind, maximum] of [
        ['tab', MAX_RETAINED_TAB_STATES],
        ['checkpoint', MAX_RETAINED_WORKFLOW_CHECKPOINTS],
      ] as const) {
        const candidates = snapshots.filter(
          (snapshot) => snapshot.kind === kind,
        );
        const keep = new Set(
          candidates
            .filter(
              (snapshot) => snapshot.savedAtMs >= nowMs - this.retentionMs,
            )
            .sort((left, right) =>
              right.savedAtMs === left.savedAtMs
                ? right.key.localeCompare(left.key)
                : right.savedAtMs - left.savedAtMs,
            )
            .slice(0, maximum)
            .map((snapshot) => snapshot.key),
        );
        for (const snapshot of candidates)
          if (!keep.has(snapshot.key)) states.delete(snapshot.key);
      }
    };
    await transactionDone(tx);
  }

  async append(log: BrowserLog, storedAtMs = log.timestampMs): Promise<void> {
    const tx = this.database.transaction(
      ['logs', 'captures', 'workflowProcessed', 'configuration'],
      'readwrite',
    );
    const logs = tx.objectStore('logs');
    const previous = await requestResult(
      logs.get(log.id) as IDBRequest<BrowserLog | undefined>,
    );
    logs.put(log);
    await this.pruneIfNeeded(
      tx,
      storedAtMs,
      log.bytes - (previous?.bytes ?? 0),
      false,
      previous ? undefined : log.id,
    );
    await transactionDone(tx);
  }

  async discardLog(id: string): Promise<void> {
    const tx = this.database.transaction(
      ['logs', 'workflowProcessed', 'configuration'],
      'readwrite',
    );
    const logs = tx.objectStore('logs');
    const log = (await requestResult(logs.get(id))) as BrowserLog | undefined;
    if (log) {
      const metadata = tx.objectStore('configuration');
      const saved = (await requestResult(metadata.get('retainedLogBytes'))) as
        | { key: string; total: number }
        | undefined;
      logs.delete(id);
      tx.objectStore('workflowProcessed').delete(id);
      if (saved) metadata.put({ ...saved, total: saved.total - log.bytes });
    }
    await transactionDone(tx);
  }

  async commitWorkflowEvent(
    log: BrowserLog,
    checkpointKey: string,
    checkpoint: WorkflowSnapshot,
    captureCount: number,
    metrics: MetricOutput[] = [],
    generatedLogs: GeneratedLogOutput[] = [],
    consumedGeneratedLogId?: string,
    streamCurrentLog = false,
    captureBufferIds?: string[][],
    captureIntents?: CaptureBatch['intent'][],
    persistLog = true,
    sankeys: SankeyOutput[] = [],
    pendingCommands: PendingWorkflowCommand[] = [],
    consumedCommandToken?: string,
    captureQueuedAtMs = log.timestampMs,
  ): Promise<WorkflowCommitLoss> {
    const tx = this.database.transaction(
      [
        'logs',
        'captures',
        'workflowState',
        'metricOutputs',
        'sankeyOutputs',
        'generatedLogs',
        'workflowCommands',
        'workflowProcessed',
        'configuration',
      ],
      'readwrite',
      captureCount > 0 || streamCurrentLog
        ? { durability: 'strict' }
        : undefined,
    );
    try {
      const logs = tx.objectStore('logs');
      const previous = persistLog
        ? await requestResult(
            logs.get(log.id) as IDBRequest<BrowserLog | undefined>,
          )
        : undefined;
      if (persistLog) logs.put(log);
      let newCaptures: CaptureBatch[] = [];
      if (captureCount > 0) {
        const rows = await requestResult(
          logs.index('time').getAll() as IDBRequest<BrowserLog[]>,
        );
        const bufferConfiguration = await requestResult(
          tx.objectStore('configuration').get('buffers') as IDBRequest<
            { key: string; bytes: Uint8Array } | undefined
          >,
        );
        newCaptures = workflowManifests(
          log,
          selectCaptureHistory(rows, log.timestampMs - this.retentionMs),
          captureBufferLimits(bufferConfiguration?.bytes),
          captureQueuedAtMs,
          captureCount,
          captureBufferIds,
          captureIntents,
        );
      }
      if (streamCurrentLog && captureCount === 0) {
        const batch: CaptureBatch = {
          id: crypto.randomUUID(),
          triggerSessionId: log.sessionId,
          createdAtMs: captureQueuedAtMs,
          eventIds: [log.id],
          status: 'pending',
        };
        newCaptures.push(batch);
      }
      if (newCaptures.length)
        await this.putManifests(tx, newCaptures, captureQueuedAtMs);
      tx.objectStore('workflowState').put({
        key: checkpointKey,
        savedAtMs: Date.now(),
        snapshot: checkpoint,
      });
      if (persistLog) tx.objectStore('workflowProcessed').put({ id: log.id });
      const generatedStore = tx.objectStore('generatedLogs');
      for (const output of generatedLogs) generatedStore.put(output);
      if (consumedGeneratedLogId) generatedStore.delete(consumedGeneratedLogId);
      const commandStore = tx.objectStore('workflowCommands');
      for (const command of pendingCommands) commandStore.put(command);
      if (consumedCommandToken) commandStore.delete(consumedCommandToken);
      let commandOverflow = 0;
      if (pendingCommands.length) {
        const commandCount = await requestResult(commandStore.count());
        commandOverflow = Math.max(
          0,
          commandCount - MAX_PENDING_WORKFLOW_COMMANDS,
        );
        if (commandOverflow) {
          const pending = await requestResult(
            commandStore.getAll() as IDBRequest<PendingWorkflowCommand[]>,
          );
          pending.sort(
            (a, b) =>
              a.startedAtMs - b.startedAtMs || a.token.localeCompare(b.token),
          );
          for (const command of pending.slice(0, commandOverflow))
            commandStore.delete(command.token);
        }
      }
      let generatedOverflow = 0;
      if (generatedLogs.length) {
        const generatedCount = await requestResult(generatedStore.count());
        generatedOverflow = Math.max(
          0,
          generatedCount - this.maxPendingGeneratedLogs,
        );
        if (generatedOverflow) {
          const pendingGenerated = await requestResult(
            generatedStore.getAll() as IDBRequest<GeneratedLogOutput[]>,
          );
          pendingGenerated.sort(
            (a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id),
          );
          for (const output of pendingGenerated.slice(0, generatedOverflow))
            generatedStore.delete(output.id);
        }
      }
      const metricStore = tx.objectStore('metricOutputs');
      for (const metric of metrics) metricStore.put(metric);
      let overflow = 0;
      if (metrics.length) {
        const metricCount = await requestResult(metricStore.count());
        overflow = Math.max(0, metricCount - this.maxPendingMetrics);
        if (overflow) {
          const pendingMetrics = await requestResult(
            metricStore.getAll() as IDBRequest<MetricOutput[]>,
          );
          pendingMetrics.sort(
            (a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id),
          );
          for (const metric of pendingMetrics.slice(0, overflow))
            metricStore.delete(metric.id);
        }
      }
      const sankeyStore = tx.objectStore('sankeyOutputs');
      for (const sankey of sankeys) sankeyStore.put(sankey);
      let sankeyOverflow = 0;
      if (sankeys.length) {
        const sankeyCount = await requestResult(sankeyStore.count());
        sankeyOverflow = Math.max(0, sankeyCount - this.maxPendingSankeys);
        if (sankeyOverflow) {
          const pendingSankeys = await requestResult(
            sankeyStore.getAll() as IDBRequest<SankeyOutput[]>,
          );
          pendingSankeys.sort(
            (a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id),
          );
          for (const sankey of pendingSankeys.slice(0, sankeyOverflow))
            sankeyStore.delete(sankey.id);
        }
      }
      await this.pruneIfNeeded(
        tx,
        captureQueuedAtMs,
        persistLog ? log.bytes - (previous?.bytes ?? 0) : 0,
        false,
        persistLog && !previous ? log.id : undefined,
      );
      await transactionDone(tx);
      return {
        evictedMetrics: overflow,
        evictedSankeys: sankeyOverflow,
        evictedGeneratedLogs: generatedOverflow,
        evictedCommands: commandOverflow,
      };
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction may already have aborted or completed.
      }
      throw error;
    }
  }

  async loadPendingWorkflowCommands(
    tabId: string,
  ): Promise<PendingWorkflowCommand[]> {
    const tx = this.database.transaction('workflowCommands', 'readonly');
    const all = await requestResult(
      tx.objectStore('workflowCommands').getAll() as IDBRequest<
        PendingWorkflowCommand[]
      >,
    );
    await transactionDone(tx);
    return all
      .filter((command) => command.tabId === tabId)
      .sort(
        (a, b) =>
          a.startedAtMs - b.startedAtMs || a.token.localeCompare(b.token),
      );
  }

  async loadGeneratedLogs(tabId: string): Promise<GeneratedLogOutput[]> {
    const tx = this.database.transaction('generatedLogs', 'readonly');
    const all = await requestResult(
      tx.objectStore('generatedLogs').getAll() as IDBRequest<
        GeneratedLogOutput[]
      >,
    );
    await transactionDone(tx);
    return all
      .filter((output) => output.tabId === tabId)
      .sort(
        (a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id),
      );
  }

  async discardGeneratedLog(id: string): Promise<void> {
    const tx = this.database.transaction('generatedLogs', 'readwrite');
    tx.objectStore('generatedLogs').delete(id);
    await transactionDone(tx);
  }

  async loadUnprocessedLogs(tabId: string): Promise<BrowserLog[]> {
    const tx = this.database.transaction(
      ['logs', 'workflowProcessed'],
      'readonly',
    );
    const logs = await requestResult(
      tx.objectStore('logs').index('time').getAll() as IDBRequest<BrowserLog[]>,
    );
    const processed = await requestResult(
      tx.objectStore('workflowProcessed').getAllKeys() as IDBRequest<
        IDBValidKey[]
      >,
    );
    await transactionDone(tx);
    const ids = new Set(processed);
    return logs
      .filter((log) => log.tabId === tabId && !ids.has(log.id))
      .sort(
        (a, b) =>
          (a.order ?? a.timestampMs * 1000) -
            (b.order ?? b.timestampMs * 1000) || a.id.localeCompare(b.id),
      );
  }

  async loadWorkflowCheckpoint(
    key: string,
  ): Promise<WorkflowSnapshot | undefined> {
    const tx = this.database.transaction('workflowState', 'readonly');
    const row = await requestResult(
      tx.objectStore('workflowState').get(key) as IDBRequest<
        { key: string; snapshot: WorkflowSnapshot } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.snapshot;
  }

  async saveWorkflowCheckpoint(
    key: string,
    snapshot: WorkflowSnapshot,
  ): Promise<void> {
    const tx = this.database.transaction('workflowState', 'readwrite');
    tx.objectStore('workflowState').put({
      key,
      savedAtMs: Date.now(),
      snapshot,
    });
    await transactionDone(tx);
  }

  async loadTabState(
    tabId: string,
  ): Promise<Array<[string, string]> | undefined> {
    const tx = this.database.transaction('workflowState', 'readonly');
    const row = await requestResult(
      tx.objectStore('workflowState').get(`tab-state:${tabId}`) as IDBRequest<
        | { key: string; snapshot: { version: number; state: unknown } }
        | undefined
      >,
    );
    await transactionDone(tx);
    if (!row) return undefined;
    if (row.snapshot?.version !== 1)
      throw new Error('invalid browser tab state version');
    return boundedTabState(row.snapshot.state);
  }

  async saveTabState(
    tabId: string,
    state: Array<[string, string]>,
  ): Promise<void> {
    const tx = this.database.transaction('workflowState', 'readwrite');
    tx.objectStore('workflowState').put({
      key: `tab-state:${tabId}`,
      savedAtMs: Date.now(),
      snapshot: { version: 1, state: boundedTabState(state) },
    });
    await transactionDone(tx);
  }

  async saveWorkflowConfiguration(
    bytes: Uint8Array,
    bufferBytes?: Uint8Array,
    filterBytes?: Uint8Array,
  ): Promise<void> {
    const tx = this.database.transaction('configuration', 'readwrite');
    tx.objectStore('configuration').put({ key: 'workflows', bytes });
    tx.objectStore('configuration').delete('workflowVersionNonce');
    if (bufferBytes)
      tx.objectStore('configuration').put({
        key: 'buffers',
        bytes: bufferBytes,
      });
    else tx.objectStore('configuration').delete('buffers');
    if (filterBytes)
      tx.objectStore('configuration').put({
        key: 'filters',
        bytes: filterBytes,
      });
    else tx.objectStore('configuration').delete('filters');
    await transactionDone(tx);
  }

  async loadWorkflowConfiguration(): Promise<Uint8Array | undefined> {
    const tx = this.database.transaction('configuration', 'readonly');
    const row = await requestResult(
      tx.objectStore('configuration').get('workflows') as IDBRequest<
        { key: string; bytes: Uint8Array } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.bytes;
  }

  async saveWorkflowVersionNonce(nonce: string): Promise<void> {
    const tx = this.database.transaction('configuration', 'readwrite');
    tx.objectStore('configuration').put({ key: 'workflowVersionNonce', nonce });
    await transactionDone(tx);
  }

  async loadWorkflowVersionNonce(): Promise<string | undefined> {
    const tx = this.database.transaction('configuration', 'readonly');
    const row = await requestResult(
      tx.objectStore('configuration').get('workflowVersionNonce') as IDBRequest<
        { key: string; nonce: string } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.nonce;
  }

  async loadBufferConfiguration(): Promise<Uint8Array | undefined> {
    const tx = this.database.transaction('configuration', 'readonly');
    const row = await requestResult(
      tx.objectStore('configuration').get('buffers') as IDBRequest<
        { key: string; bytes: Uint8Array } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.bytes;
  }

  async loadFilterConfiguration(): Promise<Uint8Array | undefined> {
    const tx = this.database.transaction('configuration', 'readonly');
    const row = await requestResult(
      tx.objectStore('configuration').get('filters') as IDBRequest<
        { key: string; bytes: Uint8Array } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.bytes;
  }

  async saveRuntimeUpdate(bytes: Uint8Array): Promise<void> {
    const tx = this.database.transaction('configuration', 'readwrite');
    tx.objectStore('configuration').put({ key: 'runtime', bytes });
    await transactionDone(tx);
  }

  async loadRuntimeUpdate(): Promise<Uint8Array | undefined> {
    const tx = this.database.transaction('configuration', 'readonly');
    const row = await requestResult(
      tx.objectStore('configuration').get('runtime') as IDBRequest<
        { key: string; bytes: Uint8Array } | undefined
      >,
    );
    await transactionDone(tx);
    return row?.bytes;
  }

  private async pruneIfNeeded(
    tx: IDBTransaction,
    nowMs: number,
    byteDelta: number,
    forceAge = false,
    insertedId?: string,
  ): Promise<void> {
    const metadata = tx.objectStore('configuration');
    const stored = await requestResult(
      metadata.get('retainedLogBytes') as IDBRequest<
        RetainedLogTotal | undefined
      >,
    );
    const logs = tx.objectStore('logs');
    let total = 0;
    if (stored && Number.isSafeInteger(stored.total) && stored.total >= 0)
      total = stored.total + byteDelta;
    else
      await visitCursor<BrowserLog>(logs.openCursor(), (log) => {
        total += log.bytes;
        return true;
      });

    if (nowMs >= this.nextManifestExpiryCheck) {
      await this.expireManifests(tx, nowMs);
      this.nextManifestExpiryCheck = nowMs + 60_000;
    }
    const cutoff = nowMs - this.retentionMs;
    const oldest =
      forceAge || nowMs >= this.nextAgePruneAt
        ? await requestResult(logs.index('time').openKeyCursor())
        : null;
    let protectedRevision: string | undefined;
    const ageDue = !!oldest && Number(oldest.key) < cutoff;
    const cached = this.protectedLogIds;
    if (
      total > this.maxStoredBytes &&
      byteDelta > 0 &&
      total - byteDelta <= this.maxStoredBytes &&
      insertedId !== undefined &&
      cached &&
      stored?.protectedRevision === cached.revision &&
      !cached.ids.has(insertedId) &&
      !ageDue &&
      cached.revision === (await this.readManifestTotal(tx))?.revision
    ) {
      // The last scan proved all prior rows are protected. Only the
      // newly inserted, unreferenced row can relieve this pressure.
      logs.delete(insertedId);
      tx.objectStore('workflowProcessed').delete(insertedId);
      total -= byteDelta;
      protectedRevision = cached.revision;
    } else if (total > this.maxStoredBytes || ageDue) {
      const result = await this.prune(tx, total, cutoff, byteDelta);
      total = result.total;
      if (result.allProtected) {
        const manifest = await this.readManifestTotal(tx);
        if (manifest) {
          protectedRevision =
            manifest.revision ?? this.saveManifestTotal(tx, manifest.total);
          this.protectedLogIds = {
            revision: protectedRevision,
            ids: result.allProtected,
          };
        }
      }
    }
    if (oldest)
      this.nextAgePruneAt = nowMs + Math.min(60_000, this.retentionMs);
    if (!protectedRevision) this.protectedLogIds = undefined;
    metadata.put({ key: 'retainedLogBytes', total, protectedRevision });
  }

  private async prune(
    tx: IDBTransaction,
    total: number,
    cutoff: number,
    byteDelta: number,
  ): Promise<{ total: number; allProtected?: Map<string, number> }> {
    const logs = tx.objectStore('logs');
    const manifests = tx.objectStore('captures');
    const processed = tx.objectStore('workflowProcessed');
    const captures = (await requestResult(
      manifests.index('createdAt').getAll(),
    )) as CaptureBatch[];
    const references = new Map<string, number>();
    for (const batch of captures)
      for (const id of batch.eventIds)
        references.set(id, (references.get(id) ?? 0) + 1);
    const target =
      total > this.maxStoredBytes
        ? Math.min(
            this.maxStoredBytes,
            Math.max(byteDelta, Math.floor(this.maxStoredBytes * 0.9)),
          )
        : this.maxStoredBytes;
    const preferredReplayIds =
      total > target
        ? preferredReplayLogs(
            (
              (await requestResult(
                logs.index('replay').getAll(),
              )) as BrowserLog[]
            ).filter((log) => log.timestampMs >= cutoff),
            references,
            this.maxStoredBytes * WEB_REPLAY_RETENTION_SHARE,
          )
        : new Set<string>();
    const deferredReplay: { id: string; bytes: number }[] = [];
    let firstDeferred = 0;
    const evict = (id: string, bytes: number) => {
      logs.delete(id);
      processed.delete(id);
      total -= bytes;
    };
    const evictDeferredReplay = () => {
      const { id, bytes } = deferredReplay[firstDeferred++];
      evict(id, bytes);
    };
    const request = logs.index('time').openKeyCursor();
    let cursor = await requestResult(request);
    for (; cursor; cursor = await requestResult(request)) {
      const expired = Number(cursor.key) < cutoff;
      if (total <= target && !expired) break;
      const id = String(cursor.primaryKey);
      if (!references.has(id)) {
        const log = (await requestResult(logs.get(id))) as BrowserLog;
        if (!expired && preferredReplayIds.has(id)) {
          deferredReplay.push({ id, bytes: log.bytes });
        } else {
          evict(id, log.bytes);
        }
      }
      cursor.continue();
    }
    while (total > target && firstDeferred < deferredReplay.length)
      evictDeferredReplay();
    // Headroom is optional. Preserve pending captures below the hard limit.
    let removedBytes = 0;
    for (const batch of captures) {
      if (total <= this.maxStoredBytes) break;
      manifests.delete(batch.id);
      removedBytes += manifestBytes(batch);
      for (const id of batch.eventIds) {
        const count = references.get(id)! - 1;
        references.set(id, count);
        if (count) continue;
        const log = (await requestResult(logs.get(id))) as
          | BrowserLog
          | undefined;
        if (log) {
          logs.delete(id);
          processed.delete(id);
          total -= log.bytes;
        }
      }
    }
    if (removedBytes)
      this.saveManifestTotal(tx, (await this.manifestTotal(tx)) - removedBytes);
    return {
      total,
      allProtected:
        !cursor && !removedBytes && firstDeferred === deferredReplay.length
          ? references
          : undefined,
    };
  }

  private async expireManifests(
    tx: IDBTransaction,
    nowMs: number,
  ): Promise<void> {
    const store = tx.objectStore('captures');
    const expired = IDBKeyRange.upperBound(
      nowMs - CAPTURE_MANIFEST_RETENTION_MS,
      true,
    );
    if (!(await requestResult(store.index('createdAt').count(expired)))) return;
    let bytes = await this.manifestTotal(tx);
    await visitCursor<CaptureBatch>(
      store.index('createdAt').openCursor(expired),
      (batch, cursor) => {
        bytes -= manifestBytes(batch);
        cursor.delete();
        return true;
      },
    );
    this.saveManifestTotal(tx, bytes);
  }

  private saveManifestTotal(tx: IDBTransaction, total: number): string {
    const revision = crypto.randomUUID();
    tx.objectStore('configuration').put({
      key: 'captureManifestBytes',
      total,
      revision,
    });
    return revision;
  }

  private readManifestTotal(
    tx: IDBTransaction,
  ): Promise<ManifestTotal | undefined> {
    return requestResult(
      tx.objectStore('configuration').get('captureManifestBytes'),
    );
  }

  private async manifestTotal(tx: IDBTransaction): Promise<number> {
    const saved = await this.readManifestTotal(tx);
    if (saved && Number.isSafeInteger(saved.total) && saved.total >= 0) {
      if (!saved.revision) this.saveManifestTotal(tx, saved.total);
      return saved.total;
    }
    // A preview database may contain an arbitrary number of old manifests.
    // Visit one at a time and keep only the newest rows that fit.
    const store = tx.objectStore('captures');
    let bytes = 0;
    let count = 0;
    await visitCursor<CaptureBatch>(
      store.index('createdAt').openCursor(null, 'prev'),
      (batch, cursor) => {
        const size = manifestBytes(batch);
        if (
          count >= MAX_CAPTURE_MANIFESTS ||
          bytes + size > MAX_CAPTURE_MANIFEST_BYTES
        )
          cursor.delete();
        else {
          bytes += size;
          count++;
        }
        return true;
      },
    );
    this.saveManifestTotal(tx, bytes);
    return bytes;
  }

  private async putManifests(
    tx: IDBTransaction,
    batches: CaptureBatch[],
    nowMs: number,
  ): Promise<void> {
    const store = tx.objectStore('captures');
    await this.expireManifests(tx, nowMs);
    const admitted = batches
      .map((batch) => ({ batch, size: manifestBytes(batch) }))
      .filter(({ size }) => size <= MAX_CAPTURE_MANIFEST_BYTES);
    if (!admitted.length) return;
    let bytes = await this.manifestTotal(tx);
    let count = await requestResult(store.count());
    const addedBytes = admitted.reduce((sum, { size }) => sum + size, 0);
    const fits = () =>
      count + admitted.length <= MAX_CAPTURE_MANIFESTS &&
      bytes + addedBytes <= MAX_CAPTURE_MANIFEST_BYTES;
    if (!fits())
      await visitCursor<CaptureBatch>(
        store.index('createdAt').openCursor(),
        (batch, cursor) => {
          if (fits()) return false;
          bytes -= manifestBytes(batch);
          count--;
          cursor.delete();
          return true;
        },
      );
    for (const { batch } of admitted) await requestResult(store.put(batch));
    bytes += addedBytes;
    this.saveManifestTotal(tx, bytes);
  }

  async capture(
    triggerSessionId: string,
    nowMs: number,
    intent?: CaptureBatch['intent'],
    selectedBufferIds?: readonly string[],
    checkpointKey?: string,
    checkpoint?: WorkflowSnapshot,
  ): Promise<CaptureBatch> {
    const tx = this.database.transaction(
      [
        'logs',
        'captures',
        'workflowState',
        'workflowProcessed',
        'configuration',
      ],
      'readwrite',
      { durability: 'strict' },
    );
    await this.pruneIfNeeded(tx, nowMs, 0, true);
    const logs = await requestResult(
      tx.objectStore('logs').index('time').getAll() as IDBRequest<BrowserLog[]>,
    );
    const bufferConfiguration = await requestResult(
      tx.objectStore('configuration').get('buffers') as IDBRequest<
        { key: string; bytes: Uint8Array } | undefined
      >,
    );
    const batch: CaptureBatch = {
      id: crypto.randomUUID(),
      triggerSessionId,
      createdAtMs: nowMs,
      eventIds: capturedEventIds(
        selectCaptureHistory(logs, nowMs - this.retentionMs),
        captureBufferLimits(bufferConfiguration?.bytes),
        selectedBufferIds,
      )!,
      intent,
      status: 'pending',
    };
    await this.putManifests(tx, [batch], nowMs);
    if (checkpointKey && checkpoint)
      tx.objectStore('workflowState').put({
        key: checkpointKey,
        savedAtMs: Date.now(),
        snapshot: checkpoint,
      });
    await transactionDone(tx);
    return batch;
  }

  async readBatch(batch: CaptureBatch): Promise<BrowserLog[]> {
    const tx = this.database.transaction('logs', 'readonly');
    const store = tx.objectStore('logs');
    const result = await Promise.all(
      batch.eventIds.map((id) =>
        requestResult(store.get(id) as IDBRequest<BrowserLog | undefined>),
      ),
    );
    await transactionDone(tx);
    return result.filter((log): log is BrowserLog => log !== undefined);
  }

  async claim(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<CaptureBatch | undefined> {
    const tx = this.database.transaction(
      ['captures', 'configuration'],
      'readwrite',
    );
    const store = tx.objectStore('captures');
    await this.expireManifests(tx, nowMs);
    let claimed: CaptureBatch | undefined;
    await visitCursor<CaptureBatch>(
      store.index('createdAt').openCursor(),
      (batch, cursor) => {
        if (batch.status !== 'pending' && (batch.leaseUntilMs ?? 0) > nowMs)
          return true;
        batch.status = 'claimed';
        batch.claimedBy = owner;
        batch.leaseUntilMs = nowMs + leaseMs;
        cursor.update(batch);
        claimed = batch;
        return false;
      },
    );
    await transactionDone(tx);
    return claimed;
  }

  async releaseUnsent(
    queue: UploadQueue,
    claims: readonly UploadLease[],
  ): Promise<void> {
    const tx = this.database.transaction(queue, 'readwrite');
    const store = tx.objectStore(queue);
    for (const claim of claims) {
      const row = await requestResult(store.get(claim.id));
      if (clearLease(row, claim)) store.put(row);
    }
    await transactionDone(tx);
  }

  async discardClaimedCapture(claim: UploadLease): Promise<boolean> {
    return this.deleteCapture(claim.id, claim);
  }

  async acknowledge(batchId: string): Promise<void> {
    await this.deleteCapture(batchId);
  }

  private async deleteCapture(
    batchId: string,
    claim?: UploadLease,
  ): Promise<boolean> {
    const tx = this.database.transaction(
      ['captures', 'configuration'],
      'readwrite',
    );
    const store = tx.objectStore('captures');
    const bytes = await this.manifestTotal(tx);
    const batch = (await requestResult(store.get(batchId))) as
      | CaptureBatch
      | undefined;
    const deleted = !!batch && (!claim || matchesLease(batch, claim));
    if (batch && deleted) {
      store.delete(batchId);
      this.saveManifestTotal(tx, bytes - manifestBytes(batch));
    }
    await transactionDone(tx);
    return deleted;
  }

  async hasPendingMetrics(): Promise<boolean> {
    const tx = this.database.transaction('metricOutputs', 'readonly');
    return (await requestResult(tx.objectStore('metricOutputs').count())) > 0;
  }

  async claimMetric(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<MetricOutput | undefined> {
    const tx = this.database.transaction('metricOutputs', 'readwrite');
    const store = tx.objectStore('metricOutputs');
    const all = await requestResult(
      store.getAll() as IDBRequest<MetricOutput[]>,
    );
    const metric = all.find(
      (item) =>
        !item.uploadBatchId &&
        (item.status === 'pending' || (item.leaseUntilMs ?? 0) <= nowMs),
    );
    if (metric) {
      metric.status = 'claimed';
      metric.claimedBy = owner;
      metric.leaseUntilMs = nowMs + leaseMs;
      store.put(metric);
    }
    await transactionDone(tx);
    return metric;
  }

  async acknowledgeMetric(id: string): Promise<void> {
    await this.acknowledgeMetricBatch([id]);
  }

  async claimMetricBatch(
    owner: string,
    nowMs: number,
    leaseMs: number,
    limit: number,
  ): Promise<MetricOutput[]> {
    const tx = this.database.transaction('metricOutputs', 'readwrite');
    const store = tx.objectStore('metricOutputs');
    const all = await requestResult(
      store.getAll() as IDBRequest<MetricOutput[]>,
    );
    const batch = claimMetricBatch(all, owner, nowMs, leaseMs, limit);
    for (const metric of batch) store.put(metric);
    await transactionDone(tx);
    return batch;
  }

  async discardClaimedMetrics(claims: readonly UploadLease[]): Promise<void> {
    const tx = this.database.transaction('metricOutputs', 'readwrite');
    const store = tx.objectStore('metricOutputs');
    for (const claim of claims) {
      const row = await requestResult(store.get(claim.id));
      if (matchesLease(row, claim)) store.delete(claim.id);
    }
    await transactionDone(tx);
  }

  async acknowledgeMetricBatch(ids: readonly string[]): Promise<void> {
    const tx = this.database.transaction('metricOutputs', 'readwrite');
    const store = tx.objectStore('metricOutputs');
    for (const id of ids) store.delete(id);
    await transactionDone(tx);
  }

  async claimSankey(
    owner: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<SankeyOutput | undefined> {
    const tx = this.database.transaction('sankeyOutputs', 'readwrite');
    const store = tx.objectStore('sankeyOutputs');
    const all = await requestResult(
      store.getAll() as IDBRequest<SankeyOutput[]>,
    );
    const sankey = all.find(
      (item) => item.status === 'pending' || (item.leaseUntilMs ?? 0) <= nowMs,
    );
    if (sankey) {
      sankey.status = 'claimed';
      sankey.claimedBy = owner;
      sankey.leaseUntilMs = nowMs + leaseMs;
      store.put(sankey);
    }
    await transactionDone(tx);
    return sankey;
  }

  async acknowledgeSankey(id: string): Promise<void> {
    const tx = this.database.transaction('sankeyOutputs', 'readwrite');
    tx.objectStore('sankeyOutputs').delete(id);
    await transactionDone(tx);
  }

  async enqueueIssueReport(report: IssueReportOutput): Promise<boolean> {
    const transaction = this.database.transaction('issueReports', 'readwrite');
    const store = transaction.objectStore('issueReports');
    const reports = await this.pendingIssueReports(store, report.timestampMs);
    const admitted = reports.length < MAX_PENDING_ISSUE_REPORTS;
    if (admitted) store.put(report);
    await transactionDone(transaction);
    return admitted;
  }

  async claimIssueReport(
    nowMs: number,
    leaseMs: number,
  ): Promise<IssueReportOutput | undefined> {
    const transaction = this.database.transaction('issueReports', 'readwrite');
    const store = transaction.objectStore('issueReports');
    const reports = await this.pendingIssueReports(store, nowMs);
    const report = reports
      .sort((left, right) => left.timestampMs - right.timestampMs)
      .find((item) => (item.leaseUntilMs ?? 0) <= nowMs);
    if (report) {
      report.leaseUntilMs = nowMs + leaseMs;
      store.put(report);
    }
    await transactionDone(transaction);
    return report;
  }

  async acknowledgeIssueReport(id: string): Promise<void> {
    const transaction = this.database.transaction('issueReports', 'readwrite');
    transaction.objectStore('issueReports').delete(id);
    await transactionDone(transaction);
  }

  private async pendingIssueReports(
    store: IDBObjectStore,
    nowMs: number,
  ): Promise<IssueReportOutput[]> {
    const reports: IssueReportOutput[] = await requestResult(store.getAll());
    return reports.filter((report) => {
      if (nowMs - report.timestampMs < ISSUE_REPORT_RETENTION_MS) return true;
      store.delete(report.id);
      return false;
    });
  }

  close(): void {
    this.database.close();
  }
}
