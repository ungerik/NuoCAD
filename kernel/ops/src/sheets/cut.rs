//! Surface bodies cut. Translated from `trim`, `trimCutter`, `extendedFace`, `reachPast`, `insideTest`, `splitBy` and
//! `cutTopology` of src/kernel/replicad.ts.

use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points, nearest, traces_of};
use super::{ByPart, Groups, Op, Source, json_points};
use crate::fault::{Explain, Result};
use crate::parts::{edges_of, free_edges, inside_any, inside_point, point_text, size_of, solid_count, together};
use crate::trace;
use crate::wires::{chain_wire, in_space};
use nuocad_kernel_api::{Frame, NamedPoint, SegmentChain, Topology, TrimKeep, Vec3};
use nuocad_kernel_geom::vec3::{along, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Kind, Range, Shape, Shapes, Splitter, face_over, plane_face, prism, solid_of_shell};
use std::cell::RefCell;

/// What a surface is cut with, or goes up to.
#[derive(Clone, Copy)]
pub enum Tool<'a> {
    Plane {
        origin: Vec3,
        normal: Vec3,
    },
    /// `sides`: of one that closes, everything on the picked side is kept.
    Sheet {
        body: &'a Shape,
        sides: bool,
    },
    /// A face's surface, extended past the face.
    Surface {
        body: &'a Shape,
        face: usize,
    },
    /// Curves swept along `way`.
    Curves {
        chains: &'a [SegmentChain],
        frame: &'a Frame,
        way: Vec3,
    },
}

impl Tool<'_> {
    pub fn kind(self) -> &'static str {
        match self {
            Self::Plane { .. } => "plane",
            Self::Sheet { .. } => "sheet",
            Self::Surface { .. } => "surface",
            Self::Curves { .. } => "curves",
        }
    }
    pub fn word(self) -> &'static str {
        match self {
            Self::Plane { .. } => "plane",
            Self::Sheet { .. } => "cutting sheet",
            Self::Surface { .. } => "tool face's surface",
            Self::Curves { .. } => "sketch's curves",
        }
    }
}

/// How near a picked point must be: the body's size × 1e-4, at least 1e-5 mm.
pub fn pick_tolerance(size: f64) -> f64 {
    ((if size.is_finite() && size > 0.0 { size } else { 1.0 }) * 1e-4).max(1e-5)
}

/// The centre of a shape's box.
pub fn centre_of(shape: &Shape) -> Result<Vec3> {
    let [a, b] = shape.bounds()?;
    Ok([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0])
}

/// How far past a body, and a point it is cut near, a cutting plane or surface has to reach to cross all of it.
pub fn reach_past(shape: &Shape, at: Vec3) -> Result<f64> {
    Ok(4.0 * (size_of(shape)? + dist(centre_of(shape)?, at)) + 10.0)
}

/// The shape a tool cuts `sheet` with.
pub fn cutter_of(tool: Tool, sheet: &Shape, op: Op) -> Result<Shape> {
    match tool {
        Tool::Plane { origin, normal } => {
            let n = unit_or_zero(normal);
            if !(length(n) > 0.5) {
                return Err(op.refused("the plane's normal must not be zero"));
            }
            Ok(plane_face(origin, n, reach_past(sheet, origin)?)?)
        }
        Tool::Sheet { body, .. } => Ok(body.clone()),
        Tool::Surface { body, face } => extended_face(body, face, reach_past(sheet, centre_of(body)?)?, op),
        Tool::Curves { chains, frame, way } => {
            let way = unit_or_zero(way);
            if !(length(way) > 0.5) {
                return Err(op.refused("the direction the curves are swept along must not be zero"));
            }
            let r = reach_past(sheet, frame.origin)?;
            let start = Frame { origin: along(frame.origin, way, -r), ..*frame };
            let swept = |chain: &SegmentChain| -> Result<Shape> {
                Ok(prism(&chain_wire(op.name, chain, |p| in_space(&start, p), frame.normal, op.input)?, scale(way, 2.0 * r))?)
            };
            together(&chains.iter().map(swept).collect::<Result<Vec<_>>>()?)
        }
    }
}

/// A face of a body as its whole surface: a direction that closes one whole turn from where the face starts, one without an
/// end `reach` past the face both ways, any other to its own bounds.
pub fn extended_face(body: &Shape, index: usize, reach: f64, op: Op) -> Result<Shape> {
    let faces = body.explore(Kind::Face)?;
    let face = faces.get(index).ok_or_else(|| op.refused(format!("the tool body has no face {index}")))?;
    let (own, periods) = face.surface_bounds()?;
    let used = face.range()?;
    let span = |period: Option<f64>, own: [f64; 2], used: [f64; 2]| {
        if let Some(period) = period {
            return [used[0], used[0] + period];
        }
        let ends = |x: f64| x.is_finite() && x.abs() < 1e50;
        [if ends(own[0]) { own[0] } else { used[0] - reach }, if ends(own[1]) { own[1] } else { used[1] + reach }]
    };
    let range = Range { u: span(periods[0], own.u, used.u), v: span(periods[1], own.v, used.v) };
    op.or_not_built(face_over(face, range), "the tool face's surface could not be extended")
}

