// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Encodes and splits the records carried by the upstream MUX WebSocket. Keeps
 * incomplete headers and payloads across WebSocket messages and bounds both
 * the declared record size and the size of inflated responses.
 */

export const MUX_PROTOCOL = 'bitdrift.mux.v1';
export const MUX_HEADER_BYTES = 5;
export const MUX_MAX_SERVER_PAYLOAD_BYTES = 10 * 1024 * 1024;

export function muxProtocols(apiKey: string): [string, string] {
  const key = new TextEncoder().encode(apiKey);
  if (!key.length || key.length > 768)
    throw new Error('invalid MUX SDK key length');
  const token = btoa(String.fromCharCode(...key))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return [MUX_PROTOCOL, `bitdrift.sdk-key.${token}`];
}

export function frameMuxRecord(
  payload: Uint8Array,
  compressed = false,
): Uint8Array {
  const record = new Uint8Array(MUX_HEADER_BYTES + payload.byteLength);
  record[0] = compressed ? 1 : 0;
  new DataView(record.buffer).setUint32(1, payload.byteLength);
  record.set(payload, MUX_HEADER_BYTES);
  return record;
}

export interface MuxRecord {
  compressed: boolean;
  payload: Uint8Array;
}

export class MuxRecordDecoder {
  private readonly header = new Uint8Array(MUX_HEADER_BYTES);
  private headerLength = 0;
  private payload?: Uint8Array;
  private payloadLength = 0;

  constructor(private readonly maxBytes: number) {}

  *push(chunk: Uint8Array): IterableIterator<MuxRecord> {
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.payload) {
        const count = Math.min(
          MUX_HEADER_BYTES - this.headerLength,
          chunk.length - offset,
        );
        this.header.set(
          chunk.subarray(offset, offset + count),
          this.headerLength,
        );
        this.headerLength += count;
        offset += count;
        if (this.headerLength < MUX_HEADER_BYTES) break;

        const size = new DataView(this.header.buffer).getUint32(1);
        if (this.header[0] > 1 || size === 0 || size > this.maxBytes)
          throw new Error('invalid or oversized MUX record');
        this.payload = new Uint8Array(size);
      }

      const count = Math.min(
        this.payload.length - this.payloadLength,
        chunk.length - offset,
      );
      this.payload.set(
        chunk.subarray(offset, offset + count),
        this.payloadLength,
      );
      this.payloadLength += count;
      offset += count;
      if (this.payloadLength === this.payload.length) {
        const record = {
          compressed: this.header[0] === 1,
          payload: this.payload,
        };
        this.payload = undefined;
        this.headerLength = 0;
        this.payloadLength = 0;
        yield record;
      }
    }
  }
}

export async function inflateMuxRecord(
  payload: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = new Blob([payload])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
    .getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error('inflated MUX record exceeds size limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
