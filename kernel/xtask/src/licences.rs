//! What is in a module, for the file that goes with it: every library and crate, its licence and its notices, and the
//! notice that the LGPL asks for (section 6).

use crate::Outcome;
use crate::build::{Build, output, read};
use crate::module::id;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

struct Part {
    name: String,
    licence: String,
    /// The files with its licence and notices.
    texts: Vec<PathBuf>,
}

/// Emscripten's own part of a linked module: name, licence, and the text below its folder.
const RUNTIME: &[(&str, &str, &str)] = &[
    ("Emscripten's JavaScript and support code", "MIT OR NCSA", "LICENSE"),
    ("musl, the C library", "MIT", "system/lib/libc/musl/COPYRIGHT"),
    ("LLVM's libc", "Apache-2.0 WITH LLVM-exception", "system/lib/llvm-libc/LICENSE.TXT"),
    ("libc++", "Apache-2.0 WITH LLVM-exception", "system/lib/libcxx/LICENSE.TXT"),
    ("libc++abi", "Apache-2.0 WITH LLVM-exception", "system/lib/libcxxabi/LICENSE.TXT"),
    ("libunwind", "Apache-2.0 WITH LLVM-exception", "system/lib/libunwind/LICENSE.TXT"),
    ("compiler-rt", "Apache-2.0 WITH LLVM-exception", "system/lib/compiler-rt/LICENSE.TXT"),
    ("mimalloc, the allocator", "MIT", "system/lib/mimalloc/LICENSE"),
];

pub fn text(build: &Build) -> Outcome<String> {
    let id = id(build)?;
    let top = build.kernel.join("..");
    let mut parts = vec![
        Part {
            name: format!("Open CASCADE Technology {} ({})", version(build)?, build.occt_version()?),
            licence: "LGPL-2.1-only WITH OCCT-exception-1.0".into(),
            texts: vec![top.join("licenses/LGPL-2.1.txt"), top.join("licenses/OCCT-LGPL-exception.txt")],
        },
        Part {
            name: "NuoCAD's kernel (the folder kernel/ of NuoCAD), with what it takes from others".into(),
            licence: "MIT OR Apache-2.0; its crate geom-solidcore Apache-2.0 alone".into(),
            texts: ["NOTICE", "LICENSE-MIT", "LICENSE-APACHE"].iter().map(|f| build.kernel.join(f)).collect(),
        },
    ];
    parts.extend(crates(build)?);
    let library = PathBuf::from(output(Command::new("rustc").args(["--print", "sysroot"]))?.trim()).join("share/doc/rust/COPYRIGHT-library.html");
    parts.push(Part {
        name: format!("Rust's standard library, of {}", output(Command::new("rustc").arg("--version"))?.trim()),
        licence: "MIT OR Apache-2.0, and those of the crates in it, which its list names".into(),
        texts: vec![library],
    });
    let emscripten = output(Command::new("em-config").arg("EMSCRIPTEN_ROOT"))?;
    for (name, licence, file) in RUNTIME {
        parts.push(Part {
            name: format!("{name}, of Emscripten {}", build.emscripten()?),
            licence: (*licence).into(),
            texts: vec![Path::new(emscripten.trim()).join(file)],
        });
    }

    let mut out = format!(
        "What is in nuocad-kernel.wasm and nuocad-kernel.js, module {id}\n\n\
         This module contains Open CASCADE Technology, a library that is licensed under the GNU Lesser General Public License,\n\
         version 2.1, with Open CASCADE's exception. Both texts are below. You may change the library and build the module\n\
         again with it, and you may take the module apart to find faults in such changes. The archive\n\
         nuocad-kernel-{id}-source.tar.gz, offered in the same place as this module, holds all that takes: the library's\n\
         source, the changes NuoCAD builds it with, the kernel's own source, the crates and the build scripts. Its\n\
         BUILDING.md says how.\n\n"
    );
    for (i, part) in parts.iter().enumerate() {
        let _ = writeln!(out, "{:3}. {}\n     {}", i + 1, part.name, part.licence);
    }
    // One text is printed once, for all that have it.
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    for (i, part) in parts.iter().enumerate() {
        let _ = write!(out, "\n{}\n{}. {}\n{}\n", "=".repeat(100), i + 1, part.name, "=".repeat(100));
        for file in &part.texts {
            let mut text = read(file)?;
            if file.extension().is_some_and(|x| x == "html") {
                text = plain(&text);
            }
            let text = text.trim_end().to_string();
            match seen.get(&text) {
                Some(n) => {
                    let _ = write!(out, "\n{}: the same text as under {n}.\n", file.file_name().unwrap_or_default().to_string_lossy());
                }
                None => {
                    let _ = write!(out, "\n{text}\n");
                    seen.insert(text, i + 1);
                }
            }
        }
    }
    Ok(out)
}

