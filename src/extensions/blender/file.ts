// Ported from solidcraft crates/io/src/blend/dna.rs at 0b976da3bc24 (solidcraft is MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): the block walk, the layouts the file itself describes (SDNA) and the way a pointer is
// resolved among the blocks of its own datablock. NuoCAD's own: the compressed files, the layouts by name in any
// version, lists, and that a damaged part of a file fails alone.
//
// A .blend is a dump of Blender's memory: blocks with the address each had, and one block (DNA1) naming every structure's
// fields. So a field is asked for by its name and read with the type the file says it has, whatever Blender wrote it.
// The file is untrusted: every offset is checked, and a walk along pointers ends.

import { ImportError } from "../../lib/sdk.js";

/** The most a compressed file may expand to. */
const MAX_EXPANDED = 2_000_000_000;
const MAX_BLOCKS = 5_000_000;

const starts = (b: Uint8Array, magic: readonly number[]) => magic.every((v, i) => b[i] === v);
const BLENDER = [0x42, 0x4c, 0x45, 0x4e, 0x44, 0x45, 0x52];
const isGzip = (b: Uint8Array) => starts(b, [0x1f, 0x8b, 8]);
/** A Zstandard frame, or one of its skippable frames. */
const isZstd = (b: Uint8Array) => starts(b, [0x28, 0xb5, 0x2f, 0xfd]) || (starts(b.subarray(1), [0x2a, 0x4d, 0x18]) && (b[0]! & 0xf0) === 0x50);

export function isBlend(b: Uint8Array): boolean {
  return starts(b, BLENDER);
}

/** Whether the bytes are packed the way Blender packs a file (its own check comes once they are unpacked). */
export function isPacked(b: Uint8Array): boolean {
  return isGzip(b) || isZstd(b);
}

