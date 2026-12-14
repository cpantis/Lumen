/**
 * ROS 1 message decoding by walking the parsed definitions, without generating code at run time.
 *
 * @foxglove/rosmsg-serialization's MessageReader builds its readers with `new Function`, which a
 * Content Security Policy without 'unsafe-eval' forbids (the deployed app has such a policy).
 * Output is the same as that reader's (checked in tests/unit/ros1.test.ts): numeric arrays as
 * typed arrays (a view when aligned, a copy otherwise), int64 / uint64 as BigInt, time and
 * duration as { sec, nsec }, constants skipped.
 */
import type { MessageDefinition, MessageDefinitionField } from "@foxglove/message-definition";

const TYPED: Record<string, { new (b: ArrayBufferLike, o: number, n: number): ArrayLike<unknown>; BYTES_PER_ELEMENT: number }> = {
  int8: Int8Array,
  uint8: Uint8Array,
  int16: Int16Array,
  uint16: Uint16Array,
  int32: Int32Array,
  uint32: Uint32Array,
  int64: BigInt64Array,
  uint64: BigUint64Array,
  float32: Float32Array,
  float64: Float64Array,
};

const utf8 = new TextDecoder();

class Reader {
  offset = 0;
  private view: DataView;
  constructor(private buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  private take(n: number): number {
    const o = this.offset;
    if (o + n > this.view.byteLength) throw new RangeError(`ROS 1 message: read past the end (offset ${o}, ${n} bytes, length ${this.view.byteLength})`);
    this.offset += n;
    return o;
  }
  read(type: string): unknown {
    const v = this.view;
    switch (type) {
      case "bool":
        return v.getUint8(this.take(1)) !== 0;
      case "int8":
      case "byte":
        return v.getInt8(this.take(1));
      case "uint8":
      case "char":
        return v.getUint8(this.take(1));
      case "int16":
        return v.getInt16(this.take(2), true);
      case "uint16":
        return v.getUint16(this.take(2), true);
      case "int32":
        return v.getInt32(this.take(4), true);
      case "uint32":
        return v.getUint32(this.take(4), true);
      case "float32":
        return v.getFloat32(this.take(4), true);
      case "float64":
        return v.getFloat64(this.take(8), true);
      case "int64":
        return v.getBigInt64(this.take(8), true);
      case "uint64":
        return v.getBigUint64(this.take(8), true);
      case "string": {
        const n = this.read("uint32") as number;
        const o = this.take(n);
        return utf8.decode(this.buf.subarray(o, o + n));
      }
      case "json": {
        const s = this.read("string") as string;
        try {
          return JSON.parse(s);
        } catch {
          return `Could not parse ${s}`;
        }
      }
      case "time": {
        const o = this.take(8);
        return { sec: v.getUint32(o, true), nsec: v.getUint32(o + 4, true) };
      }
      case "duration": {
        const o = this.take(8);
        return { sec: v.getInt32(o, true), nsec: v.getInt32(o + 4, true) };
      }
      default:
        throw new Error(`ROS 1 message: unknown primitive type ${type}`);
    }
  }
  typedArray(len: number | undefined, T: (typeof TYPED)[string]): ArrayLike<unknown> {
    const n = len ?? (this.read("uint32") as number);
    const size = n * T.BYTES_PER_ELEMENT;
    const o = this.take(size) + this.view.byteOffset;
    if (o % T.BYTES_PER_ELEMENT === 0) return new T(this.view.buffer, o, n);
    const copy = new Uint8Array(size);
    copy.set(new Uint8Array(this.view.buffer, o, size));
    return new T(copy.buffer, 0, n);
  }
}

/** Same lookup as the library: exact name, or the only type whose name ends with "/<name>". */
function findType(defs: MessageDefinition[], name: string): MessageDefinition {
  const end = name.includes("/") ? name : `/${name}`;
  const m = defs.filter((d) => (d.name ?? "").endsWith(end));
  if (m.length !== 1) throw new Error(`Expected 1 top level type definition for '${name}' but found ${m.length}.`);
  return m[0];
}

export class Ros1MessageReader {
  private root: MessageDefinition;
  private resolved = new Map<MessageDefinitionField, MessageDefinition>();
  constructor(defs: MessageDefinition[]) {
    if (!defs.length) throw new Error("no types given");
    const unnamed = defs.filter((d) => !d.name);
    if (unnamed.length > 1) throw new Error("multiple unnamed types");
    this.root = unnamed[0] ?? defs[0];
    // resolve every complex field once, so a missing type fails when the reader is built
    for (const d of defs) for (const f of d.definitions) if (f.isComplex && !f.isConstant) this.resolved.set(f, findType(defs, f.type));
  }

  readMessage<T = unknown>(data: Uint8Array): T {
    return this.readType(this.root, new Reader(data)) as T;
  }

  private readType(def: MessageDefinition, r: Reader): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of def.definitions) {
      if (f.isConstant) continue;
      if (f.isArray) {
        const T = TYPED[f.type];
        if (T) {
          out[f.name] = r.typedArray(f.arrayLength, T);
          continue;
        }
        const n = f.arrayLength ?? (r.read("uint32") as number);
        const arr = new Array(n);
        const sub = f.isComplex ? this.resolved.get(f)! : undefined;
        for (let i = 0; i < n; i++) arr[i] = sub ? this.readType(sub, r) : r.read(f.type);
        out[f.name] = arr;
      } else if (f.isComplex) out[f.name] = this.readType(this.resolved.get(f)!, r);
      else out[f.name] = r.read(f.type);
    }
    return out;
  }
}
