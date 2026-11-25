// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Verifies native browser pattern matching and saved-field extraction, and
 * checks that existing filter replacement references still expand correctly.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compileBrowserRegex,
  compileRegexCapture,
  compileRegexReplace,
} from '../src/browser-regex.js';

type CaptureCase = {
  id: string;
  pattern: string;
  candidate: string;
  capture: string | null;
};
type ReplacementCase = {
  id: string;
  pattern: string;
  candidate: string;
  substitution: string;
  replaced: string;
};

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures/native-regex-lite-reference.json'),
    'utf8',
  ),
) as { captureCases: CaptureCase[]; replaceCases: ReplacementCase[] };

// These cases use Rust inline flags or group names that are outside the shared
// baseline. Named groups using JavaScript's syntax are exercised separately.
const rustOnlyFixturePattern = (pattern: string) =>
  pattern.includes('(?i:') || pattern.includes('(?P<');

describe('WF-03 native browser regex matching', () => {
  it.each([
    ['foo(?=bar)', 'foobar', true],
    ['foo(?=bar)', 'foobaz', false],
    ['^(a)\\1$', 'aa', true],
    ['^\\p{L}+$', 'résumé', true],
    ['^a-#&~.*$', 'a-#&~b', true],
  ])('evaluates %s on %s', (pattern, candidate, expected) => {
    const regex = compileBrowserRegex(pattern);
    expect(regex.test(candidate)).toBe(expected);
    expect(regex.test(candidate)).toBe(expected);
  });

  it.each(['(?i)foo', '(?P<word>foo)', '[[:digit:]]+', '('])(
    'rejects invalid JavaScript Unicode syntax %s',
    (pattern) =>
      expect(() => compileBrowserRegex(pattern)).toThrow(SyntaxError),
  );
});

describe('WF-07 browser saved-field regex captures', () => {
  it.each(
    fixture.captureCases.filter(
      ({ pattern }) => !rustOnlyFixturePattern(pattern),
    ),
  )('$id: extracts the expected capture', ({ pattern, candidate, capture }) => {
    expect(compileRegexCapture(pattern).exec(candidate)?.[1]).toBe(
      capture ?? undefined,
    );
  });

  it.each(['none', '(a)(b)'])(
    'rejects %s without exactly one group',
    (pattern) => {
      expect(() => compileRegexCapture(pattern)).toThrow(
        'exactly one capture group',
      );
    },
  );
});

describe('LOG-07 filter replacement references', () => {
  it.each(
    fixture.replaceCases.filter(
      ({ pattern }) => !rustOnlyFixturePattern(pattern),
    ),
  )(
    '$id: expands references in the shared wire format',
    ({ pattern, substitution, candidate, replaced }) => {
      expect(
        compileRegexReplace(pattern, substitution).replace(candidate),
      ).toBe(replaced);
    },
  );

  it('expands a named wire reference with JavaScript named capture syntax', () => {
    expect(
      compileRegexReplace('(?<user>u\\d+)', 'user:${user}').replace('u42'),
    ).toBe('user:u42');
  });

  it.each(['$name', '$1000000', '${bad-name}', '${unclosed'])(
    'rejects unsupported capture reference %s',
    (substitution) =>
      expect(() => compileRegexReplace('(secret)', substitution)).toThrow(),
  );
});
