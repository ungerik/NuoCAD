// A .blend made into a model: the objects its scene shows, each mesh as its modifiers leave it, with its materials. What
// NuoCAD cannot work out as Blender would is left out and named, with the way round it: a .glb exported from Blender has
// every modifier applied. (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Blender files".)

import { beyondAFan, ImportError, texturesOf, type GlbMesh, type GlbNode, type ImportInput, type ImportOutput } from "../../lib/sdk.js";
import { BlendError, BlendFile, unpacked, type View } from "./file.js";
import { ImageBook } from "./images.js";
import { MaterialReader, type BlendMaterial, type Placement } from "./materials.js";
import { IDENTITY, inverse, local, mul, scaling, stored, translation, type Mat } from "./matrix.js";
import { faceCount, readMesh, type LayerWish, type Poly } from "./mesh.js";
import { arrayOf, MAX_CORNERS, MAX_PAIRS, mirror, mirrorOf, repeat, solidify, subdivide, subdivisionOf, thicknessOf, type Pairs } from "./modifiers.js";

/** The most triangles the model may have (a design's own limit is 5 million a file). Past it, smooth surfaces are
 *  subdivided less. */
const MAX_TRIANGLES = 4_500_000;
/** Past this many the file is refused. */
const MOST_TRIANGLES = 5_000_000;
/** The most corners or points a mesh may have between two modifiers. */
const MAX_GROWN = 3 * MAX_CORNERS;
/** The most levels a smooth surface is subdivided less. */
const MOST_LESS = 6;
const MAX_PLACES = 100_000;
/** The most steps the walks over a file's collections may take. Collections may hold each other, so a file of a few
 *  kilobytes can name more places than could ever be visited. */
const MAX_STEPS = 1_000_000;

/** What an object is, when it is no mesh; those without a word of their own hold nothing to show. */
const OTHER: Record<number, string> = { 2: "curve", 3: "surface", 4: "text", 5: "metaball", 26: "grease pencil drawing", 27: "hair", 28: "point cloud", 29: "volume" };

/** Modifiers that change how a mesh is lit or split, and neither its shape nor where its images lie. */
const HARMLESS = /^(EdgeSplit|WeightedNormal|Triangulate|NormalEdit|DataTransfer|WeightVG\w+|Collision)ModifierData$/;

const COARSER = "its smooth surface has fewer faces than in Blender: it is larger than a design can hold";

/** A mesh its modifiers make too large, which subdivided less may fit. */
class TooLarge extends BlendError {}

/** Blender: z up. glTF: y up. */
const Y_UP: Mat = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];

interface Place {
  readonly object: View;
  readonly at: Mat;
}

/** An object to read: a mesh, with its number of a material per slot. */
interface Item {
  readonly place: Place;
  readonly name: string;
  readonly data: View;
  readonly slots: (number | null)[];
}

export async function convert(input: ImportInput): Promise<ImportOutput> {
  const file = new BlendFile(await unpacked(input.bytes));
  return new Reader(file, input).model();
}

class Reader {
  private readonly warnings = new Map<string, string[]>();
  /** The warnings in the order they came; `first`: the first of its words. */
  private readonly spoken: { readonly what: string; readonly first: boolean }[] = [];
  private readonly images: ImageBook;
  private readonly reader: MaterialReader;
  private readonly materials: BlendMaterial[] = [];
  private readonly materialOf = new Map<number, number>();
  private readonly worlds = new Map<number, Mat>();
  private steps = 0;
  /** What the Array modifiers of the whole file may compare. */
  private readonly joining: Pairs = { pairs: MAX_PAIRS };

  constructor(private readonly file: BlendFile, private readonly input: ImportInput) {
    this.images = new ImageBook((path) => input.file(path), (w) => this.warn(w));
    this.reader = new MaterialReader(this.images, (w) => this.warn(w));
  }

  /** The same thing said of several objects is said once, naming them. */
  private warn(what: string, about?: string): void {
    let all = this.warnings.get(what);
    const first = !all;
    if (!all) this.warnings.set(what, (all = []));
    const more = about !== undefined && !all.includes(about);
    if (more) all.push(about);
    if (first || more) this.spoken.push({ what, first });
  }

  /** Takes back what is said from now on: it may not hold for the next try. */
  private saying(): () => void {
    const before = this.spoken.length;
    return () => {
      for (const { what, first } of this.spoken.splice(before).reverse()) {
        if (first) this.warnings.delete(what);
        else this.warnings.get(what)!.pop();
      }
      // An object's place is worked out once, and said to be uncertain then.
      this.worlds.clear();
    };
  }

