# Bodies that no operation of the kernel module makes

The kernel's own checks read them (`savedBody` in `tests/kernel-module/module.ts`). Each file is a compound of one body in
OCCT's binary format, written by the TypeScript kernel that NuoCAD had up to version 0.21.0.

| File | What it holds |
|---|---|
| `box_and_loose_edge.bin` | A cube of 1 mm in a compound with a line that bounds no face, from (5, 0, 0) to (6, 0, 0) |
| `cube_twice_and_another.bin` | A compound with one cube of 1 mm twice, and one of 2 mm |
| `halves_with_one_face.bin` | A box of 20 × 20 × 10 cut in two at z = 5, the halves in one compound with the face between them in common |
| `mesh_face.bin` | A face without a surface: only the triangle (0, 0, 0), (10, 0, 0), (0, 10, 0) |
| `placed_drilled_rod.bin` | A rod of radius 10 and height 40, drilled from the side with radius 3, moved as a whole by (5, 6, 7), as the parts of a STEP assembly lie |
| `spline_cylinder_twice.bin` | A compound with the solid of `tests/fixtures/step/spline_cylinder.step` twice |
