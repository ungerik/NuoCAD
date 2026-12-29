//! The names of a sheet's parts by the curves that drew it. Translated from `sheetTopology`, `revolvedSheetTopology`,
//! `sweptSheetTopology`, `numberRepeats` and the end of `loftSheet` of src/kernel/replicad.ts.

use super::edges::name_of_two;
use super::topology::open_middles;
use crate::fault::Result;
use crate::names::{EdgePoints, Named, by_role, face_edge_points, faces_named, named_topology, number_duplicates};
use crate::parts::{corners_of, edges_of, strict_inside_point};
use crate::sweeps::pipe::{chain_closed, on_plane};
use crate::sweeps::turn::Turn;
use nuocad_kernel_api::{EdgeInfo, FaceInfo, Frame, ProfileSegment, SegmentChain, Topology, Vec3, VertexInfo};
use nuocad_kernel_geom::js::{compare, sort_by};
use nuocad_kernel_geom::points::{EPS, FacesByPoint, PointCells};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::turn::at_angle;
use nuocad_kernel_geom::vec3::{by_place, dist, dot, sub};
use nuocad_kernel_occt::Shape;
use std::collections::HashMap;

/// Numbers parts that share a name (`#2`, `#3`…) after the first, by where they lie.
fn number_repeats<T: Named>(items: &mut [T]) {
    let mut order: Vec<usize> = (0..items.len()).collect();
    sort_by(&mut order, |a, b| by_place(&items[*a].place(), &items[*b].place()));
    let mut met: HashMap<String, usize> = HashMap::new();
    for k in order {
        let role = items[k].role().to_owned();
        let n = met.entry(role.clone()).or_insert(0);
        *n += 1;
        if *n > 1 {
            items[k].number(format!("{role}#{n}"));
        }
    }
}

/// The names of an extruded sheet: `side:<curveId>` per wall; an open edge its wall's name with `bottom`, `top` or `end` by
/// where it lies. `base`: the frame where the extent starts.
pub fn wall_names(shape: &Shape, segments: &[ProfileSegment], base: &Frame, height: f64) -> Result<Topology> {
    let faces = faces_named(shape, |_, f| {
        let p = f.face_point(0.5, 0.5)?;
        let n = f.normal_near(p)?;
        Ok(format!("side:{}", segments[profile::wall(segments, on_plane(base, p), [dot(n, base.x_dir), dot(n, base.y_dir)])].curve_id()))
    })?;
    let near = 1e-6 * height.max(1.0);
    let kind_at = |p: Vec3| {
        let h = dot(sub(p, base.origin), base.normal);
        if h.abs() < near {
            "bottom"
        } else if (h - height).abs() < near {
            "top"
        } else {
            "end"
        }
    };
    let shared = |owners: &[&str]| match owners {
        [a, b] => Some(name_of_two(a, b)),
        [a] => Some(format!("seam:{a}")),
        _ => None,
    };
    sheet_names(shape, faces, kind_at, shared)
}

/// The names of a revolved sheet: `side:<curveId>` per face, by the chain it turned from and that one's turn; an open edge
/// its face's name with `start`, `end` (where the turn starts and ends) or `rim` (a circle that a chain's end turned).
pub fn revolved_names(shape: &Shape, turns: &[Turn], chains: &[SegmentChain], segments: &[ProfileSegment], frame: &Frame) -> Result<Topology> {
    // The chain whose turn brings a point back nearest one of its pieces.
    let turn_of = |p: Vec3| {
        let (mut best, mut least) = (&turns[0], f64::INFINITY);
        for (turn, chain) in turns.iter().zip(chains) {
            let back = turn.back(p, frame);
            let d = chain.iter().map(|s| profile::distance(s, back)).fold(f64::INFINITY, f64::min);
            if d < least {
                (best, least) = (turn, d);
            }
        }
        best
    };
    let all: Vec<&ProfileSegment> = segments.iter().collect();
    let faces = faces_named(shape, |_, f| {
        let inside = match strict_inside_point(f, None)? {
            Some(p) => p,
            None => f.face_point(0.5, 0.5)?,
        };
        Ok(format!("side:{}", profile::nearest(&all, turn_of(inside).back(inside, frame)).curve_id()))
    })?;
    let kind_at = |p: Vec3| {
        let turn = turn_of(p);
        if !turn.is_full() {
            let a = turn.angle_of(p);
            if at_angle(a, turn.start) {
                return "start";
            }
            if at_angle(a, turn.start + turn.sweep) {
                return "end";
            }
        }
        "rim"
    };
    let shared = |owners: &[&str]| match owners {
        [a, b] if a != b => Some(name_of_two(a, b)),
        [a, ..] => Some(format!("seam:{a}")),
        [] => None,
    };
    sheet_names(shape, faces, kind_at, shared)
}

