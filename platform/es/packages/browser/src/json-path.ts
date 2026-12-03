// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Parses and resolves the supported JSON paths for workflow matching and
 * extraction. Traverses structured fields or parsed JSON text and keeps the
 * distinction between an absent path and a present null value.
 */

import type { FieldValue } from './types.js';

export type JsonPathToken = string | number;

/** Resolve a scalar from a JSON string using shared-core's first-key, streaming semantics. */
export function resolveJsonPath(
  input: string,
  path: JsonPathToken[],
): string | undefined {
  return new JsonPathParser(input).walk(path, 0);
}

/** Native structured fields support negative array indexes; JSON strings do not. */
export function resolveStructuredJsonPath(
  field: FieldValue,
  path: JsonPathToken[],
): string | undefined {
  if (typeof field === 'string') return resolveJsonPath(field, path);
  let current: FieldValue = field;
  for (const token of path) {
    if (typeof token === 'string') {
      if (
        current === null ||
        typeof current !== 'object' ||
        Array.isArray(current) ||
        !Object.prototype.hasOwnProperty.call(current, token)
      )
        return undefined;
      current = current[token];
    } else {
      if (!Array.isArray(current)) return undefined;
      const index: number = token < 0 ? current.length + token : token;
      if (!Number.isInteger(index) || index < 0 || index >= current.length)
        return undefined;
      current = current[index];
    }
  }
  return typeof current === 'string' ? current : undefined;
}

/** Workflow extraction accepts scalar numeric/boolean leaves and rejects negative indexes. */
export function resolveExtractedJsonPath(
  field: FieldValue,
  path: JsonPathToken[],
): string | undefined {
  if (path.some((token) => typeof token === 'number' && token < 0))
    return undefined;
  if (typeof field === 'string') return resolveJsonPath(field, path);
  let current: FieldValue = field;
  for (const token of path) {
    if (typeof token === 'string') {
      if (
        current === null ||
        typeof current !== 'object' ||
        Array.isArray(current) ||
        !Object.prototype.hasOwnProperty.call(current, token)
      )
        return undefined;
      current = current[token];
    } else {
      if (!Array.isArray(current) || !Number.isInteger(token)) return undefined;
      current = current[token];
    }
  }
  return typeof current === 'string' ||
    typeof current === 'number' ||
    typeof current === 'boolean'
    ? String(current)
    : undefined;
}

const MAX_DEPTH = 128;

class JsonPathParser {
  private pos = 0;

  constructor(private readonly input: string) {}

  walk(path: JsonPathToken[], depth: number): string | undefined {
    this.whitespace();
    if (!path.length) return this.scalar();
    const [token, ...rest] = path;
    if (typeof token === 'string' && this.peek() === '{')
      return this.object(token, rest, depth);
    if (typeof token === 'number' && this.peek() === '[')
      return this.array(token, rest, depth);
    this.skipValue(depth);
    return undefined;
  }

  private object(
    key: string,
    path: JsonPathToken[],
    depth: number,
  ): string | undefined {
    if (depth >= MAX_DEPTH || !this.consume('{')) return undefined;
    this.whitespace();
    if (this.consume('}')) return undefined;
    while (true) {
      const found = this.string();
      if (found === undefined) return undefined;
      this.whitespace();
      if (!this.consume(':')) return undefined;
      if (found === key) {
        const result = this.walk(path, depth + 1);
        return result !== undefined && this.delimiter('}') ? result : undefined;
      }
      if (!this.skipValue(depth + 1)) return undefined;
      this.whitespace();
      if (this.consume('}')) return undefined;
      if (!this.consume(',')) return undefined;
      this.whitespace();
    }
  }

  private array(
    index: number,
    path: JsonPathToken[],
    depth: number,
  ): string | undefined {
    if (depth >= MAX_DEPTH || index < 0 || !this.consume('[')) return undefined;
    this.whitespace();
    if (this.consume(']')) return undefined;
    let current = 0;
    while (true) {
      if (current === index) {
        const result = this.walk(path, depth + 1);
        return result !== undefined && this.delimiter(']') ? result : undefined;
      }
      if (!this.skipValue(depth + 1)) return undefined;
      this.whitespace();
      if (this.consume(']')) return undefined;
      if (!this.consume(',')) return undefined;
      this.whitespace();
      current += 1;
    }
  }

