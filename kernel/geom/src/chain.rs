//! Edges that run on from one another. Translated from src/kernel/replicad.ts: `edgeChain`.

use crate::vec3::dist;
use nuocad_kernel_api::Vec3;

/// The place of an edge in a chain, and whether it runs along it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    pub edge: usize,
    pub forward: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chain {
    pub order: Vec<Link>,
    pub closed: bool,
}

/// The order edges (by their ends) run in along one chain, each forward or reversed; none when they do not make one chain
/// (a gap, or three edges at a corner).
pub fn edge_chain(ends: &[[Vec3; 2]], tol: f64) -> Option<Chain> {
    if let [[a, b]] = ends {
        return Some(Chain { order: vec![Link { edge: 0, forward: true }], closed: dist(*a, *b) < tol });
    }
    let meets = |p: Vec3| ends.iter().flatten().filter(|q| dist(**q, p) < tol).count();
    if ends.iter().flatten().any(|p| meets(*p) > 2) {
        return None;
    }
    // An open chain starts at the end no other edge meets.
    let open = ends
        .iter()
        .enumerate()
        .find_map(|(edge, [a, b])| if meets(*a) == 1 { Some(Link { edge, forward: true }) } else { (meets(*b) == 1).then_some(Link { edge, forward: false }) });
    let start = open.unwrap_or(Link { edge: 0, forward: true });
    let end_of = |l: Link, last: bool| ends[l.edge][usize::from(l.forward == last)];
    if ends.is_empty() {
        return None;
    }
    let mut order = vec![start];
    let mut at = end_of(start, true);
    while order.len() < ends.len() {
        let edge = ends.iter().enumerate().position(|(k, e)| !order.iter().any(|l| l.edge == k) && e.iter().any(|p| dist(*p, at) < tol))?;
        let next = Link { edge, forward: dist(ends[edge][0], at) < tol };
        order.push(next);
        at = end_of(next, true);
    }
    Some(Chain { order, closed: dist(at, end_of(start, false)) < tol })
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Vec3 = [0.0, 0.0, 0.0];
    const B: Vec3 = [1.0, 0.0, 0.0];
    const C: Vec3 = [1.0, 1.0, 0.0];
    const D: Vec3 = [0.0, 1.0, 0.0];

    fn links(of: &[(usize, bool)]) -> Vec<Link> {
        of.iter().map(|(edge, forward)| Link { edge: *edge, forward: *forward }).collect()
    }

    #[test]
    fn a_ring_runs_from_its_first_edge() {
        let ring = edge_chain(&[[A, B], [C, D], [C, B], [D, A]], 1e-6).unwrap();
        assert_eq!(ring, Chain { order: links(&[(0, true), (2, false), (1, true), (3, true)]), closed: true });
    }

    #[test]
    fn an_open_chain_runs_from_a_free_end() {
        let open = edge_chain(&[[B, C], [B, A], [C, D]], 1e-6).unwrap();
        assert_eq!(open, Chain { order: links(&[(1, false), (0, true), (2, true)]), closed: false });
    }

    #[test]
    fn a_gap_or_a_fork_is_no_chain() {
        assert_eq!(edge_chain(&[[A, B], [C, D]], 1e-6), None);
        assert_eq!(edge_chain(&[[A, B], [A, C], [A, D]], 1e-6), None);
    }
}
