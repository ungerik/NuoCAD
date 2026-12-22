# BenchCAD's files in this folder

The folders here hold records of the **edit-bench** part of the BenchCAD 1.0 dataset:

> BenchCAD: A Comprehensive, Industry-Standard Benchmark for Programmatic CAD. BenchCAD Authors, 2026
> (`benchcad2026`). <https://arxiv.org/abs/2605.10865>

- **Source:** <https://huggingface.co/datasets/BenchCAD/BenchCAD>, revision
  `5919f578ab09ec283603a082fab07c7639ab56eb`, file `edit-bench/data/edit_bench-00000-of-00001.parquet`.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0),
  <https://creativecommons.org/licenses/by/4.0/>. BenchCAD's authors do not endorse NuoCAD or its use of the data.
- **Unchanged:** `orig.step`, `gt.step`, `orig.py` and `gt.py` in each folder are the record's `orig_step`, `gt_step`,
  `orig_code` and `gt_code`, byte for byte. The Python is kept to be read; nothing here runs it.
- **Changed:** `case.json` holds the record's other fields (`record_id`, `family`, `category`, `edit_type`,
  `instruction`, `iou`) and the family's `standard` from the dataset's parts, with fields NuoCAD adds: `edit_from`,
  `asks`, `left_asking`, `lost_faces`, `pieces` and `loosened`. `selection.md` lists every record's id, category and edit type
  beside NuoCAD's own notes.
- **NuoCAD's own:** the recordings `benchcad-*` in `tests/sessions/` and `tests/bench/sessions/` are NuoCAD's
  constructions of the same parts.

NuoCAD's licence (`LICENSE`, BSL 1.1) does not cover BenchCAD's files or the fields taken from them: CC BY 4.0 does.

Only BenchCAD 1.0 may be added here. BenchCAD 2.x's data is for evaluation only and must not be redistributed.
