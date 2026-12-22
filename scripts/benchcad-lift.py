#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""BenchCAD 1.0's edit records as test fixtures (docs/plans/2026-12-21-benchcad-corpus.md, step B0).

Reads BenchCAD's dataset at one pinned revision and writes the chosen records' files under
tests/fixtures/benchcad/. Needs the network once (fetch) and never runs in a test lane.
BenchCAD's Python is only ever read as text, never run.

  uv run scripts/benchcad-lift.py fetch                 downloads the edit records (114 MB) and the families'
                                                        standards into the cache
  uv run scripts/benchcad-lift.py list [--family F]     the records with their state, one line each
  uv run scripts/benchcad-lift.py show <record_id>      a record's instruction, code and what its edit changed
  uv run scripts/benchcad-lift.py lift <record_id>...   writes the records' folders (--out DIR: elsewhere; --all: every
                                                        record, only with --out outside the checkout)
  uv run scripts/benchcad-lift.py selection             writes selection.md again from the folders and the ledger
  uv run scripts/benchcad-lift.py gaps                  the plan's table of what NuoCAD still lacks (reads the parts'
                                                        code over the network, about 10 s)

The cache is $NUOCAD_BENCHCAD_CACHE, or ~/.cache/nuocad/benchcad/<revision>/.
Exit 0 ok · 1 refused · 2 usage.
"""

import argparse
import difflib
import hashlib
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

import duckdb

DATASET = "BenchCAD/BenchCAD"
REVISION = "5919f578ab09ec283603a082fab07c7639ab56eb"
EDITS = "edit-bench/data/edit_bench-00000-of-00001.parquet"
EDITS_SHA256 = "99a6c8756eabee2b818518c8003b87025d2868e2e681f4bc31488f146b5513c4"
PARTS = f"hf://datasets/{DATASET}@{REVISION}/code_gen/data/*.parquet"

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests/fixtures/benchcad"
SELECTION = FIXTURES / "selection.md"
CORE = ROOT / "tests/sessions"
OPTIONAL = ROOT / "tests/bench/sessions"
LEDGER = ROOT / "docs/solidcraft-port-ledger.json"
CACHE = Path(os.environ.get("NUOCAD_BENCHCAD_CACHE") or Path.home() / ".cache/nuocad/benchcad" / REVISION)

# A record's two STEP files together stay under this (the plan's "Choosing records").
MAX_STEP_BYTES = 200_000
# A screw thread's walls take more room in a STEP file (owner, 2026-12-22: larger files are accepted for threads).
THREAD_FAMILIES = {"bolt", "pan_head_screw", "worm_screw"}
MAX_THREAD_STEP_BYTES = 500_000


def max_step_bytes(r: dict) -> int:
    threaded = r["family"] in THREAD_FAMILIES and "makeHelix" in calls(r["orig_code"])
    return MAX_THREAD_STEP_BYTES if threaded else MAX_STEP_BYTES


# What NuoCAD needs before it can build a part whose CadQuery calls these methods. The first list is the ledger units
# that close the gap: a record waits while any of them is not_started, so a port moves its records by itself. A gap
# that is a missing parameter of a ported command names no unit and stays until its line goes. "a+b": both are called.
GAPS = [
    ("solid.chamfer", ["solid.chamfer"], ["chamfer"]),
    ("solid.move", ["solid.move"], ["rotate", "translate"]),
    ("solid.coil, solid.thread (a helix)", ["solid.coil", "solid.thread"], ["makeHelix"]),
    ("a sketch's profile as solid.coil's section", [], ["makeHelix+polyline"]),
    ("solid.shell", ["solid.shell"], ["shell"]),
    ("twist on solid.sweep", [], ["twistExtrude"]),
    ("solid.mirror", ["solid.mirror"], ["mirror"]),
]
# Used by BenchCAD and still to build, but nothing waits for them: the plan's table lists them.
NOT_BLOCKING = [
    ("construct.plane.offset, .at_angle", ["transformed"]),
    ("solid.box, .cylinder, .sphere, .torus", ["box", "cylinder", "sphere", "makeTorus"]),
]


def refuse(what: str) -> None:
    sys.exit(f"benchcad-lift: {what}")


def calls(code: str) -> set[str]:
    """The method names a CadQuery program calls (`.name(`)."""
    return set(re.findall(r"\.(\w+)\(", code))


def needs(used: set[str], methods: list[str]) -> bool:
    return any(set(m.split("+")) <= used for m in methods)


def open_gaps() -> list[tuple[str, list[str]]]:
    """The gaps no port has closed: a gap's units are read from the port ledger."""
    ledger = json.loads(LEDGER.read_text())
    status = {u["id"]: u["status"] for u in ledger["units"]}
    unknown = [u for _, units, _ in GAPS for u in units if u not in status]
    if unknown:
        refuse(f"GAPS names units the ledger does not have: {', '.join(unknown)}")
    return [(name, methods) for name, units, methods in GAPS if not units or any(status[u] == "not_started" for u in units)]


