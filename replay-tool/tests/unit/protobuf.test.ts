/**
 * The schema-walking protobuf decoder (src/core/protobuf.ts) against protobufjs, the decoder the
 * app used before. protobufjs generates code at run time, which the deployed Content Security
 * Policy forbids; it stays a test-only oracle here.
 *
 * Oracle: Root.fromDescriptor(set).lookupType(name), toObject(decode(b), { longs: Number,
 * enums: Number, defaults: true, arrays: true }). Compared on every protobuf message of the
 * real-world fixture and on random messages of a schema that uses every field type.
 */
import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import descriptor from "protobufjs/ext/descriptor/index.js";
import { describe, expect, it } from "vitest";
import { iterateAll, openRecording } from "../../src/core/analyze";
import { ProtobufType } from "../../src/core/protobuf";
import { nodeSource } from "../../scripts/node-source";

const D = descriptor as unknown as { FileDescriptorSet: { decode: (b: Uint8Array) => unknown; encode: (m: unknown) => { finish: () => Uint8Array } } };
const fromDescriptor = (set: unknown) => (protobuf.Root as unknown as { fromDescriptor: (s: unknown) => protobuf.Root }).fromDescriptor(set);
const OPTS = { longs: Number, enums: Number, defaults: true, arrays: true };

/** Buffer (Node) and Uint8Array compare as plain byte arrays. */
function plain(v: unknown): unknown {
  if (v instanceof Uint8Array) return { bytes: Array.from(v) };
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
function oracle(set: Uint8Array, name: string) {
  const t = fromDescriptor(D.FileDescriptorSet.decode(set)).lookupType(name);
  return (b: Uint8Array) => t.toObject(t.decode(b), OPTS);
}

describe("protobuf decoder without code generation", () => {
  it("matches protobufjs on every protobuf message of the real-world fixture", async () => {
    const rec = await openRecording(nodeSource("fixtures/realworld/foxglove_protobuf.mcap"));
    const chans = [...rec.channels.values()].filter((c) => c.messageEncoding === "protobuf");
    expect(chans.length).toBeGreaterThan(0);
    let n = 0;
    for (const c of chans) {
      const s = rec.schemas.get(c.schemaId)!;
      const mine = ProtobufType.fromDescriptorSet(s.data, s.name);
      const ref = oracle(s.data, s.name);
      for await (const m of iterateAll(rec, [c.topic])) {
        expect(plain(mine.decode(m.data)), c.topic).toEqual(plain(ref(m.data)));
        n++;
      }
    }
    expect(n).toBeGreaterThan(50);
  });

  const PROTO3 = `
    syntax = "proto3";
    package t.v1;
    enum Color { RED = 0; GREEN = 5; BLUE = -2; }
    message Inner { int32 a = 1; repeated string tags = 2; Color c = 3; }
    message All {
      double d = 1; float f = 2; int64 i64 = 3; uint64 u64 = 4; int32 i32 = 5; fixed64 f64 = 6;
      fixed32 f32 = 7; bool b = 8; string s = 9; Inner inner = 11; bytes by = 12; uint32 u32 = 13;
      Color e = 14; sfixed32 sf32 = 15; sfixed64 sf64 = 16; sint32 s32 = 17; sint64 s64 = 18;
      repeated double rd = 21; repeated int64 ri64 = 22; repeated sint32 rs32 = 23; repeated Inner rinner = 24;
      repeated string rs = 25; repeated bytes rby = 26; repeated Color re = 27; repeated bool rb = 28;
      map<string, Inner> mi = 30; map<int32, string> ms = 31;
      oneof pick { string one_s = 40; Inner one_m = 41; }
      optional int32 opt = 42;
      message Deep { Inner x = 1; }
      Deep deep = 43;
    }`;
  const PROTO2 = `
    syntax = "proto2";
    package t.v2;
    enum Mode { A = 1; B = 2; }
    message Defaults {
      optional int32 n = 1 [default = -7]; optional string s = 2 [default = "hi"]; optional bool b = 3 [default = true];
      optional Mode m = 4 [default = B]; optional Mode m0 = 5; optional double d = 6 [default = 2.5];
      required uint64 u = 7; repeated int32 unpacked = 8; repeated int32 packed = 9 [packed = true];
    }`;
  const setOf = (src: string) => {
    const root = protobuf.parse(src, { keepCase: true }).root;
    return D.FileDescriptorSet.encode((root as unknown as { toDescriptor: (s: string) => unknown }).toDescriptor(src.includes('"proto2"') ? "proto2" : "proto3")).finish();
  };

  // deterministic pseudo-random values
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const int = (lo: number, hi: number) => Math.floor(lo + rnd() * (hi - lo + 1));
  const inner = () => ({ a: int(-(2 ** 31), 2 ** 31 - 1), tags: Array.from({ length: int(0, 3) }, () => pick(["", "x", "ü€", "long tag"])), c: pick([0, 5, -2]) });
  const maybe = <T,>(f: () => T): T | undefined => (rnd() < 0.6 ? f() : undefined);

  it("matches protobufjs on random messages that use every proto3 field type, maps, oneof and optional", () => {
    const set = setOf(PROTO3);
    // messages are encoded with the root parsed from the .proto (real map fields); the wire format is the same
    const All = protobuf.parse(PROTO3, { keepCase: true }).root.lookupType("t.v1.All");
    const mine = ProtobufType.fromDescriptorSet(set, "t.v1.All");
    const ref = oracle(set, "t.v1.All");
    for (let k = 0; k < 300; k++) {
      const o: Record<string, unknown> = {
        d: maybe(() => pick([0, -0.5, 1e300, -1e-300, Infinity])),
        f: maybe(() => pick([0, 1.5, -3.25])),
        i64: maybe(() => pick([0, -1, 2 ** 53 - 1, -(2 ** 53) + 1, int(-1e9, 1e9)])),
        u64: maybe(() => pick([0, 1, 2 ** 53 - 1, 2 ** 32, int(0, 1e9)])),
        i32: maybe(() => int(-(2 ** 31), 2 ** 31 - 1)),
        f64: maybe(() => pick([0, 2 ** 40 + 3])),
        f32: maybe(() => int(0, 2 ** 32 - 1)),
        b: maybe(() => rnd() < 0.5),
        s: maybe(() => pick(["", "abc", "ăîșț€😀"])),
        inner: maybe(inner),
        by: maybe(() => Uint8Array.from({ length: int(0, 5) }, () => int(0, 255))),
        u32: maybe(() => int(0, 2 ** 32 - 1)),
        e: maybe(() => pick([0, 5, -2])),
        sf32: maybe(() => int(-(2 ** 31), 2 ** 31 - 1)),
        sf64: maybe(() => pick([-(2 ** 50), 7])),
        s32: maybe(() => int(-(2 ** 31), 2 ** 31 - 1)),
        s64: maybe(() => pick([-(2 ** 52), -1, 0, 2 ** 52])),
        rd: maybe(() => Array.from({ length: int(0, 4) }, () => rnd() * 100 - 50)),
        ri64: maybe(() => Array.from({ length: int(0, 4) }, () => int(-1e12, 1e12))),
        rs32: maybe(() => Array.from({ length: int(0, 4) }, () => int(-1000, 1000))),
        rinner: maybe(() => Array.from({ length: int(0, 3) }, inner)),
        rs: maybe(() => Array.from({ length: int(0, 3) }, () => pick(["a", "", "b c"]))),
        rby: maybe(() => Array.from({ length: int(0, 3) }, () => Uint8Array.from([int(0, 255)]))),
        re: maybe(() => Array.from({ length: int(0, 3) }, () => pick([0, 5, -2]))),
        rb: maybe(() => Array.from({ length: int(0, 3) }, () => rnd() < 0.5)),
        mi: maybe(() => Object.fromEntries(Array.from({ length: int(0, 3) }, (_, i) => [`k${i}`, inner()]))),
        ms: maybe(() => Object.fromEntries(Array.from({ length: int(0, 3) }, (_, i) => [String(i - 1), `v${i}`]))),
        opt: maybe(() => int(-5, 5)),
        deep: maybe(() => ({ x: maybe(inner) })),
      };
      if (rnd() < 0.3) o.one_s = "chosen";
      else if (rnd() < 0.4) o.one_m = inner();
      for (const key of Object.keys(o)) if (o[key] === undefined) delete o[key];
      const bytes = All.encode(All.fromObject(o)).finish();
      expect(plain(mine.decode(bytes)), JSON.stringify(o)).toEqual(plain(ref(bytes)));
    }
  });

  it("matches protobufjs on proto2 defaults, required fields and packed / unpacked repeated fields", () => {
    const set = setOf(PROTO2);
    const T2 = fromDescriptor(D.FileDescriptorSet.decode(set)).lookupType("t.v2.Defaults");
    const mine = ProtobufType.fromDescriptorSet(set, "t.v2.Defaults");
    const ref = oracle(set, "t.v2.Defaults");
    for (const o of [{ u: 1 }, { u: 2 ** 40, n: 3, s: "", b: false, m: 1, unpacked: [1, -2, 3], packed: [4, -5] }, { u: 0, packed: [] }]) {
      const bytes = T2.encode(T2.fromObject(o)).finish();
      const got = mine.decode(bytes);
      const want = ref(bytes) as Record<string, unknown>;
      // protobufjs parses a proto2 default with parseInt and only when it has no sign: [default = 2.5]
      // becomes 2 and [default = -7] stays the string "-7". The schema's values are used here instead.
      if (!("n" in o)) {
        expect(want.n).toBe("-7");
        expect(got.n).toBe(-7);
      }
      expect(want.d).toBe(2);
      expect(got.d).toBe(2.5);
      const rest = (x: Record<string, unknown>) => plain(Object.fromEntries(Object.entries(x).filter(([k]) => k !== "d" && !(k === "n" && !("n" in o)))));
      expect(rest(got)).toEqual(rest(want));
    }
    // a packed encoding of the unpacked field (and the reverse) decodes the same: parsers must accept both
    const w = protobuf.Writer.create();
    w.uint32((7 << 3) | 0).uint32(1);
    w.uint32((8 << 3) | 2).fork().int32(9).int32(-9).ldelim();
    w.uint32((9 << 3) | 0).int32(11);
    const b = w.finish();
    const { d: _d, n: _n, ...got } = mine.decode(b);
    const { d: _d2, n: _n2, ...want } = ref(b) as Record<string, unknown>;
    expect(plain(got)).toEqual(plain(want));
    expect(got.unpacked).toEqual([9, -9]);
    expect(got.packed).toEqual([11]);
  });

  it("rejects truncated data instead of reading past the end", () => {
    const set = setOf(PROTO3);
    const All = fromDescriptor(D.FileDescriptorSet.decode(set)).lookupType("t.v1.All");
    const mine = ProtobufType.fromDescriptorSet(set, "t.v1.All");
    const bytes = All.encode(All.fromObject({ s: "hello world", inner: { a: 3, tags: ["x"] } })).finish();
    expect(() => mine.decode(bytes.subarray(0, bytes.length - 3))).toThrow(/past the end/);
  });

  it("the browser bundle does not build functions from strings in the decoder path", () => {
    // protobufjs is only a test oracle: the app imports none of it
    const src = readFileSync("src/core/decode.ts", "utf8") + readFileSync("src/core/protobuf.ts", "utf8");
    expect(src).not.toMatch(/from "protobufjs/);
    expect(src).not.toMatch(/new Function\(|\beval\(/);
  });
});
