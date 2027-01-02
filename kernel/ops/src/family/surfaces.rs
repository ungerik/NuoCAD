//! Surface bodies.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::sheets::cut::Tool;
use crate::sheets::split::{CutWith, With};
use crate::sheets::{Source, blend, boundary, corner, cut, drawn, extend, fair, fill, join, matched, patch, ruled, split, untrim};
use crate::{Outcome, Session};
use nuocad_kernel_api::*;
use std::rc::Rc;

/// The body a tool names.
fn tool_body(session: &Session, op: &str, tool: &TrimTool) -> Result<Option<Rc<Body>>> {
    match tool {
        TrimTool::Sheet { body, .. } | TrimTool::Surface { body, .. } => session.body(op, *body).map(Some),
        TrimTool::Plane { .. } | TrimTool::Curves { .. } => Ok(None),
    }
}

fn tool_of<'a>(tool: &'a TrimTool, own: Option<&'a Rc<Body>>, op: &str) -> Result<Tool<'a>> {
    let body = || own.map(|b| &b.shape).ok_or_else(|| crate::fault::missing(op, "the tool names no body", ""));
    Ok(match tool {
        TrimTool::Plane { origin, normal } => Tool::Plane { origin: *origin, normal: *normal },
        TrimTool::Sheet { sides, .. } => Tool::Sheet { body: body()?, sides: *sides == Some(true) },
        TrimTool::Surface { face, .. } => Tool::Surface { body: body()?, face: *face as usize },
        TrimTool::Curves { chains, frame, along } => Tool::Curves { chains, frame, way: *along },
    })
}

/// The body a split's tool names.
pub fn split_body(session: &Session, op: &str, tool: &SplitTool) -> Result<Option<Rc<Body>>> {
    match tool {
        SplitTool::Surface { body, .. } | SplitTool::Faces { body, .. } => session.body(op, *body).map(Some),
        SplitTool::Plane { .. } | SplitTool::Curves { .. } => Ok(None),
    }
}

pub fn split_tool<'a>(tool: &'a SplitTool, own: Option<&'a Rc<Body>>, op: &str) -> Result<With<'a>> {
    let body = || own.map(|b| &b.shape).ok_or_else(|| crate::fault::missing(op, "the tool names no body", ""));
    Ok(match tool {
        SplitTool::Plane { origin, normal } => With::Plane { origin: *origin, normal: *normal },
        SplitTool::Surface { face, .. } => With::Surface { body: body()?, face: *face as usize },
        SplitTool::Faces { faces, .. } => With::Faces { body: body()?, faces },
        SplitTool::Curves { chain, frame, extend } => With::Curves { chain, frame, extend: *extend },
    })
}

fn split_with<'a>(cut: &'a SplitCut, own: Option<&'a Rc<Body>>, op: &str) -> Result<CutWith<'a>> {
    Ok(CutWith { tool: split_tool(&cut.tool, own, op)?, role: &cut.role, refusal: cut.refusal.as_deref() })
}

fn blend_end<'a>(side: &'a BlendSide, body: &'a Rc<Body>) -> blend::End<'a> {
    blend::End { source: Source { shape: &body.shape, topology: &side.source.topology }, edges: &side.edges, continuity: side.continuity, seam: side.seam }
}

fn corner_side<'a>(side: &'a CornerSide, body: &'a Rc<Body>) -> corner::Side<'a> {
    corner::Side { source: Source { shape: &body.shape, topology: &side.source.topology }, name: &side.name, keep: side.keep }
}

