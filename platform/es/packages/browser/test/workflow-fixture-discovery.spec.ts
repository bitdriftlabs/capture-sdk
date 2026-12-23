// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('workflow fixture discovery', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'workflow-cases-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function load() {
    return JSON.parse(
      execFileSync(
        process.execPath,
        [join(__dirname, 'support/generate-workflow-fixtures.mjs')],
        {
          encoding: 'utf8',
          env: { ...process.env, CAPTURE_WEB_WORKFLOW_FIXTURE_DIR: directory },
          stdio: 'pipe',
        },
      ),
    );
  }

  const sample = {
    source: 'workflow::example',
    kind: 'workflow',
    workflowBytesBase64: 'CgA=',
    events: [{ message: 'hello', nowMs: 0, actions: [] }],
  };
  function write(name: string, id: string) {
    const fixture = { ...sample, id };
    writeFileSync(join(directory, name), JSON.stringify(fixture));
    return fixture;
  }

  it('discovers every case independently of its filename and test name', () => {
    const second = write('z.json', 'second');
    const first = write('a.json', 'first');
    writeFileSync(join(directory, 'readme.txt'), 'ignored');
    expect(load()).toEqual([first, second]);
  });

  it('rejects empty directories and duplicate identities', () => {
    expect(load).toThrow('No workflow fixtures');
    write('first.json', 'duplicate');
    write('second.json', 'duplicate');
    expect(load).toThrow('Duplicate workflow fixture: duplicate');
  });

  it('fails on malformed exports even when other cases are valid', () => {
    write('valid.json', 'valid');
    writeFileSync(
      join(directory, 'empty.json'),
      JSON.stringify({ ...sample, id: 'empty', events: [] }),
    );
    expect(load).toThrow('Invalid workflow fixture: empty');
  });
});
