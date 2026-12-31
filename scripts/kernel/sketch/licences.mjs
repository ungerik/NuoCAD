// The list that goes with the sketch solver's file: every library in it, its licence and its notices. Prints it.
//
//   node scripts/kernel/sketch/licences.mjs <name of the file>      (scripts/kernel/sketch-build.sh)

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../.."), KERNEL = path.join(ROOT, "kernel"), CRATE = path.join(KERNEL, "wasm-sketch");
const TARGET = "wasm32-unknown-unknown", SOURCE = path.join(KERNEL, "build/solidcraft");
const id = process.argv[2];
if (!/^[0-9a-f]{16}$/.test(id ?? "")) {
  console.error("usage: node scripts/kernel/sketch/licences.mjs <the file's name, 16 hex digits>");
  process.exit(2);
}
/** @param {string} program @param {string[]} args */
const run = (program, args) => execFileSync(program, args, { cwd: CRATE, encoding: "utf8", maxBuffer: 1 << 28 });
const own = ["NOTICE", "LICENSE-MIT", "LICENSE-APACHE"].map((f) => path.join(KERNEL, f));
/** The files with licences and notices in a folder. */
const textsIn = (folder) => readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && /^(?:LICEN[CS]E|COPYING|UNLICENSE|NOTICE)/i.test(e.name) && !/BRAND/.test(e.name)).map((e) => path.join(folder, e.name)).sort();
/** A crate's texts: its own, or those of the workspace it is in. */
function textsOf(folder) {
  for (let at = folder; at !== path.dirname(at) && at !== path.dirname(SOURCE); at = path.dirname(at)) {
    const found = textsIn(at);
    if (found.length) return found;
    if (existsSync(path.join(at, "Cargo.lock"))) break;
  }
  return [];
}

// What the file is linked from, without what only builds it.
const linked = new Set(run("cargo", ["tree", "-q", "--locked", "-p", "nuocad-kernel-wasm-sketch", "--target", TARGET, "-e", "normal,no-proc-macro", "--prefix", "none", "--no-dedupe", "-f", "{p}"])
  .split("\n").filter(Boolean).map((line) => line.split(" ").slice(0, 2).join(" ")));
const packages = JSON.parse(run("cargo", ["metadata", "-q", "--locked", "--format-version", "1", "--filter-platform", TARGET])).packages;
const parts = [];
const mine = [];
for (const p of [...packages].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
  if (!linked.has(`${p.name} v${p.version}`)) continue;
  linked.delete(`${p.name} v${p.version}`);
  const folder = path.dirname(p.manifest_path);
  const upstream = folder.startsWith(SOURCE + path.sep);
  if (!upstream && folder.startsWith(KERNEL + path.sep)) {
    mine.push(p.name);
    continue;
  }
  const texts = textsOf(folder);
  if (!texts.length) throw new Error(`the crate ${p.name} ${p.version} carries no licence text: add one to this list by hand`);
  const from = !upstream ? "a Rust crate" : folder.startsWith(path.join(SOURCE, "solidcore") + path.sep) ? "a crate of solidcore, solidcraft's geometry kernel" : "a crate of solidcraft";
  parts.push({ name: `${p.name} ${p.version}, ${from}`, licence: p.license ?? "see its text", texts });
}
if (linked.size) throw new Error(`cargo metadata does not have ${[...linked].join(", ")}`);
parts.unshift({ name: `NuoCAD's own crates (the folder kernel/ of NuoCAD): ${mine.join(", ")}`, licence: "MIT OR Apache-2.0", texts: own });
const rust = path.join(run("rustc", ["--print", "sysroot"]).trim(), "share/doc/rust/COPYRIGHT-library.html");
parts.push({ name: `Rust's standard library, of ${run("rustc", ["--version"]).trim()}`, licence: "MIT OR Apache-2.0, and those of the crates in it, which its list names", texts: [rust] });

// One text is printed once, for all that have it. Two that differ only in spaces, line ends, quotes and
// http or https are one.
const seen = new Map();
/** A licence's text, or where in the list it already stands. @param {string} name @param {string} text @param {string} here */
function once(name, text, here) {
  const words = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\bhttp:/g, "https:").replace(/\s+/g, " ").trim();
  const at = seen.get(words);
  if (at) return `${name}: the same text as under ${at}.`;
  seen.set(words, here);
  return text;
}
const signs = (text) => text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&nbsp;", " ").replaceAll("&amp;", "&");
/**
 * The text of the page Rust gives its library's licences as. It holds one text for every crate, the same few hundreds of
 * times over (2.5 MB).
 */
function plain(html, here) {
  let crate = here;
  return html.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, "").split(/(<h3>[\s\S]*?<\/h3>|<summary>[\s\S]*?<\/summary>\s*<pre>[\s\S]*?<\/pre>)/)
    .map((piece) => {
      const text = (/** @type {string} */ part) => signs(part.replace(/<[^>]*>/g, ""));
      const licence = /^<summary>([\s\S]*?)<\/summary>\s*<pre>([\s\S]*?)<\/pre>$/.exec(piece);
      if (licence) return `\n${once(text(licence[1]).trim(), text(licence[2]).replace(/^\n+/, "").trimEnd(), crate)}\n`;
      if (piece.startsWith("<h3>")) crate = `${here}, ${text(piece).replace(/^\P{L}+/u, "").trim()}`;
      // Lines that held only tags are left empty: one of a run stays.
      return text(piece).split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n");
    }).join("").replace(/\n{3,}/g, "\n\n").trim();
}

const out = [
  `What is in nuocad-sketch.wasm, sketch solver ${id}`,
  "",
  "The file is the sketch solver of solidcraft (https://github.com/tangency-labs/solidcraft), with the changes that patches in",
  "the folder kernel/sketch/patches of NuoCAD (https://github.com/ungerik/NuoCAD) make, if there are any, behind NuoCAD's own",
  "requests. Its parts:",
  "",
  ...parts.map((p, i) => `${String(i + 1).padStart(3)}. ${p.name}\n     ${p.licence}`),
];
parts.forEach((part, i) => {
  const line = "=".repeat(100);
  out.push("", line, `${i + 1}. ${part.name}`, line);
  for (const file of part.texts) {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    out.push("", file.endsWith(".html") ? plain(text, String(i + 1)) : once(path.basename(file), text.trimEnd(), String(i + 1)));
  }
});
console.log(out.join("\n"));
