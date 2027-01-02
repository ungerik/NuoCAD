// file.export_step (upstream crates/engine/src/cmd/file.rs export_step and crates/io/src/lib.rs export_step_bodies and
// step_header, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the bodies as a STEP
// file, each its exact shape (step X1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). Its flat structure is
// upstream's: one product named after the file, each body a named solid of it (a surface body a named surface model), in
// AP242 with millimetres; the header carries the design's author, organization and description (src/ops/step.ts).
//
// Where NuoCAD differs:
// - The core writes no files, so it is a read (no log entry), as file.save_mesh is: the file comes back as `data`, its
//   text, which the app saves (File › Export › STEP…). A `path` is refused here; a host that writes files takes it
//   through its `file` tool (src/mcp/files.ts: nuocad-mcp writes the file inside its directory, the product's name from
//   the file stem, as upstream). With no path to name the file, `name` gives the product's name and the header's file
//   name (upstream: the path's file stem).
// - OCCT writes the entities (STEPCAFControl_Writer), not upstream's own writer, and the solid's order is the design's. The
//   looks the bodies show go out as upstream's do (extensions plan AP3; step_out.rs export_body): a body's colour on its
//   solid, a face's own on its face, each a surface colour with its opacity and its look's name, in every product and
//   placement the body is written in; no layers or materials.
// - A design with components exports as an assembly when no `bodies` are listed (upstream step_assembly_with_options):
//   a product per component, written once with its bodies in its own frame, and a NEXT_ASSEMBLY_USAGE_OCCURRENCE per
//   placement (step A1), named `<component>:<n>` (`instance_suffix: false`: `<component>`). The design's own bodies are
//   the root product's. OCCT's XCAF writer keeps an assembly's own shape to its components, so a product with bodies and
//   placed components holds its bodies as a part of its own name placed where it stands (upstream writes them in the
//   assembly product itself). `structure: products` writes one product per body, placed where each placement puts it;
//   listed `bodies` are written flat, each once per placement where it stands (a further placement's named
//   `<body> (<path>)`, as file.save_mesh names it).
// - Not ported: face names and persistent face names, the provenance stamp (`stamp`, which waits for
//   file.verify_export), `writer: cadmpeg`, PMI, upstream's posed occurrences (no flexible subassemblies).
// - Product data and the time stamp, NuoCAD's own (owner, 2026-12-20; upstream writes the product's name alone and no
//   time): a product carries a part number (PRODUCT.id and a `part_number` property, as upstream #30509; `''` and no
//   property when it has none), a description and a revision (PRODUCT_DEFINITION_FORMATION.id).
//   An assembly's root product takes them from the design properties and each component's product from its part
//   properties; a flat file's one product from the design properties, or from a component's part properties when every
//   body exported is in that one component. The product's name, without `name`, is that component's name, else the
//   design's project, else as upstream's (an assembly's: the design's name). The header's time stamp is the UTC time of
//   the log entry the head is on.
// - Export is refused while a step does not build or a requirement fails, conflicts or is unknown (docs/design.md, the
//   failure table; docs/plans/2026-12-16-clearance-requirements.md), as every NuoCAD export is.

import { IDENTITY_MAT } from "../../geom/placement.js";
import { KernelFailure, type Body, type StepBody, type StepProduct } from "../../kernel/types.js";
import { componentInstances, componentNameOf, occurrenceName, placementLabel } from "../occurrences.js";
import { exportGate } from "../exportGate.js";
import { unmetRow } from "../requirement-params.js";
import { badParams, disabled, fail, kernelFailed, ok, unresolvedReference } from "../errors.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { AUTHOR, DESCRIPTION, ORGANIZATION, PART_NUMBER, PROJECT, REVISION, textOf, utcTime } from "../metadata.js";
import { partText } from "../partprops.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { withColourNames, withoutNameIds, withProductData, withStepHeader, type StepLookNames } from "../step.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";
import { leavesOut } from "../rolledBack.js";
import { stampOf, stampStrings } from "../exportStamp.js";

const ID = "file.export_step";

