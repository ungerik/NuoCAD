//! Surface bodies.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::sheets::cut::Tool;
use crate::sheets::split::{CutWith, With};
use crate::sheets::{Source, cut, join, patch, split, untrim};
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

fn split_with<'a>(cut: &'a SplitCut, own: Option<&'a Rc<Body>>, op: &str) -> Result<CutWith<'a>> {
    let body = || own.map(|b| &b.shape).ok_or_else(|| crate::fault::missing(op, "the tool names no body", ""));
    let tool = match &cut.tool {
        SplitTool::Plane { origin, normal } => With::Plane { origin: *origin, normal: *normal },
        SplitTool::Surface { face, .. } => With::Surface { body: body()?, face: *face as usize },
        SplitTool::Faces { faces, .. } => With::Faces { body: body()?, faces },
        SplitTool::Curves { chain, frame, extend } => With::Curves { chain, frame, extend: *extend },
    };
    Ok(CutWith { tool, role: &cut.role, refusal: cut.refusal.as_deref() })
}

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    let built = |named| Outcome::built(named, History::default());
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
        Request::PatchRegions(PatchRegions { profiles, frame }) => built(patch::patch_regions(&profiles, &frame)?),
        Request::Trim(Trim { source, tool, keep }) => {
            let body = session.body(op, source.body)?;
            let own = tool_body(session, op, &tool)?;
            built(cut::trim(Source { shape: &body.shape, topology: &source.topology }, tool_of(&tool, own.as_ref(), op)?, &keep)?)
        }
        Request::Split(Split { source, cuts, sides }) => {
            let body = session.body(op, source.body)?;
            let tools = cuts.iter().map(|c| match &c.tool {
                SplitTool::Surface { body, .. } | SplitTool::Faces { body, .. } => session.body(op, *body).map(Some),
                SplitTool::Plane { .. } | SplitTool::Curves { .. } => Ok(None),
            });
            let tools = tools.collect::<Result<Vec<_>>>()?;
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
        other => return Err(not_yet(&other)),
    })
}
