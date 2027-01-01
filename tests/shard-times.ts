// What the long test files take, and the long tests and recordings of the divided ones, in seconds: tests/shards.ts divides
// the suite over CI's jobs by it. Written by scripts/shard-times.ts, which says how to measure again; what is not here took
// less than 5 seconds (2027-01-01). Nothing has to be entered by hand.

/** By file name: a whole file's time, or the times of a divided file's long tests, by full name or recording. */
export type Times = Readonly<Record<string, number | Readonly<Record<string, number>>>>;

export const TIMES: Times = {
  "audio.test.ts": 7.4,
  "benchcad.test.ts": 16.1,
  "blend-edges.test.ts": 5.9,
  "blender-import.test.ts": 11.4,
  "booleans.test.ts": 7.7,
  "browser-input.test.ts": 37,
  "browser-live-view.test.ts": 67,
  "browser-parity.test.ts": 22.5,
  "browser-start.test.ts": 23.6,
  "chamfer-corner.test.ts": 6.6,
  "coil-sketch.test.ts": {
    "a coil of a sketch, amended and read back > keeps the body it joined when it becomes a round coil, also reopened": 8.3,
    "a coil of a sketch, amended and read back > limits the walls by what the coil becomes, the same live and reopened": 9.2
  },
  "coil.test.ts": 19.5,
  "command-docs-recorded.test.ts": 18.1,
  "compare-designs.test.ts": 24.6,
  "compare.test.ts": {
    "inspect.compare: what its first version got wrong > does not take the mesh's own error on a sphere for a difference": 6.6,
    "inspect.compare: what its first version got wrong > says the same of two cylinders whichever way one is turned, and says when it cannot tell": 36.2,
    "inspect.compare: when the kernel's cut cannot be relied on > does not believe such cuts where sampling met a little of a place with much surface": 9.2,
    "inspect.compare: when the kernel's cut cannot be relied on > meshes a cylinder as finely as ever beside a mesh body of very many triangles": 5.3,
    "inspect.compare: when the kernel's cut cannot be relied on > says when there are more places than it can measure": 18.1
  },
  "copycheck.test.ts": 5.3,
  "cross-component-frames.test.ts": 6.5,
  "dxf-fuzz.test.ts": {
    "DXF fuzzing > mutated DXFs (seed 20261213, 150 cases)": 31.9
  },
  "dxf-import.test.ts": 8.2,
  "edge-places.test.ts": 8.6,
  "feature-bodies.test.ts": 5.7,
  "fillet-features.test.ts": {
    "a solid.fillet beside a hole > tells a lofted bore that touches the round at its ends, narrower all along 36 short stretches": 5.1,
    "a solid.fillet over a hole of a body changed before > keeps a hole with a cosmetic and with a modeled thread": 7.9,
    "a solid.fillet over a hole of a body changed before > treats a plain hole the same with a modeled thread elsewhere on the body: kept, near the edge": 10.5,
    "a solid.fillet over a hole of a body changed before > treats a plain hole the same with a modeled thread elsewhere on the body: kept": 10.9,
    "a solid.fillet over a hole of a body changed before > names the boss a round would lose with a modeled thread elsewhere on the body": 10.4,
    "a solid.fillet of a rim beside a ball in the wall > join, on a waist": 7.9,
    "a solid.fillet of a rim beside a ball in the wall > cut, on a waist": 8.4
  },
  "handover.test.ts": 38.7,
  "held-bodies.test.ts": 21.5,
  "helix.test.ts": 7.2,
  "hostile-params.test.ts": 22.2,
  "join-placements.test.ts": 8.9,
  "kernel-gate-families.test.ts": 8.3,
  "match-sheet.test.ts": 12.1,
  "mesh-compare.test.ts": {
    "compareMeshes > measures thin layers of every kind, and says when few lines met what is none": 7.8
  },
  "mount.test.ts": 6,
  "paste-new-moved.test.ts": 15,
  "pipe.test.ts": 13.1,
  "primitives.test.ts": 10.5,
  "requirements.test.ts": 5,
  "rib.test.ts": 16.1,
  "sessions-backwards.test.ts": {
    "coil-and-thread.nuocad": 13.4,
    "coil-of-a-sketch.nuocad": 11.4,
    "solid-fixes.nuocad": 6.5
  },
  "sessions-golden.test.ts": {
    "coil-and-thread.nuocad": 22.8,
    "coil-of-a-sketch.nuocad": 16.4,
    "sweep-twist.nuocad": 5.3
  },
  "sessions-reopen.test.ts": {
    "coil-and-thread.nuocad": 10.1,
    "coil-of-a-sketch.nuocad": 7.7,
    "sweep-twist.nuocad": 7.4,
    "demos/embossing-and-engraving.nuocad": 5.1,
    "demos/springs-and-threads.nuocad": 5.9
  },
  "sessions-rerecord.test.ts": {
    "coil-and-thread.nuocad": 8.8,
    "coil-of-a-sketch.nuocad": 7.5
  },
  "sessions-undo-runtime.test.ts": {
    "coil-and-thread.nuocad": 23.8,
    "coil-of-a-sketch.nuocad": 15.7,
    "pipe-bends.nuocad": 5.9,
    "solid-fixes.nuocad": 10,
    "sweep-twist.nuocad": 5.1,
    "demos/springs-and-threads.nuocad": 5.4
  },
  "sessions.test.ts": {
    "demos > demos/springs-and-threads.nuocad has the gallery's picture of its finished part": 5.2
  },
  "shell.test.ts": {
    "solid.shell where OCCT answers a wrong solid, or two > never lands walls whose volume is not what their faces enclose, outward round a loft with a round": 6.7
  },
  "sketch-curve-constraints.test.ts": 5.8,
  "sketch-dimension-inputs.test.ts": 8.9,
  "solid-pattern-features.test.ts": 12.7,
  "storage-safety.test.ts": 20,
  "surface-edit.test.ts": 10.1,
  "surface-match.test.ts": 24.8,
  "svg-fuzz.test.ts": 21.1,
  "sweep-loft.test.ts": 8.4,
  "sweep-path.test.ts": 23.5,
  "sweep-twist.test.ts": {
    "solid.sweep with a twist > keeps the volume to four turns either way, off the path's axis, with holes and several profiles, and leaves a bore about the axis a cylinder": 7.7,
    "solid.sweep with a twist > keeps the steps on its faces when a twist is put on, changed and taken off": 5.1,
    "solid.sweep with a twist > joins, cuts and intersects: the parts add up": 8.7,
    "solid.sweep with a twist > two twists in opposite hands: refused where the kernel loses their overlap, right with one a little larger": 17.8,
    "solid.sweep with a twist > tells what the kernel lost of a wire a metre long from wires that do not meet": 12.2,
    "solid.sweep with a twist > refuses the same bar twisted hard the other way, which the kernel may not come back from, but not one after the other": 7.7,
    "solid.sweep with a twist > adds up how far two such bars turn along a path of several pieces, and by outline where one has a hole": 11.8,
    "solid.sweep with a twist > goes by what is left of two such bars: apart they join, bored or as a socket they are refused as well": 7.5,
    "solid.sweep with a twist > finds what is lost between two long bars twisted by nearly the same angle, thin as it is": 7.3,
    "solid.sweep with a twist > joins a coil wound flush on a rod, which share a round wall": 10,
    "solid.sweep with a twist > joins two shafts end to end that are threaded in opposite hands": 12.6,
    "solid.sweep with a twist > keeps the names of walls along two straight pieces of path however far it is twisted": 8.2,
    "solid.sweep with a twist > joins the strands of a cable in seconds: the points it checks them by are shared out among them": 7.9
  },
  "thread-start.test.ts": {
    "where a modelled thread's groove starts (upstream #29831) > lies where it did on a rod along the world axis [0,0,1]": 7.1,
    "where a modelled thread's groove starts (upstream #29831) > lies where it did on a rod along the world axis [1,0,0]": 6.2,
    "where a modelled thread's groove starts (upstream #29831) > lies where it did on a rod along the world axis [0,1,0]": 6.1,
    "where a modelled thread's groove starts (upstream #29831) > lies where it did on a rod along the world axis [0,0,-1]": 6,
    "where a modelled thread's groove starts (upstream #29831) > stays on the world axes with start_on_face false, and on a wall whose making says nothing of it": 13,
    "where a modelled thread's groove starts (upstream #29831) > moves to the world axes and back by an edit, and a cosmetic thread cut by an edit starts on the wall": 8.8
  },
  "thread.test.ts": {
    "a modelled thread > runs off both free ends of a bolt: upstream's volume, either hand, the wall keeping its name": 19,
    "a modelled thread > down to the plane of a shoulder": 9.2,
    "a modelled thread > in a hole, bored out to the thread's minor diameter first": 5.8,
    "a modelled thread > in a blind hole, clear of its flat bottom, or cut down to it with to_bottom": 9.6,
    "a modelled thread > of two starts takes as much as one start of the same pitch": 10.1,
    "a wall that is not the thread's size > is opened to the minor diameter in a hole and turned down to the major one on a shaft": 8.3,
    "solid.hole with modeled: true > threads down to thread_depth in a blind hole with a drill tip, and an amend makes it cosmetic": 7,
    "a tapped hole of a depth > cuts it where it is recorded when it starts in an older bore of its diameter": 7.1,
    "a tapped hole of a depth > starts where the bore opens in a slanted face, and keeps its depth": 11.6,
    "a thread whose lost face was answered by another > is copied on that one by Paste New, and asks nothing again": 14,
    "a modelled thread beside what else the body has > and a coil's groove leave a part with a spline outline its volume and its centre of mass": 6.2,
    "a modelled thread beside what else the body has > cuts on past a countersink or a chamfer at its free end": 9.2,
    "a modelled thread beside what else the body has > sets the wall's size on a body that stands in two pieces": 9.4,
    "a thread on a body that moves > goes along with a move, and turns its hand in a mirror image, cut or cosmetic": 6.2,
    "solid.thread refuses > fewer turns the more starts it has, since the boolean's time goes with both": 5.8
  },
  "time-limits.test.ts": 30.6,
  "ui-compare.test.ts": 6.9,
  "ui-design-links.test.ts": 20.5,
  "ui-feature-dims.test.ts": 5.7,
  "ui-helix.test.ts": {
    "the Thread dialog > Edit Thread keeps the face it has when the threaded wall is clicked, and takes the point as the end": 9.6,
    "the Thread dialog > keeps to the wall the thread is on: not another part of the shaft, and back again from another wall": 10.9,
    "the Thread dialog > takes a click on the wall a rebind put the thread on": 12.3
  },
  "ui-select-pointer.test.ts": 9,
  "ui.test.ts": 10.4,
  "web.test.ts": 20.3
};