/// Tells whether points lie inside a solid, or a surface that closes.
pub struct InsideTest(RefCell<Shapes>);

impl InsideTest {
    /// None for a body that is neither.
    pub fn of(body: &Shape) -> Result<Option<Self>> {
        let mut solids = body.explore(Kind::Solid)?;
        if solids.is_empty() {
            if !free_edges(body)?.is_empty() {
                return Ok(None);
            }
            for shell in body.explore(Kind::Shell)? {
                solids.push(solid_of_shell(&shell)?);
            }
        }
        Ok((!solids.is_empty()).then(|| Self(RefCell::new(solids))))
    }
    pub fn holds(&self, p: Vec3) -> Result<bool> {
        inside_any(&mut self.0.borrow_mut(), p)
    }
}

/// A shape cut by another: the faces of the result, which face of the source each comes from, and the pieces the result
/// falls into, faces joined through an edge they share that does not lie on the cutter.
pub struct Cut {
    pub faces: Shapes,
    pub source_faces: usize,
    /// None for a face of the cutter.
    pub from: Vec<Option<usize>>,
    /// The piece of each face, by one of its faces.
    pub pieces: Vec<usize>,
    /// Edges of the result that lie along the cut: no edge of the source became them.
    on_cut: ByPart<bool>,
    /// The middle of the source edge that an edge of the result came from.
    source_edges: ByPart<Vec3>,
}

impl Cut {
    pub fn is_on_cut(&self, edge: &Shape) -> bool {
        self.on_cut.get(edge) == Some(&true)
    }
    /// Whether any edge of the result lies along the cut.
    pub fn has_edges(&self) -> bool {
        self.on_cut.values.contains(&true)
    }
}

pub fn split_by(shape: &Shape, cutter: &Shape, op: Op, fuzzy: f64) -> Result<Cut> {
    let made = op.or_not_built(trace::stage("cut", || Splitter::new(&[shape], &[cutter], fuzzy)), "OCCT could not cut the surface")?;
    let result = made.shape()?;
    let sources = shape.explore(Kind::Face)?;
    let mut came = ByPart::new();
    for (k, f) in sources.iter().enumerate() {
        made.image(f)?.into_iter().for_each(|m| came.add(m, k));
    }
    let faces = result.explore(Kind::Face)?;
    let from = faces.iter().map(|f| came.get(f).copied()).collect();
    let mut source_edges = ByPart::new();
    for e in edges_of(shape)? {
        let mid = e.middle()?;
        made.image(&e)?.into_iter().for_each(|m| source_edges.add(m, mid));
    }
    let mut on_cut = ByPart::new();
    let mut holders = ByPart::new();
    for e in edges_of(&result)? {
        let new = source_edges.get(&e).is_none();
        holders.add(e.clone(), usize::MAX);
        on_cut.add(e, new);
    }
    // In the order the faces hold them, each under the first face that does.
    let mut held: Vec<(usize, Vec<usize>)> = Vec::new();
    for (k, f) in faces.iter().enumerate() {
        for e in f.explore(Kind::Edge)? {
            if on_cut.get(&e) != Some(&false) {
                continue;
            }
            let Some(at) = holders.get_mut(&e) else { continue };
            if *at == usize::MAX {
                *at = held.len();
                held.push((k, Vec::new()));
            } else {
                held[*at].1.push(k);
            }
        }
    }
    let mut groups = Groups::new(faces.len());
    for (first, others) in held {
        others.into_iter().for_each(|k| groups.join(k, first));
    }
    Ok(Cut { faces, source_faces: sources.len(), from, pieces: groups.roots(), on_cut, source_edges })
}

/// The names of what a cut kept: each face that of the source face it is a piece of, each edge that of the source edge it
/// came from, and an edge along the cut `<word>:<its face>`, or named by its two faces where both are kept.
pub fn cut_topology(out: &Shape, source: Source, cut: &Cut, kept: &[usize], tol: f64, word: &str) -> Result<Topology> {
    let traces = traces_of(source)?;
    let role = |k: usize| cut.from[k].map_or_else(|| format!("face:{k}"), |from| traces.role(from, k));
    let (mut faces, mut edges) = (Vec::new(), Vec::new());
    for &k in kept {
        faces.push(Placed { at: face_points(&cut.faces[k])?, role: role(k) });
        for e in cut.faces[k].explore(Kind::Edge)? {
            let name = if cut.is_on_cut(&e) {
                Some(format!("{word}:{}", role(k)))
            } else {
                let mid = cut.source_edges.get(&e);
                mid.and_then(|mid| nearest(&traces.edges, |t| dist(t.at, *mid))).filter(|(_, d)| *d < tol).map(|(t, _)| t.role.clone())
            };
            if let Some(role) = name.filter(|r| !r.is_empty()) {
                edges.push(NamedPoint { at: e.middle()?, role });
            }
        }
    }
    carried_topology(out, &faces, &edges, tol)
}

