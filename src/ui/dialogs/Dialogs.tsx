// Command dialogs, ported from ui-egui dialogs.rs and frame.rs: docked to the viewport's right edge 168 px below its
// top (left while the sketch palette holds the right edge), an upper-case title band with a fold button, a two-column
// grid of fields (labels 92–150 px, fields 124 px), selection chips, an error row, and OK / Cancel. Enter applies and
// Esc cancels, from the dialog's own fields or with nothing focused (never from the command line); OK and Cancel
// wait while an edit is in flight. A dialog never changes the design until OK; its live preview is a replay with the draft
// (preview.rs), asked again when the design changes underneath it.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PlaneView, SketchView } from "../../ops/cadops";
import { createSketchOn, finishSketch } from "../actions";
import { Button, Input } from "../components/ui/index.js";
import { designNow, previewKey, useStore, type Dialog } from "../store";
import type { OpCall } from "../../runtime/protocol";
import { ROOT_COMPONENT } from "../../log/document";
import { combineCall, embossCall, engraveCall, extrudeCall, FULL_ROUND_TIP, filletCall, hiddenJoined, offsetCall, pipeCall, shownScope, sweepCall } from "./calls";
import { grooveWidth, toolSection, type EngraveTool } from "../../ops/engrave";
import { featureList } from "../shell/features";
import { SHOW_UNPORTED, unported } from "../unported";
import { AnglePlaneDialog, DatumDialog, OffsetPlaneDialog } from "./PlaneDialogs";
import { SectionDialog } from "../section/SectionDialog";
import { PatternDialog } from "./PatternDialog";
import { SketchMoveDialog } from "./SketchMoveDialog";
import { InsertSvgDialog } from "./InsertSvgDialog";
import { MirrorBodiesDialog, MoveBodiesDialog } from "./BodyMotionDialogs";
import { SolidPatternDialog } from "./SolidPatternDialog";
import { CapturePositionDialog, DriveJointDialog, JointDialog, RigidGroupDialog } from "./JointDialogs";
import { MoveOccurrenceDialog } from "./MoveOccurrenceDialog";
import { SaveMeshDialog } from "./SaveMeshDialog";
import { InsertMeshDialog } from "./InsertMeshDialog";
import { CompareBodiesDialog } from "./CompareBodiesDialog";
import { CompareDesignsDialog } from "./CompareDesignsDialog";
import { CenterOfMassDialog } from "./CenterOfMassDialog";
import { InterferenceDialog } from "./InterferenceDialog";
import { MaterialDialog } from "./MaterialDialog";
import { DEFAULT_MATERIAL } from "../../ops/materials";
import { massText, useWeights } from "../weights";
import { UpdateLinksDialog } from "./UpdateLinksDialog";
import { AppearanceDialog } from "./AppearanceDialog";
import { CoilDialog, ThreadDialog } from "./HelixDialogs";
import { RibDialog } from "./RibDialog";
import { PrimitiveDialog } from "./PrimitiveDialogs";
import { ChamferDialog } from "./ChamferDialog";
import { ShellDialog } from "./ShellDialog";
import { SplitBodyDialog } from "./SplitBodyDialog";
import { stepsOf } from "./bodyPicks";
import { fieldBodies } from "./stepPicks";
import { HoleDialog } from "./HoleDialog";
import { CanvasPointsDialog, EditCanvasDialog, InsertCanvasDialog, TraceRegionDialog } from "./CanvasDialogs";
import { chooseLineType, useDrawingLineType } from "../sketch/lineType";
import { chooseSketchGrid, gridShownIn } from "../sketch/grid";
import { Icon } from "../icons/Icon";
import { useDialogFocus, WINDOW_CLASS } from "../shell/focus";
import { lineTypeParams } from "../sketch/reference";

/** OK's state for a dialog's call (as its previewKey, null when the fields are not a call yet): on unless the preview of
 *  these fields on this design has answered with an error (a preview `stopped` at its time limit is none); `current` once that preview has answered. */
export function okState(key: string | null, previewFor: string | null, hasPreview: boolean, previewError: string | null, stopped = false): { enabled: boolean; current: boolean } {
  const current = key !== null && previewFor === key;
  return { enabled: key !== null && (!current || stopped || (hasPreview && !previewError)), current };
}

/** OK for a dialog: pressed (or Enter) while the preview of the current fields is still out, it applies once that preview
 *  lands without an error, so an Enter typed straight after a field is neither lost nor commits what nothing previewed. */
export function useApply(call: OpCall | string, apply: () => void): { enabled: boolean; current: boolean; waiting: boolean; run: () => void } {
  const design = useStore((x) => designNow(x.snapshot?.state));
  const previewFor = useStore((x) => x.previewFor);
  const previewError = useStore((x) => x.previewError);
  const hasPreview = useStore((x) => x.preview !== null);
  const stopped = useStore((x) => x.previewStopped !== null);
  const key = typeof call === "string" ? null : previewKey(call, design);
  const state = okState(key, previewFor, hasPreview, previewError, stopped);
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    if (waiting === null) return;
    if (waiting !== key) setWaiting(null); // the fields changed again: press again
    else if (state.current) {
      setWaiting(null);
      if (!previewError) apply();
    }
  }, [key, previewFor, previewError, waiting]);
  return { ...state, waiting: waiting !== null && waiting === key, run: () => (state.current ? apply() : setWaiting(key)) };
}

/** A refusal that names what is left to pick ("select a plane first", "pick an axis"): guidance, shown plainly rather
 *  than as an error (dialogs.rs missing_pick, upstream eef9a688 #6101). A "<Command>: " prefix is read past. */
export function missingPick(error: string): boolean {
  const e = error.replace(/^[^:]{1,40}:\s*/, "");
  return /^(select|pick) /i.test(e);
}

/** A window of its own beside the command dialog (the Design Properties window): its own Cancel and error row, a status
 *  beside OK, and keys only from inside it, so Esc or Enter with nothing focused stays the command dialog's. */
export interface FrameWindow {
  readonly cancel: () => void;
  readonly error: string | null;
  readonly status?: ReactNode;
}