const params = object({
  path: optional(nullable(text(1000, EXPORT_PATH))),
  bodies: optional(nullable(array(text(), { max: 10_000 }, "the bodies to export, by name (default: every body), each a named solid of the one product"))),
  name: optional(nullable(text(200, "the product's name and the file name the header gives (`<name>.step`), as the path's file stem would give them; default the component's name when every body is in one component, else the design's project, else the one body's name, else \"design\""))),
  proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export writes nothing and lists them (requirements_not_met)"))),
  structure: optional(nullable(oneOf(["products"], "products: one product per body under one assembly, placed where each of its placements puts it (default: a design with components, with no bodies listed, is an assembly of its components; otherwise one flat product)"))),
  stamp: optional(nullable(flag("true: the file's header says which design it was made from and that design's content (a fingerprint), so file.verify_export can tell later whether the design changed since (default false)"))),
  instance_suffix: optional(nullable(flag("default true: an assembly names each placement `<component>:<n>`; false: `<component>` (refused with structure: products)"))),
});

const result = object({
  format: oneOf(["Step"], "the file's format, as upstream names it"),
  name: string("the product's name"),
  encoding: oneOf(["text"], "`data` holds the file's text (STEP is ASCII: every other character is written as an escape)"),
  data: string("the file"),
  bytes: integer("the file's size in bytes"),
  structure: oneOf(["flat", "assembly", "products"], "flat: one product holding every body where it stands; assembly: a product per component with its placements; products: a product per body"),
  bodies: array(object({ name: text(), solid: flag("false: a surface body, written as a surface model"), placement: optional(text(200, "the placement this copy of the body stands at (`Bracket:2`), when a flat file holds the body once per placement")) })),
  stamp: optional(object({ design: string("the design's name"), design_hash: string("its content, SHA-256 over the steps that lead to it"), design_revision: integer("its revision") }, "with stamp: what the file's header says it was made from")),
  requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")),
  warnings: array(string("what the file leaves out or changed")),
});

export type ExportStepParams = Infer<typeof params>;
export type ExportedStep = Infer<typeof result>;

