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
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// The npm workspace sits outside Bazel's dependency graph. Use the same
// repository declaration without requiring Bazel to be installed.
const moduleFile = readFileSync(
  new URL('../../../MODULE.bazel', import.meta.url),
  'utf8',
);
const repositories = moduleFile.match(/^new_git_repository\([^)]*\)/gm) ?? [];
const api = repositories.find((block) =>
  /^\s*name\s*=\s*"bitdrift_api"/m.test(block),
);
const revision = api?.match(/^\s*commit\s*=\s*"([a-f0-9]{40})"/m)?.[1];
const remote = api?.match(/^\s*remote\s*=\s*"([^"]+)"/m)?.[1];
if (!revision || remote !== 'https://github.com/bitdriftlabs/api.git')
  throw new Error(
    'Expected a pinned bitdrift_api Git repository in MODULE.bazel',
  );

const [kind] = process.argv.slice(2);
if (kind === '--print-api-revision') {
  console.log(revision);
  process.exit(0);
}
if (kind && kind !== 'protobuf' && kind !== 'flatbuffers')
  throw new Error(`Unknown browser binding type: ${kind}`);

const workspace = fileURLToPath(new URL('../', import.meta.url));
const outputPath = 'packages/browser/src/generated';
const issueReportPath = 'issue-report';
const protobufFiles = '{bitdrift_public,validate}/**/*_pb.ts';
const issueReportFiles = `${issueReportPath}/**/*.ts`;
const cache = join(workspace, 'cache');
const apiRoot = join(cache, 'browser-api');
const checkoutPath = join(apiRoot, revision);
const apiPath = relative(workspace, checkoutPath);

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function verifyApi(directory) {
  const submodules = git(directory, 'submodule', 'status', '--recursive');
  if (
    git(directory, 'rev-parse', 'HEAD').trim() !== revision ||
    !submodules.trim() ||
    /^[+\-U]/m.test(submodules) ||
    git(directory, 'status', '--porcelain', '--ignore-submodules=none')
  ) {
    throw new Error(
      `Expected a clean API checkout at ${revision}. Delete ${directory} and retry.`,
    );
  }
}

function prepareApi() {
  if (existsSync(checkoutPath)) return verifyApi(checkoutPath);

  // Concurrent build/test processes must never see a partial checkout.
  mkdirSync(apiRoot, { recursive: true });
  const checkout = mkdtempSync(join(apiRoot, '.fetch-'));
  try {
    git(checkout, 'init', '--quiet');
    git(
      checkout,
      'fetch',
      '--quiet',
      '--depth=1',
      '--no-tags',
      remote,
      revision,
    );
    git(checkout, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
    git(checkout, 'submodule', 'update', '--init', '--recursive', '--depth=1');
    verifyApi(checkout);
    try {
      renameSync(checkout, checkoutPath);
    } catch (error) {
      if (!existsSync(checkoutPath)) throw error;
      verifyApi(checkoutPath);
    }
  } finally {
    rmSync(checkout, { force: true, recursive: true });
  }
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
      join(apiPath, 'src'),
      '-o',
      join(staged, issueReportPath),
      join(apiPath, 'src/bitdrift_public/fbs/issue-reporting/v1/report.fbs'),
    ],
    { cwd: workspace, stdio: 'inherit' },
  );
  normalize(staged, true);
}

prepareApi();
const temporary = mkdtempSync(join(cache, 'browser-bindings-'));
const staged = join(temporary, outputPath);
try {
  if (kind !== 'protobuf') generateIssueReports(staged);
  if (kind !== 'flatbuffers') {
    execFileSync(
      'buf',
      [
        'generate',
        apiPath,
        '--path',
        join(
          apiPath,
          'src/bitdrift_public/protobuf/workflow/v1/workflow.proto',
        ),
        '--path',
        join(apiPath, 'src/bitdrift_public/protobuf/client/v1/api.proto'),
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
