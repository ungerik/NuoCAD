// SAVE AS MESH (upstream crates/ui-egui/src/dialogs_save_mesh.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223, Save As
// Mesh's rows: Bodies, Format and Quality) with NuoCAD's rows for what file.save_mesh takes beyond them: a chord
// tolerance, ASCII STL beside binary STL and 3MF, the unit and one file per body. The export runs as the fields change (src/ui/meshExport.ts), so the
// dialog shows the triangle count and the file's size, and Save writes the file it showed. A field the command would
// refuse (a chord out of range, no body to save) says why in the error row, and Save waits.

import { useEffect, useMemo, useState } from "react";
import { isUnmet } from "../../ops/requirements";
import { Input } from "../components/ui/index.js";
import { exportKey, meshBodies, QUALITY_CHOICES, runMeshExport, saveMeshExport, sizeText, unitHint, UNIT_CHOICES, type MeshBodies, type MeshExport, type SaveMeshState } from "../meshExport";
import { withBodies } from "../picked";
import { useStore } from "../store";
import { leftOut } from "../shell/historyMarker";
import { Frame } from "./Dialogs";

/** How long the fields rest before the export runs again (ms): typing a chord does not mesh at every key. */
const SETTLE_MS = 250;

export function SaveMeshDialog({ d }: { d: SaveMeshState }) {
  const s = useStore.getState();
  const listed = useStore((x) => x.snapshot?.bodies);
  // Each body once: a component placed more than once lists each place (BodyView.placement), and the file has them all.
  const all = useMemo(() => (listed ?? []).filter((b) => b.placement === undefined), [listed]);
  const picked = useStore((x) => x.selection), snap = useStore((x) => x.snapshot);
  const selection = useMemo(() => withBodies(picked, snap), [picked, snap]);
  const hidden = useStore((x) => x.hiddenBodies);
  const revision = useStore((x) => x.snapshot?.state.revision), rolledBack = useStore((x) => x.snapshot?.state.rolledBack);
  const design = useStore((x) => x.doc.name);
  const bodies = meshBodies(d.bodies, all, selection, hidden);
  const key = exportKey(d, bodies, design, revision);
  const [made, setMade] = useState<MeshExport | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let live = true;
    setRunning(true);
    const t = setTimeout(() => {
      void runMeshExport(d, bodies, design).then((r) => {
        if (!live) return;
        setRunning(false);
        setMade("error" in r ? null : r);
        useStore.getState().setDialogError("error" in r ? r.error : null);
      });
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);
  const current = made?.key === key ? made : null;
  const save = async () => {
    if (!current) return;
    // The picker opens before anything else is awaited: a browser allows it only straight after the click or Enter.
    const r = await saveMeshExport(d, current);
    if (r === null) return; // cancelled: the dialog stays
    useStore.getState().openDialog(null);
    useStore.getState().say(r.text, r.error);
  };
  const count = (choice: MeshBodies) => meshBodies(choice, all, selection, hidden).length;
  const option = (choice: MeshBodies, label: string) => (
    <option value={choice}>
      {label} ({count(choice)})
    </option>
  );
  const size = current?.file.bytes.length;
  // Requirements not met (the plan's Q3): listed here, and Save becomes Save anyway; the person decides.
  const unmet = (current?.requirements ?? []).filter((r) => isUnmet(r.status));
  return (
    <Frame title="SAVE AS MESH" okLabel={unmet.length ? "Save anyway" : "Save"} ok={{ enabled: current !== null, current: true, run: () => void save() }}>
      <span className="lbl">Bodies</span>
      <select value={d.bodies} title="which bodies go into the file" onChange={(e) => s.patchDialog({ bodies: e.target.value as MeshBodies })}>
        {option("selected", "Selected")}
        {option("visible", "Visible")}
        {option("all", "All")}
      </select>
      <span className="lbl">Format</span>
      <select
        value={d.format === "3mf" ? "3mf" : d.ascii ? "ascii" : "binary"}
        title="binary STL is about a fifth of the size of ASCII STL, which is text a person can read; 3MF is a zip that names its unit and keeps each body an object of its own"
        onChange={(e) => s.patchDialog(e.target.value === "3mf" ? { format: "3mf", ascii: false } : { format: "stl", ascii: e.target.value === "ascii" })}
      >
        <option value="binary">STL (binary)</option>
        <option value="ascii">STL (ASCII)</option>
        <option value="3mf">3MF</option>
      </select>
      <span className="lbl">Quality</span>
      <select
        value={d.quality}
        title="how closely the mesh follows curved faces: Standard, Fine and Finest stay within 2e-4, 5e-5 or 1e-5 of each body's size (at least 0.001 mm); Chord tolerance sets one distance in mm for every body"
        onChange={(e) => s.patchDialog({ quality: e.target.value as SaveMeshState["quality"] })}
      >
        {QUALITY_CHOICES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {d.quality === "chord" && (
        <>
          <span className="lbl">Chord (mm)</span>
          <Input unstyled numeric type="text" value={d.chord} title={`the farthest a facet may stand off a curved face, in mm: 0.001 to 1000; finer gives more triangles`} onChange={(e) => s.patchDialog({ chord: e.target.value })} />
        </>
      )}
      <span className="lbl">Units</span>
      <select value={d.units} title="the coordinates are scaled so one unit in the file is this; a 3MF names the unit, an STL holds none" onChange={(e) => s.patchDialog({ units: e.target.value as SaveMeshState["units"] })}>
        {UNIT_CHOICES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="lbl">Files</span>
      <select value={d.perBody ? "each" : "one"} title="every body in one file, or one file per body in a zip" onChange={(e) => s.patchDialog({ perBody: e.target.value === "each" })}>
        <option value="one">One file</option>
        <option value="each">One per body (zip)</option>
      </select>
      <span className="hint full" role="status">
        {running && !current ? "Meshing…" : current ? `${current.triangles.toLocaleString("en")} triangles · ${sizeText(size!)}${current.parts.length > 1 ? ` (${current.parts.length} files)` : ""}` : ""}
      </span>
      <span className="hint full">{`${unitHint(d)} Curved faces are also split at least every 17°.`}</span>
      {rolledBack && (
        <span className="hint full warn" role="alert">
          {`The history is rolled back: ${leftOut(rolledBack)} of the file.`}
        </span>
      )}
      {unmet.length > 0 && (
        <span className="hint full warn" role="alert">
          {`${unmet.length === 1 ? "A requirement is" : `${unmet.length} requirements are`} not met: ${unmet
            .slice(0, 4)
            .map((r) => `${r.prose} (${r.status}${r.why ? `: ${r.why}` : ""})`)
            .join("; ")}${unmet.length > 4 ? `; and ${unmet.length - 4} more` : ""}. The export record will name them.`}
        </span>
      )}
    </Frame>
  );
}
