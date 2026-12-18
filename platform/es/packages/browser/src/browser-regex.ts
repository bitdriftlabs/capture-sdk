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
 * references in the format already delivered by the server. The SDK evaluates
 * configured patterns in a time-limited Web Worker to keep the page responsive.
 */

import {
  createRegexEvaluator,
  installRegexWorker,
  type RegexRequest,
  type RegexResult,
  type ReplacementPart,
} from './regex-evaluator.js';

const MAX_PATTERN_LENGTH = 1024;
const MAX_CACHE_ENTRIES = 128;
const patterns = new Map<string, RegExp>();
const captures = new Map<string, RegExp>();

function compile(pattern: string, flags: string): RegExp {
  if (pattern.length > MAX_PATTERN_LENGTH)
    throw new RegexEvaluationError('browser regex pattern length exceeded');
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

function replacementParts(
  substitution: string,
  slots: RegExpExecArray,
): ReplacementPart[] {
  if (substitution.length > 1024)
    throw new RegexEvaluationError(
      'browser regex substitution length exceeded',
    );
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

export type RegexEvaluation<T> = Generator<RegexRequest, T, RegexResult>;

export class RegexEvaluationError extends Error {}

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
  private retryStartupAt = 0;
  private closed = false;
  private readonly disabledPatterns = new Set<string>();

  constructor(private readonly externalUrl?: string) {}

  evaluation() {
    let remaining = 512;
    let elapsed = 0;
    return async <T>(evaluation: RegexEvaluation<T>): Promise<T> => {
      let step = evaluation.next();
      while (!step.done) {
        const request = step.value;
        let result: RegexResult;
        try {
          if (
            --remaining < 0 ||
            elapsed >= 250 ||
            request.value.length > 262_144 ||
            request.pattern.length > MAX_PATTERN_LENGTH
          )
            throw new RegexEvaluationError(
              'browser regex evaluation budget exceeded',
            );
          if (
            this.closed ||
            this.disabled ||
            this.disabledPatterns.has(request.pattern)
          )
            throw new RegexEvaluationError('browser regex worker unavailable');
          const worker = this.worker ?? (await this.open());
          if (this.closed)
            throw new RegexEvaluationError('browser regex worker closed');
          const start = performance.now();
          try {
            result = await this.run(worker, request, 250 - elapsed);
          } finally {
            elapsed += performance.now() - start;
          }
        } catch (error) {
          // Deliver failure at the suspended matcher so its caller can abandon
          // the whole decision, including any enclosing negation.
          step = evaluation.throw(error);
          continue;
        }
        step = evaluation.next(result);
      }
      return step.value;
    };
  }

  private async open(): Promise<Worker> {
    if (performance.now() < this.retryStartupAt)
      throw new RegexEvaluationError(
        'browser regex worker startup is cooling down',
      );
    let worker: Worker;
    try {
      if (this.externalUrl !== undefined) {
        const url = new URL(this.externalUrl, window.location.href);
        if (
          url.origin !== window.location.origin ||
          !['http:', 'https:'].includes(url.protocol)
        )
          throw new Error('regex worker URL must be same-origin');
        worker = new Worker(url);
      } else {
        const source = `(${installRegexWorker.toString()})((
            ${createRegexEvaluator.toString()})(), self);`;
        this.workerUrl = URL.createObjectURL(
          new Blob([source], { type: 'text/javascript' }),
        );
        worker = new Worker(this.workerUrl);
      }
    } catch {
      this.disabled = true;
      this.releaseWorkerUrl();
      return Promise.reject(
        new RegexEvaluationError('could not start browser regex worker'),
      );
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.releaseWorkerUrl();
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        this.cancel = undefined;
      };
      const fail = (error: Error) => {
        cleanup();
        this.retryStartupAt = performance.now() + 5_000;
        worker.terminate();
        reject(error);
      };
      // Startup includes loading the hosted worker. Only time spent
      // after its ready message can quarantine a pattern.
      const timer = setTimeout(
        () =>
          fail(
            new RegexEvaluationError('browser regex worker startup timed out'),
          ),
        2_000,
      );
      this.cancel = fail;
      worker.onmessage = ({ data }) => {
        if (data?.ready !== true) return;
        cleanup();
        this.worker = worker;
        resolve(worker);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        if (!this.externalUrl) this.disabled = true;
        fail(new RegexEvaluationError('browser regex worker failed to start'));
      };
      worker.onmessageerror = () =>
        fail(new RegexEvaluationError('browser regex worker failed to start'));
    });
  }

  private run(
    worker: Worker,
    request: RegexRequest,
    remainingMs: number,
  ): Promise<RegexResult> {
    const deadline = 50;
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
      const timer = setTimeout(
        () => {
          if (deadline <= remainingMs) {
            if (this.disabledPatterns.size < 128)
              this.disabledPatterns.add(request.pattern);
            else this.disabled = true;
          }
          fail(new RegexEvaluationError('browser regex worker timed out'));
        },
        Math.min(deadline, remainingMs),
      );
      this.cancel = fail;
      worker.onmessage = ({ data }) => {
        finish();
        if (data.error)
          reject(new RegexEvaluationError('browser regex evaluation failed'));
        else resolve(data.result);
      };
      worker.onerror = (event) => {
        // A worker startup failure can be caused by the page's CSP.
        event.preventDefault();
        this.disabled = true;
        fail(new RegexEvaluationError('browser regex worker failed'));
      };
      worker.onmessageerror = () =>
        fail(new RegexEvaluationError('browser regex worker response failed'));
      try {
        worker.postMessage(request);
      } catch {
        fail(new RegexEvaluationError('browser regex worker request failed'));
      }
    });
  }

  private releaseWorkerUrl(): void {
    if (this.workerUrl) URL.revokeObjectURL(this.workerUrl);
    this.workerUrl = undefined;
  }

  close(): void {
    this.closed = true;
    this.cancel?.(new RegexEvaluationError('browser regex worker closed'));
    this.worker?.terminate();
    this.worker = undefined;
  }
}
