//! What is generated from the crate kernel/api into src/kernel/generated/: the TypeScript types (`api.ts`), and a JSON
//! Schema of every request and answer (`api.schema.json`).

use crate::{Outcome, build::read};
use nuocad_kernel_api::{Answers, Budget, BuildInfo, Done, Failure, Family, Reproduction, Request};
use schemars::generate::SchemaSettings;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use ts_rs::{Config, TS, TypeVisitor};

const HEAD: &str = "// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.\n// SPDX-License-Identifier: MIT OR Apache-2.0\n/* eslint-disable */\n";

/// Each type once, by its name: ts-rs visits the types a type is made of in an order that changes from one build to the next.
struct Written<'a> {
    config: &'a Config,
    types: BTreeMap<String, String>,
}

impl TypeVisitor for Written<'_> {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        // Only a type of ours has a file it would go to.
        if T::output_path().is_none() {
            return;
        }
        let name = T::ident(self.config);
        if self.types.contains_key(&name) {
            return;
        }
        self.types.insert(name, format!("\n{}export {}\n", T::docs().unwrap_or_default(), unchanging(&T::decl(self.config))));
        T::visit_dependencies(self);
        T::visit_generics(self);
    }
}

/// A declaration whose arrays and tuples are read only: what JavaScript is given or gives is never changed on the other
/// side.
fn unchanging(declared: &str) -> String {
    let arrays = declared.replace("Array<", "ReadonlyArray<").replace("Float32ReadonlyArray", "Float32Array");
    let mut out = String::with_capacity(arrays.len());
    let mut quoted = false;
    for c in arrays.chars() {
        match c {
            '"' => quoted = !quoted,
            // ts-rs writes a tuple as `[a, b]` and nothing else with a bracket.
            '[' if !quoted => out.push_str("readonly "),
            _ => {}
        }
        out.push(c);
    }
    out
}

fn typescript() -> String {
    let config = Config::new();
    let mut all = Written { config: &config, types: BTreeMap::new() };
    all.visit::<Request>();
    all.visit::<Budget>();
    all.visit::<Answers>();
    all.visit::<Done<bool>>();
    all.visit::<Failure>();
    all.visit::<BuildInfo>();
    all.visit::<Reproduction>();
    HEAD.to_owned() + &families() + &all.types.into_values().collect::<String>()
}

/// Which operations belong together, for whoever goes through them family by family.
fn families() -> String {
    let mut of: Vec<(String, Vec<&str>)> = Vec::new();
    for (op, family) in Request::ALL {
        let name = match family {
            Family::Solids => "solids",
            Family::Rounds => "rounds",
            Family::Sweeps => "sweeps",
            Family::Surfaces => "surfaces",
            Family::Exchange => "exchange",
            Family::Sections => "sections",
            Family::Session => "session",
        };
        match of.last_mut() {
            Some((last, ops)) if last == name => ops.push(op),
            _ => of.push((name.into(), vec![op])),
        }
    }
    let lines: String =
        of.iter().map(|(name, ops)| format!("  {name}: [{}],\n", ops.iter().map(|op| format!("\"{op}\"")).collect::<Vec<_>>().join(", "))).collect();
    format!("\n/** The operations by family, each by its `op`. */\nexport const FAMILIES = {{\n{lines}}} as const;\n")
}

/// One document: `#/$defs/<type>` for every type, and by `op` the schema of the request and of the answer's value.
fn schemas() -> Outcome<String> {
    let mut requests = SchemaSettings::draft2020_12().for_deserialize().into_generator();
    let request = requests.subschema_for::<Request>();
    let mut answers = SchemaSettings::draft2020_12().for_serialize().into_generator();
    let answer = answers.subschema_for::<Answers>();
    let failure = answers.subschema_for::<Failure>();
    let done = answers.subschema_for::<Done<bool>>();
    // A type that is asked and answered is described twice, and alike but for what may be left out.
    let own = |defs: Map<String, Value>, prefix: &str| -> Outcome<Vec<(String, Value)>> {
        let text = serde_json::to_string(&Value::Object(defs)).map_err(|e| e.to_string())?.replace("#/$defs/", &format!("#/$defs/{prefix}"));
        let defs: Map<String, Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        Ok(defs.into_iter().map(|(name, schema)| (format!("{prefix}{name}"), schema)).collect())
    };
    let mut defs: BTreeMap<String, Value> = own(requests.take_definitions(true), "")?.into_iter().collect();
    defs.extend(own(answers.take_definitions(true), "answered.")?);
    let moved = |schema: schemars::Schema| -> Outcome<Value> {
        let text = serde_json::to_string(&schema).map_err(|e| e.to_string())?.replace("#/$defs/", "#/$defs/answered.");
        serde_json::from_str(&text).map_err(|e| e.to_string())
    };
    for (name, schema) in [("answers", answer), ("failure", failure), ("done", done)] {
        defs.insert(name.into(), moved(schema)?);
    }
    let document = json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$comment": "Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit. SPDX-License-Identifier: MIT OR Apache-2.0",
        "title": "NuoCAD's kernel: a request; in $defs its answers (answered.Answers, by op), the envelope and the failure",
        "$ref": request.get("$ref").ok_or("a request has no schema of its own")?,
        "$defs": defs,
    });
    Ok(serde_json::to_string_pretty(&document).map_err(|e| e.to_string())? + "\n")
}

pub fn write(check: bool) -> Outcome {
    file("api.ts", &typescript(), check)?;
    file("api.schema.json", &schemas()?, check)
}

fn file(name: &str, text: &str, check: bool) -> Outcome {
    let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?;
    let at = kernel.join("../src/kernel/generated").join(name);
    if check {
        let same = read(&at)? == text;
        return if same { Ok(()) } else { Err(format!("src/kernel/generated/{name} is out of date: cargo run -p xtask -- types")) };
    }
    fs::create_dir_all(at.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    fs::write(&at, text).map_err(|e| format!("{}: {e}", at.display()))
}
