// file.verify_export (upstream crates/engine/src/cmd/export_stamp.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): whether an exported STEP file was made from the design as it
// is now, by the stamp file.export_step writes into it with `stamp: true` (exportStamp.ts).
//
// Where NuoCAD differs:
// - The core reads no files: `path` and `design` name assets, which the MCP server makes of the files given by their paths
//   and lets go after the read (src/mcp/tools.ts).
// - Without `design` the open design is looked at as it is, saved or not; upstream reads its file.
// - `held_at_revision` and `sha256` are NuoCAD's. Nothing is signed, so `signature` always says so; no drawing exports.

import { badParams, fail, ok } from "../errors.js";
import { DESIGN_ASSET } from "../assets.js";
import { designFingerprint, readStepStamp } from "../exportStamp.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { defineCommand } from "../registry.js";
import { flag, integer, literal, nullable, object, oneOf, optional, string, text } from "../schema.js";

const ID = "file.verify_export";
const STEP = /^assets\/([0-9a-f]{64})\.step$/;

export const fileVerifyExport = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Whether a STEP file was made from the design as it is now, by the stamp file.export_step writes with stamp: true. It checks where the file came from, not its shapes: anyone could have edited either.",
  params: object({
    path: text(1000, "the exported STEP file: a path the MCP server may read, or an asset of this design, assets/<sha256>.step"),
    design: optional(nullable(text(1000, "the design file to check it against (.nuocad or a .jsonl log): a path, or an asset, assets/<sha256>.nuocad; default the open design as it is now, saved or not"))),
  }),
  result: object({
    path: string("the export checked"),
    kind: oneOf(["step"], "what kind of file it is"),
    sha256: string("the file's own digest, as the record of an export gives it: the same digest is the same file, byte for byte"),
    design: string("the design it was checked against: its file, or the open design's name"),
    status: oneOf(["match", "changed", "not_stamped"], "match: made from exactly the design's content now; changed: the design changed since, or the file is another design's; not_stamped: it does not say what it was made from"),
    stamp: optional(object({ design: string("the design's name then"), design_hash: string("its content then, SHA-256"), design_revision: integer("its revision then") }, "what the file says it was made from")),
    design_hash: string("the design's content now, SHA-256 over the steps that lead to it"),
    design_revision: integer("its revision now"),
    held_at_revision: optional(nullable(integer(), "the revision at which this design held exactly what was exported; null: its history has no such content where the stamp says, so the file is of another design or its stamp was changed")),
    signature: object({ status: literal("unsigned"), covers_export: flag() }, "NuoCAD signs no design, so nothing vouches for the stamp itself"),
  }),
  supported: ["a STEP file", "design (default the open one)"],
  rejected: ["a drawing's PDF or SVG (NuoCAD has no drawings)", "signatures and the provenance chain (NuoCAD signs nothing)", "whether the file's shapes are the design's: insert it into a design and use inspect.compare for that"],
  check: (p) => {
    if (!STEP.test(p.path)) return badParams(ID, "/path", "a STEP file: an asset of this design, assets/<sha256>.step (the MCP server makes one of a file path)", p.path);
    return typeof p.design === "string" && !DESIGN_ASSET.test(p.design) ? badParams(ID, "/design", "a design file: an asset, assets/<sha256>.nuocad (the MCP server makes one of a file path)", p.design) : null;
  },
  read: (p, doc) => {
    const bytes = doc.stepBytes(p.path);
    if (!bytes) return fail(badParams(ID, "/path", "a STEP asset this design holds", p.path));
    const source = { file: p.design ?? null };
    const now = doc.logAt(source, "/design", "design");
    if (!now.ok) return fail(now.error.context?.["pointer"] === "/design/file" ? { ...now.error, context: { ...now.error.context, pointer: "/design" } } : now.error);
    const { log } = now.value, hash = designFingerprint(log.path()), stamp = readStepStamp(bytes);
    let held: number | null = null;
    if (stamp) {
      if (stamp.design_hash === hash) held = log.revision;
      else if (stamp.design_revision <= log.revision) {
        const then = doc.logAt({ ...source, revision: stamp.design_revision }, "/design", "design");
        if (then.ok && designFingerprint(then.value.log.path()) === stamp.design_hash) held = stamp.design_revision;
      }
    }
    return ok({
      path: p.path,
      kind: "step" as const,
      sha256: STEP.exec(p.path)![1]!,
      design: p.design ?? doc.state.rootName ?? ROOT_COMPONENT,
      status: !stamp ? ("not_stamped" as const) : stamp.design_hash === hash ? ("match" as const) : ("changed" as const),
      ...(stamp ? { stamp: { ...stamp }, held_at_revision: held } : {}),
      design_hash: hash,
      design_revision: log.revision,
      signature: { status: "unsigned" as const, covers_export: false },
    });
  },
});