  private said(): string[] {
    return [...this.warnings].map(([what, about]) => {
      if (!about.length) return what;
      const names = about.slice(0, 5).map((n) => `\`${n}\``).join(", ");
      return `${names}${about.length > 5 ? ` and ${about.length - 5} more` : ""}: ${what}`;
    });
  }

  async model(): Promise<ImportOutput> {
    const scene = this.scene();
    let places = this.places(scene);
    if (!places.some((p) => p.object.num("type") === 1)) {
      const every = this.file.kind("OB").filter((o) => o.num("type") === 1).map((object) => ({ object, at: this.world(object) }));
      if (every.length) this.warn("nothing the file's scene shows is a mesh: the hidden ones are taken");
      places = every;
    }
    const meshes: Item[] = [];
    for (const place of places) {
      const { object } = place, type = object.num("type"), name = object.name;
      if (type !== 1) {
        if (OTHER[type]) this.warn(`a ${OTHER[type]} is not read: make it a mesh in Blender (Object > Convert > Mesh)`, name);
        continue;
      }
      const data = object.ref("data");
      if (!data || data.code !== "ME") {
        this.warn("its mesh lies in another .blend file, which is not read: make it local in Blender (Object > Relations > Make Local > All)", name);
        continue;
      }
      try {
        meshes.push({ place, name, data, slots: await this.slotsOf(object, data) });
      } catch (e) {
        this.left(e, name);
      }
    }
    // Subdivided as Blender shows it, or each by a level less until the whole fits a design.
    const smooth = this.file.holds("SubsurfModifierData");
    const unsay = this.saying();
    let made = this.build(meshes, smooth ? 0 : MOST_LESS);
    for (let less = 1; smooth && made.triangles > MAX_TRIANGLES && less <= MOST_LESS; less++) {
      unsay();
      made = this.build(meshes, less);
      this.warn("its smooth surfaces have fewer faces than in Blender: the file is larger than a design can hold");
    }
    if (!made.triangles) throw new ImportError(`the file has no mesh NuoCAD can read${this.warnings.size ? ` (${this.said().join("; ")})` : ""}: export a .glb from Blender (File > Export > glTF 2.0, with Apply Modifiers)`);
    if ([...this.warnings.keys()].some((w) => w.includes(NOT_APPLIED))) this.warn("a .glb exported from Blender (File > Export > glTF 2.0, with Apply Modifiers) has every modifier applied");
    return {
      model: { nodes: made.nodes, meshes: made.meshes, ...(this.materials.length ? { materials: this.materials.map((m) => m.material) } : {}), images: this.images.images },
      warnings: this.said(),
      missing: [...this.images.missing],
    };
  }

  private left(e: unknown, name: string): void {
    if (!(e instanceof BlendError) && !(e instanceof RangeError)) throw e;
    this.warn(`is left out: ${e instanceof BlendError ? e.message : "it is damaged"}`, name);
  }

  private build(from: readonly Item[], less: number): { nodes: GlbNode[]; meshes: GlbMesh[]; triangles: number } {
    const nodes: GlbNode[] = [], meshes: GlbMesh[] = [], known = new Map<string, { mesh: number; triangles: number } | null>();
    let triangles = 0;
    const units = scaling(this.unit());
    for (const { place, name, data, slots } of from) {
      // Objects that share a mesh, its materials and no modifier of their own share it here too.
      const key = place.object.list("modifiers", "ModifierData").length || place.object.num("shapeflag", 0) & 1 ? `object ${place.object.key}` : `${data.key} ${slots.join()}`;
      let own = known.get(key);
      if (own === undefined) {
        own = null;
        try {
          const poly = this.fitting(place.object, () => readMesh(data, place.object, this.wish(slots), (w) => this.warn(w, name)), slots.length, less, name);
          const mesh = this.glb(name, poly, slots);
          if (mesh) own = { mesh: meshes.push(mesh) - 1, triangles: mesh.parts.reduce((n, p) => n + p.indices.length / 3, 0) };
        } catch (e) {
          this.left(e, name);
        }
        known.set(key, own);
      }
      if (!own) continue;
      triangles += own.triangles;
      if (triangles > MAX_TRIANGLES && less < MOST_LESS) break;
      if (triangles > MOST_TRIANGLES) throw new ImportError(`its model has more than ${MOST_TRIANGLES / 1e6} million triangles, more than a design can hold`);
      const m = mul(Y_UP, mul(units, place.at));
      nodes.push({ name, mesh: own.mesh, matrix: Array.from({ length: 16 }, (_, i) => m[4 * (i % 4) + Math.floor(i / 4)]!) });
    }
    return { nodes, meshes, triangles };
  }

