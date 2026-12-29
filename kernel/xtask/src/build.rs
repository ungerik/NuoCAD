//! OCCT's static libraries: the pin, the patches, the flags and the build.

use crate::Outcome;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The toolkits the kernel links. CMake adds what these need, which for STEP includes the document framework and parts
/// of the visualization module.
const TOOLKITS: &[&str] = &["TKPrim", "TKBO", "TKBool", "TKFillet", "TKOffset", "TKFeat", "TKMesh", "TKShHealing", "TKHLR", "TKDESTEP"];

/// What OCCT's CMake is told: the toolkits above alone, static, with nothing of the systems a browser has not.
fn options() -> Vec<String> {
    let mut all: Vec<String> = [
        "-DCMAKE_BUILD_TYPE=Release",
        "-DCMAKE_C_FLAGS_RELEASE=-DNDEBUG",
        "-DCMAKE_CXX_FLAGS_RELEASE=-DNDEBUG",
        "-DBUILD_LIBRARY_TYPE=Static",
        "-DBUILD_DOC_Overview=OFF",
        "-DUSE_FREETYPE=OFF",
        "-DUSE_TK=OFF",
        "-DUSE_TCL=OFF",
        "-DUSE_OPENGL=OFF",
        "-DUSE_GLES2=OFF",
    ]
    .map(String::from)
    .into();
    all.extend(
        ["FoundationClasses", "ModelingData", "ModelingAlgorithms", "DataExchange", "ApplicationFramework", "Visualization", "Draw"]
            .map(|m| format!("-DBUILD_MODULE_{m}=OFF")),
    );
    all.push(format!("-DBUILD_ADDITIONAL_TOOLKITS={}", TOOLKITS.join(";")));
    all
}

/// The flags of the OCCT inside `replicad-opencascadejs` 1.2.1 (opencascade.js, build-configs/configurations.json,
/// "single-threaded"), so that the old and the new adapter are compared on the same code. `-gline-tables-only` is added:
/// it changes no instruction and is what the symbols file is made of.
const FLAGS: &[&str] =
    &["-msimd128", "-fwasm-exceptions", "-DIGNORE_NO_ATOMICS=1", "-DOCCT_NO_PLUGINS", "-DOCCT_NO_DUMP", "-UOCC_CONVERT_SIGNALS", "-gline-tables-only"];

/// One way to build the whole module: the one that ships, or one of the checked builds, which never do.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Variant {
    Release,
    /// Emscripten's assertions and the stack overflow check. OCCT's objects are the release's.
    Assert,
    /// The address sanitizer.
    Address,
    /// The sanitizer for undefined behaviour.
    Undefined,
    /// The release with a few functions more, which only tests call. All its objects are the release's.
    Tests,
}

impl Variant {
    pub fn named(name: &str) -> Outcome<Self> {
        match name {
            "release" => Ok(Self::Release),
            "assert" => Ok(Self::Assert),
            "asan" => Ok(Self::Address),
            "ubsan" => Ok(Self::Undefined),
            "tests" => Ok(Self::Tests),
            _ => Err(format!("no variant `{name}`: release, assert, asan, ubsan or tests")),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Release => "release",
            Self::Assert => "assert",
            Self::Address => "asan",
            Self::Undefined => "ubsan",
            Self::Tests => "tests",
        }
    }

    /// The compiler flags of the C++, for OCCT and for the shim.
    pub fn cxx(self) -> Vec<&'static str> {
        let mut flags = match self {
            Self::Release | Self::Assert | Self::Tests => vec!["-O3"],
            Self::Address => vec!["-O1", "-fsanitize=address"],
            // OCCT compares and calls through mismatched handle types by design (`vptr`, `function`), reads the null
            // reference of an empty handle, and its block allocator (NCollection_IncAllocator) gives places that are
            // multiples of 4 to types that ask for 8, which WebAssembly allows. Those would drown every other report.
            Self::Undefined => vec!["-O1", "-fsanitize=undefined", "-fno-sanitize=vptr,function,null,alignment"],
        };
        flags.extend(FLAGS);
        flags
    }

    /// The variant whose OCCT libraries this one links.
    pub fn libraries(self) -> Self {
        if matches!(self, Self::Assert | Self::Tests) { Self::Release } else { self }
    }
}

