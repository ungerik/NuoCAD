// The Sketch Report window's rows (ui-egui sketch_report.rs, #6262): what sketch.inspect says about the open sketch, for
// people. The solver status and degrees of freedom left, how many curves (and construction curves), points, constraints
// and profiles the sketch has, and which curves and points are not fully constrained yet. NuoCAD adds the constraints
// the solver names redundant or conflicting, and those that hold nothing now (upstream's window leaves them to the JSON).

import type { SketchInspected } from "../../sketch/inspect";

export interface ReportRows {
  readonly rows: readonly (readonly [label: string, value: string])[];
  /** Not fully constrained: "Curve"/"Point" rows, a curve with its kind ("l1 (line)"). */
  readonly loose: readonly (readonly [label: "Curve" | "Point", id: string])[];
  /** The determination was not measured (a sketch past the probe budget): `loose` then lists everything but the fixed
   *  points, and the window shows a "not measured" line instead of it. */
  readonly unmeasured: boolean;
}

export function reportRows(v: SketchInspected): ReportRows {
  const construction = v.curves.filter((c) => c.construction).length;
  const rows: [string, string][] = [
    ["Sketch", v.name],
    ["Status", v.status],
    ["Degrees of freedom", v.dof === null ? "—" : String(v.dof)],
    ["Curves", construction > 0 ? `${v.curves.length} (${construction} construction)` : String(v.curves.length)],
    ["Points", String(v.points.length)],
    ["Constraints", String(v.constraints.length)],
    ["Profiles", String(v.profiles.length)],
  ];
  if (v.redundant.length) rows.push(["Redundant", v.redundant.join(", ")]);
  if (v.inactive.length) rows.push(["Inactive", `${v.inactive.join(", ")} (the curves no longer share an end)`]);
  if (v.failing.length) rows.push(["Conflicting", v.failing.join(", ")]);
  const loose: [label: "Curve" | "Point", id: string][] = [
    ...v.curves.filter((c) => !c.fully_constrained).map((c) => ["Curve", `${c.id} (${c.type})`] as ["Curve", string]),
    ...v.points.filter((p) => !p.fully_constrained).map((p) => ["Point", p.id] as ["Point", string]),
  ];
  return { rows, loose, unmeasured: v.determination === "skipped" };
}
