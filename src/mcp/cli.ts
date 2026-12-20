// `nuocad-mcp`: NuoCAD's own MCP server, the default assembly of the library's parts (docs/plans/2026-11-22-mcp-library.md,
// principle 5): the default tools and resources over a headless runtime, served over stdio, with `screenshot` and
// `view` drawing the design in software (src/view/headless.ts, docs/plans/2026-12-18-agent-views.md V4). A client that
// starts a command (Claude Code, Claude Desktop) runs it:
//
//   nuocad-mcp [design.nuocad | log.jsonl] [--commands <patterns>] [--tools <names>]
//
//   --commands sketch.*,inspect.*   the commands the tools accept (ids, or prefixes ending in *); default all
//   --tools read,execute,screenshot the tools served, by their default names; default all
//
// The design is opened from the file when one is given, else it starts empty. The file tool saves it (file.save, by
// default to that file) and opens another (doc.open), in the file's directory (else the working directory) only.
// Exit 0 when the client leaves · 1 the file is refused or the runtime does not start · 2 usage.

import fs from "node:fs";
import { version } from "../../package.json";
import path from "node:path";
import { assetsOf, readDesignFile, type Project } from "../project/container.js";
import { nodeFileHandlers, nodeImageReader, nodeMeshReader, nodeStepReader } from "./files.js";
import { loadCadRuntime } from "../runtime/load.js";
import { toolContext } from "./context.js";
import { nuocadResources } from "./resources.js";
import { serveStdio } from "./server.js";
import { DEFAULT_TOOLS, defaultInstructions, nuocadTools } from "./tools.js";
import { HEADLESS_VIEW_INSTRUCTIONS, viewTools } from "./view.js";
import { headlessViewEndpoint } from "../view/headless.js";
import { errorText } from "../util/error.js";

export const USAGE = "usage: nuocad-mcp [design.nuocad | log.jsonl] [--commands <patterns>] [--tools <names>]";

/** The tools the command serves: the default tools and the view tools. */
export const SERVED_TOOLS = [...DEFAULT_TOOLS, "screenshot", "view"] as const;
export type ServedToolName = (typeof SERVED_TOOLS)[number];

export interface CliArgs {
  readonly file: string | null;
  readonly commands: readonly string[] | null;
  readonly tools: readonly ServedToolName[] | null;
}

/** The arguments, or what is wrong with them. */
export function parseArgs(argv: readonly string[]): { ok: true; args: CliArgs } | { ok: false; error: string; help?: true } {
  let file: string | null = null;
  let commands: string[] | null = null;
  let tools: ServedToolName[] | null = null;
  const list = (flag: string, v: string | undefined): string[] | string => {
    const items = (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return items.length ? items : `${flag} needs a comma-separated list`;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return { ok: false, error: USAGE, help: true };
    if (a === "--commands") {
      const v = list(a, argv[++i]);
      if (typeof v === "string") return { ok: false, error: v };
      commands = v;
    } else if (a === "--tools") {
      const v = list(a, argv[++i]);
      if (typeof v === "string") return { ok: false, error: v };
      const unknown = v.find((t) => !(SERVED_TOOLS as readonly string[]).includes(t));
      if (unknown) return { ok: false, error: `--tools: no tool ${unknown}; the tools are ${SERVED_TOOLS.join(", ")}` };
      tools = v as ServedToolName[];
    } else if (a.startsWith("-")) return { ok: false, error: `unknown flag ${a}` };
    else if (file !== null) return { ok: false, error: `one design file at most (got ${file} and ${a})` };
    else file = a;
  }
  return { ok: true, args: { file, commands, tools } };
}

/** Runs the server until the client leaves; answers the exit code for a start that failed. */
export async function main(argv: readonly string[]): Promise<number | null> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.help ? "" : `${parsed.error}\n`}${USAGE}\n`);
    return parsed.help ? 0 : 2;
  }
  const { file, commands, tools } = parsed.args;
  let log: string | null = null;
  let project: Project | null = null;
  if (file !== null) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(fs.readFileSync(file));
    } catch (e) {
      process.stderr.write(`cannot read ${file}: ${errorText(e)}\n`);
      return 1;
    }
    const read = readDesignFile(bytes);
    if (!read.ok) {
      process.stderr.write(`${read.code}: ${read.what}\n`);
      return 1;
    }
    log = read.project.log;
    project = read.zip ? read.project : null;
  }
  let runtime;
  try {
    runtime = await loadCadRuntime();
  } catch (e) {
    process.stderr.write(`the CAD runtime did not start: ${errorText(e)}\n`);
    return 1;
  }
  if (log !== null) {
    const opened = runtime.handle({ kind: "open", log, ...(project ? { assets: assetsOf(project) } : {}) });
    if (opened.kind !== "opened" || !opened.ok) {
      process.stderr.write(`${file}: ${opened.kind === "opened" && !opened.ok ? opened.error.what : "not opened"}\n`);
      return 1;
    }
  }
  const exclude = tools ? DEFAULT_TOOLS.filter((t) => !tools.includes(t)) : [];
  const context = toolContext(runtime);
  // Pictures of the design as the runtime holds it, every mesh in each snapshot.
  const views = viewTools(
    headlessViewEndpoint(async () => {
      const r = await context.request({ kind: "snapshot" });
      if (r.kind !== "snapshot") throw new Error(`the runtime answered ${r.kind} to a snapshot`);
      return r.snapshot;
    }),
  ).filter((t) => !tools || tools.includes(t.name as ServedToolName));
  // Resolved here, against the working directory it was typed in: the handlers resolve a relative file against root.
  const own = file !== null ? path.resolve(file) : null;
  const root = own !== null ? path.dirname(own) : process.cwd();
  const files = nodeFileHandlers({ root, file: own, project });
  // A canvas.insert names an image file by its path, read in the same directory as the design's files.
  const images = nodeImageReader({ root });
  // A file.insert_step names a STEP file by its path, read there too.
  const stepFiles = nodeStepReader({ root });
  // A file.insert_mesh names a mesh file by its path, read there too.
  const meshFiles = nodeMeshReader({ root });
  await serveStdio({
    name: "nuocad",
    version,
    context,
    // Files are read and written in the design file's directory (else the working directory), and nowhere else.
    tools: [...nuocadTools({ ...(commands ? { commands } : {}), exclude, files, images, stepFiles, meshFiles }), ...views],
    resources: nuocadResources({ ...(commands ? { commands } : {}), files }),
    instructions: views.length ? `${defaultInstructions()}\n${HEADLESS_VIEW_INSTRUCTIONS}` : defaultInstructions(),
  });
  process.stderr.write(`nuocad-mcp ${version}: serving ${file ?? "an empty design"} over stdio\n`);
  return null;
}
