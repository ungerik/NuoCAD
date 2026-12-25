# NuoCAD's own icons

Icons drawn for NuoCAD (2026-12-07), under NuoCAD's licence (`LICENSE`). They stand in for the solidcraft masters that
upstream first published under its brand licence (`LICENSE-BRAND` §3a: using that artwork in another program needs the
maintainers' written permission), so `scripts/gen-ui-assets.ts` does not vendor them. `src/ui/assets/icons/SOURCE.md`
lists those masters. They are drawn here only for the masters NuoCAD's in-scope commands use. The other commands draw
the placeholder.

They are original drawings, made without looking at upstream's brand-licensed artwork. They follow the conventions of
the MIT-licensed masters: a 64-unit grid, the colour roles of `src/ui/assets/icons/palette.toml` as source hex, and
`currentColor` for line art. `src/ui/icons/render.ts` recolours them exactly as it recolours the vendored masters.

The layout mirrors the vendored set: `svg/model/<id>.svg` and `svg/flat/<id>.svg`, named after the upstream master they
replace. A vendored master of the same name always wins (`src/ui/icons/Icon.tsx`). If upstream grants permission, or
re-publishes a master under MIT OR Apache-2.0, the next run of the vendoring script brings it in, and the drawing here
becomes dead: delete it (`tests/ui.test.ts` fails while both exist).

NuoCAD's own commands (`src/ops/own-commands.ts`, which upstream has no master for) draw their icon here too, named
after the command (`engrave`); no vendoring run replaces those.

Not yet reviewed visually by the owner (TODOS.md, "Review NuoCAD's own icons"). They were drawn to keep every in-scope
command off the placeholder, not to be final.

| File | Command |
|---|---|
| `svg/model/rect_edge_center.svg` | `sketch.rectangle.edge_center` (Edge Center Rectangle) |
| `svg/model/c_horizontal.svg` | `sketch.constraint.horizontal` (Horizontal) |
| `svg/model/c_vertical.svg` | `sketch.constraint.vertical` (Vertical) |
| `svg/model/c_pierce.svg` | `sketch.constraint.pierce` (Pierce) |
| `svg/model/merge_lines.svg` | `sketch.merge_lines` (Merge Lines) |
| `svg/model/airfoil.svg` | `sketch.insert_airfoil` (Insert Airfoil) |
| `svg/model/sketch3d.svg` | `sketch.create3d` (3D Sketch) |
| `svg/model/dogbone.svg` | `solid.dogbone` (Dogbone) |
| `svg/model/dome.svg` | `solid.dome` (Dome) |
| `svg/model/plane_auto.svg` | `construct.plane` (Plane) |
| `svg/model/plane_square_to_line.svg` | `construct.plane.square_to_line` (Plane Through Point, Square To Line) |
| `svg/model/c_group.svg` | `sketch.group.make`, `.ungroup`, `.properties`, `.open`, `.close` (sketch groups, added at `0d753a90`) |
| `svg/model/overhang_analysis.svg` | `inspect.overhang` (Overhang) |
| `svg/model/midsurface.svg` | `surface.midsurface`, `surface.midsurface_analyze` (Midsurface) |
| `svg/model/wedge.svg` | `solid.wedge` (Wedge) |
| `svg/model/face_offset_curve.svg` | `surface.offset_curve` (Offset Curve in a Face; its master became `face_offset_curve` at `b01cd951`) |
| `svg/model/living_hinge.svg` | `solid.living_hinge` (Living Hinge, added at `b01cd951`) |
| `svg/model/helix.svg` | `sketch.helix` (Helix, added at `0b976da3`) |
| `svg/model/view_front.svg`, `svg/model/view_back.svg`, `svg/model/view_left.svg`, `svg/model/view_right.svg`, `svg/model/view_top.svg`, `svg/model/view_bottom.svg`, `svg/model/view_iso.svg` | `view.front` … `view.isometric` (the standard views, with masters of their own since `0b976da3`: the face looked at, on a box seen from outside or, for the far faces, from inside) |
| `svg/flat/review_mark.svg` | `view.review` (Review) |
| `svg/flat/isolate.svg` | `view.isolate_others` (Show Isolated-Away Parts) |
| `svg/flat/unisolate.svg` | `browser.unisolate` (Exit Isolation) |
| `svg/model/engrave.svg` | `solid.engrave` (Engrave, NuoCAD's own command: a V bit cutting a groove into a block's top) |
| `svg/model/compare_designs.svg` | `inspect.compare_designs` (Compare Designs, NuoCAD's own command: two drawing sheets, the block on the second one changed) |
| `svg/model/favorite_look.svg` | `appearance.favorite` (Favorite Look, in scope since 2026-12-20: a paint drop with a star) |
