/**
 * The definition-walking ROS 1 decoder (src/core/ros1.ts) against @foxglove/rosmsg-serialization,
 * the reader the app used before. That reader generates code at run time, which the deployed
 * Content Security Policy forbids; it stays a test-only oracle here.
 */
import { parse as parseRosMsg } from "@foxglove/rosmsg";
import { MessageReader, MessageWriter } from "@foxglove/rosmsg-serialization";
import { describe, expect, it } from "vitest";
import { iterateAll, openRecording } from "../../src/core/analyze";
import { parseSchemaDefinitions } from "../../src/core/decode";
import { Ros1MessageReader } from "../../src/core/ros1";
import { nodeSource } from "../../scripts/node-source";

/** class instances, typed arrays and BigInt compare as plain values */
function plain(v: unknown): unknown {
  if (typeof v === "bigint") return { bigint: v.toString() };
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return { [v.constructor.name]: Array.from(v as unknown as ArrayLike<unknown>, plain) };
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

const DEF = `
uint8 KIND_A=1
string NAME="x"
Header header
bool b
int8 i8
uint8 u8
int16 i16
uint16 u16
int32 i32
uint32 u32
int64 i64
uint64 u64
float32 f32
float64 f64
string s
time t
duration d
uint8[] bytes
int8[3] fixed_i8
uint16[] u16s
float32[] f32s
float64[2] fixed_f64
int64[] i64s
string[] names
string[2] pair
bool[] flags
time[] times
geometry_msgs/Point[] points
geometry_msgs/Point[2] two_points
test/Inner inner
================================================================================
MSG: std_msgs/Header
uint32 seq
time stamp
string frame_id
================================================================================
MSG: geometry_msgs/Point
float64 x
float64 y
float64 z
================================================================================
MSG: test/Inner
string label
geometry_msgs/Point p
uint32[] ids
`;

describe("ROS 1 decoder without code generation", () => {
  it("matches the library reader on every message of the ROS 1 fixture", async () => {
    const rec = await openRecording(nodeSource("fixtures/realworld/ros1.mcap"));
    let n = 0;
    for (const c of rec.channels.values()) {
      if (c.messageEncoding !== "ros1") continue;
      const defs = parseSchemaDefinitions(rec.schemas.get(c.schemaId)!);
      const mine = new Ros1MessageReader(defs);
      const ref = new MessageReader(defs);
      for await (const m of iterateAll(rec, [c.topic])) {
        expect(plain(mine.readMessage(m.data)), c.topic).toEqual(plain(ref.readMessage(m.data)));
        n++;
      }
    }
    expect(n).toBeGreaterThan(20);
  });

  it("matches the library reader on random messages of every type, at aligned and unaligned offsets", () => {
    const defs = parseRosMsg(DEF);
    const writer = new MessageWriter(defs);
    const mine = new Ros1MessageReader(defs);
    const ref = new MessageReader(defs);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const int = (lo: number, hi: number) => Math.floor(lo + rnd() * (hi - lo + 1));
    const str = () => ["", "a", "frame", "ăîșț€", "x".repeat(int(0, 60))][int(0, 4)];
    const time = () => ({ sec: int(0, 2 ** 32 - 1), nsec: int(0, 999_999_999) });
    const point = () => ({ x: rnd() * 10, y: -rnd(), z: int(-5, 5) });
    for (let k = 0; k < 200; k++) {
      const msg = {
        header: { seq: int(0, 1e6), stamp: time(), frame_id: str() },
        b: rnd() < 0.5, i8: int(-128, 127), u8: int(0, 255), i16: int(-32768, 32767), u16: int(0, 65535),
        i32: int(-(2 ** 31), 2 ** 31 - 1), u32: int(0, 2 ** 32 - 1),
        i64: BigInt(int(-1e15, 1e15)), u64: BigInt(int(0, 1e15)),
        f32: Math.fround(rnd() * 100), f64: rnd() * 1e6 - 5e5, s: str(), t: time(), d: { sec: int(-1e6, 1e6), nsec: int(-1e9 + 1, 1e9 - 1) },
        bytes: Uint8Array.from({ length: int(0, 9) }, () => int(0, 255)),
        fixed_i8: Int8Array.from([int(-128, 127), 0, int(-128, 127)]),
        u16s: Uint16Array.from({ length: int(0, 5) }, () => int(0, 65535)),
        f32s: Float32Array.from({ length: int(0, 5) }, () => rnd()),
        fixed_f64: Float64Array.from([rnd(), -rnd()]),
        i64s: BigInt64Array.from({ length: int(0, 3) }, () => BigInt(int(-1e12, 1e12))),
        names: Array.from({ length: int(0, 3) }, str),
        pair: [str(), str()],
        flags: Array.from({ length: int(0, 4) }, () => rnd() < 0.5),
        times: Array.from({ length: int(0, 3) }, time),
        points: Array.from({ length: int(0, 3) }, point),
        two_points: [point(), point()],
        inner: { label: str(), p: point(), ids: Uint32Array.from({ length: int(0, 4) }, () => int(0, 1e9)) },
      };
      const bytes = writer.writeMessage(msg);
      // the same bytes at an odd offset of a larger buffer: typed arrays are copied, not viewed
      const shifted = new Uint8Array(bytes.length + 3);
      shifted.set(bytes, 1);
      for (const b of [bytes, shifted.subarray(1, 1 + bytes.length)]) expect(plain(mine.readMessage(b))).toEqual(plain(ref.readMessage(b)));
    }
  });

  it("rejects a truncated message instead of reading past its end", () => {
    const defs = parseRosMsg("string s\nuint32[] ids");
    const bytes = new MessageWriter(defs).writeMessage({ s: "hello", ids: Uint32Array.from([1, 2, 3]) });
    const buf = new Uint8Array(bytes.length + 16);
    buf.set(bytes);
    expect(() => new Ros1MessageReader(defs).readMessage(buf.subarray(0, bytes.length - 4))).toThrow(/past the end/);
  });
});