/// The place of the face nearest `p` within `tol`, the last of equals.
pub fn nearest_face(faces: &[Shape], p: Vec3, tol: f64) -> Result<Option<usize>> {
    let (mut best, mut least) = (None, tol);
    for (k, f) in faces.iter().enumerate() {
        let d = f.point_distance(p)?;
        if d <= least {
            (best, least) = (Some(k), d);
        }
    }
    Ok(best)
}

pub fn trim(source: Source, tool: Tool, keep: &TrimKeep) -> Result<Named> {
    let (picks, side) = match keep {
        TrimKeep::Side(p) => (std::slice::from_ref(p), Some(*p)),
        TrimKeep::Regions(list) => (&list[..], None),
    };
    let summary = format!("{} tool, keep {}", tool.kind(), json_points(picks));
    let op = Op { name: "trim", input: &summary };
    if picks.is_empty() {
        return Err(op.refused("no point to keep"));
    }
    trimmed(source, tool, picks, side, op).explain("trim", || summary.clone())
}

fn trimmed(source: Source, tool: Tool, picks: &[Vec3], side: Option<Vec3>, op: Op) -> Result<Named> {
    if solid_count(source.shape)? > 0 {
        return Err(op.refused("Trim cuts surface bodies, and a solid's faces close it: unstitch it into surfaces first"));
    }
    let tol = pick_tolerance(size_of(source.shape)?);
    let cutter = cutter_of(tool, source.shape, op)?;
    let cut = split_by(source.shape, &cutter, op, 0.0)?;
    // A body that closes parts space into its inside and its outside. Its faces are the cut: OCCT counts a point inside a
    // solid as on it.
    let inside = if matches!(tool, Tool::Sheet { sides: true, .. }) { InsideTest::of(&cutter)? } else { None };
    if cut.faces.len() == cut.source_faces {
        let what = if inside.is_some() { "cutting solid" } else { tool.word() };
        return Err(op.refused(format!("the {what} does not cut the surface")));
    }
    let wall = if inside.is_some() { together(&cutter.explore(Kind::Face)?)? } else { cutter };
    let mut kept = vec![false; cut.faces.len()];
    match (side, tool, &inside) {
        (Some(p), Tool::Plane { origin, normal }, _) => {
            let n = unit_or_zero(normal);
            let side = dot(sub(p, origin), n);
            if side.abs() < tol {
                return Err(op.refused(format!("pick inside the region to keep, not on the cut ({} lies on the plane)", point_text(p))));
            }
            for (k, f) in cut.faces.iter().enumerate() {
                let at = dot(sub(inside_point(f)?, origin), n);
                if at * side.signum() > 0.0 {
                    kept[cut.pieces[k]] = true;
                }
            }
        }
        (Some(p), _, Some(inside)) => {
            if wall.point_distance(p)? < tol {
                return Err(op.refused(format!("pick inside or outside the cutting solid, not on its boundary ({} lies on it)", point_text(p))));
            }
            let side = inside.holds(p)?;
            for (k, f) in cut.faces.iter().enumerate() {
                if inside.holds(inside_point(f)?)? == side {
                    kept[cut.pieces[k]] = true;
                }
            }
        }
        _ => {
            for &p in picks {
                if wall.point_distance(p)? < tol {
                    return Err(op.refused(format!("pick inside the region to keep, not on the cut ({} lies on it)", point_text(p))));
                }
                let k = nearest_face(&cut.faces, p, tol)?.ok_or_else(|| op.refused(format!("{} lies on no piece of the surface", point_text(p))))?;
                kept[cut.pieces[k]] = true;
            }
        }
    }
    let faces: Vec<usize> = (0..cut.faces.len()).filter(|k| kept[cut.pieces[*k]]).collect();
    if faces.is_empty() {
        return Err(op.refused("the points to keep lie on no side of the cut: nothing would be left"));
    }
    if faces.len() == cut.faces.len() {
        return Err(op.refused("every piece is kept: nothing is trimmed away"));
    }
    let out = shell_of(&faces.iter().map(|k| cut.faces[*k].clone()).collect::<Vec<_>>())?;
    let topology = cut_topology(&out, source, &cut, &faces, tol, "trim")?;
    Ok((out, topology))
}
