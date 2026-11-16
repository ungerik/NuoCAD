#!/usr/bin/env python3
"""The git-only sections of scripts/solidcraft-sync.sh's report: everything that needs no upstream build.

Usage: sync_git_sections.py --repo <path> --ledger <ledger.json> --since <sha> --head <sha> [--ui-out <file>]

Prints paste-ready markdown on stdout, in report order: the header, commits per watched area, build inputs
(toolchain, build scripts, external crates: what the extractor's cargo fetch and build will run), the design
file format, oracle cases, UI commits since the ledger's `ui.baseline`, and each ported|reconciled unit's
source file against the unit's own lastReconciled, grouped by file. Prints a one-line JSON summary on stderr:
  {"window": N, "ui": N, "checked": N, "changed": N, "skipped": N}
`ui` counts the UI commits since `ui.baseline` (-1 when the baseline is not in the checkout or not an ancestor
of head, 0 without a `ui` block); `checked` and `changed` count units; a unit whose source path is missing at head, or whose lastReconciled
head does not descend from, counts as changed. --ui-out receives every UI commit (`%h %ad %s`), oldest
first. Reads the repo only; never fetches.
"""
import argparse
import json
import re
import subprocess
import sys

FORMAT_DIR = "crates/doc/src/format"
ORACLE_DIR = "tests/oracle"
MAX_COMMITS_PER_FILE = 60
MAX_UI_SUBJECTS = 25
MAX_LIST = 40


class Git:
    def __init__(self, repo):
        # Renames are irrelevant to counting touched files and make big windows warn about rename limits.
        self.base = ["git", "-C", repo, "-c", "diff.renames=false"]

    def run(self, *args, ok_codes=(0,)):
        p = subprocess.run(self.base + list(args), capture_output=True, text=True)
        if p.returncode not in ok_codes:
            raise RuntimeError(f"git {' '.join(args)} failed: {p.stderr.strip()}")
        return p.stdout

    def lines(self, *args):
        return [l for l in self.run(*args).splitlines() if l]

    def show(self, rev, path):
        p = subprocess.run(self.base + ["show", f"{rev}:{path}"], capture_output=True, text=True)
        return p.stdout if p.returncode == 0 else None

    def has_commit(self, rev):
        return subprocess.run(self.base + ["rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}"], capture_output=True).returncode == 0

    def is_ancestor(self, a, b):
        return subprocess.run(self.base + ["merge-base", "--is-ancestor", a, b], capture_output=True).returncode == 0

    def exists(self, rev, path):
        return subprocess.run(self.base + ["cat-file", "-e", f"{rev}:{path}"], capture_output=True).returncode == 0

    def count(self, rng, *paths):
        return int(self.run("rev-list", "--count", rng, "--", *paths).strip() or 0)


def short(sha):
    return sha[:12]


def header(g, ledger, since, head):
    pin = ledger["pin"]
    window = g.count(f"{since}..{head}")
    return window, [f"## solidcraft sync {short(since)} → {short(head)}\n", f"Pin `{short(pin)}` ({ledger.get('pinDate') or '?'}). Window: {window} commits.\n"]


def areas(g, ledger, since, head):
    out = ["### Commits per watched area\n", "| Area | Commits | Files touched |", "|---|---|---|"]
    for area in ledger.get("watch", []):
        n = g.count(f"{since}..{head}", area)
        f = len(g.lines("diff", "--name-only", since, head, "--", area))
        out.append(f"| `{area}` | {n} | {f} |")
    return out + [""]


def cargo_packages(text):
    """External (name, version, source) triples of a Cargo.lock; workspace members have no source."""
    pkgs = set()
    for block in (text or "").split("[[package]]")[1:]:
        name = re.search(r'^name = "([^"]+)"', block, re.M)
        ver = re.search(r'^version = "([^"]+)"', block, re.M)
        src = re.search(r'^source = "([^"]+)"', block, re.M)
        if name and ver and src:
            pkgs.add((name.group(1), ver.group(1), src.group(1)))
    return pkgs


def rust_version(text):
    m = re.search(r'^rust-version\s*=\s*"([^"]+)"', text or "", re.M)
    return m.group(1) if m else None


CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"


def source_label(src):
    """crates.io as `registry`; any other source in full (a git URL with its revision is what the build fetches)."""
    return "registry" if src == CRATES_IO else src


def build_inputs(g, since, head):
    out = ["### Build inputs\n", "What the head-side extraction runs with your rights (`cargo fetch --locked`, `cargo build`): read it before the build.\n"]
    rv_a, rv_b = rust_version(g.show(since, "Cargo.toml")), rust_version(g.show(head, "Cargo.toml"))
    out.append(f"- `rust-version`: {rv_a or 'none'}" + (f" → **{rv_b or 'none'}**" if rv_a != rv_b else " (unchanged)"))
    tool = g.lines("diff", "--name-status", since, head, "--", "rust-toolchain", "rust-toolchain.toml")
    out.append("- toolchain file: " + (", ".join(f"`{l}`" for l in tool) if tool else "unchanged"))
    builds = g.lines("diff", "--name-status", since, head, "--", ":(glob)**/build.rs", "build.rs")
    out.append("- `build.rs` files: " + (", ".join("`" + l.replace("\t", " ") + "`" for l in builds) if builds else "unchanged"))
    a, b = cargo_packages(g.show(since, "Cargo.lock")), cargo_packages(g.show(head, "Cargo.lock"))
    added, removed = b - a, a - b
    names_a = {n for n, _, _ in a}
    names_b = {n for n, _, _ in b}

    def pkgs(ps):
        # Every (version, source) of a crate: a second version beside the old one, or the same version from
        # another source (crates.io → a git fork), is a change the build runs.
        return ", ".join(f"{v} ({source_label(src)})" for _, v, src in sorted(ps))

    new, gone, changed = [], [], []
    for n in sorted({n for n, _, _ in added | removed}):
        plus, minus = {p for p in added if p[0] == n}, {p for p in removed if p[0] == n}
        if n not in names_a:
            new.append(f"  - new `{n}` {pkgs(plus)}")
        elif n not in names_b:
            gone.append(f"  - gone `{n}` {pkgs(minus)}")
        else:
            if not minus:
                changed.append(f"  - `{n}` adds {pkgs(plus)} beside its other versions")
            elif not plus:
                changed.append(f"  - `{n}` drops {pkgs(minus)}, other versions stay")
            else:
                changed.append(f"  - `{n}` {pkgs(minus)} → {pkgs(plus)}")
    if not (added or removed):
        out.append("- external crates in `Cargo.lock`: unchanged")
    else:
        out.append(f"- external crates in `Cargo.lock`: {len(new)} new, {len(gone)} gone, {len(changed)} with another version or source")
        lines = new + gone + changed
        out += lines[:MAX_LIST]
        if len(lines) > MAX_LIST:
            out.append(f"  - … {len(lines) - MAX_LIST} more: `git -C <repo> diff {short(since)} {short(head)} -- Cargo.lock`")
    return out + [""]


def design_format(g, rev):
    """(format, pending change files) at rev: the last `v<N>/` folder, plus one while `pending/` holds changes."""
    names = [l.rsplit("/", 1)[-1] for l in g.lines("ls-tree", "--name-only", rev, f"{FORMAT_DIR}/")]
    vs = [int(m.group(1)) for n in names for m in [re.fullmatch(r"v(\d+)", n)] if m]
    if not vs:
        return None, 0
    pending = [l for l in g.lines("ls-tree", "--name-only", rev, f"{FORMAT_DIR}/pending/") if not l.endswith("README.md")]
    return max(vs) + (1 if pending else 0), len(pending)


def file_format(g, since, head):
    fa, pa = design_format(g, since)
    fb, pb = design_format(g, head)
    if fa is None and fb is None:
        return []
    out = ["### Design file format\n"]
    na, nb = ("none" if f is None else f for f in (fa, fb))
    moved = f"**{na} → {nb}**" if fa != fb else f"{nb} (unchanged)"
    out.append(f"`FORMAT` {moved}, from the `{FORMAT_DIR}/v<N>/` and `pending/` folders ({pa} → {pb} pending change files). Only a change that alters what a feature means matters (guide §13.3 step 6).\n")
    changes = g.lines("diff", "--name-status", since, head, "--", FORMAT_DIR)
    if changes:
        out += [f"- `{l.split(chr(9))[0]}` `{l.split(chr(9))[-1]}`" for l in changes[:MAX_LIST]]
        if len(changes) > MAX_LIST:
            out.append(f"- … {len(changes) - MAX_LIST} more")
    return out + [""]


