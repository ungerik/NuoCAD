// The viewport's status item while a section is on show (upstream viewport_status.rs and viewport_details.rs): where its
// first plane cuts. A click opens a card that changes it there: each change is one command. × hides the section's planes,
// which stay in the browser's Analysis folder.

import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Button, Input } from "../components/ui/index.js";
import type { SavedSection, SectionPlane } from "../../ops/section";
import { useStore } from "../store";
import { editFromCard, editOnCard, showAnalysis, typeOnCard } from "./actions";
import { CARD_AXES, sectionCard, sectionSetting, type SectionCard } from "./card";
import { mm, savedOf, short } from "./dialog";

const NONE: readonly SavedSection[] = [];

/** Whether the card is open. Esc closes it from the view too (keys.ts). */
const useCard = create<{ open: boolean }>(() => ({ open: false }));
const setOpen = (open: boolean) => useCard.setState({ open });
/** Closes the card; whether it was open. */
export function closeSectionCard(): boolean {
  const { open } = useCard.getState();
  if (open) setOpen(false);
  return open;
}

export function SectionStatus() {
  const plane = useStore((s) => s.snapshot?.state.section?.planes.find((c) => !c.hidden));
  const off = useStore((s) => s.dialog !== null || s.replay !== null);
  const open = useCard((c) => c.open);
  // A dialog has the plane from here on; closed for good, so the card does not come back with the dialog's end.
  const shown = plane !== undefined && !off;
  useEffect(() => void (shown || setOpen(false)), [shown]);
  useEffect(() => () => setOpen(false), []);
  if (!plane) return null;
  return (
    <div className="section-status" role="status" aria-label="Section Analysis" onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      {open && shown && <Card c={plane} close={() => setOpen(false)} />}
      <Button variant="unstyled" size="unstyled" className="what" disabled={off} title="Change where the section cuts" aria-expanded={open && shown} onClick={() => setOpen(!open)}>
        Section {sectionSetting(plane)}
      </Button>
      <Button variant="unstyled" size="unstyled" className="off" disabled={off} title="Hide the section view (its planes stay in the browser)" aria-label="Hide the section view" onClick={() => void showAnalysis(false)}>
        ×
      </Button>
    </div>
  );
}

function Card({ c, close }: { readonly c: SectionPlane; readonly close: () => void }) {
  const section = useStore((s) => s.snapshot?.state.section), hatch = section?.hatch ?? true;
  const saved = useStore((s) => s.snapshot?.state.savedSections ?? NONE);
  const v = sectionCard(c);
  return (
    <div
      className="section-card"
      role="group"
      aria-label="The section's plane"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        close();
      }}
    >
      <span className="caption">{savedOf(saved, c, section)?.name ?? `Section ${c.id}`}</span>
      <span>Plane</span>
      <span className="seg" role="group" aria-label="Plane">
        {CARD_AXES.map((name, i) => (
          <Button key={name} variant="unstyled" size="unstyled" aria-pressed={v.axis === i} title={`the ${["YZ", "XZ", "XY"][i]} plane, at the same distance`} onClick={() => void editOnCard(c.id, { axis: i as SectionCard["axis"] })}>
            {name}
          </Button>
        ))}
      </span>
      <Field id={c.id} at="distance" label="Distance" value={mm(v.distance)} focus />
      <Field id={c.id} at="x" label="X Angle" value={`${short(v.x)} deg`} />
      <Field id={c.id} at="y" label="Y Angle" value={`${short(v.y)} deg`} />
      <span>Flip</span>
      <input type="checkbox" aria-label="Flip" title="hide the other side of the plane" checked={v.flip} onChange={(e) => void editOnCard(c.id, { flip: e.target.checked })} />
      <span>Hatch lines</span>
      <input type="checkbox" aria-label="Hatch lines" checked={hatch} onChange={(e) => void editOnCard(c.id, { hatch: e.target.checked })} />
      {v.thickness !== null && <Field id={c.id} at="thickness" label="Thickness" value={mm(v.thickness)} />}
      <Button variant="unstyled" size="unstyled" className="edit" onClick={() => void editFromCard(c.id)}>
        Edit Section Analysis
      </Button>
    </div>
  );
}

/** A number of the plane: what is typed counts at Enter or when the field is left, as one change. */
function Field({ id, at, label, value, focus = false }: { readonly id: number; readonly at: "distance" | "x" | "y" | "thickness"; readonly label: string; readonly value: string; readonly focus?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  // Enter is followed by leaving the field: what was typed is taken once.
  const taken = useRef(false);
  const take = () => {
    if (typed === null || taken.current) return;
    taken.current = true;
    if (typed.trim() === value) return setTyped(null);
    void typeOnCard(id, at, label, typed).finally(() => setTyped((now) => (now === typed ? null : now)));
  };
  return (
    <>
      <span>{label}</span>
      <Input
        unstyled
        numeric
        type="text"
        autoFocus={focus}
        aria-label={label}
        value={typed ?? value}
        onChange={(e) => {
          taken.current = false;
          setTyped(e.target.value);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={take}
        onKeyDown={(e) => {
          if (e.key === "Enter") take();
        }}
      />
    </>
  );
}
