// What a Blender material comes to in the parts a glTF material has: a colour, an opacity, a metalness, a roughness, a
// glow and the images behind them. Blender's material is a graph of nodes; this follows it from the material's output
// back to its shader and to the images and values its inputs come from. A node that changes a colour on the way (curves,
// a hue shift) is passed through without its effect, a pattern Blender works out (noise, wood) becomes its mean colour,
// and either is said. Written from Blender's manual and the structures a file describes itself; no code of Blender's.

import { errorText, linearHex, type MeshMaterial, type MeshTexture, type TextureWrap } from "../../lib/sdk.js";
import { BlendError, type View } from "./file.js";
import type { ImageBook } from "./images.js";

/** Where an image lies on a mesh. */
export interface Placement {
  /** A layer of image places by name; null: the mesh's active one. */
  readonly layer: string | null;
  /** u' = a·u + b·v + c, v' = d·u + e·v + f, in Blender's upward v; absent: as it is. */
  readonly map?: readonly [number, number, number, number, number, number];
}

export interface BlendMaterial {
  readonly material: MeshMaterial;
  readonly placement: Placement;
  /** The colour layer it is painted with; undefined: none. */
  readonly colors?: string | null;
}

interface ImageUse {
  readonly image: View;
  readonly wrap: TextureWrap;
  /** Null: laid on in a way a mesh's image places cannot tell (from the view, from six sides). */
  readonly placement: Placement | null;
}

/** A colour or a value an input comes to: `value` alone, or multiplying an image or the mesh's own colours. */
interface Ink {
  readonly value: readonly number[];
  readonly image?: ImageUse;
  /** Of the image: its colours, or one channel (0 red to 3 alpha). */
  readonly channel?: "color" | 0 | 1 | 2 | 3;
  /** One less the image's value. */
  readonly invert?: boolean;
  readonly layer?: string | null;
}

interface Graph {
  readonly nodes: readonly View[];
  /** By the input's own place in the file: where it comes from. */
  readonly links: ReadonlyMap<number, { node: View; socket: View }>;
  /** The group node this graph is inside of. */
  readonly outside?: { readonly graph: Graph; readonly node: View };
  /** How many groups it is inside of. */
  readonly level: number;
  /** What has been worked out in it, by the input's place in the file (the group's node's for a graph inside it): each
   *  input once, however many ways lead to it. */
  readonly inks: Map<number, Ink>;
  readonly surfaces: Map<number, Surface | null>;
  readonly inside: Map<number, Graph>;
}

/** What a shader comes to. */
interface Surface {
  readonly color: Ink;
  readonly metallic: Ink;
  readonly roughness: Ink;
  readonly alpha: Ink;
  readonly normal?: { readonly image: ImageUse; readonly strength: number };
  readonly glow?: Ink;
  /** Light alone, without a surface. */
  readonly unlit?: true;
  /** Light goes through: glass. */
  readonly clear?: number;
  readonly invisible?: true;
}

const constant = (...value: number[]): Ink => ({ value });
const WHITE = constant(1, 1, 1, 1);
/** The longest way from a material's output to a colour, in nodes: each input is worked out once, so only this bounds it. */
const MAX_DEPTH = 500;
/** The most groups inside each other, and the most nodes, links and inputs read for all of a file's materials. */
const MAX_LEVEL = 32;
const MAX_STEPS = 2_000_000;
const GREY = constant(0.5, 0.5, 0.5, 1);

const kind = (n: View): string => (n.has("idname") ? n.text("idname") : "").replace(/^Undefined\[(\w+)\]$/, "$1");

/** A node's inputs, in order and by what they are called; the first of a name counts. */
interface Inputs {
  readonly all: readonly View[];
  readonly ids: ReadonlyMap<string, View>;
  readonly names: ReadonlyMap<string, View>;
}

function graphOf(tree: View, outside?: Graph["outside"]): Graph {
  const links = new Map<number, { node: View; socket: View }>();
  for (const l of tree.list("links")) {
    const node = l.ref("fromnode"), socket = l.ref("fromsock"), to = l.ref("tosock");
    // 16: a link switched off (muted), which Blender leaves out.
    if (node && socket && to && !(l.num("flag", 0) & 16)) links.set(to.key, { node, socket });
  }
  return { nodes: tree.list("nodes"), links, ...(outside ? { outside } : {}), level: outside ? outside.graph.level + 1 : 0, inks: new Map(), surfaces: new Map(), inside: new Map() };
}

