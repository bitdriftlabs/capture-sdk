// Verify the distributable package from an isolated, offline consumer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const temporary = mkdtempSync(join(tmpdir(), 'capture-browser-consumer-'));
const cache = join(temporary, 'npm-cache');
const consumer = join(temporary, 'consumer');
mkdirSync(consumer);

function npm(args, cwd) {
  return execFileSync('npm', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: cache },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function pack(directory) {
  const [result] = JSON.parse(
    npm(
      ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary],
      directory,
    ),
  );
  return { ...result, archive: join(temporary, result.filename) };
}

try {
  const script = readFileSync(
    join(root, 'packages/browser/dist/browser.global.js'),
    'utf8',
  );
  const scriptGlobals = { TextDecoder, TextEncoder };
  runInNewContext(script, scriptGlobals, { filename: 'browser.global.js' });
  assert.equal(typeof scriptGlobals.BitdriftCapture.initialize, 'function');

  const sdk = pack(join(root, 'packages/browser'));
  const protobuf = pack(join(root, 'node_modules/@bufbuild/protobuf'));
  const flatbuffers = pack(join(root, 'node_modules/flatbuffers'));
  const paths = new Set(sdk.files.map((file) => file.path));
  for (const required of [
    'LICENSE',
    'README.md',
    'package.json',
    'dist/browser.js',
    'dist/browser.regex-worker.js',
    'dist/index.d.ts',
  ])
    assert(paths.has(required), `missing package file: ${required}`);
  assert(
    sdk.files.every(
      (file) =>
        ['LICENSE', 'README.md', 'package.json'].includes(file.path) ||
        file.path.startsWith('dist/'),
    ),
    'package contains development-only files',
  );
  assert.deepEqual(
    sdk.files
      .filter((file) => file.path.endsWith('.js'))
      .map((file) => file.path),
    ['dist/browser.js', 'dist/browser.regex-worker.js'],
    'npm package must ship the SDK bundle and the standalone worker',
  );

  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module' }),
  );
  npm(
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      sdk.archive,
      protobuf.archive,
      flatbuffers.archive,
    ],
    consumer,
  );

  writeFileSync(
    join(consumer, 'smoke.mjs'),
    `import assert from 'node:assert/strict';
import { initialize, WorkflowProto, BROWSER_SDK_VERSION } from '@bitdrift/browser';
assert.equal(typeof initialize, 'function');
assert.equal(typeof WorkflowProto.WorkflowsConfigurationSchema, 'object');
assert.equal(typeof BROWSER_SDK_VERSION, 'string');
assert.equal(typeof window, 'undefined');
`,
  );
  execFileSync(process.execPath, [join(consumer, 'smoke.mjs')], {
    cwd: consumer,
    stdio: 'pipe',
  });

  writeFileSync(
    join(consumer, 'smoke.ts'),
    `import { initialize, WorkflowProto, type CommandHandler, type WorkflowsConfiguration } from '@bitdrift/browser';
const schema = WorkflowProto.WorkflowsConfigurationSchema;
const configuration: WorkflowsConfiguration | undefined = undefined;
const handler: CommandHandler = ({ arguments: args }) => ({ fields: { key: String(args.key) } });
void [initialize, schema, configuration, handler];
`,
  );
  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2020',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2020', 'DOM'],
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      files: ['smoke.ts'],
    }),
  );
  execFileSync(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      join(consumer, 'tsconfig.json'),
    ],
    {
      cwd: consumer,
      stdio: 'pipe',
    },
  );
  const installed = JSON.parse(
    readFileSync(join(consumer, 'node_modules/@bitdrift/browser/package.json')),
  );
  assert.equal(installed.dependencies['@bufbuild/protobuf'], '2.11.0');
  process.stdout.write(
    `Classic script global, isolated consumer import, and TypeScript compile passed (${sdk.files.length} package files, ${sdk.size} compressed bytes).\n`,
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
