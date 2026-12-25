// Hole dialog, ported from solidcraft crates/ui-egui/src/dialogs_hole.rs and dialogs.rs (Kind::Hole) at b01cd95157:
// Placement (At Point on a face, or From Sketch), Hole Type (Simple, Counterbore, Countersink), Hole Tap Type
// (Simple, Clearance by ISO 273 with optional screw-head recess, Tapped with a cosmetic or modeled thread), Extents (Distance,
// To Object, All), and Drill Point (Flat or Angle), with live preview.

import { useEffect } from "react";
import { clearanceDiameter, clearanceSizes, HEAD_GAP_MM, headCounterbore, headCountersink, screwHeadDimensions } from "../../ops/hole";
import { defaultTappedClass, parseTappedThread, tappedSizes } from "../../ops/threads";
import { Input } from "../components/ui/index.js";
import { parseLength } from "../sketch/snap";
import { designNow, useStore } from "../store";
import { holeCall, shownScope, type HoleDialogState } from "./calls";
import { Chip, Frame, useApply } from "./Dialogs";

const CLEARANCE_OPTIONS = clearanceSizes();
const TAPPED_OPTIONS = [
  ...tappedSizes("iso_metric_coarse"),
  ...tappedSizes("iso_metric_fine"),
  ...tappedSizes("unc"),
  ...tappedSizes("unf"),
  ...tappedSizes("bspp_g"),
  ...tappedSizes("bspt_r"),
];

