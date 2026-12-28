//! Compiles the shim and the crates and links the module.

use crate::Outcome;
use crate::build::{Build, Variant, output, read, run, sha256_of};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The settings of today's module (replicad-opencascadejs 1.2.1), so that the two are compared like with like, with
/// four of our own: no file system, no symbol left undefined, only the functions named below exported, and no EVAL_CTORS
/// (`optimized`).
const LINK: &[&str] = &[
    "-sMODULARIZE",
    "-sEXPORT_ES6=1",
    "-sENVIRONMENT=web,worker,node",
    "-sALLOW_MEMORY_GROWTH=1",
    "-sINITIAL_MEMORY=100MB",
    "-sMAXIMUM_MEMORY=4GB",
    "-sSTACK_SIZE=8388608",
    "-sMALLOC=mimalloc",
    "-sFILESYSTEM=0",
    "-sERROR_ON_UNDEFINED_SYMBOLS=1",
    "-sEXPORTED_RUNTIME_METHODS=wasmMemory",
    "--no-entry",
    // A function that Rust's library or a crate declares otherwise than Emscripten or the shim defines it is a warning.
    "-Wl,--fatal-warnings",
];

/// The functions JavaScript calls (kernel/wasm/src/lib.rs), and the shim's debug area and memory count.
pub const EXPORTS: &[&str] = &[
    "nuocad_start",
    "nuocad_alloc",
    "nuocad_free",
    "nuocad_open",
    "nuocad_close",
    "nuocad_release",
    "nuocad_run",
    "nuocad_reply_free",
    "nuocad_build_info",
    "nk_debug_area",
    "nk_debug_length",
    "nk_memory_used",
];

pub struct Made {
    pub js: PathBuf,
    pub wasm: PathBuf,
}

/// Where the linked module lies.
pub fn made(build: &Build) -> Made {
    let folder = build.own.join(format!("module-{}", build.variant.name()));
    Made { js: folder.join("nuocad-kernel.js"), wasm: folder.join("nuocad-kernel.wasm") }
}

/// What the final link takes.
pub struct Parts {
    pub occt: PathBuf,
    shim: Vec<PathBuf>,
    crates: PathBuf,
}

/// Compiles the shim and the crates.
pub fn prepared(build: &Build) -> Outcome<Parts> {
    build.emscripten()?;
    let occt = build.installed()?;
    if !occt.join("complete").is_file() {
        return Err("OCCT is not built: cargo run -p xtask -- occt".into());
    }
    Ok(Parts { shim: shim(build, &occt)?, crates: crates(build)?, occt })
}

pub fn link(build: &Build) -> Outcome {
    let parts = prepared(build)?;
    let made = made(build);
    fs::create_dir_all(made.js.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    link_with(build, &parts, &made.js, EXPORTS, &[])?;
    eprintln!("xtask: {} bytes in {}", fs::metadata(&made.wasm).map_err(|e| e.to_string())?.len(), made.wasm.display());
    Ok(())
}

/// The final link. What none of `exports` needs is left out. `extra` are further arguments, for the links that measure sizes.
pub fn link_with(build: &Build, parts: &Parts, js: &Path, exports: &[&str], extra: &[String]) -> Outcome {
    let Parts { occt, shim, crates } = parts;
    let mut libraries: Vec<PathBuf> = fs::read_dir(occt.join("lib"))
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "a"))
        .collect();
    libraries.sort();
    let mut link = Command::new("em++");
    // With the compiler's -g the linked module would keep the DWARF of every object.
    link.args(build.variant.cxx().iter().filter(|f| !f.starts_with("-g"))).args(LINK);
    link.arg(format!("-sEXPORTED_FUNCTIONS={}", exports.iter().map(|e| format!("_{e}")).collect::<Vec<_>>().join(",")));
    link.args(optimized(build.variant));
    link.args(shim).arg(crates).args(extra);
    // OCCT's toolkits need each other both ways.
    link.arg("-Wl,--start-group").args(&libraries).arg("-Wl,--end-group");
    link.arg("-o").arg(js);
    run(&mut link)
}

/// How far each variant is optimized and what it checks.
fn optimized(variant: Variant) -> &'static [&'static str] {
    match variant {
        // Names and lines go to two files beside the module. DWARF would keep the optimizer from most of its work: a module
        // linked with -gseparate-dwarf was 42% larger.
        //
        // Without today's -sEVAL_CTORS=2: its tool moves the code and leaves the lines' file as it was, so every line would
        // be wrong. It saves nothing here, neither bytes nor time to load.
        Variant::Release => &["-O3", "--closure=1", "-gsource-map", "--emit-symbol-map"],
        // With a file system: OCCT looks for files of its messages that are not there, and without one the assertions end
        // the module where the shipped one answers "no such file".
        //
        // Without SAFE_HEAP, which ends the module at the first misaligned access: OCCT's block allocator makes those
        // (build.rs, `Variant::cxx`). The address sanitizer checks accesses.
        Variant::Assert => &["-O1", "-sFILESYSTEM=1", "-sASSERTIONS=2", "-sSTACK_OVERFLOW_CHECK=2", "--profiling-funcs"],
        // The address sanitizer replaces the allocator, and Emscripten lets it replace only its own.
        Variant::Address => &["-O1", "-sFILESYSTEM=1", "-sMALLOC=dlmalloc", "-sASSERTIONS=1", "--profiling-funcs"],
        Variant::Undefined => &["-O1", "-sFILESYSTEM=1", "-sASSERTIONS=1", "--profiling-funcs"],
    }
}

