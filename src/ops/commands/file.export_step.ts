// file.export_step (upstream crates/engine/src/cmd/file.rs export_step and crates/io/src/lib.rs export_step_bodies and
// step_header, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the bodies as a STEP
// file, each its exact shape (step X1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). Its flat structure is
// upstream's: one product named after the file, each body a named solid of it (a surface body a named surface model), in
// AP242 with millimetres; the header carries the design's author, organization and description (src/ops/step.ts).
//
// Where NuoCAD differs:
// - The core writes no files, so it is a read (no log entry), as file.save_mesh is: `path` is refused and the file comes
//   back as `data`, its text, which the app saves (File › Export › STEP…). With no path to name the file, `name` gives
//   the product's name and the header's file name (upstream: the path's file stem).
// - OCCT writes the entities (STEPCAFControl_Writer), not upstream's own writer: no colours (NuoCAD's bodies have none),
//   layers or materials, and the solid's order is the design's.
// - A design with components exports as an assembly when no `bodies` are listed (upstream step_assembly_with_options):
//   a product per component, written once with its bodies in its own frame, and a NEXT_ASSEMBLY_USAGE_OCCURRENCE per
//   placement (step A1), named `<component>:<n>` (`instance_suffix: false`: `<component>`). The design's own bodies are
//   the root product's. OCCT's XCAF writer keeps an assembly's own shape to its components, so a product with bodies and
//   placed components holds its bodies as a part of its own name placed where it stands (upstream writes them in the
//   assembly product itself). `structure: products` writes one product per body, placed where each placement puts it;
//   listed `bodies` are written flat, each once per placement where it stands (a further placement's named
//   `<body> (<component>:<n>)`, as file.save_mesh names it).
// - Not ported: face names and persistent face names, the provenance stamp (`stamp`, which waits for
//   file.verify_export), `writer: cadmpeg`, PMI, upstream's posed occurrences (no flexible subassemblies).
// - Export is refused while a step does not build or a requirement fails, conflicts or is unknown (docs/design.md, the
//   failure table; docs/plans/2026-12-16-clearance-requirements.md), as every NuoCAD export is.

import { KernelFailure, type Body, type StepProduct } from "../../kernel/types.js";
import { ROOT_COMPONENT } from "../components.js";
import { componentInstances, occurrenceName, placementLabel } from "../occurrences.js";
import { exportGateError } from "../dxfops.js";
import { unmetRow } from "../requirement-params.js";
import { requirementsGate, unmetRequirements } from "../requirements.js";
import { badParams, disabled, fail, kernelFailed, ok, unresolvedReference } from "../errors.js";
import { AUTHOR, DESCRIPTION, ORGANIZATION, textOf } from "../metadata.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, literal, nullable, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { withStepHeader } from "../step.js";

const ID = "file.export_step";

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

