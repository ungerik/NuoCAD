//! Gives the crate what the file it goes into is built from (`build_info`).

use std::{env, fs, process::Command};

/// What `scripts/kernel/solver-source.sh` wrote about the source it made: which solver it is, in the first line.
const MADE: &str = "../build/solidcraft/.git/nuocad-made";

fn main() {
    println!("cargo:rerun-if-changed={MADE}");
    println!("cargo:rerun-if-env-changed=NUOCAD_SKETCH_ID");
    // The file's name is a hash of everything it is built from, which `scripts/kernel/sketch-build.sh` hands on.
    let id = env::var("NUOCAD_SKETCH_ID").unwrap_or_else(|_| "built by hand".into());
    let rust = Command::new(env::var("RUSTC").unwrap_or_else(|_| "rustc".into())).arg("--version").output();
    let rust = rust.map_or_else(|_| "unknown".into(), |o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    let set = |name: &str| env::var(name).unwrap_or_default();
    let kernel = if env::var_os("CARGO_FEATURE_SOLIDCORE").is_some() { "with" } else { "without" };
    // RUSTFLAGS and the like, which cargo hands on with a separator of its own; but which folders of this computer the file
    // calls by another name is nobody's business (scripts/kernel/sketch-build.sh).
    let given: String =
        set("CARGO_ENCODED_RUSTFLAGS").split('\x1f').filter(|f| !f.is_empty() && !f.starts_with("--remap-path-prefix")).map(|f| format!(" {f}")).collect();
    let flags = format!("{} opt-level={} {kernel} solidcore{given}", set("TARGET"), set("OPT_LEVEL"));
    let made = fs::read_to_string(MADE).unwrap_or_default();
    let solver = made.lines().next().expect("kernel/build/solidcraft is not complete: run scripts/kernel/solver-source.sh");
    println!("cargo:rustc-env=NUOCAD_SKETCH_ID={id}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_SOLVER={solver}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_RUST={rust}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_FLAGS={flags}");
}
