// The tests that call only the slice's methods and still cannot be compared between two adapters, each with its reason
// (docs/kernel-gate-km0-measuring.md). Found by running today's adapter beside itself on an OCCT instance of its own:
// what differs there differs through the test, not through an adapter. scripts/kernel/frozen-set.ts leaves out every test
// whose title starts with `name`.

const HAND_MADE = "hands the kernel a body it makes round a replicad shape by hand, which only today's adapter can read";

export const LEFT_OUT: readonly { readonly file: string; readonly name: string; readonly reason: string }[] = [
  { file: "tests/fillet-features.test.ts", name: "the kernel's memory after a solid.fillet > holds nothing it searched a face with", reason: "counts the OCCT objects today's adapter leaves in its own instance, which the harness's reads of a body change" },
  { file: "tests/fillet-features.test.ts", name: "a solid.fillet the kernel cannot measure > fails when the kernel finds no distance, rather than take it for clear", reason: "makes OCCT fail by replacing its functions in today's instance, which no other adapter runs on" },
  { file: "tests/stl-export.test.ts", name: "file.save_mesh > refuses a body whose mesh is not closed, with upstream's reason", reason: HAND_MADE },
  { file: "tests/tessellation.test.ts", name: "tessellate for print > refuses an open shape, and one whose faces meet four at an edge", reason: HAND_MADE },
  { file: "tests/tessellation.test.ts", name: "tessellate for print > refuses a print mesh that welding leaves empty", reason: HAND_MADE },
  { file: "tests/tessellation.test.ts", name: "tessellate for print > keeps small features far from the origin, and refuses a body whose weld gap passes the tolerance", reason: HAND_MADE },
  { file: "tests/ui-datums.test.ts", name: "", reason: "the file's tests share a runtime whose memory hides that some need edgesAt, outside the slice: whichever of them runs first calls it" },
];

/** Tests that a comparison on every test (scripts/kernel/compare.ts --every-test) skips besides: a call in them ends
 *  otherwise on two adapters for a reason that lies in the test or in today's adapter. */
export const NOT_COMPARED: typeof LEFT_OUT = [
  ...LEFT_OUT.filter((x) => x.name),
  { file: "tests/clearance.test.ts", name: "inspect.gap > tells what stayed of a cylinder's side from what was put back", reason: "today's facesShare changes the body it is given: its area reads 1107.8 mm² afterwards and not 1233.5 (TODOS.md, the kernel module)" },
];

/** Tests that call only the slice's methods, too, but on a kernel they start themselves, as an embedding app or a server
 *  does (loadCadRuntime, loadParts), and not on the one of tests/support.ts that the harness replaces. They run on today's
 *  adapter whatever KERNEL says. Found on 2026-12-27 by recording every kernel that starts in the tests' own process; what
 *  a test starts in a process of its own was not seen. One test of the set runs in part on such a kernel:
 *  tests/compare-designs.test.ts, "nuocad-mcp > reads design files by their paths below its folder, and keeps none of
 *  them". */
export const OWN_KERNEL: Readonly<Record<string, readonly string[]>> = {
  "tests/compare-picture.test.ts": [
    "compare_picture through MCP > reads a reference file, keeps a canvas name, and sends the overlay as an image",
  ],
  "tests/library.test.ts": [
    "nuocad (the core entry) > loads a runtime that opens and builds a project file",
    "nuocad (the core entry) > shares OCCT and planegcs between runtimes and keeps their documents apart",
    "nuocad/worker > serves the runtime to a RuntimeClient, as in a host's Web Worker",
    "nuocad/worker > answers only tagged requests, and waits for a tagged hello",
    "nuocad/worker > answers a request whose answer cannot be posted, and sends that answer's meshes again",
    "nuocad/worker: further clients over a MessagePort > answers a second client on the same document and pushes each one's changes to the other",
  ],
  "tests/mcp-design-links.test.ts": [
    "doc.link > writes a long link into a page, which opens to the same design",
    "doc.link > answers a short link as text, and refuses what no link takes",
    "doc.open_link > fetches a design through the guarded fetcher, unless the host turned it off",
    "doc.open_link > keeps a design that changed while the linked one loaded",
    "doc.open_link > names the options only the app follows, and says it may reach other sites",
    "doc.open_link > refuses a cut link, a local address and a demo, and leaves the design as it was",
  ],
  "tests/mcp-export-paths.test.ts": [
    "exports written by the MCP host > writes an STL or 3MF to a path inside its directory and records it",
    "exports written by the MCP host > refuses a path it would not write, writing nothing",
    "exports written by the MCP host > writes a sketch's DXF to a path",
    "exports written by the MCP host > never writes over the design's own file, and records no export the design moved past",
    "exports written by the MCP host > names the solid after a long file name within the name's 200 characters",
    "exports written by the MCP host > never writes over the design's own file under another case",
    "exports written by the MCP host > lists the exports in the file tool",
    "Also save as from the MCP server's file.save > writes the asked formats beside the design, with their records in the saved file",
    "Also save as from the MCP server's file.save > follows the design's also_export property",
    "Also save as from the MCP server's file.save > fails only the file whose name a folder holds, recording the others",
    "Also save as from the MCP server's file.save > keeps the records of a save as a bare log for the next project save, and says so",
    "Also save as from the MCP server's file.save > never replaces the open design's own file with a sibling",
    "Also save as from the MCP server's file.save > never replaces a file that is read-only on disk",
    "Also save as from the MCP server's file.save > never replaces a project folder whose log is read-only on disk",
    "Also save as from the MCP server's file.save > runs saves one after another, so the later design stays on disk",
    "Also save as from the MCP server's file.save > refuses a design past the project bounds, leaving no Also save as file behind",
    "Also save as from the MCP server's file.save > writes nothing when another design is opened while it saves",
    "Also save as from the MCP server's file.save > refuses a waiting save once another design is opened before its turn",
    "Also save as from the MCP server's file.save > stages nothing through a folder swapped for a link out of its root",
    "Also save as from the MCP server's file.save > saves without Also save as files when it cannot read the saved design, and says why",
  ],
  "tests/mcp-extensions.test.ts": [
    "an embedding app builds its server > reaches an extension's step, read and external command, and a command registered later",
    "a command registered while a context holds the list > runs it without waiting for the notice",
    "batch, get_history and get_operation > lands a batch as one, and reads how the design was built",
    "the file tool > saves and opens designs inside the design's directory only",
    "the file tool > inserts a canvas from an image file and saves the image in the project",
  ],
  "tests/mcp-server.test.ts": [
    "createServer: a host builds its server > serves NuoCAD's tools beside the host's own, with resources and prompts",
    "streamableHttpHandler > gives each client a session over one design, and refuses foreign hosts",
  ],
  "tests/mcp.test.ts": [
    "nuocadTools over a runtime in process > builds and measures a box through execute and read",
    "picking, changing and extending the tools > limits every tool to the commands picked",
    "picking, changing and extending the tools > follows a replaced document, builds no snapshots, and ends its session",
    "picking, changing and extending the tools > follows another client's New, ignores a late push of an older revision, and drops its command list on commands.changed",
    "picking, changing and extending the tools > runs a host's tool through the same runtime",
    "the tools over a runtime in a worker > serves an agent beside the UI over a port",
  ],
};
