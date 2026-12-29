// SPDX-License-Identifier: Apache-2.0
//! The triangles of a mesh turned to agree. Translated from `orientMesh` of NuoCAD's src/mesh/trimesh.ts, which follows
//! solidcraft (orient_like_source of solidcore-faceted faceted_exchange/winding.rs, Apache-2.0, see NOTICE and
//! ATTRIBUTION.md) at b01cd9515700.

use nuocad_kernel_geom::trimesh::TriMesh;

/// The mesh with the triangles of each connected sheet turned to agree with each other, the way most of them faced, and a
/// closed one turned to face outward. Two triangles are neighbours across a side that only they have.
pub fn oriented(mesh: TriMesh) -> TriMesh {
    let count = mesh.triangles().len();
    let mut beyond: Vec<Vec<(usize, bool)>> = vec![Vec::new(); count];
    for side in mesh.sides() {
        if let (2, [Some(s), Some(t)]) = (side.uses, side.triangles)
            && s != t
        {
            // Neighbours that agree run their side opposite ways.
            let agree = side.forward == 1;
            beyond[s as usize].push((t as usize, agree));
            beyond[t as usize].push((s as usize, agree));
        }
    }
    let mut turned = vec![false; count];
    let mut seen = vec![false; count];
    for start in 0..count {
        if seen[start] {
            continue;
        }
        seen[start] = true;
        let mut sheet = vec![start];
        let mut i = 0;
        while i < sheet.len() {
            let t = sheet[i];
            i += 1;
            for (u, agree) in &beyond[t] {
                if !seen[*u] {
                    seen[*u] = true;
                    turned[*u] = turned[t] == *agree;
                    sheet.push(*u);
                }
            }
        }
        // `turned` counts from the first triangle: where most were turned against it, it is the one that faced wrong.
        let against = sheet.iter().filter(|t| turned[**t]).count();
        if against > sheet.len() - against {
            for t in sheet {
                turned[t] = !turned[t];
            }
        }
    }
    let mut out = mesh;
    for (t, _) in turned.iter().enumerate().filter(|(_, turn)| **turn) {
        out.indices.swap(3 * t + 1, 3 * t + 2);
    }
    if out.is_closed() && out.signed_volume() < 0.0 {
        for t in 0..count {
            out.indices.swap(3 * t + 1, 3 * t + 2);
        }
    }
    out
}
