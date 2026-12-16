import { build } from 'esbuild';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

function sizes(bytes) {
  return {
    minifiedBytes: bytes.length,
    gzipBytes: gzipSync(bytes, { level: 9 }).length,
    brotliBytes: brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

async function bundle(entry, format = 'esm') {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format,
    globalName: format === 'iife' ? 'BitdriftCapture' : undefined,
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  return {
    ...sizes(result.outputFiles[0].contents),
    inputs: Object.values(result.metafile.outputs)[0].inputs,
  };
}

function group(path) {
  if (path.includes('/generated/issue-report/')) return 'generatedIssueReports';
  if (path.includes('/generated/')) return 'generatedProtos';
  if (path.startsWith('node_modules/@bufbuild/protobuf/'))
    return 'protobufRuntime';
  if (path.startsWith('node_modules/flatbuffers/')) return 'flatbuffersRuntime';
  if (path.startsWith('node_modules/')) return 'otherDependencies';
  if (
    /\/src\/(workflow|browser-regex|version|json-path|metric-value|generated-log)/.test(
      path,
    )
  )
    return 'workflow';
  if (path.includes('/src/storage')) return 'storage';
  if (/\/src\/(transport|upload|wire)/.test(path)) return 'transport';
  if (path.includes('/src/session')) return 'sessions';
  if (path.includes('/src/buffer-config')) return 'bufferRouting';
  if (path.includes('/src/filter-config')) return 'filtering';
  return 'core';
}

const full = await bundle('packages/browser/src/index.ts');
const script = await bundle('packages/browser/src/index.ts', 'iife');
const minifiedContributionBytes = {};
for (const [path, input] of Object.entries(full.inputs)) {
  const name = group(path);
  minifiedContributionBytes[name] =
    (minifiedContributionBytes[name] ?? 0) + input.bytesInOutput;
}

const entries = {
  workflow: 'packages/browser/src/workflow.ts',
  workflowProto: 'packages/browser/src/workflow-proto.ts',
  storage: 'packages/browser/src/storage.ts',
  transport: 'packages/browser/src/transport.ts',
  uploader: 'packages/browser/src/upload.ts',
  wire: 'packages/browser/src/wire.ts',
  sessions: 'packages/browser/src/session.ts',
  bufferRouting: 'packages/browser/src/buffer-config.ts',
  filtering: 'packages/browser/src/filter-config.ts',
};
const standaloneSubsystems = {};
for (const [name, entry] of Object.entries(entries)) {
  const { inputs, ...compressed } = await bundle(entry);
  standaloneSubsystems[name] = compressed;
}

console.log(
  JSON.stringify(
    {
      fullBundle: {
        minifiedBytes: full.minifiedBytes,
        gzipBytes: full.gzipBytes,
        brotliBytes: full.brotliBytes,
      },
      scriptBundle: {
        minifiedBytes: script.minifiedBytes,
        gzipBytes: script.gzipBytes,
        brotliBytes: script.brotliBytes,
      },
      minifiedContributionBytes,
      standaloneSubsystems,
      note: 'Standalone subsystem bundles include shared dependencies; their compressed sizes are not additive.',
    },
    null,
    2,
  ),
);