  // The scene

  private scene(): View | null {
    const [global] = this.file.kind("GLOB");
    return global?.ref("curscene") ?? this.file.kind("SC")[0] ?? null;
  }

  /** Metres in one of the file's units; a scene without a unit system counts in metres, as Blender's exports do. */
  private unit(): number {
    const s = this.scene();
    if (!s?.has("unit")) return 1;
    const unit = s.in("unit"), length = unit.num("scale_length", 1);
    return unit.num("system", 0) !== 0 && Number.isFinite(length) && length > 0 ? length : 1;
  }

  /** The objects the scene shows, where they stand, a collection's once for each place it is put. */
  private places(scene: View | null): Place[] {
    const out: Place[] = [];
    if (!scene) return this.file.kind("OB").map((object) => ({ object, at: this.world(object) }));
    const seen = new Set<number>();
    const add = (o: View | null) => {
      if (!o || seen.has(o.key) || !this.here(o) || this.hidden(o)) return;
      seen.add(o.key);
      this.place(o, this.world(o), out, 0);
    };
    const layer = scene.has("view_layers") ? scene.list("view_layers")[0] : undefined;
    if (layer) {
      const eye = new Set(layer.list("object_bases").filter((b) => b.num("flag") & 256).map((b) => b.ref("object")?.key));
      const walk = (c: View, depth: number) => {
        const flag = c.num("flag"), collection = c.ref("collection");
        if (flag & 128 || !collection || collection.num("flag", 0) & 1 || depth > 64) return;
        // One excluded from the view layer (16) shows none of its own objects, but a collection in it may be included.
        for (const o of this.objectsOf(collection)) {
          const ob = flag & 16 ? null : o.ref("ob");
          if (ob && !eye.has(ob.key)) add(ob);
        }
        for (const child of c.list("layer_collections")) walk(child, depth + 1);
      };
      for (const c of layer.list("layer_collections")) walk(c, 0);
    } else {
      // Before 2.80: twenty layers, of which the scene shows some.
      const shown = scene.num("lay", -1);
      for (const b of scene.list("base")) if (b.num("lay", -1) & shown) add(b.ref("object"));
    }
    return out;
  }

  /** The objects of a collection, each counted as a step. */
  private objectsOf(collection: View): View[] {
    const all = collection.list("gobject");
    if ((this.steps += 1 + all.length) > MAX_STEPS) throw new ImportError("its collections hold each other too many times over to be read: export a .glb from Blender");
    return all;
  }

  /** Whether the object is in this file; one of another file is only named here. */
  private here(o: View): boolean {
    if (o.code === "OB") return true;
    this.warn("lies in another .blend file, which is not read: make it local in Blender (Object > Relations > Make Local > All)", o.has("name") ? o.text("name").slice(2) : "an object");
    return false;
  }

  private hidden(o: View): boolean {
    const flag = o.num("visibility_flag", o.num("restrictflag", 0));
    // Hidden in the view; or left out of pictures and drawn as a wire or a box: a helper, such as what a cut is made with.
    return (flag & 1) !== 0 || ((flag & 4) !== 0 && o.num("dt", 5) <= 2);
  }

  private place(o: View, at: Mat, out: Place[], depth: number): void {
    if (out.length >= MAX_PLACES) return this.warn(`the file places more than ${MAX_PLACES} objects: the first ones are read`);
    out.push({ object: o, at });
    const flag = o.num("transflag", 0), group = o.ref(o.has("instance_collection") ? "instance_collection" : "dup_group");
    if (flag & (16 | 512)) this.warn("the copies it makes at its corners or faces are not read", o.name);
    if (!(flag & 256) || !group || depth > 16) return;
    if (!group.has("gobject")) return this.warn("the collection it shows lies in another .blend file, which is not read", o.name);
    const from = group.nums(group.has("instance_offset") ? "instance_offset" : "dupli_ofs", 3);
    const base = mul(at, translation(-from[0]!, -from[1]!, -from[2]!));
    const walk = (c: View, d: number) => {
      if (d > 64 || c.num("flag", 0) & 1) return;
      for (const x of this.objectsOf(c)) {
        const ob = x.ref("ob");
        if (ob && this.here(ob) && !this.hidden(ob) && ob.key !== o.key) this.place(ob, mul(base, this.world(ob)), out, depth + 1);
      }
      for (const child of c.list("children")) {
        const inner = child.ref("collection");
        if (inner) walk(inner, d + 1);
      }
    };
    walk(group, 0);
  }