export const fileExportStep = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The bodies as a STEP file (AP242, mm), each a named solid of one product, the header from the design properties, returned for the caller to save; refused while a step does not build.",
  params,
  result,
  supported: ["bodies (default all)", "name (the product's name, for the path's file stem)", "header from the design properties (author, organization, description), time stamp from the log (NuoCAD's)", "product data: part number, description and revision from the design's properties, each component's in an assembly, or the one component's (NuoCAD's)", "surface bodies as named surface models", "the looks the bodies and faces show, as named colours with their opacity", "a design with components as an assembly (a product per component, a placement per occurrence)", "structure: products", "instance_suffix", "stamp (what file.verify_export checks)", "path through the `file` tool of a host that writes files (nuocad-mcp): a .step or .stp file, the name from its stem"],
  rejected: [
    "face_names, persistent_face_names (named faces)",
    "writer: cadmpeg",
    "pmi",
    "sketch_curves (upstream #40233 at ca999a7d371d)",
    "check_uncertainty (upstream #42967 at ca999a7d371d)",
  ],
  read: (p, doc) => {
    // Checked here, not in `check`: the host's file tool checks the same params before it runs this read without them.
    if (typeof p.path === "string") return fail(pathRefused(ID, p.path));
    // The gate answers before the bodies are looked up, as file.save_mesh's does.
    const gate = exportGate(ID, doc, p.proceed === true);
    if (!gate.ok) return gate;
    const went = gate.value;
    const all = [...doc.state.bodies.keys()];
    if (!all.length) return fail(disabled(ID, "the design has no body to export", "solid.extrude"));
    const products = p.structure === "products";
    const suffix = p.instance_suffix ?? true;
    if (products && !suffix) return fail(badParams(ID, "/instance_suffix", "true or absent with structure: products (each placement is named by its body)", p.instance_suffix));
    const asked = p.bodies ?? [];
    const unknown = asked.find((b) => !doc.state.bodies.has(b));
    if (unknown !== undefined) return fail({ ...unresolvedReference(unknown, unknown, all, "bodies"), context: { pointer: `/bodies/${asked.indexOf(unknown)}`, ref: unknown, candidates: all } });
    // In the design's order, each once.
    const names = asked.length ? all.filter((n) => asked.includes(n)) : all;
    const m = doc.state.metadata;
    const instances = componentInstances(doc.state.occurrences);
    const hasPlacedChildBody = names.some((n) => {
      const c = doc.state.bodies.get(n)!.component;
      return c !== ROOT_COMPONENT && (instances.get(c)?.length ?? 0) > 0;
    });
    const assembly = doc.state.occurrences.size > 0 && hasPlacedChildBody && !asked.length && !products;
    // A flat file's one product is the design, or the one component every body exported is in: its properties go into
    // the product. An assembly's root product is the design's.
    const holders = new Set(names.map((n) => doc.state.bodies.get(n)!.component));
    const only = !assembly && holders.size === 1 ? [...holders][0]! : ROOT_COMPONENT;
    const part = only === ROOT_COMPONENT ? undefined : doc.state.components.get(only);
    const props = part ? part.metadata : m;
    const text = (key: string) => (part ? partText(props, key) : textOf(m, key));
    const name = p.name ?? part?.name ?? textOf(m, PROJECT) ?? (assembly ? doc.state.rootName : names.length === 1 ? names[0]! : "design");
    if (!name.trim()) return fail(badParams(ID, "/name", "a name with a character other than white space", p.name));
    const nameOf = (c: string) => componentNameOf(doc.state, c);
    const solidOf = (b: Body) => doc.replayer.measure(b).closed;
    // Where each body stands: once where it was built (the design's own, a component placed nowhere), else once per place
    // its component stands in the world, each further one named by the placement.
    const places = (n: string) => {
      const { body, component } = doc.state.bodies.get(n)!;
      const list = component === ROOT_COMPONENT ? [] : (instances.get(component) ?? []);
      if (!list.length) return [{ body, world: null, placement: undefined }];
      return list.map((at) => ({ body, world: at.world, placement: list.length > 1 ? placementLabel(doc.state.occurrences, nameOf, at.path) : undefined }));
    };
    // The stamp is the complete design's, which this file would not hold.
    if (p.stamp === true && doc.rolledBack) return fail(disabled(ID, `a stamp names the complete design, and ${leavesOut(doc.rolledBack)}`, "timeline.roll_to_end"));
    const warnings: string[] = doc.rolledBack ? [leavesOut(doc.rolledBack)] : [];
    // Each body's look and its faces' (extensions plan AP3): what the viewport shows, imported colours included. A body is
    // written under its own name, or a placement's; each colour goes out with the name of the look of the item it styles
    // (upstream: a COLOUR_RGB name), so an import calls it the same.
    const lookNames: StepLookNames[] = [];
    const styled = (n: string, as: string, body: Body): StepBody => {
      const looks = doc.state.looks.get(n);
      if (!looks) return { name: as, body };
      const faces = [...looks.faces].sort((a, b) => a[0] - b[0]);
      lookNames.push({ name: as, look: looks.body, faces });
      return { name: as, body, ...(looks.body ? { look: { color: looks.body.color, opacity: looks.body.opacity } } : {}), ...(faces.length ? { faces: faces.map(([k, l]) => [k, { color: l.color, opacity: l.opacity }] as const) } : {}) };
    };
    let written: string;
    let listed: { name: string; solid: boolean; placement?: string }[];
    try {
      if (assembly) {
        // A product per component, the root's the design's; each placement a child of its parent's product.
        const index = new Map<string, number>([[ROOT_COMPONENT, 0]]);
        const list: { name: string; bodies: StepBody[]; children: StepProduct["children"][number][] }[] = [{ name, bodies: [], children: [] }];
        for (const [id, c] of doc.state.components) {
          index.set(id, list.length);
          list.push({ name: c.name, bodies: [], children: [] });
        }
        listed = [];
        const nowhere = new Set<string>();
        for (const n of names) {
          const { body, component } = doc.state.bodies.get(n)!;
          const at = index.get(component);
          if (at === undefined) continue;
          if (component !== ROOT_COMPONENT && !instances.has(component)) nowhere.add(component);
          list[at]!.bodies.push(styled(n, n, body));
          listed.push({ name: n, solid: solidOf(body) });
        }
        for (const o of doc.state.occurrences.values()) {
          const parent = index.get(o.parent);
          const child = index.get(o.component);
          if (parent === undefined || child === undefined) continue;
          const named = suffix ? occurrenceName(nameOf(o.component), o.number) : nameOf(o.component);
          list[parent]!.children.push({ product: child, placement: o.transform, name: named });
        }
        for (const c of nowhere) warnings.push(`component ${nameOf(c)} is placed nowhere in the design: its bodies were left out`);
        if (nowhere.size) listed = listed.filter((b) => !nowhere.has(doc.state.bodies.get(b.name)!.component));
        written = doc.replayer.stepAssemblyText(list, 0);
      } else if (products) {
        // A product per body, in its component's frame, placed where each of its placements puts it.
        const list: StepProduct[] = [];
        const root: StepProduct["children"][number][] = [];
        listed = [];
        for (const n of names) {
          const at = places(n);
          const k = list.length + 1;
          list.push({ name: n, bodies: [styled(n, n, at[0]!.body)], children: [] });
          for (const x of at) root.push({ product: k, placement: x.world ?? IDENTITY_MAT, name: x.placement ? `${n} (${x.placement})` : n });
          listed.push({ name: n, solid: solidOf(at[0]!.body) });
        }
        written = doc.replayer.stepAssemblyText([{ name, bodies: [], children: root }, ...list], 0);
      } else {
        const bodies: StepBody[] = [];
        listed = [];
        for (const n of names) {
          const at = places(n);
          for (const x of at) {
            const body = x.world ? doc.replayer.placedBody(x.body, x.world, at.length) : x.body;
            bodies.push(styled(n, x.placement ? `${n} (${x.placement})` : n, body));
            listed.push({ name: n, solid: solidOf(x.body), ...(x.placement ? { placement: x.placement } : {}) });
          }
        }
        written = doc.replayer.stepText(name, bodies);
      }
      if (lookNames.length) written = withColourNames(written, lookNames);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return fail(kernelFailed(ID, `the STEP writer refused the bodies: ${e.detail}`, "export fewer bodies to find the one it refuses", e));
    }
    let product = withProductData(withoutNameIds(written), { name, partNumber: text(PART_NUMBER), description: text(DESCRIPTION), revision: text(REVISION) });
    if (assembly) {
      // Each component's product its part properties (one with none set keeps what the writer gave it).
      for (const c of doc.state.components.values()) {
        const [partNumber, description, revision] = [PART_NUMBER, DESCRIPTION, REVISION].map((k) => partText(c.metadata, k));
        if (partNumber !== null || description !== null || revision !== null) product = withProductData(product, { name: c.name, partNumber: partNumber ?? null, description: description ?? null, revision: revision ?? null });
      }
    }
    const stamp = p.stamp === true ? stampOf(doc.state.rootName, doc.folded.path ?? [], doc.revision) : null;
    const data = withStepHeader(product, { ...(stamp ? { stamp: stampStrings(stamp) } : {}), fileName: `${name}.step`, timeStamp: utcTime(doc.dates.modified) ?? undefined, author: textOf(m, AUTHOR) ?? undefined, organization: textOf(m, ORGANIZATION) ?? undefined, description: textOf(m, DESCRIPTION) ?? undefined });
    const structure = assembly ? ("assembly" as const) : products ? ("products" as const) : ("flat" as const);
    // STEP text is ASCII once escaped: one byte per character.
    return ok({ format: "Step" as const, name, encoding: "text" as const, data, bytes: data.length, structure, bodies: listed, warnings, ...(stamp ? { stamp: { ...stamp } } : {}), ...went });
  },
});
