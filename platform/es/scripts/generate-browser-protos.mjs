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

const workspace = fileURLToPath(new URL('../', import.meta.url));
const outputPath = 'packages/browser/src/generated';
const output = join(workspace, outputPath);
const compiledFiles = '{bitdrift_public,validate}/**/*_pb.ts';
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

const cache = join(workspace, 'cache');
mkdirSync(cache, { recursive: true });
const temporary = mkdtempSync(join(cache, 'browser-protos-'));
try {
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

  const staged = join(temporary, outputPath);
  execFileSync(
    process.execPath,
    ['scripts/normalize-browser-protos.mjs', staged],
    { cwd: workspace, stdio: 'inherit' },
  );
  const files = new Set(globSync(compiledFiles, { cwd: staged }));
  if (!files.size)
    throw new Error('No browser protobuf bindings were generated');

  for (const file of files) {
    const source = join(staged, file);
    const target = join(output, file);
    if (existsSync(target) && readFileSync(target).equals(readFileSync(source)))
      continue;
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
  }
  for (const oldFile of globSync(compiledFiles, { cwd: output })) {
    if (!files.has(oldFile)) rmSync(join(output, oldFile), { force: true });
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
