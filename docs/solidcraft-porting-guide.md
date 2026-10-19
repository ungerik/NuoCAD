# solidcraft porting guide

Deliverable D2 of `docs/plans/2026-10-18-solidcraft-port-plan.md`. Status: **in progress**.
Section 2 (Legal) is written; the other sections are placeholders until their plan step lands
(§0 and §3–§8 with the bounded guide before the pilot slice, the rest after it). The findings this
guide rests on are in `docs/solidcraft-investigation.md`; the generated tables it links are in
`docs/generated/`; the ledger is `docs/solidcraft-port-ledger.json`.

Pin: solidcraft `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19, version 0.16.2).

## 0. First ten minutes

_Pending (plan step 4)._

## 1. Purpose, scope, and the one-sentence rule

_Pending (plan step 4)._ The rule: **port behaviour and data, not Rust.**

## 2. Legal

### 2.1 Which licence NuoCAD takes solidcraft under

solidcraft is dual-licensed "MIT OR Apache-2.0" (`Cargo.toml:10` at the pin; `LICENSE-MIT`,
`LICENSE-APACHE`). NuoCAD takes it under the **MIT option**, because NuoCAD is MIT and the design
doc forbids copyleft dependencies but not permissive ones. The Apache option is never invoked, so
its patent-grant and NOTICE-propagation clauses do not apply; the MIT notice is what travels.

What that costs: keep solidcraft's copyright and permission notice with any substantial copy of
its code, and say where code was adapted. NuoCAD does both in two files that already exist:

- `NOTICE` reproduces the solidcraft MIT notice ("Copyright (c) 2026 SolidCraft contributors")
  verbatim and names what is not taken.
- `ATTRIBUTION.md` lists every adapted file with its upstream path and the upstream commit it was
  taken from.

### 2.2 What counts as "taken", and what does not

Three kinds of material move from solidcraft to NuoCAD, with different obligations:

| Kind | Examples | Obligation | Where recorded |
|---|---|---|---|
| **Data** | command ids, labels, tabs, panels, shortcuts, one-line params docs, `FeatureKind` names and fields, oracle recipes and expected values, goldens, crash replays | none beyond honesty; facts about a program are not the program. The notice is kept anyway because the generated files quote doc comments verbatim | `ATTRIBUTION.md` rows for `docs/generated/*` and for every fixture copied under `tests/` |
| **Behaviour re-implemented from reading** | the command → interface → tool mapping, reply shapes, the four failure outcomes, the role vocabulary of lineage names, batch rollback semantics, the hostile-params test pattern | none; this guide is the record of where the behaviour came from | the guide's section that specifies it, citing the upstream `path:line` from the investigation |
| **Code adapted verbatim or near-verbatim** | solver maths once the LM solver is ported as a second `SketchSolver`, the lineage-name composition rules if ported as code, the constructive seed, the redundancy analysis | the MIT notice travels with the file; the file carries a header comment naming the upstream path and commit; a row in `ATTRIBUTION.md` | `ATTRIBUTION.md` "Code and data adapted from SolidCraft", plus the file header |

A file header for adapted code reads:

```ts
// Adapted from solidcraft crates/sketch/src/redundancy.rs at f9342aa8b6346716f67b43a993e9026d3084142e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
```

The marker string `Adapted from solidcraft` is what the attribution checker (a `TODOS.md` item;
it lands with the first ported file) greps for and cross-checks against `ATTRIBUTION.md`.

### 2.3 solidcraft's own adapted material

solidcraft itself adapted code and assets from sibling projects and vendors third-party crates
(its `ATTRIBUTION.md`, 488 lines at the pin, sections "Code adapted from sibling projects",
"Vendored third-party code", "File-format crates", "FreeCAD and Rhino import library"). Rules:

- Before adapting a solidcraft file, check its path against solidcraft's `ATTRIBUTION.md`. If the
  file is listed there as adapted from CADCraft, GridCraft, VectorCraft or PhotoCraft, the
  original project's licence and notice apply as well; record the chain (NuoCAD ← solidcraft ←
  origin) in NuoCAD's `ATTRIBUTION.md` row.
- The vendored `truck-*` and `matext4cgmath` crates (Apache-2.0, RICOS) and the vendored
  `egui-wgpu` are never taken: NuoCAD's kernel is replicad/OCCT and its UI is React.
- `cadmpeg` (Apache-2.0), which solidcraft links for FreeCAD and Rhino file import, is not taken;
  FreeCAD and Rhino import are out of scope.

### 2.4 FreeCAD and the oracle numbers

solidcraft produces 21 of its 83 oracle `expected.json` files with FreeCAD run as a separate
program (`tools/freecad-oracle/run.sh`), never linked, and its agent rules forbid reading FreeCAD
or OpenCASCADE sources. NuoCAD copies those `expected.json` files as test data with their
`"source": "freecad 1.1.4"` field intact. The numbers are measurements, not code; FreeCAD's LGPL
does not attach to a volume in mm³. NuoCAD does not run, link or read FreeCAD either; its
reference values come from the copied files and from analytic cases.

### 2.5 The no-Autodesk-assets rule

solidcraft follows the Fusion idiom (tabs SOLID / SKETCH / SURFACE / SHEET METAL / PLASTIC,
panels CREATE / MODIFY / CONSTRUCT / INSPECT, command names Press Pull, Hole, Thread, Shell, Rib,
Boss, Lip, Snap Fit) under a mandatory policy: "no Autodesk iconography, images, artwork, fonts,
templates, materials or help text … Screenshots of Autodesk software are never committed"
(solidcraft `ATTRIBUTION.md:7-9`), widened in its agent rules to every commercial CAD product and
to driving Fusion, SolidWorks or Onshape to produce test data. NuoCAD inherits the idiom and the
policy as written in `ATTRIBUTION.md` and `NOTICE`. Idiom means names and arrangement; it never
means an asset.

### 2.6 What never to copy

- Icons (`assets/icons`, drawn in code upstream but still assets), screenshots
  (`docs/screenshots`), fonts (`assets/fonts`, SIL OFL; NuoCAD's UI uses its own font choice),
  localisation files (`assets/locales/*.json`; the English labels in the registry are the command
  map, the catalogues are not needed), branding (`assets/branding`).
- Help text and descriptions that solidcraft itself took from elsewhere. If a doc comment or
  skill paragraph in solidcraft reads like a vendor's help page, do not reuse the wording; write
  NuoCAD's own.
- solidcraft's Agent Skills' *text*. The discipline (plan as numbers, batch per stage, measure
  after every stage, traps lists) is re-authored against NuoCAD's tools (§12); the files are not
  copied.
- Anything from `vendor/`.

### 2.7 Checklist for a port commit

1. The ledger row for the unit is updated in the same commit (`status`, `target`, `lastReconciled`).
2. If any code was adapted: file header per §2.2, a row in `ATTRIBUTION.md`, the chain per §2.3.
3. If any fixture was copied from `tests/oracle` or `tests/robustness`: a row in `ATTRIBUTION.md`
   naming the case folder and commit; `source` fields in `expected.json` left intact.
4. No file from the §2.6 list.

## 3. Layer map

_Pending (plan step 4)._

## 4. Command → interface → MCP mapping rules

_Pending (plan step 4)._

## 5. Unit conventions

_Pending (plan step 4)._

## 6. Entity references

_Pending (plan step 4)._

## 7. Behavioural invariants to port as rules

_Pending (plan step 4)._

## 8. Sketch model and solver seam

_Pending (plan step 4)._

## 9. Feature semantics

_Pending (plan step 4)._ Fields column: `generated/solidcraft-features.md`.

## 10. Tests

_Pending (plan step 4)._

## 11. UX command map

_Pending (plan step 4)._ Registry columns: `generated/solidcraft-command-map.md`.

## 12. MCP, control protocol and skills

_Pending (plan step 4)._

## 13. Upstream tracking protocol

_Pending (plan step 4)._ The error code reference lives here; anchors `#e_prereq` … `#e_network`
are reserved for the codes in `scripts/lib/errors.sh`.

## 14. Known upstream problems not to inherit

_Pending (plan step 4)._ The list is `docs/solidcraft-investigation.md` §16.

## 15. Unresolved feasibility questions and the acceptance scenario

_Pending (plan step 4)._

## 16. Roadmap

_Pending (plan step 4)._ Order decided at the gate (uc4c): a human-usable CAD app first, the rib
workflow after it.
