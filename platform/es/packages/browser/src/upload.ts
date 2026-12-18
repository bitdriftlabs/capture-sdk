// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Orchestrates delivery of retained captures and durable workflow outputs.
 * Claims pending work from storage, negotiates log and Sankey intents, sends
 * bounded uploads, and handles acknowledgements and retry leases.
 */

import { create, toBinary } from '@bufbuild/protobuf';
import { TimestampSchema } from '@bufbuild/protobuf/wkt';
import {
  ApiRequestSchema,
  LogUploadIntentRequestSchema,
  LogUploadIntentRequest_WorkflowActionUploadSchema,
  LogUploadIntentRequest_ExplicitSessionCaptureSchema,
  SankeyIntentRequestSchema,
  SankeyPathUploadRequestSchema,
  SankeyPathUploadRequest_NodeSchema,
  UploadArtifactIntentRequestSchema,
  UploadArtifactRequestSchema,
  type ApiRequest,
  type ApiResponse,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import type {
  BrowserLog,
  CaptureBatch,
  IssueReportOutput,
  LogStore,
  MetricOutput,
  SankeyOutput,
} from './types.js';
import { DEFAULT_MAX_WEBSOCKET_MESSAGE_BYTES } from './transport.js';
import {
  encodeCaptureUpload,
  encodeMetricBatch,
  isEncodableMetric,
} from './wire.js';
import { DataSchema } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

// The browser transport and Loop API WebSocket both cap a binary message at 1 MiB.
const MAX_CAPTURE_MESSAGE_BYTES = DEFAULT_MAX_WEBSOCKET_MESSAGE_BYTES;
const TARGET_CAPTURE_LOG_BYTES = 256 * 1024;

type CaptureChunk = {
  id: string;
  logs: BrowserLog[];
  request: ApiRequest;
};

class CaptureEncodingError extends Error {}

function captureChunks(
  batch: CaptureBatch,
  logs: BrowserLog[],
  bufferUuid: string,
): CaptureChunk[] {
  const groups: BrowserLog[][] = [];
  let group: BrowserLog[] = [];
  let groupBytes = 0;
  for (const log of logs) {
    if (group.length && groupBytes + log.bytes > TARGET_CAPTURE_LOG_BYTES) {
      groups.push(group);
      group = [];
      groupBytes = 0;
    }
    group.push(log);
    groupBytes += log.bytes;
  }
  if (group.length) groups.push(group);

  // Encoded log sizes can differ from retained JSON sizes. Check the actual
  // protobuf envelope and split again until every WebSocket frame is valid.
  for (let index = 0; index < groups.length; index += 1) {
    const id = index === 0 ? batch.id : `${batch.id}:${index}`;
    const candidate = encodeCaptureUpload(
      { ...batch, id },
      groups[index],
      bufferUuid,
    );
    if (
      toBinary(ApiRequestSchema, candidate).byteLength <=
      MAX_CAPTURE_MESSAGE_BYTES
    )
      continue;
    if (groups[index].length === 1)
      throw new CaptureEncodingError(
        'single captured log exceeds WebSocket message limit',
      );
    const middle = Math.floor(groups[index].length / 2);
    groups.splice(
      index,
      1,
      groups[index].slice(0, middle),
      groups[index].slice(middle),
    );
    index -= 1;
  }
  return groups.map((chunkLogs, index) => {
    const id = index === 0 ? batch.id : `${batch.id}:${index}`;
    return {
      id,
      logs: chunkLogs,
      request: encodeCaptureUpload({ ...batch, id }, chunkLogs, bufferUuid),
    };
  });
}

export interface CaptureUploaderOptions {
  store: () => LogStore;
  owner: string;
  bufferUuid: string;
  send: (request: ApiRequest) => boolean;
  connected?: () => boolean;
  onTick?: () => void;
  onDiagnostic?: (code: string, detail?: string) => void;
  issueReportStore?: LogStore;
  leaseMs?: number;
}

/** At-least-once delivery with one in-flight capture and stable per-chunk upload IDs. */
export class CaptureUploader {
  private inFlight?: CaptureBatch;
  private chunks: CaptureChunk[] = [];
  private chunkIndex = 0;
  private pendingUpload?: ApiRequest;
  private awaitingIntent = false;
  private readonly inFlightMetrics = new Map<string, MetricOutput[]>();
  private inFlightSankey?: SankeyOutput;
  private inFlightIssue?: {
    report: IssueReportOutput;
    awaitingIntent: boolean;
  };
  private flushingMetric = false;
  private flushingSankey = false;
  private flushingIssue = false;
  private timer?: ReturnType<typeof setInterval>;
  private captureWake?: ReturnType<typeof setTimeout>;
  private flushing = false;
  private stopped = false;
  private paused = false;
  private lastProgressMs = 0;
  private readonly leaseMs: number;

  constructor(private readonly options: CaptureUploaderOptions) {
    this.leaseMs = options.leaseMs ?? 30_000;
  }

  start(): void {
    if (this.stopped || this.timer) return;
    this.paused = false;
    this.timer = setInterval(() => {
      try {
        this.options.onTick?.();
      } catch (error) {
        try {
          this.options.onDiagnostic?.('uploader_tick_failed', String(error));
        } catch {
          // Host diagnostics must not interrupt delivery.
        }
      }
      this.wake();
    }, 10_000);
    this.wake();
  }

  wake(): void {
    void this.flush();
    void this.flushMetric();
    void this.flushSankey();
    void this.flushIssues();
  }

  pause(): void {
    this.paused = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.captureWake);
    this.captureWake = undefined;
  }

  stop(): void {
    this.stopped = true;
    this.pause();
  }

  private get canFlush(): boolean {
    return (
      !this.stopped && !this.paused && (this.options.connected?.() ?? true)
    );
  }

  async flush(): Promise<void> {
    if (!this.canFlush || this.flushing) return;
    this.flushing = true;
    const store = this.options.store();
    let unsent: CaptureBatch | undefined;
    let disconnected = false;
    let retired = false;
    try {
      if (
        this.inFlight &&
        Math.max(
          this.inFlight.leaseUntilMs ?? 0,
          this.lastProgressMs + this.leaseMs,
        ) > Date.now()
      )
        return;
      this.inFlight = undefined;
      this.chunks = [];
      this.chunkIndex = 0;
      this.pendingUpload = undefined;
      this.awaitingIntent = false;
      const batch = await store.claim(
        this.options.owner,
        Date.now(),
        this.leaseMs,
      );
      if (!batch) return;
      unsent = batch;
      if (!this.canFlush) {
        disconnected = true;
        return;
      }
      const logs = await store.readBatch(batch);
      if (!this.canFlush) {
        disconnected = true;
        return;
      }
      if (!logs.length) {
        this.diagnostic('capture_lost_to_retention', batch.id);
        await store.acknowledge(batch.id);
        unsent = undefined;
        return;
      }
      this.chunks = captureChunks(batch, logs, this.options.bufferUuid);
      this.inFlight = batch;
      this.lastProgressMs = Date.now();
      if (this.sendCurrentChunk()) unsent = undefined;
    } catch (error) {
      const failed = unsent;
      unsent = undefined;
      if (failed && error instanceof CaptureEncodingError) {
        try {
          retired = await store.discardClaimedCapture(failed);
          if (retired)
            this.diagnostic('capture_unencodable_dropped', failed.id);
        } catch (cause) {
          this.diagnostic('capture_discard_failed', String(cause));
        }
      } else {
        this.diagnostic('capture_upload_failed', String(error));
      }
    } finally {
      if (unsent) {
        this.inFlight = undefined;
        this.chunks = [];
        this.pendingUpload = undefined;
        try {
          await store.releaseUnsent('captures', [unsent]);
        } catch (error) {
          this.diagnostic('capture_claim_release_failed', String(error));
        }
      }
      this.flushing = false;
      if (disconnected && this.canFlush) void this.flush();
      if (retired && this.canFlush && this.captureWake === undefined)
        this.captureWake = setTimeout(() => {
          this.captureWake = undefined;
          void this.flush();
        }, 0);
    }
  }

  private sendCurrentChunk(): boolean {
    const batch = this.inFlight;
    const chunk = this.chunks[this.chunkIndex];
    if (!batch || !chunk) return false;
    this.pendingUpload = chunk.request;
    if (batch.intent) {
      const intent = create(LogUploadIntentRequestSchema, {
        intentUuid: chunk.id,
        sessionId: batch.triggerSessionId,
        logCount: chunk.logs.length,
        byteCount: Math.min(
          chunk.logs.reduce((sum, log) => sum + log.bytes, 0),
          0xffff_ffff,
        ),
        bufferId: batch.intent.bufferId,
        intentType:
          batch.intent.type === 'workflow'
            ? {
                case: 'workflowActionUpload',
                value: create(
                  LogUploadIntentRequest_WorkflowActionUploadSchema,
                  { workflowActionIds: batch.intent.actionIds },
                ),
              }
            : {
                case: 'explicitSessionCapture',
                value: create(
                  LogUploadIntentRequest_ExplicitSessionCaptureSchema,
                  { id: batch.intent.id },
                ),
              },
      });
      this.awaitingIntent = this.options.send(
        create(ApiRequestSchema, {
          requestType: { case: 'logUploadIntent', value: intent },
        }),
      );
      if (!this.awaitingIntent)
        this.diagnostic('capture_transport_backpressure', chunk.id);
      return this.awaitingIntent;
    }
    const sent = this.options.send(chunk.request);
    if (!sent) this.diagnostic('capture_transport_backpressure', chunk.id);
    return sent;
  }

  async onResponse(response: ApiResponse): Promise<void> {
    if (response.responseType.case === 'artifactIntent') {
      const intent = response.responseType.value;
      const issue = this.inFlightIssue;
      if (!issue?.awaitingIntent || intent.intentUuid !== issue.report.id)
        return;
      if (intent.decision.case === 'drop') {
        await this.completeIssue(
          issue.report.id,
          'issue_report_intent_dropped',
        );
      } else if (intent.decision.case === 'uploadImmediately') {
        issue.awaitingIntent = false;
        if (!this.sendIssue(issue.report, false))
          this.diagnostic(
            'issue_report_transport_backpressure',
            issue.report.id,
          );
      }
      return;
    }
    if (response.responseType.case === 'artifactUpload') {
      const upload = response.responseType.value;
      const issue = this.inFlightIssue;
      if (
        !issue ||
        issue.awaitingIntent ||
        upload.uploadUuid !== issue.report.id
      )
        return;
      if (upload.error) {
        this.diagnostic('issue_report_upload_failed', upload.error);
        return;
      }
      await this.completeIssue(issue.report.id, 'issue_report_acknowledged');
      return;
    }
    if (response.responseType.case === 'logUploadIntent') {
      const intent = response.responseType.value;
      if (
        !this.inFlight ||
        !this.awaitingIntent ||
        intent.intentUuid !== this.chunks[this.chunkIndex]?.id
      )
        return;
      this.awaitingIntent = false;
      if (intent.decision.case === 'drop') {
        const id = this.inFlight.id;
        await this.options.store().acknowledge(id);
        this.inFlight = undefined;
        this.chunks = [];
        this.pendingUpload = undefined;
        this.diagnostic('capture_intent_dropped', id);
        await this.flush();
      } else if (intent.decision.case === 'uploadImmediately') {
        if (!this.pendingUpload || !this.options.send(this.pendingUpload))
          this.diagnostic('capture_transport_backpressure', intent.intentUuid);
      } else {
        this.diagnostic('capture_intent_unrecognized', intent.intentUuid);
      }
      return;
    }
    if (response.responseType.case === 'statsUpload') {
      const upload = response.responseType.value;
      const batch = this.inFlightMetrics.get(upload.uploadUuid);
      if (!batch) return;
      if (upload.error || upload.metricsDropped)
        this.diagnostic(
          'metric_upload_rejected',
          upload.error || String(upload.metricsDropped),
        );
      // A drop count can accompany a completed upload with validation drops.
      // An error without a drop count leaves the batch eligible for retry.
      if (upload.error && !upload.metricsDropped) return;
      try {
        await this.options
          .store()
          .acknowledgeMetricBatch(batch.map((metric) => metric.id));
        this.diagnostic('metric_upload_acknowledged', upload.uploadUuid);
        this.inFlightMetrics.delete(upload.uploadUuid);
        await this.flushMetric();
      } catch (error) {
        this.diagnostic('metric_acknowledgement_failed', String(error));
      }
      return;
    }
    if (response.responseType.case === 'sankeyIntentResponse') {
      const intent = response.responseType.value;
      if (!this.inFlightSankey || intent.intentUuid !== this.inFlightSankey.id)
        return;
      if (intent.decision.case === 'drop') {
        await this.options.store().acknowledgeSankey(this.inFlightSankey.id);
        this.inFlightSankey = undefined;
        await this.flushSankey();
      } else if (intent.decision.case === 'uploadImmediately') {
        if (!this.sendSankeyPath(this.inFlightSankey))
          this.diagnostic('sankey_transport_backpressure', intent.intentUuid);
      } else this.diagnostic('sankey_intent_unrecognized', intent.intentUuid);
      return;
    }
    if (response.responseType.case === 'sankeyDiagramUpload') {
      const result = response.responseType.value;
      if (!this.inFlightSankey || result.uploadUuid !== this.inFlightSankey.id)
        return;
      if (result.error) {
        this.diagnostic('sankey_upload_rejected', result.error);
        return;
      }
      await this.options.store().acknowledgeSankey(result.uploadUuid);
      this.inFlightSankey = undefined;
      await this.flushSankey();
      return;
    }
    if (response.responseType.case !== 'logUpload') return;
    const upload = response.responseType.value;
    if (
      !this.inFlight ||
      upload.uploadUuid !== this.chunks[this.chunkIndex]?.id
    )
      return;
    if (upload.error || upload.rateLimited) {
      this.diagnostic(
        'capture_upload_rejected',
        upload.error || 'rate limited',
      );
      return;
    }
    if (upload.logsDropped)
      this.diagnostic(
        'capture_upload_logs_dropped',
        JSON.stringify({
          uploadId: upload.uploadUuid,
          count: upload.logsDropped,
        }),
      );
    try {
      if (this.chunkIndex + 1 < this.chunks.length) {
        this.lastProgressMs = Date.now();
        this.chunkIndex += 1;
        this.sendCurrentChunk();
        return;
      }
      await this.options.store().acknowledge(this.inFlight.id);
      this.inFlight = undefined;
      this.chunks = [];
      this.pendingUpload = undefined;
      await this.flush();
    } catch (error) {
      this.diagnostic('capture_acknowledgement_failed', String(error));
    }
  }

  async flushMetric(concurrency = 1, batchSize = 1): Promise<void> {
    if (!this.canFlush || this.flushingMetric) return;
    this.flushingMetric = true;
    let disconnected = false;
    try {
      const now = Date.now();
      for (const [id, batch] of this.inFlightMetrics)
        if ((batch[0].leaseUntilMs ?? 0) <= now)
          this.inFlightMetrics.delete(id);
      while (this.canFlush && this.inFlightMetrics.size < concurrency) {
        const store = this.options.store();
        const claimed = await store.claimMetricBatch(
          this.options.owner,
          Date.now(),
          this.leaseMs,
          batchSize,
        );
        if (!claimed.length) break;
        const invalid = claimed.filter((metric) => !isEncodableMetric(metric));
        const batch = invalid.length
          ? claimed.filter(isEncodableMetric)
          : claimed;
        if (invalid.length) {
          await store.discardClaimedMetrics(invalid);
          for (const metric of invalid)
            this.diagnostic('metric_unencodable_dropped', metric.id);
        }
        if (!batch.length) continue;
        if (!this.canFlush) {
          disconnected = true;
          await store.releaseUnsent('metricOutputs', batch);
          break;
        }
        const uploadId = batch[0].uploadBatchId ?? batch[0].id;
        const request = encodeMetricBatch(batch, uploadId);
        this.inFlightMetrics.set(uploadId, batch);
        if (!this.options.send(request)) {
          this.inFlightMetrics.delete(uploadId);
          await store.releaseUnsent('metricOutputs', batch);
          this.diagnostic('metric_transport_backpressure', uploadId);
          break;
        }
      }
    } catch (error) {
      this.diagnostic('metric_upload_failed', String(error));
    } finally {
      this.flushingMetric = false;
      if (disconnected && this.canFlush) void this.flushMetric();
    }
  }

  async flushSankey(): Promise<void> {
    if (!this.canFlush || this.flushingSankey) return;
    this.flushingSankey = true;
    let disconnected = false;
    try {
      if (
        this.inFlightSankey &&
        (this.inFlightSankey.leaseUntilMs ?? 0) > Date.now()
      )
        return;
      this.inFlightSankey = undefined;
      const store = this.options.store();
      const output = await store.claimSankey(
        this.options.owner,
        Date.now(),
        this.leaseMs,
      );
      if (!output) return;
      if (!this.canFlush) {
        disconnected = true;
        await store.releaseUnsent('sankeyOutputs', [output]);
        return;
      }
      this.inFlightSankey = output;
      if (
        !this.options.send(
          create(ApiRequestSchema, {
            requestType: {
              case: 'sankeyIntent',
              value: create(SankeyIntentRequestSchema, {
                intentUuid: output.id,
                sankeyDiagramId: output.diagramId,
                pathId: output.pathId,
              }),
            },
          }),
        )
      ) {
        this.inFlightSankey = undefined;
        await store.releaseUnsent('sankeyOutputs', [output]);
        this.diagnostic('sankey_transport_backpressure', output.id);
      }
    } catch (error) {
      this.diagnostic('sankey_upload_failed', String(error));
    } finally {
      this.flushingSankey = false;
      if (disconnected && this.canFlush) void this.flushSankey();
    }
  }

  private sendSankeyPath(output: SankeyOutput): boolean {
    return this.options.send(
      create(ApiRequestSchema, {
        requestType: {
          case: 'sankeyPathUpload',
          value: create(SankeyPathUploadRequestSchema, {
            uploadUuid: output.id,
            id: output.diagramId,
            pathId: output.pathId,
            nodes: output.nodes.map((node) =>
              create(SankeyPathUploadRequest_NodeSchema, {
                extractedValue: node,
              }),
            ),
          }),
        },
      }),
    );
  }

  async flushIssues(): Promise<void> {
    const store = this.options.issueReportStore;
    if (!store || !this.canFlush || this.flushingIssue) return;
    const now = Date.now();
    if ((this.inFlightIssue?.report.leaseUntilMs ?? 0) > now) return;
    this.flushingIssue = true;
    let disconnected = false;
    this.inFlightIssue = undefined;
    try {
      const report = await store.claimIssueReport(now, this.leaseMs);
      if (!report) return;
      if (!this.canFlush) {
        disconnected = true;
        await store.releaseUnsent('issueReports', [report]);
        return;
      }
      this.inFlightIssue = { report, awaitingIntent: true };
      if (!this.sendIssue(report, true)) {
        this.inFlightIssue = undefined;
        await store.releaseUnsent('issueReports', [report]);
        this.diagnostic('issue_report_transport_backpressure', report.id);
      }
    } catch (error) {
      this.diagnostic('issue_report_upload_failed', String(error));
    } finally {
      this.flushingIssue = false;
      if (disconnected && this.canFlush) void this.flushIssues();
    }
  }

  private sendIssue(report: IssueReportOutput, intent: boolean): boolean {
    const metadata = Object.fromEntries(
      Object.entries(report.metadata).map(([key, value]) => [
        key,
        create(DataSchema, { dataType: { case: 'stringData', value } }),
      ]),
    );
    const common = {
      typeId: 'client_report',
      artifactId: report.id,
      sessionId: report.sessionId,
      time: create(TimestampSchema, {
        seconds: BigInt(Math.floor(report.timestampMs / 1000)),
        nanos: (report.timestampMs % 1000) * 1_000_000,
      }),
    };
    return this.options.send(
      create(ApiRequestSchema, {
        requestType: intent
          ? {
              case: 'artifactIntent',
              value: create(UploadArtifactIntentRequestSchema, {
                ...common,
                intentUuid: report.id,
                metadata,
              }),
            }
          : {
              case: 'artifactUpload',
              value: create(UploadArtifactRequestSchema, {
                ...common,
                uploadUuid: report.id,
                stateMetadata: metadata,
                contents: report.contents,
              }),
            },
      }),
    );
  }

  private async completeIssue(id: string, diagnostic: string): Promise<void> {
    const issue = this.inFlightIssue;
    await this.options.issueReportStore?.acknowledgeIssueReport(id);
    this.diagnostic(diagnostic, id);
    if (this.inFlightIssue === issue) this.inFlightIssue = undefined;
    await this.flushIssues();
  }

  private diagnostic(code: string, detail?: string): void {
    try {
      this.options.onDiagnostic?.(code, detail);
    } catch {
      /* Host callbacks cannot break delivery. */
    }
  }
}