/** Reads one material; `say` hears what could not be taken over, in words. */
export class MaterialReader {
  private depth = 0;
  private steps = 0;
  private notes = new Set<string>();
  private readonly inputsOf = new Map<number, Inputs>();

  constructor(private readonly images: ImageBook, private readonly say: (what: string) => void) {}

  async read(ma: View): Promise<BlendMaterial> {
    this.notes = new Set();
    this.depth = 0;
    const name = ma.name || "Material";
    let surface: Surface | null = null;
    const tree = ma.num("use_nodes", 0) ? ma.ref("nodetree") : null;
    if (tree) {
      try {
        const graph = this.opened(tree);
        const outputs = graph.nodes.filter((n) => kind(n) === "ShaderNodeOutputMaterial");
        const output = outputs.find((n) => n.num("flag") & 64) ?? outputs[0];
        const input = output && this.input(output, "Surface");
        if (output && input) surface = this.surface(graph, input);
      } catch (e) {
        this.notes.add(`its nodes cannot be read (${errorText(e)})`);
      }
    }
    surface ??= plain(ma);
    const out = await this.finish(name, surface, ma);
    if (this.notes.size) this.say(`material \`${name}\`: ${[...this.notes].join("; ")}`);
    return out;
  }

  private opened(tree: View, outside?: Graph["outside"]): Graph {
    const graph = graphOf(tree, outside);
    this.count(graph.nodes.length + graph.links.size);
    return graph;
  }

  private count(steps: number): void {
    if ((this.steps += steps) > MAX_STEPS) throw new BlendError("they hold each other too many times over");
  }

  private inputs(node: View): Inputs {
    let own = this.inputsOf.get(node.key);
    if (!own) {
      const all = node.list("inputs"), by = (name: string) => new Map(all.map((s) => [s.text(name), s] as const).reverse());
      this.count(all.length);
      this.inputsOf.set(node.key, (own = { all, ids: by("identifier"), names: by("name") }));
    }
    return own;
  }

  /** One node further from the output. A way cut short would give a colour that is not the material's. */
  private deeper(): void {
    if (++this.depth > MAX_DEPTH) throw new BlendError(`they lie more than ${MAX_DEPTH} deep`);
  }

  private input(node: View, name: string): View | null {
    const { ids, names } = this.inputs(node);
    return ids.get(name) ?? names.get(name) ?? null;
  }

  /** What an input is linked to, through reroutes and in and out of groups; null for an input with its own value. */
  private source(graph: Graph, socket: View): { graph: Graph; node: View; socket: View } | { graph: Graph; value: View } {
    let g = graph, s = socket;
    for (let i = 0; i < 256; i++) {
      const from = g.links.get(s.key);
      if (!from) return { graph: g, value: s };
      const type = kind(from.node);
      if (from.node.num("flag", 0) & 512) {
        // A node switched off (muted) hands on its first input of the output's kind, a linked one before others; never the
        // factor of a Mix.
        const alike = this.inputs(from.node).all.filter((x) => x.num("type", 0) === from.socket.num("type", 0) && !x.text("identifier").startsWith("Factor"));
        const inner = alike.find((x) => g.links.has(x.key)) ?? alike[0];
        if (!inner) return { graph: g, value: s };
        s = inner;
      } else if (type === "NodeReroute") {
        const inner = this.inputs(from.node).all[0];
        if (!inner) return { graph: g, value: s };
        s = inner;
      } else if (type === "ShaderNodeGroup" || (type === "" && from.node.num("type") === 2)) {
        const tree = from.node.ref("id");
        if (!tree || g.level >= MAX_LEVEL) return { graph: g, value: s };
        let inside = g.inside.get(from.node.key);
        if (!inside) g.inside.set(from.node.key, (inside = this.opened(tree, { graph: g, node: from.node })));
        const outputs = inside.nodes.filter((n) => kind(n) === "NodeGroupOutput");
        const out = outputs.find((n) => n.num("flag") & 64) ?? outputs[0];
        const inner = out && this.inputs(out).ids.get(from.socket.text("identifier"));
        if (!inner) return { graph: g, value: s };
        g = inside;
        s = inner;
      } else if (type === "NodeGroupInput" && g.outside) {
        const { graph: outer, node } = g.outside;
        const inner = this.inputs(node).ids.get(from.socket.text("identifier"));
        if (!inner) return { graph: g, value: s };
        g = outer;
        s = inner;
      } else return { graph: g, node: from.node, socket: from.socket };
    }
    return { graph: g, value: s };
  }

