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
} from './types.js';
import type { WorkflowSnapshot } from './workflow.js';
import { fromBinary } from '@bufbuild/protobuf';
import { BufferConfigListSchema } from './generated/bitdrift_public/protobuf/config/v1/config_pb.js';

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
  upgrade: (database: IDBDatabase) => void,
): Promise<IDBDatabase> {
  const request = indexedDB.open(name, version);
  request.onupgradeneeded = () => upgrade(request.result);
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

function capturedEventIds(
  logs: BrowserLog[],
  selectedBufferIds?: readonly string[],
  configuration?: Uint8Array,
  oldestTimestampMs = -Infinity,
): string[] {
  const ordered = sortCommittedLogs(
    logs.filter((log) => log.timestampMs >= oldestTimestampMs),
  );
  if (selectedBufferIds === undefined) return ordered.map((log) => log.id);
  const limits = new Map<string, number>();
  if (configuration)
    for (const buffer of fromBinary(BufferConfigListSchema, configuration)
      .bufferConfig)
      if (buffer.bufferSizes)
        limits.set(buffer.id, buffer.bufferSizes.nonVolatileBufferSizeBytes);
  const selected = new Set<string>();
  for (const bufferId of selectedBufferIds) {
    const limit = limits.get(bufferId);
    let bytes = 0;
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      const log = ordered[index];
      if (!log.bufferIds?.includes(bufferId)) continue;
      if (limit !== undefined && bytes + log.bytes > limit) break;
      bytes += log.bytes;
      selected.add(log.id);
    }
  }
  return ordered.filter((log) => selected.has(log.id)).map((log) => log.id);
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
        !/^[123]:.+$/.test(entry[0]) ||
        entry[0].length > 512 ||
        typeof entry[1] !== 'string' ||
        entry[1].length > 16_384,
    ) ||
    new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024
  )
    throw new Error('invalid or oversized browser tab state');
  return value.map(([key, state]) => [key, state]);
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

