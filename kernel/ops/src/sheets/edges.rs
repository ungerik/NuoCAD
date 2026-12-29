//! Edges picked on a body, and how they run on from one another. Translated from `edgeWithFace`, `edgeBeside`, `closedLoop`,
//! `edgeChain`, `chainedEdges` and `circumcenter` of src/kernel/replicad.ts.

use super::Source;
use crate::fault::Result;
use crate::parts::size_of;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::{compare, number, to_precision};
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Kind, Shape};

/// `+x.toPrecision(digits)` as text.
pub fn digits(x: f64, digits: usize) -> String {
    number(to_precision(x, digits).parse().unwrap_or(f64::NAN))
}

/// `(x, y, z)` with six digits each.
pub fn point_word(p: Vec3) -> String {
    format!("({})", p.map(|x| digits(x, 6)).join(", "))
}

/// Two names as one, in their order.
pub fn name_of_two(a: &str, b: &str) -> String {
    if compare(b, a).is_lt() { format!("{b}|{a}") } else { format!("{a}|{b}") }
}

/// An edge of a body with a face beside it.
#[derive(Clone)]
pub struct Beside {
    pub edge: Shape,
    pub face: Shape,
    pub role: String,
    pub mid: Vec3,
    pub ends: [Vec3; 2],
    /// Points along it, both ends included.
    pub samples: Vec<Vec3>,
}

/// The edge whose middle lies at a point, with the first face that holds it.
pub fn edge_with_face(source: Source, at: Vec3) -> Result<Option<Beside>> {
    let tol = (size_of(source.shape)? * 1e-6).max(1e-6);
    for (k, face) in source.shape.explore(Kind::Face)?.into_iter().enumerate() {
        for edge in face.explore(Kind::Edge)? {
            let mid = edge.middle()?;
            if dist(mid, at) <= tol {
                let samples = edge.points_at(&std::array::from_fn::<_, 9, _>(|i| i as f64 / 8.0))?;
                return Ok(Some(Beside { ends: edge.ends()?, edge, face, role: source.role(k), mid, samples }));
            }
        }
    }
    Ok(None)
}

/// The same, but of the faces beside the edge the one whose surface, continued across the edge, heads most toward a point.
pub fn edge_beside(source: Source, at: Vec3, toward: Vec3) -> Result<Option<Beside>> {
    let Some(mut best) = edge_with_face(source, at)? else { return Ok(None) };
    let t = unit_or_zero(best.edge.tangent_at(0.5)?);
    let eps = (size_of(source.shape)? * 1e-4).max(1e-4);
    let mut most = f64::NEG_INFINITY;
    for (k, face) in source.shape.explore(Kind::Face)?.into_iter().enumerate() {
        if !face.explore(Kind::Edge)?.iter().any(|e| e.is_same(&best.edge)) {
            continue;
        }
        let n = unit_or_zero(face.normal_near(best.mid)?);
        let mut out = unit_or_zero(cross(t, n));
        if face.point_distance(along(best.mid, out, eps))? < eps * 0.5 {
            out = scale(out, -1.0);
        }
        let score = dot(out, unit_or_zero(sub(toward, best.mid)));
        if score > most {
            (most, best.face, best.role) = (score, face, source.role(k));
        }
    }
    Ok(Some(best))
}

/// The order edges run in round one closed loop, by their ends; none when they close none.
pub fn closed_loop(ends: &[[Vec3; 2]]) -> Option<Vec<usize>> {
    const TOL: f64 = 1e-4;
    let first = ends.first()?;
    if ends.len() == 1 {
        return (dist(first[0], first[1]) < TOL).then(|| vec![0]);
    }
    let (mut order, mut at) = (vec![0], first[1]);
    while order.len() < ends.len() {
        let next = (0..ends.len()).find(|k| !order.contains(k) && ends[*k].iter().any(|p| dist(*p, at) < TOL))?;
        let [a, b] = ends[next];
        at = if dist(a, at) < TOL { b } else { a };
        order.push(next);
    }
    (dist(at, first[0]) < TOL).then_some(order)
}

