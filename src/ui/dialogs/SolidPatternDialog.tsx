// The RECTANGULAR PATTERN and CIRCULAR PATTERN dialogs (solidPattern.ts has their fields and calls): bodies, features or faces,
// a direction or an axis picked in the view or the browser, a live preview, and OK. Rows and labels as upstream's
// (dialogs_dense.rs pattern_direction_group, dialogs.rs Kind::PatternCirc).

import { useEffect } from "react";
import { MAX_SOLID_INSTANCES, type PatternDistance, type DialogPatternCommand } from "../../ops/bodyPattern";
import { Input } from "../components/ui/index.js";
import { designNow, useStore } from "../store";
import { Chip, Frame, useApply } from "./Dialogs";
import { Alignment, Quantity, Section } from "./PatternDialog";
import { OriginButtons } from "./PlaneDialogs";
import { asType, hasObjects, objectNames, originAxisPick, PATTERN_DISTANCES, solidPatternCall, solidPatternIntent, usesCount, usesExtent, usesSpacing, withObjects, withRow, type PatternRowFields, type SolidPatternState } from "./solidPattern";

const patch = (p: Partial<SolidPatternState>) => useStore.getState().patchDialog(p as never);

const NOTE = { color: "var(--text_dim)", fontSize: 12, whiteSpace: "normal", maxWidth: 260 } as const;

/** A direction or the axis: a chip that takes the next click while it is active, and the origin's axes as buttons. */
function LineRow({ d, input, label, title, none }: { d: SolidPatternState; input: "dir1" | "dir2" | "axis"; label: string; title: string; none: string }) {
  const pick = d[input];
  return (
    <>
      <span className="lbl">{label}</span>
      <Chip text={pick?.label ?? none} filled={pick !== null} active={d.active === input} title={title} onClear={() => patch({ [input]: null, active: input })} onActivate={() => patch({ active: input })} />
      {d.active === input && <OriginButtons names={["X", "Y", "Z"]} what="axis" pick={(n) => patch(originAxisPick(d, n as "X" | "Y" | "Z") as Partial<SolidPatternState>)} />}
    </>
  );
}

function Text({ label, value, title, onChange, numeric = true }: { label: string; value: string; title: string; onChange: (v: string) => void; numeric?: boolean }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric={numeric} type="text" aria-label={label} value={value} title={title} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.target.select()} />
    </>
  );
}

function Check({ label, checked, title, onChange }: { label: string; checked: boolean; title: string; onChange: (v: boolean) => void }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <input type="checkbox" aria-label={label} checked={checked} title={title} style={{ justifySelf: "start" }} onChange={(e) => onChange(e.target.checked)} />
    </>
  );
}

function AlignmentRow({ d, k }: { d: SolidPatternState; k: 0 | 1 }) {
  const row = d.rows[k];
  return <Alignment label={k === 0 ? "Alignment" : "Alignment 2"} flip={row.flip} centered={row.centered} onFlip={() => patch(withRow(d, k, { flip: !row.flip }))} onCenter={() => patch(withRow(d, k, { centered: !row.centered }))} />;
}

