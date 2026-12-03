// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { Builder } from 'flatbuffers';
import { Data } from './generated/issue-report/bitdrift-public/fbs/common/v1/data.js';
import { Field } from './generated/issue-report/bitdrift-public/fbs/common/v1/field.js';
import { StringData } from './generated/issue-report/bitdrift-public/fbs/common/v1/string-data.js';
import { AppMetrics } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/app-metrics.js';
import { DeviceMetrics } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/device-metrics.js';
import { Error as ReportError } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/error.js';
import { Frame } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/frame.js';
import { FrameStatus } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/frame-status.js';
import { FrameType } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/frame-type.js';
import { Platform } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/platform.js';
import { Report } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/report.js';
import { ReportType } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/report-type.js';
import { SDKInfo } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/sdkinfo.js';
import { SourceFile } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/source-file.js';
import { Timestamp } from './generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/timestamp.js';
import type { Fields, IssueReportOutput } from './types.js';

export interface IssueLocation {
  path: string;
  line: number;
  column: number;
}

function stackFrames(stack: string): Array<IssueLocation & { name: string }> {
  const frames: Array<IssueLocation & { name: string }> = [];
  for (const row of stack.slice(0, 16_384).split('\n')) {
    const v8 = /^\s*at (?:(.*?) \((.*)\)|(.*))$/.exec(row);
    const gecko = v8 ? null : /^(.*?)@(.*)$/.exec(row);
    const location = v8?.[2] ?? v8?.[3] ?? gecko?.[2];
    const coordinates = /^(.*):(\d{1,10}):(\d{1,10})$/.exec(location ?? '');
    if (!coordinates) continue;
    frames.push({
      name: v8?.[1] || gecko?.[1] || '<anonymous>',
      path: coordinates[1],
      line: Number(coordinates[2]),
      column: Number(coordinates[3]),
    });
    if (frames.length === 32) break;
  }
  return frames;
}

export function buildIssueReport(
  error: unknown,
  fields: Fields,
  context: {
    appId: string;
    appVersion: string;
    buildId: string;
    sdkVersion: string;
    sessionId: string;
    timestampMs: number;
  },
  fallbackFrame?: IssueLocation,
): IssueReportOutput {
  const candidate =
    error !== null && typeof error === 'object'
      ? (error as Partial<Error>)
      : {};
  const name =
    (typeof candidate.name === 'string' && candidate.name) || 'Error';
  const message =
    typeof candidate.message === 'string'
      ? candidate.message
      : typeof error === 'string'
        ? error
        : 'Non-Error exception';
  const frames = stackFrames(
    typeof candidate.stack === 'string' ? candidate.stack : '',
  );
  if (!frames.length && fallbackFrame?.path)
    frames.push({ ...fallbackFrame, name: '<anonymous>' });
  const metadata = Object.fromEntries(
    Object.entries(fields)
      .filter(
        ([key, value]) =>
          key && ['string', 'number', 'boolean'].includes(typeof value),
      )
      .slice(0, 24)
      .map(([key, value]) => [key.slice(0, 80), String(value).slice(0, 500)]),
  );
  metadata.app_id = context.appId.slice(0, 256);
  metadata.app_version = context.appVersion.slice(0, 128);
  metadata._app_version_code = context.buildId.slice(0, 128);

  const builder = new Builder(1024);
  const errorName = builder.createString(name.slice(0, 128));
  const errorReason = builder.createString(message.slice(0, 2048));
  const stackTrace = ReportError.createStackTraceVector(
    builder,
    frames.map((frame) => {
      const path = builder.createString(
        frame.path.replace(/[?#].*$/, '').slice(0, 500),
      );
      const symbol = builder.createString(frame.name.slice(0, 256));
      const source = SourceFile.createSourceFile(
        builder,
        path,
        BigInt(frame.line),
        BigInt(frame.column),
        0,
      );
      Frame.startFrame(builder);
      Frame.addType(builder, FrameType.JavaScript);
      Frame.addSymbolName(builder, symbol);
      Frame.addSymbolicatedName(builder, symbol);
      Frame.addSourceFile(builder, source);
      Frame.addFrameStatus(builder, FrameStatus.Symbolicated);
      return Frame.endFrame(builder);
    }),
  );
  ReportError.startError(builder);
  ReportError.addName(builder, errorName);
  ReportError.addReason(builder, errorReason);
  ReportError.addStackTrace(builder, stackTrace);
  const errors = Report.createErrorsVector(builder, [
    ReportError.endError(builder),
  ]);
  const reportFields = Report.createFieldsVector(
    builder,
    Object.entries(metadata).map(([key, value]) =>
      Field.createField(
        builder,
        builder.createString(key),
        Data.string_data,
        StringData.createStringData(builder, builder.createString(value)),
      ),
    ),
  );

  const appId = builder.createString(metadata.app_id);
  const version = builder.createString(metadata.app_version);
  AppMetrics.startAppMetrics(builder);
  AppMetrics.addAppId(builder, appId);
  AppMetrics.addVersion(builder, version);
  const app = AppMetrics.endAppMetrics(builder);

  DeviceMetrics.startDeviceMetrics(builder);
  DeviceMetrics.addTime(
    builder,
    Timestamp.createTimestamp(
      builder,
      BigInt(Math.floor(context.timestampMs / 1000)),
      (context.timestampMs % 1000) * 1_000_000,
    ),
  );
  // Matches the Web preview's platform during MUX negotiation.
  DeviceMetrics.addPlatform(builder, Platform.Android);
  const device = DeviceMetrics.endDeviceMetrics(builder);
  const sdk = SDKInfo.createSDKInfo(
    builder,
    builder.createString('io.bitdrift.capture-browser'),
    builder.createString(context.sdkVersion),
  );

  Report.startReport(builder);
  Report.addSdk(builder, sdk);
  Report.addType(builder, ReportType.JavaScriptNonFatalError);
  Report.addAppMetrics(builder, app);
  Report.addDeviceMetrics(builder, device);
  Report.addErrors(builder, errors);
  Report.addFields(builder, reportFields);
  Report.finishReportBuffer(builder, Report.endReport(builder));
  return {
    id: crypto.randomUUID(),
    contents: builder.asUint8Array(),
    metadata,
    sessionId: context.sessionId,
    timestampMs: context.timestampMs,
  };
}
