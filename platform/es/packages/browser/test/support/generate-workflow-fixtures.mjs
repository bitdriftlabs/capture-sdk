// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Follow the native SDK's shared-core dependency.
const manifest = readFileSync(
  new URL('../../../../../../Cargo.toml', import.meta.url),
  'utf8',
);
const remote = 'https://github.com/bitdriftlabs/shared-core.git';
const dependency = manifest.match(/^bd-api\s*=\s*\{([^}]+)\}/m)?.[1];
const revision = dependency?.match(/\brev\s*=\s*"([a-f0-9]{40})"/)?.[1];
if (!revision || dependency.match(/\bgit\s*=\s*"([^"]+)"/)?.[1] !== remote)
  throw new Error('Expected a shared-core Git revision for bd-api in Cargo.toml');

const cacheRoot = fileURLToPath(
  new URL('../../../../cache/browser-workflow-fixtures/', import.meta.url),
);
const fixtureDir = join(cacheRoot, revision);
const cacheFile = join(fixtureDir, 'fixtures.json');

function validate(fixtures) {
  if (!Array.isArray(fixtures) || fixtures.length === 0)
    throw new Error('No workflow fixtures were exported');
  const ids = new Set();
  for (const fixture of fixtures) {
    const { id, kind, source } = fixture;
    const sequence = kind === 'workflow' || kind === 'inline-regex-flags';
    const steps = sequence ? fixture.events : fixture.steps;
    const configs =
      kind === 'config-replacement' || kind === 'sibling-replacement'
        ? [
            fixture.originalWorkflowBytesBase64,
            fixture.changedWorkflowBytesBase64,
          ]
        : [fixture.workflowBytesBase64];
    if (
      typeof id !== 'string' ||
      !id ||
      typeof kind !== 'string' ||
      !kind ||
      typeof source !== 'string' ||
      !source ||
      configs.some((bytes) => typeof bytes !== 'string' || !bytes) ||
      !Array.isArray(steps) ||
      !steps.length
    )
      throw new Error(`Invalid workflow fixture: ${id ?? source ?? 'unknown'}`);
    if (ids.has(id)) throw new Error(`Duplicate workflow fixture: ${id}`);
    ids.add(id);
  }
  return fixtures;
}

function discover(directory) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  return validate(
    files.map((name) =>
      JSON.parse(readFileSync(join(directory, name), 'utf8')),
    ),
  );
}

function run(command, args, cwd, env = process.env) {
  // Reserve stdout for the JSON read by Jest.
  execFileSync(command, args, { cwd, env, stdio: ['ignore', 2, 2] });
}

function gitOutput(directory, args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
}

function verifyCheckout(directory) {
  const actual = gitOutput(directory, ['rev-parse', 'HEAD']);
  if (actual !== revision) {
    throw new Error(
      `Expected shared-core ${revision}, found ${actual} in ${directory}`,
    );
  }
  if (
    gitOutput(directory, ['status', '--porcelain', '--ignore-submodules=none'])
  ) {
    throw new Error(`Shared-core checkout has local changes in ${directory}`);
  }
  const submodules = gitOutput(directory, [
    'submodule',
    'status',
    '--recursive',
  ]);
  if (/^[-+U]/m.test(submodules)) {
    throw new Error(
      `Initialize the pinned shared-core submodules in ${directory}`,
    );
  }
}

function generate() {
  mkdirSync(cacheRoot, { recursive: true });
  const output = mkdtempSync(join(cacheRoot, '.export-'));
  const localCheckout = process.env.CAPTURE_WEB_SHARED_CORE_DIR;
  let fetchedCheckout;
  try {
    let checkout;
    if (localCheckout) {
      checkout = resolve(localCheckout);
    } else {
      fetchedCheckout = mkdtempSync(join(tmpdir(), 'capture-shared-core-'));
      checkout = fetchedCheckout;
      run('git', ['init', '--quiet'], checkout);
      run(
        'git',
        ['fetch', '--quiet', '--no-tags', '--depth', '1', remote, revision],
        checkout,
      );
      run('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD'], checkout);
      run(
        'git',
        ['submodule', 'update', '--init', '--recursive', '--depth', '1'],
        checkout,
      );
    }
    verifyCheckout(checkout);
    const env = {
      ...process.env,
      SKIP_PROTO_GEN: '1',
      SKIP_FILE_GEN: '1',
      WORKFLOW_FIXTURE_DIR: output,
    };
    console.error(
      `Generating browser workflow fixtures from shared-core ${revision}`,
    );
    // Any native test can contribute a case, regardless of the test's name.
    run(
      'cargo',
      ['test', '--locked', '-p', 'bd-workflows', '--lib'],
      checkout,
      env,
    );
    const fixtures = discover(output);
    // Publish the complete set at once, even when two Jest runs miss the cache.
    mkdirSync(fixtureDir, { recursive: true });
    const bundle = join(output, 'bundle.tmp');
    writeFileSync(bundle, JSON.stringify({ revision, fixtures }));
    renameSync(bundle, cacheFile);
    return fixtures;
  } finally {
    rmSync(output, { recursive: true, force: true });
    if (fetchedCheckout)
      rmSync(fetchedCheckout, { recursive: true, force: true });
  }
}

export function workflowFixtures() {
  // Allow comparing a local Rust change before it has a SHA. Never mix these
  // files with the pinned cache.
  const local = process.env.CAPTURE_WEB_WORKFLOW_FIXTURE_DIR;
  if (local) return discover(local);
  try {
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (cached.revision === revision) return validate(cached.fixtures);
  } catch {
    // A cold or damaged cache is rebuilt from the verified checkout.
  }
  return generate();
}

export function generatedChainBytes() {
  const fixture = workflowFixtures().find(
    ({ id }) => id === 'native-generated-chain',
  );
  if (!fixture?.workflowBytesBase64)
    throw new Error('Missing generated-log chain workflow');
  return fixture.workflowBytesBase64;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--print-revision') console.log(revision);
  else process.stdout.write(JSON.stringify(workflowFixtures()));
}
