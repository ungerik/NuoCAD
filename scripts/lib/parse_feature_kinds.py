#!/usr/bin/env python3
"""Extract a Rust enum (default: FeatureKind) and the closure of types it references from one file.

Usage: parse_feature_kinds.py --file <document.rs> [--enum FeatureKind] [--out <path>|-]

Output (JSON): {"enum", "file", "attrs", "variants": [...], "types": {...}, "externalTypes": [...]}.
Each variant: {"name", "doc", "attrs", "kind": "struct|tuple|unit", "fields": [{"name", "type", "doc",
"attrs", "serdeDefault"}]}. Each type in "types": {"kind": "struct|enum|alias", "attrs", "fields"|
"variants"|"target"}. Types referenced but not defined in the file are listed in "externalTypes".

This is a line-oriented parser for the shapes solidcraft's crates/doc/src/document.rs uses, not a Rust
parser; a `syn`-based dumper is the upgrade path recorded in the porting guide. It fails loudly
(E_ENUM_PARSE) on an unbalanced brace or an attribute it does not know, instead of guessing.

Error format (stderr), matching scripts/lib/errors.sh:
  E_ENUM_NOT_FOUND: enum <name> not found in <file>
  E_ENUM_PARSE: cannot parse <file:line>: <why>
  see: docs/solidcraft-porting-guide.md#<anchor>
  fix: <fix>
Exit 1 on either; 2 on usage.
"""
import argparse
import json
import re
import sys

KNOWN_ATTRS = {"serde", "walk", "derive", "default", "cfg", "allow", "deprecated", "doc", "non_exhaustive", "must_use", "repr"}
BUILTIN_TYPES = {
    "Vec", "Option", "Box", "HashMap", "BTreeMap", "HashSet", "BTreeSet", "String", "str", "bool",
    "f32", "f64", "u8", "u16", "u32", "u64", "usize", "i8", "i16", "i32", "i64", "isize", "Rc", "Arc",
    "Result", "Self", "PhantomData", "Cow", "Value",
}
ITEM_RE = re.compile(r"^pub(?:\(crate\))? (enum|struct|type) (\w+)")


def after_generics(rest):
    """The header text after a balanced `<...>` (defaults and `Fn(..) -> R` bounds included); "" if it does not close."""
    if not rest.startswith("<"):
        return rest
    depth = 0
    for i, c in enumerate(rest):
        if c == "<":
            depth += 1
        elif c == ">" and (i == 0 or rest[i - 1] != "-"):
            depth -= 1
            if depth == 0:
                return rest[i + 1:]
    return ""
VARIANT_RE = re.compile(r"^    (\w+)\s*(\{|\(|,|$)")
INLINE_FIELD_RE = re.compile(r"^(?:pub(?:\(crate\))? )?(\w+):\s*(.+)$")
ATTR_RE = re.compile(r"^\s*#\[(\w+)(.*)\]\s*$")
DOC_RE = re.compile(r"^\s*///\s?(.*)$")
IDENT_RE = re.compile(r"\b(?:[a-z_][a-z0-9_]*::)*([A-Z]\w*)\b")


class ParseError(Exception):
    def __init__(self, where, why, fix):
        super().__init__(why)
        self.where, self.why, self.fix = where, why, fix


def fail(code, what, anchor, fix):
    sys.stderr.write(f"{code}: {what}\nsee: docs/solidcraft-porting-guide.md#{anchor}\nfix: {fix}\n")
    sys.exit(1)


def strip_comment(line):
    # Drop `// ...` outside strings (good enough for this file: no `//` inside string literals matter here).
    out, in_str, i = [], False, 0
    while i < len(line):
        c = line[i]
        if c == '"' and (i == 0 or line[i - 1] != "\\"):
            in_str = not in_str
        if not in_str and line.startswith("//", i):
            break
        out.append(c)
        i += 1
    return "".join(out)


def brace_delta(line):
    s = strip_comment(line)
    return s.count("{") - s.count("}"), s.count("(") - s.count(")"), s.count("<") - s.count(">")


def parse_attr(line, lineno, path, strict=True):
    m = ATTR_RE.match(strip_comment(line))
    if not m:
        raise ParseError(f"{path}:{lineno}", f"malformed attribute {line.strip()!r}", "fix the attribute or extend KNOWN_ATTRS in scripts/lib/parse_feature_kinds.py")
    name, rest = m.group(1), m.group(2).strip()
    if strict and name not in KNOWN_ATTRS:
        raise ParseError(f"{path}:{lineno}", f"unknown attribute #[{name}{rest}]", "extend KNOWN_ATTRS in scripts/lib/parse_feature_kinds.py after checking what the attribute changes")
    return {"name": name, "args": rest[1:-1] if rest.startswith("(") and rest.endswith(")") else rest, "line": lineno}


