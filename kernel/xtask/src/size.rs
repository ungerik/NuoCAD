//! The links that the module's size is measured on. `scripts/kernel/size.ts` compresses them and sums up.

use crate::Outcome;
use crate::build::{Build, run};
use crate::module::{EXPORTS, link_with, made, prepared};
use std::fs;
use std::path::Path;
use std::process::Command;

/// The function that calls what today's adapter uses of OCCT, and is never called itself.
const CLASSES: &str = "nuocad_occt_classes";

/// Links four times, into `size/` beside the module: `slice` as it ships; `whole` with every class of OCCT that today's
/// adapter uses (`scripts/kernel/occt-classes.cpp`); `occt` with those alone, nothing of the kernel; and `named`, the slice
/// with the functions' names in the file.
pub fn links(build: &Build) -> Outcome {
    let parts = prepared(build)?;
    let folder = made(build).js.with_file_name("size");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let classes = folder.join("occt-classes.o");
    run(Command::new("em++")
        .args(["-std=c++17", "-frtti", "-w"])
        .args(build.variant.cxx())
        .arg("-isystem")
        .arg(parts.occt.join("include/opencascade"))
        .arg("-c")
        .arg(build.kernel.join("../scripts/kernel/occt-classes.cpp"))
        .arg("-o")
        .arg(&classes))?;
    let link = |name: &str, exports: &[&str], extra: &[String]| -> Outcome {
        let js = folder.join(name).with_extension("js");
        link_with(build, &parts, &js, exports, extra)?;
        report(&js.with_extension("wasm"))
    };
    let classes = [classes.display().to_string()];
    link("slice", EXPORTS, &[])?;
    link("whole", &[EXPORTS, &[CLASSES]].concat(), &classes)?;
    link("occt", &[CLASSES], &classes)?;
    link("named", EXPORTS, &["--profiling-funcs".into()])
}

fn report(wasm: &Path) -> Outcome {
    eprintln!("xtask: {} bytes in {}", fs::metadata(wasm).map_err(|e| e.to_string())?.len(), wasm.display());
    Ok(())
}
