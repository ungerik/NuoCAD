//! What is measured on exact edges and faces: curves, bends, seams and rays.

use crate::edges::{curve_in_pieces, pieces_of};
use crate::fault::{Explain, Result, missing, refused};
use crate::parts::{Places, edges_of, faces_of, inside_point, normal_near, together};
use crate::wires::space_edge;
use nuocad_kernel_api::*;
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, length, scale, sub, unit, unit_or_zero};
use nuocad_kernel_occt::{Kind, Shape, Shapes, Surface, SurfaceBend, crossing, wire};
use std::f64::consts::PI;

/// How near a point must be to an edge's middle to name it.
const AT_MIDDLE_MM: f64 = 1e-4;
/// Bends flatter than this (1/mm) are none: a radius of 1000 km.
const FLAT: f64 = 1e-9;

fn kind_of(number: i32) -> CurveKind {
    match number {
        0 => CurveKind::Line,
        1 => CurveKind::Circle,
        2 => CurveKind::Ellipse,
        3 => CurveKind::Hyperbola,
        4 => CurveKind::Parabola,
        5 | 6 => CurveKind::Spline,
        _ => CurveKind::Other,
    }
}

/// Per edge of a list, the faces it bounds.
fn bounded(edges: &[Shape], faces: &[Shape]) -> Result<Vec<Vec<u32>>> {
    let places = Places::of(edges);
    let mut out = vec![Vec::new(); edges.len()];
    for (k, f) in faces.iter().enumerate() {
        for e in f.explore(Kind::Edge)? {
            if let Some(at) = places.find(edges, &e)
                && !out[at].contains(&(k as u32))
            {
                out[at].push(k as u32);
            }
        }
    }
    Ok(out)
}

/// A body's edges but those without a length: the points a surface closes to.
fn real_edges(shape: &Shape) -> Result<Shapes> {
    let mut out = Shapes::new();
    for e in edges_of(shape)? {
        if !e.is_degenerated()? {
            out.push(e);
        }
    }
    Ok(out)
}

pub fn edge_shapes(shape: &Shape) -> Result<Vec<EdgeShape>> {
    let read = || -> Result<Vec<EdgeShape>> {
        let edges = edges_of(shape)?;
        let owners = bounded(&edges, &faces_of(shape)?)?;
        let mut out = Vec::new();
        for (index, (e, faces)) in edges.iter().zip(owners).enumerate() {
            if !e.is_degenerated()? {
                out.push(edge_shape(index as u32, e, faces)?);
            }
        }
        Ok(out)
    };
    read().explain("edgeShapes", || "the body's edges".into())
}

fn edge_shape(index: u32, e: &Shape, faces: Vec<u32>) -> Result<EdgeShape> {
    let conic = e.conic()?;
    let kind = kind_of(conic.kind);
    let round = matches!(kind, CurveKind::Circle | CurveKind::Ellipse);
    let p = e.points_at(&[0.0, 0.5, 1.0])?;
    Ok(EdgeShape {
        index,
        kind,
        length: e.length()?,
        closed: dist(p[0], p[2]) < 1e-6 && e.curve()?.closed,
        start: p[0],
        end: p[2],
        mid: p[1],
        axis: round.then_some(Axis { origin: conic.center, direction: conic.axis }),
        radius: round.then_some(conic.radii[0]),
        minor: (kind == CurveKind::Ellipse).then_some(conic.radii[1]),
        tolerance: e.tolerance()?,
        faces,
    })
}

pub fn face_forms(shape: &Shape) -> Result<Vec<FaceForm>> {
    let read = || -> Result<Vec<FaceForm>> { faces_of(shape)?.iter().map(face_form).collect() };
    read().explain("faceForms", || "the body's faces".into())
}

fn form_of(surface: Surface) -> FormKind {
    match surface {
        Surface::Plane => FormKind::Plane,
        Surface::Cylinder => FormKind::Cylinder,
        Surface::Cone => FormKind::Cone,
        Surface::Sphere => FormKind::Sphere,
        Surface::Torus => FormKind::Torus,
        Surface::Bezier => FormKind::Bezier,
        Surface::Spline => FormKind::Spline,
        Surface::Revolution => FormKind::Revolution,
        Surface::Extrusion => FormKind::Extrusion,
        Surface::Offset => FormKind::Offset,
        Surface::Other => FormKind::Other,
    }
}