/// The history of a sheet drawn from curves: the faces are told by where they lie, and no body was changed.
fn from_curves() -> History {
    History { generated: Known::Inferred, modified: Known::Exact, deleted: Known::Exact, faces: Vec::new() }
}

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    // What is drawn from curves alone has nothing to say of a body it changed. Of the operations on bodies OCCT does not say
    // which face came from which in one answer, as they are several steps: their history stays unknown.
    let built = |named| Outcome::built(named, History::default());
    let drawn = |named| Outcome::built(named, from_curves());
    Ok(match request {
        Request::Stitch(Stitch { parts, tolerance, stays_surface, count_seams }) => {
            let bodies = parts.iter().map(|p| session.body(op, p.body)).collect::<Result<Vec<_>>>()?;
            let sources: Vec<Source> = bodies.iter().zip(&parts).map(|(b, p)| Source { shape: &b.shape, topology: &p.topology }).collect();
            let join::Stitched { shape, topology, open, seams } = join::stitch(&sources, tolerance, stays_surface, count_seams)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: History::default(),
                value: Box::new(move |ids| Response::Stitched(Stitched { body: ids[0], topology, open: open as u32, seams: seams.map(|n| n as u32) })),
            }
        }
        Request::Unstitch(OfFaces { source, faces }) => {
            let body = session.body(op, source.body)?;
            let ((taken, names), rest) = join::unstitch(Source { shape: &body.shape, topology: &source.topology }, &faces)?;
            let (rest, rest_names) = rest.unzip();
            Outcome {
                shapes: std::iter::once(taken).chain(rest).map(Body::of).collect(),
                history: History::default(),
                value: Box::new(move |ids| {
                    let rest = rest_names.map(|topology| Built { body: ids[1], topology });
                    Response::Unstitched(Unstitched { taken: Built { body: ids[0], topology: names }, rest })
                }),
            }
        }
        Request::ReverseFaces(OfFaces { source, faces }) => {
            let body = session.body(op, source.body)?;
            built(join::reverse_faces(Source { shape: &body.shape, topology: &source.topology }, &faces)?)
        }
        Request::ExtrudeSheet(asked) => drawn(drawn::extrude_sheet(&asked)?),
        Request::RevolveSheet(asked) => drawn(drawn::revolve_sheet(&asked)?),
        Request::SweepSheet(asked) => drawn(drawn::sweep_sheet(&asked)?),
        Request::LoftSheet(asked) => drawn(drawn::loft_sheet(&asked)?),
        Request::PatchRegions(PatchRegions { profiles, frame }) => drawn(patch::patch_regions(&profiles, &frame)?),
        Request::Trim(Trim { source, tool, keep }) => {
            let body = session.body(op, source.body)?;
            let own = tool_body(session, op, &tool)?;
            built(cut::trim(Source { shape: &body.shape, topology: &source.topology }, tool_of(&tool, own.as_ref(), op)?, &keep)?)
        }
        Request::Split(Split { source, cuts, sides }) => {
            let body = session.body(op, source.body)?;
            let tools = cuts.iter().map(|c| split_body(session, op, &c.tool)).collect::<Result<Vec<_>>>()?;
            let with = cuts.iter().zip(&tools).map(|(c, own)| split_with(c, own.as_ref(), op)).collect::<Result<Vec<_>>>()?;
            let split::Lumps { had, lumps, edges } = split::split(Source { shape: &body.shape, topology: &source.topology }, &with, sides.as_deref())?;
            let (shapes, told): (Vec<_>, Vec<_>) = lumps.into_iter().map(|l| (Body::of(l.shape), (l.roles, l.key, l.size, l.center))).unzip();
            Outcome {
                shapes,
                history: History::default(),
                value: Box::new(move |ids| {
                    let lump = |(body, (face_roles, key, size, center)): (&BodyId, _)| SplitLump { body: *body, face_roles, key, size, center };
                    Response::Split(SplitLumps { had: had as u32, lumps: ids.iter().zip(told).map(lump).collect(), edges })
                }),
            }
        }
        Request::JoinLumps(JoinLumps { lumps, edges }) => {
            // Its failures are the split's: a user knows of no second operation.
            let bodies = lumps.iter().map(|l| session.body("split", l.body)).collect::<Result<Vec<_>>>()?;
            let pieces: Vec<_> = bodies.iter().zip(&lumps).map(|(b, l)| (&b.shape, &l.face_roles[..])).collect();
            built(split::join_lumps(&pieces, &edges)?)
        }
        Request::Untrim(Untrim { source, face, holes, outer, in_place }) => {
            let body = session.body(op, source.body)?;
            built(untrim::untrim(Source { shape: &body.shape, topology: &source.topology }, face as usize, &holes, outer, in_place)?)
        }
        Request::Extend(Extend { source, edges, mode, limit, options }) => {
            let body = session.body(op, source.body)?;
            let own = if let ExtendLimit::UpTo(tool) = &limit { tool_body(session, op, tool)? } else { None };
            let limit = match &limit {
                ExtendLimit::Distance(d) => extend::Limit::Distance(*d),
                ExtendLimit::UpTo(tool) => extend::Limit::UpTo(tool_of(tool, own.as_ref(), op)?),
                ExtendLimit::Bounds(_) => extend::Limit::Bounds,
            };
            let ((shape, topology), meets) = extend::extend(Source { shape: &body.shape, topology: &source.topology }, &edges, mode, limit, options)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: History::default(),
                value: Box::new(move |ids| Response::Extended(Extended { body: ids[0], topology, meets })),
            }
        }
        Request::PatchEdges(PatchEdges { sources, edges, points, crown }) => {
            let bodies = sources.iter().map(|p| session.body(op, p.body)).collect::<Result<Vec<_>>>()?;
            let sources: Vec<Source> = bodies.iter().zip(&sources).map(|(b, p)| Source { shape: &b.shape, topology: &p.topology }).collect();
            let by = fill::PatchBy { points: &points, crown };
            built(fill::patch_edges(&sources, &edges, by)?)
        }
        Request::Ruled(Ruled { source, edges, options }) => {
            let body = session.body(op, source.body)?;
            built(ruled::ruled(Source { shape: &body.shape, topology: &source.topology }, &edges, &options)?)
        }
        Request::Blend(Blend { from, to }) => {
            let (a, b) = (session.body(op, from.source.body)?, session.body(op, to.source.body)?);
            built(blend::blend(blend_end(&from, &a), blend_end(&to, &b), [0.0; 2], "blend")?)
        }
        Request::MatchSurface(MatchSurface { source, face, target, edges, order }) => {
            let (own, other) = (session.body("match", source.body)?, session.body("match", target.body)?);
            let (from, to) = (Source { shape: &own.shape, topology: &source.topology }, Source { shape: &other.shape, topology: &target.topology });
            built(matched::match_surface(from, face as usize, to, &edges, order)?)
        }
        Request::BoundaryLoop(BoundaryLoop { frame, sides, crown }) => drawn(boundary::boundary_loop(&frame, &sides, crown)?),
        Request::BoundaryNetwork(BoundaryNetwork { u, v }) => {
            let ((shape, topology), off) = boundary::boundary_network(&u, &v)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: from_curves(),
                value: Box::new(move |ids| Response::Network(NetworkSurface { body: ids[0], topology, off })),
            }
        }
        Request::SurfaceCorner(SurfaceCorner { a, b, shape, trim }) => {
            let name = if matches!(shape, CornerShape::Fillet { .. }) { "surfaceFillet" } else { "surfaceChamfer" };
            let (one, two) = (session.body(name, a.source.body)?, session.body(name, b.source.body)?);
            built(corner::surface_corner(corner_side(&a, &one), corner_side(&b, &two), shape, trim)?)
        }
        Request::FairFaces(FairFaces { source, faces, options }) => {
            let body = session.body("fair", source.body)?;
            let ((shape, topology), report) = fair::fair_faces(Source { shape: &body.shape, topology: &source.topology }, &faces, &options)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: History::default(),
                value: Box::new(move |ids| Response::Faired(Faired { body: ids[0], topology, report })),
            }
        }
        other => return Err(not_yet(&other)),
    })
}
