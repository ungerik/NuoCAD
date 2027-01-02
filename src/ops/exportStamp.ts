// The provenance stamp of an export (upstream crates/io/src/export_stamp.rs and crates/engine/src/cmd/export_stamp.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): which
// design, and which content of it, a STEP file was made from, so that the file can be checked against the design later
// (file.verify_export). It is carried as upstream's is, in extra strings of the header's FILE_DESCRIPTION, which ISO
// 10303-21 allows a list of, each `nuocad:<key>=<value>`.
//
// It is no signature: anyone can edit it. It says what the file was made from, not that its shapes are right.
//
// Where NuoCAD differs:
// - The fingerprint is of the design's history as it stands: the entries that lead to it, one after the other. Undone
//   ones are left out, so a design put back to where it was has the fingerprint it had. The files the steps read are named
//   by their contents (assets/<sha256>), so they are in it too. Upstream's is of its document file.
// - The stamp also gives the design's revision, and a check can say at which revision the design held what was exported.
// - No signer and no provenance chain: NuoCAD signs nothing. No drawing exports yet. Not the program's version: the same
//   content gives the same file whichever NuoCAD writes it.

import type { LogEntry } from "../log/document.js";
import { canonical } from "../util/json.js";
import { sha256 } from "../util/sha256.js";
import { headerInstances, readStepString } from "./step.js";

export interface ExportStamp {
  readonly design: string;
  /** SHA-256 in lowercase hex (designFingerprint). */
  readonly design_hash: string;
  /** The design's revision then. */
  readonly design_revision: number;
}

/** The longest design name a stamp keeps, in characters. */
const MAX_NAME = 120;
const PREFIX = "nuocad:";

/** The fingerprint of a design whose history is `path` (DocumentLog.path: the entries that lead to it, undone ones left
 *  out). */
export function designFingerprint(path: readonly LogEntry[]): string {
  return sha256(path.map((e) => canonical(e.entry)).join("\n"));
}

function clipped(name: string): string {
  const chars = [...name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")];
  return chars.length <= MAX_NAME ? chars.join("") : `${chars.slice(0, MAX_NAME - 1).join("")}…`;
}

export function stampOf(design: string, path: readonly LogEntry[], revision: number): ExportStamp {
  return { design: clipped(design), design_hash: designFingerprint(path), design_revision: revision };
}

/** The strings a stamp adds to a STEP file's FILE_DESCRIPTION. */
export function stampStrings(s: ExportStamp): string[] {
  return ([["design", s.design], ["design-hash", s.design_hash], ["design-revision", String(s.design_revision)]] as const).map(([k, v]) => `${PREFIX}${k}=${v}`);
}

/** The stamp in a STEP file's header; null when it has none that names a design's content. */
export function readStepStamp(bytes: Uint8Array): ExportStamp | null {
  const said = new Map<string, string>();
  for (const { type, strings } of headerInstances(bytes)) {
    if (type !== "FILE_DESCRIPTION") continue;
    for (const raw of strings) {
      const s = readStepString(raw);
      const at = s.indexOf("=");
      if (s.startsWith(PREFIX) && at > 0) said.set(s.slice(PREFIX.length, at), s.slice(at + 1));
    }
  }
  const hash = said.get("design-hash") ?? "", revision = Number(said.get("design-revision") ?? NaN);
  if (!/^[0-9a-f]{64}$/.test(hash) || !Number.isInteger(revision) || revision < 0) return null;
  return { design: clipped(said.get("design") ?? ""), design_hash: hash, design_revision: revision };
}