pub struct Build {
    pub variant: Variant,
    /// The folder `kernel/`.
    pub kernel: PathBuf,
    /// Where OCCT is unpacked and built, for every checkout.
    pub out: PathBuf,
    /// Where the shim and the module of this checkout go.
    pub own: PathBuf,
}

/// The line of OCCT in `licenses/sources.txt`: what is built is what is offered as source. `NUOCAD_KERNEL_OCCT_SOURCE` names
/// another OCCT for a build that nobody is given (scripts/kernel/newest.sh). With `NUOCAD_KERNEL_LEAVE_OUT=1`
/// a patch that does not fit that one is left out and named: it may have the fix, or changed the lines round it, and the
/// report says which.
struct Pin {
    sha256: String,
    url: String,
}

impl Build {
    pub fn new(variant: Variant) -> Outcome<Self> {
        let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?.to_path_buf();
        let out = std::env::var_os("NUOCAD_KERNEL_BUILD").map_or_else(|| kernel.join("build"), PathBuf::from);
        let own = std::env::var_os("NUOCAD_KERNEL_OWN").map_or_else(|| out.clone(), PathBuf::from);
        for folder in [&out, &own] {
            fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        }
        Ok(Self { variant, kernel, out, own })
    }

    fn pin(&self) -> Outcome<Pin> {
        let given = std::env::var("NUOCAD_KERNEL_OCCT_SOURCE").ok().filter(|line| !line.is_empty());
        let list = read(&self.kernel.join("../licenses/sources.txt"))?;
        let line = given.as_deref().or_else(|| list.lines().find_map(|l| l.strip_prefix("occt "))).ok_or("licenses/sources.txt has no line `occt`")?;
        let mut parts = line.split_whitespace();
        match (parts.next(), parts.next()) {
            (Some(sha256), Some(url)) => Ok(Pin { sha256: sha256.into(), url: url.into() }),
            _ => Err("the line `occt` of licenses/sources.txt is not `occt <sha256> <url>`".into()),
        }
    }

    /// OCCT's version as its archive names it, with the patches that change it.
    pub fn occt_version(&self) -> Outcome<String> {
        let url = self.pin()?.url;
        let name = url.rsplit('/').next().unwrap_or(&url).trim_end_matches(".tar.gz").to_owned();
        Ok(format!("{name} with {} patches", self.patches()?.len()))
    }

