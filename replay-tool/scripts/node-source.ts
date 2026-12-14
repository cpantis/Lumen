/** Node implementation of `RecordingSource` (random access via file handles). */
import { openSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import * as zlib from "node:zlib";
import type { RecordingSource } from "../src/core/analyze";
import { setNativeZstd } from "../src/core/decode";

type ZstdSync = (b: Uint8Array) => Buffer;
const zstdSync = (zlib as unknown as { zstdDecompressSync?: ZstdSync }).zstdDecompressSync;
/** true when Node's native zstd is used for chunk decompression (Node ≥ 22.15) */
export const NATIVE_ZSTD = !!zstdSync && process.env.STAMPTRACE_PURE_JS !== "1";
/** Switches chunk decompression between Node's native zstd and the pure-JS decoder. */
export function useNativeZstd(on = NATIVE_ZSTD) {
  setNativeZstd(on && zstdSync ? (b) => { const o = zstdSync(b); return new Uint8Array(o.buffer, o.byteOffset, o.byteLength); } : undefined);
}
useNativeZstd();

export function nodeSource(path: string): RecordingSource {
  const fd = openSync(path, "r");
  const size = statSync(path).size;
  const read = (start: number, end: number) => {
    const buf = new Uint8Array(end - start);
    let off = 0;
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return buf;
  };
  return {
    name: basename(path),
    size,
    readable: {
      size: async () => BigInt(size),
      read: async (offset, len) => read(Number(offset), Number(offset + len)),
    },
    readSlice: async (s, e) => read(s, e),
  };
}
