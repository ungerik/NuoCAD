#!/usr/bin/env python3
"""Diff two D8 snapshots (pin side vs head side) for scripts/solidcraft-sync.sh.

Usage: catalogue_diff.py --ledger <ledger.json> --base <dir> --head <dir> [--out-events <path>]

Reads <dir>/solidcraft-commands.json and <dir>/solidcraft-features.json on both sides. Prints
paste-ready markdown on stdout and a one-line JSON summary on stderr:
  {"ids_added": N, "ids_removed": N, "renamed": N, "params_changed": N, "wording_only": N,
   "variants_added": N, "variants_removed": N, "fields_changed": N, "events": N}
A rename is reported only when the ledger's `renames` map names it (upstream keeps no alias
table); otherwise a removed id plus an added id. A params-doc change is type-level when the set of
`name:` / `name?:` keys differs, wording-only otherwise. Events (type-level changes and feature
field changes on ported|reconciled units, and removals of in-scope ids) are written as JSON to
--out-events for the triage to move into the ledger's pending[]; the script itself writes nothing
into the ledger.
"""
import argparse
import json
import re
import sys

KEY = re.compile(r"\b([a-z][a-z0-9_]*)\??:")


def load(d, name):
    with open(f"{d}/{name}", encoding="utf-8") as fh:
        return json.load(fh)


def keys(doc):
    return set(KEY.findall(doc or ""))


def in_scope(scope, cid):
    return (cid in scope["ids"] or any(cid.startswith(p) for p in scope["prefixes"])) and cid not in scope.get("exclude", [])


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
    bf = {v["name"]: v for v in load(a.base, "solidcraft-features.json")["variants"]}
    hf = {v["name"]: v for v in load(a.head, "solidcraft-features.json")["variants"]}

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
    meta_changed = [i for i in common if (bc[i]["label"], bc[i]["tab"], bc[i]["panel"]) != (hc[i]["label"], hc[i]["tab"], hc[i]["panel"])]
    v_removed = sorted(v for v in bf if v not in hf)
    v_added = sorted(v for v in hf if v not in bf)
    fields_changed = []
    for v in sorted(v for v in bf if v in hf):
        ob = {f["name"]: f["type"] for f in bf[v]["fields"]}
        oh = {f["name"]: f["type"] for f in hf[v]["fields"]}
        if ob != oh:
            fields_changed.append((v, sorted(set(oh) - set(ob)), sorted(set(ob) - set(oh)), sorted(k for k in ob if k in oh and ob[k] != oh[k])))

    events = []
    for i in type_level:
        if ("command", i) in tracked:
            events.append({"unit": f"command:{i}", "what": f"params keys changed: +{sorted(keys(hc[i]['params']) - keys(bc[i]['params']))} -{sorted(keys(bc[i]['params']) - keys(hc[i]['params']))}"})
    for i in removed:
        if in_scope(scope, i):
            events.append({"unit": f"command:{i}", "what": "id removed upstream (or renamed without a renames entry)"})
    for v, plus, minus, changed in fields_changed:
        if ("featureKind", v) in tracked:
            events.append({"unit": f"featureKind:{v}", "what": f"fields +{plus} -{minus} changed{changed}"})
    for v in v_removed:
        if v in scope.get("featureKinds", []):
            events.append({"unit": f"featureKind:{v}", "what": "variant removed upstream"})

    out = []
    out.append(f"### Catalogue diff\n")
    out.append(f"| What | Count |\n|---|---|\n| ids added | {len(added)} |\n| ids removed | {len(removed)} |\n| renamed (per `renames`) | {len(renamed)} |\n| params changed, type-level | {len(type_level)} |\n| params changed, wording only | {len(wording)} |\n| label/tab/panel changed | {len(meta_changed)} |\n| variants added | {len(v_added)} |\n| variants removed | {len(v_removed)} |\n| variants with field changes | {len(fields_changed)} |\n")
    if added:
        out.append("**Added ids:** " + ", ".join(f"`{i}`" + (" (in scope)" if in_scope(scope, i) else "") for i in added) + "\n")
    if removed:
        out.append("**Removed ids:** " + ", ".join(f"`{i}`" + (" **(in scope)**" if in_scope(scope, i) else "") for i in removed) + "\n")
    if renamed:
        out.append("**Renamed:** " + ", ".join(f"`{o}` → `{n}`" for o, n in renamed) + "\n")
    if type_level:
        out.append("**Type-level params changes:**\n")
        for i in type_level:
            kb, kh = keys(bc[i]["params"]), keys(hc[i]["params"])
            tag = " **(ported)**" if ("command", i) in tracked else (" (in scope)" if in_scope(scope, i) else "")
            out.append(f"- `{i}`{tag}: +{sorted(kh - kb)} −{sorted(kb - kh)}")
        out.append("")
    if wording:
        out.append("**Wording-only params changes:** " + ", ".join(f"`{i}`" for i in wording) + "\n")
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
    if events:
        out.append("**Compatibility events for `pending[]`** (a decision per event, §13.3):\n")
        for e in events:
            out.append(f"- `{e['unit']}`: {e['what']}")
        out.append("")
    sys.stdout.write("\n".join(out) + "\n")
    if a.out_events:
        with open(a.out_events, "w", encoding="utf-8") as fh:
            json.dump(events, fh, indent=1)
    sys.stderr.write(json.dumps({"ids_added": len(added), "ids_removed": len(removed), "renamed": len(renamed), "params_changed": len(type_level), "wording_only": len(wording), "variants_added": len(v_added), "variants_removed": len(v_removed), "fields_changed": len(fields_changed), "events": len(events)}) + "\n")


if __name__ == "__main__":
    main()
