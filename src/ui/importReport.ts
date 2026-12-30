// What became of a solidcraft design opened with File › Open… (dialogs/ImportReportWindow.tsx): the features left out and
// those that came out different, shown once the converted design is there.

import { create } from "zustand";
import type { SolidcraftReport } from "../solidcraftImport/convert";

export const useImportReport = create<{ readonly shown: { readonly file: string; readonly report: SolidcraftReport } | null }>()(() => ({ shown: null }));

/** Shows the report of the design opened from `file`; nothing when everything was converted as it was. */
export function showImportReport(file: string, report: SolidcraftReport): void {
  useImportReport.setState({ shown: report.left_out.length || report.changed.length ? { file, report } : null });
}

export function closeImportReport(): void {
  useImportReport.setState({ shown: null });
}

/** The report as text, for Copy. */
export function reportText(file: string, r: SolidcraftReport): string {
  return [
    `${file}: ${r.converted} of ${r.features} solidcraft features converted (document format ${r.format})`,
    ...(r.left_out.length ? ["", "Left out:", ...r.left_out.map((x) => `- ${x.feature} (${x.type.replaceAll("_", " ")}): ${x.why}`)] : []),
    ...(r.changed.length ? ["", "Different:", ...r.changed.map((x) => `- ${x.feature}: ${x.what}`)] : []),
  ].join("\n");
}
