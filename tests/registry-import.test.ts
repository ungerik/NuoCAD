// Importing the command definitions needs no kernel and no solver (docs/plans/2026-11-21-agent-interface.md, stage 1,
// criterion 5): scripts/gen-catalogue.ts and, later, an MCP server's tool list read them before anything is loaded.
// This file imports nothing from tests/support.ts, whose beforeAll loads both WASM modules.

import { describe, expect, it } from "vitest";
import { DEFINITIONS, REGISTRY } from "../src/ops/commands/index.js";
import { toJsonSchema } from "../src/ops/schema.js";

describe("the command definitions", () => {
  // Value: protects=the definitions import and emit their schemas with no kernel or solver loaded, every id is listed
  // once, and each is a read-only command with a summary; fails_when=a definition imports a module that loads WASM or
  // touches the DOM at import, an id is listed twice (the map would hide one), or a definition loses its summary;
  // why_new=the registry is new; seam=none; no_claim=that a bundler tree-shakes them.
  it("import and emit schemas without the kernel or the solver", () => {
    expect(DEFINITIONS.map((d) => d.id)).toEqual([
      "sketch.inspect",
      "sketch.solve",
      "inspect.failure_report",
      "sketch.solver_report",
      "sketch.sweep",
      "inspect.measure",
      "sketch.export_dxf",
      "sketch.drawing_bounds",
      "file.save",
      "doc.open",
      "doc.link",
      "doc.open_link",
      "doc.recovery_list",
      "doc.recover",
      "doc.recovery_discard",
      "file.save_mesh",
      "file.export_step",
      "file.insert_step",
      "file.insert_mesh",
      "file.stl_to_step",
      "document.metadata",
      "inspect.clearance",
      "inspect.gap",
      "inspect.edges",
      "inspect.distance_to_body",
      "inspect.interference",
      "requirement.list",
      "assembly.intended_contact.list",
      "component.list",
      "component.links",
      "component.update_links",
      "component.relink",
      "component.apply_link_update",
      "component.break_link",
      "component.properties",
      "component.metadata",
      "assembly.bom",
      "occurrence.properties",
      "parameters.list",
      "parameters.users",
      "parameters.graph",
      "parameters.export",
      "parameters.complete",
      "expr.evaluate",
      "appearance.library",
      "appearance.list",
      "appearance.chain",
      "appearance.copy",
      "appearance.pick_up",
      "appearance.paint",
      "appearance.favorite",
      "material.list",
      "material.inspect",
      "material.properties.validate",
      "material.properties.directional",
      "inspect.center_of_mass",
      "inspect.silhouette",
      "inspect.section.list",
      "inspect.section.measure",
      "inspect.compare_picture",
      "inspect.compare",
      "inspect.compare_designs",
      "inspect.parameter_sweep",
      "inspect.parameter_variants",
      "sketch.picture",
      "document.inspect",
      "document.revision",
      "document.units",
      "edit.checkpoint",
      "edit.restore_checkpoint",
      "timeline.suppress",
      "timeline.reorder_many",
      "timeline.dependents",
      "timeline.compute_all",
      "model.faces",
      "model.edges",
      "model.select",
      "model.threads",
      "model.body_features",
      "model.mesh",
      "inspect.holes",
      "inspect.hole_stacks",
      "inspect.tolerance_stack",
      "inspect.classify_points",
      "inspect.face_kernel_info",
      "inspect.continuity",
      "inspect.minimum_radius",
      "inspect.thickness",
      "inspect.free_occurrences",
      "inspect.sweep_clearance",
      "solid.offset_face",
      "solid.transform_face",
      "solid.replace_face",
      "face.delete",
      "solid.split_face",
      "body.repair",
      "solid.scale",
      "solid.align",
      "solid.bounding_solid",
      "solid.boundary_fill",
      "solid.solid_sweep",
      "browser.reparent",
      "component.copy_bodies",
      "occurrence.align",
      "occurrence.bom_type",
      "file.export_face_dxf",
      "file.verify_export",
      "component.insert_design",
      "component.set_link_parameters",
      "component.link_mode",
      "component.copies",
      "component.replace_with_link",
      "component.extract",
      "file.package",
    ]);
    expect(REGISTRY.size).toBe(DEFINITIONS.length);
    for (const d of DEFINITIONS) {
      // The reads, the file-io commands the host runs (src/ops/commands/file.ts, component.links.ts), file.insert_step and
      // file.insert_mesh, steps that make their own (src/ops/commands/file.insert_step.ts, file.insert_mesh.ts), and the
      // steps that amend a linked import (component.links.ts).
      const io = ["file.save", "doc.open", "doc.link", "doc.open_link", "component.update_links", "component.relink", "doc.recovery_list", "doc.recover", "doc.recovery_discard"];
      const steps = ["file.insert_step", "file.insert_mesh", "component.insert_design", "component.apply_link_update", "component.break_link"];
      expect(d.effects).toBe(io.includes(d.id) ? "file-io" : steps.includes(d.id) || d.runs ? "mutating" : "read-only");
      expect(d.summary.length).toBeGreaterThan(20);
      expect(toJsonSchema(d.params)).toMatchObject({ type: "object" });
      expect(toJsonSchema(d.result)).toMatchObject({ type: "object" });
    }
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
  });
});