def is_pinned(file: Path) -> bool:
    with file.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == EDITS_SHA256


def fetch() -> Path:
    file = CACHE / "edit_bench.parquet"
    if not file.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        # A file of this run's own, checked before it takes the cache's name: another run may be reading that one.
        part = file.with_suffix(f".{os.getpid()}.part")
        print(f"downloading {EDITS} at {REVISION[:8]} (114 MB) to {file}", file=sys.stderr)
        try:
            urllib.request.urlretrieve(f"https://huggingface.co/datasets/{DATASET}/resolve/{REVISION}/{EDITS}", part)
            if not is_pinned(part):
                refuse(f"the download of {EDITS} is not the pinned file (its sha256 is another)")
            part.replace(file)
        finally:
            part.unlink(missing_ok=True)
    elif not is_pinned(file):
        refuse(f"{file} is not the pinned file (its sha256 is another); delete it and fetch again")
    return file


FIELDS = ["record_id", "family", "category", "edit_type", "instruction", "iou", "orig_code", "gt_code", "step_bytes"]


def records() -> list[dict]:
    """Every edit record without its STEP files, by family, then in BenchCAD's order."""
    rows = duckdb.sql(
        "select record_id, family, category, edit_type, instruction, iou, orig_code, gt_code, "
        f"octet_length(orig_step) + octet_length(gt_step) from '{fetch()}' order by family, pos_id"
    ).fetchall()
    found = [dict(zip(FIELDS, r)) for r in rows]
    for r in found:
        # The id becomes a folder and file name.
        if not re.fullmatch(r"[A-Za-z0-9_]+", r["record_id"]):
            refuse(f"the record id {r['record_id']!r} is no plain name")
    return found


def state(r: dict, gaps: list[tuple[str, list[str]]], note: str = "") -> str:
    rid = r["record_id"]
    if (FIXTURES / rid / "case.json").exists():
        calls_file = f"benchcad-{rid}.calls.json"
        return "kept (core)" if (CORE / calls_file).exists() else "kept (optional)" if (OPTIONAL / calls_file).exists() else "lifted, no calls file"
    if note.startswith("Dropped:"):
        return "dropped"
    used = calls(r["orig_code"]) | calls(r["gt_code"])
    waits = [name for name, methods in gaps if needs(used, methods)]
    if waits:
        return "waiting for " + "; ".join(waits)
    if r["step_bytes"] > max_step_bytes(r):
        return f"too large ({r['step_bytes'] // 1000} kB)"
    return "candidate"


def cmd_list(family: str | None) -> None:
    gaps, by_hand = open_gaps(), notes()
    for r in records():
        if family is None or r["family"] == family:
            print(f"{r['record_id']}\t{r['category']} {r['edit_type']}\t{r['step_bytes'] // 1000} kB\t{state(r, gaps, by_hand.get(r['record_id'], ''))}\t{r['instruction']}")


