// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Compiles browser configuration patterns with JavaScript RegExp. Matchers and
 * saved-field extractors share a bounded cache and use Unicode pattern syntax.
 * Filter transforms use the same matching rules, while interpreting replacement
 * references in the format already delivered by the server.
 */

const MAX_PATTERN_LENGTH = 1024;
const MAX_CACHE_ENTRIES = 128;
const MAX_REPLACEMENTS = 1024;
const MAX_REPLACEMENT_OUTPUT_LENGTH = 262_144;
const patterns = new Map<string, RegExp>();
const captures = new Map<string, RegExp>();

function compile(pattern: string, flags: string): RegExp {
  if (pattern.length > MAX_PATTERN_LENGTH)
    throw new Error('browser regex pattern length exceeded');
  return new RegExp(pattern, flags);
}

function cachePattern(
  cache: Map<string, RegExp>,
  pattern: string,
  regex: RegExp,
): RegExp {
  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(pattern, regex);
  return regex;
}

export function compileBrowserRegex(pattern: string): RegExp {
  return (
    patterns.get(pattern) ??
    cachePattern(patterns, pattern, compile(pattern, 'u'))
  );
}

// The empty alternative lets us inspect capture slots without matching sample
// input. The wrapper is noncapturing, so it leaves group numbers unchanged.
function captureSlots(pattern: string): RegExpExecArray {
  return new RegExp(`(?:${pattern})|`, 'u').exec('')!;
}

export function compileRegexCapture(pattern: string): RegExp {
  const cached = captures.get(pattern);
  if (cached) return cached;
  const regex = compileBrowserRegex(pattern);
  if (captureSlots(pattern).length !== 2)
    throw new Error(
      'browser saved-field regex must contain exactly one capture group',
    );
  return cachePattern(captures, pattern, regex);
}

type ReplacementPart = string | number | { name: string };

function replacementParts(
  substitution: string,
  slots: RegExpExecArray,
): ReplacementPart[] {
  if (substitution.length > 1024)
    throw new Error('browser regex substitution length exceeded');
  const parts: ReplacementPart[] = [];
  const token = /\$\$|\$(?:\{([A-Za-z_]\w*|\d+)\}|([A-Za-z_]\w*|\d+))/y;
  let start = 0;
  for (
    let dollar = substitution.indexOf('$');
    dollar !== -1;
    dollar = substitution.indexOf('$', start)
  ) {
    if (dollar > start) parts.push(substitution.slice(start, dollar));
    token.lastIndex = dollar;
    const match = token.exec(substitution);
    if (!match)
      throw new Error('unsupported browser regex substitution reference');
    start = token.lastIndex;
    if (match[0] === '$$') {
      parts.push('$');
      continue;
    }
    const reference = match[1] ?? match[2]!;
    if (/^\d+$/.test(reference)) {
      if (reference.length > 6)
        throw new Error('unsupported browser regex substitution reference');
      parts.push(Number(reference));
    } else {
      if (!slots.groups || !(reference in slots.groups))
        throw new Error('unsupported browser regex substitution reference');
      parts.push({ name: reference });
    }
  }
  parts.push(substitution.slice(start));
  return parts;
}

export function compileRegexReplace(
  pattern: string,
  substitution: string,
): { replace(value: string): string } {
  const regex = compile(pattern, 'gu');
  const slots = captureSlots(pattern);
  if (slots.length > 33)
    throw new Error('browser filter regex capture limit exceeded');
  const parts = replacementParts(substitution, slots);
  return {
    replace(value) {
      const output: string[] = [];
      let cursor = 0;
      let replacements = 0;
      let length = 0;
      for (const match of value.matchAll(regex)) {
        if (++replacements > MAX_REPLACEMENTS)
          throw new Error('browser regex replacement limit exceeded');
        // A built-in RegExp match always has an index. The shared TS type
        // also covers custom matchAll implementations where it is optional.
        const index = match.index!;
        const prefix = value.slice(cursor, index);
        const replacement = parts
          .map((part) =>
            typeof part === 'string'
              ? part
              : ((typeof part === 'number'
                  ? match[part]
                  : match.groups?.[part.name]) ?? ''),
          )
          .join('');
        length += prefix.length + replacement.length;
        cursor = index + match[0].length;
        if (length > MAX_REPLACEMENT_OUTPUT_LENGTH)
          throw new Error('browser regex replacement output limit exceeded');
        output.push(prefix, replacement);
      }
      if (length + value.length - cursor > MAX_REPLACEMENT_OUTPUT_LENGTH)
        throw new Error('browser regex replacement output limit exceeded');
      output.push(value.slice(cursor));
      return output.join('');
    },
  };
}