/// The shim's objects, compiled anew where a file is younger than its object.
fn shim(build: &Build, occt: &Path) -> Outcome<Vec<PathBuf>> {
    let from = build.kernel.join("occt/shim");
    let to = build.own.join(format!("shim-{}", build.variant.name()));
    fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    let mut sources: Vec<PathBuf> = fs::read_dir(&from).map_err(|e| e.to_string())?.filter_map(|e| e.ok().map(|e| e.path())).collect();
    sources.sort();
    // An object is current when it was made from these very texts by this very compiler and OCCT.
    let mut seen = build.key()? + &build.variant.cxx().join(" ");
    for source in &sources {
        seen.push_str(&read(source)?);
    }
    let stamp = to.join("made-from");
    let objects: Vec<PathBuf> =
        sources.iter().filter(|p| p.extension().is_some_and(|x| x == "cpp")).map(|p| to.join(p.file_name().unwrap_or_default()).with_extension("o")).collect();
    if fs::read_to_string(&stamp).is_ok_and(|old| old == seen) && objects.iter().all(|o| o.is_file()) {
        return Ok(objects);
    }
    // From here until all are compiled the objects are of two states of the sources.
    if stamp.is_file() {
        fs::remove_file(&stamp).map_err(|e| e.to_string())?;
    }
    let mut running = Vec::new();
    for object in &objects {
        let source = from.join(object.file_name().unwrap_or_default()).with_extension("cpp");
        let child = Command::new("em++")
            .args(["-std=c++17", "-frtti", "-Wall", "-Wextra", "-Werror"])
            .args(build.variant.cxx())
            .arg(format!("-ffile-prefix-map={}=/kernel", build.kernel.display()))
            .arg("-isystem")
            .arg(occt.join("include/opencascade"))
            .arg("-c")
            .arg(&source)
            .arg("-o")
            .arg(object)
            .spawn()
            .map_err(|e| format!("em++: {e}"))?;
        running.push((source, child));
    }
    for (source, mut child) in running {
        if !child.wait().map_err(|e| e.to_string())?.success() {
            return Err(format!("{} does not compile", source.display()));
        }
    }
    fs::write(stamp, seen).map_err(|e| e.to_string())?;
    Ok(objects)
}

/// The Rust crates as one static library.
fn crates(build: &Build) -> Outcome<PathBuf> {
    run(Command::new("cargo")
        .env("NUOCAD_KERNEL_ID", id(build)?)
        .env("NUOCAD_KERNEL_OCCT", build.occt_version()?)
        .env("NUOCAD_KERNEL_RUST", output(Command::new("rustc").arg("--version"))?.trim())
        .env("NUOCAD_KERNEL_EMSCRIPTEN", build.emscripten()?)
        .env("NUOCAD_KERNEL_FLAGS", flags(build))
        .current_dir(&build.kernel)
        // Emscripten's catch and Rust's use the same instructions, so a panic unwinds through no C++ frame unseen.
        .env("CARGO_TARGET_WASM32_UNKNOWN_EMSCRIPTEN_RUSTFLAGS", "-Ctarget-feature=+simd128")
        .args(["build", "--release", "--target", "wasm32-unknown-emscripten", "-p", "nuocad-kernel-wasm"]))?;
    let target = std::env::var_os("CARGO_TARGET_DIR").map_or_else(|| build.kernel.join("target"), PathBuf::from);
    let library = target.join("wasm32-unknown-emscripten/release/libnuocad_kernel_wasm.a");
    if library.is_file() { Ok(library) } else { Err(format!("{} is not there", library.display())) }
}

/// The flags of the C++ and of the link, for the build information.
fn flags(build: &Build) -> String {
    [build.variant.cxx(), LINK.to_vec(), optimized(build.variant).to_vec()].concat().join(" ")
}

/// The name of a module: a hash over everything it is made from. Two modules of one name are the same code.
pub fn id(build: &Build) -> Outcome<String> {
    let mut text = format!("{}\n{}\n{}\n", build.key()?, output(Command::new("rustc").arg("--version"))?, flags(build));
    let mut files = Vec::new();
    // The kernel's own sources; the sketch solver and what was built are not in the module.
    sources(&build.kernel, &["target", "build", "sketch", "wasm-sketch"], &mut files)?;
    files.sort();
    for file in files {
        text.push_str(&format!("{}\n{}\n", file.strip_prefix(&build.kernel).unwrap_or(&file).display(), read(&file)?));
    }
    Ok(sha256_of(text.as_bytes())?[..16].into())
}

fn sources(folder: &Path, skip: &[&str], to: &mut Vec<PathBuf>) -> Outcome {
    for entry in fs::read_dir(folder).map_err(|e| format!("{}: {e}", folder.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if path.is_dir() {
            if !skip.contains(&name.as_str()) {
                sources(&path, &[], to)?;
            }
        } else if ["rs", "toml", "lock", "h", "hxx", "cpp", "patch"].iter().any(|x| path.extension().is_some_and(|e| e == *x)) {
            to.push(path);
        }
    }
    Ok(())
}
