// SPDX-License-Identifier: Apache-2.0
//! The answers of NuoCAD's TypeScript, which does the same with meshes: tests/kernel-vectors.test.ts writes them.

use nuocad_kernel_geom::trimesh::TriMesh;
use nuocad_kernel_geom_solidcore::winding::oriented;
use serde_json::Value;

#[test]
fn triangles_are_turned_as_in_typescript() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../geom/tests/meshes.json")).unwrap();
    let mesh = |v: &Value| TriMesh {
        positions: v["positions"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect(),
        indices: v["indices"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u32).collect(),
    };
    for c in &cases {
        let ((found, closed), wanted) = (oriented(mesh(&c["welded"])), mesh(&c["oriented"]));
        assert_eq!((&found, closed), (&wanted, !c["volume"].is_null()), "{}", c["name"]);
        // The sign of a zero counts too.
        assert!(found.positions.iter().zip(&wanted.positions).all(|(a, b)| a.to_bits() == b.to_bits()), "{}", c["name"]);
    }
    assert!(cases.iter().any(|c| c["welded"] != c["oriented"]), "none had a triangle to turn");
}
