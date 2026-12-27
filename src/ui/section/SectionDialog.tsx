// SECTION ANALYSIS (upstream dialogs.rs Kind::Section): the plane to cut on, its distance and angles, the side kept or a
// slice's thickness, and how the cut faces look. The view shows the cut as the fields change (shown.ts); Save lands it.

import { useEffect, useRef } from "react";
import { Button, Input } from "../components/ui/index.js";
import { Chip, Frame } from "../dialogs/Dialogs";
import { OriginButtons } from "../dialogs/PlaneDialogs";
import { useStore } from "../store";
import { applySection } from "./actions";
import { originBase, PICK_A_PLANE, plainField, sectionDialogCall, sectionFields, workedKey, type SectionDialogState, type SectionKeep } from "./dialog";
import { SavedSections } from "./SavedSections";
import { dialogPreview } from "./shown";

const KEEPS: readonly (readonly [SectionKeep, string, string])[] = [
  ["this", "This side", "hide what lies on the side the plane faces"],
  ["other", "Other side", "hide the side kept before"],
  ["slice", "Slice", "hide both sides, keeping a slab about the plane"],
];
const TIPS = {
  distance: "how far the cut moves into the part; negative the other way; drag the arrow in the view to set it",
  xAngle: "turns the plane about its own x axis; drag the red ring in the view to set it",
  yAngle: "turns the plane about its own y axis, as X Angle left it; drag the green ring in the view to set it",
  thickness: "how thick the slab kept about the plane is; 0: just the cut",
} as const;

/** Asks the runtime what the expressions typed come to, whenever they or the design's parameters change, and when the
 *  dialog goes on from another plane with the same texts. */
function useWorked(d: SectionDialogState): void {
  /** The revision the answers in the dialog are of. */
  const answered = useRef<number | undefined>(undefined);
  const revision = useStore((s) => s.snapshot?.state.revision);
  const typed = sectionFields(d).filter(([key, kind]) => d[key].trim() && plainField(d[key], kind) === null).map(([key, kind]) => [d[key].trim(), kind] as const);
  const asked = typed.every(([expression, kind]) => workedKey(expression, kind) in d.worked);
  useEffect(() => {
    let over = false;
    const s = useStore.getState();
    if (!typed.length || (asked && revision === answered.current)) return;
    void Promise.all(typed.map(async ([expression, kind]) => {
      const r = await s.read("expr.evaluate", { expression, kind });
      const v = r.ok ? (r.value as { ok?: boolean; value?: unknown }) : null;
      return [workedKey(expression, kind), v?.ok && typeof v.value === "number" ? v.value : null] as const;
    })).then((worked) => {
      if (over) return;
      answered.current = revision;
      s.patchDialog({ worked: Object.fromEntries(worked) });
    });
    return () => void (over = true);
  }, [revision, asked, JSON.stringify(typed)]);
}

export function SectionDialog({ d }: { d: SectionDialogState }) {
  const s = useStore.getState();
  useWorked(d);
  const saved = useStore((x) => x.snapshot?.state.savedSections);
  const section = useStore((x) => x.snapshot?.state.section), planes = section?.planes.length ?? 0;
  const preview = useStore((x) => dialogPreview(x)?.why ?? null);
  const call = sectionDialogCall(d, saved ?? [], section), why = preview ?? (typeof call === "string" && call !== "" ? call : null);
  // A field that does not read, a plane the section can't take, or why Save is refused is said here; the view shows the section on show.
  useEffect(() => s.setDialogError(d.base ? why : null), [why, d]);
  const can = typeof call !== "string" && why === null;
  const field = (key: keyof typeof TIPS, label: string, focus = false) => (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" autoFocus={focus} aria-label={label} title={TIPS[key]} value={d[key]} onChange={(e) => s.patchDialog({ [key]: e.target.value, ...(key === "distance" || key === "thickness" ? {} : { pivot: null }) })} onFocus={(e) => e.target.select()} />
    </>
  );
  const check = (key: "hatch" | "showPlanes", label: string, title: string) => (
    <>
      <span className="lbl">{label}</span>
      <input type="checkbox" aria-label={label} title={title} checked={d[key]} style={{ justifySelf: "start" }} onChange={(e) => s.patchDialog({ [key]: e.target.checked })} />
    </>
  );
  return (
    <Frame title="SECTION ANALYSIS" className="section-dialog" ok={{ enabled: can, run: () => typeof call !== "string" && void applySection(d, call) }} okLabel="Save" cancelLabel={d.editing === null ? "Done" : "Cancel"}>
      <span className="lbl">Plane</span>
      <Chip text={d.base?.label ?? "Select"} filled={d.base !== null} active title={`${PICK_A_PLANE} in the viewport, or a plane in the browser`} onClear={() => s.patchDialog({ base: null, pivot: null })} />
      {!d.base && <OriginButtons names={["XY", "XZ", "YZ"]} what="plane" pick={(n) => s.patchDialog({ base: originBase(n as "XY" | "XZ" | "YZ"), pivot: null })} />}
      {d.base?.construction && <span className="hint full">Editing or deleting the construction plane leaves this cut where it is.</span>}
      {field("distance", "Distance", true)}
      {field("xAngle", "X Angle")}
      {field("yAngle", "Y Angle")}
      <span className="lbl">Keep</span>
      <div className="seg full" role="group" aria-label="Keep">
        {KEEPS.map(([keep, text, title]) => (
          <Button key={keep} variant="unstyled" size="unstyled" className="btn" aria-pressed={d.keep === keep} title={title} onClick={() => s.patchDialog({ keep })}>
            {text}
          </Button>
        ))}
      </div>
      {d.keep === "slice" && field("thickness", "Thickness")}
      {check("hatch", "Hatch lines", "hatch the cut faces, each part its own way; off: in the part's own colour")}
      {check("showPlanes", "Show Planes", "draw the plane being placed as a see-through square")}
      {d.editing !== null ? <span className="hint full">Edits one plane of the section: its other planes stay as they are.</span> : planes > 0 && <span className="hint full">The plane joins the section: what lies beyond any of its planes is hidden.</span>}
      <SavedSections />
    </Frame>
  );
}