  private world(o: View, depth = 0): Mat {
    const known = this.worlds.get(o.key);
    if (known) return known;
    this.worlds.set(o.key, IDENTITY); // an object that is its own ancestor
    const parent = o.ref("parent"), kind = o.num("partype", 0) & 15;
    const moved = (o.has("constraints") && o.list("constraints").some((c) => !(c.num("flag", 0) & (4 | 512)))) || (parent !== null && kind >= 5);
    let m: Mat;
    if (moved && o.has("obmat")) m = stored(o, "obmat");
    else {
      if (moved) this.warn(kind >= 5 ? "it hangs on a bone or a corner of another object, whose place Blender works out: it may stand elsewhere" : "a constraint that places it is not worked out: it may stand elsewhere", o.name);
      m = local(o);
      if (parent?.code === "OB" && depth < 256) m = mul(mul(this.world(parent, depth + 1), stored(o, "parentinv")), m);
    }
    if (!m.every(Number.isFinite)) m = IDENTITY;
    this.worlds.set(o.key, m);
    return m;
  }

  // Materials

  /** Per material slot of an object: its number in the model, or null for a slot without one. */
  private async slotsOf(object: View, data: View): Promise<(number | null)[]> {
    const count = Math.max(0, Math.min(32767, data.num("totcol", 0)));
    const ofMesh = data.refs("mat", count), ofObject = object.refs("mat", count), bits = object.raw("matbits");
    const out: (number | null)[] = [];
    for (let i = 0; i < count; i++) {
      const ma = bits?.[i] ? ofObject[i] : ofMesh[i];
      if (!ma || ma.code !== "MA") {
        out.push(null);
        continue;
      }
      let n = this.materialOf.get(ma.key);
      if (n === undefined) this.materialOf.set(ma.key, (n = this.materials.push(await this.reader.read(ma)) - 1));
      out.push(n);
    }
    return out;
  }

  private wish(slots: readonly (number | null)[]): LayerWish {
    const of = (slot: number) => this.materials[slots[Math.min(slot, slots.length - 1)] ?? -1];
    return { uv: (s) => of(s)?.placement.layer ?? null, color: (s) => of(s)?.colors };
  }

  // Modifiers

  /** The mesh with its modifiers, subdivided `less` or as much less as it takes to fit. */
  private fitting(object: View, mesh: () => Poly, slots: number, less: number, name: string): Poly {
    const unsay = this.saying();
    for (let own = less; ; own++) {
      try {
        return this.modified(object, mesh(), slots, own, name);
      } catch (e) {
        if (!(e instanceof TooLarge)) throw e;
        unsay();
        this.warn(COARSER, name);
      }
    }
  }

  private modified(object: View, mesh: Poly, slots: number, less: number, name: string): Poly {
    let m = mesh;
    /** Whether a subdivision so far can do with a level less. */
    let finer = false;
    /** A chain of modifiers that each double a mesh soon has more than a computer holds. */
    const fits = (times: number) => {
      if (times * Math.max(m.corners.length, m.points.length / 3) > MAX_GROWN) throw new (finer ? TooLarge : BlendError)("with its modifiers it is larger than a design can hold");
    };
    for (const md of object.list("modifiers", "ModifierData")) {
      const kind = md.struct.name;
      // 1: shown in the view.
      if (!(md.as("ModifierData").num("mode") & 1) || HARMLESS.test(kind)) continue;
      if (kind === "MirrorModifierData") {
        const at = md.ref("mirror_ob"), back = at && inverse(this.world(at));
        const how = mirrorOf(md, back ? mul(back, this.world(object)) : IDENTITY);
        fits(2 ** how.axes.filter(Boolean).length);
        m = mirror(m, how);
      } else if (kind === "ArrayModifierData") {
        const at = md.ref("offset_ob"), back = at && inverse(this.world(object));
        const how = arrayOf(md, m, at && back ? mul(back, this.world(at)) : null);
        if (md.ref("start_cap") || md.ref("end_cap")) this.warn("the caps of its Array modifier are left out", name);
        if (how) {
          const done = repeat(m, how, this.joining);
          if (done.count < how.count) this.warn(`its Array modifier makes ${how.count} copies in Blender and ${done.count} here: more are larger than a design can hold`, name);
          if (done.apart) this.warn("the copies its Array modifier makes are not joined where they touch: they have too many points", name);
          m = done.mesh;
        } else this.skipped("Array along a curve", name);
      } else if (kind === "SolidifyModifierData") {
        if (md.text("defgrp_name")) this.warn("a vertex group that varies the thickness of its Solidify modifier is left out", name);
        fits(2);
        m = solidify(m, thicknessOf(md), slots);
      } else if (kind === "SubsurfModifierData") {
        const how = subdivisionOf(md), least = Math.min(1, how.levels), levels = Math.max(least, how.levels - less);
        finer ||= levels > least;
        const done = subdivide(m, { ...how, levels });
        if (done.levels < levels) this.warn(COARSER, name);
        m = done.mesh;
      } else if (kind === "NodesModifierData") {
        const group = md.ref("node_group")?.name ?? "";
        // What Auto Smooth became in 4.1: how the mesh is lit, not its shape.
        if (!/smooth by angle|auto smooth/i.test(group)) this.skipped(`Geometry Nodes${group ? ` (${group})` : ""}`, name);
      } else this.skipped(title(kind), name);
    }
    return m;
  }