def recipe_ops(text):
    try:
        recipe = json.loads(text or "")
    except ValueError:
        return []
    ops = []
    for f in recipe.get("features", []) if isinstance(recipe, dict) else []:
        op = f.get("op") if isinstance(f, dict) else None
        if op and op not in ops:
            ops.append(op)
    return ops


def oracle_cases(g, ledger, since, head):
    changes = g.lines("diff", "--name-status", since, head, "--", ORACLE_DIR)
    if not changes:
        return []
    cases = {}
    for l in changes:
        status, path = l.split("\t")[0], l.split("\t")[-1]
        parts = path.split("/")
        if len(parts) < 4:
            continue
        cases.setdefault(parts[2], set()).add(status[0])
    used = {u["id"].split("/")[-1] for u in ledger.get("units", []) if u["kind"] == "fixture" and u["status"] in ("ported", "reconciled")}
    out = ["### Oracle cases\n", "A new case using in-scope commands is a fixture candidate (guide §13.3 step 4); a changed case NuoCAD uses needs its fixture re-read.\n",
           "| Case | Change | Recipe ops | NuoCAD fixture |", "|---|---|---|---|"]
    for case in sorted(cases):
        st = cases[case]
        change = "added" if st == {"A"} else "removed" if st == {"D"} else "modified"
        rev = since if change == "removed" else head
        ops = recipe_ops(g.show(rev, f"{ORACLE_DIR}/{case}/recipe.json"))
        out.append(f"| `{case}` | {change} | {', '.join(ops) or '–'} | {'**yes**' if case in used else 'no'} |")
    return out + [""]


def ui_commits(g, ledger, head, ui_out):
    """The section's lines and its UI commit count (-1: the baseline is missing or not an ancestor of head)."""
    ui = ledger.get("ui")
    if not ui:
        return [], 0
    base, paths = ui["baseline"], ui["paths"]
    out = ["### UI commits since the last UI triage\n"]
    if not g.has_commit(base):
        return out + [f"_`ui.baseline` `{short(base)}` is not in the checkout: fetch it._", ""], -1
    if not g.is_ancestor(base, head):
        return out + [f"**`ui.baseline` `{short(base)}` is not an ancestor of `{short(head)}`**: `{short(base)}..{short(head)}` would miss the commits on the baseline's side. "
                      f"Compare by hand (`git -C <repo> diff {short(base)} {short(head)} -- {' '.join(paths)}`), then set a baseline on head's history.", ""], -1
    log = g.lines("log", "--reverse", "--format=%h %ad %s", "--date=short", f"{base}..{head}", "--", *paths)
    files = len(g.lines("diff", "--name-only", base, head, "--", *paths))
    if ui_out:
        with open(ui_out, "w", encoding="utf-8") as fh:
            fh.write("\n".join(log) + ("\n" if log else ""))
    out.append(f"{len(log)} commits touch {files} files under " + ", ".join(f"`{p}`" for p in paths) + f" since `ui.baseline` `{short(base)}`."
               + (f" Every subject: `{ui_out}`." if ui_out else " Pass `--keep <dir>` for the full list.")
               + " Triage them with the skill's UI step, then move `ui.baseline` (`bun scripts/ledger.ts set-ui-baseline <sha>`).\n")
    if log:
        out += [f"- {l}" for l in log[-MAX_UI_SUBJECTS:]]
        if len(log) > MAX_UI_SUBJECTS:
            out.insert(len(out) - MAX_UI_SUBJECTS, f"- … {len(log) - MAX_UI_SUBJECTS} older commits not shown here")
    return out + [""], len(log)