/** One direction: its pick, its Distance Type, the values that type takes, and its alignment. */
function Direction({ d, k }: { d: SolidPatternState; k: 0 | 1 }) {
  const row = d.rows[k], n = k === 0 ? "" : " 2";
  const set = (p: Partial<PatternRowFields>) => patch(withRow(d, k, p));
  const pick = k === 0 ? d.dir1 : d.dir2;
  return (
    <>
      <Section title={`Direction ${k + 1}`} />
      <LineRow d={d} input={k === 0 ? "dir1" : "dir2"} label={`Direction${n}`} none={k === 0 ? "Select" : "None"} title={`click a straight edge or a sketch line in the viewport, or an axis of the origin${k === 0 ? "" : " (optional: a second direction makes a grid)"}`} />
      {(k === 0 || pick) && (
        <>
          <span className="lbl">{`Distance Type${n}`}</span>
          <select aria-label={`Distance Type${n}`} value={row.distance} title="which values set this direction; the others are worked out" onChange={(e) => set({ distance: e.target.value as PatternDistance })}>
            {PATTERN_DISTANCES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          {usesCount(row.distance) && <Quantity label={`Quantity${n}`} value={row.count} min={1} max={MAX_SOLID_INSTANCES} onChange={(count) => set({ count })} autoFocus={k === 0} />}
          {usesSpacing(row.distance) && <Text label={`Pitch${n}`} value={row.spacing} title="from one to the next" onChange={(spacing) => set({ spacing })} />}
          {usesExtent(row.distance) && (row.distance === "count_total"
            ? <Text label={`Total Length${n}`} value={row.extent} title="the length over everything, the bodies' own width included" onChange={(extent) => set({ extent })} />
            : <Text label={`Extent${n}`} value={row.extent} title="from the first to the last; with Center half of it on each side" onChange={(extent) => set({ extent })} />)}
          {row.distance === "count_list" && <Text label={`Spacing List${n}`} numeric={false} value={row.list} title="The gaps from each copy to the next, separated by semicolons. They are used in turn, then from the start again." onChange={(list) => set({ list })} />}
          {row.distance === "spacing_extent" && <Check label={`Copy at the end${n}`} checked={row.atEnd} title="one more copy at the end of the extent when the pitch does not divide it" onChange={(atEnd) => set({ atEnd })} />}
          <AlignmentRow d={d} k={k} />
        </>
      )}
    </>
  );
}

export function SolidPatternDialog({ d }: { d: SolidPatternState }) {
  const s = useStore.getState();
  const call = solidPatternCall(d), round = d.command === "solid.pattern.circular", ofFaces = d.objects === "faces";
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && hasObjects(d) ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, solidPatternIntent(d));
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title={`${d.editing ? "EDIT " : ""}${round ? "CIRCULAR" : "RECTANGULAR"} PATTERN`} ok={ok}>
      <span className="lbl">Type</span>
      <select aria-label="Type" value={d.command} disabled={d.editing !== undefined} title={d.editing ? "a pattern keeps its type: make a new one instead" : "rows and grids, or copies about an axis"} onChange={(e) => patch(asType(d, e.target.value as DialogPatternCommand))}>
        <option value="solid.pattern.rectangular">Rectangular</option>
        <option value="solid.pattern.circular">Circular</option>
      </select>
      <span className="lbl">Object Type</span>
      <select
        aria-label="Object Type"
        value={d.objects}
        disabled={d.editing !== undefined}
        title={d.editing ? "a pattern keeps what it copies: make a new one instead" : "Bodies: solid shapes, picked in the view or the Browser; each is copied whole.\nFeatures: steps of the History, such as an extrude or a hole, picked in the History or on a face they made; the step is repeated.\nFaces: the faces of a pocket, hole or boss, picked in the view; it is cut from or joined to their body again."}
        onChange={(e) => patch(withObjects(d, e.target.value as SolidPatternState["objects"]))}
      >
        <option value="bodies">Bodies</option>
        <option value="features">Features</option>
        <option value="faces">Faces</option>
      </select>
      <span className="lbl">{{ bodies: "Objects", features: "Features", faces: "Faces" }[d.objects]}</span>
      {ofFaces ? (
        <>
          <Chip text={d.faces.length ? `${d.faces.length} selected` : "Select"} filled={d.faces.length > 0} active={d.active === "objects"} title="the faces of a pocket, hole or boss: click them in the viewport (click again to remove)" onClear={() => patch({ faces: [], active: "objects" })} onActivate={() => patch({ active: "objects" })} />
          <span className="full" style={NOTE}>
            Pick the faces of a pocket, hole or boss: each copy is cut from or joined to their body.
          </span>
        </>
      ) : d.objects === "features" ? (
        <Chip text={objectNames(d) || "Select"} filled={d.features.length > 0} active={d.active === "objects"} title="the features to repeat: click steps in the History or the Browser (Ctrl-click to remove), or a face they made in the viewport (click again to remove)" onClear={() => patch({ features: [], active: "objects" })} onActivate={() => patch({ active: "objects" })} />
      ) : (
        <Chip text={d.bodies.length ? d.bodies.join(", ") : "Select"} filled={d.bodies.length > 0} active={d.active === "objects"} title="the bodies to copy: click them in the viewport or the browser (click again to remove)" onClear={() => patch({ bodies: [], active: "objects" })} onActivate={() => patch({ active: "objects" })} />
      )}
      {round ? (
        <>
          <LineRow d={d} input="axis" label="Axis" none="Select" title="click a straight or circular edge, a round face, a sketch line or a construction axis in the viewport, or an axis of the origin" />
          <Quantity label="Quantity" value={d.rows[0].count} min={1} max={MAX_SOLID_INSTANCES} onChange={(count) => patch(withRow(d, 0, { count }))} autoFocus />
          <Text label="Total angle" value={d.angle} title="360 deg spreads the copies over the whole circle; less runs from the first to the last" onChange={(angle) => patch({ angle })} />
          <AlignmentRow d={d} k={0} />
        </>
      ) : (
        <>
          <Direction d={d} k={0} />
          <Direction d={d} k={1} />
        </>
      )}
      {!ofFaces && (
        <>
          <Section title="Options" />
          <Check label="Join bodies if possible" checked={d.join} title="join the bodies and their copies where they touch or overlap" onChange={(join) => patch({ join })} />
          <Text label="Instances to skip" numeric={false} value={d.skip} title="the copies to leave out, such as 2, 5: 1 is the original, 2 the first copy. In a grid 3.2 is the third along the first direction, second along the other." onChange={(skip) => patch({ skip })} />
        </>
      )}
      <span className="full" style={NOTE}>
        Counts include the original. Center balances copies; Flip chooses the extra side for even totals.
      </span>
    </Frame>
  );
}