  private own(socket: View): Ink {
    const d = socket.ref("default_value");
    const f = d?.struct.fields.get("value");
    return d && f ? { value: d.nums("value", f.count) } : constant(0);
  }

  private ink(graph: Graph, node: View, name: string, otherwise: Ink): Ink {
    const s = this.input(node, name);
    return s ? this.inkOf(graph, s) : otherwise;
  }

  private inkOf(graph: Graph, socket: View): Ink {
    const known = graph.inks.get(socket.key);
    if (known) return known;
    this.deeper();
    graph.inks.set(socket.key, GREY); // an input that leads back to itself
    try {
      const from = this.source(graph, socket);
      const ink = "value" in from ? this.own(from.value) : this.inkFrom(from.graph, from.node, from.socket);
      graph.inks.set(socket.key, ink);
      return ink;
    } finally {
      this.depth--;
    }
  }

  private inkFrom(graph: Graph, node: View, out: View): Ink {
    const type = kind(node), name = out.text("name");
    switch (type) {
      case "ShaderNodeTexImage": {
        const use = this.imageUse(graph, node);
        if (!use) return constant(0.8, 0.8, 0.8, 1);
        return { value: [1, 1, 1, 1], image: use, channel: name === "Alpha" ? 3 : "color" };
      }
      case "ShaderNodeRGB":
      case "ShaderNodeValue":
        return this.own(out);
      case "ShaderNodeVertexColor":
        return name === "Alpha" ? WHITE : { value: [1, 1, 1, 1], layer: node.ref("storage")?.text("layer_name") || null };
      case "ShaderNodeAttribute":
        return { value: [1, 1, 1, 1], layer: node.ref("storage")?.text("name") || null };
      case "ShaderNodeSeparateRGB":
      case "ShaderNodeSeparateColor":
      case "ShaderNodeSeparateXYZ": {
        const inner = this.firstInput(graph, node, ["Color", "Image", "Vector"]);
        const channel = ({ Red: 0, R: 0, X: 0, Green: 1, G: 1, Y: 1, Blue: 2, B: 2, Z: 2 } as const)[name as "Red"] ?? 0;
        return inner.image ? { ...inner, value: [inner.value[channel] ?? 1], channel } : constant(inner.value[channel] ?? 0.5);
      }
      case "ShaderNodeInvert":
      case "ShaderNodeInvertColor": {
        const c = this.ink(graph, node, "Color", WHITE), fac = this.ink(graph, node, "Fac", constant(1)).value[0] ?? 1;
        if (fac < 0.5) return c;
        return c.image ? { ...c, invert: !c.invert } : { ...c, value: c.value.map((v, i) => (i < 3 ? 1 - v : v)) };
      }
      case "ShaderNodeMath":
        return this.math(graph, node);
      case "ShaderNodeMixRGB":
        return this.mix(this.ink(graph, node, "Fac", constant(0.5)), () => this.ink(graph, node, "Color1", WHITE), () => this.ink(graph, node, "Color2", WHITE), node.num("custom1", 0));
      case "ShaderNodeMix": {
        const storage = node.ref("storage"), data = storage?.num("data_type", 2) ?? 2, end = data === 0 ? "Float" : data === 1 ? "Vector" : "Color";
        return this.mix(this.ink(graph, node, "Factor_Float", constant(0.5)), () => this.ink(graph, node, `A_${end}`, WHITE), () => this.ink(graph, node, `B_${end}`, WHITE), data === 2 ? storage?.num("blend_type", 0) ?? 0 : 0);
      }
      case "ShaderNodeValToRGB": {
        const inner = this.ink(graph, node, "Fac", constant(0.5));
        const band = node.ref("storage");
        const stops = band ? Array.from({ length: Math.min(32, band.num("tot")) }, (_, i) => stopOf(band, i)) : [];
        if (!stops.length) return inner;
        if (inner.image) return this.notes.add("its colour ramp is left out"), inner;
        this.notes.add("a pattern Blender works out is a plain colour here");
        return { value: [0, 1, 2, 3].map((k) => stops.reduce((n, s) => n + s[k]!, 0) / stops.length) };
      }
      case "ShaderNodeCombineRGB":
      case "ShaderNodeCombineColor": {
        const parts = ["Red", "Green", "Blue"].map((n) => this.ink(graph, node, n, this.ink(graph, node, n[0]!, constant(0.5))));
        const from = parts.find((p) => p.image);
        return from ? { ...from, value: [1, 1, 1, 1], channel: "color" } : { value: [...parts.map((p) => p.value[0] ?? 0.5), 1] };
      }
      default: {
        // Curves, hue, brightness, gamma, clamps, ranges: what goes in, without the change.
        const inner = this.firstInput(graph, node, ["Color", "Value", "Fac", "Image", "Vector", "Normal"]);
        if (inner.image || inner.layer !== undefined) return this.notes.add(`the change by its ${title(type)} node is left out`), inner;
        if (/^ShaderNodeTex/.test(type)) return this.notes.add("a pattern Blender works out is a plain colour here"), this.pattern(graph, node);
        if (/Fresnel|LayerWeight|Geometry|LightPath|ObjectInfo|TexCoord|AmbientOcclusion|Bevel|Wireframe/.test(type)) return constant(0, 0, 0, 1);
        return inner;
      }
    }
  }

