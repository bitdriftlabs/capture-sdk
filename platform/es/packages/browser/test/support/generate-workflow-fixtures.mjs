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
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(
  readFileSync(
    new URL('../fixtures/shared-core-exports.json', import.meta.url),
    'utf8',
  ),
);
const { revision, exports: fixtureExports } = manifest;
if (!/^[a-f0-9]{40}$/.test(revision)) {
  throw new Error('The shared-core fixture revision must be a full commit SHA');
}
const filenames = Object.keys(fixtureExports);
const cacheRoot = fileURLToPath(
  new URL('../../../../cache/browser-workflow-fixtures/', import.meta.url),
);
const fixtureDir = join(cacheRoot, revision);
const remote = 'https://github.com/bitdriftlabs/shared-core.git';

function invalidFixtures(directory) {
  return filenames.filter((name) => {
    try {
      const data = JSON.parse(readFileSync(join(directory, name), 'utf8'));
      return typeof data?.source !== 'string';
    } catch {
      return true;
    }
  });
}

function run(command, args, cwd, env = process.env) {
  // Only the cache directory goes to stdout for the Jest caller.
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
    const env = { ...process.env, SKIP_PROTO_GEN: '1', SKIP_FILE_GEN: '1' };
    for (const [name, variable] of Object.entries(fixtureExports)) {
      env[variable] = join(output, name);
    }
    console.error(
      `Generating browser workflow fixtures from shared-core ${revision}`,
    );
    run(
      'cargo',
      ['test', '--locked', '-p', 'bd-workflows', '--lib', 'export_browser_'],
      checkout,
      env,
    );
    const invalid = invalidFixtures(output);
    if (invalid.length) {
      throw new Error(
        `Shared-core ${revision} did not export valid fixtures: ${invalid.join(', ')}`,
      );
    }

    mkdirSync(fixtureDir, { recursive: true });
    // Readers check the whole set. Atomic file replacement also lets two
    // callers safely populate the same revision concurrently.
    for (const name of filenames) {
      renameSync(join(output, name), join(fixtureDir, name));
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
    if (fetchedCheckout)
      rmSync(fetchedCheckout, { recursive: true, force: true });
  }
}

if (invalidFixtures(fixtureDir).length) generate();
console.log(fixtureDir);