export class MemoryLogStore implements LogStore {
  private readonly logs = new Map<string, BrowserLog>();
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
  ) {}

  async append(log: BrowserLog): Promise<void> {
    this.logs.set(log.id, log);
    this.prune(log.timestampMs);
  }

  private prune(nowMs: number): void {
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
    while (this.logs.size > this.maxLogs) {
      const oldestUnprotected = [...this.logs.keys()].find(
        (id) => !protectedIds.has(id),
      );
      if (oldestUnprotected !== undefined) {
        this.evict(oldestUnprotected);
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
  ): Promise<WorkflowCommitLoss> {
    const copy = structuredClone(checkpoint);
    const generatedCopies = structuredClone(generatedLogs);
    if (persistLog) await this.append(log);
    for (let i = 0; i < captureCount; i += 1) {
      const selected = captureBufferIds?.[i];
      const batch = await this.capture(log.sessionId, log.timestampMs);
      batch.intent = captureIntents?.[i];
      if (selected) {
        batch.eventIds = capturedEventIds(
          [...this.logs.values()],
          selected,
          this.bufferConfiguration,
          log.timestampMs - this.retentionMs,
        );
        this.batches.set(batch.id, batch);
      }
    }
    if (streamCurrentLog && captureCount === 0) {
      const id = crypto.randomUUID();
      this.batches.set(id, {
        id,
        triggerSessionId: log.sessionId,
        createdAtMs: log.timestampMs,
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
      );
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
    this.logs.delete(id);
    this.processed.delete(id);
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
        [...this.logs.values()],
        selectedBufferIds,
        this.bufferConfiguration,
        nowMs - this.retentionMs,
      ),
      intent,
      status: 'pending',
    };
    this.batches.set(batch.id, batch);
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
      return report;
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

/** One same-origin database per app and endpoint. Capture selection and claims are transactions. */
export class IndexedDbLogStore implements LogStore {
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
      8,
      (db) => {
        if (!db.objectStoreNames.contains('logs')) {
          const logs = db.createObjectStore('logs', { keyPath: 'id' });
          logs.createIndex('time', 'timestampMs');
        }
        if (!db.objectStoreNames.contains('captures'))
          db.createObjectStore('captures', { keyPath: 'id' });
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
      await store.pruneWorkflowState(Date.now());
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

  async append(log: BrowserLog): Promise<void> {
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
      log.timestampMs,
      log.bytes - (previous?.bytes ?? 0),
    );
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
      if (captureCount > 0) {
        const rows = await requestResult(
          logs.index('time').getAll() as IDBRequest<BrowserLog[]>,
        );
        const bufferConfiguration = await requestResult(
          tx.objectStore('configuration').get('buffers') as IDBRequest<
            { key: string; bytes: Uint8Array } | undefined
          >,
        );
        for (let i = 0; i < captureCount; i += 1) {
          const batch: CaptureBatch = {
            id: crypto.randomUUID(),
            triggerSessionId: log.sessionId,
            createdAtMs: log.timestampMs,
            eventIds: capturedEventIds(
              rows,
              captureBufferIds?.[i],
              bufferConfiguration?.bytes,
              log.timestampMs - this.retentionMs,
            ),
            intent: captureIntents?.[i],
            status: 'pending',
          };
          tx.objectStore('captures').put(batch);
        }
      }
      if (streamCurrentLog && captureCount === 0) {
        const batch: CaptureBatch = {
          id: crypto.randomUUID(),
          triggerSessionId: log.sessionId,
          createdAtMs: log.timestampMs,
          eventIds: [log.id],
          status: 'pending',
        };
        tx.objectStore('captures').put(batch);
      }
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
        log.timestampMs,
        persistLog ? log.bytes - (previous?.bytes ?? 0) : 0,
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
  ): Promise<void> {
    const metadata = tx.objectStore('configuration');
    const stored = await requestResult(
      metadata.get('retainedLogBytes') as IDBRequest<
        { key: string; total: number } | undefined
      >,
    );
    const logs = tx.objectStore('logs');
    const total =
      stored && Number.isSafeInteger(stored.total) && stored.total >= 0
        ? stored.total + byteDelta
        : (
            await requestResult(logs.getAll() as IDBRequest<BrowserLog[]>)
          ).reduce((sum, row) => sum + row.bytes, 0);
    const oldest = await requestResult(
      logs.index('time').openCursor() as IDBRequest<IDBCursorWithValue | null>,
    );
    const retainedBytes =
      total > this.maxStoredBytes ||
      (oldest !== null &&
        (oldest.value as BrowserLog).timestampMs < nowMs - this.retentionMs)
        ? await this.prune(tx, nowMs)
        : total;
    metadata.put({ key: 'retainedLogBytes', total: retainedBytes });
  }

  private async prune(tx: IDBTransaction, nowMs: number): Promise<number> {
    const index = tx.objectStore('logs').index('time');
    const rows = await requestResult(
      index.getAll() as IDBRequest<BrowserLog[]>,
    );
    const captures = await requestResult(
      tx.objectStore('captures').getAll() as IDBRequest<CaptureBatch[]>,
    );
    let total = rows.reduce((sum, row) => sum + row.bytes, 0);
    const protectedIds = new Set(captures.flatMap((batch) => batch.eventIds));
    for (const row of rows) {
      if (protectedIds.has(row.id)) continue;
      if (
        row.timestampMs >= nowMs - this.retentionMs &&
        total <= this.maxStoredBytes
      )
        continue;
      tx.objectStore('logs').delete(row.id);
      tx.objectStore('workflowProcessed').delete(row.id);
      total -= row.bytes;
    }
    const remainingCaptures = [...captures].sort(
      (a, b) => a.createdAtMs - b.createdAtMs,
    );
    const removed = new Set<string>();
    while (total > this.maxStoredBytes && remainingCaptures.length) {
      const capture = remainingCaptures.shift()!;
      tx.objectStore('captures').delete(capture.id);
      for (const id of capture.eventIds) {
        if (removed.has(id)) continue;
        if (remainingCaptures.some((other) => other.eventIds.includes(id)))
          continue;
        const row = rows.find((item) => item.id === id);
        if (row) {
          tx.objectStore('logs').delete(id);
          tx.objectStore('workflowProcessed').delete(id);
          total -= row.bytes;
          removed.add(id);
        }
      }
    }
    return total;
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
    await this.pruneIfNeeded(tx, nowMs, 0);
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
        logs,
        selectedBufferIds,
        bufferConfiguration?.bytes,
        nowMs - this.retentionMs,
      ),
      intent,
      status: 'pending',
    };
    tx.objectStore('captures').put(batch);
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
    const tx = this.database.transaction('captures', 'readwrite');
    const store = tx.objectStore('captures');
    const all = await requestResult(
      store.getAll() as IDBRequest<CaptureBatch[]>,
    );
    const batch = all.find(
      (item) => item.status === 'pending' || (item.leaseUntilMs ?? 0) <= nowMs,
    );
    if (batch) {
      batch.status = 'claimed';
      batch.claimedBy = owner;
      batch.leaseUntilMs = nowMs + leaseMs;
      store.put(batch);
    }
    await transactionDone(tx);
    return batch;
  }

  async acknowledge(batchId: string): Promise<void> {
    const tx = this.database.transaction('captures', 'readwrite');
    tx.objectStore('captures').delete(batchId);
    await transactionDone(tx);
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