def units(g, ledger, pin, head):
    groups, notes = {}, []
    checked = changed = skipped = 0
    # Units share source files (23 on sketch.rs at 22aa00d0): ask git once per (path, baseline).
    has_commit, verdicts = {}, {}

    def verdict(path, frm):
        """("missing" | "diverged" | "log", commit lines since frm) for one source file and baseline."""
        if (path, frm) not in verdicts:
            if not g.exists(head, path):
                verdicts[(path, frm)] = ("missing", [])
            elif not g.is_ancestor(frm, head):
                verdicts[(path, frm)] = ("diverged", [])
            else:
                verdicts[(path, frm)] = ("log", g.lines("log", "--format=    - %h %ad %s", "--date=short", f"{frm}..{head}", "--", path))
        return verdicts[(path, frm)]

    for u in ledger.get("units", []):
        if u["status"] not in ("ported", "reconciled"):
            continue
        unit = f"{u['kind']}:{u['id']}"
        source, base = u.get("source") or "", u.get("lastReconciled") or ""
        if not source:
            notes.append(f"- `{unit}`: skipped (source unknown)")
            skipped += 1
            continue
        path = source.split(":")[0]
        frm = base or pin
        if frm not in has_commit:
            has_commit[frm] = g.has_commit(frm)
        if not has_commit[frm]:
            notes.append(f"- `{unit}`: skipped (lastReconciled {short(frm)} not in the checkout)")
            skipped += 1
            continue
        checked += 1
        # A path that is not there (a typo, or deleted upstream) or a baseline head does not descend from
        # would count zero commits and read as unchanged: report both instead.
        state, log = verdict(path, frm)
        if state == "missing":
            notes.append(f"- `{unit}`: **source `{path}` does not exist at `{short(head)}`**: fix the ledger row or find where it moved")
            changed += 1
            continue
        if state == "diverged":
            notes.append(f"- `{unit}`: **lastReconciled `{short(frm)}` is not an ancestor of `{short(head)}`**: compare by hand (git diff {short(frm)} {short(head)} -- {path})")
            changed += 1
            continue
        if log:
            groups.setdefault((path, frm), []).append(unit)
            changed += 1
    out = ["### Ported units against their own baseline\n"]
    if groups:
        out.append("One entry per source file and baseline; read each file's commits once for all the units under it.\n")
    for (path, frm), us in sorted(groups.items()):
        log = verdicts[(path, frm)][1]
        out.append(f"- `{path}` since `{short(frm)}`: **{len(log)} commits**; units " + ", ".join(f"`{x}`" for x in us))
        out += log[:MAX_COMMITS_PER_FILE]
        if len(log) > MAX_COMMITS_PER_FILE:
            out.append(f"    - … {len(log) - MAX_COMMITS_PER_FILE} more: `git -C <repo> log --oneline {short(frm)}..{short(head)} -- {path}`")
    out += notes
    if not groups and not notes:
        out.append("_no ported unit has upstream changes since its lastReconciled commit_")
    return out + [""], {"checked": checked, "changed": changed, "skipped": skipped}


def main():
    ap = argparse.ArgumentParser(usage="sync_git_sections.py --repo <path> --ledger <ledger.json> --since <sha> --head <sha> [--ui-out <file>]")
    ap.add_argument("--repo", required=True)
    ap.add_argument("--ledger", required=True)
    ap.add_argument("--since", required=True)
    ap.add_argument("--head", required=True)
    ap.add_argument("--ui-out")
    a = ap.parse_args()
    ledger = json.load(open(a.ledger, encoding="utf-8"))
    g = Git(a.repo)
    window, out = header(g, ledger, a.since, a.head)
    out += areas(g, ledger, a.since, a.head)
    out += build_inputs(g, a.since, a.head)
    out += file_format(g, a.since, a.head)
    out += oracle_cases(g, ledger, a.since, a.head)
    ui_lines, ui_count = ui_commits(g, ledger, a.head, a.ui_out)
    out += ui_lines
    unit_lines, counts = units(g, ledger, ledger["pin"], a.head)
    out += unit_lines
    sys.stdout.write("\n".join(out) + "\n")
    sys.stderr.write(json.dumps({"window": window, "ui": ui_count, **counts}) + "\n")


if __name__ == "__main__":
    main()
