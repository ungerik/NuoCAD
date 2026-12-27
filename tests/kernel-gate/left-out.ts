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