fn face_form(f: &Shape) -> Result<FaceForm> {
    let kind = form_of(f.surface()?);
    let sized = matches!(kind, FormKind::Cylinder | FormKind::Cone | FormKind::Sphere | FormKind::Torus);
    let sizes = if sized { Some(f.face_sizes()?) } else { None };
    let of = |which: &[FormKind], k: usize| sizes.filter(|_| which.contains(&kind)).map(|s| s.sizes[k]);
    let net = if kind == FormKind::Spline {
        let (s, (poles, _)) = (f.spline()?, f.poles()?);
        Some(SurfaceNet { degree: s.degree, poles: poles.map(|n| n as u32), knots: s.knots, rational: s.rational, periodic: s.periodic })
    } else {
        None
    };
    let (mut used, mut places, mut curves, mut seams) = (Shapes::new(), Places::default(), Vec::<CurveCount>::new(), Shapes::new());
    for e in f.explore(Kind::Edge)? {
        if e.is_degenerated()? {
            continue;
        }
        if places.find(&used, &e).is_some() {
            if !seams.iter().any(|s| s.is_same(&e)) {
                seams.push(e);
            }
            continue;
        }
        let kind = kind_of(e.conic()?.kind);
        match curves.iter_mut().find(|c| c.kind == kind) {
            Some(c) => c.count += 1,
            None => curves.push(CurveCount { kind, count: 1 }),
        }
        places.add(&e, used.len());
        used.push(e);
    }
    let (range, at) = (f.exact_range()?, inside_point(f)?);
    Ok(FaceForm {
        kind,
        reversed: f.is_reversed()?,
        area: f.area()?,
        tolerance: f.face_tolerance()?,
        domain: [range.u, range.v],
        at,
        normal: normal_near(f, at)?,
        loops: f.distinct(Kind::Wire)?.len() as u32,
        edges: used.len() as u32,
        seams: seams.len() as u32,
        vertices: f.distinct(Kind::Vertex)?.len() as u32,
        curves,
        axis: sizes.filter(|_| kind != FormKind::Sphere).map(|s| Axis { origin: s.origin, direction: s.axis }),
        center: sizes.filter(|_| kind == FormKind::Sphere).map(|s| s.origin),
        radius: of(&[FormKind::Cylinder, FormKind::Sphere, FormKind::Torus], 0),
        minor: of(&[FormKind::Torus], 1),
        half_angle: of(&[FormKind::Cone], 0).map(|a| Degrees(a * 180.0 / PI)),
        net,
    })
}

/// The first and second fundamental form of a surface at a place, its unit normal turned by `side`.
struct Bent {
    normal: Vec3,
    first: [f64; 3],
    second: [f64; 3],
}

/// None where the surface has no normal (a pole, a cone's tip).
fn bent(b: &SurfaceBend, side: f64) -> Option<Bent> {
    let n = cross(b.du, b.dv);
    let size = length(n);
    if !(size > 1e-12 * (1.0 + length(b.du) * length(b.dv))) {
        return None;
    }
    let normal = scale(n, side / size);
    Some(Bent { normal, first: [dot(b.du, b.du), dot(b.du, b.dv), dot(b.dv, b.dv)], second: [dot(b.duu, normal), dot(b.duv, normal), dot(b.dvv, normal)] })
}

impl Bent {
    /// The two principal bends, the larger first, positive toward the normal.
    fn principal(&self) -> [f64; 2] {
        let ([e, f, g], [l, m, n]) = (self.first, self.second);
        let det = e * g - f * f;
        let mean = (e * n - 2.0 * f * m + g * l) / (2.0 * det);
        let gauss = (l * n - m * m) / det;
        let apart = (mean * mean - gauss).max(0.0).sqrt();
        [mean + apart, mean - apart]
    }
    /// The bend along a direction of the parameters.
    fn along(&self, [a, b]: [f64; 2]) -> f64 {
        let ([e, f, g], [l, m, n]) = (self.first, self.second);
        (l * a * a + 2.0 * m * a * b + n * b * b) / (e * a * a + 2.0 * f * a * b + g * b * b)
    }
}