  /** The mean of the colours a procedural texture mixes, or a middle grey. */
  private pattern(graph: Graph, node: View): Ink {
    const colors = ["Color1", "Color2"].map((n) => this.input(node, n)).filter((s) => s !== null).map((s) => this.inkOf(graph, s));
    return colors.length === 2 ? { value: [0, 1, 2, 3].map((k) => ((colors[0]!.value[k] ?? 1) + (colors[1]!.value[k] ?? 1)) / 2) } : GREY;
  }

  /** The first of the named inputs that has an image, else the first there is. */
  private firstInput(graph: Graph, node: View, names: readonly string[]): Ink {
    let first: Ink | undefined;
    for (const n of names) {
      const s = this.inputs(node).names.get(n);
      if (!s) continue;
      const i = this.inkOf(graph, s);
      if (i.image || i.layer !== undefined) return i;
      first ??= i;
    }
    return first ?? GREY;
  }

  private math(graph: Graph, node: View): Ink {
    const [a, b] = this.inputs(node).all.slice(0, 2).map((s) => this.inkOf(graph, s)) as [Ink?, Ink?];
    if (!a || !b) return a ?? constant(0.5);
    const x = a.value[0] ?? 0, y = b.value[0] ?? 0, op = node.num("custom1", 0);
    // 0 add, 1 subtract, 2 multiply, 3 divide, 10 power.
    if (!a.image && !b.image) {
      const v = [x + y, x - y, x * y, y ? x / y : 0][op] ?? (op === 10 ? x ** y : x);
      return constant(Math.max(0, Math.min(1, v)));
    }
    const image = a.image ? a : b, by = a.image ? b : a;
    if (op === 2 && !by.image) return { ...image, value: image.value.map((v) => v * (by.value[0] ?? 1)) };
    if (op === 1 && !a.image && x === 1) return { ...b, invert: !b.invert };
    this.notes.add("arithmetic on an image is left out");
    return image;
  }

