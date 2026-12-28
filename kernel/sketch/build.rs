//! Gives the crate what the file it goes into is built from (`build_info`): a hash over the sources, the lock file, upstream's
//! source as `scripts/kernel/solver-source.sh` made it, the version of Rust and the settings.

use std::path::{Path, PathBuf};
use std::{env, fs, process::Command};

/// FNV-1a, 128 bits: a name for what was hashed, not a proof of it.
struct Hash(u128);

impl Hash {
    fn eat(&mut self, bytes: &[u8]) {
        for &b in bytes.iter().chain(&(bytes.len() as u64).to_le_bytes()) {
            self.0 = (self.0 ^ u128::from(b)).wrapping_mul(0x0000_0000_0100_0000_0000_0000_0000_013b);
        }
    }
}

/// The files at and below `at`, in the order of their names.
fn files(at: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(at) else {
        out.push(at.to_owned());
        return;
    };
    let mut names: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    names.sort();
    names.iter().for_each(|p| files(p, out));
}

/// What that script wrote about the source it made: which solver it is, in the first line, and the patches and files it holds.
const MADE: &str = "../build/solidcraft/.git/nuocad-made";

fn main() {
    let mut found = Vec::new();
    for at in [
        "../api/Cargo.toml",
        "../api/src",
        MADE,
        "../rust-toolchain.toml",
        "../sketch-curves/Cargo.toml",
        "../sketch-curves/src",
        "../wasm-sketch/Cargo.lock",
        "../wasm-sketch/Cargo.toml",
        "../wasm-sketch/clock",
        "../wasm-sketch/src",
        "Cargo.toml",
        "build.rs",
        "src",
    ] {
        println!("cargo:rerun-if-changed={at}");
        files(Path::new(at), &mut found);
    }
    let mut hash = Hash(0x6c62_272e_07bb_0142_62b8_2175_6295_c58d);
    for file in &found {
        hash.eat(file.to_string_lossy().replace('\\', "/").as_bytes());
        hash.eat(&fs::read(file).unwrap_or_default());
    }
    let rust = Command::new(env::var("RUSTC").unwrap_or_else(|_| "rustc".into())).arg("--version").output();
    let rust = rust.map_or_else(|_| "unknown".into(), |o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    let set = |name: &str| env::var(name).unwrap_or_default();
    let kernel = if env::var_os("CARGO_FEATURE_SOLIDCORE").is_some() { "with" } else { "without" };
    // RUSTFLAGS and the like, which cargo hands on with a separator of its own; but which folders of this computer the file
    // calls by another name is nobody's business (scripts/kernel/lane-sketch.sh).
    let given: String =
        set("CARGO_ENCODED_RUSTFLAGS").split('\x1f').filter(|f| !f.is_empty() && !f.starts_with("--remap-path-prefix")).map(|f| format!(" {f}")).collect();
    let flags = format!("{} opt-level={} {kernel} solidcore{given}", set("TARGET"), set("OPT_LEVEL"));
    hash.eat(rust.as_bytes());
    hash.eat(flags.as_bytes());
    let made = fs::read_to_string(MADE).unwrap_or_default();
    let solver = made.lines().next().expect("kernel/build/solidcraft is not complete: run scripts/kernel/solver-source.sh");
    println!("cargo:rustc-env=NUOCAD_SKETCH_ID={:032x}", hash.0);
    println!("cargo:rustc-env=NUOCAD_SKETCH_SOLVER={solver}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_RUST={rust}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_FLAGS={flags}");
}
