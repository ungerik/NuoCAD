//! Faces of a solid leaned after it was made. Translated from src/kernel/replicad.ts: `draftedFaces`.

use crate::fault::{Explain, Fault, Result, missing, not_built};
use crate::names::{face, named_topology};
use crate::parts::{Places, faces_of, solid_count};
use crate::{recorded, trace};
use nuocad_kernel_api::{DraftedFace, FaceOrigin, History, Plane, Topology};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_occt::{Code, Shape, draft_faces};
use std::f64::consts::PI;

const CLOSES: &str = "the draft is too steep for the wall: its sides would meet, or run past an edge between them; use a smaller angle or a thicker wall";

/// Positive leans each face in along its pull, OCCT's own sense.
pub fn drafted_faces(solid: &Shape, topology: &Topology, tilted: &[DraftedFace], neutral: &Plane, degrees: f64) -> Result<((Shape, Topology), History)> {
    let summary = format!("{} faces by {}°", tilted.len(), number(degrees));
    let made = || -> Result<_> {
        let faces = faces_of(solid)?;
        let mut leaned = Vec::new();
        for DraftedFace { index, pull } in tilted {
            leaned.push((faces.get(*index as usize).ok_or_else(|| missing("draft", format!("the body has no face {index}"), &summary))?, *pull));
        }
        let parts: Vec<&Shape> = faces.iter().collect();
        let built = trace::stage("draft", || draft_faces(solid, &leaned, neutral.origin, neutral.normal, degrees * PI / 180.0, &parts));
        // OCCT's draft fails without a word of why when a face leans past its neighbour (Standard_NoSuchObject).
        let (shape, now) = built.map_err(|e| {
            let plain = e.code == Code::NotBuilt;
            let mut fault = Fault::from(e);
            if fault.is_final() {
                return fault;
            }
            fault = Fault::Told(fault.told("draft", &summary));
            if let Fault::Told(t) = &mut fault {
                t.detail = if plain { CLOSES.into() } else { format!("{CLOSES} ({})", t.detail) };
            }
            fault
        })?;
        trace::built(&shape);
        let whole = solid_count(&shape)? == solid_count(solid)? && shape.is_valid()?;
        if !trace::check("the drafted body is a valid solid", whole) {
            return Err(not_built("draft", CLOSES, &summary));
        }
        // Each face took the place of one before it: it is found through OCCT's record, whatever order they are listed in.
        let after = faces_of(&shape)?;
        let places = Places::of(&after);
        let mut roles: Vec<Option<&str>> = vec![None; after.len()];
        let mut origins = Vec::new();
        for (k, f) in now.iter().enumerate() {
            let Some(at) = places.find(&after, f) else { continue };
            roles[at] = topology.faces.iter().find(|x| x.index as usize == k).map(|x| x.role.as_str());
            origins.push(FaceOrigin { face: at as u32, input: 0, from: k as u32 });
        }
        let mut raw = Vec::new();
        for (k, f) in after.iter().enumerate() {
            raw.push(face(k, roles[k].map_or_else(|| format!("face:{k}"), str::to_owned), f.center()?, f.normal()?));
        }
        let named = named_topology(&shape, raw)?;
        Ok(((shape, named), recorded(origins)))
    };
    made().explain("draft", || summary.clone())
}
