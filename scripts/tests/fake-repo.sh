#!/usr/bin/env bash
# Builds a tiny fake solidcraft checkout for the negative fixtures: a git repo with a Cargo.toml
# (rust-version), a document.rs with a small FeatureKind enum, a cmd file with literal and constant
# registrations, docs/features.md, and a stub `solidcraft-cli` script that prints a fixed registry.
# Usage: fake-repo.sh <dir>   (creates <dir>, prints the stub CLI path on stdout)
set -eu
DIR=$1
mkdir -p "$DIR/crates/doc/src" "$DIR/crates/engine/src/cmd" "$DIR/docs" "$DIR/bin"
cd "$DIR"
git init -q -b main .
git config user.email fixture@example.invalid
git config user.name fixture
cat > Cargo.toml <<'EOF'
[workspace]
members = ["crates/*"]
[workspace.package]
version = "0.0.1"
rust-version = "1.0"
EOF
printf '# lock\n' > Cargo.lock
cat > crates/doc/src/document.rs <<'EOF'
/// Feature definitions.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FeatureKind {
    Sketch {
        plane: PlaneRef,
    },
    Extrude {
        sketch: SketchId,
        extent: Extent,
        #[serde(default)]
        operation: Operation,
    },
    Fillet {
        edges: Vec<EdgeRef>,
        radius: Expr,
    },
}

/// Extent of an extrude.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Extent {
    pub distance: Expr,
    #[serde(default)]
    pub direction: Direction,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    #[default]
    Positive,
    Negative,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    #[default]
    New,
    Join,
}
EOF
cat > crates/engine/src/cmd/sketch.rs <<'EOF'
pub static COMMANDS: &[CommandSpec] = &[
    CommandSpec::new("sketch.create", "Create Sketch", create).at("SKETCH", "CREATE"),
    CommandSpec::new("sketch.rectangle.two_point", "2-Point Rectangle", rect).at("SKETCH", "CREATE").key("R"),
    CommandSpec::new("sketch.finish", "Finish Sketch", finish),
];
EOF
cat > crates/engine/src/cmd/features.rs <<'EOF'
const CMD: &str = "inspect.silhouette";
pub static COMMANDS: &[CommandSpec] = &[
    CommandSpec::new("solid.extrude", "Extrude", extrude).at("SOLID", "CREATE").key("E"),
    CommandSpec::new("solid.fillet", "Fillet", fillet).at("SOLID", "MODIFY"),
    CommandSpec::new(CMD, "Silhouette", silhouette),
    planned!("surface.fillet", "Surface Fillet", "769"),
];
EOF
cat > docs/features.md <<'EOF'
# Features

| Command | Id | Toolbar |
|---|---|---|
| Create Sketch | `sketch.create` | SKETCH › CREATE |
| 2-Point Rectangle | `sketch.rectangle.two_point` | SKETCH › CREATE |
| Finish Sketch | `sketch.finish` | – |
| Extrude | `solid.extrude` | SOLID › CREATE |
| Fillet | `solid.fillet` | SOLID › MODIFY |
| Silhouette | `inspect.silhouette` | – |
| Surface Fillet *(planned)* | `surface.fillet` | – |
EOF
cat > bin/solidcraft-cli <<'EOF'
#!/usr/bin/env bash
# Stub registry: the shape `solidcraft-cli commands` prints upstream.
[ "${1:-}" = commands ] || { echo "usage: solidcraft-cli commands" >&2; exit 2; }
cat <<'JSON'
[
 {"id":"sketch.create","label":"Create Sketch","tab":"SKETCH","panel":"CREATE","icon":"","shortcut":null,"params":"plane: XY|XZ|YZ; name?","enabled":true,"disabled_reason":null},
 {"id":"sketch.rectangle.two_point","label":"2-Point Rectangle","tab":"SKETCH","panel":"CREATE","icon":"","shortcut":"R","params":"p0, p1: [x,y]","enabled":false,"disabled_reason":"no sketch"},
 {"id":"sketch.finish","label":"Finish Sketch","tab":"","panel":"","icon":"","shortcut":null,"params":"","enabled":false,"disabled_reason":"no sketch"},
 {"id":"solid.extrude","label":"Extrude","tab":"SOLID","panel":"CREATE","icon":"","shortcut":"E","params":"distance: expr; sketch?: id","enabled":true,"disabled_reason":null},
 {"id":"solid.fillet","label":"Fillet","tab":"SOLID","panel":"MODIFY","icon":"","shortcut":null,"params":"edges: [[x,y,z]]; radius: expr","enabled":true,"disabled_reason":null},
 {"id":"inspect.silhouette","label":"Silhouette","tab":"","panel":"","icon":"","shortcut":null,"params":"","enabled":true,"disabled_reason":null},
 {"id":"surface.fillet","label":"Surface Fillet","tab":"","panel":"","icon":"","shortcut":null,"params":"","enabled":false,"disabled_reason":"not supported yet","planned":"769"}
]
JSON
EOF
chmod +x bin/solidcraft-cli
git add -A
git commit -q -m "fixture: fake solidcraft at v1"
printf '%s/bin/solidcraft-cli\n' "$DIR"
