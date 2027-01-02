// CENTER OF MASS (NuoCAD's own window over inspect.center_of_mass): the bodies picked, or all of the design with every
// placement of a component, what they weigh, and the centre, marked by a cross in the view. It follows the design and the
// picks without a button. Its logic is src/ui/centerOfMass.ts.

import { useEffect, useState } from "react";
import type { CenterOfMassResult } from "../../ops/commands/inspect.center_of_mass";
import { centerOverlay, centerText, massRows, readCenterOfMass, skippedRows, type CenterOfMassState } from "../centerOfMass";
import { rolledTo, useStore } from "../store";
import { guessedText, massText } from "../weights";
import { Chip, Frame } from "./Dialogs";

export function CenterOfMassDialog({ d }: { d: CenterOfMassState }) {
  const s = useStore.getState();
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0), back = useStore(rolledTo);
  const [r, setR] = useState<CenterOfMassResult | null>(null);
  const asked = JSON.stringify(d.bodies);
  useEffect(() => {
    let left = false;
    void readCenterOfMass(d.bodies).then((a) => {
      if (left) return;
      if ("error" in a) {
        setR(null);
        s.setOverlay(null);
        return s.setDialogError(a.error);
      }
      s.setDialogError(null);
      setR(a.result);
      const boxes = (useStore.getState().snapshot?.state.bodies ?? []).filter((b) => a.result.bodies.some((x) => x.body === b.name)).map((b) => b.measures.bbox);
      const size = Math.max(0, ...boxes.flatMap((b) => [0, 1, 2].map((i) => b.max[i]! - b.min[i]!)));
      s.setOverlay(centerOverlay(a.result.center, a.revision, size));
    });
    return () => void (left = true);
  }, [asked, revision, back]);
  const rows = r ? massRows(r) : [];
  const guessed = r && guessedText(r.without_material);
  return (
    <Frame title="CENTER OF MASS" cancelLabel="Close">
      <span className="lbl">Bodies</span>
      <Chip text={d.bodies.length ? d.bodies.join(", ") : "All bodies"} filled={d.bodies.length > 0} active title="click bodies in the viewport or the browser (click again to remove); none: the whole design, every placement counted" onClear={() => s.patchDialog({ bodies: [] })} />
      {r && (
        <>
          <span className="lbl">Mass</span>
          <b role="status">{massText(r.mass_g)}</b>
          <span className="lbl">Center</span>
          <span style={{ whiteSpace: "nowrap" }} title="in world coordinates; the cross in the view marks it">{centerText(r.center)}</span>
          <div className="full results" role="group" aria-label="Bodies counted">
            {rows.slice(0, 30).map((x) => (
              <div key={x.name} className="row" title={`${x.name}: ${x.material}`}>
                <span>{x.places > 1 ? `${x.name} (${x.places} times)` : x.name}</span>
                <span>{`${x.material}, ${x.mass}`}</span>
              </div>
            ))}
            {rows.length > 30 && <div className="row"><span>{`${rows.length - 30} more`}</span></div>}
            {skippedRows(r).map((x) => (
              <div key={`skipped ${x.name}`} className="row">
                <span>{x.name}</span>
                <span>{`not counted: ${x.reason.replace(" (body.mass)", "")}`}</span>
              </div>
            ))}
          </div>
          {guessed && <span className="hint full">{guessed}</span>}
        </>
      )}
    </Frame>
  );
}