/// The topology of a sheet: an open edge by its face and the kind of place it lies at, any other by what `shared` makes of
/// the faces that hold it, else `edge:<k>`; a corner by the faces that meet there and the kinds of the open edges that end
/// there.
fn sheet_names(
    shape: &Shape,
    mut faces: Vec<FaceInfo>,
    kind_at: impl Fn(Vec3) -> &'static str,
    shared: impl Fn(&[&str]) -> Option<String>,
) -> Result<Topology> {
    number_repeats(&mut faces);
    let face_edges = face_edge_points(shape)?;
    let mut holders = PointCells::new();
    for (f, es) in face_edges.iter().enumerate() {
        es.iter().for_each(|e| holders.add(e.mid, f));
    }
    let free = open_middles(shape)?;
    let mut open_ends = PointCells::new();
    let mut edges = Vec::new();
    for (k, e) in edges_of(shape)?.iter().enumerate() {
        let midpoint = e.middle()?;
        let owners: Vec<&str> = holders.at(midpoint).into_iter().map(|f| faces[f].role.as_str()).collect();
        let role = match owners[..] {
            [a] if !free.at(midpoint).is_empty() => {
                let kind = kind_at(midpoint);
                e.ends()?.into_iter().for_each(|p| open_ends.add(p, kind));
                Some(name_of_two(a, kind))
            }
            _ => shared(&owners),
        };
        edges.push(EdgeInfo { index: k as u32, role: role.unwrap_or_else(|| format!("edge:{k}")), of: None, midpoint });
    }
    number_repeats(&mut edges);
    by_role(&mut edges, |e, k| e.index = k);
    let at_ends = FacesByPoint::new(face_edges.iter().enumerate().flat_map(|(f, es)| es.iter().flat_map(move |e| e.ends.map(|p| (f, p)))));
    let mut vertices = Vec::new();
    for point in corners_of(shape)? {
        let mut names: Vec<&str> = at_ends.at(point).into_iter().map(|f| faces[f].role.as_str()).collect();
        let mut kinds: Vec<&str> = Vec::new();
        for kind in open_ends.at(point) {
            if !kinds.contains(&kind) {
                kinds.push(kind);
            }
        }
        names.extend(kinds);
        names.sort_by(|a, b| compare(a, b));
        vertices.push(VertexInfo { index: 0, role: names.join("|"), of: None, point });
    }
    number_duplicates(&mut vertices);
    by_role(&mut vertices, |v, k| v.index = k);
    Ok(Topology { faces, edges, vertices: Some(vertices) })
}

/// The names of a swept sheet, its faces named already: an open edge its face's name with `start` (the curves themselves),
/// `rim` (drawn along the path by an open chain's end) or `end`, a closed chain's seam `seam:<face>`.
pub fn swept_names(
    shape: &Shape,
    faces: Vec<FaceInfo>,
    drawn: &[Vec3],
    frame: &Frame,
    chains: &[SegmentChain],
    segments: &[ProfileSegment],
) -> Result<Topology> {
    let closed = chains.iter().all(|c| chain_closed(c));
    renamed(shape, faces, "sweep", |owner, p| {
        if drawn.iter().any(|d| dist(*d, p) < 1e-6) {
            return if closed { format!("seam:{owner}") } else { format!("{owner}|rim") };
        }
        let flat = dot(sub(p, frame.origin), frame.normal).abs() < 1e-7;
        let on_curves = flat && segments.iter().any(|s| profile::distance(s, on_plane(frame, p)) < 1e-6);
        format!("{owner}|{}", if on_curves { "start" } else { "end" })
    })
}

/// The names of a lofted sheet, its faces named already: an open edge on the plane of the first or the last section is the
/// loft's `start` or `end`; any other the `rim` that an open section's end draws, or a closed section's seam.
pub fn lofted_names(shape: &Shape, faces: Vec<FaceInfo>, [first, last]: [&Frame; 2], closed: bool) -> Result<Topology> {
    renamed(shape, faces, "loft", |owner, p| {
        let on = |f: &Frame| dot(sub(p, f.origin), f.normal).abs() < 1e-7;
        if on(first) {
            format!("{owner}|start")
        } else if on(last) {
            format!("{owner}|end")
        } else if closed {
            format!("seam:{owner}")
        } else {
            format!("{owner}|rim")
        }
    })
}

/// The topology of a shape with its open edges and its seams named by `name`, from the first face that holds the edge
/// (`unowned` where none does) and the edge's middle.
fn renamed(shape: &Shape, faces: Vec<FaceInfo>, unowned: &str, name: impl Fn(&str, Vec3) -> String) -> Result<Topology> {
    let mut t = named_topology(shape, faces)?;
    let face_edges = face_edge_points(shape)?;
    let holds = |es: &Vec<EdgePoints>, p: Vec3| es.iter().any(|x| dist(x.mid, p) < EPS);
    for e in &mut t.edges {
        let is_seam = e.role.strip_prefix("edge:").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if !is_seam && !e.role.strip_prefix("open:").is_some_and(|f| !f.is_empty()) {
            continue;
        }
        let owner = t.faces.iter().find(|f| face_edges.get(f.index as usize).is_some_and(|es| holds(es, e.midpoint)));
        e.role = name(owner.map_or(unowned, |f| &f.role), e.midpoint);
    }
    number_duplicates(&mut t.edges);
    by_role(&mut t.edges, |e, k| e.index = k);
    Ok(t)
}