def serde_default(attrs):
    for a in attrs:
        if a["name"] != "serde":
            continue
        args = a["args"]
        m = re.search(r'default\s*=\s*"([^"]+)"', args)
        if m:
            return m.group(1)
        if re.search(r"(^|,)\s*default\s*(,|$)", args):
            return "Default::default"
    return None


def referenced_types(type_str):
    names = set()
    for m in IDENT_RE.finditer(type_str):
        n = m.group(1)
        if n not in BUILTIN_TYPES:
            names.add(n)
    return names


def collect_items(lines, path):
    """Map item name → (kind, start_lineno, attrs, doc, body_lines, header_line)."""
    items = {}
    pending_attrs, pending_doc = [], []
    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        if DOC_RE.match(line) and not line.startswith(" "):
            pending_doc.append(DOC_RE.match(line).group(1))
            i += 1
            continue
        if line.startswith("#["):
            # Top-level attributes are validated only when they belong to an item we parse
            # (a `#[path]` on a `mod` is none of our business).
            pending_attrs.append(parse_attr(line, i + 1, path, strict=False))
            i += 1
            continue
        m = ITEM_RE.match(line)
        if not m:
            pending_attrs, pending_doc = [], []
            i += 1
            continue
        kind, name = m.group(1), m.group(2)
        tail = after_generics(line[m.end():]).lstrip()
        opener = tail[0] if tail and tail[0] in "{(=" else None
        start = i + 1
        if kind == "type":
            body = [line]
            while not strip_comment(lines[i]).rstrip().endswith(";"):
                i += 1
                if i >= n:
                    raise ParseError(f"{path}:{start}", f"type alias {name} has no terminating ';'", "check the file compiles")
                body.append(lines[i])
            items[name] = (kind, start, pending_attrs, pending_doc, body, line)
            pending_attrs, pending_doc = [], []
            i += 1
            continue
        if opener == "(":
            # tuple struct, one line or until ');'
            body = [line]
            depth = brace_delta(line)[1]
            while depth > 0 or not strip_comment(lines[i]).rstrip().endswith(";"):
                i += 1
                if i >= n:
                    raise ParseError(f"{path}:{start}", f"tuple struct {name} is unbalanced", "check the file compiles")
                body.append(lines[i])
                depth += brace_delta(lines[i])[1]
            items[name] = (kind, start, pending_attrs, pending_doc, body, line)
            pending_attrs, pending_doc = [], []
            i += 1
            continue
        if opener != "{":
            # `pub struct Unit;`, or a body that opens on a later line (a where clause, a brace on its own line):
            # None marks the latter unparsed, refused by parse_item only if FeatureKind reaches the type.
            unit = strip_comment(line).rstrip().endswith(";")
            items[name] = (kind, start, pending_attrs, pending_doc, [] if unit else None, line)
            pending_attrs, pending_doc = [], []
            i += 1
            continue
        depth = brace_delta(line)[0]
        if depth == 0:
            # One line, `pub struct Foo { a: A, b: B }`: one synthetic line per member, at body indent.
            text = strip_comment(line)
            inner = text[text.index("{") + 1: text.rindex("}")]
            body = [f"    {part.strip()}," for part in split_top_level(inner) if part.strip()]
            items[name] = (kind, start, pending_attrs, pending_doc, body, line)
            pending_attrs, pending_doc = [], []
            i += 1
            continue
        body = []
        while depth > 0:
            i += 1
            if i >= n:
                raise ParseError(f"{path}:{start}", f"{kind} {name} has an unbalanced brace", "check the file compiles; the parser needs `}` at column 0 to close an item")
            body.append(lines[i])
            depth += brace_delta(lines[i])[0]
        body = body[:-1]  # drop closing brace
        items[name] = (kind, start, pending_attrs, pending_doc, body, line)
        pending_attrs, pending_doc = [], []
        i += 1
    return items


