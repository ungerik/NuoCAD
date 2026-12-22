/// <reference path="./version-file.d.ts" />
// NuoCAD's version, compiled in from the VERSION file at the repository's root (docs/release.md). Everything that shows
// or reports the version imports it from here. A build and the tests take the file through scripts/lib/viteVersion.ts;
// a command run from its source under bun reads it itself.
import text from "../VERSION" with { type: "text" };

/** The version, `X.Y.Z`, without a `v`. */
export const version: string = text.trim();
