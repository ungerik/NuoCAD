// Writes small .blend files for tests of the Blender extension (src/extensions/blender/): the structures below with only
// the fields NuoCAD reads, described by the file itself as Blender 3.0 does. A block is any structure or bytes; a pointer
// is given as the block it names.

const STRUCTS = {
  ID: ["char name[66]"],
  ListBase: ["void *first", "void *last"],
  Scene: ["ID id", "ListBase view_layers"],
  ViewLayer: ["void *next", "ListBase object_bases", "ListBase layer_collections"],
  Base: ["void *next", "void *object", "short flag"],
  LayerCollection: ["void *next", "void *collection", "int flag", "ListBase layer_collections"],
  Collection: ["ID id", "ListBase gobject", "ListBase children", "int flag", "float instance_offset[3]"],
  CollectionObject: ["void *next", "void *ob"],
  CollectionChild: ["void *next", "void *collection"],
  Object: ["ID id", "short type", "short transflag", "short visibility_flag", "void *data", "void *instance_collection", "float loc[3]", "float size[3]", "float rot[3]", "float drot[3]", "float rotAxis[3]", "float drotAxis[3]", "float rotAngle", "float drotAngle", "short rotmode", "ListBase modifiers", "ListBase constraints"],
  bConstraint: ["void *next", "short flag"],
  Mesh: ["ID id", "int totvert", "int totpoly", "int totloop", "short totcol", "void **mat", "MVert *mvert", "MPoly *mpoly", "MLoop *mloop"],
  MVert: ["float co[3]"],
  MPoly: ["int loopstart", "int totloop", "short mat_nr"],
  MLoop: ["int v"],
  ModifierData: ["void *next", "int mode"],
  MirrorModifierData: ["ModifierData modifier", "short flag", "float tolerance", "float bisect_threshold", "void *mirror_ob"],
  ArrayModifierData: ["ModifierData modifier", "void *start_cap", "void *end_cap", "void *offset_ob", "float offset[3]", "float scale[3]", "float length", "float merge_dist", "int fit_type", "int offset_type", "int flags", "int count"],
  MultiresModifierData: ["ModifierData modifier"],
  SubsurfModifierData: ["ModifierData modifier", "short subdivType", "short levels"],
  Material: ["ID id", "char use_nodes", "void *nodetree", "float r", "float g", "float b", "float metallic", "float roughness", "char blend_method", "float alpha_threshold"],
  bNodeTree: ["ID id", "ListBase nodes", "ListBase links"],
  bNode: ["void *next", "char idname[64]", "short type", "short flag", "short custom1", "void *id", "void *storage", "ListBase inputs"],
  bNodeSocket: ["void *next", "char identifier[64]", "char name[64]", "void *default_value"],
  bNodeSocketValueRGBA: ["float value[4]"],
  bNodeSocketValueFloat: ["float value"],
  bNodeLink: ["void *next", "int flag", "void *fromnode", "void *fromsock", "void *tosock"],
  Image: ["ID id", "char filepath[256]", "short source"],
} as const;
type StructName = keyof typeof STRUCTS;

export interface Values {
  [field: string]: number | string | readonly number[] | Block | Values | undefined;
}
export class Block {
  constructor(readonly code: string, readonly struct: StructName, readonly values: readonly Values[] | readonly Block[] | Uint8Array, readonly address: bigint) {}
  /** The one structure of the block, to fill in what points back at it. */
  get own(): Values {
    return (this.values as Values[])[0]!;
  }
}

const SIZES: Record<string, number> = { void: 0, char: 1, short: 2, int: 4, float: 4 };
const parsed = (field: string) => {
  const [, type, stars, name, count] = /^(\w+) (\**)(\w+)(?:\[(\d+)\])?$/.exec(field)!;
  return { type: type!, pointer: stars !== "", name: name!, count: Number(count ?? 1), full: field.slice(type!.length + 1) };
};
const sizeOf = (type: string): number =>
  SIZES[type] ?? STRUCTS[type as StructName].map(parsed).reduce((n, f) => n + f.count * (f.pointer ? 8 : sizeOf(f.type)), 0);

export class BlendWriter {
  private readonly blocks: Block[] = [];

