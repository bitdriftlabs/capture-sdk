import { execFileSync } from 'node:child_process';
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [kind] = process.argv.slice(2);
if (kind && kind !== 'protobuf' && kind !== 'flatbuffers')
  throw new Error(`Unknown browser binding type: ${kind}`);

const workspace = fileURLToPath(new URL('../', import.meta.url));
const outputPath = 'packages/browser/src/generated';
const issueReportPath = 'issue-report';
const protobufFiles = '{bitdrift_public,validate}/**/*_pb.ts';
const issueReportFiles = `${issueReportPath}/**/*.ts`;
const submodules = execFileSync(
  'git',
  ['submodule', 'status', '--recursive', '--', 'api'],
  { cwd: workspace, encoding: 'utf8' },
);
if (!submodules.trim() || /^[+\-U]/m.test(submodules)) {
  throw new Error(
    'Initialize the pinned API checkout from the repository root with git submodule update --init --recursive platform/es/api',
  );
}

function normalize(staged, issueReports = false) {
  execFileSync(
    process.execPath,
    [
      'scripts/normalize-browser-protos.mjs',
      ...(issueReports
        ? ['--issue-reports', join(staged, issueReportPath)]
        : [staged]),
    ],
    { cwd: workspace, stdio: 'inherit' },
  );
}

function publish(staged, pattern) {
  const files = new Set(globSync(pattern, { cwd: staged }));
  if (!files.size)
    throw new Error(`No browser bindings generated for ${pattern}`);

  const output = join(workspace, outputPath);
  for (const file of files) {
    const source = join(staged, file);
    const target = join(output, file);
    if (existsSync(target) && readFileSync(target).equals(readFileSync(source)))
      continue;
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
  }
  for (const oldFile of globSync(pattern, { cwd: output })) {
    if (!files.has(oldFile)) rmSync(join(output, oldFile), { force: true });
  }
}

function generateIssueReports(staged) {
  // Keep the compiler version aligned with the browser's FlatBuffers runtime.
  const { dependencies } = JSON.parse(
    readFileSync(join(workspace, 'packages/browser/package.json'), 'utf8'),
  );
  const expected = `flatc version ${dependencies.flatbuffers}`;
  let actual;
  try {
    actual = execFileSync('flatc', ['--version'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(
      `Install flatc ${dependencies.flatbuffers} and add it to PATH`,
    );
  }
  if (actual !== expected)
    throw new Error(`Expected ${expected}, got ${actual}`);

  execFileSync(
    'flatc',
    [
      '--ts',
      '--ts-flat-files',
      '-I',
      'api/src',
      '-o',
      join(staged, issueReportPath),
      'api/src/bitdrift_public/fbs/issue-reporting/v1/report.fbs',
    ],
    { cwd: workspace, stdio: 'inherit' },
  );
  normalize(staged, true);
}

const cache = join(workspace, 'cache');
mkdirSync(cache, { recursive: true });
const temporary = mkdtempSync(join(cache, 'browser-bindings-'));
const staged = join(temporary, outputPath);
try {
  if (kind !== 'protobuf') generateIssueReports(staged);
  if (kind !== 'flatbuffers') {
    execFileSync(
      'buf',
      [
        'generate',
        'api',
        '--path=api/src/bitdrift_public/protobuf/workflow/v1/workflow.proto',
        '--path=api/src/bitdrift_public/protobuf/client/v1/api.proto',
        '--include-imports',
        '--output',
        temporary,
      ],
      { cwd: workspace, stdio: 'inherit' },
    );
    normalize(staged);
    publish(staged, protobufFiles);
  }
  if (kind !== 'protobuf') publish(staged, issueReportFiles);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
