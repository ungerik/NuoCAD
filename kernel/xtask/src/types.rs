//! The TypeScript types of the kernel's API, written from the Rust ones into src/kernel/generated/api.ts.

use crate::{Outcome, build::read};
use nuocad_kernel_api::{Answers, Budget, BuildInfo, Done, Failure, Request};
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
        let name = T::ident(self.config);
        if T::output_path().is_none() || self.types.contains_key(&name) {
            return;
        }
        // What JavaScript is given or gives is never changed on the other side.
        let declared = T::decl(self.config).replace("Array<", "ReadonlyArray<").replace("[number, ", "readonly [number, ");
        self.types.insert(name, format!("\n{}export {declared}\n", T::docs().unwrap_or_default()));
        T::visit_dependencies(self);
        T::visit_generics(self);
    }
}

pub fn write(check: bool) -> Outcome {
    let config = Config::new();
    let mut all = Written { config: &config, types: BTreeMap::new() };
    all.visit::<Request>();
    all.visit::<Budget>();
    all.visit::<Answers>();
    all.visit::<Done<bool>>();
    all.visit::<Failure>();
    all.visit::<BuildInfo>();
    let text = HEAD.to_string() + &all.types.into_values().collect::<String>();
    let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?;
    let at = kernel.join("../src/kernel/generated/api.ts");
    if check {
        let same = read(&at)? == text;
        return if same { Ok(()) } else { Err("src/kernel/generated/api.ts is out of date: cargo run -p xtask -- types".into()) };
    }
    fs::create_dir_all(at.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    fs::write(&at, text).map_err(|e| format!("{}: {e}", at.display()))
}
