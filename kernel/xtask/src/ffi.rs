//! The Rust declarations of the shim's C interface, written from its header, so that the two cannot drift apart.

use crate::{Outcome, build::read};
use std::fmt::Write;
use std::fs;
use std::path::Path;

pub fn write(check: bool) -> Outcome {
    let kernel = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or("xtask has no parent folder")?;
    let made = declarations(&read(&kernel.join("occt/shim/nk.h"))?)?;
    let at = kernel.join("occt/src/ffi.rs");
    if !check {
        return fs::write(&at, made).map_err(|e| format!("{}: {e}", at.display()));
    }
    if read(&at)? == made { Ok(()) } else { Err("kernel/occt/src/ffi.rs is out of date: cargo run -p xtask -- ffi".into()) }
}

fn declarations(header: &str) -> Outcome<String> {
    let mut out = String::from(
        "// Written by `cargo run -p xtask -- ffi` from kernel/occt/shim/nk.h. Do not edit.\n// SPDX-License-Identifier: MIT OR Apache-2.0\n#![allow(non_camel_case_types, dead_code)]\n\nuse std::ffi::{c_char, c_int};\n\n",
    );
    let text = without_comments(header)?;
    let mut code = String::new();
    let mut in_cplusplus = false;
    for line in text.lines() {
        let line = line.trim();
        match line {
            "#ifdef __cplusplus" => in_cplusplus = true,
            "#endif" => in_cplusplus = false,
            _ if in_cplusplus => {}
            _ => {
                if let Some(rest) = line.strip_prefix("#define ") {
                    if let Some((name, value)) = rest.split_once(' ') {
                        writeln!(out, "pub const {name}: c_int = {};", value.trim()).map_err(|e| e.to_string())?;
                    }
                } else if !line.starts_with('#') {
                    code.push_str(line);
                    code.push(' ');
                }
            }
        }
    }
    let mut functions = String::new();
    let mut rest = code.trim();
    while !rest.is_empty() {
        // A struct's body holds semicolons of its own.
        let end = match (rest.find('{'), rest.find(';')) {
            (Some(open), Some(semi)) if open < semi => {
                let close = rest.find('}').ok_or("a `{` without its `}`")?;
                close + rest[close..].find(';').ok_or("a struct without its `;`")?
            }
            (_, Some(semi)) => semi,
            _ => return Err(format!("no `;` after `{rest}`")),
        };
        let (one, more) = rest.split_at(end);
        rest = more[1..].trim_start();
        if let Some(body) = one.strip_prefix("typedef struct ") {
            out.push_str(&structure(body)?);
        } else {
            functions.push_str(&function(one)?);
        }
    }
    write!(out, "\nunsafe extern \"C\" {{\n{functions}}}\n").map_err(|e| e.to_string())?;
    Ok(out)
}

fn without_comments(text: &str) -> Outcome<String> {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("/*") {
        out.push_str(&rest[..start]);
        let end = rest[start..].find("*/").ok_or("a comment without its end")?;
        rest = &rest[start + end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

fn structure(body: &str) -> Outcome<String> {
    let Some((name, fields)) = body.split_once('{') else {
        let name = body.split_whitespace().next().ok_or("a struct without a name")?;
        return Ok(format!("#[repr(C)]\npub struct {name} {{\n    _opaque: [u8; 0],\n}}\n"));
    };
    let mut out = format!("#[repr(C)]\n#[derive(Clone, Copy, Debug, Default)]\npub struct {} {{\n", name.trim());
    for field in fields.split('}').next().unwrap_or("").split(';').map(str::trim).filter(|f| !f.is_empty()) {
        let (kind, name) = typed(field)?;
        match name.split_once('[') {
            Some((name, size)) => out.push_str(&format!("    pub {name}: [{kind}; {}],\n", size.trim_end_matches(']'))),
            None => out.push_str(&format!("    pub {name}: {kind},\n")),
        }
    }
    Ok(out + "}\n")
}

fn function(text: &str) -> Outcome<String> {
    let (head, tail) = text.split_once('(').ok_or_else(|| format!("not a function: `{text}`"))?;
    let (result, name) = typed(head)?;
    let arguments = tail.trim_end().trim_end_matches(')').trim();
    let mut list = Vec::new();
    if arguments != "void" {
        for argument in arguments.split(',') {
            let (kind, name) = typed(argument)?;
            list.push(format!("{name}: {kind}"));
        }
    }
    let result = if result == "()" { String::new() } else { format!(" -> {result}") };
    Ok(format!("    pub fn {name}({}){result};\n", list.join(", ")))
}

/// `const nk_shape* const* args` as its Rust type and its name.
fn typed(text: &str) -> Outcome<(String, String)> {
    let text = text.trim();
    let cut = text.rfind([' ', '*']).ok_or_else(|| format!("no name in `{text}`"))? + 1;
    let (kind, name) = text.split_at(cut);
    let mut parts = kind.split('*').map(str::trim);
    let first = parts.next().unwrap_or("");
    let (mut is_const, base) = first.strip_prefix("const ").map_or((false, first), |b| (true, b));
    let mut out = match base {
        "int" => "c_int".to_string(),
        "char" => "c_char".into(),
        "double" => "f64".into(),
        "float" => "f32".into(),
        "uint8_t" => "u8".into(),
        "uint32_t" => "u32".into(),
        "void" => "()".into(),
        b if b.starts_with("nk_") => b.into(),
        _ => return Err(format!("xtask ffi does not know the type `{base}` in `{text}`")),
    };
    // Each `*` makes a pointer to what stands before it, const where that is.
    for after in parts {
        out = format!("*{} {out}", if is_const { "const" } else { "mut" });
        is_const = after == "const";
    }
    Ok((out, name.trim().to_string()))
}