fn side_of(f: &Shape) -> Result<f64> {
    Ok(if f.is_reversed()? { -1.0 } else { 1.0 })
}

/// Places of a face's range that lie on the face itself, `across` along each side.
fn places_on(f: &Shape, across: usize) -> Result<Vec<[f64; 2]>> {
    let range = f.range()?;
    let share = |i: usize| (i as f64 + 0.5) / across as f64;
    let all: Vec<[f64; 2]> = (0..across).flat_map(|i| (0..across).map(move |j| (i, j))).map(|(i, j)| range.at(share(i), share(j))).collect();
    let points = f.surface_points(&all)?;
    let mut out = Vec::new();
    for (uv, p) in all.into_iter().zip(points) {
        if f.point_distance(p)? < 1e-6 {
            out.push(uv);
        }
    }
    if out.is_empty() {
        out.push(f.parameters(inside_point(f)?)?);
    }
    Ok(out)
}

pub fn face_nets(shape: &Shape, pick: &FacePick) -> Result<Vec<FaceNet>> {
    let read = || -> Result<Vec<FaceNet>> {
        let (all, edges) = (faces_of(shape)?, edges_of(shape)?);
        let places = Places::of(&edges);
        let faces = match pick {
            FacePick::All(_) => all.iter().collect(),
            FacePick::At(list) => picked("faceNets", &all, list)?,
        };
        faces.into_iter().map(|f| face_net(f, &edges, &places)).collect()
    };
    read().explain("faceNets", || "the faces' patches".into())
}

fn face_net(f: &Shape, edges: &[Shape], places: &Places) -> Result<FaceNet> {
    let range = f.exact_range()?;
    let net = f.net(&range)?;
    let mut borders = Vec::new();
    for (e, pieces) in f.explore(Kind::Edge)?.iter().zip(net.borders) {
        let edge = places.find(edges, e).ok_or_else(|| missing("faceNets", "an edge of the face is not one of the body's", "the faces' patches"))? as u32;
        let piece = |p: nuocad_kernel_occt::NetPiece| match p {
            nuocad_kernel_occt::NetPiece::Bezier { over: [from, to], points, weights } => NetPiece::Bezier { from, to, points, weights },
            nuocad_kernel_occt::NetPiece::Round { over: [from, to], center, x, y, angles: [start, end] } => NetPiece::Round { from, to, center, x, y, start, end },
        };
        borders.push(NetBorder { edge, pieces: pieces.into_iter().map(piece).collect() });
    }
    Ok(FaceNet {
        kind: form_of(net.surface),
        reversed: f.is_reversed()?,
        domain: [range.u, range.v],
        offset: net.offset,
        place: net.place.map(|p| SurfacePlace { origin: p.origin, x: p.x, y: p.y, axis: p.axis, sizes: p.sizes }),
        patches: net.patches.into_iter().map(|p| NetPatch { u: p.u, v: p.v, degree: p.degree, points: p.points, weights: p.weights }).collect(),
        borders,
    })
}

/// The faces that were picked, by their numbers.
pub fn picked<'a>(op: &str, faces: &'a [Shape], pick: &[u32]) -> Result<Vec<&'a Shape>> {
    let one = |k: &u32| faces.get(*k as usize).ok_or_else(|| missing(op, format!("the body has no face {k}"), format!("{} faces", faces.len())));
    pick.iter().map(one).collect()
}

pub fn sample_faces(shape: &Shape, pick: &FacePick, across: u32) -> Result<Vec<Vec<FaceSample>>> {
    let summary = || format!("{across} places along each side");
    if !(2..=64).contains(&across) {
        return Err(refused("sampleFaces", "2 to 64 places along each side of a face", summary()));
    }
    let read = || -> Result<Vec<Vec<FaceSample>>> {
        let all = faces_of(shape)?;
        let faces = match pick {
            FacePick::All(_) => all.iter().collect(),
            FacePick::At(list) => picked("sampleFaces", &all, list)?,
        };
        faces.into_iter().map(|f| sampled(f, across as usize)).collect()
    };
    read().explain("sampleFaces", summary)
}