/// Edges in the order of a chain, each with whether it runs along it.
pub struct Chain {
    pub order: Vec<(usize, bool)>,
    pub closed: bool,
}

/// The order edges run in along one chain, by their ends; none when they make none (a gap, or three at a corner).
pub fn edge_chain(ends: &[[Vec3; 2]], tol: f64) -> Option<Chain> {
    let near = |a: Vec3, b: Vec3| dist(a, b) < tol;
    let first = ends.first()?;
    if ends.len() == 1 {
        return Some(Chain { order: vec![(0, true)], closed: near(first[0], first[1]) });
    }
    let meets = |p: Vec3| ends.iter().flatten().filter(|q| near(**q, p)).count();
    if ends.iter().flatten().any(|p| meets(*p) > 2) {
        return None;
    }
    // An open chain starts at the end no other edge meets.
    let start = ends.iter().enumerate().find_map(|(k, e)| if meets(e[0]) == 1 { Some((k, true)) } else { (meets(e[1]) == 1).then_some((k, false)) });
    let start = start.unwrap_or((0, true));
    let from = |(k, forward): (usize, bool)| ends[k][usize::from(!forward)];
    let to = |(k, forward): (usize, bool)| ends[k][usize::from(forward)];
    let (mut order, mut at) = (vec![start], to(start));
    while order.len() < ends.len() {
        let k = (0..ends.len()).find(|k| !order.iter().any(|(j, _)| j == k) && ends[*k].iter().any(|p| near(*p, at)))?;
        let next = (k, near(ends[k][0], at));
        order.push(next);
        at = to(next);
    }
    Some(Chain { order, closed: near(at, from(start)) })
}

/// Edges in the order they meet end to end, each next the one whose end lies nearest the chain's free end, from the first.
pub fn chained_edges(edges: &[Shape]) -> Result<Vec<&Shape>> {
    if edges.len() < 3 {
        return Ok(edges.iter().collect());
    }
    let ends = edges.iter().map(|e| Ok(e.points_at(&[0.0, 1.0])?)).collect::<Result<Vec<_>>>()?;
    let mut left: Vec<usize> = (1..edges.len()).collect();
    let (mut out, mut at) = (vec![&edges[0]], ends[0][1]);
    while !left.is_empty() {
        let (mut best, mut least, mut far) = (0, f64::INFINITY, at);
        for (i, k) in left.iter().enumerate() {
            let (p, q) = (ends[*k][0], ends[*k][1]);
            let (dp, dq) = (dist(p, at), dist(q, at));
            if dp.min(dq) < least {
                (best, least, far) = (i, dp.min(dq), if dp <= dq { q } else { p });
            }
        }
        out.push(&edges[left.remove(best)]);
        at = far;
    }
    Ok(out)
}

/// The centre of the circle through three points in space.
fn circumcenter(a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let (ab, ac) = (sub(b, a), sub(c, a));
    let n = cross(ab, ac);
    let n2 = dot(n, n);
    let (t1, t2) = (cross(n, ab), cross(ac, n));
    let (k1, k2) = (dot(ac, ac) / (2.0 * n2), dot(ab, ab) / (2.0 * n2));
    std::array::from_fn(|k| a[k] + t1[k] * k1 + t2[k] * k2)
}

/// The centre and the axis of an edge that is a circle or a part of one, from its points.
pub fn circle_of(edge: &Shape) -> Result<Option<(Vec3, Vec3)>> {
    let curve = edge.curve()?;
    if !curve.is_circle() {
        return Ok(None);
    }
    let [a, b, c] = if curve.closed {
        let p = edge.points_at(&[0.0, 1.0 / 3.0, 2.0 / 3.0])?;
        [p[0], p[1], p[2]]
    } else {
        [edge.ends()?[0], edge.point_at(0.25)?, edge.middle()?]
    };
    let center = circumcenter(a, b, c);
    let toward = if curve.closed { b } else { c };
    Ok(Some((center, unit_or_zero(cross(sub(a, center), sub(toward, center))))))
}
