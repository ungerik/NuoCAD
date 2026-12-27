//! The TypeScript types of the kernel's API, written from the Rust ones into src/kernel/generated/api.ts.

use crate::{Outcome, build::read};
use nuocad_kernel_api::{Answers, Budget, BuildInfo, Done, Failure, Request};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use ts_rs::{Config, TS, TypeVisitor};

const HEAD: &str = "// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.\n// SPDX-License-Identifier: MIT OR Apache-2.0\n/* eslint-disable */\n";

/// Each type once, before the types it is made of.
struct Written<'a> {
    config: &'a Config,
    seen: HashSet<String>,
    text: String,
}

impl TypeVisitor for Written<'_> {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        // Only a type of ours has a file it would go to.
        if T::output_path().is_none() || !self.seen.insert(T::ident(self.config)) {
            return;
        }
        // What JavaScript is given or gives is never changed on the other side.
        let declared = T::decl(self.config).replace("Array<", "ReadonlyArray<").replace("[number, ", "readonly [number, ");
        self.text.push_str(&format!("\n{}export {declared}\n", T::docs().unwrap_or_default()));
        T::visit_dependencies(self);
        T::visit_generics(self);
    }
}

pub fn write(check: bool) -> Outcome {
    let config = Config::new();
    let mut all = Written { config: &config, seen: HashSet::new(), text: HEAD.into() };
    all.visit::<Request>();
    all.visit::<Budget>();
    all.visit::<Answers>();
    all.visit::<Done<bool>>();
    all.visit::<Failure>();
    all.visit::<BuildInfo>();
    let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?;
    let at = kernel.join("../src/kernel/generated/api.ts");
    if check {
        let same = read(&at)? == all.text;
        return if same { Ok(()) } else { Err("src/kernel/generated/api.ts is out of date: cargo run -p xtask -- types".into()) };
    }
    fs::create_dir_all(at.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    fs::write(&at, all.text).map_err(|e| format!("{}: {e}", at.display()))
}