    fn patches(&self) -> Outcome<Vec<PathBuf>> {
        let folder = self.kernel.join("occt/patches");
        let mut all: Vec<PathBuf> = fs::read_dir(&folder)
            .map_err(|e| format!("{}: {e}", folder.display()))?
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "patch"))
            .collect();
        all.sort();
        Ok(all)
    }

    pub fn emscripten(&self) -> Outcome<String> {
        let wanted = read(&self.kernel.join("emscripten-version"))?.trim().to_string();
        let have = output(Command::new("emcc").arg("--version"))?;
        if !have.lines().next().unwrap_or("").contains(&format!(" {wanted} ")) {
            return Err(format!("kernel/emscripten-version asks for {wanted}; emcc is {}", have.lines().next().unwrap_or("absent")));
        }
        Ok(wanted)
    }

    /// The name of OCCT's libraries: a hash over everything they are built from.
    pub fn key(&self) -> Outcome<String> {
        let pin = self.pin()?;
        let mut text = format!(
            "{} {}\n{}\n{}\n",
            pin.sha256,
            read(&self.kernel.join("emscripten-version"))?.trim(),
            self.variant.libraries().cxx().join(" "),
            options().join(" ")
        );
        for patch in self.patches()? {
            text.push_str(&read(&patch)?);
        }
        Ok(format!("occt-{}-{}", self.variant.libraries().name(), &sha256_of(text.as_bytes())?[..16]))
    }

    /// The folder of OCCT's headers and libraries, once built.
    pub fn installed(&self) -> Outcome<PathBuf> {
        Ok(self.out.join(self.key()?))
    }

    /// Whether OCCT's libraries are there, and with every patch unless one may be left out.
    pub fn is_built(&self) -> Outcome<bool> {
        let done = self.installed()?;
        Ok(done.join("complete").is_file() && (may_leave_out() || !done.join(LEFT_OUT).is_file()))
    }

    pub fn occt(&self) -> Outcome {
        self.emscripten()?;
        let done = self.installed()?;
        // Another checkout may be building the same: whoever comes second waits and finds it built.
        let lock = fs::File::create(self.out.join("occt.lock")).map_err(|e| e.to_string())?;
        lock.lock().map_err(|e| format!("occt.lock: {e}"))?;
        // Libraries that lack a patch count only for whoever may leave patches out; `source` names the patch to anyone else.
        if self.is_built()? {
            eprintln!("xtask: {} is built", done.display());
            return Ok(());
        }
        let source = self.source()?;
        let scratch = self.out.join(format!("{}.cmake", self.key()?));
        let flags = format!("{} -ffile-prefix-map={}=/occt -ffile-prefix-map=/emsdk=/emsdk", self.variant.cxx().join(" "), source.display());
        if !scratch.join("build.ninja").is_file() {
            run(Command::new("emcmake")
                .args(["cmake", "-G", "Ninja", "-Wno-dev", "-S"])
                .arg(&source)
                .arg("-B")
                .arg(&scratch)
                .args(options())
                .arg(format!("-DCMAKE_INSTALL_PREFIX={}", done.display()))
                .arg(format!("-DCMAKE_C_FLAGS={flags}"))
                .arg(format!("-DCMAKE_CXX_FLAGS={flags} -frtti")))?;
        }
        // `-k 0`: every file that does not compile is named in one run.
        run(Command::new("cmake").arg("--build").arg(&scratch).args(jobs()).args(["--", "-k", "0"]))?;
        run(Command::new("cmake").arg("--install").arg(&scratch).stdout(Stdio::null()))?;
        let (left_out, listed) = (source.join(LEFT_OUT), done.join(LEFT_OUT));
        if left_out.is_file() {
            fs::copy(&left_out, &listed).map_err(|e| e.to_string())?;
        } else if listed.is_file() {
            fs::remove_file(&listed).map_err(|e| e.to_string())?;
        }
        fs::write(done.join("complete"), "").map_err(|e| e.to_string())?;
        // The objects are several gigabytes and in the libraries; a build that stopped keeps them and goes on.
        fs::remove_dir_all(&scratch).map_err(|e| e.to_string())
    }

    /// The folder of OCCT's patched source.
    pub fn source_folder(&self) -> Outcome<PathBuf> {
        let mut patched = self.pin()?.sha256;
        for patch in self.patches()? {
            patched.push_str(&read(&patch)?);
        }
        Ok(self.out.join(format!("occt-src-{}", &sha256_of(patched.as_bytes())?[..16])))
    }

    /// OCCT's source at the pin with the patches, unpacked once for each set of patches.
    fn source(&self) -> Outcome<PathBuf> {
        let pin = self.pin()?;
        let archive = self.out.join(format!("occt-{}.tar.gz", &pin.sha256[..16]));
        // The module's source archive has it beside the sources (scripts/kernel/source-archive.sh).
        let beside = self.kernel.join("../occt").join(format!("occt-{}.tar.gz", &pin.sha256[..16]));
        if !archive.is_file() {
            // Under its own name only once it is whole and the right one: a build that stopped leaves the partial file.
            let partial = archive.with_extension("partial");
            let from = if beside.is_file() { beside.display().to_string() } else { pin.url.clone() };
            if beside.is_file() {
                fs::copy(&beside, &partial).map_err(|e| format!("{from}: {e}"))?;
            } else {
                run(Command::new("curl").args(["-fsSL", "--retry", "3", "-o"]).arg(&partial).arg(&pin.url))?;
            }
            let have = sha256_of(&fs::read(&partial).map_err(|e| e.to_string())?)?;
            if have != pin.sha256 {
                return Err(format!("{from} has SHA-256 {have} and should have {}", pin.sha256));
            }
            fs::rename(&partial, &archive).map_err(|e| e.to_string())?;
        }
        let source = self.source_folder()?;
        let left_out = source.join(LEFT_OUT);
        if source.join("patched").is_file() && (may_leave_out() || !left_out.is_file()) {
            return Ok(source);
        }
        let _ = fs::remove_dir_all(&source);
        fs::create_dir_all(&source).map_err(|e| e.to_string())?;
        run(Command::new("tar").arg("xzf").arg(&archive).arg("-C").arg(&source).args(["--strip-components", "1"]))?;
        for patch in self.patches()? {
            // No fuzz: a patch that no longer fits its lines is read again by a person.
            let with = |more: &[&str]| {
                run(Command::new("patch").args(["-p1", "--fuzz=0", "--no-backup-if-mismatch", "-s", "-d"]).arg(&source).args(more).arg("-i").arg(&patch))
            };
            if may_leave_out() && with(&["--dry-run", "--force"]).is_err() {
                let name = patch.file_name().unwrap_or_default().to_string_lossy().into_owned();
                eprintln!("xtask: left out, as it does not fit this OCCT: {name}");
                let had = fs::read_to_string(&left_out).unwrap_or_default();
                fs::write(&left_out, format!("{had}{name}\n")).map_err(|e| e.to_string())?;
                continue;
            }
            with(&[])?;
        }
        fs::write(source.join("patched"), "").map_err(|e| e.to_string())?;
        Ok(source)
    }
}

