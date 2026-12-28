//! Gives the crate what the file it goes into is built from (`build_info`): a hash over the sources, the lock file, upstream's
//! commit with the patches to it, the version of Rust and the settings.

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

fn main() {
    let mut found = Vec::new();
    for at in [
        "../api/Cargo.toml",
        "../api/src",
        "../rust-toolchain.toml",
        "../wasm-sketch/Cargo.lock",
        "../wasm-sketch/Cargo.toml",
        "../wasm-sketch/clock",
        "../wasm-sketch/src",
        "Cargo.toml",
        "patches",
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
    let flags = format!("{} opt-level={} {kernel} solidcore", set("TARGET"), set("OPT_LEVEL"));
    hash.eat(rust.as_bytes());
    hash.eat(flags.as_bytes());
    let manifest = fs::read_to_string("Cargo.toml").unwrap_or_default();
    let solver = manifest.split_once("rev = \"").and_then(|(_, rest)| rest.split_once('"')).map_or("unknown", |(rev, _)| rev);
    let mut patches: Vec<String> = found.iter().filter(|f| f.starts_with("patches")).filter_map(|f| f.file_stem()?.to_str().map(str::to_owned)).collect();
    patches.sort();
    let solver = if patches.is_empty() { solver.to_owned() } else { format!("{solver} with {}", patches.join(", ")) };
    println!("cargo:rustc-env=NUOCAD_SKETCH_ID={:032x}", hash.0);
    println!("cargo:rustc-env=NUOCAD_SKETCH_SOLVER={solver}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_RUST={rust}");
    println!("cargo:rustc-env=NUOCAD_SKETCH_FLAGS={flags}");
}
