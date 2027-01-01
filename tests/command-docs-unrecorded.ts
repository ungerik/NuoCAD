/** The commands implemented by hand that no recorded log holds as a call an agent sent: most land as other commands' steps
 *  or none (sessions.test.ts NOT_LOGGED says how each does), a requirement is a log entry of its own kind, and
 *  file.import_mesh and file.import_design_body are recorded only as the steps file.insert_mesh and component.insert_design
 *  write. command-docs.test.ts tries their descriptions
 *  with calls of its own, command-docs-recorded.test.ts every other command's with the recorded calls. */
export const UNRECORDED: readonly string[] = [
  "edit.undo", "edit.redo", "sketch.create3d", "sketch.cancel", "sketch.redefine", "selection.delete", "canvas.decal", "component.activate", "component.activate.parent",
  "component.from_bodies", "component.paste_new", "component.mirror", "occurrence.move", "occurrence.ground", "occurrence.reparent", "file.import_mesh", "file.import_design_body",
  "requirement.clearance", "requirement.no_overlap", "requirement.rationale", "inspect.section.show",
  "construct.plane", "construct.axis", "construct.point",
];