fn sampled(f: &Shape, across: usize) -> Result<Vec<FaceSample>> {
    let side = side_of(f)?;
    let bends = f.surface_bends(&places_on(f, across)?)?;
    Ok(bends.iter().filter_map(|b| bent(b, side).map(|x| FaceSample { at: b.at, normal: x.normal, bends: x.principal() })).collect())
}

/// Places of a face, spread over it, with its normal there, unit long and out of the material.
pub fn sample_normals(f: &Shape, across: usize) -> Result<Vec<(Vec3, Vec3)>> {
    Ok(sampled(f, across)?.into_iter().map(|s| (s.at, s.normal)).collect())
}

/// How many places along an edge, and along each side of a face, the search for the tightest bend starts from.
const ALONG_EDGE: usize = 129;
const ACROSS_FACE: usize = 24;
/// How often the search halves its step round the best place.
const HALVINGS: usize = 40;

/// The largest value round a place, looked for in steps that are halved.
fn climb<const N: usize>(start: [f64; N], step: [f64; N], best: f64, mut value: impl FnMut([f64; N]) -> Result<Option<f64>>) -> Result<([f64; N], f64)> {
    let (mut at, mut best, mut step) = (start, best, step);
    for _ in 0..HALVINGS {
        let mut moved = true;
        let mut tries = 0;
        while moved && tries < 8 {
            moved = false;
            tries += 1;
            for k in 0..N {
                for way in [1.0, -1.0] {
                    let mut next = at;
                    next[k] += way * step[k];
                    if let Some(v) = value(next)?
                        && v > best * (1.0 + 1e-15)
                    {
                        (at, best, moved) = (next, v, true);
                    }
                }
            }
        }
        step = step.map(|s| s / 2.0);
    }
    Ok((at, best))
}

fn bend_of_edge(e: &Shape) -> Result<Option<TightestBend>> {
    if e.curve()?.is_line() {
        return Ok(None);
    }
    let at = |t: f64| -> Result<(f64, Vec3)> {
        let b = e.curve_bends(&[t])?[0];
        let speed = length(b.first);
        Ok((if speed > 1e-12 { length(cross(b.first, b.second)) / speed.powi(3) } else { 0.0 }, b.at))
    };
    let (mut best, mut place) = (0.0, 0.5);
    for i in 0..ALONG_EDGE {
        let t = i as f64 / (ALONG_EDGE - 1) as f64;
        let (k, _) = at(t)?;
        if k > best * (1.0 + 1e-12) {
            (best, place) = (k, t);
        }
    }
    if best < FLAT {
        return Ok(None);
    }
    let ([t], k) = climb([place], [1.0 / (ALONG_EDGE - 1) as f64], best, |[t]| Ok(if (0.0..=1.0).contains(&t) { Some(at(t)?.0) } else { None }))?;
    Ok(Some(TightestBend { radius: 1.0 / k, at: at(t)?.1 }))
}

fn bend_of_face(f: &Shape) -> Result<Option<TightestBend>> {
    if f.is_plane()? {
        return Ok(None);
    }
    let of = |b: &SurfaceBend| bent(b, 1.0).map(|x| x.principal().into_iter().map(f64::abs).fold(0.0, f64::max));
    // The boundary is part of the face, and a bend is often tightest there.
    let mut uv = places_on(f, ACROSS_FACE)?;
    for e in f.distinct(Kind::Edge)? {
        if !e.is_degenerated()? {
            uv.extend(e.points_on(f, &(0..=16).map(|i| f64::from(i) / 16.0).collect::<Vec<_>>())?);
        }
    }
    let bends = f.surface_bends(&uv)?;
    let (mut best, mut place) = (0.0, None);
    for (at, b) in uv.iter().zip(&bends) {
        if let Some(k) = of(b)
            && k > best * (1.0 + 1e-12)
        {
            (best, place) = (k, Some(*at));
        }
    }
    let Some(start) = place.filter(|_| best >= FLAT) else { return Ok(None) };
    let range = f.range()?;
    let step = [(range.u[1] - range.u[0]) / ACROSS_FACE as f64, (range.v[1] - range.v[0]) / ACROSS_FACE as f64];
    let inside = |p: [f64; 2]| p[0] >= range.u[0] && p[0] <= range.u[1] && p[1] >= range.v[0] && p[1] <= range.v[1];
    // A ball or a cylinder is as tight everywhere: nothing to look for.
    let (at, k) = if matches!(f.surface()?, Surface::Cylinder | Surface::Sphere) {
        (start, best)
    } else {
        climb(start, step, best, |p| {
            if !inside(p) {
                return Ok(None);
            }
            let b = f.surface_bends(&[p])?[0];
            Ok(if f.point_distance(b.at)? < 1e-6 { of(&b) } else { None })
        })?
    };
    Ok(Some(TightestBend { radius: 1.0 / k, at: f.surface_point(at)? }))
}