  private block(code: string, struct: StructName, values: Block["values"]): Block {
    const b = new Block(code, struct, values, BigInt(0x1000 * (this.blocks.length + 1)));
    this.blocks.push(b);
    return b;
  }
  /** One structure; `code`: the kind of datablock it is (`OB`, `ME`). */
  add(struct: StructName, values: Values = {}, code = "TEST"): Block {
    return this.block(code, struct, [values]);
  }
  array(struct: StructName, values: readonly Values[]): Block {
    return this.block("TEST", struct, values);
  }
  /** An array of pointers. */
  pointers(to: readonly Block[]): Block {
    return this.block("TEST", "ID", to);
  }
  /** A linked list of blocks; `inside`: the field that holds `next`. */
  list(all: readonly Block[], inside?: string): Values {
    all.forEach((b, i) => {
      const at = inside ? (b.own[inside] as Values) : b.own;
      at["next"] = all[i + 1];
    });
    return all.length ? { first: all[0]!, last: all.at(-1)! } : {};
  }

  // What most files need

  /** A mesh of faces over points. */
  mesh(name: string, points: readonly (readonly number[])[], faces: readonly (readonly number[])[], materials: readonly Block[] = []): Block {
    let at = 0;
    const polys = faces.map((f, i) => ({ loopstart: (at += f.length) - f.length, totloop: f.length, mat_nr: Math.min(i, Math.max(0, materials.length - 1)) }));
    return this.add("Mesh", {
      id: { name: `ME${name}` }, totvert: points.length, totpoly: faces.length, totloop: at, totcol: materials.length,
      ...(materials.length ? { mat: this.pointers(materials) } : {}),
      mvert: this.array("MVert", points.map((co) => ({ co }))), mpoly: this.array("MPoly", polys), mloop: this.array("MLoop", faces.flat().map((v) => ({ v }))),
    }, "ME");
  }
  object(name: string, data: Block | undefined, more: Values = {}): Block {
    return this.add("Object", { id: { name: `OB${name}` }, type: data ? 1 : 0, data, size: [1, 1, 1], rotmode: 1, ...more }, "OB");
  }
  collection(name: string, objects: readonly Block[], children: readonly Block[] = []): Block {
    return this.add("Collection", {
      id: { name: `GR${name}` },
      gobject: this.list(objects.map((ob) => this.add("CollectionObject", { ob }))),
      children: this.list(children.map((collection) => this.add("CollectionChild", { collection }))),
    }, "GR");
  }
  /** A scene that shows the objects. */
  scene(objects: readonly Block[]): Block {
    const layer = this.add("LayerCollection", { collection: this.collection("Scene", objects) });
    const view = this.add("ViewLayer", { layer_collections: this.list([layer]) });
    return this.add("Scene", { id: { name: "SCScene" }, view_layers: this.list([view]) }, "SC");
  }
  /** A node with its inputs by name, each a value, a colour or another node whose output it takes. */
  node(tree: NodeTree, idname: string, inputs: Readonly<Record<string, number | readonly number[] | Block>> = {}, more: Values = {}): Block {
    const sockets = Object.entries(inputs).map(([name, v]) => {
      const value = v instanceof Block ? undefined : typeof v === "number" ? this.add("bNodeSocketValueFloat", { value: v }) : this.add("bNodeSocketValueRGBA", { value: v });
      return { from: v instanceof Block ? v : null, socket: this.add("bNodeSocket", { identifier: name, name, default_value: value }) };
    });
    const node = this.add("bNode", { idname, inputs: this.list(sockets.map((s) => s.socket)), ...more });
    tree.nodes.push(node);
    for (const { from, socket } of sockets) if (from) tree.links.push(this.add("bNodeLink", { fromnode: from, fromsock: tree.out(this), tosock: socket }));
    return node;
  }
  tree(from: NodeTree): Block {
    return this.add("bNodeTree", { id: { name: "NTNodes" }, nodes: this.list(from.nodes), links: this.list(from.links) }, "NT");
  }
  material(name: string, more: Values = {}): Block {
    return this.add("Material", { id: { name: `MA${name}` }, r: 0.8, g: 0.8, b: 0.8, roughness: 0.5, ...more }, "MA");
  }

