// INSERT MESH (src/ui/meshImport.ts): the unit for a file that states none, the gap the import welds within, which way
// up a glTF is, and a preview of each mesh at those values (its size, triangles and whether it closes), recomputed as
// the fields change. OK lands file.insert_mesh with the same values; a field the command would refuse says why.

import { useEffect, useState } from "react";
import type { MeshPreview } from "../../mesh/import";
import { Button, Input } from "../components/ui/index.js";
import { addMissingFiles, forgetMeshFile, insertMeshPreview, landInsertMesh, MESH_UNIT_CHOICES, statesUnit, type InsertMeshState } from "../meshImport";
import { useStore } from "../store";
import { Frame } from "./Dialogs";

/** How long the fields rest before the preview runs again (ms). */
const SETTLE_MS = 200;

const mm = (v: number) => Number(v.toFixed(v >= 100 ? 1 : 3)).toLocaleString("en");

export function InsertMeshDialog({ d }: { d: InsertMeshState }) {
  const s = useStore.getState();
  // The bytes change when missing files are added.
  const key = `${d.units}\u0000${d.gap}\u0000${d.up}\u0000${Object.keys(d.converted?.files ?? {}).length}\u0000${d.bytes.length}`;
  const [preview, setPreview] = useState<{ key: string; value: MeshPreview | { error: string } } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setPreview({ key, value: insertMeshPreview(d) }), SETTLE_MS);
    return () => clearTimeout(t);
  }, [key]);
  // However the dialog closes (OK, Cancel, another document), the file it read goes with it.
  useEffect(() => forgetMeshFile, []);
  const current = preview?.key === key ? preview.value : null;
  const error = current && "error" in current ? current.error : null;
  const meshes = current && "meshes" in current ? current.meshes : [];
  const gltf = d.format === "gltf" || d.format === "glb";
  return (
    <Frame title="INSERT MESH" okLabel="Insert" ok={{ enabled: current !== null && error === null, current: true, run: () => void landInsertMesh(d) }}>
      <span className="lbl">File</span>
      <span className="value" title={d.file}>{`${d.file} (${d.converted?.title ?? d.format.toUpperCase()})`}</span>
      <span className="lbl">Units</span>
      <select
        value={d.units}
        title={statesUnit(d.format) ? "the unit the file's coordinates are in: a 3MF or glTF file states it; choose another only when the file's writer got it wrong" : "the unit the file's coordinates are in: an STL, OBJ or PLY file does not say"}
        onChange={(e) => s.patchDialog({ units: e.target.value as InsertMeshState["units"] })}
      >
        {statesUnit(d.format) ? (
          <option value="">{d.statedUnit ? `As the file states (${d.statedUnit})` : "As the file states"}</option>
        ) : (
          <option value="" disabled>
            Choose the file's unit
          </option>
        )}
        {MESH_UNIT_CHOICES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="lbl">Gap (mm)</span>
      <Input unstyled numeric type="text" value={d.gap} title="points closer than this on every axis become one vertex, 0 to 10 mm; 0 joins only equal points, which leaves a file its writer rounded open" onChange={(e) => s.patchDialog({ gap: e.target.value })} />
      {gltf && (
        <>
          <span className="lbl">Up</span>
          <select value={d.up} title="which axis the file holds up: glTF's is Y, turned a quarter turn about X so it becomes Z" onChange={(e) => s.patchDialog({ up: e.target.value as "y" | "z" })}>
            <option value="y">Y up (glTF's)</option>
            <option value="z">Z up (kept as written)</option>
          </select>
        </>
      )}
      {error !== null && (
        <span className="hint full warn" role="alert">
          {error}
        </span>
      )}
      {meshes.map((m) => (
        <span key={m.name + m.min.join()} className={`hint full${m.kind === "surface" ? " warn" : ""}`}>
          {`${m.name || "(unnamed)"}: ${m.size.map(mm).join(" × ")} mm, ${m.triangles.toLocaleString("en")} triangles, ${
            m.kind === "body" ? "closed (a mesh body)" : `open (a mesh surface: ${m.open} open edges${m.overShared ? `, ${m.overShared} over-shared` : ""}; a larger gap may close it)`
          }${m.collapsed ? `, ${m.collapsed} triangles collapse` : ""}`}
        </span>
      ))}
      {d.converted?.warnings.map((w) => (
        <span key={w} className="hint full">
          {w}
        </span>
      ))}
      {d.converted && d.converted.missing.length > 0 && (
        <>
          {!d.converted.error && (
            <span className="hint full warn" title={d.converted.missing.join("\n")}>
              {`${d.converted.missing.length === 1 ? "1 image it names was" : `${d.converted.missing.length} images it names were`} not given: ${d.converted.missing.slice(0, 3).join(", ")}${d.converted.missing.length > 3 ? ", …" : ""}`}
            </span>
          )}
          <Button variant="unstyled" size="unstyled" className="btn full" title="choose the folder that holds the missing files: those it names are read, no others" onClick={() => void addMissingFiles(d)}>
            Add from Folder…
          </Button>
        </>
      )}
      {current && "warnings" in current && current.warnings.slice(0, 3).map((w) => (
        <span key={w} className="hint full">
          {w}
        </span>
      ))}
    </Frame>
  );
}
