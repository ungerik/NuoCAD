// What the geometry kernel says of a step or a change it could not build (inspect.failure_report), for the window that
// shows it (dialogs/FailureReportWindow.tsx). Opened from Help › Kernel Failure Report… and from the menu of a step that
// failed. The file holds the geometry or the whole design, so NuoCAD sends it nowhere: whoever saved it passes it on.

import { create } from "zustand";
import type { FailureReport } from "../ops/commands/inspect.failure_report";
import type { KernelRecord } from "../ops/failures";
import { errorText } from "../util/error";
import { saveExport } from "./file";
import { useStore } from "./store";

export const useFailureReport = create<{ readonly shown: FailureReport | null }>()(() => ({ shown: null }));

export const closeFailureReport = (): void => useFailureReport.setState({ shown: null });

/** Shows the report of `step`, or of the change that was refused last. */
export async function openFailureReport(step?: string): Promise<void> {
  const { read, say } = useStore.getState();
  const r = await read("inspect.failure_report", step === undefined ? {} : { step });
  if (!r.ok) return say(`Failure report: ${r.error.what}`, true);
  const shown = r.value as FailureReport;
  if (shown.file === null) return say("The geometry kernel has built everything it was asked to, so there is nothing to report");
  useFailureReport.setState({ shown });
}

const KINDS: Readonly<Record<KernelRecord["kind"], string>> = {
  refused: "Refused before it was tried",
  notBuilt: "Tried, without a sound result",
  stopped: "Stopped at its time limit",
  crashed: "The kernel crashed",
  outOfMemory: "Out of memory",
  internal: "A fault inside the kernel",
};

/** The record as rows of a name and what it says. */
export function recordRows(k: KernelRecord): readonly { readonly name: string; readonly says: readonly string[] }[] {
  const parts = (k.parts ?? []).map((p) => `${p.kind} ${p.role ?? p.index} of body ${p.input + 1} it was given`);
  return [
    { name: "What happened", says: [k.crash ? `${KINDS[k.kind]}: ${k.crash}` : KINDS[k.kind]] },
    { name: "Operation", says: k.operation ? [k.operation] : [] },
    { name: "At fault", says: [...(k.alerts ?? []), ...parts] },
    { name: "Tried", says: k.tried ?? [] },
    { name: "Checked", says: k.checks ?? [] },
    { name: "OpenCascade", says: [...(k.call ? [k.call] : []), ...(k.messages ?? [])] },
  ].filter((r) => r.says.length);
}

export async function saveFailureReport(r: FailureReport): Promise<void> {
  const { say } = useStore.getState();
  if (r.file === null) return;
  try {
    const saved = await saveExport("kernel-failure-report.json", new TextEncoder().encode(r.file), { description: "Kernel failure report", mime: "application/json", extensions: [".json"] });
    if (saved) say(`Saved ${saved.name}. It holds ${r.again ? "the geometry the kernel failed on" : "the design"}; NuoCAD sent it nowhere`);
  } catch (e) {
    say(`Failure report: ${errorText(e)}`, true);
  }
}
