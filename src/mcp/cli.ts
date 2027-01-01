// `nuocad-mcp`: NuoCAD's own MCP server, the default assembly of the library's parts (docs/plans/2026-11-22-mcp-library.md,
// principle 5): the default tools and resources over a headless runtime, served over stdio, with `screenshot` and
// `view` drawing the design in software (src/view/headless.ts, docs/plans/2026-12-18-agent-views.md V4). A client that
// starts a command (Claude Code, Claude Desktop) runs it:
//
//   nuocad-mcp [design.nuocad | project-dir | log.jsonl | design.sc] [--commands <patterns>] [--tools <names>] [--headless] [--no-fetch] [--version]
//
//   --commands sketch.*,inspect.*   the commands the tools accept (ids, or prefixes ending in *); default all
//   --tools read,execute,screenshot the tools served, by their default names; default all
//   --headless                      never move to a NuoCAD tab (auto mode's move, below)
//   --no-fetch                      open no design from an https address (doc.open_link)
//   --version                       prints the version, then exits (--help prints it too)
//
// The design is opened from the file when one is given, else it starts empty. The file tool saves it (file.save, by
// default to that file) and opens another (doc.open), in the file's directory (else the working directory) only. A
// solidcraft design (.sc) is converted into a new design, which has no file until file.save is given a path.
//
// Auto mode (V10 of docs/plans/2026-12-18-agent-views.md; auto.ts): with no design file, --commands, --tools or
// --headless, nuocad-mcp relays to nuocad-bridge when a NuoCAD tab is linked to it, found through the bridge's state
// folder (its config's stateFile); otherwise it starts on an empty design of its own and moves to a tab that links
// later, while nothing changed here.
// Exit 0 when the client leaves · 1 the file is refused or the runtime does not start · 2 usage.

import fs from "node:fs";
import path from "node:path";
import { assetsOf, readDesignFile, type Project } from "../project/container.js";
import { isSolidcraftFile } from "../solidcraftImport/file.js";
import { projectOf, summaryOf } from "../solidcraftImport/report.js";
import { loadDirectory, localLocator } from "../storage/localFs.js";
import { StorageError } from "../storage/types.js";
import { designContents, FILE_INSTRUCTIONS, nodeDesignReader, nodeDesignTarget, nodeDesignWriter, nodeFileHandlers, nodeImageReader, nodeLinkedDesignReader, nodeLinkFiles, nodeMeshReader, nodeStepReader } from "./files.js";
import { nodeWhereUsed } from "./whereUsed.js";
import { linkHandlers } from "./links.js";
import { loadCadRuntime } from "../runtime/load.js";
import { toolContext } from "./context.js";
import { nuocadResources } from "./resources.js";
import { serveStdio, type ServerOptions } from "./server.js";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { bridgeAddress, createAutoServer, headlessUpstream, tabLinked, tabUpstream } from "./auto.js";
import { localLongCallTools } from "./longCalls.js";
import { uiTools } from "./ui.js";
import { USER_INSTRUCTIONS, userResources, userTools } from "./user.js";
import type { ToolAnnotations } from "./tool.js";
import { bridgeStateFile } from "../bridge/config.js";
import { commandServed, DEFAULT_TOOLS, defaultInstructions, nuocadTools } from "./tools.js";
import { HEADLESS_CANVAS_INSTRUCTIONS, HEADLESS_VIEW_INSTRUCTIONS, SCENE_TOOL, SHOW_TOOL, viewResources, viewTools } from "./view.js";
import { viewerResource } from "./app/resource.js";
import { headlessViewEndpoint, imageOf, snapshotOf } from "../view/headless.js";
import { errorText } from "../util/error.js";
import { version } from "../version.js";

export { bridgeStateFile };

export const USAGE = "usage: nuocad-mcp [design.nuocad | project-dir | log.jsonl | design.sc] [--commands <patterns>] [--tools <names>] [--headless] [--no-fetch] [--version]";

/** The tools the command serves: the default tools, the view tools, and the live 3D view (its app-only scene tool goes
 *  with show_design). */
export const SERVED_TOOLS = [...DEFAULT_TOOLS, "screenshot", "view", SHOW_TOOL] as const;
export type ServedToolName = (typeof SERVED_TOOLS)[number];

export interface CliArgs {
  readonly file: string | null;
  readonly commands: readonly string[] | null;
  readonly tools: readonly ServedToolName[] | null;
  readonly headless: boolean;
  /** No design is fetched from an https address. */
  readonly noFetch: boolean;
}