def parse_fields(body, base_lineno, path, indent=8):
    """Parse `name: Type,` fields (struct bodies and struct-like variant bodies)."""
    fields, attrs, doc = [], [], []
    i = 0
    pat = re.compile(r"^\s{%d}(?:pub(?:\(crate\))? )?(\w+): (.*)$" % indent)
    while i < len(body):
        line = body[i]
        lineno = base_lineno + i
        if DOC_RE.match(line):
            doc.append(DOC_RE.match(line).group(1))
        elif line.strip().startswith("#["):
            attrs.append(parse_attr(line, lineno, path))
        elif line.strip().startswith("//") or line.strip() == "":
            pass
        else:
            m = pat.match(line)
            if not m:
                raise ParseError(f"{path}:{lineno}", f"unexpected line in field list: {line.strip()!r}", "the parser handles `name: Type,` fields; extend it or fix the source")
            name, rest = m.group(1), m.group(2)
            type_str = rest
            # multi-line type: keep joining until balanced and ending in ','
            while True:
                d_brace, d_paren, d_angle = brace_delta(type_str)
                if d_brace <= 0 and d_paren <= 0 and d_angle <= 0 and strip_comment(type_str).rstrip().endswith(","):
                    break
                if d_brace <= 0 and d_paren <= 0 and d_angle <= 0 and i + 1 < len(body) and not body[i + 1].strip():
                    break
                i += 1
                if i >= len(body):
                    break
                type_str += " " + body[i].strip()
            type_str = strip_comment(type_str).strip().rstrip(",").strip()
            fields.append({"name": name, "type": type_str, "doc": " ".join(doc).strip(), "attrs": [{k: v for k, v in a.items() if k != "line"} for a in attrs], "serdeDefault": serde_default(attrs)})
            attrs, doc = [], []
        i += 1
    return fields


def parse_enum_body(body, base_lineno, path):
    variants, attrs, doc = [], [], []
    i = 0
    while i < len(body):
        line = body[i]
        lineno = base_lineno + i
        if DOC_RE.match(line):
            doc.append(DOC_RE.match(line).group(1))
        elif line.strip().startswith("#["):
            attrs.append(parse_attr(line, lineno, path))
        elif line.strip() == "" or line.strip().startswith("//"):
            pass
        else:
            m = VARIANT_RE.match(line)
            if not m:
                raise ParseError(f"{path}:{lineno}", f"unexpected line in enum body: {line.strip()!r}", "the parser handles `Name {`, `Name(`, `Name,` variants at 4-space indent")
            name, opener = m.group(1), m.group(2)
            if opener == "{":
                depth = brace_delta(line)[0]
                if depth == 0:
                    # one-line struct variant: `Offset { base: Box<PlaneRef>, distance: Expr },`
                    text = strip_comment(line)
                    inline = text[text.index("{") + 1: text.rindex("}")].strip()
                    fields = []
                    for part in (split_top_level(inline) if inline else []):
                        fm = INLINE_FIELD_RE.match(part.strip())
                        if not fm:
                            raise ParseError(f"{path}:{lineno}", f"unexpected field in one-line variant {name}: {part.strip()!r}", "the parser handles `Name { a: T, b: U }` on one line; extend it or fix the source")
                        fields.append({"name": fm.group(1), "type": fm.group(2).strip(), "doc": "", "attrs": [], "serdeDefault": None})
                else:
                    inner = []
                    while depth > 0:
                        i += 1
                        if i >= len(body):
                            raise ParseError(f"{path}:{lineno}", f"variant {name} has an unbalanced brace", "check the file compiles")
                        inner.append(body[i])
                        depth += brace_delta(body[i])[0]
                    inner = inner[:-1]
                    fields = parse_fields(inner, lineno + 1, path)
                variants.append({"name": name, "kind": "struct", "doc": " ".join(doc).strip(), "attrs": [{k: v for k, v in a.items() if k != "line"} for a in attrs], "fields": fields})
            elif opener == "(":
                text = line
                depth = brace_delta(line)[1]
                while depth > 0:
                    i += 1
                    if i >= len(body):
                        raise ParseError(f"{path}:{lineno}", f"variant {name} has an unbalanced parenthesis", "check the file compiles")
                    text += " " + body[i].strip()
                    depth += brace_delta(body[i])[1]
                inner = strip_comment(text).strip()
                inner = inner[inner.index("(") + 1: inner.rindex(")")]
                types = [t.strip() for t in split_top_level(inner)] if inner.strip() else []
                variants.append({"name": name, "kind": "tuple", "doc": " ".join(doc).strip(), "attrs": [{k: v for k, v in a.items() if k != "line"} for a in attrs],
                                 "fields": [{"name": str(k), "type": t, "doc": "", "attrs": [], "serdeDefault": None} for k, t in enumerate(types)]})
            else:
                variants.append({"name": name, "kind": "unit", "doc": " ".join(doc).strip(), "attrs": [{k: v for k, v in a.items() if k != "line"} for a in attrs], "fields": []})
            attrs, doc = [], []
        i += 1
    return variants


