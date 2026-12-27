# Patches of OCCT

The build applies these to the OCCT that `licenses/sources.txt` names, in the order of their numbers. They change files of
OCCT and are under its licence, the LGPL 2.1 with Open CASCADE's exception (`licenses/LGPL-2.1.txt`,
`licenses/OCCT-LGPL-exception.txt`), not under the kernel's.

1 to 5 are the changes of five of the nine patch scripts that the build of today's module applies (opencascade.js,
`src/patches/` at commit `341fa789`), as plain patches. They change what OCCT answers, or the kernel could not be compared
with today's without them. The report says which four are left out, and why.

| Patch | What it does | Upstream |
|---|---|---|
| `0001-nurbsconvert-keeps-surface` | A face that needs no conversion to B-splines keeps its surface when it has triangles. Without it a meshed body crashes the module at a later call | not reported |
| `0002-offset-order-by-shape` | An offset lists its faces by the shapes' own order, not by where they lie in memory | an open pull request |
| `0003-circle-tangent-index` | A circle tangent to a line through a point is found on both sides | fixed in development |
| `0004-step-density-unit` | A material's density is written to STEP with its unit | reported |
| `0005-no-dump-macros` | Leaves out the code that writes objects as JSON, which `OCCT_NO_DUMP` was meant to leave out | none |
| `0006-include-mutex` | Two files include `<mutex>`, which Emscripten 7.0.0's C++ library no longer includes for them. NuoCAD's own | not reported |

One goes when the OCCT that is built has it.
