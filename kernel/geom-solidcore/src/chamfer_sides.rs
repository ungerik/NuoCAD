// SPDX-License-Identifier: Apache-2.0
//! Which face a chamfer's first distance runs along. Translated from NuoCAD's src/kernel/chamferSides.ts, which follows
//! solidcraft (faces_along and sides_kept_along_chains_tied of solidcore-blend blend/chamfer_side.rs, Apache-2.0, see NOTICE
//! and ATTRIBUTION.md) at b01cd9515700fedc2f2bc2051b472dc93859d65e: the face that faces up most (+Z) at the middle of the
//! edge, the other one with `flip`. A tangent chain is one chamfer, so its first edge whose faces lean apart sets the side
//! for the whole of it.
//!
//! Where no edge of a chain leans apart (the upright edges of a box), upstream goes by the order its kernel lists the faces
//! in. OCCT's order is another, and moves when an earlier step is amended, so NuoCAD goes by name: the face whose role comes
//! first, which is the face an edge's role names first (`side:l1|side:l2`). From there on it is upstream's rule: tied chains
//! that share a face keep that face on one side, so the edges round a box alternate consistently.

use nuocad_kernel_geom::js::compare;
use std::cmp::Ordering;
use std::collections::VecDeque;

/// How far apart (dot products with +Z) two faces must lean for the edge between them to set its chain's side (upstream
/// SIDES_LEAN_APART): far above the rounding of a unit normal.
pub const LEAN_APART: f64 = 1e-9;

/// An edge of a chain: the two faces beside it (indices in the body), how far each one's outward normal leans up there, and
/// whether the edge was picked (the others are its tangent chain).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ChainEdge {
    pub faces: [usize; 2],
    pub up: [f64; 2],
    pub picked: bool,
}

/// The edge that sets a chain's side, by its place in the chain, and the face the first distance runs along there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FirstFace {
    pub edge: usize,
    pub face: usize,
}

/// What sets the side of each chain. `role_of` names a face; the chains come in the order their edges were picked, and none
/// is empty.
pub fn first_faces<'a>(chains: &[Vec<ChainEdge>], flip: bool, role_of: impl Fn(usize) -> &'a str) -> Vec<FirstFace> {
    let first = |chain: &[ChainEdge], want: &dyn Fn(&ChainEdge) -> bool| chain.iter().position(|e| e.picked && want(e)).or_else(|| chain.iter().position(want));
    // The face before `flip` is applied, which swaps it for the edge's other face; none yet where the chain is tied.
    let mut out: Vec<(usize, Option<usize>)> = chains
        .iter()
        .map(|chain| match first(chain, &|e| (e.up[0] - e.up[1]).abs() > LEAN_APART) {
            Some(edge) => (edge, Some(chain[edge].faces[usize::from(chain[edge].up[1] > chain[edge].up[0])])),
            None => (first(chain, &|_| true).unwrap_or(0), None),
        })
        .collect();
    let beside: Vec<[usize; 2]> = chains.iter().zip(&out).map(|(chain, (edge, _))| chain[*edge].faces).collect();
    let other = |k: usize, face: usize| if beside[k][0] == face { beside[k][1] } else { beside[k][0] };
    for r in 0..out.len() {
        if out[r].1.is_some() {
            continue;
        }
        let [a, b] = beside[r];
        let own = if compare(role_of(b), role_of(a)) == Ordering::Less { b } else { a };
        out[r].1 = Some(own);
        let mut queue = VecDeque::from([(r, own)]);
        while let Some((k, face)) = queue.pop_front() {
            let second = other(k, face);
            for j in 0..out.len() {
                if out[j].1.is_some() {
                    continue;
                }
                let next = if beside[j].contains(&face) {
                    face
                } else if beside[j].contains(&second) {
                    other(j, second)
                } else {
                    continue;
                };
                out[j].1 = Some(next);
                queue.push_back((j, next));
            }
        }
    }
    let faced = |(k, (edge, face)): (usize, (usize, Option<usize>))| {
        let face = face.unwrap_or(beside[k][0]);
        FirstFace { edge, face: if flip { other(k, face) } else { face } }
    };
    out.into_iter().enumerate().map(faced).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAMES: [&str; 4] = ["a", "b", "c", "d"];

    fn edge(faces: [usize; 2], up: [f64; 2]) -> ChainEdge {
        ChainEdge { faces, up, picked: true }
    }
    fn sides(chains: &[Vec<ChainEdge>], flip: bool) -> Vec<(usize, usize)> {
        first_faces(chains, flip, |f| NAMES[f]).into_iter().map(|x| (x.edge, x.face)).collect()
    }

    #[test]
    fn takes_the_face_that_leans_up_most_at_the_first_edge_that_tells_a_picked_one_first() {
        assert_eq!(sides(&[vec![edge([0, 1], [0.0, 1.0])]], false), [(0, 1)]);
        assert_eq!(sides(&[vec![edge([0, 1], [0.0, 1.0])]], true), [(0, 0)]);
        let not_picked = ChainEdge { picked: false, ..edge([0, 1], [0.0, 1.0]) };
        assert_eq!(sides(&[vec![not_picked, edge([1, 2], [0.0, 0.0]), edge([2, 3], [1.0, 0.0])]], false), [(2, 2)]);
        // None of the picked ones tells: the one that does.
        assert_eq!(sides(&[vec![edge([1, 2], [0.0, 0.0]), not_picked]], false), [(1, 1)]);
        // As near as the rounding of a normal is no lean.
        assert_eq!(sides(&[vec![edge([1, 0], [1.0, 1.0 - 1e-10])]], false), [(0, 0)]);
    }

    #[test]
    fn goes_by_name_in_a_tie_and_stays_on_one_side_of_the_faces_tied_edges_share() {
        // The four upright edges of a box: a|b, b|c, c|d, d|a.
        let ring: Vec<Vec<ChainEdge>> = [[0, 1], [1, 2], [2, 3], [3, 0]].map(|f| vec![edge(f, [0.0, 0.0])]).to_vec();
        let faces: Vec<usize> = sides(&ring, false).iter().map(|x| x.1).collect();
        assert_eq!(faces[0], 0);
        assert_eq!(sides(&[vec![edge([1, 0], [0.0, 0.0])]], false), [(0, 0)]);
        for (k, (_, face)) in sides(&ring, true).into_iter().enumerate() {
            assert_ne!(face, faces[k]);
            assert!(ring[k][0].faces.contains(&face));
        }
        // Every face is the first face of both its edges, or of neither.
        for f in 0..NAMES.len() {
            let own: Vec<bool> = (0..4).filter(|k| ring[*k][0].faces.contains(&f)).map(|k| faces[k] == f).collect();
            assert_eq!(own[0], own[1]);
        }
    }
}