export function Frame(props: { title: string; children: ReactNode; ok?: { enabled: boolean; current?: boolean; waiting?: boolean; run: () => void }; okLabel?: string; cancelLabel?: string; className?: string; window?: FrameWindow }) {
  const [collapsed, setCollapsed] = useState(false);
  const win = props.window;
  // The sketch palette holds the right edge while a sketch is open: the dialog docks left (frame.rs). A window docks
  // where its className puts it.
  const left = useStore((s) => !win && s.snapshot?.state.activeSketch != null);
  // A preview error belongs to the fields it answered: hidden while the current fields' preview is out.
  const storeError = useStore((s) => s.dialogError ?? (props.ok?.current === false ? null : s.previewError));
  const error = win ? win.error : storeError;
  const stopped = useStore((s) => (win || props.ok?.current === false ? null : s.previewStopped));
  // While an edit is in flight OK waits: a second click or Enter would queue the same command again.
  const busy = useStore((s) => s.busy);
  const okEnabled = Boolean(props.ok?.enabled) && !busy;
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(ref);
  // Cancel waits too: closing while an applied edit is in flight would say it was cancelled, and it lands anyway.
  const cancel = () => void (useStore.getState().busy || (win ? win.cancel() : useStore.getState().cancelDialog()));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (win && !ref.current?.contains(e.target as Node)) return;
      const action = dialogKeyAction(e.key, e.target as Element, ref.current, e.repeat);
      if (action === "cancel") cancel();
      else if (action === "apply" && okEnabled) props.ok?.run();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [props.ok, okEnabled, win]);
  return (
    <div ref={ref} className={`dialog ${left ? "left" : ""} ${win ? WINDOW_CLASS : ""} ${props.className ?? ""}`} role="dialog" aria-labelledby={titleId} tabIndex={-1} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="title">
        <Button variant="unstyled" size="unstyled" className="fold" aria-label={collapsed ? "Expand" : "Collapse"} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? "+" : "−"}</Button>
        <span id={titleId}>{props.title}</span>
        <span className="chev" aria-hidden="true" onClick={() => setCollapsed(!collapsed)}>{collapsed ? "«" : "»"}</span>
      </div>
      {!collapsed && (
        <>
          <div className="body">
            {props.children}
            {error && <div className={`${missingPick(error) ? "hint" : "error"} full`}>{error}</div>}
            {stopped && !error && <div className="hint full" role="status">{stopped}</div>}
          </div>
          <div className="footer">
            <span className="info" aria-hidden="true" title={props.title}>i</span>
            <span className="spacer" />
            {win?.status}
            {props.ok && (
              <Button variant="unstyled" size="unstyled" className={`btn ok ${props.ok.waiting ? "waiting" : ""}`} disabled={!okEnabled} aria-busy={props.ok.waiting || undefined} title={props.ok.waiting ? "applies once the preview of these values is ready" : undefined} onClick={props.ok.run}>
                {props.okLabel ?? "OK"}
              </Button>
            )}
            <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} onClick={cancel}>
              {props.cancelLabel ?? "Cancel"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What a key does to the open dialog (dialogs.rs:3230-3244): Esc cancels and Enter applies, from the dialog's own
 * fields (inputs and selects), from its value box on the canvas (canvas.rs value_box) or with nothing focused. Enter on
 * a button is the button's own (OK clicks once, Cancel cancels), a held key acts once, and keys typed elsewhere (the
 * command line) are not the dialog's.
 */
export function dialogKeyAction(key: string, target: Element | null, dialog: Element | null, repeat: boolean): "apply" | "cancel" | null {
  if (repeat) return null;
  // The dialog itself focused (it takes the focus when it opens with nothing focused) is nothing focused.
  const nothing = target === null || target === document.body || (dialog !== null && target === dialog);
  const inside = Boolean(target && (dialog?.contains(target) || target.closest?.(".canvas-value")));
  if (key === "Escape") return nothing || inside ? "cancel" : null;
  if (key === "Enter") return nothing || (inside && (target!.tagName === "INPUT" || target!.tagName === "SELECT")) ? "apply" : null;
  return null;
}

export function Chip({ text, filled, active, onClear, onActivate, title }: { text: string; filled: boolean; active: boolean; onClear?: () => void; onActivate?: () => void; title: string }) {
  return (
    <div className={`chip ${filled ? "filled" : ""} ${active ? "active" : ""}`} title={title} onClick={onActivate}>
      <span>↖ {text}</span>
      {filled && onClear && (
        <span className="x" onClick={(e) => (e.stopPropagation(), onClear())}>
          ×
        </span>
      )}
    </div>
  );
}

/** Dev-only wrapper for disabled unported dialog fields so hover tooltips and click feedback work despite native `disabled`. */
function UnportedField({ label, why, alignStart, children }: { label: string; why: string; alignStart?: boolean; children: React.ReactNode }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <span className="unported-field unported" aria-disabled="true" title={why} style={alignStart ? { justifySelf: "start" } : undefined} onClick={() => useStore.getState().say(why)}>
        {children}
      </span>
    </>
  );
}

// ---- CREATE SKETCH (dialogs.rs:527, 3245-3258): no OK, the first plane picked starts the sketch ----------------------

function CreateSketchDialog() {
  return (
    <Frame title="CREATE SKETCH">
      <span className="lbl">Plane</span>
      <Chip text="Select" filled={false} active title="click a plane or a flat face in the viewport, or a plane in the browser" />
      <span className="lbl full" style={{ color: "var(--text_dim)", fontSize: 12 }}>
        Pick a plane or a flat face to sketch on.
      </span>
      <PlaneButtons />
    </Frame>
  );
}

function PlaneButtons() {
  return (
    <div className="full" style={{ display: "flex", gap: 6 }}>
      {(["XY", "XZ", "YZ"] as const).map((p) => (
        <Button key={p} variant="unstyled" size="unstyled" className="btn" style={{ minWidth: 40 }} onClick={() => void createSketchOn(p)}>
          {p}
        </Button>
      ))}
    </div>
  );
}

// ---- EXTRUDE (dialogs.rs:528-547, 2473-2590, 3852-3956) ----------------------------------------------------------------