/** The file as Blender wrote it, unpacked: before 3.0 it packed the whole with gzip, since then in many Zstandard frames. */
export async function unpacked(bytes: Uint8Array): Promise<Uint8Array> {
  if (isBlend(bytes)) return bytes;
  const parts: Uint8Array[] = [];
  let total = 0;
  const take = (chunk: Uint8Array) => {
    total += chunk.length;
    if (total > MAX_EXPANDED) throw new ImportError("the .blend file expands to more than 2 GB");
    if (total >= 7 && total - chunk.length < 7 && !isBlend(join(parts, chunk))) throw new ImportError("the file is packed, but holds no Blender file");
    parts.push(chunk);
  };
  try {
    if (isGzip(bytes)) {
      const { Gunzip } = await import("fflate");
      const stream = new Gunzip((chunk) => take(chunk));
      for (let at = 0; at < bytes.length; at += 1 << 20) stream.push(bytes.subarray(at, at + (1 << 20)), at + (1 << 20) >= bytes.length);
    } else if (isZstd(bytes)) {
      const { Decompress } = await import("fzstd");
      const stream = new Decompress((chunk) => take(chunk.slice()));
      for (let at = 0; at < bytes.length; at += 1 << 20) stream.push(bytes.subarray(at, at + (1 << 20)), at + (1 << 20) >= bytes.length);
    }
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError(`the .blend file cannot be unpacked: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out = join(parts);
  if (!isBlend(out)) throw new ImportError("the file is no Blender file");
  return out;
}

function join(parts: readonly Uint8Array[], last?: Uint8Array): Uint8Array {
  const all = last ? [...parts, last] : parts;
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) out.set(p, at), (at += p.length);
  return out;
}

/** A field of a structure as the file lays it out. */
interface Field {
  readonly type: string;
  readonly pointer: boolean;
  readonly offset: number;
  /** One element's bytes, and how many there are (`co[3]`: 3; `mat[4][4]`: 16). */
  readonly size: number;
  readonly count: number;
}

export interface Struct {
  readonly name: string;
  readonly size: number;
  readonly fields: ReadonlyMap<string, Field>;
}

interface Block {
  readonly code: string;
  readonly struct: number;
  readonly count: number;
  readonly address: bigint;
  readonly at: number;
  readonly length: number;
  /** The block of the datablock (object, mesh, material) it belongs to, by number. */
  readonly owner: number;
}

/** A damaged or unforeseen part: the object or material it belongs to is left out, not the file. */
export class BlendError extends Error {}

const NUMBERS: Record<string, (v: DataView, at: number, le: boolean) => number> = {
  char: (v, at) => v.getInt8(at),
  uchar: (v, at) => v.getUint8(at),
  int8_t: (v, at) => v.getInt8(at),
  uint8_t: (v, at) => v.getUint8(at),
  bool: (v, at) => v.getUint8(at),
  short: (v, at, le) => v.getInt16(at, le),
  ushort: (v, at, le) => v.getUint16(at, le),
  int: (v, at, le) => v.getInt32(at, le),
  uint32_t: (v, at, le) => v.getUint32(at, le),
  float: (v, at, le) => v.getFloat32(at, le),
  double: (v, at, le) => v.getFloat64(at, le),
  int64_t: (v, at, le) => Number(v.getBigInt64(at, le)),
  uint64_t: (v, at, le) => Number(v.getBigUint64(at, le)),
};

export class BlendFile {
  readonly bytes: Uint8Array;
  readonly data: DataView;
  readonly little: boolean;
  /** 4 or 8 bytes. */
  readonly pointer: number;
  /** 402 for Blender 4.2; 279 for 2.79. */
  readonly version: number;
  readonly blocks: Block[] = [];
  readonly structs: Struct[];
  private readonly byName = new Map<string, Struct>();
  private readonly datablocks = new Map<bigint, number>();
  private readonly local = new Map<number, Map<bigint, number>>();

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 17));
    // Before 5.0: BLENDER, `_` or `-` (4 or 8 byte pointers), `v` or `V` (little or big endian), 402.
    // Since: BLENDER, the header's length (17), `-`, the format's version (01), `v`, 0500.
    const old = /^BLENDER([_-])([vV])(\d{3})/.exec(head), modern = /^BLENDER17-01v(\d{4})$/.exec(head);
    if (!old && !modern) throw new ImportError(`the .blend file starts as no known version does (${JSON.stringify(head.slice(7))}): save it from a current Blender, or export a .glb`);
    this.little = !old || old[2] === "v";
    this.pointer = old?.[1] === "_" ? 4 : 8;
    this.version = Number((old?.[3] ?? modern?.[1])!);
    this.walk(modern !== null);
    const dna = this.blocks.find((b) => b.code === "DNA1");
    if (!dna) throw new ImportError("the .blend file is cut off: it ends before the part that describes it");
    this.structs = readDna(bytes.subarray(dna.at, dna.at + dna.length), this.little, this.pointer);
    for (const s of this.structs) this.byName.set(s.name, s);
  }

  private walk(modern: boolean): void {
    const { data: v, little: le, pointer } = this;
    const size = modern ? 32 : 16 + pointer;
    let at = modern ? 17 : 12, owner = 0;
    while (at + size <= this.bytes.length) {
      const code = String.fromCharCode(...this.bytes.subarray(at, at + 4)).replace(/\0+$/, "");
      if (code === "ENDB") return;
      if (this.blocks.length >= MAX_BLOCKS) throw new ImportError("the .blend file has too many parts");
      let struct: number, address: bigint, length: number, count: number;
      if (modern) {
        struct = v.getInt32(at + 4, le);
        address = v.getBigUint64(at + 8, le);
        length = Number(v.getBigInt64(at + 16, le));
        count = Number(v.getBigInt64(at + 24, le));
      } else {
        length = v.getInt32(at + 4, le);
        address = pointer === 8 ? v.getBigUint64(at + 8, le) : BigInt(v.getUint32(at + 8, le));
        struct = v.getInt32(at + 8 + pointer, le);
        count = v.getInt32(at + 12 + pointer, le);
      }
      at += size;
      if (!(length >= 0) || at + length > this.bytes.length) throw new ImportError("the .blend file is cut off or damaged");
      const n = this.blocks.length;
      // Blender may give a freed address to a part of another datablock: each datablock resolves its own first.
      if (code === "DATA") {
        let own = this.local.get(owner);
        if (!own) this.local.set(owner, (own = new Map()));
        own.set(address, n);
      } else {
        owner = n;
        if (address) this.datablocks.set(address, n);
      }
      this.blocks.push({ code, struct, count, address, at, length, owner });
      at += length;
    }
  }

  struct(name: string): Struct | undefined {
    return this.byName.get(name);
  }

  /** The first structure of a block. */
  view(n: number): View {
    const b = this.blocks[n]!;
    const s = this.structs[b.struct];
    if (!s || b.length < s.size) throw new BlendError("a part of the file is shorter than its kind");
    return new View(this, s, b.at, b.owner, n);
  }

  /** The datablocks of a kind (`OB`, `ME`, `MA`), in the file's order. */
  kind(code: string): View[] {
    const out: View[] = [];
    for (let i = 0; i < this.blocks.length; i++) if (this.blocks[i]!.code === code) out.push(this.view(i));
    return out;
  }

  /** The number of the block an address names, seen from a datablock's parts. */
  find(address: bigint, owner: number): number | undefined {
    return address ? (this.local.get(owner)?.get(address) ?? this.datablocks.get(address)) : undefined;
  }
}

/** One structure in the file. */
export class View {
  constructor(
    readonly file: BlendFile,
    readonly struct: Struct,
    /** Where it starts in the file's bytes. */
    readonly at: number,
    private readonly owner: number,
    private readonly block: number,
  ) {}

  /** Tells one structure from another, also a view made twice. */
  get key(): number {
    return this.at;
  }

  get code(): string {
    return this.file.blocks[this.block]!.code;
  }

  has(name: string): boolean {
    return this.struct.fields.has(name);
  }

  private field(name: string): Field {
    const f = this.struct.fields.get(name);
    if (!f) throw new BlendError(`${this.struct.name} has no ${name} in this version`);
    return f;
  }

  /** A number, or `otherwise` when this version has no such field. */
  num(name: string, otherwise?: number, i = 0): number {
    if (otherwise !== undefined && !this.has(name)) return otherwise;
    const f = this.field(name);
    const read = f.pointer ? undefined : NUMBERS[f.type];
    if (!read || i >= f.count) throw new BlendError(`${this.struct.name}.${name} is no number`);
    return read(this.file.data, this.at + f.offset + i * f.size, this.file.little);
  }

  nums(name: string, count: number): number[] {
    return Array.from({ length: count }, (_, i) => this.num(name, undefined, i));
  }

  /** The text in a field of characters. */
  text(name: string): string {
    const f = this.field(name);
    return textAt(this.file.bytes, this.at + f.offset, f.size * f.count);
  }

  address(name: string): bigint {
    if (!this.has(name)) return 0n;
    const f = this.field(name);
    if (!f.pointer) throw new BlendError(`${this.struct.name}.${name} is no pointer`);
    return this.addressAt(this.at + f.offset);
  }

  private addressAt(at: number): bigint {
    return this.file.pointer === 8 ? this.file.data.getBigUint64(at, this.file.little) : BigInt(this.file.data.getUint32(at, this.file.little));
  }

  /** What a pointer names, or null for one that names nothing in the file. */
  ref(name: string): View | null {
    return this.resolve(this.address(name));
  }

  private resolve(address: bigint): View | null {
    const n = this.file.find(address, this.owner);
    return n === undefined ? null : this.file.view(n);
  }

  /** The bytes a pointer names, whatever they hold. */
  raw(name: string): Uint8Array | null {
    const n = this.file.find(this.address(name), this.owner);
    if (n === undefined) return null;
    const b = this.file.blocks[n]!;
    return this.file.bytes.subarray(b.at, b.at + b.length);
  }

  /** The pointers in the array a pointer names, each as what it names. */
  refs(name: string, count: number): (View | null)[] {
    const n = this.file.find(this.address(name), this.owner);
    if (n === undefined) return [];
    const b = this.file.blocks[n]!, width = this.file.pointer;
    return Array.from({ length: Math.min(count, Math.floor(b.length / width)) }, (_, i) => this.resolve(this.addressAt(b.at + i * width)));
  }

  /** The array of structures a pointer names; `type` when the file does not say it (raw data). */
  array(name: string, count: number, type?: string): View[] {
    const n = this.file.find(this.address(name), this.owner);
    if (n === undefined) return [];
    const b = this.file.blocks[n]!;
    const s = type ? this.file.struct(type) : this.file.structs[b.struct];
    if (!s?.size) return [];
    if (count * s.size > b.length) throw new BlendError(`${this.struct.name}.${name} holds fewer than its ${count} parts`);
    return Array.from({ length: count }, (_, i) => new View(this.file, s, b.at + i * s.size, b.owner, n));
  }

  /** The structure in a field of this one. */
  in(name: string): View {
    const f = this.field(name), s = this.file.struct(f.type);
    if (f.pointer || !s) throw new BlendError(`${this.struct.name}.${name} is no structure`);
    return new View(this.file, s, this.at + f.offset, this.owner, this.block);
  }

  /** This structure read as the one it begins with (every modifier begins with a ModifierData). */
  as(type: string): View {
    const s = this.file.struct(type);
    if (!s) throw new BlendError(`the file knows no ${type}`);
    return s === this.struct ? this : new View(this.file, s, this.at, this.owner, this.block);
  }

  /** The structures of a linked list, in order; `link` names the structure that holds `next` when it is not theirs. */
  list(name: string, link?: string): View[] {
    if (!this.has(name)) return [];
    const out: View[] = [], seen = new Set<number>();
    let v = this.in(name).ref("first");
    while (v && !seen.has(v.at)) {
      seen.add(v.at);
      out.push(v);
      v = (link ? v.as(link) : v).ref("next");
    }
    return out;
  }

  /** A datablock's name without its two letters (`OBCube`: `Cube`). */
  get name(): string {
    return this.in("id").text("name").slice(2);
  }
}

export function textAt(bytes: Uint8Array, at: number, max: number): string {
  let end = at;
  while (end < at + max && end < bytes.length && bytes[end]) end++;
  return new TextDecoder().decode(bytes.subarray(at, end));
}

/** The structures the file describes: names, types, their sizes, and each structure's fields one after the other. */
function readDna(b: Uint8Array, le: boolean, pointer: number): Struct[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const tag = (t: string) => {
    if (textAt(b, at, 4) !== t) throw new ImportError(`the .blend file's description of itself is damaged (no ${t})`);
    at += 4;
  };
  const align = () => void (at = (at + 3) & ~3);
  const int = () => ((at += 4), v.getInt32(at - 4, le));
  const short = () => ((at += 2), v.getUint16(at - 2, le));
  const strings = () => {
    const out: string[] = [];
    for (let n = int(); n > 0 && at < b.length; n--) {
      const s = textAt(b, at, 4096);
      out.push(s);
      at += new TextEncoder().encode(s).length + 1;
    }
    align();
    return out;
  };
  try {
    tag("SDNA");
    tag("NAME");
    const names = strings();
    tag("TYPE");
    const types = strings();
    tag("TLEN");
    const sizes = types.map(short);
    align();
    tag("STRC");
    const structs: Struct[] = [];
    for (let n = int(); n > 0; n--) {
      const type = short(), fields = new Map<string, Field>();
      let offset = 0;
      for (let k = short(); k > 0; k--) {
        const t = short(), raw = names[short()]!;
        const isPointer = raw.includes("*");
        const count = [...raw.matchAll(/\[(\d+)\]/g)].reduce((c, m) => c * Number(m[1]), 1);
        const size = isPointer ? pointer : sizes[t]!;
        fields.set(/^[(*]*(\w+)/.exec(raw)![1]!, { type: types[t]!, pointer: isPointer, offset, size, count });
        offset += size * count;
      }
      structs.push({ name: types[type]!, size: sizes[type]!, fields });
    }
    return structs;
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError("the .blend file's description of itself is damaged");
  }
}
