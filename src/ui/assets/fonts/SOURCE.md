# Vendored fonts

The faces solidcraft's UI renders with at `54dafd856a4ca349dfce7ece7446447405a3a761` (`crates/look/src/fonts.rs`:
IBM Plex Sans at weights 400, 500, 600 and 700 from one variable face, and Plex Mono), copied unmodified from
solidcraft's `crates/look/fonts` at that commit. Upstream took them from https://github.com/IBM/plex via google/fonts
(its `ATTRIBUTION.md` rows for `crates/look/fonts`).

- `ibm-plex-sans/IBMPlexSans-Variable.ttf`: IBM Plex Sans, variable in width and weight
  (SHA-256 `3b031aa4216174205bd8471f88a49b91f093169e9e87bd5262242bc5967fe2e3`).
- `ibm-plex-mono/IBMPlexMono-Regular.ttf`: IBM Plex Mono Regular
  (SHA-256 `6a3412f058c7d8dfd9170c41e85ade48e5156ecb89356110ca57a0a27734af46`).
- Copyright 2017 IBM Corp. with Reserved Font Name "Plex", licensed under the SIL Open Font License 1.1 (`OFL.txt`
  beside each font, as upstream ships it). Keep the files as they are: a subset or a converted copy is a Modified
  Version, which must not use the Reserved Font Name (OFL condition 3).
- Recorded in `ATTRIBUTION.md` ("Other third-party material") and `NOTICE`.

They replace Ubuntu Light (egui's default face, which upstream rendered with until `crates/look` bundled Plex in
`312454f899`, 2026-11-10), with stage 1 of `docs/plans/2026-12-07-shell-redesign.md`.
