//! `checkSweep`: what a sweep would do to itself, told from its path and its section alone.

use super::path::usable;
use crate::fault::{Result, refused};
use crate::limits::incomplete_curve;
use nuocad_kernel_api::{CheckSweep, ProfileLoop, SweepFlaws, TightBend};
use nuocad_kernel_geom::mitre::mitred_path;
use nuocad_kernel_geom::twist::runs_into_itself;
use nuocad_kernel_geom_solidcore::bend::folding_bend;
use nuocad_kernel_geom_solidcore::space_path::READS;

pub fn check_sweep(CheckSweep { section, path, orientation }: &CheckSweep) -> Result<SweepFlaws> {
    let (frame, pieces) = (&section.frame, &path.pieces[..]);
    let loops: Vec<&ProfileLoop> = std::iter::once(&section.outer).chain(&section.holes).collect();
    usable(section, &loops, pieces, orientation).map_err(|(why, input)| refused("sweep", why, input))?;
    // A curve without all its points, and corners that can't be made, are for the sweep to refuse.
    if incomplete_curve(loops.iter().flat_map(|l| &l.segments)).is_some() {
        return Ok(SweepFlaws { bend: None, into_itself: false });
    }
    let runs: Vec<_> = match mitred_path(&READS, pieces, orientation, frame, &loops) {
        Ok(Some(path)) => path.runs.into_iter().map(|r| (r.pieces, r.poses[0])).collect(),
        Ok(None) | Err(_) => vec![(pieces.to_vec(), *frame)],
    };
    let mut bend: Option<TightBend> = None;
    for (pieces, frame) in &runs {
        let Some(b) = folding_bend(pieces, orientation, frame, &loops) else { continue };
        if bend.is_none_or(|worst| b.reach / b.allowed > worst.reach / worst.allowed) {
            bend = Some(TightBend { at: b.at, radius: b.radius, reach: b.reach, allowed: b.allowed });
        }
    }
    let into_itself = bend.is_none() && runs.iter().any(|(pieces, frame)| runs_into_itself(&READS, pieces, orientation, frame, &loops));
    Ok(SweepFlaws { bend, into_itself })
}