  /** A side the factor leaves out is not read. */
  private mix(fac: Ink, first: () => Ink, second: () => Ink, blend: number): Ink {
    const t = fac.image ? 0.5 : Math.max(0, Math.min(1, fac.value[0] ?? 0.5));
    const loaded = (i: Ink) => i.image !== undefined || i.layer !== undefined;
    if (!fac.image && t === 0) return first();
    if (!fac.image && t === 1 && blend === 0) return second();
    const a = first(), b = second();
    const pair = (f: (x: number, y: number) => number) => [0, 1, 2, 3].map((k) => (k === 3 ? 1 : f(a.value[k] ?? a.value[0] ?? 1, b.value[k] ?? b.value[0] ?? 1)));
    if (blend === 2 && !(a.image && b.image) && !(a.layer !== undefined && b.layer !== undefined)) {
      // Multiplied: the images' or the mesh's colours by the other's colour, as far as the factor says.
      const value = pair((x, y) => x * (1 - t + t * y));
      return { ...(a.image ? a : b.image ? b : {}), ...(a.layer !== undefined ? { layer: a.layer } : b.layer !== undefined ? { layer: b.layer } : {}), value };
    }
    if (!loaded(a) && !loaded(b)) {
      const own = [(_x: number, y: number) => y, (x: number, y: number) => x + y, (x: number, y: number) => x * y, (x: number, y: number) => x - y, (x: number, y: number) => 1 - (1 - x) * (1 - y)][blend];
      return { value: pair((x, y) => Math.max(0, x * (1 - t) + t * (own ? own(x, y) : y))) };
    }
    this.notes.add("a mix of images is the main one alone");
    return loaded(a) && (!loaded(b) || t <= 0.5) ? a : b;
  }

  private imageUse(graph: Graph, node: View): ImageUse | null {
    const image = node.ref("id");
    if (!image || image.code !== "IM") return null;
    const storage = node.ref("storage"), extension = storage?.num("extension", 0) ?? 0;
    const wrap: TextureWrap = extension === 0 ? "repeat" : extension === 3 ? "mirror" : "clamp";
    const vector = this.input(node, "Vector");
    const placement = storage?.num("projection", 0) ? null : vector ? this.placement(graph, vector) : { layer: null };
    return { image, wrap, placement };
  }

  private placement(graph: Graph, socket: View): Placement | null {
    let map: Placement["map"], g = graph, s = socket;
    for (let i = 0; i < 32; i++) {
      const from = this.source(g, s);
      const done = (layer: string | null): Placement => ({ layer, ...(map ? { map } : {}) });
      if ("value" in from) return done(null);
      const type = kind(from.node);
      if (type === "ShaderNodeUVMap") return done(from.node.ref("storage")?.text("uv_map") || null);
      if (type === "ShaderNodeAttribute") return done(from.node.ref("storage")?.text("name") || null);
      if (type === "ShaderNodeTexCoord") return from.socket.text("name") === "UV" ? done(null) : null;
      if (type === "ShaderNodeNewGeometry") return null;
      if (type === "ShaderNodeMapping") map = after(map, this.mapping(from.graph, from.node));
      const inner = this.input(from.node, "Vector") ?? this.inputs(from.node).all[0];
      if (!inner) return done(null);
      if (type !== "ShaderNodeMapping") this.notes.add("a change to where its image lies is left out");
      g = from.graph;
      s = inner;
    }
    return { layer: null };
  }

  private mapping(graph: Graph, node: View): NonNullable<Placement["map"]> {
    const named = (n: string, d: number) => {
      const s = this.input(node, n);
      return s ? this.inkOf(graph, s).value : [d, d, d];
    };
    // Before 2.81 the values lay in the node's own storage.
    const old = this.input(node, "Scale") ? null : node.ref("storage");
    const loc = old ? old.nums("loc", 3) : named("Location", 0), rot = old ? old.nums("rot", 3) : named("Rotation", 0), size = old ? old.nums("size", 3) : named("Scale", 1);
    const type = old ? old.num("type", 0) : node.num("custom1", 0), c = Math.cos(rot[2]!), s = Math.sin(rot[2]!), x = size[0]!, y = size[1]!;
    if (type === 1) {
      const u = 1 / (x || 1), v = 1 / (y || 1), dx = -loc[0]!, dy = -loc[1]!;
      return [c * u, s * u, (c * dx + s * dy) * u, -s * v, c * v, (-s * dx + c * dy) * v];
    }
    const [dx, dy] = type === 0 ? [loc[0]!, loc[1]!] : [0, 0];
    return [c * x, -s * y, dx, s * x, c * y, dy];
  }