  private scalar(): string | undefined {
    const start = this.pos;
    switch (this.peek()) {
      case '"':
        return this.string();
      case 't':
        return this.literal('true')
          ? this.input.slice(start, this.pos)
          : undefined;
      case 'f':
        return this.literal('false')
          ? this.input.slice(start, this.pos)
          : undefined;
      case 'n':
        this.literal('null');
        return undefined;
      default:
        return this.number();
    }
  }

  private skipValue(depth: number): boolean {
    this.whitespace();
    switch (this.peek()) {
      case '{':
        return this.skipObject(depth);
      case '[':
        return this.skipArray(depth);
      case '"':
        return this.string() !== undefined;
      case 't':
        return this.literal('true');
      case 'f':
        return this.literal('false');
      case 'n':
        return this.literal('null');
      default:
        return this.number() !== undefined;
    }
  }

  private skipObject(depth: number): boolean {
    if (depth >= MAX_DEPTH || !this.consume('{')) return false;
    this.whitespace();
    if (this.consume('}')) return true;
    while (true) {
      if (this.string() === undefined) return false;
      this.whitespace();
      if (!this.consume(':') || !this.skipValue(depth + 1)) return false;
      this.whitespace();
      if (this.consume('}')) return true;
      if (!this.consume(',')) return false;
      this.whitespace();
    }
  }

  private skipArray(depth: number): boolean {
    if (depth >= MAX_DEPTH || !this.consume('[')) return false;
    this.whitespace();
    if (this.consume(']')) return true;
    while (true) {
      if (!this.skipValue(depth + 1)) return false;
      this.whitespace();
      if (this.consume(']')) return true;
      if (!this.consume(',')) return false;
      this.whitespace();
    }
  }

  private string(): string | undefined {
    if (!this.consume('"')) return undefined;
    const start = this.pos - 1;
    while (this.pos < this.input.length) {
      const char = this.input.charCodeAt(this.pos++);
      if (char === 0x22) {
        try {
          return JSON.parse(this.input.slice(start, this.pos)) as string;
        } catch {
          return undefined;
        }
      }
      if (char < 0x20) return undefined;
      if (char === 0x5c) {
        const escape = this.input[this.pos++];
        if ('"\\/bfnrt'.includes(escape) && escape !== undefined) continue;
        if (escape !== 'u') return undefined;
        const code = this.hex();
        if (code === undefined || (code >= 0xdc00 && code <= 0xdfff))
          return undefined;
        if (code >= 0xd800 && code <= 0xdbff) {
          if (!this.consume('\\') || !this.consume('u')) return undefined;
          const low = this.hex();
          if (low === undefined || low < 0xdc00 || low > 0xdfff)
            return undefined;
        }
      } else if (char >= 0xd800 && char <= 0xdbff) {
        const low = this.input.charCodeAt(this.pos++);
        if (low < 0xdc00 || low > 0xdfff) return undefined;
      } else if (char >= 0xdc00 && char <= 0xdfff) return undefined;
    }
    return undefined;
  }

  private hex(): number | undefined {
    const digits = this.input.slice(this.pos, this.pos + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) return undefined;
    this.pos += 4;
    return parseInt(digits, 16);
  }

  private number(): string | undefined {
    const start = this.pos;
    this.consume('-');
    if (this.consume('0')) {
      /* single leading zero */
    } else if (/[1-9]/.test(this.peek() ?? '')) {
      this.pos++;
      this.digits();
    } else return undefined;
    if (this.consume('.') && !this.digits(true)) return undefined;
    if (this.peek() === 'e' || this.peek() === 'E') {
      this.pos++;
      if (this.peek() === '+' || this.peek() === '-') this.pos++;
      if (!this.digits(true)) return undefined;
    }
    return this.input.slice(start, this.pos);
  }

  private digits(requireOne = false): boolean {
    const start = this.pos;
    while (/[0-9]/.test(this.peek() ?? '')) this.pos++;
    return !requireOne || this.pos > start;
  }

  private literal(value: string): boolean {
    if (!this.input.startsWith(value, this.pos)) return false;
    this.pos += value.length;
    return true;
  }

  private delimiter(closing: string): boolean {
    this.whitespace();
    return this.consume(closing) || this.peek() === ',';
  }

  private whitespace(): void {
    while (
      this.peek() === ' ' ||
      this.peek() === '\n' ||
      this.peek() === '\r' ||
      this.peek() === '\t'
    )
      this.pos++;
  }

  private peek(): string | undefined {
    return this.input[this.pos];
  }
  private consume(value: string): boolean {
    if (this.peek() !== value) return false;
    this.pos++;
    return true;
  }
}
