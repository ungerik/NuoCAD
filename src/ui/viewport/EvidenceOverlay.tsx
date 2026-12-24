// A check's evidence over the design (store `overlay`, src/ui/interference.ts): each volume two bodies share drawn in
// red through the bodies (it lies inside both), as upstream's Interference dialog shows its overlap meshes, and each gap
// as a line between its closest points, green when it holds and red when not. A comparison of two bodies
// (src/ui/compareBodies.ts) draws the material only the second has in green. Only while the design is at the revision
// it was worked out for.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useStore, type Overlay } from "../store";
import { useCadTokens } from "../theme/hooks";
import { disposeLine, lineSegments } from "./lines";

function SharedVolume({ mesh, color }: { mesh: Overlay["meshes"][number]; color: string }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(mesh.positions as number[], 3));
    g.setIndex(mesh.indices as number[]);
    return g;
  }, [mesh]);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.6, depthTest: false, side: THREE.DoubleSide }), [color]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <mesh geometry={geometry} material={material} renderOrder={3} />;
}

function Gaps({ gaps, ok, bad }: { gaps: Overlay["gaps"]; ok: string; bad: string }) {
  const lines = useMemo(() => {
    const by = (good: boolean) => gaps.filter((g) => g.ok === good).flatMap((g) => [...g.from, ...g.to]);
    return [by(true), by(false)].map((pos, k) => (pos.length ? lineSegments(pos, { color: k === 0 ? ok : bad, width: 2, depthTest: false }) : null));
  }, [gaps, ok, bad]);
  useEffect(() => () => lines.forEach((l) => l && disposeLine(l)), [lines]);
  return (
    <>
      {lines.map((l, k) => (l ? <primitive key={k} object={l} renderOrder={3} /> : null))}
    </>
  );
}

export function EvidenceOverlay() {
  const overlay = useStore((s) => s.overlay);
  const revision = useStore((s) => s.snapshot?.state.revision);
  const t = useCadTokens();
  if (!overlay || overlay.revision !== revision) return null;
  return (
    <group>
      {overlay.meshes.map((m, k) => (
        <SharedVolume key={k} mesh={m} color={m.tone === "success" ? t.form_success : t.error} />
      ))}
      {overlay.gaps.length > 0 && <Gaps gaps={overlay.gaps} ok={t.form_success} bad={t.error} />}
    </group>
  );
}
