// What becomes of each test file when today's adapter goes (docs/plans/2026-12-27-occt-kernel-module.md, "Moving the
// families": the tests are of three kinds). This names the files of two kinds. Every other test file is of the third: it
// calls GeometryKernel or the commands, as an agent would, and runs on any adapter unchanged once tests/support.ts gives it
// one — except files that start a kernel of their own through loadCadRuntime (such as library, mcp*, formats, mesh-paint,
// compare-designs, and the bridge and desktop-agent tests), which run on the new module only once the app uses it (step
// KM3). tests/kernel-test-kinds.test.ts looks for files that belong here and are missing.
//
// A file is listed for some of its tests: the rest of it are tests of behaviour.

import type { FAMILIES } from "../../src/kernel/generated/api.js";

export interface Entry {
  readonly file: string;
  /** measure: checks a result by another way than the kernel's own, on purpose, or makes an input the kernel cannot.
   *  inside: tests how today's adapter does something, which no other adapter does so. */
  readonly kind: "measure" | "inside";
  /** The family of step KM2 whose move brings what is to be done. */
  readonly family: keyof typeof FAMILIES;
  readonly what: string;
  /** Before the switch of step KM3. The original stays, on today's adapter, until that goes at step KM4. */
  readonly then: string;
}

const APART = "tests/kernel-module/apart.check.ts";

export const KINDS: readonly Entry[] = [
  // Independent measures
  { file: "tests/sweep-loft.test.ts", kind: "measure", family: "solids", what: "volumes against OCCT's Gauss–Kronrod integration run to 1e-12 (gaussKronrod in tests/support.ts)", then: `${APART} has them, on the build of the module for tests (kernel/wasm/src/for_tests.rs, never published); the reference values stay` },
  { file: "tests/surface-fair.test.ts", kind: "measure", family: "solids", what: "a volume by the same integration", then: `${APART} has it` },
  { file: "tests/step-import.test.ts", kind: "measure", family: "exchange", what: "an assembly written with OCCT's own document calls, as another CAD system would write it", then: "done: tests/step-kernel-files.test.ts reads the file such a run wrote, tests/fixtures/step/two_parts_placed.step. The test that counts one IsPartner call per solid goes: the module finds a solid's entity in a table (nk_step_entities)" },
  { file: "tests/mesh-step.test.ts", kind: "measure", family: "exchange", what: "a mesh through OCCT's own STEP writer, and today's two functions between a mesh and a shape (meshShape, triangulatedMesh)", then: "done: tests/step-kernel-files.test.ts reads the file OCCT wrote, tests/fixtures/step/mesh_beside_solid.step, and takes meshes through `writeStep` and back through `readStep` in place of the two functions' tests; its tests of `stepReal` and `meshStepText` (`src/mesh/step.ts`) go with that file at step KM4 (removing replicad), because OCCT writes the text of a mesh itself and tests/kernel-module/exchange.check.ts holds it to one form of zero" },

  // The inside of today's adapter
  { file: "tests/replicad.test.ts", kind: "inside", family: "solids", what: "the latch after a trap, with a body whose every property throws and a fresh copy of the adapter; what is freed around one", then: "tests/kernel-module/failures.check.ts has the latch on the module, by a trap on request; what is freed is Rust's. The guards at the file's head are tests of behaviour" },
  { file: "tests/tessellation.test.ts", kind: "inside", family: "solids", what: "bodies made by hand round a replicad shape: an open face, two boxes joined at an edge, a speck far out", then: "tests/kernel-module/beside.check.ts asks for the three through the interface, the speck a small `primitive` and the joined boxes a `boolean` of two; the open face is one handed over until `patchRegions` is in the module, which makes a sheet. The tests of src/kernel/tessellation.ts stay, for the mesh bodies that use it" },
  { file: "tests/stl-export.test.ts", kind: "inside", family: "solids", what: "one body made by hand round a replicad face", then: "goes: the test after it has a sheet that a command made" },
  { file: "tests/fillet-features.test.ts", kind: "inside", family: "rounds", what: "OCCT's objects counted and its functions replaced: what a fillet frees, how often it searches, and a distance that fails", then: "the counts are bounds on the calls in the module's record (tests/kernel-module/rounds.check.ts); that a distance OCCT did not find is none to go by is a Rust test in kernel/geom/src/points.rs; what is freed goes, as in primitives" },
  { file: "tests/primitives.test.ts", kind: "inside", family: "solids", what: "the handle a basic solid was copied from is freed", then: `goes: ${APART} counts the objects of OCCT that the module holds, for every operation` },
  { file: "tests/helix.test.ts", kind: "inside", family: "sweeps", what: "no distance is searched for two helical bodies whose boxes lie apart: OCCT's search is replaced by one that throws", then: "tests/kernel-module/sweeps.check.ts counts the searches in the module's record of its last calls. The rest of the file are tests of behaviour" },
  { file: "tests/step-export.test.ts", kind: "inside", family: "exchange", what: "how a line that OCCT's writer wrapped is joined (joinWrappedStrings)", then: "done: a Rust test of the same input in kernel/geom/src/step_text.rs" },
  { file: "tests/chamfer.test.ts", kind: "inside", family: "rounds", what: "which side of a chain a bevel's first distance lies on (src/kernel/chamferSides.ts)", then: "a Rust test of the same inputs in kernel/geom-solidcore/src/chamfer_sides.rs" },
  { file: "tests/surface-match.test.ts", kind: "inside", family: "surfaces", what: "which side of a face an edge lies nearest (src/kernel/matchSide.ts)", then: "a Rust test of the same inputs in kernel/geom" },
  { file: "tests/sweep-twist.test.ts", kind: "inside", family: "solids", what: "where a boolean's result is in doubt (src/kernel/booleanCheck.ts)", then: "kernel/geom/src/doubts.rs tests the same inputs. The tests of src/kernel/twist.ts stay with that file, which the commands use too" },
];

/** What tells that a test file reaches past GeometryKernel: replicad or OCCT itself, the shape in a body, or a file that
 *  only today's adapter uses and that goes with it. */
export const REACHES_PAST = [
  /from "replicad"|import\("replicad"\)/,
  /\bgetOC\b|\bgaussKronrod\b/,
  /\.wrapped\b/,
  /src\/kernel\/(?:replicad|booleanCheck|shellSamples|heightFill|matchSide|chamferSides)\.js"/,
] as const;