/// The edges with these middles.
fn edges_by_middle<'a>(op: &str, edges: &'a [Shape], middles: &[Vec3]) -> Result<Vec<&'a Shape>> {
    let all = edges.iter().map(|e| Ok(e.middle()?)).collect::<Result<Vec<Vec3>>>()?;
    let one = |p: &Vec3| -> Result<&'a Shape> {
        let at = all.iter().position(|m| dist(*m, *p) < AT_MIDDLE_MM);
        at.map(|k| &edges[k]).ok_or_else(|| missing(op, format!("no edge has its middle at {}", json_numbers(p)), format!("{} edges", edges.len())))
    };
    middles.iter().map(one).collect()
}

pub fn tightest(shape: &Shape, faces: &[u32], edges: &[Vec3]) -> Result<TightestBends> {
    let read = || -> Result<TightestBends> {
        let (all, of) = (faces_of(shape)?, real_edges(shape)?);
        Ok(TightestBends {
            faces: picked("tightest", &all, faces)?.into_iter().map(bend_of_face).collect::<Result<_>>()?,
            edges: edges_by_middle("tightest", &of, edges)?.into_iter().map(bend_of_edge).collect::<Result<_>>()?,
        })
    };
    read().explain("tightest", || format!("{} faces and {} edges", faces.len(), edges.len()))
}

/// The section of a face square to an edge, from a place on the edge into the face.
struct Section<'a> {
    face: &'a Shape,
    side: f64,
    /// The plane the section lies in.
    square: Vec3,
    /// 1 or -1: which way along the section leads into the face.
    into: f64,
}

impl Section<'_> {
    /// How the parameters change along the section, a millimetre's worth, and how the section bends there.
    fn at(&self, uv: [f64; 2]) -> Result<Option<([f64; 2], f64, Vec3)>> {
        let b = self.face.surface_bends(&[uv])?[0];
        let Some(x) = bent(&b, self.side) else { return Ok(None) };
        let way = unit_or_zero(cross(x.normal, self.square));
        if !(length(way) > 0.5) {
            return Ok(None);
        }
        let way = scale(way, self.into);
        let [e, f, g] = x.first;
        let (p, q, det) = (dot(way, b.du), dot(way, b.dv), e * g - f * f);
        let step = [(p * g - q * f) / det, (q * e - p * f) / det];
        // The section lies in a plane that the normal may lean out of: its own bend is the surface's over the cosine.
        let flat = length(sub(x.normal, scale(self.square, dot(x.normal, self.square))));
        Ok(Some((step, x.along(step) / flat, x.normal)))
    }
    /// `h` further along, by the fourth-order rule of Runge and Kutta.
    fn next(&self, uv: [f64; 2], h: f64) -> Result<Option<[f64; 2]>> {
        let plus = |s: [f64; 2], by: f64| [uv[0] + s[0] * by, uv[1] + s[1] * by];
        let Some((a, ..)) = self.at(uv)? else { return Ok(None) };
        let Some((b, ..)) = self.at(plus(a, h / 2.0))? else { return Ok(None) };
        let Some((c, ..)) = self.at(plus(b, h / 2.0))? else { return Ok(None) };
        let Some((d, ..)) = self.at(plus(c, h))? else { return Ok(None) };
        Ok(Some([0, 1].map(|k| uv[k] + h / 6.0 * (a[k] + 2.0 * b[k] + 2.0 * c[k] + d[k]))))
    }
    /// The bend at the edge, its change and that change's rate, all into the face.
    fn read(&self, uv: [f64; 2], h: f64) -> Result<Option<([f64; 3], Vec3)>> {
        let (mut bends, mut at, mut normal) = ([0.0; 4], uv, [0.0; 3]);
        for (k, bend) in bends.iter_mut().enumerate() {
            let Some((_, b, n)) = self.at(at)? else { return Ok(None) };
            *bend = b;
            if k == 0 {
                normal = n;
            }
            if k < 3 {
                let Some(next) = self.next(at, h)? else { return Ok(None) };
                at = next;
            }
        }
        let [a, b, c, d] = bends;
        // One-sided differences of second order.
        Ok(Some(([a, (-3.0 * a + 4.0 * b - c) / (2.0 * h), (2.0 * a - 5.0 * b + 4.0 * c - d) / (h * h)], normal)))
    }
}

