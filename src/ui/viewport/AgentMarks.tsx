// What an agent lit for the user (view.highlight; src/ui/agent/marks.ts): faces and bodies tinted in the agent colour,
// edges in a rimmed agent-coloured line, corners as dots, a sketch's curves as lines, all drawn over the model, and the
// agent's note beside them. Drawn in the shared scene, so the agent's own pictures show the marks too (the note is HTML,
// in viewport pictures only).

import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import type { DisplayTessellation, Vec3 } from "../../kernel/types";
import type { BodyView } from "../../runtime/protocol";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { clearAgentMarks, useAgentMarks } from "../agent/marks";
import { litNow, pointsOf, type Found } from "../../view/refs";
import type { ViewScene } from "../../view/scene";
import { cutAway } from "../../view/section";
import { curvePolyline } from "../../sketch/geom";
import { camera } from "./camera";
import { useOriginSize } from "./ConstructionPlanes";
import { disposeLine, lineSegments } from "./lines";
import { edgePositions, FacesTint, tintForPicture, toWorld, type DrawnOn, type OwnObject } from "./scene";
import { toScreen } from "./view";
import { cutDesign } from "../section/shown";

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

const markLines = (positions: ArrayLike<number>) => [lineSegments(positions, { color: FIXED.agent_rim, width: 6, depthTest: false }), lineSegments(positions, { color: FIXED.agent, width: 3, depthTest: false })];

function Lines({ positions }: { positions: Float32Array | number[] }) {
  const lines = useMemo(() => markLines(positions), [positions]);
  useEffect(() => () => lines.forEach(disposeLine), [lines]);
  return (
    <>
      {lines.map((l, i) => (
        <primitive key={i} object={l} renderOrder={8 + i} />
      ))}
    </>
  );
}

function dot(at: Vec3): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(at), 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ color: FIXED.agent, size: 11, sizeAttenuation: false, depthTest: false }));
}
const freeDot = (d: ReturnType<typeof dot>) => (d.geometry.dispose(), d.material.dispose());

function Dot({ at }: { at: Vec3 }) {
  const obj = useMemo(() => dot(at), [at]);
  useEffect(() => () => freeDot(obj), [obj]);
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

const bodyIn = (s: ViewScene, body: { readonly name: string; readonly placement?: number }): BodyView | undefined =>
  s.snapshot?.bodies.find((x) => x.name === body.name && (x.placement ?? 0) === (body.placement ?? 0) && !s.hiddenBodies.has(x.name));

/** A marked edge as such a picture shows it: what the cut leaves of it. */
export function edgeMarkForPicture(s: ViewScene, body: { readonly name: string; readonly placement?: number }, edge: number): OwnObject | null {
  const b = bodyIn(s, body), mesh = b && s.meshes.get(b.meshId), positions = mesh ? edgePositions(mesh, edge) : [];
  if (!positions.length) return null;
  const object = new THREE.Group(), lines = markLines(positions);
  lines.forEach((l, i) => object.add(Object.assign(l, { renderOrder: 8 + i })));
  return { object, free: () => lines.forEach(disposeLine) };
}

/** A marked corner as such a picture shows it: nothing where the cut takes it away. */
export function cornerMarkForPicture(s: ViewScene, body: { readonly name: string; readonly placement?: number }, at: Vec3): OwnObject | null {
  if (!bodyIn(s, body) || cutAway(s, at)) return null;
  const object = Object.assign(dot(at), { renderOrder: 10 });
  return { object, free: () => void freeDot(object) };
}

/** A marked face, or a whole body (`face` null), as a picture of the agent's shows it that cuts the bodies its own way:
 *  tinted on what the picture leaves of it; null where it leaves the body out or fades it. */
export function markForPicture(s: ViewScene, body: { readonly name: string; readonly placement?: number }, face: number | null): OwnObject | null {
  const b = bodyIn(s, body), mesh = b && !s.picture?.faded.has(b) ? s.meshes.get(b.meshId) : undefined;
  return mesh ? tintForPicture(mesh, face === null ? mesh.faces.map((_, k) => k) : [face], FIXED.agent) : null;
}

/** The marks in the scene: inside the viewport's <Canvas>. */
export function AgentMarks3D() {
  const { found } = useMarked();
  const snapshot = useStore((s) => s.snapshot);
  const shown = useStore(cutDesign), meshes = shown.meshes;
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
          return p ? <Dot key={key} at={p.at} /> : null;
        }
        const b = snapshot.bodies.find((x) => x.name === f.body);
        if (!b) return null;
        const on: DrawnOn = { on: [{ body: b.name, placement: b.placement ?? 0 }] };
        if (f.kind === "vertex") {
          const v = b.vertices?.[f.index];
          return v ? <group key={key} userData={{ ...on, cut: (s) => cornerMarkForPicture(s, b, v.point) } satisfies DrawnOn}>{!cutAway(shown, v.point) && <Dot at={v.point} />}</group> : null;
        }
        const mesh: DisplayTessellation | undefined = meshes.get(b.meshId);
        if (!mesh) return null;
        if (f.kind === "edge") return <group key={key} userData={{ ...on, cut: (s) => edgeMarkForPicture(s, b, f.index) } satisfies DrawnOn}><Lines positions={edgePositions(mesh, f.index)} /></group>;
        const faces = f.kind === "face" ? [f.index] : mesh.faces.map((_, k) => k);
        return <group key={key} userData={{ ...on, tint: true, cut: (s) => markForPicture(s, b, f.kind === "face" ? f.index : null) } satisfies DrawnOn}><FacesTint mesh={mesh} faces={faces} color={FIXED.agent} /></group>;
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