const params = object({
  path: optional(literal(null, "refused unless null: NuoCAD's core writes no files; the file comes back as `data`, and the app saves it (File › Export › STEP…)")),
  bodies: optional(nullable(array(text(), { max: 10_000 }, "the bodies to export, by name (default: every body), each a named solid of the one product"))),
  name: optional(nullable(text(200, "the product's name and the file name the header gives (`<name>.step`), as the path's file stem would give them; default the one body's name, else \"design\""))),
  proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export writes nothing and lists them (requirements_not_met)"))),
  structure: optional(nullable(oneOf(["products"], "products: one product per body under one assembly, placed where each of its placements puts it (default: a design with components, with no bodies listed, is an assembly of its components; otherwise one flat product)"))),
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
  supported: ["bodies (default all)", "name (the product's name, for the path's file stem)", "header from the design properties (author, organization, description)", "surface bodies as named surface models", "a design with components as an assembly (a product per component, a placement per occurrence)", "structure: products", "instance_suffix"],
  rejected: [
    "path (NuoCAD's core writes no files: the file comes back as `data`, and the app saves it)",
    "face_names, persistent_face_names (named faces)",
    "stamp (the provenance stamp waits for file.verify_export)",
    "writer: cadmpeg",
    "pmi",
  ],
  read: (p, doc) => {
    // The gate answers before the bodies are looked up, as file.save_mesh's does.
    const intents = new Map(doc.folded.steps.map((s) => [s.stepId, s.intent]));
    const gate = exportGateError(doc.state.steps.map((s) => ({ stepId: s.stepId, command: s.command, status: s.status, intent: intents.get(s.stepId) ?? "" })), ID);
    if (gate) return fail(gate);
    const unmet = requirementsGate(ID, doc.state.requirements, p.proceed === true);
    if (unmet) return fail(unmet);
    const unmetNow = unmetRequirements(doc.state.requirements);
    const went = unmetNow.length ? { requirements_unmet: unmetNow } : {};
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
    const placed = doc.state.occurrences.size > 0;
    const assembly = placed && !asked.length && !products;
    const name = p.name ?? (assembly ? doc.state.rootName : names.length === 1 ? names[0]! : "design");
    if (!name.trim()) return fail(badParams(ID, "/name", "a name with a character other than white space", p.name));
    const instances = componentInstances(doc.state.occurrences);
    const nameOf = (c: string) => (c === ROOT_COMPONENT ? doc.state.rootName : (doc.state.components.get(c)?.name ?? c));
    const solidOf = (b: Body) => doc.replayer.measure(b).closed;
    // Where each body stands: once where it was built (the design's own, a component placed nowhere), else once per place
    // its component stands in the world, each further one named by the placement.
    const places = (n: string) => {
      const { body, component } = doc.state.bodies.get(n)!;
      const list = component === ROOT_COMPONENT ? [] : (instances.get(component) ?? []);
      if (!list.length) return [{ body, world: null, placement: undefined }];
      return list.map((at) => ({ body, world: at.world, placement: list.length > 1 ? placementLabel(doc.state.occurrences, nameOf, at.path) : undefined }));
    };
    const warnings: string[] = [];
    let written: string;
    let listed: { name: string; solid: boolean; placement?: string }[];
    try {
      if (assembly) {
        // A product per component, the root's the design's; each placement a child of its parent's product.
        const index = new Map<string, number>([[ROOT_COMPONENT, 0]]);
        const list: { name: string; bodies: { name: string; body: Body }[]; children: StepProduct["children"][number][] }[] = [{ name, bodies: [], children: [] }];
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
          if (component !== ROOT_COMPONENT && !instances.has(component)) nowhere.add(nameOf(component));
          list[at]!.bodies.push({ name: n, body });
          listed.push({ name: n, solid: solidOf(body) });
        }
        for (const o of doc.state.occurrences.values()) {
          const parent = index.get(o.parent);
          const child = index.get(o.component);
          if (parent === undefined || child === undefined) continue;
          const named = suffix ? occurrenceName(nameOf(o.component), o.number) : nameOf(o.component);
          list[parent]!.children.push({ product: child, placement: o.transform, name: named });
        }
        for (const c of nowhere) warnings.push(`component ${c} is placed nowhere in the design: its bodies were left out`);
        if (nowhere.size) listed = listed.filter((b) => !nowhere.has(nameOf(doc.state.bodies.get(b.name)!.component)));
        written = doc.replayer.stepAssemblyText(list, 0);
      } else if (products) {
        // A product per body, in its component's frame, placed where each of its placements puts it.
        const list: StepProduct[] = [];
        const root: StepProduct["children"][number][] = [];
        listed = [];
        for (const n of names) {
          const at = places(n);
          const k = list.length + 1;
          list.push({ name: n, bodies: [{ name: n, body: at[0]!.body }], children: [] });
          for (const x of at) root.push({ product: k, placement: x.world ?? IDENTITY, name: x.placement ? `${n} (${x.placement})` : n });
          listed.push({ name: n, solid: solidOf(at[0]!.body) });
        }
        written = doc.replayer.stepAssemblyText([{ name, bodies: [], children: root }, ...list], 0);
      } else {
        const bodies: { name: string; body: Body }[] = [];
        listed = [];
        for (const n of names) {
          const at = places(n);
          for (const x of at) {
            const body = x.world ? doc.replayer.placedBody(x.body, x.world, at.length) : x.body;
            bodies.push({ name: x.placement ? `${n} (${x.placement})` : n, body });
            listed.push({ name: n, solid: solidOf(x.body), ...(x.placement ? { placement: x.placement } : {}) });
          }
        }
        written = doc.replayer.stepText(name, bodies);
      }
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return fail(kernelFailed(ID, `the STEP writer refused the bodies: ${e.detail}`, "export fewer bodies to find the one it refuses", e.message));
    }
    const m = doc.state.metadata;
    const data = withStepHeader(written, { fileName: `${name}.step`, author: textOf(m, AUTHOR) ?? undefined, organization: textOf(m, ORGANIZATION) ?? undefined, description: textOf(m, DESCRIPTION) ?? undefined });
    const structure = assembly ? ("assembly" as const) : products ? ("products" as const) : ("flat" as const);
    // STEP text is ASCII once escaped: one byte per character.
    return ok({ format: "Step" as const, name, encoding: "text" as const, data, bytes: data.length, structure, bodies: listed, warnings, ...went });
  },
});