/// Which way along `cross(normal, edge)` a face lies from a place on its edge.
fn into_face(f: &Shape, at: Vec3, normal: Vec3, square: Vec3, size: f64) -> Result<f64> {
    let way = unit_or_zero(cross(normal, square));
    let mut step = size * 1e-2;
    for _ in 0..6 {
        let far = |s: f64| f.point_distance(along(at, way, s * step));
        let (a, b) = (far(1.0)?, far(-1.0)?);
        if (a - b).abs() > step * 0.2 {
            return Ok(if a < b { 1.0 } else { -1.0 });
        }
        step /= 4.0;
    }
    Ok(1.0)
}

pub fn seams(shape: &Shape, edges: &[Vec3], samples: u32) -> Result<Vec<Option<Seam>>> {
    let summary = || format!("{} edges at {samples} places", edges.len());
    if !(3..=257).contains(&samples) {
        return Err(refused("seams", "3 to 257 places along an edge", summary()));
    }
    let read = || -> Result<Vec<Option<Seam>>> {
        let (all, of) = (faces_of(shape)?, real_edges(shape)?);
        let chosen = edges_by_middle("seams", &of, edges)?;
        let owners = bounded(&chosen.iter().map(|e| (*e).clone()).collect::<Vec<_>>(), &all)?;
        let one = |(e, at): (&Shape, Vec<u32>)| if let [a, b] = at[..] { seam(e, [a, b], &all, samples as usize).map(Some) } else { Ok(None) };
        chosen.into_iter().zip(owners).map(one).collect()
    };
    read().explain("seams", summary)
}

fn seam(e: &Shape, faces: [u32; 2], all: &[Shape], samples: usize) -> Result<Seam> {
    let own = faces.map(|k| &all[k as usize]);
    let long = e.length()?;
    let shares: Vec<f64> = (0..samples).map(|i| i as f64 / (samples - 1) as f64).collect();
    let uv = [e.points_on(own[0], &shares)?, e.points_on(own[1], &shares)?];
    let points = [own[0].surface_points(&uv[0])?, own[1].surface_points(&uv[1])?];
    let along_edge = e.curve_bends(&shares)?;
    let sides = [side_of(own[0])?, side_of(own[1])?];
    // Far enough that the differences rise over rounding, and near enough to be the bend at the edge.
    let h = (long * 2e-3).clamp(1e-3, 0.05);
    let middle = samples / 2;
    let mut into = [1.0; 2];
    for k in 0..2 {
        let (b, square) = (own[k].surface_bends(&[uv[k][middle]])?[0], unit_or_zero(along_edge[middle].first));
        if let Some(x) = bent(&b, sides[k]) {
            into[k] = into_face(own[k], along_edge[middle].at, x.normal, square, long.min(1.0))?;
        }
    }
    let mut stations = Vec::new();
    for (i, share) in shares.iter().enumerate() {
        let square = unit_or_zero(along_edge[i].first);
        let mut read = [None, None];
        for k in 0..2 {
            read[k] = Section { face: own[k], side: sides[k], square, into: into[k] }.read(uv[k][i], h)?;
        }
        let normals = match read {
            [Some((_, a)), Some((_, b))] => [a, b],
            _ => [normal_near(own[0], along_edge[i].at)?, normal_near(own[1], along_edge[i].at)?],
        };
        let angle = length(cross(normals[0], normals[1])).atan2(dot(normals[0], normals[1])) * 180.0 / PI;
        // On the way across, from the first face into the second: what changes into the first changes the other way.
        let told = if let [Some((a, _)), Some((b, _))] = read { Some(([a[0], b[0]], [-a[1], b[1]], [a[2], b[2]])) } else { None };
        stations.push(SeamStation {
            at: along_edge[i].at,
            share: *share,
            gap: dist(points[0][i], points[1][i]),
            angle: Degrees(angle),
            bends: told.map(|t| t.0),
            changes: told.map(|t| t.1),
            rates: told.map(|t| t.2),
        });
    }
    Ok(Seam { faces, length: long, stations })
}