/// The list of the patches that OCCT's unpacked source, or the libraries built of it, lack, as they did not fit it.
const LEFT_OUT: &str = "left-out-patches";

/// Whether a patch that does not fit is left out, and does not end the build.
fn may_leave_out() -> bool {
    std::env::var("NUOCAD_KERNEL_LEAVE_OUT").is_ok_and(|v| v == "1")
}

/// `-j <n>` from NUOCAD_KERNEL_JOBS, or as many as the machine has processors.
fn jobs() -> [String; 2] {
    let n = std::env::var("NUOCAD_KERNEL_JOBS").ok().and_then(|v| v.parse().ok());
    ["-j".into(), n.unwrap_or_else(|| std::thread::available_parallelism().map_or(2, usize::from)).to_string()]
}

pub fn read(path: &Path) -> Outcome<String> {
    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn run(command: &mut Command) -> Outcome {
    let status = command.status().map_err(|e| format!("{}: {e}", command.get_program().to_string_lossy()))?;
    if status.success() { Ok(()) } else { Err(format!("{} failed ({status})", command.get_program().to_string_lossy())) }
}

pub fn output(command: &mut Command) -> Outcome<String> {
    let out = command.stderr(Stdio::inherit()).output().map_err(|e| format!("{}: {e}", command.get_program().to_string_lossy()))?;
    if !out.status.success() {
        return Err(format!("{} failed ({})", command.get_program().to_string_lossy(), out.status));
    }
    String::from_utf8(out.stdout).map_err(|e| e.to_string())
}

pub fn sha256_of(bytes: &[u8]) -> Outcome<String> {
    use std::io::Write;
    let mut child = Command::new("sha256sum").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(|e| format!("sha256sum: {e}"))?;
    child.stdin.take().ok_or("sha256sum has no stdin")?.write_all(bytes).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = String::from_utf8(out.stdout).map_err(|e| e.to_string())?;
    text.split_whitespace().next().map(str::to_string).ok_or_else(|| "sha256sum said nothing".into())
}
