// Split Body dialog, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Split), dialogs_dense.rs and
// dialogs_split_trim.rs at 0b976da3: Result, Body to split, Splitting tool or Trimming Planes, Cut with and its further
// picks, and Piece to Keep, with live preview.

import { useEffect } from "react";
import { designNow, previewKey, useStore } from "../store";
import { Chip, Frame, useApply } from "./Dialogs";
import { CUT_WITH, choosePiece, chosenPiece, knownPieces, moreInput, pieceIndex, splitBodyCall, splitSetup, withResult, type SplitBodyState } from "./splitCalls";

export function SplitBodyDialog({ d }: { d: SplitBodyState }) {
  const s = useStore.getState();
  const design = useStore((x) => designNow(x.snapshot?.state));
  const call = splitBodyCall(d);
  // Keep One Piece first previews every piece, to choose from and to list; then the one kept.
  const every = splitBodyCall(d, false), list = d.pieces?.design === design ? knownPieces(d) : null, chosen = chosenPiece(d);
  const shown = d.keepOne && (!list || !chosen) ? every : call;
  const found = useStore((x) => (d.keepOne && typeof every !== "string" && x.previewFor === previewKey(every, designNow(x.snapshot?.state)) ? x.preview?.snapshot.result.pieces : undefined));
  // Another design may cut into other pieces: they are looked for again.
  useEffect(() => {
    if (found && !list) s.patchDialog({ pieces: { of: splitSetup(d), design, list: found.map((p) => ({ name: p.body, sides: p.sides, at: p.at })) } });
  }, [found, list]);
  useEffect(() => {
    s.requestPreview(typeof shown === "string" ? null : shown);
  }, [JSON.stringify(shown), design]);
  // Said again with each change of the dialog, which clears it (the pieces a preview found among them).
  useEffect(() => {
    // "select…" while nothing is picked is the hint the field shows, not an error; the piece to keep has no field to say it.
    s.setDialogError(typeof call === "string" && (!call.startsWith("select") || (d.keepOne && typeof every !== "string")) ? call : null);
  }, [d, design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, `${d.editing ? "edit the split of" : "split"} ${d.body}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  const tool = d.tools[0], more = moreInput(d);
  const toolText = d.tools.length > 1 ? `${d.tools.length} selected` : (tool?.label ?? "Select");
  return (
    <Frame title={d.editing ? "EDIT SPLIT BODY" : "SPLIT BODY"} ok={ok}>
      <span className="lbl">Result</span>
      <select aria-label="Result" title="Keep All Pieces: each piece is a body of its own. Keep One Piece: planes trim the body to the piece you choose" value={d.keepOne ? "one" : "all"} onChange={(e) => s.patchDialog(withResult(d, e.target.value === "one"))}>
        <option value="all">Keep All Pieces</option>
        <option value="one">Keep One Piece</option>
      </select>
      <span className="lbl">Body to split</span>
      <Chip text={d.body ?? "Select"} filled={d.body !== null} active={d.active === "body"} title="the body to split: click it in the viewport or the browser" onClear={() => s.patchDialog({ body: null, piece: null, pieces: null, active: "body" })} onActivate={() => s.patchDialog({ active: "body" })} />
      <span className="lbl">{d.keepOne ? "Trimming Planes" : "Splitting tool"}</span>
      <Chip
        text={toolText}
        filled={d.tools.length > 0}
        active={d.active === "tool"}
        title={d.keepOne ? "the planes that cut the body: click origin or construction planes (click again to remove)" : "what cuts the body: click a plane, a face or a sketch curve in the viewport, or a body in the browser. Ctrl/Cmd+click further planes to cut by several at once"}
        onClear={() => s.patchDialog({ tools: [], faces: [], bodies: [], piece: null, active: "tool" })}
        onActivate={() => s.patchDialog({ active: "tool" })}
      />
      {!d.keepOne && tool?.kind === "face" && (
        <>
          <span className="lbl">Cut with</span>
          <select aria-label="Cut with" title="Face, extended: the face's surface, carried on past its edges. Picked faces: the faces as they are. Whole body: every face of the face's body" value={d.cutWith} onChange={(e) => s.patchDialog({ cutWith: e.target.value as SplitBodyState["cutWith"], active: e.target.value === "extended" ? "tool" : "more" })}>
            {Object.entries(CUT_WITH).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </>
      )}
      {more && (
        <>
          <span className="lbl">{more === "faces" ? "Other tool faces" : "Other bodies"}</span>
          <Chip
            text={more === "faces" ? (d.faces.length ? `${d.faces.length} selected` : "Select") : d.bodies.join(", ") || "Select"}
            filled={(more === "faces" ? d.faces : d.bodies).length > 0}
            active={d.active === "more"}
            title={more === "faces" ? "more faces of the tool's body that cut with it (optional; click again to remove)" : "more bodies that cut with it (optional): click them in the viewport or the browser (click again to remove)"}
            onClear={() => s.patchDialog({ [more]: [], active: "more" })}
            onActivate={() => s.patchDialog({ active: "more" })}
          />
        </>
      )}
      {list && list.length > 0 && (
        <>
          <span className="lbl">Piece to Keep</span>
          <select aria-label="Piece to Keep" title="Click a piece in the preview or choose it here. The other pieces will be removed." value={pieceIndex(list, chosen)} onChange={(e) => s.patchDialog(choosePiece(d, Number(e.target.value)))}>
            <option value={-1}>Select a piece</option>
            {list.map((p, i) => (
              <option key={i} value={i}>
                {p.name}
              </option>
            ))}
          </select>
        </>
      )}
    </Frame>
  );
}
