#!/usr/bin/env python3
"""Diff two D8 snapshots (pin side vs head side) for scripts/solidcraft-sync.sh.

Usage: catalogue_diff.py --ledger <ledger.json> --base <dir> --head <dir> [--out-events <path>]

Reads <dir>/solidcraft-commands.json and <dir>/solidcraft-features.json on both sides. Prints
paste-ready markdown on stdout and a one-line JSON summary on stderr:
  {"ids_added": N, "ids_removed": N, "renamed": N, "params_changed": N, "wording_only": N,
   "variants_added": N, "variants_removed": N, "fields_changed": N, "types_changed": N, "events": N}
A rename is reported only when the ledger's `renames` map names it (upstream keeps no alias
table); otherwise a removed id plus an added id. A params-doc change is type-level when the set of
`name:` / `name?:` keys differs (the `?` counts: a param turning required or optional is type-level),
wording-only otherwise. A `name?:` is a key wherever it stands (prose never writes `word?:`); a `name:` is
a key when it starts a clause outside parentheses and square brackets (the doc's start, after `,` `;` `|`
or a sentence's `. `, or right after a `{`, optionally after "or "): a `{...}` is an object whose keys are keys
too (`{edge: [x,y,z], body?}`), while a plain `word:` inside `(...)` or mid-sentence is prose, not a key. Lists put ported
ids first, then in-scope ones, then out-of-scope ones on one line; each ported id with a changed params doc
gets a word diff, and a ported command whose ledger `source` names another file than the registry at head
is flagged. A wording-only change on a ported|reconciled unit is still an event: the prose
carries units, types and conventions the key set cannot show. A variant's fields compare by type, serde
default and attributes, and so do the same-file types reachable from it (`Extent`, `PlaneRef`, ...): a
changed convention inside a referenced type is a change of every variant that uses it. Events (type-level changes and feature
field or referenced-type changes on ported|reconciled units, removals of in-scope ids, and removals of
in-scope FeatureKind variants) are written as JSON to
--out-events for the triage to move into the ledger's pending[]; the script itself writes nothing
into the ledger.
"""
import argparse
import difflib
import json
import re
import sys

CLAUSE_KEY_RE = re.compile(r"\s*(?:or\s+)?([a-z][a-z0-9_]*\??):(?!:)")
OPTIONAL_KEY_RE = re.compile(r"\b([a-z][a-z0-9_]*\?):(?!:)")
TYPE_NAME_RE = re.compile(r"\b([A-Z]\w*)\b")


def load(d, name):
    with open(f"{d}/{name}", encoding="utf-8") as fh:
        return json.load(fh)


def keys(doc):
    """The params doc's keys: any `name?:`, and a `name:` that starts a clause outside `(...)` and `[...]`."""
    doc = doc or ""
    starts, stack = [0], []
    for i, ch in enumerate(doc):
        if ch in "([{":
            stack.append(ch)
            if ch == "{" and "(" not in stack[:-1] and "[" not in stack[:-1]:
                starts.append(i + 1)
        elif ch in ")]}":
            if stack:
                stack.pop()
        elif "(" in stack or "[" in stack:
            continue
        elif ch in ",;|" or (not stack and ch == "." and doc[i + 1:i + 2] == " "):
            starts.append(i + 1)
    clause_keys = {m.group(1) for s in starts for m in [CLAUSE_KEY_RE.match(doc, s)] if m}
    return clause_keys | set(OPTIONAL_KEY_RE.findall(doc))


def word_diff(a, b, context=6, limit=1500):
    """The changed words of b against a, `[-old-]{+new+}` with a few words of context; hunks joined by …."""
    ta, tb = (a or "").split(), (b or "").split()
    hunks = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, ta, tb, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        before = " ".join(ta[max(i1 - context, 0):i1])
        after = " ".join(ta[i2:i2 + context])
        old = f"[-{' '.join(ta[i1:i2])}-]" if i2 > i1 else ""
        new = f"{{+{' '.join(tb[j1:j2])}+}}" if j2 > j1 else ""
        hunks.append(" ".join(x for x in (before, old + new, after) if x))
    text = " … ".join(hunks)
    return text if len(text) <= limit else text[:limit] + " … (truncated)"