  private skipped(modifier: string, name: string): void {
    this.warn(`${NOT_APPLIED} its ${modifier} modifier`, name);
  }

  // The model

  private glb(name: string, m: Poly, slots: readonly (number | null)[]): GlbMesh | null {
    if (!faceCount(m)) return null;
    const known = new Map<string, number>(), positions: number[] = [], uvs: number[] = [], colors: number[] = [];
    const byMaterial = new Map<number | null, number[]>();
    const place = (c: number, by: Placement | undefined): number => {
      const v = m.corners[c]!;
      let u = 0, w = 0;
      if (m.uvs) {
        u = m.uvs[2 * c]!;
        w = m.uvs[2 * c + 1]!;
        const t = by?.map;
        if (t) [u, w] = [t[0] * u + t[1] * w + t[2], t[3] * u + t[4] * w + t[5]];
        if (!Number.isFinite(u) || !Number.isFinite(w)) u = w = 0;
      }
      const key = `${v} ${m.uvs ? `${Math.fround(u)} ${Math.fround(w)}` : ""} ${m.colors ? `${m.colors[3 * c]} ${m.colors[3 * c + 1]} ${m.colors[3 * c + 2]}` : ""}`;
      let n = known.get(key);
      if (n === undefined) {
        known.set(key, (n = positions.length / 3));
        positions.push(m.points[3 * v]!, m.points[3 * v + 1]!, m.points[3 * v + 2]!);
        // glTF counts down from an image's top, Blender up from its bottom.
        if (m.uvs) uvs.push(u, 1 - w);
        if (m.colors) colors.push(m.colors[3 * c]!, m.colors[3 * c + 1]!, m.colors[3 * c + 2]!);
      }
      return n;
    };
    for (let f = 0; f < faceCount(m); f++) {
      const a = m.starts[f]!, n = m.starts[f + 1]! - a;
      if (n < 3) continue;
      const material = slots[Math.max(0, Math.min(m.slots[f]!, slots.length - 1))] ?? null;
      let into = byMaterial.get(material);
      if (!into) byMaterial.set(material, (into = []));
      const by = material === null ? undefined : this.materials[material]!.placement;
      const at = Array.from({ length: n }, (_, i) => place(a + i, by));
      const cut = n === 3 ? null : beyondAFan(at.map((v) => [positions[3 * v]!, positions[3 * v + 1]!, positions[3 * v + 2]!] as const));
      if (cut) for (const [x, y, z] of cut) into.push(at[x]!, at[y]!, at[z]!);
      else for (let i = 2; i < n; i++) into.push(at[0]!, at[i - 1]!, at[i]!);
    }
    if (!byMaterial.size) return null;
    return {
      name,
      positions: Float32Array.from(positions),
      ...(m.uvs && [...byMaterial.keys()].some((k) => k !== null && texturesOf(this.materials[k]!.material).length > 0) ? { uvs: Float32Array.from(uvs) } : {}),
      ...(m.colors ? { colors: Uint8Array.from(colors) } : {}),
      parts: [...byMaterial].map(([material, indices]) => ({ indices: Uint32Array.from(indices), ...(material !== null ? { material } : {}) })),
    };
  }
}

const NOT_APPLIED = "comes without";

/** `ShrinkwrapModifierData`: `Shrinkwrap`. */
const title = (kind: string): string => kind.replace(/ModifierData$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");