  private surface(graph: Graph, socket: View): Surface | null {
    const known = graph.surfaces.get(socket.key);
    if (known !== undefined) return known;
    this.deeper();
    graph.surfaces.set(socket.key, null);
    try {
      const from = this.source(graph, socket);
      const surface = "value" in from ? null : this.shader(from.graph, from.node);
      graph.surfaces.set(socket.key, surface);
      return surface;
    } finally {
      this.depth--;
    }
  }

  private shader(graph: Graph, node: View): Surface | null {
    const type = kind(node);
    const one = constant(1), none = constant(0);
    const color = () => this.ink(graph, node, "Color", WHITE);
    const normal = this.normal(graph, node);
    const rest = { alpha: one, ...(normal ? { normal } : {}) };
    switch (type) {
      case "ShaderNodeBsdfPrincipled": {
        const strength = this.ink(graph, node, "Emission Strength", one).value[0] ?? 1;
        const glow = this.ink(graph, node, "Emission Color", this.ink(graph, node, "Emission", constant(0, 0, 0, 1)));
        const clear = this.ink(graph, node, "Transmission Weight", this.ink(graph, node, "Transmission", none));
        return {
          color: this.ink(graph, node, "Base Color", WHITE),
          metallic: this.ink(graph, node, "Metallic", none),
          roughness: this.ink(graph, node, "Roughness", constant(0.5)),
          alpha: this.ink(graph, node, "Alpha", one),
          ...(normal ? { normal } : {}),
          ...(strength > 0 && glow.value.slice(0, 3).some((v) => v > 0) ? { glow: { ...glow, value: glow.value.map((v) => v * strength) } } : {}),
          ...(clear.value[0]! > 0 && !clear.image ? { clear: clear.value[0]! } : {}),
        };
      }
      case "ShaderNodeEeveeSpecular":
        return { ...rest, color: this.ink(graph, node, "Base Color", WHITE), metallic: none, roughness: this.ink(graph, node, "Roughness", constant(0.5)) };
      case "ShaderNodeBsdfGlossy":
      case "ShaderNodeBsdfAnisotropic":
      case "ShaderNodeBsdfMetallic":
        return { ...rest, color: this.ink(graph, node, "Base Color", color()), metallic: one, roughness: this.ink(graph, node, "Roughness", constant(0.5)) };
      case "ShaderNodeBsdfGlass":
      case "ShaderNodeBsdfRefraction":
        return { ...rest, color: color(), metallic: none, roughness: this.ink(graph, node, "Roughness", none), clear: 1 };
      case "ShaderNodeEmission": {
        const glow = color(), strength = this.ink(graph, node, "Strength", one).value[0] ?? 1;
        return { ...rest, color: { ...glow, value: glow.value.map((v, i) => (i < 3 ? Math.min(1, v * Math.max(strength, glow.image ? 1 : 0)) : v)) }, metallic: none, roughness: one, unlit: true };
      }
      case "ShaderNodeBsdfTransparent":
      case "ShaderNodeHoldout":
        return { ...rest, color: color(), metallic: none, roughness: one, alpha: none, invisible: true };
      case "ShaderNodeMixShader": {
        const [fac, first, second] = this.inputs(node).all;
        if (!fac || !first || !second) return null;
        const a = this.surface(graph, first), b = this.surface(graph, second), t = this.inkOf(graph, fac);
        if (!a || !b) return a ?? b;
        if (a.invisible && !b.invisible) return { ...b, alpha: t };
        if (b.invisible && !a.invisible) return { ...a, alpha: t.image ? { ...t, invert: !t.invert } : constant(1 - (t.value[0] ?? 0)) };
        // A body colour under a shine: the colour's shader, as shiny as the other. Else the one there is more of.
        // A linked factor that comes to 0 is one not worked out here (Fresnel); one typed in as 0 is the first shader.
        const known = !t.image && (t.value[0]! > 0 || "value" in this.source(graph, fac));
        const shine = (s: Surface) => s.metallic.value[0] === 1 && !s.metallic.image;
        if (!known && shine(a) !== shine(b)) return shine(a) ? { ...b, roughness: a.roughness } : { ...a, roughness: b.roughness };
        if (!known || (t.value[0]! > 0 && t.value[0]! < 1)) this.notes.add("of the shaders it mixes, the main one is taken");
        return known && t.value[0]! > 0.5 ? b : a;
      }
      case "ShaderNodeAddShader": {
        const [first, second] = this.inputs(node).all;
        const a = first ? this.surface(graph, first) : null, b = second ? this.surface(graph, second) : null;
        if (!a || !b) return a ?? b;
        const [base, light] = a.unlit ? [b, a] : [a, b];
        return light.unlit ? { ...base, glow: light.color } : base;
      }
      default:
        if (/^ShaderNode(Bsdf|Subsurface)/.test(type)) return { ...rest, color: color(), metallic: none, roughness: type === "ShaderNodeBsdfDiffuse" ? one : this.ink(graph, node, "Roughness", one) };
        this.notes.add(`its ${title(type)} shader is not read`);
        return null;
    }
  }