pub fn rays(shape: &Shape, rays: &[Ray], least: f64) -> Result<Vec<Option<RayHit>>> {
    let summary = || format!("{} rays", rays.len());
    if rays.iter().any(|r| !(length(r.way) > 1e-9) || !r.from.iter().all(|x| x.is_finite())) {
        return Err(refused("rays", "a ray needs a start and a way that is not zero", summary()));
    }
    let given: Vec<[Vec3; 2]> = rays.iter().map(|r| [r.from, unit(r.way)]).collect();
    let hits = shape.struck(&given, least).explain("rays", summary)?;
    Ok(hits.into_iter().map(|h| h.map(|h| RayHit { at: h.at, distance: h.distance, face: h.face as u32 })).collect())
}

/// Each edge as exact pieces, those without a length left out.
fn as_pieces(edges: &[Shape]) -> Result<Vec<Vec<SpacePiece>>> {
    let mut out = Vec::new();
    for e in edges {
        if !e.is_degenerated()?
            && e.length()? > 1e-6
            && let Some(curve) = curve_in_pieces(e)?
        {
            out.push(pieces_of(e, &curve)?);
        }
    }
    Ok(out)
}

pub fn crossings([a, b]: [&Shape; 2], [of_a, of_b]: [&[u32]; 2]) -> Result<Vec<Vec<SpacePiece>>> {
    let read = || -> Result<Vec<Vec<SpacePiece>>> {
        let (all_a, all_b) = (faces_of(a)?, faces_of(b)?);
        let group = |faces: Vec<&Shape>| together(&faces.into_iter().cloned().collect::<Vec<_>>());
        let (a, b) = (group(picked("crossings", &all_a, of_a)?)?, group(picked("crossings", &all_b, of_b)?)?);
        let made = crossing(&a, &b, true)?.map(|s| edges_of(&s)).transpose()?;
        as_pieces(&made.unwrap_or_default())
    };
    read().explain("crossings", || format!("{} faces with {}", of_a.len(), of_b.len()))
}

pub fn project_onto(pieces: &[SpacePiece], onto: &Shape, faces: &[u32], way: Option<Vec3>) -> Result<Vec<Vec<SpacePiece>>> {
    let summary = || format!("{} pieces onto {} faces", pieces.len(), faces.len());
    if pieces.is_empty() {
        return Err(refused("projectOnto", "no curve to lay onto the faces", summary()));
    }
    if way.is_some_and(|w| !(length(w) > 1e-9)) {
        return Err(refused("projectOnto", "the way the curves go must not be zero", summary()));
    }
    let read = || -> Result<Vec<Vec<SpacePiece>>> {
        let all = faces_of(onto)?;
        let target = together(&picked("projectOnto", &all, faces)?.into_iter().cloned().collect::<Vec<_>>())?;
        let edges = pieces.iter().map(space_edge).collect::<Result<Vec<_>>>()?;
        let mut out = Vec::new();
        // One by one: what OCCT makes of a wire's edge can't be told from what it makes of the next.
        for e in edges {
            out.extend(as_pieces(&target.with_wire_laid_on(&wire(&[e])?, way)?)?);
        }
        Ok(out)
    };
    read().explain("projectOnto", summary)
}
