// Which settings of a solidcraft feature its converter looked at (docs/plans/2026-12-28-solidcraft-files.md). A setting
// the converter knows nothing of, also one that a newer solidcraft adds, would otherwise be passed over in silence and
// the shape come out different: `unread` lists every one that is set and that nothing read, for the report.

import { isObject, type Json } from "./file.js";

/** What changes no shape: names, numbers and records solidcraft keeps, how a design saved by an older build is read, and
 *  how solidcraft splits, names and orders faces and pieces, which NuoCAD does its own way. */
const RECORDS = new Set([
  "id", "name", "type", "suppressed", "component", "started_component", "made_component", "file",
  "body_names", "requested_body_names", "kept_names", "requested_kept_names", "param_names", "piece_names", "requested_piece_names", "body_name_template", "body_name_start", "name_kept_by", "keep_name_at",
  "edge_refs", "edge_names", "face_names", "old_cap_names", "link_faces", "link_threads", "records", "records_blob",
  "plain_face_names", "piece_face_names", "shell_piece_order", "kernel_piece_order", "least_face_piece_order", "section_face_order", "plate_face_history", "pattern_names_in_order", "pattern_names_by_place", "require_sheet_faces",
  "whole_curves", "join_profile_arcs", "join_profile_curves", "blend_copies_together", "edge_path_stays", "swept_through",
  "from_level", "from_curved_level", "pick_clamped", "picked_placements", "one_sided_direction", "to_snapped_face", "to_body_apart", "through_all_to_corner", "extend_to_face",
  "picks_on_bodies", "shown_pick", "position_in_component", "measured_spacing", "measured_ends", "sampled_ends", "sampled_sections", "spline_as_samples", "rails_leaning", "closed_surface_models",
  "clearance", "sizing", "saved_drill_for", "auto_thread_diameter", "saved_radii", "old_surface_start", "mirror_outward", "face_as_drawn", "half_turn_flanks", "drilled_then_sized", "continuous_flanks", "start_on_face", "cone_tip", "old_auto_size", "series_from_designation", "single_face_selection",
  "anchor", "wire_names", "sides",
]);

/** What a new feature gets in solidcraft: said in every file, and only of account where a round or bevel is larger than the
 *  faces beside it, where NuoCAD's kernel goes its own way. */
const ORDINARY: Readonly<Record<string, string>> = { overflow: "keep_edges", turn: "auto", measure: "exact", corners: "extended" };

export interface Unread {
  /** The setting, with those it lies in: `["hole", "bridge"]`. */
  readonly path: readonly string[];
  readonly value: unknown;
}

const holdsObjects = (v: unknown): boolean => isObject(v) || (Array.isArray(v) && v.some(holdsObjects));
/** Whether a value says something: solidcraft leaves out, or writes empty, what has its default. */
export const isSet = (v: unknown): boolean => v !== undefined && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.every((e) => !isSet(e))) && !(isObject(v) && Object.values(v).every((e) => !isSet(e)));

export class Reads {
  private readonly seen = new WeakMap<object, Set<string>>();
  private readonly watched = new WeakMap<object, object>();
  private readonly raws = new WeakMap<object, object>();

  /** `o`, remembering which of its keys are read, and of the objects in it. */
  watch<T extends object>(o: T): T {
    const had = this.watched.get(o);
    if (had) return had as T;
    const seen = new Set<string>();
    this.seen.set(o, seen);
    const proxy = new Proxy(o, {
      get: (target, key) => {
        const v: unknown = Reflect.get(target, key);
        if (typeof key !== "string") return v;
        if (Object.hasOwn(target, key)) seen.add(key);
        return Object.hasOwn(target, key) && holdsObjects(v) ? this.watch(v as object) : v;
      },
    });
    this.watched.set(o, proxy);
    this.raws.set(proxy, o);
    return proxy;
  }

  /** The value itself where `v` is a watched one. */
  raw<T>(v: T): T {
    return v !== null && typeof v === "object" ? ((this.raws.get(v) as T | undefined) ?? v) : v;
  }

  /** The settings of the feature `x` that are set and that nothing read. An object nothing in was read counts as handled
   *  by whoever read the setting it is the value of. */
  unread(x: Json): Unread[] {
    const found: Unread[] = [], told = new Set<string>();
    const visit = (v: unknown, path: readonly string[]): void => {
      if (Array.isArray(v)) {
        for (const e of v) visit(e, path);
        return;
      }
      if (!isObject(v)) return;
      const seen = this.seen.get(v);
      if (!seen?.size) return;
      for (const [key, value] of Object.entries(v)) {
        if (RECORDS.has(key) || !isSet(value) || (Object.hasOwn(ORDINARY, key) && ORDINARY[key] === value)) continue;
        const at = [...path, key];
        if (seen.has(key)) visit(value, at);
        else if (!told.has(at.join("."))) {
          told.add(at.join("."));
          found.push({ path: at, value });
        }
      }
    };
    visit(this.raw(x), []);
    return found;
  }
}

/** What the report says of a setting nothing read. */
export function unreadNote({ path, value }: Unread): string {
  const shown = typeof value === "number" || (typeof value === "string" && value.length <= 40) ? ` (${value})` : "";
  return `solidcraft's setting "${path.join(" ").replaceAll("_", " ")}"${shown} is not carried over`;
}
