// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

export type ReplacementPart = string | number | { name: string };

export type RegexRequest =
  | { kind: 'test'; pattern: string; value: string }
  | { kind: 'capture'; pattern: string; value: string }
  | {
      kind: 'replace';
      pattern: string;
      value: string;
      parts: ReplacementPart[];
    };
export type RegexResult = boolean | string | undefined;

// The worker loads this factory from either SDK bundle. All dependencies must
// stay inside the factory so the worker source also works in script-tag builds.
export function createRegexEvaluator() {
  const cache = new Map<string, RegExp>();
  return (request: RegexRequest): RegexResult => {
    const { pattern, value, kind } = request;
    const flags = kind === 'replace' ? 'gu' : 'u';
    const key = flags + ':' + pattern;
    let regex = cache.get(key);
    if (!regex) {
      regex = new RegExp(pattern, flags);
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, regex);
    }
    if (kind === 'test') return regex.test(value);
    if (kind === 'capture') return regex.exec(value)?.[1];
    const output: string[] = [];
    let cursor = 0;
    let replacements = 0;
    let length = 0;
    for (const match of value.matchAll(regex)) {
      if (++replacements > 1024)
        throw new Error('browser regex replacement limit exceeded');
      const index = match.index!;
      const prefix = value.slice(cursor, index);
      length += prefix.length;
      output.push(prefix);
      if (length > 262_144)
        throw new Error('browser regex replacement output limit exceeded');
      for (const part of request.parts) {
        const segment =
          typeof part === 'string'
            ? part
            : ((typeof part === 'number'
                ? match[part]
                : match.groups?.[part.name]) ?? '');
        length += segment.length;
        if (length > 262_144)
          throw new Error('browser regex replacement output limit exceeded');
        if (segment.length) output.push(segment);
      }
      cursor = index + match[0].length;
    }
    if (length + value.length - cursor > 262_144)
      throw new Error('browser regex replacement output limit exceeded');
    output.push(value.slice(cursor));
    return output.join('');
  };
}

interface RegexWorkerScope {
  onmessage: ((event: MessageEvent<RegexRequest>) => void) | null;
  postMessage(
    message: { result: RegexResult } | { error: true } | { ready: true },
  ): void;
}

export function installRegexWorker(
  evaluate: (request: RegexRequest) => RegexResult,
  scope: RegexWorkerScope,
): void {
  scope.onmessage = ({ data }) => {
    try {
      scope.postMessage({ result: evaluate(data) });
    } catch {
      scope.postMessage({ error: true });
    }
  };
  scope.postMessage({ ready: true });
}
