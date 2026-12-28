//! The TypeScript types of the kernel's API, written from the Rust ones into src/kernel/generated/: `api.ts` holds the
//! requests of the geometry kernel and the envelope that every request shares, `sketch.ts` what is only asked of the sketch
//! solver.

use crate::{Outcome, build::read};
use nuocad_kernel_api::{Answers, Budget, BuildInfo, Done, Failure, Request, SketchAnswers, SketchBuildInfo, SketchReproduction, SketchRequest};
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
        // What JavaScript is given or gives is never changed on the other side.
        let mut declared = T::decl(self.config).replace("Array<", "ReadonlyArray<");
        for pair in ["[number, ", "[string, "] {
            declared = declared.replace(pair, &format!("readonly {pair}"));
        }
        self.types.insert(name, format!("\n{}export {declared}\n", T::docs().unwrap_or_default()));
        T::visit_dependencies(self);
        T::visit_generics(self);
    }
}

/// Whether `text` names the type `name`, outside of its comments.
fn names(text: &str, name: &str) -> bool {
    let code = text.lines().filter(|l| !l.trim_start().starts_with(['*', '/']));
    code.flat_map(|l| l.split(|c: char| !c.is_alphanumeric() && c != '_')).any(|word| word == name)
}

pub fn write(check: bool) -> Outcome {
    let config = Config::new();
    let mut shared = Written { config: &config, types: BTreeMap::new() };
    shared.visit::<Request>();
    shared.visit::<Budget>();
    shared.visit::<Answers>();
    shared.visit::<Done<bool>>();
    shared.visit::<Failure>();
    shared.visit::<BuildInfo>();
    let mut sketch = Written { config: &config, types: BTreeMap::new() };
    sketch.visit::<SketchRequest>();
    sketch.visit::<SketchAnswers>();
    sketch.visit::<SketchBuildInfo>();
    sketch.visit::<SketchReproduction>();
    sketch.types.retain(|name, _| !shared.types.contains_key(name));
    let own: String = sketch.types.into_values().collect();
    let used: Vec<&str> = shared.types.keys().map(String::as_str).filter(|name| names(&own, name)).collect();
    let from = format!("\nimport type {{ {} }} from \"./api.js\";\n", used.join(", "));
    file("api.ts", &(HEAD.to_owned() + &shared.types.into_values().collect::<String>()), check)?;
    file("sketch.ts", &(HEAD.to_owned() + &from + &own), check)
}

fn file(name: &str, text: &str, check: bool) -> Outcome {
    let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?;
    let at = kernel.join("../src/kernel/generated").join(name);
    if check {
        let same = read(&at)? == text;
        return if same { Ok(()) } else { Err(format!("src/kernel/generated/{name} is out of date: cargo run -p xtask -- types, in the folder kernel")) };
    }
    fs::create_dir_all(at.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    fs::write(&at, text).map_err(|e| format!("{}: {e}", at.display()))
}