def split_top_level(s):
    parts, depth, cur = [], 0, []
    for c in s:
        if c in "<([{":
            depth += 1
        elif c in ">)]}":
            depth -= 1
        if c == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(c)
    if "".join(cur).strip():
        parts.append("".join(cur))
    return parts


def parse_item(name, items, path):
    kind, start, attrs, doc, body, header = items[name]
    if body is None:
        raise ParseError(f"{path}:{start}", f"{kind} {name} does not open its body on the declaration line", "extend the parser (where clauses, a brace on the next line) or fix the source")
    for a in attrs:
        if a["name"] not in KNOWN_ATTRS:
            raise ParseError(f"{path}:{a['line']}", f"unknown attribute #[{a['name']}{a['args']}] on {kind} {name}",
                             "extend KNOWN_ATTRS in scripts/lib/parse_feature_kinds.py after checking what the attribute changes")
    attrs = [{k: v for k, v in a.items() if k != "line"} for a in attrs]
    out = {"kind": kind, "line": start, "doc": " ".join(doc).strip(), "attrs": attrs}
    refs = set()
    if kind == "enum":
        out["variants"] = parse_enum_body(body, start + 1, path)
        for v in out["variants"]:
            for f in v["fields"]:
                refs |= referenced_types(f["type"])
    elif kind == "struct":
        # A tuple struct keeps its declaration line as its body, so tell it apart by its opener.
        tuple_struct = after_generics(header[ITEM_RE.match(header).end():]).lstrip().startswith("(")
        if not tuple_struct and (header.rstrip().endswith("{") or body):
            out["fields"] = parse_fields(body, start + 1, path, indent=4)
            for f in out["fields"]:
                refs |= referenced_types(f["type"])
        else:
            text = strip_comment(" ".join(l.strip() for l in body)) if body else strip_comment(header)
            inner = text[text.index("(") + 1: text.rindex(")")] if "(" in text else ""
            types = [t.strip() for t in split_top_level(inner)] if inner.strip() else []
            out["kind"] = "tuple-struct" if types else "unit-struct"
            out["fields"] = [{"name": str(k), "type": re.sub(r"^pub(?:\(crate\))? ", "", t), "doc": "", "attrs": [], "serdeDefault": None} for k, t in enumerate(types)]
            for f in out["fields"]:
                refs |= referenced_types(f["type"])
    else:  # alias
        text = strip_comment(" ".join(l.strip() for l in body))
        target = text.split("=", 1)[1].strip().rstrip(";").strip()
        out["target"] = target
        refs |= referenced_types(target)
    return out, refs


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--file", required=True)
    ap.add_argument("--enum", default="FeatureKind")
    ap.add_argument("--out", default="-")
    args = ap.parse_args()
    try:
        with open(args.file, encoding="utf-8") as fh:
            lines = fh.read().split("\n")
    except OSError as e:
        fail("E_ENUM_NOT_FOUND", f"enum {args.enum} not found in {args.file} ({e.strerror})", "e_enum_not_found",
             "pass --features-file <path> to the file that defines the enum")
    try:
        items = collect_items(lines, args.file)
        if args.enum not in items or items[args.enum][0] != "enum":
            fail("E_ENUM_NOT_FOUND", f"enum {args.enum} not found in {args.file} (searched for `pub enum {args.enum} {{`)", "e_enum_not_found",
                 "pass --features-file <path>; if the enum moved or was renamed upstream, ask a human before changing the ledger")
        root, refs = parse_item(args.enum, items, args.file)
        types, external, seen = {}, set(), {args.enum}
        queue = sorted(refs)
        while queue:
            t = queue.pop(0)
            if t in seen:
                continue
            seen.add(t)
            if t in items:
                parsed, more = parse_item(t, items, args.file)
                types[t] = parsed
                queue.extend(sorted(more - seen))
            else:
                external.add(t)
    except ParseError as e:
        fail("E_ENUM_PARSE", f"cannot parse {e.where}: {e.why}", "e_enum_parse", e.fix)
    result = {
        "enum": args.enum,
        "file": args.file,
        "line": root["line"],
        "doc": root["doc"],
        "attrs": root["attrs"],
        "variants": root["variants"],
        "variantCount": len(root["variants"]),
        "types": dict(sorted(types.items())),
        "externalTypes": sorted(external),
    }
    text = json.dumps(result, indent=1, ensure_ascii=False) + "\n"
    if args.out == "-":
        sys.stdout.write(text)
    else:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)


if __name__ == "__main__":
    main()