def cmd_show(rid: str) -> None:
    r = next((r for r in records() if r["record_id"] == rid), None)
    if r is None:
        refuse(f"no record {rid}")
    print(f"{rid} ({r['family']}, {r['category']} {r['edit_type']}, iou {r['iou']}, {r['step_bytes'] // 1000} kB): {state(r, open_gaps(), notes().get(rid, ''))}")
    print(r["instruction"], "\n")
    print(r["orig_code"], "\n")
    print("\n".join(difflib.unified_diff(r["orig_code"].splitlines(), r["gt_code"].splitlines(), "orig", "gt", lineterm="", n=0)))


def standards() -> dict[str, str]:
    """Each family's standard, which only the parts (code_gen) name; cached beside the edit records."""
    file = CACHE / "standards.json"
    if not file.exists():
        rows = duckdb.sql(f"select family, string_agg(distinct standard, ', ' order by standard) from read_parquet('{PARTS}') group by family").fetchall()
        file.write_text(json.dumps({f: s for f, s in rows}, indent=1, sort_keys=True))
    return json.loads(file.read_text())


def cmd_lift(ids: list[str], every: bool, out: Path) -> None:
    if every and ROOT in [out.resolve(), *out.resolve().parents]:
        refuse("--all needs --out outside the checkout: only chosen records are committed")
    known = {r["record_id"]: r for r in records()}
    unknown = [i for i in ids if i not in known]
    if unknown:
        refuse(f"no record {', '.join(unknown)}")
    standard = standards()
    steps = duckdb.execute(f"select record_id, orig_step, gt_step from '{fetch()}' where list_contains($1, record_id)", [list(known) if every else ids])
    while row := steps.fetchone():
        rid, orig, gt = row
        r = known[rid]
        folder = out / rid
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "orig.step").write_bytes(orig)
        (folder / "gt.step").write_bytes(gt)
        (folder / "orig.py").write_bytes(r["orig_code"].encode())
        (folder / "gt.py").write_bytes(r["gt_code"].encode())
        # What a person added to the case (edit_from, expected rows, tolerances) is kept when a record is lifted again.
        file = folder / "case.json"
        case = json.loads(file.read_text()) if file.exists() else {}
        case |= {
            "record_id": rid,
            "family": r["family"],
            "standard": standard.get(r["family"]) or None,
            "category": r["category"],
            "edit_type": r["edit_type"],
            "instruction": r["instruction"],
            "iou": r["iou"],
        }
        file.write_text(json.dumps(case, indent=2, ensure_ascii=False) + "\n")
        if not every:
            print(f"wrote {folder}")


def notes() -> dict[str, str]:
    """The notes people wrote in selection.md, by record: the only part of the file that is not generated. Two rows of one
    record with different notes (both sides of a merge conflict) are refused, or writing the file would drop one."""
    if not SELECTION.exists():
        return {}
    found: dict[str, str] = {}
    for line in SELECTION.read_text().splitlines():
        m = re.fullmatch(r"\s*\|\s*`(\w+)`\s*\|[^|]*\|[^|]*\|(.*)\|\s*", line)
        if not m:
            # Every line of the table but its head; and a record that lost the pipe before it.
            if re.match(r"\s*(\|(?!\s*(Record\s*\||-))|`\w+`\s*\|)", line):
                refuse(f"selection.md has a row that is no `| record | edit | state | note |`: {line}")
            continue
        note = m[2].strip()
        if note and found.setdefault(m[1], note) != note:
            refuse(f"selection.md has two notes on {m[1]}: put them in one row")
    return found


