// Where the sketch solver's WebAssembly file is. A bundler that meets this expression copies the file beside what it writes
// and puts its address here: Vite does so for the app, and the package's build (vite.lib.config.ts) for the package, whose
// host's bundler does it again. From the sources it is the file itself, which scripts/kernel/sketch-file.sh gets.
export const SOLVER_FILE = new URL("../../kernel/build/sketch/nuocad-sketch.wasm", import.meta.url);