/** The arguments, or what is wrong with them. */
export function parseArgs(argv: readonly string[]): { ok: true; args: CliArgs } | { ok: false; error: string; help?: true; version?: true } {
  let file: string | null = null;
  let commands: string[] | null = null;
  let tools: ServedToolName[] | null = null;
  let headless = false;
  let noFetch = false;
  const list = (flag: string, v: string | undefined): string[] | string => {
    const items = (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return items.length ? items : `${flag} needs a comma-separated list`;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return { ok: false, error: USAGE, help: true };
    if (a === "--version") return { ok: false, error: version, version: true };
    if (a === "--headless") {
      headless = true;
      continue;
    }
    if (a === "--no-fetch") {
      noFetch = true;
      continue;
    }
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
  return { ok: true, args: { file, commands, tools, headless, noFetch } };
}

/** Runs the server until the client leaves; answers the exit code for a start that failed. */
export async function main(argv: readonly string[]): Promise<number | null> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    if (parsed.version) {
      process.stdout.write(`nuocad-mcp ${version}\n`);
      return 0;
    }
    process.stderr.write(`${parsed.help ? `nuocad-mcp ${version}` : parsed.error}\n${USAGE}\n`);
    return parsed.help ? 0 : 2;
  }
  const { file, commands, tools, headless, noFetch } = parsed.args;
  let log: string | null = null;
  let project: Project | null = null;
  let contents: string | null = null;
  let solidcraft: Uint8Array | null = null;
  if (file !== null) {
    let isDir = false;
    try {
      isDir = fs.statSync(file).isDirectory();
    } catch (e) {
      process.stderr.write(`cannot read ${file}: ${errorText(e)}\n`);
      return 1;
    }
    contents = designContents(path.resolve(file)); // ahead of reading, so a change meanwhile counts
    if (isDir) {
      try {
        const loaded = loadDirectory(file, localLocator(file, "directory"));
        log = loaded.project.log;
        project = loaded.project;
      } catch (e) {
        process.stderr.write(`${e instanceof StorageError ? e.code : "IO"}: ${errorText(e)}\n`);
        return 1;
      }
    } else {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(fs.readFileSync(file));
      } catch (e) {
        process.stderr.write(`cannot read ${file}: ${errorText(e)}\n`);
        return 1;
      }
      if (isSolidcraftFile(bytes)) solidcraft = bytes;
      else {
        const read = readDesignFile(bytes);
        if (!read.ok) {
          process.stderr.write(`${read.code}: ${read.what}\n`);
          return 1;
        }
        log = read.project.log;
        project = read.zip ? read.project : null;
      }
    }
  }
  // Auto mode: the bridge's tab when one is linked, else a design of its own that moves there while unchanged.
  const auto = file === null && commands === null && tools === null && !headless;
  /** The headless server's options, over a runtime loaded now; a message when the runtime does not start. */
  const headlessOptions = async (): Promise<ServerOptions | string> => {
    let runtime;
    try {
      runtime = await loadCadRuntime();
    } catch (e) {
      return `the CAD runtime did not start: ${errorText(e)}`;
    }
    if (solidcraft) {
      const c = await runtime.aside({ kind: "design.convert", bytes: solidcraft })!;
      if (c.kind !== "design.converted" || !c.ok) return `${file}: ${c.kind === "design.converted" || c.kind === "failed" ? c.error.what : "not converted"}`;
      project = projectOf(c);
      log = c.log;
      const left = c.report.left_out.map((x) => `  left out: ${x.feature}: ${x.why}\n`), differ = c.report.changed.map((x) => `  different: ${x.feature}: ${x.what}\n`);
      // The names come from the file: none of them moves the terminal's cursor.
      process.stderr.write(`${file}: ${summaryOf(c.report)}\n${[...left, ...differ].join("").replace(/[^\P{Cc}\n]/gu, "?")}`);
    }
    if (log !== null) {
      const opened = await runtime.request({ kind: "open", log, ...(project ? { assets: assetsOf(project) } : {}) });
      if (opened.kind !== "opened" || !opened.ok) return `${file}: ${opened.kind === "opened" && !opened.ok ? opened.error.what : "not opened"}`;
    }
    const exclude = tools ? DEFAULT_TOOLS.filter((t) => !tools.includes(t)) : [];
    const context = toolContext(runtime);
    /** The revision a file holds (a new design, which has no changes, counts as saved). */
    let savedRevision = runtime.ops.revision;
    /** Whether the design has export records no file holds: they make no new revision. */
    let unsavedRecord = false;
    const liveView = !tools || tools.includes(SHOW_TOOL);
    // Pictures of the design as the runtime holds it, every mesh in each snapshot.
    const viewEndpoint = headlessViewEndpoint(() => snapshotOf(context), { image: (asset, n) => imageOf(context, asset, n), drawn: () => runtime.drawnKey, unsaved: () => runtime.ops.revision !== savedRevision || unsavedRecord, liveView });
    const views = viewTools(viewEndpoint).filter((t) => !tools || tools.includes(t.name as ServedToolName) || (t.name === SCENE_TOOL && liveView));
    // Resolved here, against the working directory it was typed in: the handlers resolve a relative file against root.
    const given = file !== null ? path.resolve(file) : null;
    const root = given !== null ? path.dirname(given) : process.cwd();
    // A converted solidcraft design has no file of its own yet: file.save asks for a path.
    const own = solidcraft ? null : given;
    let currentFile = own;
    const projectDir = () => (currentFile !== null ? path.dirname(currentFile) : null);
    // A file.insert_step names a STEP file by its path, read in the same directory as the design's files.
    const stepFiles = nodeStepReader({ root, projectDir });
    // Linked STEP files (step A3a) are looked for below root too: `relative` against the open design file's folder.
    const ownFile = () => currentFile;
    const linkFiles = nodeLinkFiles({ root, projectDir, own: ownFile });
    // component.insert_design and component.replace_with_link name a design file by its path, component.extract writes one.
    const linkedDesigns = nodeLinkedDesignReader({ root, projectDir, own: ownFile });
    const designTarget = nodeDesignTarget({ root, projectDir });
    const designWriter = nodeDesignWriter({ root });
    const files = { ...nodeFileHandlers({ root, file: own, project, contents, ...(noFetch ? { fetch: null } : {}), onFile: (f, revision) => { currentFile = f; savedRevision = revision; unsavedRecord = false; }, onUnsavedRecord: () => { unsavedRecord = true; } }), ...linkHandlers(linkFiles, stepFiles, linkedDesigns) };
    /** Whether an agent can save here: the file tool is served, and takes file.save. */
    const saves = !exclude.includes("file") && commandServed({ ...(commands ? { commands } : {}), files }, "file.save", "file-io");
    // A canvas.insert names an image file by its path, read there too.
    const images = nodeImageReader({ root });
    // A file.insert_mesh names a mesh file by its path, read there too.
    const meshFiles = nodeMeshReader({ root });
    // An inspect.compare_designs names design files by their paths, read there too.
    const designFiles = nodeDesignReader({ root });
    return {
      name: "nuocad",
      version,
      context,
      // Files are read and written in the design file's directory (else the working directory), and nowhere else.
      // In auto mode the list names the tab's tools and view resources too (ui, user, pending, cancel, running,
      // nuocad://selection), so a move changes no name.
      tools: [...nuocadTools({ ...(commands ? { commands } : {}), exclude, files, images, stepFiles, meshFiles, designFiles, ownDesign: ownFile, linkedDesigns, designTarget, designWriter, whereUsed: nodeWhereUsed({ root, own: ownFile }), linkFiles }), ...views, ...(auto ? [...uiTools(null), ...userTools(null), ...localLongCallTools()] : [])],
      // The live 3D view's HTML (V11) beside the design's resources, when show_design is served.
      resources: [...nuocadResources({ ...(commands ? { commands } : {}), files }), ...(liveView ? [viewerResource()] : []), ...(auto ? [...viewResources(viewEndpoint), ...userResources(null)] : [])],
      instructions: [defaultInstructions({ ...(commands ? { commands } : {}) }), ...(saves ? [FILE_INSTRUCTIONS] : []), ...(views.length ? [liveView ? HEADLESS_VIEW_INSTRUCTIONS : HEADLESS_CANVAS_INSTRUCTIONS] : []), ...(auto ? [USER_INSTRUCTIONS] : [])].join("\n"),
    };
  };
  if (auto) {
    const state = bridgeStateFile();
    const annotations = new Map<string, ToolAnnotations>([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...localLongCallTools()].map((t) => [t.name, t.annotations]));
    let failed: string | null = null;
    try {
      const { server, upstream } = await createAutoServer({
        name: "nuocad",
        version,
        annotations,
        headless: async () => {
          const o = await headlessOptions();
          if (typeof o === "string") throw new Error((failed = o));
          return headlessUpstream(o);
        },
        tab: async () => {
          const a = bridgeAddress(state);
          return a && (await tabLinked(a)) ? tabUpstream(a) : null;
        },
        log: (line) => process.stderr.write(`${line}\n`),
      });
      await server.connect(new StdioServerTransport());
      // The client went (stdin ended) or stops this process (SIGTERM, how clients end a server): close, which ends
      // the bridge session too, and exit. Nothing else would: the tab upstream's stream keeps the process alive.
      let closing = false;
      const end = () => {
        if (closing) return;
        closing = true;
        // The upstream's close is awaited (the bridge's DELETE): an exit cuts off a request still on its way.
        void server
          .close()
          .then(() => upstream().close())
          .catch(() => undefined)
          .finally(() => process.exit(0));
      };
      process.stdin.once("end", end);
      process.once("SIGTERM", end);
    } catch (e) {
      process.stderr.write(`${failed ?? errorText(e)}\n`);
      return 1;
    }
    return null;
  }
  const options = await headlessOptions();
  if (typeof options === "string") {
    process.stderr.write(`${options}\n`);
    return 1;
  }
  await serveStdio(options);
  process.stderr.write(`nuocad-mcp ${version}: serving ${file ?? "an empty design"} over stdio\n`);
  return null;
}

