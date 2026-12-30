// The start function that Emscripten writes beside the module (kernel/build/module), which is no part of the repository.
declare module "*/nuocad-kernel.js" {
  const start: (options?: object) => Promise<unknown>;
  export default start;
}
