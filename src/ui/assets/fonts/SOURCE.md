# Vendored font

`Ubuntu-Light.ttf` is the face solidcraft's UI renders every proportional text with at `e9b1a077` (the shell NuoCAD
ported): egui's default font, which upstream never replaces unless a preference names another. It is not taken from
solidcraft (whose `assets/fonts` the porting guide §2.6 rules out) but from egui's own crate, `epaint_default_fonts`
0.36.2 (`fonts/Ubuntu-Light.ttf`, egui commit `49682f8baa058bf49e011035cfbd6e825f88a5ef`), the version upstream's
`Cargo.lock` pins at `e9b1a077` and `2741cd9a`.

- Font: Ubuntu Light 0.83, Copyright 2011 Canonical Ltd., licensed under the Ubuntu Font Licence 1.0 (`UFL.txt`, the
  licence file shipped beside the font in the crate; the font's own name table carries the copyright and the licence).
- Vendored unmodified (SHA-256 `80307b8da7649aa4ee4d484b232140e3ce1ec0ca093073d3c53c8f5a5ced7a70`). A subset or a
  converted copy is a modified version, which the UFL's condition 2 names differently: keep the file as it is.
- Recorded in `ATTRIBUTION.md` ("Other third-party material") and `NOTICE`.