def field_sig(f):
    """What a consumer of a field depends on: its type, its serde default and its attributes."""
    return (f["type"], f.get("serdeDefault"), json.dumps(f.get("attrs", []), sort_keys=True))


def type_sig(t):
    """A canonical form of a same-file type (struct fields, enum variants with their fields, or alias target)."""
    if t is None:
        return None
    body = {"kind": t.get("kind"), "attrs": t.get("attrs", [])}
    if "fields" in t:
        body["fields"] = [[f["name"], *field_sig(f)] for f in t["fields"]]
    if "variants" in t:
        body["variants"] = [[v["name"], json.dumps(v.get("attrs", []), sort_keys=True), [[f["name"], *field_sig(f)] for f in v.get("fields", [])]] for v in t["variants"]]
    if "target" in t:
        body["target"] = t["target"]
    return json.dumps(body, sort_keys=True)


def reachable(variant, types):
    """Names of the same-file types a variant's fields reach, transitively."""
    seen, todo = set(), [f["type"] for f in variant.get("fields", [])]
    while todo:
        for name in TYPE_NAME_RE.findall(todo.pop()):
            if name in types and name not in seen:
                seen.add(name)
                t = types[name]
                todo.extend(f["type"] for f in t.get("fields", []))
                for v in t.get("variants", []):
                    todo.extend(f["type"] for f in v.get("fields", []))
                if "target" in t:
                    todo.append(t["target"])
    return seen


def in_scope(scope, cid):
    return (cid in scope["ids"] or any(cid.startswith(p) for p in scope["prefixes"])) and cid not in scope.get("exclude", [])


