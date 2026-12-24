// MOVE/COPY SKETCH ENTITIES, ported from ui-egui sketch_modify_ui.rs (rows and commands of Mod::Move) and the
// selection inputs of dialogs.rs at solidcraft b01cd951: Entities, Center, From and To (a click on an input makes it
// the one viewport clicks fill), X Distance, Y Distance, Angle and Create Copy, a live preview of the call, and OK; and
// from sketch_move_ui.rs rows (7e99baf300) Move Anchor with Anchor X and Anchor Y. In a 3D sketch Z Distance
// (sketch_modify_ui.rs rows, three_d). The 3D Manipulator toggle (sketch_move_ui.rs rows at b01cd951, step W2 of
// docs/plans/2026-12-18-3d-sketches.md) swaps X and Y Distance, Z Distance and Angle for X, Y and Z Distance and X, Y and
// Z Rotation about the world axes, Anchor X and Y for Anchor X, Y and Z, and adds upstream's note on what the move makes.
// From and To fill the plane form's distances only, so they go while it is on (upstream keeps them, doing nothing). The
// rules are in sketchMove.ts and sketchMove3d.ts.

import { useEffect } from "react";
import { Input as UiInput } from "../components/ui/index.js";
import { activeSketch } from "../sketch/tools";
import { designNow, useStore } from "../store";
import { Frame, useApply } from "./Dialogs";
import { Input } from "./PatternDialog";
import { formatLength } from "../sketch/snap";
import { clearCenter, moveCall, pivot, poseAt, poseOf, typeAnchor, type SketchMoveDialogState } from "./sketchMove";
import { anchorFields3, typeAnchor3 } from "./sketchMove3d";

const AXES = ["X", "Y", "Z"] as const;