  private normal(graph: Graph, node: View): Surface["normal"] {
    let s = this.input(node, "Normal"), g = graph;
    for (let i = 0; s && i < 16; i++) {
      const from = this.source(g, s);
      if ("value" in from) return undefined;
      if (kind(from.node) === "ShaderNodeNormalMap") {
        const color = this.ink(from.graph, from.node, "Color", WHITE);
        const strength = this.ink(from.graph, from.node, "Strength", constant(1)).value[0] ?? 1;
        return color.image && strength > 0 ? { image: color.image, strength } : undefined;
      }
      if (kind(from.node) === "ShaderNodeBump") this.notes.add("its bump texture is left out");
      s = this.input(from.node, "Normal");
      g = from.graph;
    }
    return undefined;
  }

  private async finish(name: string, s: Surface, ma: View): Promise<BlendMaterial> {
    const { images } = this;
    // All of a mesh's images lie in one way here: the colour image's, else the first other's.
    const uses = [s.color.image, s.normal?.image, s.roughness.image, s.metallic.image, s.alpha.image, s.glow?.image].filter((u): u is ImageUse => u !== undefined);
    const placement = uses.find((u) => u.placement)?.placement ?? { layer: null };
    if (uses.some((u) => u.placement && JSON.stringify(u.placement) !== JSON.stringify(placement))) this.notes.add("its images lie on it in different ways; all lie here as the first does");
    const on = (index: number | null, use: ImageUse): MeshTexture | undefined => (index === null ? undefined : { image: index, wrapS: use.wrap, wrapT: use.wrap });
    const first3 = (i: Ink): [number, number, number] => [i.value[0] ?? 1, i.value[1] ?? i.value[0] ?? 1, i.value[2] ?? i.value[0] ?? 1];

    let color = first3(s.color), colorMap: MeshTexture | undefined, alphaMapped = false;
    let opacity = s.alpha.image ? Math.min(1, s.alpha.value[0] ?? 1) : Math.max(0, Math.min(1, s.alpha.value[0] ?? 1));
    const flat = async (use: ImageUse) => {
      const mean = await images.mean(use.image);
      this.notes.add("an image that is not laid out on the mesh is its mean colour");
      return mean;
    };
    const image = s.color.image;
    if (image && !image.placement) {
      const mean = await flat(image);
      if (mean) color = color.map((v, k) => v * mean[k]!) as typeof color;
    } else if (image) {
      const alpha = s.alpha.image;
      if (alpha && alpha.placement) {
        const same = alpha.image.key === image.image.key && s.alpha.channel === 3 && !s.alpha.invert;
        colorMap = on(same ? await images.whole(image.image, true) : await images.composed([{ image: image.image, channel: 0, color: true }, { image: image.image, channel: 1, color: true }, { image: image.image, channel: 2, color: true }, part(s.alpha)]), image);
        alphaMapped = colorMap !== undefined;
      } else colorMap = on(await images.whole(image.image, true), image);
    } else if (s.alpha.image?.placement) {
      colorMap = on(await images.composed([null, null, null, part(s.alpha)]), s.alpha.image);
      alphaMapped = colorMap !== undefined;
    }

    const rough = s.roughness, metal = s.metallic;
    const roughImage = rough.image?.placement ? rough.image : undefined, metalImage = metal.image?.placement ? metal.image : undefined;
    let surfaceMap: MeshTexture | undefined;
    if (roughImage || metalImage) {
      const whole = roughImage && metalImage && roughImage.image.key === metalImage.image.key && rough.channel === 1 && metal.channel === 2 && !rough.invert && !metal.invert;
      surfaceMap = on(whole ? await images.whole(roughImage.image, false) : await images.composed([null, roughImage ? part(rough) : null, metalImage ? part(metal) : null, null]), (roughImage ?? metalImage)!);
    }
    const value = (i: Ink, lost: number) => Math.max(0, Math.min(1, i.image && !surfaceMap ? lost : (i.value[0] ?? lost)));
    const normalMap = s.normal?.image.placement ? on(await images.whole(s.normal.image.image, false), s.normal.image) : undefined;
    const glow = s.glow, emissiveMap = glow?.image?.placement ? on(await images.whole(glow.image.image, true), glow.image) : undefined;

    // How the image's alpha counts, which Blender keeps on the material: clipped, hashed (dithered: a clip comes nearest)
    // or blended.
    const method = ma.num("blend_method", 5);
    const cut = alphaMapped && (method === 3 || method === 4 || method === 0);
    // Glass lets light through what the cut leaves too, which glTF has no words for: the cut alone is kept.
    if (s.clear && !cut) opacity *= 1 - 0.75 * s.clear;
    const material: MeshMaterial = {
      name,
      color: linearHex(...color),
      opacity,
      metallic: value(metal, 0),
      roughness: value(rough, 0.5),
      ...(s.unlit ? { unlit: true as const } : {}),
      ...(cut ? { alphaCutoff: method === 3 ? ma.num("alpha_threshold", 0.5) : 0.5 * opacity || 0.5 } : alphaMapped || opacity < 1 ? { blend: true as const } : {}),
      ...(colorMap ? { colorMap } : {}),
      ...(normalMap ? { normalMap: { ...normalMap, scale: s.normal!.strength } } : {}),
      ...(surfaceMap ? { surfaceMap } : {}),
      ...(glow && (!glow.image || emissiveMap) ? { emissive: linearHex(...(first3(glow).map((v) => Math.min(1, v)) as [number, number, number])) } : {}),
      ...(emissiveMap ? { emissiveMap } : {}),
    };
    return { material, placement, ...(s.color.layer !== undefined ? { colors: s.color.layer } : {}) };
  }
}

