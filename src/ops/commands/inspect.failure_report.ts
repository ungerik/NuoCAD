// inspect.failure_report (NuoCAD's own): what the geometry kernel says of a step or a change it could not build, and the
// file that reports it. Nothing leaves the computer by itself (plugins/nuocad/PRIVACY.md): a person saves the file in the
// app (src/ui/failureReport.ts) or an agent through this read, and passes it on or not.

import type { KernelRecord } from "../failures.js";
import { badParams, fail, ok } from "../errors.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, flag, type Infer, nullable, object, optional, string, text } from "../schema.js";

const ID = "inspect.failure_report";

const result = object({
  failures: array(
    object({
      step: nullable(string("the step that failed; null for the change or read that was refused last, which is no step")),
      command: string("its command"),
      what: string("what went wrong, as its error says it"),
      kernel: anyObject("the kernel's record: `kind` (refused: not tried; notBuilt: tried, and nothing sound came of it; crashed; outOfMemory; internal), the parts of the bodies at fault, and what was tried and checked"),
    }),
    {},
    "what the kernel did not build: the change or read refused last, then the design's failed steps in order",
  ),
  step: nullable(string("the step `file` is of; null for the refused change, or when there is no file")),
  again: flag("whether the file holds one request to the kernel that fails again by itself; false for one that holds the whole design"),
  file: nullable(string("the report file's text (JSON); null when the kernel has built everything")),
});
type Found = Infer<typeof result>;
export type FailureReport = Omit<Found, "failures"> & { readonly failures: readonly (Omit<Found["failures"][number], "kernel"> & { readonly kernel: KernelRecord })[] };

export const inspectFailureReport = defineCommand({
  id: ID,
  own: true,
  effects: "read-only",
  summary:
    "What the geometry kernel says of the steps it could not build and of the change it refused last, and a report file of one of them, to report the fault with. NuoCAD sends it nowhere, and it holds the geometry or the whole design: ask the user before passing it on.",
  params: object({
    step: optional(nullable(text(200, "the failed step to report, by its id; absent or null: the change or read refused last, or the last failed step when none was"))),
    path: optional(nullable(text(1000, EXPORT_PATH))),
  }),
  result,
  supported: ["path through the `file` tool of a host that writes files (nuocad-mcp): a .json file inside its directory"],
  read: ({ step, path }, { failures }) => {
    if (path != null) return fail(pathRefused(ID, path));
    const all = failures.list(), of = step != null ? all.find((f) => f.step === step) : (all.find((f) => f.step === null) ?? all.at(-1));
    if (step != null && !of) return fail(badParams(ID, "/step", all.some((f) => f.step) ? `a step the kernel did not build: ${all.flatMap((f) => f.step ?? []).slice(0, 20).join(", ")}` : "absent: the kernel has built every step", step));
    const report = of ? failures.report(of.step) : null;
    return ok({ failures: all.map((f) => ({ ...f, kernel: { ...f.kernel } })), step: of?.step ?? null, again: report?.again ?? false, file: report?.text ?? null });
  },
});