/// OCCT's own number, as its headers say it.
fn version(build: &Build) -> Outcome<String> {
    let text = read(&build.installed()?.join("include/opencascade/Standard_Version.hxx"))?;
    let number = text.lines().find_map(|l| l.trim().strip_prefix("#define OCC_VERSION_COMPLETE")).ok_or("OCCT's headers name no version")?;
    Ok(number.trim().trim_matches('"').to_string())
}

/// The crates of others in the module: what `nuocad-kernel-wasm` needs to run, without what only builds it.
fn crates(build: &Build) -> Outcome<Vec<Part>> {
    let target = "wasm32-unknown-emscripten";
    let list = output(Command::new("cargo").current_dir(&build.kernel).args([
        "tree",
        "-q",
        "--locked",
        "-p",
        "nuocad-kernel-wasm",
        "--target",
        target,
        "-e",
        "normal,no-proc-macro",
        "--prefix",
        "none",
        "--no-dedupe",
        "-f",
        "{p}",
    ]))?;
    let mut linked: Vec<(String, String)> = list
        .lines()
        .filter(|l| !l.contains(" (/"))
        .filter_map(|l| {
            let mut words = l.split_whitespace();
            Some((words.next()?.to_string(), words.next()?.trim_start_matches('v').to_string()))
        })
        .collect();
    linked.sort();
    linked.dedup();
    let metadata: Value = serde_json::from_str(&output(Command::new("cargo").current_dir(&build.kernel).args([
        "metadata",
        "-q",
        "--locked",
        "--format-version",
        "1",
        "--filter-platform",
        target,
    ]))?)
    .map_err(|e| e.to_string())?;
    let packages = metadata["packages"].as_array().ok_or("cargo metadata names no packages")?;
    linked
        .into_iter()
        .map(|(name, version)| {
            let package = packages
                .iter()
                .find(|p| p["name"] == name.as_str() && p["version"] == version.as_str())
                .ok_or_else(|| format!("cargo metadata has no {name} {version}"))?;
            let folder = Path::new(package["manifest_path"].as_str().unwrap_or_default()).parent().ok_or("a crate without a folder")?.to_path_buf();
            let mut texts: Vec<PathBuf> = fs::read_dir(&folder)
                .map_err(|e| format!("{}: {e}", folder.display()))?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    p.is_file()
                        && ["LICEN", "COPYING", "UNLICEN", "NOTICE"]
                            .iter()
                            .any(|n| p.file_name().unwrap_or_default().to_string_lossy().to_uppercase().starts_with(n))
                })
                .collect();
            texts.sort();
            if texts.is_empty() {
                return Err(format!("the crate {name} {version} carries no licence text: add one to the list by hand"));
            }
            Ok(Part { name: format!("{name} {version}, a Rust crate"), licence: package["license"].as_str().unwrap_or("see its text").into(), texts })
        })
        .collect()
}

/// A page's text: Rust gives the list of its library's licences as one.
fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    let mut hidden = false;
    let mut name = String::new();
    for c in html.chars() {
        match c {
            '<' => {
                tag = true;
                name.clear();
            }
            '>' if tag => {
                tag = false;
                match name.split_whitespace().next().unwrap_or("") {
                    "style" | "script" => hidden = true,
                    "/style" | "/script" => hidden = false,
                    _ => {}
                }
            }
            _ if tag => name.push(c),
            _ if !hidden => out.push(c),
            _ => {}
        }
    }
    let out = out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").replace("&amp;", "&");
    // Lines that held only tags are left empty: one of a run stays.
    let mut lines: Vec<&str> = Vec::new();
    for line in out.lines().map(str::trim_end) {
        if !(line.trim().is_empty() && lines.last().is_none_or(|l| l.trim().is_empty())) {
            lines.push(line);
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::plain;

    #[test]
    fn a_page_is_read_as_its_text() {
        assert_eq!(plain("<html><style>a{}</style>\n\n\n<p>one &lt;two&gt; &amp;lt;</p>\n<pre>  x</pre>"), "one <two> &lt;\n  x");
    }
}
