// What an agent lit for the user (view.highlight; src/ui/agent/marks.ts): faces and bodies tinted in the agent colour,
// edges in a rimmed agent-coloured line, corners as dots, a sketch's curves as lines, all drawn over the model, and the
// agent's note beside them. Drawn in the shared scene, so the agent's own pictures show the marks too (the note is HTML,
// in viewport pictures only).

import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import type { DisplayTessellation } from "../../kernel/types";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { clearAgentMarks, useAgentMarks } from "../agent/marks";
import { litNow, pointsOf, type Found } from "../../view/refs";
import { curvePolyline } from "../../sketch/geom";
import { camera } from "./camera";
import { useOriginSize } from "./ConstructionPlanes";
import { disposeLine, lineSegments } from "./lines";
import { edgePositions, FacesTint, toWorld, type DrawnOn } from "./scene";
import { toScreen } from "./view";

/** Everything the marks name now (a ref that names nothing now draws nothing). */
function useMarked(): { found: Found[]; note: string | null } {
  const marks = useAgentMarks((m) => m.marks);
  const snapshot = useStore((s) => s.snapshot);
  const meshes = useStore((s) => s.meshes);
  return useMemo(() => {
    return { found: litNow(marks, useStore.getState()) ?? [], note: marks?.note ?? null };
    // The snapshot and meshes decide what the refs name.
  }, [marks, snapshot, meshes]);
}

function Lines({ positions }: { positions: Float32Array | number[] }) {
  const lines = useMemo(() => [lineSegments(positions, { color: FIXED.agent_rim, width: 6, depthTest: false }), lineSegments(positions, { color: FIXED.agent, width: 3, depthTest: false })], [positions]);
  useEffect(() => () => lines.forEach(disposeLine), [lines]);
  return (
    <>
      {lines.map((l, i) => (
        <primitive key={i} object={l} renderOrder={8 + i} />
      ))}
    </>
  );
}

function Dots({ points }: { points: readonly (readonly [number, number, number])[] }) {
  const obj = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(points.flat()), 3));
    return new THREE.Points(g, new THREE.PointsMaterial({ color: FIXED.agent, size: 11, sizeAttenuation: false, depthTest: false }));
  }, [points]);
  useEffect(() => () => (obj.geometry.dispose(), (obj.material as THREE.Material).dispose()), [obj]);
  return <primitive object={obj} renderOrder={10} />;
}

/** A construction plane's edges, or a construction axis, where the view draws them now. */
function DatumOutline({ of }: { of: Found }) {
  const size = useOriginSize();
  const snapshot = useStore((s) => s.snapshot);
  const meshes = useStore((s) => s.meshes);
  const positions = useMemo(() => {
    const [a, b, c, d] = pointsOf(of, useStore.getState(), camera.get());
    return a && b ? (c && d ? [a, b, b, c, c, d, d, a] : [a, b]).flat() : null;
    // The zoom, the design and its meshes decide the square, and how long the axis is.
  }, [of, size, snapshot, meshes]);
  return positions && <Lines positions={positions} />;
}

/** The marks in the scene: inside the viewport's <Canvas>. */
export function AgentMarks3D() {
  const { found } = useMarked();
  const snapshot = useStore((s) => s.snapshot);
  const meshes = useStore((s) => s.meshes);
  if (!found.length || !snapshot) return null;
  return (
    <>
      {found.map((f, i) => {
        const key = `${i}-${JSON.stringify(f)}`;
        if (f.kind === "sketch") {
          const k = snapshot.sketches.find((x) => x.stepId === f.step);
          if (!k) return null;
          const pos: number[] = [];
          for (const c of k.curves) {
            const pts = curvePolyline(k, c).map((p) => toWorld(k.frame, p));
            for (let j = 0; j + 1 < pts.length; j++) pos.push(pts[j]!.x, pts[j]!.y, pts[j]!.z, pts[j + 1]!.x, pts[j + 1]!.y, pts[j + 1]!.z);
          }
          return pos.length ? <Lines key={key} positions={pos} /> : null;
        }
        if (f.kind === "cplane" || f.kind === "caxis") return <DatumOutline key={key} of={f} />;
        if (f.kind === "cpoint") {
          const p = snapshot.points?.find((x) => x.id === f.step);
          return p ? <Dots key={key} points={[p.at]} /> : null;
        }
        const b = snapshot.bodies.find((x) => x.name === f.body);
        if (!b) return null;
        const on: DrawnOn = { on: [{ body: b.name, placement: b.placement ?? 0 }] };
        if (f.kind === "vertex") {
          const v = b.vertices?.[f.index];
          return v ? <group key={key} userData={on}><Dots points={[v.point]} /></group> : null;
        }
        const mesh: DisplayTessellation | undefined = meshes.get(b.meshId);
        if (!mesh) return null;
        if (f.kind === "edge") return <group key={key} userData={on}><Lines positions={edgePositions(mesh, f.index)} /></group>;
        const faces = f.kind === "face" ? [f.index] : mesh.faces.map((_, k) => k);
        return <group key={key} userData={{ ...on, tint: true }}><FacesTint mesh={mesh} faces={faces} color={FIXED.agent} /></group>;
      })}
    </>
  );
}

/** The agent's note beside what it lit, following the camera; Esc clears the marks. Outside the <Canvas>. */
export function AgentNote() {
  const { found, note } = useMarked();
  const [, setTick] = useState(0);
  useEffect(() => camera.subscribe(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!found.length) return;
    const onKey = (e: KeyboardEvent) => void (e.key === "Escape" && clearAgentMarks());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [found.length]);
  if (!note || !found.length) return null;
  const s = useStore.getState();
  const pts = pointsOf(found[0]!, s, camera.get());
  if (!pts.length) return null;
  const c = [0, 1, 2].map((i) => pts.reduce((n, p) => n + p[i]!, 0) / pts.length) as unknown as [number, number, number];
  const at = toScreen(c);
  if (!at) return null;
  return (
    <div className="agent-note" style={{ left: at.x + 14, top: at.y - 12 }} role="note">
      {note}
    </div>
  );
}
