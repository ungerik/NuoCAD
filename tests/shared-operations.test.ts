// The account of docs/plans/2027-01-01-shared-agent-operations.md, held to what is there: each of the 95 upstream commands stands in
// its table once, an agent can call what a row names with the values it names, the tests it names use that, and the ledger has
// every one as ported.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agentClient, type Said } from "./agent-client.js";

const ROOT = path.join(import.meta.dirname, ".."), PLAN = "docs/plans/2027-01-01-shared-agent-operations.md";
const SCOPE: Record<string, string> = {
  body: "rename",
  browser: "isolate opacity show_all toggle_planes toggle_reference visibility",
  component: "finish_edit move_sketches move_sketches.to_parts revert_position save_part split_all",
  engine: "commands describe script_types",
  file: "export export_3mf export_stl",
  inspect: "colored_components control_net curvature_comb overhang surface_types",
  sketch: "auto_project blend_curve3d centerline circle.three_tangent circle.two_tangent constraint.horizontal constraint.vertical construction_line.angle construction_line.bisector construction_line.horizontal construction_line.parallel construction_line.perpendicular construction_line.tangent_at construction_line.tangent_external construction_line.tangent_two construction_line.vertical copy crosshairs cut edit_text equation_curve.edit finish_auto_constrain group.close group.properties infinite move3d move_point offset.break paste rectangle.edge_center resume_link scale slot.arc_center slot.arc_three_point spline.control_point_5 spline.control_polygon spline.insert_point spline.remove_point spline.reset_handles",
  solid: "convert_blend press_pull vertex_chamfer wedge",
  surface: "loft.handles",
  timeline: "add copy edit export_script inspect move_many paste redefine rename reorder roll_to_end roll_to_start rollback",
  view: "back bottom front isolate_others isometric left level list navigate perspective right top visual_style wireframe",
};
const wanted = Object.entries(SCOPE).flatMap(([space, names]) => names.split(" ").map((n) => `${space}.${n}`));
const rows = fs.readFileSync(path.join(ROOT, PLAN), "utf8").split("\n").filter((l) => /^\| `/.test(l)).map((l) => {
  const [, id, status, route, tests, limits] = l.split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
  return { id: id!.replaceAll("`", ""), status: status!, route: route!, tests: [...tests!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!), limits: limits! };
});

/** What only a host with files (nuocad-mcp's `file` tool) or an open app (its `view` tool) offers, which this client has not. */
const HOSTED = new Set(["doc.open", "file.save", "component.update_links", "view.apply"]);

/** The calls a route names: \`tool-or-command {values}\`, with the names of the values at the top of the braces. */
function callsIn(route: string) {
  return [...route.matchAll(/`([^`]+)`/g)].flatMap(([, code]) => {
    const m = /^(?:read )?([a-z_]+(?:\.[a-z_0-9]+)*)(?: \{(.*)\})?$/.exec(code!);
    if (!m) return [];
    let depth = 0, top = "";
    for (const c of m[2] ?? "") {
      if ("}])".includes(c)) depth--;
      if (depth === 0) top += c;
      if ("{[(".includes(c)) depth++;
    }
    // The words a value may be, `key: "a" | "b"`, at any depth.
    const words = [...(m[2] ?? "").matchAll(/([a-z_0-9]+): ("[^"]*"(?:\s*\|\s*"[^"]*")*)/g)].flatMap(([, key, list]) => [...list!.matchAll(/"([^"]*)"/g)].map((w) => ({ key: key!, word: w[1]! })));
    return [{ name: m[1]!, words, keys: top.replace(/"[^"]*"/g, "").split(/[,|]/).map((k) => k.split(":")[0]!.replace("?", "").trim()).filter((k) => /^[a-z_0-9]+$/.test(k)) }];
  });
}

/** The words a schema takes for the values called `key` in it, wherever they stand; null: any text is one. */
function wordsFor(schema: unknown, key: string): Set<string> | null {
  const words = new Set<string>();
  let any = false, found = false;
  const takes = (s: Said): void => {
    for (const branch of [...((s["anyOf"] ?? s["oneOf"] ?? []) as Said[])]) takes(branch);
    if (Array.isArray(s["enum"])) s["enum"].forEach((w: unknown) => words.add(String(w)));
    else if (s["const"] !== undefined) words.add(String(s["const"]));
    else if (s["type"] === "string" || (!s["type"] && !s["anyOf"] && !s["oneOf"])) any = true;
  };
  const walk = (s: unknown): void => {
    if (s === null || typeof s !== "object") return;
    const own = (s as Said)["properties"] as Record<string, Said> | undefined;
    if (own && Object.hasOwn(own, key)) (found = true), takes(own[key]!);
    Object.values(s).forEach(walk);
  };
  walk(schema);
  return any || !found ? null : words;
}

describe("the 95 shared operations", () => {
  it("names each upstream command once, as done", () => {
    expect(wanted).toHaveLength(95);
    expect(rows.map((r) => r.id).sort()).toEqual([...wanted].sort());
    expect(rows.filter((r) => r.status !== "built" && r.status !== "existed")).toEqual([]);
    const units = (JSON.parse(fs.readFileSync(path.join(ROOT, "docs/solidcraft-port-ledger.json"), "utf8")) as { units: Said[] }).units;
    const open = wanted.filter((id) => !units.some((u) => u["kind"] === "command" && u["id"] === id && (u["status"] === "ported" || u["status"] === "reconciled") && fs.existsSync(path.join(ROOT, String(u["target"]).split("#")[0]!))));
    expect(open).toEqual([]);
  });

  it("gives calls an agent can find and make, with values they take", async () => {
    const a = agentClient(), { tools } = a, wrong: string[] = [];
    for (const r of rows) {
      const calls = callsIn(r.route), known = [];
      for (const { name, keys, words } of calls) {
        if (HOSTED.has(name)) continue;
        const tool = tools.find((t) => t.name === name), described = tool ? null : await a.call("describe_command", { id: name });
        if (!tool && described!.isError) {
          // A value or a field said on its own, such as `folder`; a command has its namespace.
          if (name.includes(".")) wrong.push(`${r.id}: no command ${name}`);
          continue;
        }
        known.push(name);
        const schema = (tool ? tool.inputSchema : described!.structured["params"]) as { properties?: Record<string, unknown> };
        for (const k of keys) if (!Object.hasOwn(schema.properties ?? {}, k)) wrong.push(`${r.id}: ${name} takes no ${k}`);
        for (const { key, word } of words) if (wordsFor(schema, key)?.has(word) === false) wrong.push(`${r.id}: ${name} takes no ${key}: "${word}"`);
      }
      if (!known.length && r.id !== "timeline.roll_to_end") wrong.push(`${r.id}: no call`);
    }
    expect(wrong).toEqual([]);
  });

  it("names tests that make those calls", () => {
    const wrong: string[] = [], text = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const r of rows) {
      if (!r.tests.length) wrong.push(`${r.id}: no test`);
      for (const f of r.tests) if (!fs.existsSync(path.join(ROOT, f))) wrong.push(`${r.id}: no file ${f}`);
      const names = callsIn(r.route).map((c) => c.name), all = r.tests.filter((f) => fs.existsSync(path.join(ROOT, f))).map(text).join("\n");
      // screenshot by the client's own `picture`.
      if (names.length && !names.some((n) => all.includes(`"${n}"`) || (n === "screenshot" && all.includes(".picture(")))) wrong.push(`${r.id}: ${r.tests.join(", ")} has none of ${names.join(", ")}`);
    }
    expect(wrong).toEqual([]);
  });
});
