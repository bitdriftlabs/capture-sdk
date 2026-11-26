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
  return new RegExp(`|(?:${pattern})`, 'u').exec('')!;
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

type RegexRequest =
  | { kind: 'test'; pattern: string; value: string }
  | { kind: 'capture'; pattern: string; value: string }
  | {
      kind: 'replace';
      pattern: string;
      value: string;
      parts: ReplacementPart[];
    };
type RegexResult = boolean | string | undefined;
export type RegexEvaluation<T> = Generator<RegexRequest, T, RegexResult>;

// The worker loads this factory from either SDK bundle. All dependencies must
// stay inside the factory so the worker source also works in script-tag builds.
function createRegexEvaluator() {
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

const executeRegex = createRegexEvaluator();

export function finishRegex<T>(evaluation: RegexEvaluation<T>): T {
  let step = evaluation.next();
  while (!step.done) step = evaluation.next(executeRegex(step.value));
  return step.value;
}

export function* regexTest(
  pattern: string,
  value: string,
): RegexEvaluation<boolean> {
  return (yield { kind: 'test', pattern, value }) === true;
}

export function* regexCapture(
  pattern: string,
  value: string,
): RegexEvaluation<string | undefined> {
  return (yield { kind: 'capture', pattern, value }) as string | undefined;
}

export function compileRegexReplace(pattern: string, substitution: string) {
  compile(pattern, 'gu');
  const slots = captureSlots(pattern);
  if (slots.length > 33)
    throw new Error('browser filter regex capture limit exceeded');
  const parts = replacementParts(substitution, slots);
  function* evaluate(value: string): RegexEvaluation<string> {
    return (yield { kind: 'replace', pattern, value, parts }) as string;
  }
  return { evaluate, replace: (value: string) => finishRegex(evaluate(value)) };
}

/** Only the SDK's worker executes configured regexes in the host-page pipeline. */
export class RegexWorker {
  private worker?: Worker;
  private workerUrl?: string;
  private cancel?: (error: Error) => void;
  private disabled = false;
  private closed = false;
  private readonly disabledPatterns = new Set<string>();

  evaluation() {
    let remaining = 512;
    let elapsed = 0;
    return async <T>(evaluation: RegexEvaluation<T>): Promise<T> => {
      let step = evaluation.next();
      while (!step.done) {
        const request = step.value;
        if (
          --remaining < 0 ||
          elapsed >= 250 ||
          request.value.length > 262_144 ||
          request.pattern.length > MAX_PATTERN_LENGTH
        )
          throw new Error('browser regex evaluation budget exceeded');
        const start = performance.now();
        const deadline = this.worker ? 50 : 150;
        const result = await this.run(
          request,
          Math.min(deadline, 250 - elapsed),
        );
        elapsed += performance.now() - start;
        step = evaluation.next(result);
      }
      return step.value;
    };
  }

  private run(request: RegexRequest, timeoutMs: number): Promise<RegexResult> {
    if (
      this.closed ||
      this.disabled ||
      this.disabledPatterns.has(request.pattern)
    )
      return Promise.reject(new Error('browser regex worker unavailable'));
    let worker: Worker;
    try {
      if (!this.worker) {
        const source = `const evaluate = (${createRegexEvaluator.toString()})();
          self.onmessage = ({ data }) => {
            try { self.postMessage({ result: evaluate(data) }); }
            catch { self.postMessage({ error: true }); }
          };`;
        this.workerUrl = URL.createObjectURL(
          new Blob([source], { type: 'text/javascript' }),
        );
        this.worker = new Worker(this.workerUrl);
      }
      worker = this.worker;
    } catch {
      this.disabled = true;
      this.releaseWorkerUrl();
      return Promise.reject(new Error('could not start browser regex worker'));
    }
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.releaseWorkerUrl();
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        this.cancel = undefined;
      };
      const fail = (error: Error) => {
        finish();
        worker.terminate();
        this.worker = undefined;
        reject(error);
      };
      const timer = setTimeout(() => {
        if (this.disabledPatterns.size < 128)
          this.disabledPatterns.add(request.pattern);
        else this.disabled = true;
        fail(new Error('browser regex worker timed out'));
      }, timeoutMs);
      this.cancel = fail;
      worker.onmessage = ({ data }) => {
        finish();
        if (data.error) reject(new Error('browser regex evaluation failed'));
        else resolve(data.result);
      };
      worker.onerror = (event) => {
        // A worker startup failure can be caused by the page's CSP.
        event.preventDefault();
        this.disabled = true;
        fail(new Error('browser regex worker failed'));
      };
      worker.onmessageerror = () =>
        fail(new Error('browser regex worker response failed'));
      try {
        worker.postMessage(request);
      } catch {
        fail(new Error('browser regex worker request failed'));
      }
    });
  }

  private releaseWorkerUrl(): void {
    if (this.workerUrl) URL.revokeObjectURL(this.workerUrl);
    this.workerUrl = undefined;
  }

  close(): void {
    this.closed = true;
    this.cancel?.(new Error('browser regex worker closed'));
    this.worker?.terminate();
    this.worker = undefined;
  }
}
