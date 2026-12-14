/**
 * Protobuf decoding by walking the schema, without generating code at run time.
 *
 * protobufjs builds its decoders with `new Function`, which a Content Security Policy without
 * 'unsafe-eval' forbids (the deployed app has such a policy). This module reads the
 * FileDescriptorSet that MCAP stores as the schema and decodes messages by interpreting it.
 *
 * The output matches what the app used before, protobufjs
 * `Root.fromDescriptor(set).lookupType(name)` then `toObject(m, { longs: Number, enums: Number,
 * defaults: true, arrays: true })`, checked field by field in tests/unit/protobuf.test.ts:
 *  - field names as in the schema (no camelCase);
 *  - 64-bit integers as numbers, enums as numbers, bytes as Uint8Array;
 *  - map fields as arrays of { key, value } entries (fromDescriptor treats them as repeated entries);
 *  - absent fields filled in: repeated → [], message → null, scalars → their default
 *    (proto2 `default` option included); fields in a oneof (proto3 `optional` included) are not.
 * One deliberate difference: a proto2 `[default = 2.5]` gives 2.5 and `[default = -7]` gives -7
 * (protobufjs gives 2 and the string "-7").
 */

const enum Wire {
  Varint = 0,
  I64 = 1,
  Len = 2,
  SGroup = 3,
  EGroup = 4,
  I32 = 5,
}

// FieldDescriptorProto.Type
const T = {
  double: 1, float: 2, int64: 3, uint64: 4, int32: 5, fixed64: 6, fixed32: 7, bool: 8, string: 9,
  group: 10, message: 11, bytes: 12, uint32: 13, enum: 14, sfixed32: 15, sfixed64: 16, sint32: 17, sint64: 18,
} as const;

interface FieldDef {
  name: string;
  number: number;
  repeated: boolean;
  type: number;
  typeName: string;
  defaultValue?: string;
  inOneof: boolean;
}
interface MessageDef {
  kind: "message";
  fields: FieldDef[];
  byNumber: Map<number, FieldDef>;
}
interface EnumDef {
  kind: "enum";
  first: number;
  values: Map<string, number>;
}
type Def = MessageDef | EnumDef;

const utf8 = new TextDecoder("utf-8");

