// Which face a chamfer's first distance runs along (upstream chamfer_side.rs in solidcore/crates/solidcore-blend, faces_along and
// sides_kept_along_chains_tied, at b01cd951; Apache-2.0, see NOTICE and ATTRIBUTION.md): the face that faces up most (+Z) at the middle of the edge, the other one with
// `flip`. A tangent chain is one chamfer, so its first edge whose faces lean apart sets the side for the whole of it.
//
// Where no edge of a chain leans apart (the upright edges of a box), upstream goes by the order its kernel lists the
// faces in. OCCT's order is another, and moves when an earlier step is amended, so NuoCAD goes by name: the face whose
// role comes first, which is the face an edge's role names first (`side:l1|side:l2`). From there on it is upstream's
// rule: tied chains that share a face keep that face on one side, so the edges round a box alternate consistently.

/** How far apart (dot products with +Z) two faces must lean for the edge between them to set its chain's side (upstream
 *  SIDES_LEAN_APART): far above the rounding of a unit normal. */
export const LEAN_APART = 1e-9;

/** An edge of a chain: the two faces beside it (indices in the body), how far each one's outward normal leans up there,
 *  and whether the edge was picked (the others are its tangent chain). */
export interface ChainEdge {
  readonly faces: readonly [number, number];
  readonly up: readonly [number, number];
  readonly picked: boolean;
}

/** For each chain, the edge that sets its side (an index into the chain) and the face the first distance runs along
 *  there. `roleOf` names a face; the chains come in the order their edges were picked. */
export function firstFaces(chains: readonly (readonly ChainEdge[])[], flip: boolean, roleOf: (face: number) => string): { edge: number; face: number }[] {
  const apart = (e: ChainEdge) => Math.abs(e.up[0] - e.up[1]) > LEAN_APART;
  const first = (chain: readonly ChainEdge[], want: (e: ChainEdge) => boolean) => {
    const picked = chain.findIndex((e) => e.picked && want(e));
    return picked >= 0 ? picked : chain.findIndex(want);
  };
  // The face before `flip` is applied, which swaps it for the edge's other face.
  const out = chains.map((chain) => {
    const edge = first(chain, apart);
    if (edge >= 0) return { edge, face: chain[edge]!.up[1] > chain[edge]!.up[0] ? chain[edge]!.faces[1] : chain[edge]!.faces[0], tied: false };
    return { edge: Math.max(first(chain, () => true), 0), face: -1, tied: true };
  });
  const facesOf = (k: number) => chains[k]![out[k]!.edge]!.faces;
  const other = (k: number, face: number) => (facesOf(k)[0] === face ? facesOf(k)[1] : facesOf(k)[0]);
  out.forEach((root, r) => {
    if (!root.tied || root.face >= 0) return;
    const [a, b] = facesOf(r);
    root.face = roleOf(b) < roleOf(a) ? b : a;
    for (const queue = [r]; queue.length; ) {
      const k = queue.shift()!;
      const face = out[k]!.face, second = other(k, face);
      out.forEach((x, j) => {
        if (!x.tied || x.face >= 0) return;
        const beside = facesOf(j);
        if (beside.includes(face)) x.face = face;
        else if (beside.includes(second)) x.face = other(j, second);
        else return;
        queue.push(j);
      });
    }
  });
  return out.map((x, k) => ({ edge: x.edge, face: flip ? other(k, x.face) : x.face }));
}
