//! The kernel's build tool. Run it from the folder `kernel/`, in the container of the Dockerfile there:
//!
//! ```text
//! cargo run -p xtask -- occt   [--variant <name>]   fetch, patch and compile OCCT's static libraries
//! cargo run -p xtask -- module [--variant <name>]   compile the shim and the crates and link the module
//! cargo run -p xtask -- ffi    [--check]            write kernel/occt/src/ffi.rs, or fail where it is out of date
//! cargo run -p xtask -- types  [--check]            write src/kernel/generated/, or fail where it is out of date
//! cargo run -p xtask -- size                        the links that scripts/kernel/size.ts measures
//! cargo run -p xtask -- key    [--variant <name>]   the name of OCCT's build, for a cache
//! cargo run -p xtask -- source                      the folder of OCCT's patched source
//! ```
//!
//! What it makes lies under `NUOCAD_KERNEL_BUILD` (default `kernel/build`): OCCT, which every checkout can share. What is
//! made from this checkout's own sources lies under `NUOCAD_KERNEL_OWN`, where that is set.

mod build;
mod ffi;
mod licences;
mod module;
mod size;
mod types;

use build::{Build, Variant};

pub type Outcome<T = ()> = Result<T, String>;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(why) = run(&args) {
        eprintln!("xtask: {why}");
        std::process::exit(1);
    }
}

fn run(args: &[String]) -> Outcome {
    let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let variant = Variant::named(value("--variant").as_deref().unwrap_or("release"))?;
    match args.first().map(String::as_str) {
        Some("occt") => Build::new(variant)?.occt(),
        Some("module") => module::link(&Build::new(variant)?),
        Some("ffi") => ffi::write(args.iter().any(|a| a == "--check")),
        Some("types") => types::write(args.iter().any(|a| a == "--check")),
        Some("size") => size::links(&Build::new(variant)?),
        Some("key") => {
            println!("{}", Build::new(variant)?.key()?);
            Ok(())
        }
        Some("source") => {
            println!("{}", Build::new(variant)?.source_folder()?.display());
            Ok(())
        }
        _ => Err("usage: xtask occt | module | ffi | types | size | key | source  (see the top of kernel/xtask/src/main.rs)".into()),
    }
}
