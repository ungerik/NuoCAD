// Where the kernel module's WebAssembly file is. As with the sketch solver's (src/sketch/solver-file.ts), a bundler that
// meets this expression copies the file beside what it writes and puts its address here. From the sources it is the file
// itself, which scripts/kernel/fetch.sh gets or scripts/kernel/dev.sh builds.
export const KERNEL_FILE = new URL("../../kernel/build/module/nuocad-kernel.wasm", import.meta.url);