export function HoleDialog({ d }: { d: HoleDialogState }) {
  const s = useStore.getState();
  const bodies = useStore((x) => x.snapshot?.bodies);
  const stateBodies = useStore((x) => x.snapshot?.state.bodies);
  const sketches = useStore((x) => x.snapshot?.sketches ?? []);
  const steps = useStore((x) => x.snapshot?.steps ?? []);
  const hidden = useStore((x) => x.hiddenBodies);
  // Only closed solid bodies are eligible hole targets; filter out surface bodies so hiding an unrelated body in a
  // mixed solid/surface design never passes a surface body into `targets`.
  const solidNames = new Set((stateBodies ?? []).filter((b) => b.measures.closed !== false).map((b) => b.name));
  const solidBodies = (bodies ?? []).filter((b) => solidNames.size === 0 || solidNames.has(b.name));
  const sketchFaceBody = (() => {
    if (d.placement !== "sketch" || !d.sketch) return null;
    const create = steps.find((x) => x.stepId === d.sketch && x.command === "sketch.create");
    const plane = create?.params["plane"] as { face?: { step?: unknown; role?: unknown } } | undefined;
    const faceStep = typeof plane?.face?.step === "string" ? plane.face.step : null;
    if (!faceStep) return null;
    const roleMaker = typeof plane?.face?.role === "string" && plane.face.role.includes(":") ? plane.face.role.split(":")[0]! : null;
    // Match by current modifying step OR persistent maker/step prefix in face/edge refs so the host body is still
    // identified after subsequent holes, fillets, or renames modify BodyView.step.
    return (
      solidBodies.find(
        (b) =>
          b.step === faceStep ||
          b.faces.some(
            (f) =>
              f.ref?.step === faceStep ||
              (f.ref?.role?.startsWith(`${faceStep}:`) ?? false) ||
              (roleMaker !== null && (f.ref?.step === roleMaker || (f.ref?.role?.startsWith(`${roleMaker}:`) ?? false))),
          ),
      )?.name ?? null
    );
  })();
  const call = holeCall(d, d.editing ? null : shownScope(solidBodies, hidden), sketchFaceBody);
  const design = useStore((x) => designNow(x.snapshot?.state));

  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    const hasPlacement = d.placement === "sketch" ? Boolean(d.sketch) : d.position !== null;
    s.setDialogError(typeof call === "string" && hasPlacement ? call : null);
  }, [JSON.stringify(call), design]);

  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const label = d.tapType === "tapped" ? `${d.thread} tapped hole` : d.tapType === "clearance" ? `${d.clearanceSize} clearance hole` : `${d.diameter} hole`;
    const r = await s.mutate(call, d.editing ? `edit hole: ${label}` : `drill ${label}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());

  const finishedSketches = sketches.filter((k) => k.finished);
  const sketchName = (id: string) => {
    const create = steps.find((x) => x.stepId === id && x.command === "sketch.create");
    const n = create?.params["name"];
    return typeof n === "string" ? n : id;
  };

  /** Apply head auto-fill for counterbore or countersink when a screw head is active. */
  const headFill = (
    head: HoleDialogState["head"],
    size: string,
    holeType: HoleDialogState["holeType"],
    gapText: string,
  ): Partial<HoleDialogState> => {
    if (!head) return {};
    const gap = gapText.trim() ? (parseLength(gapText) ?? HEAD_GAP_MM) : HEAD_GAP_MM;
    if (holeType === "counterbore" && (head === "ISO 4762" || head === "ISO 7380-1")) {
      const cb = headCounterbore(head, size, gap);
      if (cb) return { cbDiameter: `${cb[0]} mm`, cbDepth: `${cb[1]} mm` };
    }
    if (holeType === "countersink" && head === "ISO 10642") {
      const cs = headCountersink(head, size, gap);
      if (cs !== null) return { csDiameter: `${cs} mm`, csAngle: "90 deg" };
    }
    return {};
  };

  const setTapType = (tapType: HoleDialogState["tapType"]) => {
    if (tapType === "clearance") {
      const dia = clearanceDiameter(d.clearanceSize, d.clearanceFit);
      s.patchDialog({
        tapType,
        ...(dia !== null ? { diameter: `${dia} mm` } : {}),
        ...headFill(d.head, d.clearanceSize, d.holeType, d.headGap),
      });
    } else if (tapType === "tapped") {
      const parsed = parseTappedThread(d.thread);
      const cls = parsed.ok ? (defaultTappedClass(parsed.thread) ?? "") : "";
      s.patchDialog({
        tapType,
        head: "",
        ...(parsed.ok ? { diameter: `${parsed.thread.tapDrill} mm`, threadClass: d.threadClass || cls } : {}),
      });
    } else {
      s.patchDialog({ tapType, head: "" });
    }
  };

  const setHoleType = (holeType: HoleDialogState["holeType"]) => {
    const nextHead: HoleDialogState["head"] =
      holeType === "counterbore"
        ? d.head === "ISO 4762" || d.head === "ISO 7380-1" ? d.head : ""
        : holeType === "countersink"
          ? d.head === "ISO 10642" ? d.head : ""
          : "";
    s.patchDialog({
      holeType,
      head: nextHead,
      ...(d.tapType === "clearance" ? headFill(nextHead, d.clearanceSize, holeType, d.headGap) : {}),
    });
  };

  const setClearance = (size: string, fit: HoleDialogState["clearanceFit"]) => {
    const dia = clearanceDiameter(size, fit);
    s.patchDialog({
      clearanceSize: size,
      clearanceFit: fit,
      ...(dia !== null ? { diameter: `${dia} mm` } : {}),
      ...headFill(d.head, size, d.holeType, d.headGap),
    });
  };

  const setHead = (head: HoleDialogState["head"]) => {
    s.patchDialog({ head, ...headFill(head, d.clearanceSize, d.holeType, d.headGap) });
  };

  const setThread = (thread: string) => {
    const parsed = parseTappedThread(thread);
    s.patchDialog({
      thread,
      series: undefined,
      ...(parsed.ok ? { diameter: `${parsed.thread.tapDrill} mm`, threadClass: defaultTappedClass(parsed.thread) ?? "" } : {}),
    });
  };

  const headProblem = (() => {
    if (d.tapType !== "clearance" || !d.head || d.holeType === "simple") return null;
    const want = d.head === "ISO 10642" ? "countersink" : "counterbore";
    if (want !== d.holeType) return null;
    const dim = screwHeadDimensions(d.head, d.clearanceSize);
    return dim.ok ? null : dim.error;
  })();

  return (
    <Frame title={d.editing ? "EDIT HOLE" : "HOLE"} ok={ok}>
      <span className="lbl">Placement</span>
      <select
        aria-label="Placement"
        value={d.placement}
        onChange={(e) => {
          const placement = e.target.value as HoleDialogState["placement"];
          const sketch = placement === "sketch" ? (d.sketch ?? finishedSketches.at(-1)?.stepId ?? null) : d.sketch;
          s.patchDialog({ placement, sketch, pickTo: false, fromPosition: undefined, direction: undefined, single: undefined });
        }}
      >
        <option value="point">At Point (Single Hole)</option>
        <option value="sketch">From Sketch (Multiple)</option>
      </select>

      {d.placement === "point" ? (
        <>
          <span className="lbl">Position</span>
          <Chip
            text={d.positionLabel ?? "Click a face"}
            filled={d.position !== null}
            active={!d.pickTo}
            title="click any face of a body in the viewport to place the hole"
            onClear={() => s.patchDialog({ position: null, positionLabel: null, pickTo: false, fromPosition: undefined, direction: undefined })}
            onActivate={() => s.patchDialog({ pickTo: false })}
          />
        </>
      ) : (
        <>
          <span className="lbl">Sketch</span>
          <select
            aria-label="Sketch"
            value={d.sketch ?? ""}
            onChange={(e) => s.patchDialog({ sketch: e.target.value || null, points: [], single: undefined, direction: undefined })}
          >
            {finishedSketches.length === 0 && <option value="">No finished sketch</option>}
            {finishedSketches.map((k) => (
              <option key={k.stepId} value={k.stepId}>
                {sketchName(k.stepId)}
              </option>
            ))}
          </select>
          <span className="lbl">Flip Direction</span>
          <input
            type="checkbox"
            aria-label="Flip Direction"
            style={{ justifySelf: "start" }}
            checked={d.flip}
            onChange={(e) => s.patchDialog({ flip: e.target.checked, single: e.target.checked ? undefined : d.single })}
          />
        </>
      )}

      <span className="lbl">Hole Type</span>
      <select aria-label="Hole Type" value={d.holeType} onChange={(e) => setHoleType(e.target.value as HoleDialogState["holeType"])}>
        <option value="simple">Simple</option>
        <option value="counterbore">Counterbore</option>
        <option value="countersink">Countersink</option>
      </select>

      <span className="lbl">Hole Tap Type</span>
      <select aria-label="Hole Tap Type" value={d.tapType} onChange={(e) => setTapType(e.target.value as HoleDialogState["tapType"])}>
        <option value="simple">Simple</option>
        <option value="clearance">Clearance (ISO 273)</option>
        <option value="tapped">Tapped</option>
      </select>

      {d.tapType === "clearance" && (
        <>
          <span className="lbl">Screw Size</span>
          <select aria-label="Screw Size" value={d.clearanceSize} onChange={(e) => setClearance(e.target.value, d.clearanceFit)}>
            {CLEARANCE_OPTIONS.map((sz) => (
              <option key={sz} value={sz}>
                {sz}
              </option>
            ))}
          </select>
          <span className="lbl">Fit</span>
          <select aria-label="Fit" value={d.clearanceFit} onChange={(e) => setClearance(d.clearanceSize, e.target.value as HoleDialogState["clearanceFit"])}>
            <option value="close">Close</option>
            <option value="normal">Normal</option>
            <option value="loose">Loose</option>
          </select>
          {d.holeType !== "simple" && (
            <>
              <span className="lbl">Screw Head</span>
              <select aria-label="Screw Head" value={d.head} onChange={(e) => setHead(e.target.value as HoleDialogState["head"])}>
                <option value="">None (Manual)</option>
                {d.holeType === "counterbore" && <option value="ISO 4762">ISO 4762 Socket Head</option>}
                {d.holeType === "counterbore" && <option value="ISO 7380-1">ISO 7380-1 Button Head</option>}
                {d.holeType === "countersink" && <option value="ISO 10642">ISO 10642 Countersunk</option>}
              </select>
              {headProblem && (
                <span className="lbl full" style={{ color: "var(--warn, var(--error))", fontSize: 12 }}>
                  {headProblem}
                </span>
              )}
            </>
          )}
        </>
      )}

      {d.tapType === "tapped" && (
        <>
          <span className="lbl">Thread Size</span>
          <select aria-label="Thread Size" value={d.thread} onChange={(e) => setThread(e.target.value)}>
            {!TAPPED_OPTIONS.includes(d.thread) && <option value={d.thread}>{d.thread}</option>}
            {TAPPED_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <span className="lbl">Thread Type</span>
          <select aria-label="Thread Type" value={d.modeled ? "modeled" : "cosmetic"} onChange={(e) => s.patchDialog({ modeled: e.target.value === "modeled" })}>
            <option value="cosmetic">Cosmetic</option>
            <option value="modeled">Modeled</option>
          </select>
          {!d.modeled && (
            <>
              <span className="lbl">Class</span>
              <Input unstyled aria-label="Class" type="text" placeholder="none" value={d.threadClass} onChange={(e) => s.patchDialog({ threadClass: e.target.value })} />
            </>
          )}
          <span className="lbl">Direction</span>
          <select aria-label="Thread Hand" value={d.hand} onChange={(e) => s.patchDialog({ hand: e.target.value as HoleDialogState["hand"] })}>
            <option value="right">Right Hand</option>
            <option value="left">Left Hand</option>
          </select>
          <span className="lbl">Full Depth</span>
          <input
            type="checkbox"
            aria-label="Full Thread Depth"
            style={{ justifySelf: "start" }}
            checked={d.threadFullDepth}
            onChange={(e) => s.patchDialog({ threadFullDepth: e.target.checked })}
          />
          {!d.threadFullDepth && (
            <>
              <span className="lbl">Thread Depth</span>
              <Input unstyled numeric aria-label="Thread Depth" type="text" value={d.threadDepth} onChange={(e) => s.patchDialog({ threadDepth: e.target.value })} />
            </>
          )}
        </>
      )}

      <span className="lbl">{d.tapType === "tapped" ? "Tap Drill" : "Diameter"}</span>
      <Input unstyled numeric aria-label="Diameter" type="text" value={d.diameter} onChange={(e) => s.patchDialog({ diameter: e.target.value })} onFocus={(e) => e.target.select()} />

      {d.holeType === "counterbore" && (
        <>
          <span className="lbl">Counterbore ⌀</span>
          <Input unstyled numeric aria-label="Counterbore Diameter" type="text" value={d.cbDiameter} onChange={(e) => s.patchDialog({ cbDiameter: e.target.value })} />
          <span className="lbl">Counterbore Depth</span>
          <Input unstyled numeric aria-label="Counterbore Depth" type="text" value={d.cbDepth} onChange={(e) => s.patchDialog({ cbDepth: e.target.value })} />
        </>
      )}

      {d.holeType === "countersink" && (
        <>
          <span className="lbl">Countersink ⌀</span>
          <Input unstyled numeric aria-label="Countersink Diameter" type="text" value={d.csDiameter} onChange={(e) => s.patchDialog({ csDiameter: e.target.value })} />
          <span className="lbl">Countersink Angle</span>
          <Input unstyled numeric aria-label="Countersink Angle" type="text" value={d.csAngle} onChange={(e) => s.patchDialog({ csAngle: e.target.value })} />
          <span className="lbl">Head Clear.</span>
          <Input unstyled numeric aria-label="Head Clearance" type="text" placeholder="0 mm" value={d.headClearance} onChange={(e) => s.patchDialog({ headClearance: e.target.value })} />
        </>
      )}

      <span className="lbl">Extents</span>
      <select
        aria-label="Extents"
        value={d.extent}
        onChange={(e) => {
          const extent = e.target.value as HoleDialogState["extent"];
          s.patchDialog({ extent, pickTo: extent === "to" && !d.to });
        }}
      >
        <option value="distance">Distance</option>
        <option value="to">To Object</option>
        <option value="all">All</option>
      </select>

      {d.extent === "distance" && (
        <>
          <span className="lbl">Depth</span>
          <Input unstyled numeric aria-label="Depth" type="text" value={d.depth} onChange={(e) => s.patchDialog({ depth: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}

      {d.extent === "to" && (
        <>
          <span className="lbl">Object</span>
          <Chip
            text={d.to ? d.to.label : "Select"}
            filled={d.to !== null}
            active={d.pickTo === true}
            title="click a flat face or a corner in the viewport"
            onClear={() => s.patchDialog({ to: null, pickTo: true })}
            onActivate={() => s.patchDialog({ pickTo: true })}
          />
        </>
      )}

      {d.extent !== "all" && (
        <>
          <span className="lbl">Drill Point</span>
          <select aria-label="Drill Point" value={d.angled ? "angle" : "flat"} onChange={(e) => s.patchDialog({ angled: e.target.value === "angle" })}>
            <option value="angle">Angle</option>
            <option value="flat">Flat</option>
          </select>
          {d.angled && (
            <>
              <span className="lbl">Tip Angle</span>
              <Input unstyled numeric aria-label="Tip Angle" type="text" value={d.tipAngle} onChange={(e) => s.patchDialog({ tipAngle: e.target.value })} />
            </>
          )}
        </>
      )}
    </Frame>
  );
}