def classified(scope, cid):
    """True when a scope category decides the id: in (`ids`, `prefixes`) or out by design (`excludePrefixes`)."""
    return cid in scope["ids"] or any(cid.startswith(p) for p in scope["prefixes"] + scope.get("excludePrefixes", []))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledger", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", required=True)
    ap.add_argument("--out-events")
    a = ap.parse_args()
    ledger = json.load(open(a.ledger, encoding="utf-8"))
    scope = ledger["scope"]
    renames = ledger.get("renames", {})
    tracked = {(u["kind"], u["id"]): u for u in ledger.get("units", []) if u["status"] in ("ported", "reconciled")}

    bc = {c["id"]: c for c in load(a.base, "solidcraft-commands.json")["commands"]}
    hc = {c["id"]: c for c in load(a.head, "solidcraft-commands.json")["commands"]}
    bfeat, hfeat = load(a.base, "solidcraft-features.json"), load(a.head, "solidcraft-features.json")
    bf = {v["name"]: v for v in bfeat["variants"]}
    hf = {v["name"]: v for v in hfeat["variants"]}
    btypes, htypes = bfeat.get("types", {}), hfeat.get("types", {})

    removed = sorted(i for i in bc if i not in hc)
    added = sorted(i for i in hc if i not in bc)
    renamed = [(o, n) for o, n in renames.items() if o in removed and n in added]
    removed = [i for i in removed if i not in dict(renamed)]
    added = [i for i in added if i not in dict(renamed).values()]
    common = sorted(i for i in bc if i in hc)
    type_level, wording = [], []
    for i in common:
        if bc[i]["params"] != hc[i]["params"]:
            (type_level if keys(bc[i]["params"]) != keys(hc[i]["params"]) else wording).append(i)
    # A rename does not hide a params change: compare the old id's doc with the new id's.
    renamed_params = [(o, n) for o, n in renamed if keys(bc[o]["params"]) != keys(hc[n]["params"])]
    meta_changed = [i for i in common if (bc[i]["label"], bc[i]["tab"], bc[i]["panel"]) != (hc[i]["label"], hc[i]["tab"], hc[i]["panel"])]
    v_removed = sorted(v for v in bf if v not in hf)
    v_added = sorted(v for v in hf if v not in bf)
    fields_changed = []
    for v in sorted(v for v in bf if v in hf):
        ob = {f["name"]: field_sig(f) for f in bf[v]["fields"]}
        oh = {f["name"]: field_sig(f) for f in hf[v]["fields"]}
        if ob != oh or bf[v].get("attrs", []) != hf[v].get("attrs", []):
            fields_changed.append((v, sorted(set(oh) - set(ob)), sorted(set(ob) - set(oh)), sorted(k for k in ob if k in oh and ob[k] != oh[k])))
    changed_types = sorted(n for n in set(btypes) | set(htypes) if type_sig(btypes.get(n)) != type_sig(htypes.get(n)))
    # Which variants each changed type reaches into (on either side, so a removed type still counts).
    users = {}
    for v in sorted(set(bf) | set(hf)):
        for n in (reachable(bf[v], btypes) if v in bf else set()) | (reachable(hf[v], htypes) if v in hf else set()):
            if n in changed_types:
                users.setdefault(v, []).append(n)

    events = []
    for i in type_level:
        if ("command", i) in tracked:
            events.append({"unit": f"command:{i}", "what": f"params keys changed: +{sorted(keys(hc[i]['params']) - keys(bc[i]['params']))} -{sorted(keys(bc[i]['params']) - keys(hc[i]['params']))}"})
    for i in wording:
        if ("command", i) in tracked:
            events.append({"unit": f"command:{i}", "what": "params doc reworded with the same keys: re-read it for changed units, types or conventions"})
    for o, n in renamed:
        if (o, n) not in renamed_params and bc[o]["params"] != hc[n]["params"] and (("command", o) in tracked or ("command", n) in tracked):
            events.append({"unit": f"command:{o}", "what": f"renamed upstream to {n}; params doc reworded with the same keys: re-read it for changed units, types or conventions"})
    for o, n in renamed_params:
        if ("command", o) in tracked or ("command", n) in tracked:
            events.append({"unit": f"command:{o}", "what": f"renamed upstream to {n}; params keys changed: +{sorted(keys(hc[n]['params']) - keys(bc[o]['params']))} -{sorted(keys(bc[o]['params']) - keys(hc[n]['params']))}"})
    for i in removed:
        if in_scope(scope, i):
            events.append({"unit": f"command:{i}", "what": "id removed upstream (or renamed without a renames entry)"})
    for v, plus, minus, changed in fields_changed:
        if ("featureKind", v) in tracked:
            events.append({"unit": f"featureKind:{v}", "what": f"fields +{plus} -{minus} changed{changed}"})
    for v in v_removed:
        if v in scope.get("featureKinds", []):
            events.append({"unit": f"featureKind:{v}", "what": "variant removed upstream"})
    for v, names in sorted(users.items()):
        if ("featureKind", v) in tracked and v not in v_removed:
            events.append({"unit": f"featureKind:{v}", "what": f"referenced types changed: {sorted(set(names))}"})

    def tier(i):
        return 0 if ("command", i) in tracked else 1 if in_scope(scope, i) else 2

    def tiered(ids, render):
        """Ported, then in-scope ids, one per line; out-of-scope ids on one line."""
        lines = [render(i) for i in sorted(ids, key=lambda i: (tier(i), i)) if tier(i) < 2]
        rest = sorted(i for i in ids if tier(i) == 2)
        if rest:
            lines.append(f"- out of scope ({len(rest)}): " + ", ".join(f"`{i}`" for i in rest))
        return lines

    moved_source = []
    for (kind, i), u in sorted(tracked.items()):
        if kind != "command" or i not in hc or not u.get("source") or not hc[i].get("source"):
            continue
        if u["source"].split(":")[0] != hc[i]["source"].split(":")[0]:
            moved_source.append((i, u["source"], hc[i]["source"]))

    out = []
    out.append(f"### Catalogue diff\n")
    out.append(f"| What | Count |\n|---|---|\n| ids added | {len(added)} |\n| ids removed | {len(removed)} |\n| renamed (per `renames`) | {len(renamed)} |\n| params changed, type-level | {len(type_level)} |\n| params changed, wording only | {len(wording)} |\n| label/tab/panel changed | {len(meta_changed)} |\n| variants added | {len(v_added)} |\n| variants removed | {len(v_removed)} |\n| variants with field changes | {len(fields_changed)} |\n| referenced types changed | {len(changed_types)} |\n")
    if added:
        out.append("**Added ids:**\n")
        out += tiered(added, lambda i: f"- `{i}`" + (" **(ported)**" if tier(i) == 0 else " (in scope)"))
        out.append("")
        unclassified = sorted(i for i in added if not classified(scope, i))
        if unclassified:
            out.append("**Added ids that need a scope decision** (a namespace no scope category covers: add it to the ledger scope's `prefixes`, or to `excludePrefixes` with a reason; until then `check-port-docs.sh` fails with `E_UNCLASSIFIED`):\n")
            out += [f"- `{i}`" for i in unclassified]
            out.append("")
    if removed:
        out.append("**Removed ids:** " + ", ".join(f"`{i}`" + (" **(in scope)**" if in_scope(scope, i) else "") for i in removed) + "\n")
    if renamed:
        out.append("**Renamed:** " + ", ".join(f"`{o}` → `{n}`" + (" (params keys changed)" if (o, n) in renamed_params else "") for o, n in renamed) + "\n")
    if type_level:
        out.append("**Type-level params changes:**\n")
        def type_line(i):
            kb, kh = keys(bc[i]["params"]), keys(hc[i]["params"])
            tag = " **(ported)**" if tier(i) == 0 else " (in scope)"
            line = f"- `{i}`{tag}: +{sorted(kh - kb)} −{sorted(kb - kh)}"
            return line + (f"\n  - words: {word_diff(bc[i]['params'], hc[i]['params'])}" if tier(i) == 0 else "")
        out += tiered(type_level, type_line)
        out.append("")
    if wording:
        out.append("**Wording-only params changes:**\n")
        out += tiered(wording, lambda i: f"- `{i}`" + (f" **(ported)**\n  - words: {word_diff(bc[i]['params'], hc[i]['params'])}" if tier(i) == 0 else " (in scope)"))
        out.append("")
    for o, n in renamed:
        if (("command", o) in tracked or ("command", n) in tracked) and bc[o]["params"] != hc[n]["params"]:
            out.append(f"**Renamed ported id `{o}` → `{n}`, params words:** {word_diff(bc[o]['params'], hc[n]['params'])}\n")
    if moved_source:
        out.append("**Ledger source differs from the registry at head** (fix the row's `source`, or note why it points elsewhere):\n")
        out += [f"- `{i}`: ledger `{a}`, registry `{b}`" for i, a, b in moved_source]
        out.append("")
    if v_added:
        out.append("**Variants added:** " + ", ".join(f"`{v}`" for v in v_added) + "\n")
    if v_removed:
        out.append("**Variants removed:** " + ", ".join(f"`{v}`" for v in v_removed) + "\n")
    if fields_changed:
        out.append("**Variant field changes:**\n")
        for v, plus, minus, changed in fields_changed:
            tag = " **(ported)**" if ("featureKind", v) in tracked else ""
            out.append(f"- `{v}`{tag}: +{plus} −{minus} type-changed {changed}")
        out.append("")
    if changed_types:
        out.append("**Referenced type changes:**\n")
        for n in changed_types:
            used = [v for v, names in sorted(users.items()) if n in names]
            tags = ", ".join(f"`{v}`" + (" **(ported)**" if ("featureKind", v) in tracked else "") for v in used) or "no variant"
            out.append(f"- `{n}` (used by {tags})")
        out.append("")
    if events:
        out.append("**Compatibility events for `pending[]`** (a decision per event, §13.3):\n")
        for e in events:
            out.append(f"- `{e['unit']}`: {e['what']}")
        out.append("")
    sys.stdout.write("\n".join(out) + "\n")
    if a.out_events:
        with open(a.out_events, "w", encoding="utf-8") as fh:
            json.dump(events, fh, indent=1)
    sys.stderr.write(json.dumps({"ids_added": len(added), "ids_removed": len(removed), "renamed": len(renamed), "params_changed": len(type_level) + len(renamed_params), "wording_only": len(wording), "variants_added": len(v_added), "variants_removed": len(v_removed), "fields_changed": len(fields_changed), "types_changed": len(changed_types), "events": len(events)}) + "\n")


if __name__ == "__main__":
    main()