  file(): Uint8Array {
    const out: Uint8Array[] = [];
    const head = (code: string, length: number, address: bigint, struct: number, count: number) => {
      const h = new Uint8Array(24), v = new DataView(h.buffer);
      h.set(new TextEncoder().encode(code));
      v.setInt32(4, length, true);
      v.setBigUint64(8, address, true);
      v.setInt32(16, struct, true);
      v.setInt32(20, count, true);
      return h;
    };
    const names = Object.keys(STRUCTS);
    out.push(new TextEncoder().encode("BLENDER-v300"));
    for (const b of this.blocks) {
      const bytes = bytesOf(b);
      out.push(head(b.code, bytes.length, b.address, names.indexOf(b.struct), Array.isArray(b.values) ? b.values.length : 1), bytes);
    }
    const dna = description();
    out.push(head("DNA1", dna.length, 1n, 0, 1), dna, head("ENDB", 0, 0n, 0, 0));
    return Uint8Array.from(Buffer.concat(out));
  }
}

/** The nodes and links of a material or a group as they are put together. */
export class NodeTree {
  readonly nodes: Block[] = [];
  readonly links: Block[] = [];
  private socket: Block | null = null;
  /** The output every link here comes from: named `Color`, the group's output of that name. */
  out(w: BlendWriter): Block {
    return (this.socket ??= w.add("bNodeSocket", { identifier: "Color", name: "Color" }));
  }
}

function bytesOf(b: Block): Uint8Array {
  if (b.values instanceof Uint8Array) return b.values;
  const each = b.values[0] instanceof Block ? 8 : sizeOf(b.struct), bytes = new Uint8Array(each * b.values.length), v = new DataView(bytes.buffer);
  b.values.forEach((x, i) => {
    if (x instanceof Block) v.setBigUint64(8 * i, x.address, true);
    else put(bytes, v, i * each, b.struct, x);
  });
  return bytes;
}

function put(bytes: Uint8Array, v: DataView, start: number, struct: StructName, values: Values): void {
  let at = start;
  const fields = STRUCTS[struct].map(parsed);
  for (const name of Object.keys(values)) if (!fields.some((f) => f.name === name)) throw new Error(`${struct} has no ${name} here`);
  for (const f of fields) {
    const x = values[f.name], size = f.pointer ? 8 : sizeOf(f.type);
    if (x instanceof Block) v.setBigUint64(at, x.address, true);
    else if (typeof x === "string") bytes.set(new TextEncoder().encode(x).subarray(0, f.count - 1), at);
    else if (typeof x === "number" || Array.isArray(x)) [x].flat().forEach((n: number, k) => {
      const to = at + k * size;
      if (f.type === "float") v.setFloat32(to, n, true);
      else if (f.type === "int") v.setInt32(to, n, true);
      else if (f.type === "short") v.setInt16(to, n, true);
      else v.setInt8(to, n);
    });
    else if (x) put(bytes, v, at, f.type as StructName, x as Values);
    at += size * f.count;
  }
}

/** The DNA1 block: names, types, sizes and the structures over them. */
function description(): Uint8Array {
  const structs = Object.entries(STRUCTS).map(([name, fields]) => ({ name, fields: fields.map(parsed) }));
  const names = [...new Set(structs.flatMap((s) => s.fields.map((f) => f.full)))], types = [...Object.keys(SIZES), ...structs.map((s) => s.name)];
  const bytes: number[] = [];
  const text = (t: string) => bytes.push(...new TextEncoder().encode(t));
  const short = (n: number) => bytes.push(n & 255, n >> 8);
  const int = (n: number) => bytes.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >> 24);
  const align = () => { while (bytes.length % 4) bytes.push(0); };
  const strings = (tag: string, all: readonly string[]) => {
    text(tag);
    int(all.length);
    for (const s of all) text(`${s}\0`);
    align();
  };
  text("SDNA");
  strings("NAME", names);
  strings("TYPE", types);
  text("TLEN");
  for (const t of types) short(sizeOf(t));
  align();
  text("STRC");
  int(structs.length);
  for (const s of structs) {
    short(types.indexOf(s.name));
    short(s.fields.length);
    for (const f of s.fields) short(types.indexOf(f.type)), short(names.indexOf(f.full));
  }
  return Uint8Array.from(bytes);
}