def cmd_selection() -> None:
    kept_notes, gaps, found = notes(), open_gaps(), records()
    states = {r["record_id"]: state(r, gaps, kept_notes.get(r["record_id"], "")) for r in found}
    count: dict[str, int] = {}
    for s in states.values():
        kind = "waiting for a command" if s.startswith("waiting") else "too large" if s.startswith("too large") else s
        count[kind] = count.get(kind, 0) + 1
    lines = [
        "# BenchCAD's edit records: which are test cases",
        "",
        f"Written by `uv run scripts/benchcad-lift.py selection` from BenchCAD 1.0's {len(found)} edit records (dataset revision",
        f"`{REVISION[:8]}`), the folders here and the port ledger. Only the **Note** column is written by hand; the script keeps",
        "it. After a merge conflict in this file, keep both sides' notes and run the script again.",
        "",
        "- **kept (core)** runs with every `scripts/test.sh`; **kept (optional)** only with `scripts/test.sh --bench`.",
        "- **candidate**: its CadQuery calls no method NuoCAD lacks, and its STEP files fit. That is read from the method names",
        "  alone: read its code before choosing it.",
        "- **dropped**: looked at and not taken; the note starts with `Dropped:` and says why.",
        "- **waiting for** a command the ledger has as `not_started` (the script's `GAPS`).",
        f"- **too large**: its two STEP files are over {MAX_STEP_BYTES // 1000} kB together ({MAX_THREAD_STEP_BYTES // 1000} kB for a part with a screw thread).",
        "",
        "Counts: " + ", ".join(f"{n} {k}" for k, n in sorted(count.items(), key=lambda x: -x[1])) + ".",
    ]
    family = None
    for r in found:
        if r["family"] != family:
            family = r["family"]
            lines += ["", f"## {family}", "", "| Record | Edit | State | Note |", "|---|---|---|---|"]
        lines.append(f"| `{r['record_id']}` | {r['category']} {r['edit_type']} | {states[r['record_id']]} | {kept_notes.pop(r['record_id'], '')} |")
    if kept_notes:
        refuse(f"selection.md has notes on records BenchCAD does not have: {', '.join(kept_notes)}")
    SELECTION.write_text("\n".join(lines) + "\n")
    print(f"wrote {SELECTION}: " + ", ".join(f"{n} {k}" for k, n in count.items()))


def cmd_gaps() -> None:
    parts = duckdb.sql(f"select family, code from read_parquet('{PARTS}')").fetchall()
    part_calls = [(f, calls(code)) for f, code in parts]
    edits = [(r, calls(r["orig_code"]) | calls(r["gt_code"])) for r in records()]
    size: dict[str, int] = {}
    for f, _ in part_calls:
        size[f] = size.get(f, 0) + 1
    print("| Missing | CadQuery | Parts | Families (every part / some) | Edit records |\n|---|---|---|---|---|")
    gaps = open_gaps()
    for name, methods in [*gaps, *NOT_BLOCKING]:
        using: dict[str, int] = {}
        for f, used in part_calls:
            if needs(used, methods):
                using[f] = using.get(f, 0) + 1
        whole = sum(1 for f, n in using.items() if n == size[f])
        hit = sum(1 for _, used in edits if needs(used, methods))
        print(f"| {name} | {', '.join(methods)} | {sum(using.values()):,} | {len(using)} ({whole} / {len(using) - whole}) | {hit} |")
    missing = [m for _, methods in gaps for m in methods]
    free = sum(1 for _, used in part_calls if not needs(used, missing))
    free_edits = sum(1 for _, used in edits if not needs(used, missing))
    print(f"\nNothing missing: {free:,} of {len(parts):,} parts, {free_edits} of {len(edits)} edit records.")


def main() -> None:
    p = argparse.ArgumentParser(description="BenchCAD 1.0's edit records as test fixtures")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("fetch")
    sub.add_parser("list").add_argument("--family")
    sub.add_parser("show").add_argument("record_id")
    lift = sub.add_parser("lift")
    lift.add_argument("record_id", nargs="*")
    lift.add_argument("--all", action="store_true")
    lift.add_argument("--out", type=Path, default=FIXTURES)
    sub.add_parser("selection")
    sub.add_parser("gaps")
    a = p.parse_args()
    if a.cmd == "fetch":
        print(fetch())
        standards()
    elif a.cmd == "list":
        cmd_list(a.family)
    elif a.cmd == "show":
        cmd_show(a.record_id)
    elif a.cmd == "lift":
        if bool(a.record_id) == a.all:
            p.error("lift takes record ids, or --all")
        cmd_lift(a.record_id, a.all, a.out)
    elif a.cmd == "selection":
        cmd_selection()
    elif a.cmd == "gaps":
        cmd_gaps()


if __name__ == "__main__":
    main()
