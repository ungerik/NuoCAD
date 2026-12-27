// Browser-safe storage barrel (exports types, templates, OPFS, GitHub, Dropbox, Google Drive, OneDrive, and S3).
// Node/Electron-only backends (`localFs.ts` and `git.ts`) are imported directly from `src/storage/localFs` and
// `src/storage/git` so browser bundles never pull in `node:fs` or `node:child_process`.

export * from "./types.js";
export * from "./templates.js";
export * from "./opfs.js";
export * from "./github.js";
export * from "./dropbox.js";
export * from "./gdrive.js";
export * from "./onedrive.js";
export * from "./s3.js";