function ExtrudeDialog({ d }: { d: Extract<Dialog, { kind: "extrude" }> }) {
  const s = useStore.getState();
  const call = extrudeCall(d);
  const operation = d.operation ?? "new";
  const extent = d.extent ?? "distance";
  const targets = d.targets ?? [];
  // A preview of the design as it is now: an undo or another edit while the dialog is open asks again.
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    if (typeof call === "string") s.setDialogError(call);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const how = extent === "all" ? "through all" : extent === "to" ? `to ${d.to?.label ?? "an object"}` : d.distance;
    const r = await s.mutate(call, `${d.editing ? "edit the extrude: " : "extrude "}${how}${d.direction === "symmetric" ? " symmetric" : d.direction === "two" ? " on two sides" : ""}`);
    // Close this dialog only: another may have opened while the edit was in flight.
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  // Said once the preview of these very fields is in, and only for a new Join: an edit's preview has the later steps'
  // changes in it too.
  const answered = useStore((x) => x.preview);
  const hidden = useStore((x) => x.hiddenBodies);
  const alsoJoins = operation === "join" && !d.editing && ok.current && answered ? hiddenJoined(s.snapshot?.bodies ?? [], answered.snapshot.bodies, hidden) : [];
  return (
    <Frame title={d.editing ? "EDIT EXTRUDE" : "EXTRUDE"} ok={ok}>
      <span className="lbl">Profiles</span>
      <Chip
        text={d.all ? "All profiles" : d.profiles.length ? `${d.profiles.length} selected` : "Select"}
        filled={d.all === true || d.profiles.length > 0}
        active={!d.pickTargets}
        title={d.all ? "every profile of the sketch as it stands when the extrude runs (clear or click a region to pick profiles instead)" : "click closed regions of the sketch in the viewport (click again to remove)"}
        onClear={() => s.patchDialog({ profiles: [] })}
        onActivate={() => s.patchDialog({ pickTargets: false })}
      />
      {SHOW_UNPORTED && (
        <UnportedField label="Start" why={unported().startOffsets}>
          <select disabled tabIndex={-1} value="profile">
            <option value="profile">Profile Plane</option>
          </select>
        </UnportedField>
      )}
      <span className="lbl">Direction</span>
      <select value={d.direction} onChange={(e) => s.patchDialog({ direction: e.target.value as "one" | "two" | "symmetric" })}>
        <option value="one">One Side</option>
        <option value="two">Two Sides</option>
        <option value="symmetric">Symmetric</option>
      </select>
      {d.direction !== "symmetric" && extent !== "to" && (
        <>
          <span className="lbl">Reverse Direction</span>
          <input type="checkbox" checked={d.reverse} onChange={(e) => s.patchDialog({ reverse: e.target.checked })} style={{ justifySelf: "start" }} />
        </>
      )}
      <span className="lbl">Extent Type</span>
      <select value={extent} onChange={(e) => s.patchDialog({ extent: e.target.value as "distance" | "to" | "all", pickTo: e.target.value === "to" && !d.to, ...(e.target.value === "to" ? { pickTargets: false } : {}) })}>
        <option value="distance">Distance</option>
        <option value="to">To Object</option>
        <option value="all">All</option>
        {SHOW_UNPORTED && (
          <option value="next" disabled>
            {`To Next ${unported().option}`}
          </option>
        )}
      </select>
      {extent === "distance" && (
        <>
          <span className="lbl">Distance</span>
          <Input unstyled numeric type="text" autoFocus value={d.distance} onChange={(e) => s.patchDialog({ distance: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      {extent === "to" && (
        <>
          <span className="lbl">To Object</span>
          <Chip
            text={d.to ? d.to.label : "Select"}
            filled={Boolean(d.to)}
            active={d.pickTo === true}
            title="The face (parallel to the sketch) or the corner the extrusion runs to: click one in the view"
            onClear={() => s.patchDialog({ to: null, pickTo: true })}
            onActivate={() => s.patchDialog({ pickTo: true, pickTargets: false })}
          />
          <span className="lbl">To Offset</span>
          <Input unstyled numeric type="text" value={d.toOffset ?? ""} placeholder="0 mm" onChange={(e) => s.patchDialog({ toOffset: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      {d.direction === "two" && (
        <>
          <span className="lbl">Extent Type 2</span>
          <select value={d.extent2 ?? "distance"} onChange={(e) => s.patchDialog({ extent2: e.target.value as "distance" | "all" })}>
            <option value="distance">Distance</option>
            {SHOW_UNPORTED && (
              <option value="to" disabled>
                {`To Object ${unported().option}`}
              </option>
            )}
            <option value="all">All</option>
          </select>
          {(d.extent2 ?? "distance") === "distance" && (
            <>
              <span className="lbl">Distance 2</span>
              <Input unstyled numeric type="text" value={d.distance2 ?? ""} placeholder="10 mm" onChange={(e) => s.patchDialog({ distance2: e.target.value })} onFocus={(e) => e.target.select()} />
            </>
          )}
        </>
      )}
      <span className="lbl">Operation</span>
      <select value={operation} onChange={(e) => s.patchDialog({ operation: e.target.value as typeof operation, ...(e.target.value === "join" || e.target.value === "cut" ? {} : { pickTargets: false }) })}>
        {OPS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {(operation === "join" || operation === "cut") && (
        <>
          <span className="lbl">Target Bodies</span>
          <Chip
            text={fieldBodies(targets, d.features) || "Select"}
            filled={targets.length > 0 || Boolean(d.features?.length)}
            active={d.pickTargets === true}
            title={operation === "join" ? "The bodies the extrusion joins. With none picked, it joins the body its sketch or face is on, or else every body. A step clicked in the timeline stands for every body it has." : "The bodies the extrusion cuts. With none picked, it cuts every body. A step clicked in the timeline stands for every body it has."}
            onClear={() => s.patchDialog({ targets: [], ...(stepsOf(d) ? { features: [] } : {}) })}
            onActivate={() => s.patchDialog({ pickTargets: true, pickTo: false })}
          />
          {alsoJoins.length > 0 && <span className="hint full warn" role="status">{`Also joins hidden bodies: ${alsoJoins.join(", ")}`}</span>}
        </>
      )}
      <span className="lbl">Taper Angle</span>
      <Input unstyled numeric type="text" value={d.taper ?? ""} placeholder="0 deg" title="draft of the side walls: positive grows the profile toward the far end" onChange={(e) => s.patchDialog({ taper: e.target.value })} onFocus={(e) => e.target.select()} />
      {d.direction === "two" && (d.extent2 ?? "distance") === "distance" && (
        <>
          <span className="lbl">Taper Angle 2</span>
          <Input unstyled numeric type="text" value={d.taper2 ?? ""} placeholder="as Taper Angle" title="the second side's draft; empty: the same as Taper Angle" onChange={(e) => s.patchDialog({ taper2: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
    </Frame>
  );
}

/** Operation's choices (dialogs.rs OPS, OP_LABELS). */
const OPS = [["new", "New Body"], ["join", "Join"], ["cut", "Cut"], ["intersect", "Intersect"]] as const;

// ---- COMBINE (dialogs.rs:1547-1558, 9153-9190; dialogs_dense.rs:1800-1834) ---------------------------------------------

function CombineDialog({ d }: { d: Extract<Dialog, { kind: "combine" }> }) {
  const s = useStore.getState();
  const call = combineCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.target && (d.tools.length || d.features?.length) ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, d.editing ? `edit the combine: ${d.operation} ${fieldBodies(d.tools, d.features)} with ${d.target}` : `${d.operation} ${fieldBodies(d.tools, d.features)} with ${d.target}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title={d.editing ? "EDIT COMBINE" : "COMBINE"} ok={ok}>
      <span className="lbl">Target Body</span>
      <Chip text={d.target ?? "Select"} filled={d.target !== null} active={d.active === "target"} title="the body that keeps the result: click a body in the viewport or the browser" onClear={() => s.patchDialog({ target: null, active: "target" })} onActivate={() => s.patchDialog({ active: "target" })} />
      <span className="lbl">Tool Bodies</span>
      <Chip text={fieldBodies(d.tools, d.features) || "Select"} filled={d.tools.length > 0 || Boolean(d.features?.length)} active={d.active === "tools"} title="the bodies combined with the target: click bodies in the viewport or the browser, or a step in the timeline for every body it has (click again to remove)" onClear={() => s.patchDialog({ tools: [], ...(d.features ? { features: [] } : {}) })} onActivate={() => s.patchDialog({ active: "tools" })} />
      <span className="lbl">Operation</span>
      <select value={d.operation} onChange={(e) => s.patchDialog({ operation: e.target.value as typeof d.operation })}>
        {OPS.slice(1).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="lbl">Keep Tools</span>
      <input type="checkbox" checked={d.keepTools} onChange={(e) => s.patchDialog({ keepTools: e.target.checked })} style={{ justifySelf: "start" }} />
      {SHOW_UNPORTED && (
        <UnportedField label="New Component" why={unported().combineNewComponent} alignStart>
          <input type="checkbox" disabled tabIndex={-1} checked={false} />
        </UnportedField>
      )}
    </Frame>
  );
}

// ---- EMBOSS (dialogs.rs Kind::Emboss, tool_definitions.rs Kind::Emboss) -----------------------------------------------

function EmbossDialog({ d }: { d: Extract<Dialog, { kind: "emboss" }> }) {
  const s = useStore.getState();
  // Hiding or showing a body while the dialog is open changes what a new Emboss with no Target Face changes.
  const bodies = useStore((x) => x.snapshot?.bodies);
  const activeComp = useStore((x) => x.snapshot?.state.activeComponent ?? ROOT_COMPONENT);
  const hidden = useStore((x) => x.hiddenBodies);
  const compBodies = (bodies ?? []).filter((b) => (b.component ?? ROOT_COMPONENT) === activeComp);
  const call = embossCall(d, d.editing ? null : shownScope(compBodies, hidden));
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && (d.profiles.length || d.all) ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, d.editing ? `edit the ${d.mode}: ${d.depth}` : `${d.mode} ${d.depth}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title={d.editing ? "EDIT EMBOSS" : "EMBOSS"} ok={ok}>
      <span className="lbl">Profiles</span>
      <Chip
        text={d.all ? "All profiles" : d.profiles.length ? `${d.profiles.length} selected` : "Select"}
        filled={d.all === true || d.profiles.length > 0}
        active={!d.pickFace}
        title="click closed regions of the sketch in the viewport (click again to remove)"
        onClear={() => s.patchDialog({ profiles: [] })}
        onActivate={() => s.patchDialog({ pickFace: false })}
      />
      <span className="lbl">Target Face</span>
      <Chip
        text={d.face ? d.face.label : "Select"}
        filled={d.face !== null}
        active={d.pickFace === true}
        title="a face to lay the profiles on (optional): click a flat face or a cylinder wall in the viewport. Left empty, the profiles are raised from the sketch's plane into the bodies they meet, or wrapped round the cylinder wall the sketch touches."
        onClear={() => s.patchDialog({ face: null })}
        onActivate={() => s.patchDialog({ pickFace: true })}
      />
      <span className="lbl">Depth</span>
      <Input unstyled numeric type="text" autoFocus value={d.depth} onChange={(e) => s.patchDialog({ depth: e.target.value })} onFocus={(e) => e.target.select()} />
      <span className="lbl">Type</span>
      <select value={d.mode} onChange={(e) => s.patchDialog({ mode: e.target.value as typeof d.mode })}>
        <option value="emboss">Emboss</option>
        <option value="deboss">Deboss</option>
      </select>
      <span className="lbl">Offset X</span>
      <Input unstyled numeric type="text" placeholder="none" value={d.offsetX} onChange={(e) => s.patchDialog({ offsetX: e.target.value })} />
      <span className="lbl">Offset Y</span>
      <Input unstyled numeric type="text" placeholder="none" value={d.offsetY} onChange={(e) => s.patchDialog({ offsetY: e.target.value })} />
      <span className="lbl">Angle</span>
      <Input unstyled numeric type="text" placeholder="none" value={d.angle} onChange={(e) => s.patchDialog({ angle: e.target.value })} />
      <span className="lbl full" style={{ color: "var(--text_dim)", fontSize: 12 }}>
        Leave Target Face empty to use the face the sketch lies on, or the cylinder it touches. Pick a face if Emboss chooses the wrong one.
      </span>
    </Frame>
  );
}

// ---- ENGRAVE (NuoCAD's own solid.engrave) -----------------------------------------------------------------------------

/** The tool the Engrave dialog's call sends, or null while its fields are not one yet. */
function engraveTool(call: OpCall | string): EngraveTool | null {
  if (typeof call === "string") return null;
  const p = (call.op === "amend" ? call.params : (call as { params: Record<string, unknown> }).params) as { tool?: EngraveTool };
  return p.tool ?? null;
}

/** The groove the tool cuts, square to its path: the face as a line, the material below it, and the tool's section cut
 *  into it, scaled to fit. A picture beside the fields, read out by its label. */
export function ToolSectionPicture({ tool }: { tool: EngraveTool | null }) {
  const W = 124, H = 64, M = 6;
  if (!tool) return <svg className="engrave-section" width={W} height={H} role="img" aria-label="the groove's cross-section: the tool's fields are not complete" />;
  const loop = toolSection(tool, false).segments;
  const w = grooveWidth(tool) / 2;
  // Below the face only: the section above it is the tool's clearance, not the groove.
  const pts: (readonly [number, number])[] = [];
  for (const seg of loop) {
    if (seg.kind === "line") pts.push(seg.from, seg.to);
    else if (seg.kind === "arc") {
      const r = Math.hypot(seg.from[0] - seg.center[0], seg.from[1] - seg.center[1]);
      const a0 = Math.atan2(seg.from[1] - seg.center[1], seg.from[0] - seg.center[0]);
      let a1 = Math.atan2(seg.to[1] - seg.center[1], seg.to[0] - seg.center[0]);
      if (a1 <= a0) a1 += 2 * Math.PI;
      for (let i = 0; i <= 24; i++) pts.push([seg.center[0] + r * Math.cos(a0 + ((a1 - a0) * i) / 24), seg.center[1] + r * Math.sin(a0 + ((a1 - a0) * i) / 24)]);
    }
  }
  // The loop runs up the right side, over the top and down the left: below the face, its left side comes last.
  const below = pts.filter((p) => p[1] <= 1e-9);
  const cut = below.findIndex((p, i) => p[0] > 0 && (below[i + 1]?.[0] ?? 0) < 0);
  const groove = cut < 0 ? below : [...below.slice(cut + 1), ...below.slice(0, cut + 1)];
  const span = Math.max(2 * w * 1.6, tool.depth * 1.6 * ((W - 2 * M) / (H - 2 * M)), 1e-6);
  const k = (W - 2 * M) / span;
  const face = M + (H - 2 * M) * 0.25;
  const x = (u: number) => W / 2 + u * k, y = (v: number) => face - v * k;
  const outline: (readonly [number, number])[] = [[-span / 2, 0], ...groove, [span / 2, 0]];
  const d = `M${outline.map(([u, v]) => `${x(u).toFixed(2)} ${y(v).toFixed(2)}`).join("L")}L${x(span / 2).toFixed(2)} ${H - M}L${x(-span / 2).toFixed(2)} ${H - M}Z`;
  const label = `the groove's cross-section: ${(2 * w).toFixed(2)} mm wide at the face, ${tool.depth} mm deep`;
  return (
    <svg className="engrave-section" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <path d={d} fill="var(--field)" stroke="var(--text_dim)" strokeWidth={1} />
      <line x1={x(-w)} y1={face - 4} x2={x(w)} y2={face - 4} stroke="var(--accent)" strokeWidth={1} />
    </svg>
  );
}

function EngraveDialog({ d }: { d: Extract<Dialog, { kind: "engrave" }> }) {
  const s = useStore.getState();
  const call = engraveCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  // Any finished sketch, whatever its component (step A2 of the extensions plan).
  const sketches = useStore((x) => x.snapshot?.sketches ?? []).filter((k) => k.finished);
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.sketch ? call : null);
  }, [JSON.stringify(call), design]);
  const tool = engraveTool(call);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, d.editing ? `edit the engrave: ${d.depth} deep` : `engrave ${d.depth} deep`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  // As the browser names them (Sketch2), or by the name given.
  const features = featureList(useStore.getState().snapshot!);
  const sketchName = (k: SketchView) => features.find((f) => f.step === k.stepId)?.name ?? k.stepId;
  return (
    <Frame title={d.editing ? "EDIT ENGRAVE" : "ENGRAVE"} ok={ok}>
      <span className="lbl">Sketch</span>
      <select value={d.sketch ?? ""} disabled={d.editing !== undefined} aria-label="Sketch" onChange={(e) => s.patchDialog({ sketch: e.target.value || null, curves: [] })}>
        {d.sketch === null && <option value="">none</option>}
        {sketches.map((k) => (
          <option key={k.stepId} value={k.stepId}>{sketchName(k)}</option>
        ))}
      </select>
      <span className="lbl">Curves</span>
      <Chip
        text={d.curves.length ? `${d.curves.length} selected` : "All curves"}
        filled
        active={!d.pickFace}
        title="click curves of the sketch in the viewport to engrave only those (click again to remove); none picked: every drawn curve"
        onClear={() => s.patchDialog({ curves: [] })}
        onActivate={() => s.patchDialog({ pickFace: false })}
      />
      <span className="lbl">Target Face</span>
      <Chip
        text={d.face ? d.face.label : "Select"}
        filled={d.face !== null}
        active={d.pickFace === true}
        title="a flat face to cut into (optional): click a face in the viewport. Left empty, the groove is cut from the sketch's plane into the bodies below it. Curved faces are not supported yet."
        onClear={() => s.patchDialog({ face: null })}
        onActivate={() => s.patchDialog({ pickFace: true })}
      />
      <span className="lbl">Tool</span>
      <select value={d.shape} aria-label="Tool" onChange={(e) => s.patchDialog({ shape: e.target.value as typeof d.shape })}>
        <option value="v">V bit</option>
        <option value="ball">Ball end</option>
        <option value="flat">Flat end</option>
      </select>
      <span className="lbl full">
        <ToolSectionPicture tool={tool} />
      </span>
      {d.shape === "v" ? (
        <>
          <span className="lbl">Angle</span>
          <Input unstyled numeric type="text" aria-label="Angle" value={d.angle} onChange={(e) => s.patchDialog({ angle: e.target.value })} onFocus={(e) => e.target.select()} />
          <span className="lbl">Tip Diameter</span>
          <Input unstyled numeric type="text" aria-label="Tip Diameter" placeholder="0 mm" value={d.tip} onChange={(e) => s.patchDialog({ tip: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      ) : (
        <>
          <span className="lbl">Diameter</span>
          <Input unstyled numeric type="text" aria-label="Diameter" value={d.diameter} onChange={(e) => s.patchDialog({ diameter: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      <span className="lbl">Depth</span>
      <Input unstyled numeric type="text" aria-label="Depth" autoFocus value={d.depth} onChange={(e) => s.patchDialog({ depth: e.target.value })} onFocus={(e) => e.target.select()} />
      <span className="lbl">Width</span>
      <span className="engrave-width cad-num tabular-nums" aria-live="polite">{tool ? `${Number(grooveWidth(tool).toFixed(4))} mm` : "–"}</span>
    </Frame>
  );
}

// ---- PIPE and SWEEP (upstream dialogs.rs:312 and :4806, dialogs_sweep.rs, dialogs_targets.rs) ---------------------------

type SolidDialog = Extract<Dialog, { kind: "pipe" | "sweep" | "coil" | "primitive" }>;

/** Operation and, for Join, Cut and Intersect, Target Bodies (none picked: All, dialogs_targets.rs:320-322). Upstream's
 *  New Component and Keep Removed Material are not ported. */
export function OperationRows({ d, what }: { d: SolidDialog; what: string }) {
  const s = useStore.getState();
  const operation = d.operation ?? "new";
  const targets = d.targets ?? [];
  const verb = operation === "join" ? "joins" : operation === "cut" ? "cuts" : "intersects";
  return (
    <>
      <span className="lbl">Operation</span>
      <select value={operation} aria-label="Operation" onChange={(e) => s.patchDialog({ operation: e.target.value as typeof operation, ...(e.target.value === "new" ? { pickTargets: false } : {}) })}>
        {OPS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {operation !== "new" && (
        <>
          <span className="lbl">Target Bodies</span>
          <Chip
            text={fieldBodies(targets, stepsOf(d)) || "All"}
            filled={targets.length > 0 || Boolean(stepsOf(d)?.length)}
            active={d.pickTargets === true}
            title={`The bodies the ${what} ${verb}: click bodies in the viewport or the browser${d.kind === "primitive" ? "" : ", or a step in the timeline for every body it has"}. Set to All, it ${verb} every body it meets.`}
            onClear={() => s.patchDialog({ targets: [], ...(stepsOf(d) ? { features: [] } : {}) })}
            onActivate={() => s.patchDialog({ pickTargets: true, ...(d.kind === "coil" ? { pickAxis: false, pickProfile: false } : d.kind === "primitive" ? { pickPoint: false } : {}) })}
          />
        </>
      )}
    </>
  );
}

/** Runs a Pipe's, a Sweep's, a Coil's, a Rib's or a Thread's call; the dialog closes when the step built. */
export function useSolidApply(d: { readonly editing?: string }, call: ReturnType<typeof pipeCall>, label: string) {
  const s = useStore.getState();
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    // "select…" while nothing is picked is the hint the field shows, not an error (dialogs.rs:6418-6462).
    s.setDialogError(typeof call === "string" && !call.startsWith("select") ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, d.editing ? `edit the ${label}` : label);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  return useApply(call, () => void apply());
}

function PipeDialog({ d }: { d: Extract<Dialog, { kind: "pipe" }> }) {
  const s = useStore.getState();
  const call = pipeCall(d);
  const ok = useSolidApply(d, call, `pipe ${d.diameter}`);
  return (
    <Frame title={d.editing ? "EDIT PIPE" : "PIPE"} ok={ok}>
      <span className="lbl">Path</span>
      <Chip
        text={d.path.length ? `${d.path.length} selected` : "Select"}
        filled={d.path.length > 0}
        active={!d.pickTargets}
        title="click curves or 3D curves of one sketch in the viewport, in order along the path (click again to remove)"
        onClear={() => s.patchDialog({ path: [] })}
        onActivate={() => s.patchDialog({ pickTargets: false })}
      />
      <span className="lbl">Diameter</span>
      <Input unstyled numeric type="text" aria-label="Diameter" autoFocus value={d.diameter} onChange={(e) => s.patchDialog({ diameter: e.target.value })} onFocus={(e) => e.target.select()} />
      <span className="lbl">Type</span>
      <select value={d.hollow ? "hollow" : "solid"} aria-label="Type" onChange={(e) => s.patchDialog({ hollow: e.target.value === "hollow" })}>
        <option value="solid">Solid</option>
        <option value="hollow">Hollow</option>
      </select>
      <span className="lbl">Wall</span>
      <Input unstyled numeric type="text" aria-label="Wall" disabled={!d.hollow} placeholder="1 mm" value={d.wall} onChange={(e) => s.patchDialog({ wall: e.target.value })} onFocus={(e) => e.target.select()} />
      <OperationRows d={d} what="pipe" />
    </Frame>
  );
}

function SweepDialog({ d }: { d: Extract<Dialog, { kind: "sweep" }> }) {
  const s = useStore.getState();
  const call = sweepCall(d);
  const ok = useSolidApply(d, call, "sweep");
  const profileText = d.all && d.editing ? "All profiles" : d.profiles.length ? `${d.profiles.length} selected` : "Select";
  return (
    <Frame title={d.editing ? "EDIT SWEEP" : "SWEEP"} ok={ok}>
      <span className="lbl">Profile</span>
      <Chip
        text={profileText}
        filled={d.profiles.length > 0 || d.all === true}
        active={!d.pickPath && !d.pickTargets}
        title="click closed regions of one sketch in the viewport (click again to remove); a region of another sketch starts over there"
        onClear={() => s.patchDialog({ profiles: [] })}
        onActivate={() => s.patchDialog({ pickPath: false, pickTargets: false })}
      />
      <span className="lbl">Path</span>
      <Chip
        text={d.path.length ? `${d.path.length} selected` : "Select"}
        filled={d.path.length > 0}
        active={d.pickPath === true && !d.pickTargets}
        title="click curves or 3D curves in the viewport, in order along the path (click again to remove); the profile's own sketch's curves are not picked"
        onClear={() => s.patchDialog({ path: [] })}
        onActivate={() => s.patchDialog({ pickPath: true, pickTargets: false })}
      />
      <span className="lbl">Orientation</span>
      <select value={d.orientation} aria-label="Orientation" onChange={(e) => s.patchDialog({ orientation: e.target.value as typeof d.orientation })}>
        <option value="perpendicular">Turn with Path</option>
        <option value="parallel">Keep as Drawn</option>
        {(SHOW_UNPORTED || d.direction) && (
          <option value="direction" disabled={!d.direction}>
            {d.direction ? `Follow Direction (${d.direction.map((v) => Number(v.toFixed(4))).join(", ")})` : `Follow Direction ${unported().option}`}
          </option>
        )}
      </select>
      <span className="lbl">Twist</span>
      <Input unstyled numeric type="text" aria-label="Twist" value={d.twist ?? ""} placeholder="0 deg" title="how far the profile turns about the path from its start to its end: right-handed about the way the path runs, at most four turns (1440 deg) either way" onChange={(e) => s.patchDialog({ twist: e.target.value })} onFocus={(e) => e.target.select()} />
      <OperationRows d={d} what="sweep" />
    </Frame>
  );
}

// ---- FILLET (dialogs.rs:552, 2638-2787, 3973-4038; Full round dialogs_dense.rs at 0b976da3, #36400) ---------------------

function FilletDialog({ d }: { d: Extract<Dialog, { kind: "fillet" }> }) {
  const s = useStore.getState();
  const call = filletCall(d);
  const full = d.type === "full_round", faces = d.faces ?? [];
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    // An {all} fillet lists no edges, so a bad radius is said there too.
    // Fewer than a full round's three faces are no error yet: the card says what to pick next.
    s.setDialogError(typeof call === "string" && (full ? faces.length > 3 : d.edges.length || d.all !== undefined) ? call : null);
  }, [JSON.stringify(call), design, full && faces.length]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, full ? `${d.editing ? "edit the fillet: " : ""}round the whole end` : d.editing ? `edit the fillet: radius ${d.radius}` : `round ${d.edges.length} edge${d.edges.length === 1 ? "" : "s"} with radius ${d.radius}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title={d.editing ? "EDIT FILLET" : "FILLET"} ok={ok}>
      <span className="lbl">{full ? "Faces" : "Edges"}</span>
      {full ? (
        <Chip text={faces.length ? `${faces.length} selected` : "Select"} filled={faces.length > 0} active title={FULL_ROUND_TIP} onClear={() => s.patchDialog({ faces: [] })} />
      ) : (
        <Chip
          text={d.all !== undefined ? "All edges" : d.edges.length ? `${d.edges.length} selected` : "Select"}
          filled={d.all !== undefined || d.edges.length > 0}
          active
          title={d.all !== undefined ? "every edge of the body as it stands when the fillet runs (clear to pick edges instead)" : "click edges in the viewport (click again to remove)"}
          onClear={() => s.patchDialog({ edges: [] })}
        />
      )}
      <span className="lbl">Type</span>
      <select
        aria-label="Type"
        title="how the round is sized: by a radius, or by the two sides beside the end it takes the place of"
        value={d.type ?? "constant"}
        // Full round takes faces only, and the other type edges only (upstream fillet_input).
        onChange={(e) => s.patchDialog(e.target.value === "full_round" ? { type: "full_round", edges: [], faces, ...(d.radius.trim() ? {} : { radius: "2 mm" }) } : { type: "constant" })}
      >
        <option value="constant">Constant radius</option>
        {SHOW_UNPORTED && ["Chord length", "Variable radius", "Spline", "Two distance"].map((name) => (
          <option key={name} value={name} disabled>{`${name} ${unported().option}`}</option>
        ))}
        <option value="full_round">Full round</option>
      </select>
      {full ? (
        <span className="hint full" role="status">{FULL_ROUND_TIP}</span>
      ) : (
        <>
          <span className="lbl">Radius</span>
          <Input unstyled numeric type="text" autoFocus value={d.radius} onChange={(e) => s.patchDialog({ radius: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      {SHOW_UNPORTED && !full && (
        <UnportedField label="Tangent Chain" why={unported().tangentChains} alignStart>
          <input type="checkbox" disabled tabIndex={-1} checked={false} />
        </UnportedField>
      )}
    </Frame>
  );
}

// ---- OFFSET (sketch_modify_ui.rs Mod::Offset: rows :618-635, build :1014-1040) ----------------------------------------

function OffsetDialog({ d }: { d: Extract<Dialog, { kind: "offset" }> }) {
  const s = useStore.getState();
  const call = offsetCall(d, useDrawingLineType() === 1);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.curves.length ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const what = d.mode === "symmetric" ? `${d.distance} each way` : d.mode === "two" ? `${d.distance} and ${d.distance2} the other way` : d.distance;
    const r = await s.mutate(call, `offset ${d.curves.join(", ")} by ${what}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title="OFFSET" ok={ok}>
      <span className="lbl">Curves</span>
      <Chip
        text={d.curves.length ? `${d.curves.length} selected` : "Select"}
        filled={d.curves.length > 0}
        active
        title="click sketch curves in the viewport (click again to remove); with Chain the whole connected chain is offset"
        onClear={() => s.patchDialog({ curves: [] })}
      />
      <span className="lbl">Direction</span>
      <select value={d.mode} onChange={(e) => s.patchDialog({ mode: e.target.value as "one" | "two" | "symmetric" })}>
        <option value="one">One Side</option>
        <option value="two">Two Sides</option>
        <option value="symmetric">Symmetric</option>
      </select>
      <span className="lbl">Distance</span>
      <Input unstyled numeric type="text" autoFocus value={d.distance} onChange={(e) => s.patchDialog({ distance: e.target.value })} onFocus={(e) => e.target.select()} />
      {d.mode === "two" && (
        <>
          <span className="lbl">Distance 2</span>
          <Input unstyled numeric type="text" value={d.distance2} onChange={(e) => s.patchDialog({ distance2: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      {SHOW_UNPORTED && (
        <UnportedField label="Instances" why={unported().stackedOffsets}>
          <Input unstyled numeric type="text" disabled tabIndex={-1} value="1" />
        </UnportedField>
      )}
      {d.mode !== "symmetric" && (
        <>
          <span className="lbl">Flip</span>
          <input type="checkbox" checked={d.flip} onChange={(e) => s.patchDialog({ flip: e.target.checked })} style={{ justifySelf: "start" }} />
        </>
      )}
      <span className="lbl">Chain</span>
      <input type="checkbox" checked={d.chain} onChange={(e) => s.patchDialog({ chain: e.target.checked })} style={{ justifySelf: "start" }} />
    </Frame>
  );
}

// ---- MEASURE (dialogs.rs:633-636, 2107-2192): the measures of the bodies the picked items are on ------------------------

function MeasureDialog({ d }: { d: Extract<Dialog, { kind: "measure" }> }) {
  const snap = useStore((x) => x.snapshot);
  const bodies = [...new Set(d.items.map((i) => (i.kind === "body" || i.kind === "face" || i.kind === "edge" ? i.body : null)).filter(Boolean))] as string[];
  const f = (v: number) => v.toFixed(2);
  const w = useWeights();
  return (
    <Frame title="MEASURE" cancelLabel="Close">
      <span className="lbl">Items</span>
      <Chip text={d.items.length ? `${d.items.length} selected` : "Select"} filled={d.items.length > 0} active title={`click faces, edges or bodies; the body's measures show ${unported().measureDistances}`} />
      <div className="measures">
        {bodies.length === 0 && <span style={{ color: "var(--text_dim)" }}>pick a face, edge or body</span>}
        {bodies.map((name) => {
          const m = snap?.state.bodies.find((b) => b.name === name)?.measures;
          if (!m) return null;
          const made = w?.bodies.get(name);
          return (
            <div key={name} style={{ marginBottom: 6 }}>
              <b>{name}</b>
              <div><span className="k">Volume</span>{m.volume_mm3 === null ? "none (a surface body)" : `${f(m.volume_mm3)} mm³`}</div>
              <div><span className="k">Area</span>{f(m.area_mm2)} mm²</div>
              {made && <div><span className="k">Material</span>{made.material === DEFAULT_MATERIAL ? "none given (weighs as Default)" : made.material}</div>}
              {made && made.mass !== null && <div><span className="k">Mass</span>{made.out ? "left out of the mass" : `${massText(made.mass)}${made.given ? " (own mass)" : ""}`}</div>}
              {m.center_of_mass && <div><span className="k">Centre of mass</span>{m.center_of_mass.map(f).join(", ")}</div>}
              <div><span className="k">Size</span>{m.bbox.max.map((v, i) => f(v - m.bbox.min[i]!)).join(" × ")} mm</div>
              <div><span className="k">Faces / edges</span>{m.faces} / {m.edges}</div>
            </div>
          );
        })}
      </div>
    </Frame>
  );
}

// ---- INTERSECT (dialogs.rs SketchIntersect, dialogs_dense.rs): the geometry or bodies cut by the sketch plane ---------

/** The call Intersect makes, or what it still needs (dialogs.rs: "geometry or bodies"). In Construction mode its curves
 *  are construction geometry (sketch_palette.rs apply_mode, upstream 07fa5e4f1 #9945). */
export function intersectCall(d: Extract<Dialog, { kind: "intersect" }>): OpCall | string {
  if (!d.items.length) return d.bodies ? "pick the bodies to cut with the sketch plane" : "pick the faces, edges or sketch curves to cut with the sketch plane";
  return { op: "sketch.edit", command: "sketch.intersect", params: { refs: d.items.map((i) => i.ref), projection_link: d.projectionLink, ...lineTypeParams() } };
}

function IntersectDialog({ d }: { d: Extract<Dialog, { kind: "intersect" }> }) {
  const s = useStore.getState();
  useDrawingLineType(); // the call follows the drawing mode switched while the dialog is open
  const call = intersectCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, `intersect ${d.items.map((i) => i.label).join(", ")} with the sketch plane`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  return (
    <Frame title="INTERSECT" ok={ok}>
      <span className="lbl">{d.bodies ? "Bodies" : "Geometry"}</span>
      <Chip text={d.items.length ? `${d.items.length} selected` : "Select"} filled={d.items.length > 0} active title={d.bodies ? "click bodies in the viewport (click again to remove)" : "click faces, edges or other sketches' curves in the viewport (click again to remove)"} onClear={() => s.patchDialog({ items: [] })} />
      <span className="lbl">Selection Filter</span>
      <select value={d.bodies ? "bodies" : "geometry"} onChange={(e) => s.patchDialog({ bodies: e.target.value === "bodies", items: [] })}>
        <option value="geometry">Geometry</option>
        <option value="bodies">Bodies</option>
      </select>
      <span className="lbl">Projection Link</span>
      <input type="checkbox" checked={d.projectionLink} onChange={(e) => s.patchDialog({ projectionLink: e.target.checked })} style={{ justifySelf: "start" }} />
    </Frame>
  );
}

// ---- REDEFINE SKETCH PLANE (sketch_attachment_ui.rs panel): a plane or flat face picked in the view, previewed ----------

/** The call Redefine Sketch Plane makes, or what it still needs. */
export function redefineCall(d: Extract<Dialog, { kind: "redefine" }>): OpCall | string {
  if (d.plane === null) return "pick a plane or a flat face for the sketch";
  const face = typeof d.plane === "object" && d.plane !== null && "face" in d.plane;
  const flip = face || d.flip === "keep" ? {} : { flip: d.flip === "plane" ? false : d.flip };
  return { op: "execute", id: "sketch.redefine", params: { sketch: d.sketch, plane: d.plane, ...flip } };
}

/** What a sketch's plane is, for the panel: an origin plane, a construction plane of `planes` by its name, a face, or a plane given by its frame (plane_description). */
export function planeDescription(plane: unknown, flip: unknown, planes?: readonly PlaneView[]): string {
  const turned = flip === "x" || flip === "y" ? `, turned about ${flip}` : "";
  const built = typeof plane === "string" ? planes?.find((p) => p.id === plane) : undefined;
  if (built) return `${built.name}${turned}`;
  if (typeof plane === "string") return `${plane.length === 2 ? `${plane} plane` : "a construction plane that is gone"}${turned}`;
  if (plane && typeof plane === "object" && "face" in plane) {
    const f = (plane as { face: { step: string; role?: string } }).face;
    return `face ${f.role ?? "?"} of step ${f.step.slice(-6)}`;
  }
  return `a fixed plane${turned}`;
}

function RedefineDialog({ d }: { d: Extract<Dialog, { kind: "redefine" }> }) {
  const s = useStore.getState();
  const call = redefineCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  const step = useStore((x) => x.snapshot?.steps.find((k) => k.stepId === d.sketch));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, `move ${name} onto ${d.planeLabel ?? "another plane"}`);
    if (r.ok && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  const face = typeof d.plane === "object" && d.plane !== null && "face" in d.plane;
  const snap = useStore((x) => x.snapshot);
  const name = typeof step?.params["name"] === "string" ? step.params["name"] : ((snap && featureList(snap).find((f) => f.step === d.sketch)?.name) ?? "Sketch");
  return (
    <Frame title="REDEFINE SKETCH PLANE" ok={ok}>
      <span className="lbl">Sketch</span>
      <span>{name}</span>
      <span className="lbl">Now on</span>
      <span style={{ color: "var(--text_dim)" }}>{planeDescription(step?.params["plane"], step?.params["flip"], snap?.planes)}</span>
      <span className="lbl">Plane</span>
      <Chip text={d.planeLabel ?? "Select"} filled={d.plane !== null} active title="click a plane or a flat face in the viewport, or a plane in the browser" onClear={() => s.patchDialog({ plane: null, planeLabel: null })} />
      <span className="lbl">Facing</span>
      <select value={face ? "keep" : d.flip} disabled={face} title={face ? "a face already faces outward" : "which side of the new plane the sketch faces"} onChange={(e) => s.patchDialog({ flip: e.target.value as "keep" })}>
        <option value="keep">Keep facing</option>
        <option value="plane">Plane's own side</option>
        <option value="x">Turned about X</option>
        <option value="y">Turned about Y</option>
      </select>
      <div className="full" style={{ display: "flex", gap: 6 }}>
        {(["XY", "XZ", "YZ"] as const).map((p) => (
          <Button key={p} variant="unstyled" size="unstyled" className="btn" style={{ minWidth: 40 }} onClick={() => s.patchDialog({ plane: p, planeLabel: `${p} plane` })}>
            {p}
          </Button>
        ))}
      </div>
    </Frame>
  );
}

// ---- sketch palette (sketch_palette.rs): options, status and Finish Sketch while a sketch is open ----------------------
// Options: the Line Type row (sketch/lineType.ts), Snap, Sketch Grid, Look At and Slice.

export function SketchPalette() {
  const snap = useStore((s) => s.snapshot);
  const snapOn = useStore((s) => s.snap);
  const replaying = useStore((s) => s.replay !== null);
  const active = snap?.state.activeSketch;
  const projectedHidden = useStore((s) => (active ? s.hiddenProjected.has(active) : false));
  const gridShown = useStore((s) => (active ? gridShownIn(s, active) : true));
  if (!active) return null;
  const sk = snap.sketches.find((k) => k.stepId === active);
  const status = sketchStatus(sk ?? null);
  const sliced = sk?.options?.slice === true;
  return (
    <div className="palette" role="region" aria-label="Sketch palette" onPointerDown={(e) => e.stopPropagation()}>
      <div className="section">Options</div>
      <div className="opts">
        <LineTypeRow sketch={sk ?? null} />
        <label>
          Snap
          <input type="checkbox" checked={snapOn} onChange={(e) => useStore.getState().setSnap(e.target.checked)} />
        </label>
        <label title="linked reference geometry: projected, intersected and included curves and points">
          Projected Geometries
          <input type="checkbox" checked={!projectedHidden} onChange={() => useStore.getState().toggleProjected(active)} />
        </label>
        <label title="the open sketch's grid; a new sketch starts with the choice made last">
          Sketch Grid
          <input type="checkbox" checked={gridShown} onChange={(e) => chooseSketchGrid(e.target.checked)} />
        </label>
        <label title="3D Sketch: curves and points may leave the sketch's plane (sketch.options sketch_3d)">
          3D Sketch
          <input type="checkbox" checked={sk?.options?.three_d === true} disabled={replaying || !sk} onChange={(e) => void setSketch3d(active, e.target.checked)} />
        </label>
        <div style={{ display: "flex", gap: 6 }}>
          <Button variant="unstyled" size="unstyled" className="btn" onClick={() => useStore.getState().requestLookAtSketch()}>
            Look At
          </Button>
          <Button
            variant="unstyled"
            size="unstyled"
            className={sliced ? "btn active" : "btn"}
            title="Cut away the model in front of the sketch plane while editing (sketch.options slice)"
            aria-pressed={sliced}
            disabled={replaying || !sk}
            onClick={() => void setSlice(active, !sliced)}
          >
            Slice
          </Button>
        </div>
      </div>
      <div className="section">Sketch Status</div>
      <div className="status" title={status.reason} style={{ color: status.done ? "var(--sketch_accent)" : status.error ? "var(--error)" : "var(--text_dim)" }}>
        {status.text}
      </div>
      <div className="foot">
        <Button variant="unstyled" size="unstyled" className="btn ok" disabled={replaying} title={replaying ? "a replay is running" : undefined} onClick={() => void finishSketch()}>
          Finish Sketch
        </Button>
      </div>
    </div>
  );
}

/** The palette's 3D Sketch box (sketch_palette.rs TOGGLES "sketch_3d"): the open sketch's option, set by a step, so it
 *  is undone like any edit. */
async function setSketch3d(sketch: string, on: boolean): Promise<void> {
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.options", params: { sketch_3d: on, sketch } }, on ? "turn on 3D Sketch" : "turn off 3D Sketch");
}

/** The palette's Slice (sketch_palette.rs `slice`): the view cut at the open sketch's plane, an option saved with it. */
async function setSlice(sketch: string, on: boolean): Promise<void> {
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.options", params: { slice: on, sketch } }, on ? "slice the view at the sketch plane" : "stop slicing the view");
}

/** The palette's Line Type row (sketch_palette.rs show): four 36 × 28 icon buttons, Normal, Construction, Centerline,
 *  Infinite. With curves selected the pressed ones are their types and a click gives them one; with none the pressed one
 *  is the drawing mode and a click sets it. Centerline and Infinite are upstream line types NuoCAD does not have yet. */
function LineTypeRow({ sketch }: { sketch: SketchView | null }) {
  const mode = useDrawingLineType();
  const selection = useStore((s) => s.selection);
  // A selected line midpoint stands for its line, as the click does (lineType.ts selectedCurves).
  const ids = new Set(selection.flatMap((x) => (x.kind === "skcurve" || x.kind === "skmid" ? [x.id] : [])));
  const picked = (sketch?.curves ?? []).filter((c) => ids.has(c.id));
  const on = (i: number) => (picked.length ? picked.some((c) => (i === 1 ? c.construction : i === 0 ? !c.construction : false)) : mode === i);
  const types = (SHOW_UNPORTED
    ? [["normal", "Normal"], ["construction", "Construction"], ["centerline", "Centerline"], ["infinite", "Infinite"]]
    : [["normal", "Normal"], ["construction", "Construction"]]) as readonly (readonly [string, string])[];
  return (
    <div className="linetype">
      <span>Linetype</span>
      <span className="buttons">
        {types.map(([icon, name], i) => {
          const ported = i < 2;
          const tip = !ported ? `${name}\n${unported().control}` : picked.length ? `Make the selection ${name}` : `Draw ${name} curves`;
          return (
            <Button
              key={icon}
              variant="unstyled"
              size="unstyled"
              className={`btn ${on(i) ? "active" : ""} ${!ported ? "unported" : ""}`.trim()}
              title={tip}
              aria-label={name}
              aria-pressed={on(i)}
              aria-disabled={!ported || undefined}
              onClick={() => (ported ? void chooseLineType(i as 0 | 1) : useStore.getState().say(`${name}: ${unported().control}`))}
            >
              <Icon id={icon} size={20} opacity={ported ? 1 : 0.4} {...(i ? { accent: "construction" as const } : {})} />
            </Button>
          );
        })}
      </span>
    </div>
  );
}

/** The palette's Sketch Status line (sketch_palette.rs): no geometry yet, fully constrained, N degrees of freedom, or
 *  constraints conflict (or, NuoCAD's own, does not solve for a `reason` that is no conflict); sketch_accent once fully
 *  constrained with geometry. */
export function sketchStatus(sk: SketchView | null): { text: string; done: boolean; error: boolean; reason?: string } {
  if (!sk || sk.curves.length === 0) return { text: "No geometry yet", done: false, error: false };
  if (sk.report.status !== "ok" && sk.report.reason) return { text: "Does not solve", done: false, error: true, reason: sk.report.reason };
  if (sk.report.status !== "ok") return { text: "Constraints conflict", done: false, error: true };
  if (sk.report.dof === 0) return { text: "Fully constrained", done: true, error: false };
  return { text: sk.report.dof === 1 ? "1 degree of freedom" : `${sk.report.dof} degrees of freedom`, done: false, error: false };
}

export function DialogDock() {
  const d = useStore((s) => s.dialog);
  // Each opening is its own instance: the same dialog opened again asks for its preview afresh.
  const gen = useStore((s) => s.dialogGen);
  if (!d) return null;
  switch (d.kind) {
    case "createSketch": return <CreateSketchDialog key={gen} />;
    case "extrude": return <ExtrudeDialog key={gen} d={d} />;
    case "fillet": return <FilletDialog key={gen} d={d} />;
    case "chamfer": return <ChamferDialog key={gen} d={d} />;
    case "shell": return <ShellDialog key={gen} d={d} />;
    case "splitBody": return <SplitBodyDialog key={gen} d={d} />;
    case "combine": return <CombineDialog key={gen} d={d} />;
    case "emboss": return <EmbossDialog key={gen} d={d} />;
    case "engrave": return <EngraveDialog key={gen} d={d} />;
    case "pipe": return <PipeDialog key={gen} d={d} />;
    case "sweep": return <SweepDialog key={gen} d={d} />;
    case "hole": return <HoleDialog key={gen} d={d} />;
    case "coil": return <CoilDialog key={gen} d={d} />;
    case "rib": return <RibDialog key={gen} d={d} />;
    case "thread": return <ThreadDialog key={gen} d={d} />;
    case "primitive": return <PrimitiveDialog key={gen} d={d} />;
    case "offsetPlane": return <OffsetPlaneDialog key={gen} d={d} />;
    case "anglePlane": return <AnglePlaneDialog key={gen} d={d} />;
    case "datum": return <DatumDialog key={gen} d={d} />;
    case "measure": return <MeasureDialog key={gen} d={d} />;
    case "section": return <SectionDialog key={gen} d={d} />;
    case "redefine": return <RedefineDialog key={gen} d={d} />;
    case "intersect": return <IntersectDialog key={gen} d={d} />;
    case "sketchPattern": return <PatternDialog key={gen} d={d} />;
    case "sketchMove": return <SketchMoveDialog key={gen} d={d} />;
    case "offset": return <OffsetDialog key={gen} d={d} />;
    case "insertSvg": return <InsertSvgDialog key={gen} d={d} />;
    case "insertCanvas": return <InsertCanvasDialog key={gen} d={d} />;
    case "editCanvas": return <EditCanvasDialog key={gen} d={d} />;
    case "calibrateCanvas":
    case "straightenCanvas": return <CanvasPointsDialog key={gen} d={d} />;
    case "traceCanvas": return <TraceRegionDialog key={gen} d={d} />;
    case "saveMesh": return <SaveMeshDialog key={gen} d={d} />;
    case "insertMesh": return <InsertMeshDialog key={gen} d={d} />;
    case "interference": return <InterferenceDialog key={gen} d={d} />;
    case "compareBodies": return <CompareBodiesDialog key={gen} d={d} />;
    case "compareDesigns": return <CompareDesignsDialog key={gen} d={d} />;
    case "appearance": return <AppearanceDialog key={gen} d={d} />;
    case "material": return <MaterialDialog key={gen} d={d} />;
    case "centerOfMass": return <CenterOfMassDialog key={gen} d={d} />;
    case "joint": return <JointDialog key={gen} d={d} />;
    case "rigidGroup": return <RigidGroupDialog key={gen} d={d} />;
    case "driveJoint": return <DriveJointDialog key={gen} d={d} />;
    case "capturePosition": return <CapturePositionDialog key={gen} d={d} />;
    case "moveOccurrence": return <MoveOccurrenceDialog key={gen} d={d} />;
    case "moveBodies": return <MoveBodiesDialog key={gen} d={d} />;
    case "mirrorBodies": return <MirrorBodiesDialog key={gen} d={d} />;
    case "solidPattern": return <SolidPatternDialog key={gen} d={d} />;
    case "updateLinks": return <UpdateLinksDialog key={gen} d={d} />;
  }
}