export function SketchMoveDialog({ d }: { d: SketchMoveDialogState }) {
  const s = useStore.getState();
  // The committed sketch: the preview draws the entities where the move takes them.
  useStore((x) => x.snapshot);
  const sk = activeSketch();
  const call = sk ? moveCall(d, sk) : "Move: no sketch is being edited";
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.entities.length ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const n = d.entities.length;
    const r = await s.mutate(call, `${d.copy ? "copy" : "move"} ${n} ${n === 1 ? "entity" : "entities"}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) {
      s.openDialog(null);
      s.select(null);
    }
  };
  const ok = useApply(call, () => void apply());
  const patch = (p: Partial<SketchMoveDialogState>) => s.patchDialog(p as never);
  const point = (id: string | null) => id ?? "Select";
  const center = d.center && "point" in d.center ? d.center.point : d.center ? "Anchor" : "Middle";
  const field = (label: string, key: "x" | "y" | "z" | "angle", title: string) => (
    <>
      <span className="lbl">{label}</span>
      <UiInput unstyled numeric type="text" aria-label={label} title={title} value={d[key]} onChange={(e) => patch({ [key]: e.target.value })} onFocus={(e) => e.target.select()} />
    </>
  );
  return (
    <Frame title="MOVE/COPY" ok={ok}>
      <span className="lbl">Entities</span>
      <Input
        text={d.entities.length ? `${d.entities.length} selected` : "Select"}
        filled={d.entities.length > 0}
        active={d.input === 0}
        title="click sketch curves and points to move (click again to remove)"
        onActivate={() => patch({ input: 0 })}
        onClear={() => patch({ entities: [], input: 0 })}
      />
      <span className="lbl">Center</span>
      <Input text={center} filled={d.center !== null} active={d.input === 1} title="click the sketch point the entities turn about (none: the middle of the entities)" onActivate={() => patch({ input: 1 })} onClear={() => patch({ ...(sk ? clearCenter(d, sk) : { center: null }), input: 1 })} />
      {!d.spatial && (
        <>
          <span className="lbl">From</span>
          <Input text={point(d.from)} filled={d.from !== null} active={d.input === 2} title="click the sketch point to move from; with To picked, X and Y Distance take the move between them" onActivate={() => patch({ input: 2 })} onClear={() => patch({ from: null, input: 2 })} />
          <span className="lbl">To</span>
          <Input text={point(d.to)} filled={d.to !== null} active={d.input === 3} title="click the sketch point to move to" onActivate={() => patch({ input: 3 })} onClear={() => patch({ to: null, input: 3 })} />
        </>
      )}
      <span className="lbl">3D Manipulator</span>
      <input
        type="checkbox"
        aria-label="3D Manipulator"
        checked={d.spatial}
        onChange={(e) => patch({ spatial: e.target.checked, input: d.input > 1 ? 1 : d.input })}
        style={{ justifySelf: "start" }}
        title="move and turn about the world's X, Y and Z axes; what leaves the sketch plane becomes 3D curves and the sketch turns 3D on"
      />
      {!d.spatial && (
        <>
          {field("X Distance", "x", "how far along the sketch's x the entities move")}
          {field("Y Distance", "y", "how far along the sketch's y the entities move")}
          {d.threeD && field("Z Distance", "z", "how far along the sketch's normal the entities move, off the sketch plane")}
          {field("Angle", "angle", "degrees the entities turn about the Center, counter-clockwise, before they move")}
        </>
      )}
      {d.spatial &&
        ([["move3", "Distance", "how far along the world's"], ["turn3", "Rotation", "degrees the entities turn about the world's"]] as const).map(([key, what, title]) =>
          AXES.map((a, i) => (
            <span key={`${key}${i}`} style={{ display: "contents" }}>
              <span className="lbl">{`${a} ${what}`}</span>
              <UiInput unstyled
                numeric
                type="text"
                aria-label={`${a} ${what}`}
                title={`${title} ${a}${key === "turn3" ? " through the pivot (X first, then Y, then Z), before they move" : ""}`}
                value={d[key][i]}
                onChange={(e) => {
                  const next: [string, string, string] = [d[key][0], d[key][1], d[key][2]];
                  next[i] = e.target.value;
                  patch({ [key]: next });
                }}
                onFocus={(e) => e.target.select()}
              />
            </span>
          )),
        )}
      <span className="lbl">Create Copy</span>
      <input type="checkbox" aria-label="Create Copy" checked={d.copy} onChange={(e) => patch({ copy: e.target.checked })} style={{ justifySelf: "start" }} title="add moved copies and leave the entities where they are" />
      <span className="lbl">Move Anchor</span>
      <input
        type="checkbox"
        aria-label="Move Anchor"
        checked={d.anchor}
        onChange={(e) => patch({ anchor: e.target.checked, anchorText: null, anchorText3: null })}
        style={{ justifySelf: "start" }}
        title="click a line or the grid, or drag the handles, to put them elsewhere without moving the entities; turned off, they move and turn the entities about the new place"
      />
      {d.anchor && sk && d.spatial &&
        AXES.map((a, i) => (
          <span key={a} style={{ display: "contents" }}>
            <span className="lbl">{`Anchor ${a}`}</span>
            <UiInput unstyled
              numeric
              type="text"
              aria-label={`Anchor ${a}`}
              title="where the handles stand in the world; typed, they go there and the entities stay"
              value={anchorFields3(d, sk)[i]}
              onChange={(e) => {
                const text: [string, string, string] = [...anchorFields3(d, sk)];
                text[i] = e.target.value;
                patch(typeAnchor3(d, sk, text));
              }}
              onFocus={(e) => e.target.select()}
            />
          </span>
        ))}
      {d.anchor && sk && !d.spatial && (
        <>
          {(["Anchor X", "Anchor Y"] as const).map((label, i) => (
            <span key={label} style={{ display: "contents" }}>
              <span className="lbl">{label}</span>
              <UiInput unstyled
                numeric
                type="text"
                aria-label={label}
                title="where the handles stand in the sketch; typed, they go there and the entities stay"
                value={d.anchorText?.[i] ?? anchorAt(d, sk)[i]}
                onChange={(e) => {
                  const text: [string, string] = [d.anchorText?.[0] ?? anchorAt(d, sk)[0], d.anchorText?.[1] ?? anchorAt(d, sk)[1]];
                  text[i] = e.target.value;
                  patch(typeAnchor(d, sk, text));
                }}
                onFocus={(e) => e.target.select()}
              />
            </span>
          ))}
        </>
      )}
      {d.spatial && <span className="hint" style={{ gridColumn: "1 / -1" }}>Out-of-plane geometry becomes 3D curves. Planar dimensions and filled profiles do not apply to those curves.</span>}
    </Frame>
  );
}

/** Anchor X and Anchor Y where the handles stand (the pivot alone while the fields do not read). */
function anchorAt(d: SketchMoveDialogState, sk: NonNullable<ReturnType<typeof activeSketch>>): [string, string] {
  const p = poseOf(d, sk);
  const at = typeof p === "string" ? pivot(d, sk) : poseAt(p);
  return at ? [formatLength(at[0]), formatLength(at[1])] : ["", ""];
}