class Reader {
  pos: number;
  private view: DataView;
  constructor(readonly buf: Uint8Array, start = 0, readonly end = buf.length) {
    this.pos = start;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  private need(n: number) {
    if (this.pos + n > this.end) throw new RangeError(`protobuf: read past the end of the message (offset ${this.pos})`);
  }
  /** varint as two unsigned 32-bit halves */
  varint(): [number, number] {
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < 10; i++) {
      this.need(1);
      const b = this.buf[this.pos++];
      if (i < 4) lo |= (b & 0x7f) << (7 * i);
      else if (i === 4) {
        lo |= (b & 0x0f) << 28;
        hi |= (b & 0x7f) >> 4;
      } else hi |= (b & 0x7f) << (7 * i - 32);
      if (b < 0x80) return [lo >>> 0, hi >>> 0];
    }
    throw new RangeError("protobuf: varint longer than 10 bytes");
  }
  uint32(): number {
    return this.varint()[0];
  }
  fixed32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  fixed64(): [number, number] {
    const lo = this.fixed32();
    return [lo, this.fixed32()];
  }
  float(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  double(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }
  bytes(): Uint8Array {
    const n = this.uint32();
    this.need(n);
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  skip(wire: number, field: number) {
    switch (wire) {
      case Wire.Varint:
        this.varint();
        break;
      case Wire.I64:
        this.need(8);
        this.pos += 8;
        break;
      case Wire.Len: {
        const n = this.uint32();
        this.need(n);
        this.pos += n;
        break;
      }
      case Wire.SGroup:
        for (;;) {
          const tag = this.uint32();
          if ((tag & 7) === Wire.EGroup) {
            if (tag >>> 3 !== field) throw new Error("protobuf: mismatched end of group");
            break;
          }
          this.skip(tag & 7, tag >>> 3);
        }
        break;
      case Wire.I32:
        this.need(4);
        this.pos += 4;
        break;
      default:
        throw new Error(`protobuf: invalid wire type ${wire} at offset ${this.pos}`);
    }
  }
}

function toNumber([lo, hi]: [number, number], unsigned: boolean): number {
  if (!unsigned && hi >>> 31) {
    lo = (~lo + 1) >>> 0;
    hi = ~hi >>> 0;
    if (!lo) hi = (hi + 1) >>> 0;
    return -(lo + hi * 4294967296);
  }
  return lo + hi * 4294967296;
}

function zigzag64([lo, hi]: [number, number]): [number, number] {
  const mask = -(lo & 1);
  return [(((lo >>> 1) | (hi << 31)) ^ mask) >>> 0, ((hi >>> 1) ^ mask) >>> 0];
}

const PACKABLE = new Set<number>([T.double, T.float, T.int64, T.uint64, T.int32, T.fixed64, T.fixed32, T.bool, T.uint32, T.enum, T.sfixed32, T.sfixed64, T.sint32, T.sint64]);

// ---- FileDescriptorSet (a protobuf message itself, read with the same reader)

function readFields(buf: Uint8Array, onField: (field: number, wire: number, r: Reader) => void) {
  const r = new Reader(buf);
  while (r.pos < r.end) {
    const tag = r.uint32();
    const field = tag >>> 3;
    const wire = tag & 7;
    const before = r.pos;
    onField(field, wire, r);
    if (r.pos === before) r.skip(wire, field);
  }
}

function parseEnum(buf: Uint8Array): { name: string; def: EnumDef } {
  let name = "";
  const values = new Map<string, number>();
  let first: number | undefined;
  readFields(buf, (f, w, r) => {
    if (f === 1 && w === Wire.Len) name = utf8.decode(r.bytes());
    else if (f === 2 && w === Wire.Len) {
      let vn = "";
      let num = 0;
      readFields(r.bytes(), (g, gw, rr) => {
        if (g === 1 && gw === Wire.Len) vn = utf8.decode(rr.bytes());
        else if (g === 2 && gw === Wire.Varint) num = rr.uint32() | 0;
      });
      values.set(vn, num);
      if (first === undefined) first = num;
    }
  });
  return { name, def: { kind: "enum", first: first ?? 0, values } };
}

function parseField(buf: Uint8Array): FieldDef {
  const d: FieldDef = { name: "", number: 0, repeated: false, type: 0, typeName: "", inOneof: false };
  readFields(buf, (f, w, r) => {
    if (w === Wire.Len) {
      if (f === 1) d.name = utf8.decode(r.bytes());
      else if (f === 6) d.typeName = utf8.decode(r.bytes());
      else if (f === 7) d.defaultValue = utf8.decode(r.bytes());
    } else if (w === Wire.Varint) {
      const v = r.uint32();
      if (f === 3) d.number = v;
      else if (f === 4) d.repeated = v === 3;
      else if (f === 5) d.type = v;
      else if (f === 9) d.inOneof = true;
    }
  });
  if (!d.name) d.name = `field${d.number}`;
  return d;
}

function parseMessage(buf: Uint8Array, scope: string, defs: Map<string, Def>) {
  let name = "";
  const fields: FieldDef[] = [];
  const nested: Uint8Array[] = [];
  const enums: Uint8Array[] = [];
  readFields(buf, (f, w, r) => {
    if (w !== Wire.Len) return;
    if (f === 1) name = utf8.decode(r.bytes());
    else if (f === 2) fields.push(parseField(r.bytes()));
    else if (f === 3) nested.push(r.bytes());
    else if (f === 4) enums.push(r.bytes());
  });
  const full = `${scope}.${name}`;
  defs.set(full, { kind: "message", fields, byNumber: new Map(fields.map((x) => [x.number, x])) });
  for (const n of nested) parseMessage(n, full, defs);
  for (const e of enums) {
    const p = parseEnum(e);
    defs.set(`${full}.${p.name}`, p.def);
  }
}

/** Every message and enum of a FileDescriptorSet, by fully qualified name with a leading dot. */
export function parseDescriptorSet(set: Uint8Array): Map<string, Def> {
  const defs = new Map<string, Def>();
  readFields(set, (f, w, r) => {
    if (f !== 1 || w !== Wire.Len) return;
    let pkg = "";
    const messages: Uint8Array[] = [];
    const enums: Uint8Array[] = [];
    readFields(r.bytes(), (g, gw, rr) => {
      if (gw !== Wire.Len) return;
      if (g === 2) pkg = utf8.decode(rr.bytes());
      else if (g === 4) messages.push(rr.bytes());
      else if (g === 5) enums.push(rr.bytes());
    });
    const scope = pkg ? `.${pkg}` : "";
    for (const m of messages) parseMessage(m, scope, defs);
    for (const e of enums) {
      const p = parseEnum(e);
      defs.set(`${scope}.${p.name}`, p.def);
    }
  });
  return defs;
}

// ---- decoding

interface Bound {
  def: MessageDef;
  /** resolved message or enum definition per field number (message/group/enum fields only) */
  refs: Map<number, Def>;
  defaults: [string, () => unknown][];
}

function resolve(defs: Map<string, Def>, typeName: string, scope: string): Def {
  if (typeName.startsWith(".")) {
    const d = defs.get(typeName);
    if (d) return d;
  } else {
    // relative name: innermost scope first, as protoc does
    let s = scope;
    for (;;) {
      const d = defs.get(`${s}.${typeName}`);
      if (d) return d;
      if (!s) break;
      s = s.slice(0, Math.max(0, s.lastIndexOf(".")));
    }
  }
  throw new Error(`protobuf: no definition for type ${typeName}`);
}

function scalarDefault(f: FieldDef, ref: Def | undefined): unknown {
  const dv = f.defaultValue;
  if (f.type === T.enum) {
    const e = ref as EnumDef;
    if (dv !== undefined && dv !== "") return e.values.get(dv) ?? (/^-?\d+$/.test(dv) ? parseInt(dv, 10) : e.first);
    return e.first;
  }
  if (f.type === T.string) return dv ?? "";
  if (f.type === T.bytes) return dv ? new TextEncoder().encode(dv) : new Uint8Array(0);
  if (f.type === T.bool) return dv === "true" || dv === "TRUE";
  if (dv !== undefined && dv !== "") {
    if (/^-?\d+$/.test(dv)) return parseInt(dv, 10);
    const n = Number(dv === "inf" ? Infinity : dv === "-inf" ? -Infinity : dv);
    return Number.isNaN(n) && dv !== "nan" ? 0 : n;
  }
  return 0;
}

export class ProtobufType {
  private bound = new Map<MessageDef, Bound>();
  private constructor(
    private defs: Map<string, Def>,
    private root: MessageDef,
    private scopes: Map<MessageDef, string>,
  ) {}

  /** The message named `name` (with or without a leading dot) in a serialized FileDescriptorSet. */
  static fromDescriptorSet(set: Uint8Array, name: string): ProtobufType {
    const defs = parseDescriptorSet(set);
    const full = name.startsWith(".") ? name : `.${name}`;
    const root = defs.get(full);
    if (!root || root.kind !== "message") throw new Error(`protobuf: message ${name} not found in the schema`);
    const scopes = new Map<MessageDef, string>();
    for (const [k, d] of defs) if (d.kind === "message") scopes.set(d, k);
    return new ProtobufType(defs, root, scopes);
  }

  private bind(def: MessageDef): Bound {
    let b = this.bound.get(def);
    if (b) return b;
    const scope = this.scopes.get(def) ?? "";
    const refs = new Map<number, Def>();
    b = { def, refs, defaults: [] };
    this.bound.set(def, b);
    for (const f of def.fields) {
      if (f.type === T.message || f.type === T.group || f.type === T.enum || (f.typeName && !f.type)) {
        const r = resolve(this.defs, f.typeName, scope);
        refs.set(f.number, r);
        if (!f.type) f.type = r.kind === "enum" ? T.enum : T.message;
      }
      if (f.repeated) b.defaults.push([f.name, () => []]);
      else if (f.inOneof) continue;
      else if (f.type === T.message || f.type === T.group) b.defaults.push([f.name, () => null]);
      else {
        const v = scalarDefault(f, refs.get(f.number));
        b.defaults.push([f.name, v instanceof Uint8Array ? () => new Uint8Array(v) : () => v]);
      }
    }
    return b;
  }

  decode(data: Uint8Array): Record<string, unknown> {
    return this.read(this.root, new Reader(data), data.length, -1);
  }

  private read(def: MessageDef, r: Reader, end: number, group: number): Record<string, unknown> {
    const b = this.bind(def);
    const out: Record<string, unknown> = {};
    while (r.pos < end) {
      const tag = r.uint32();
      const num = tag >>> 3;
      const wire = tag & 7;
      if (wire === Wire.EGroup) {
        if (num !== group) throw new Error("protobuf: mismatched end of group");
        group = -1;
        break;
      }
      const f = def.byNumber.get(num);
      if (!f) {
        r.skip(wire, num);
        continue;
      }
      if (f.repeated) {
        const arr = (out[f.name] as unknown[]) ?? (out[f.name] = []);
        if (wire === Wire.Len && PACKABLE.has(f.type)) {
          const n = r.uint32();
          const stop = r.pos + n;
          if (stop > r.end) throw new RangeError("protobuf: packed field past the end of the message");
          while (r.pos < stop) arr.push(this.scalar(f, r));
        } else arr.push(this.value(f, b, r, wire));
      } else out[f.name] = this.value(f, b, r, wire);
    }
    if (group !== -1) throw new Error("protobuf: group not closed");
    for (const [name, d] of b.defaults) if (!(name in out)) out[name] = d();
    return out;
  }

  private value(f: FieldDef, b: Bound, r: Reader, wire: number): unknown {
    if (f.type === T.message) {
      const n = r.uint32();
      const end = r.pos + n;
      if (end > r.end) throw new RangeError("protobuf: nested message past the end of the message");
      const sub = new Reader(r.buf, r.pos, end);
      const v = this.read(b.refs.get(f.number) as MessageDef, sub, end, -1);
      r.pos = end;
      return v;
    }
    if (f.type === T.group) {
      if (wire !== Wire.SGroup) throw new Error(`protobuf: field ${f.name} is a group, wire type ${wire}`);
      return this.read(b.refs.get(f.number) as MessageDef, r, r.end, f.number);
    }
    return this.scalar(f, r);
  }

  private scalar(f: FieldDef, r: Reader): unknown {
    switch (f.type) {
      case T.double:
        return r.double();
      case T.float:
        return r.float();
      case T.int64:
        return toNumber(r.varint(), false);
      case T.uint64:
        return toNumber(r.varint(), true);
      case T.sint64:
        return toNumber(zigzag64(r.varint()), false);
      case T.fixed64:
        return toNumber(r.fixed64(), true);
      case T.sfixed64:
        return toNumber(r.fixed64(), false);
      case T.int32:
      case T.enum:
        return r.uint32() | 0;
      case T.uint32:
        return r.uint32();
      case T.sint32: {
        const v = r.uint32();
        return ((v >>> 1) ^ -(v & 1)) | 0;
      }
      case T.fixed32:
        return r.fixed32();
      case T.sfixed32:
        return r.fixed32() | 0;
      case T.bool:
        return r.varint()[0] !== 0 || false;
      case T.string:
        return utf8.decode(r.bytes());
      case T.bytes:
        return r.bytes();
      default:
        throw new Error(`protobuf: unsupported field type ${f.type} (${f.name})`);
    }
  }
}
