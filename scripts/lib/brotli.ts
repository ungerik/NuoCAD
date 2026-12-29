// Writes <file>.br beside a file: Brotli at its highest level, for a web server that sends a file's compressed copy
// as it is (scripts/build-release.sh, docs/deploy.md "What the host serves").
//
//   bun scripts/lib/brotli.ts <file>
//
// The kernel module's 23 MB take half a minute at this level and change only with its sources, so the result is kept by the
// file's hash in node_modules/.cache/. Kept or new, it is written only once it decompresses to the file's own bytes.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

const file = process.argv[2];
if (!file) {
  console.error("usage: bun scripts/lib/brotli.ts <file>");
  process.exit(2);
}
const bytes = readFileSync(file);

/** Level 11 with a 16 MB window: the most a browser's `Content-Encoding: br` allows for both. */
function compress(): Buffer {
  const { BROTLI_PARAM_QUALITY, BROTLI_MAX_QUALITY, BROTLI_PARAM_LGWIN, BROTLI_MAX_WINDOW_BITS, BROTLI_PARAM_SIZE_HINT } = constants;
  return brotliCompressSync(bytes, {
    params: { [BROTLI_PARAM_QUALITY]: BROTLI_MAX_QUALITY, [BROTLI_PARAM_LGWIN]: BROTLI_MAX_WINDOW_BITS, [BROTLI_PARAM_SIZE_HINT]: bytes.length },
  });
}

function restores(compressed: Buffer): boolean {
  try {
    return brotliDecompressSync(compressed).equals(bytes);
  } catch {
    return false;
  }
}

const kept = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../node_modules/.cache/nuocad-brotli",
  `${createHash("sha256").update(bytes).digest("hex")}.br`,
);
const earlier = existsSync(kept) ? readFileSync(kept) : undefined;
const usable = earlier !== undefined && restores(earlier);
const compressed = usable ? earlier : compress();
if (!usable) {
  if (!restores(compressed)) {
    console.error(`${file}: its Brotli copy does not decompress to the same bytes`);
    process.exit(1);
  }
  // Renamed into place, so a build beside this one never reads half a file.
  mkdirSync(dirname(kept), { recursive: true });
  const part = `${kept}.${process.pid}`;
  writeFileSync(part, compressed);
  renameSync(part, kept);
}
writeFileSync(`${file}.br`, compressed);
