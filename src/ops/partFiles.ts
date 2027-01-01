// The names of the files components go into on their own (component.extract without a `path`), as upstream names part files:
// crates/engine/src/cmd/split_files.rs (file_stem, and split_all's numbering) and file/split_step.rs (sanitize_stem) at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md. Shared by
// the command and the server that writes the files, and free of anything of Node's.

/** The longest stem in bytes, which leaves room for a number and the extension in a file system's 255. */
const STEM_MAX_BYTES = 200;
/** Names Windows keeps for devices, whatever extension follows them. */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** A component's name as a file's, without the extension: what a file system refuses becomes `_`, characters nobody sees
 *  go, a long name is cut short, and a name Windows keeps for a device gets a `_` in front. */
export function partStem(name: string): string {
  let out = "", bytes = 0;
  for (const c of name.trim()) {
    const kept = /[/\\:*?"<>|]/.test(c) ? "_" : /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(c) ? "" : c;
    const size = new TextEncoder().encode(kept).length;
    if (bytes + size > STEM_MAX_BYTES) break;
    out += kept;
    bytes += size;
  }
  out = out.replace(/^[\s.]+|[\s.]+$/gu, "");
  if (!out) return "Untitled";
  return DEVICE.test(out) ? `_${out}` : out;
}

/** What a disk that ignores case and how an accent is written takes a file's name for. */
export const nameKey = (file: string): string => file.normalize("NFC").toLowerCase();

/** The file of a component called `name`: `Plate.nuocad`, then `Plate (2).nuocad`, … until `free` takes one. */
export function partFile(name: string, free: (file: string) => boolean): string {
  const stem = partStem(name);
  for (let n = 1; ; n++) {
    const file = `${stem}${n === 1 ? "" : ` (${n})`}.nuocad`;
    if (free(file)) return file;
  }
}