/** One channel of an image, as a composed image takes it. */
function part(i: Ink): { image: View; channel: 0 | 1 | 2 | 3; invert?: boolean } {
  return { image: i.image!.image, channel: typeof i.channel === "number" ? i.channel : 1, ...(i.invert ? { invert: true } : {}) };
}

/** `outer` after `inner`: a point goes through `inner` first. */
function after(outer: Placement["map"], inner: NonNullable<Placement["map"]>): NonNullable<Placement["map"]> {
  if (!outer) return inner;
  const [a, b, c, d, e, f] = outer, [g, h, i, j, k, l] = inner;
  return [a * g + b * j, a * h + b * k, a * i + b * l + c, d * g + e * j, d * h + e * k, d * i + e * l + f];
}

function stopOf(band: View, i: number): number[] {
  const data = band.struct.fields.get("data")!, at = band.at + data.offset + i * data.size, v = band.file.data;
  return [0, 4, 8, 12].map((k) => v.getFloat32(at + k, band.file.little));
}

/** `ShaderNodeHueSaturation`: `Hue Saturation`. */
const title = (type: string): string => type.replace(/^ShaderNode(Bsdf)?|^Node/, "").replace(/([a-z])([A-Z])/g, "$1 $2") || "unknown";

/** A material without nodes: the colour Blender shows it in, and before 2.80 the settings of its first renderer. */
function plain(ma: View): Surface {
  const color = constant(ma.num("r"), ma.num("g"), ma.num("b"), 1);
  const old = !ma.has("roughness"), clear = old && ma.num("mode", 0) & 0x40;
  const shine = old ? Math.min(1, (2 / (Math.max(1, ma.num("har", 50)) + 2)) ** 0.25) : ma.num("roughness");
  return { color, metallic: constant(old ? 0 : ma.num("metallic", 0)), roughness: constant(shine), alpha: constant(clear ? ma.num("alpha", 1) : 1) };
}
