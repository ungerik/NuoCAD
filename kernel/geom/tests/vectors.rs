//! The answers in meshes.json. The app's TypeScript has all but the flat faces as well: tests/kernel-vectors.test.ts
//! checks and writes them.

use nuocad_kernel_geom::facets::planar_facets;
use nuocad_kernel_geom::mesh::edge_defects;
use nuocad_kernel_geom::trimesh::{TriMesh, weld_equal};
use serde_json::{Value, json};

fn cases() -> Vec<Value> {
    serde_json::from_str(include_str!("meshes.json")).unwrap()
}
fn numbers(v: &Value) -> Vec<f64> {
    v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()
}
/// Numbers as they are held, so that the sign of a zero counts too.
fn bits(numbers: &[f64]) -> Vec<u64> {
    numbers.iter().map(|x| x.to_bits()).collect()
}
fn places(v: &Value) -> Vec<u32> {
    v.as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u32).collect()
}
fn mesh(v: &Value) -> TriMesh {
    TriMesh { positions: numbers(&v["positions"]), indices: places(&v["indices"]) }
}

#[test]
fn points_are_joined_as_in_typescript() {
    for c in cases() {
        let (found, wanted) = (weld_equal(&numbers(&c["positions"]), places(&c["triangles"]).as_chunks().0), mesh(&c["welded"]));
        assert_eq!((bits(&found.positions), found.indices), (bits(&wanted.positions), wanted.indices), "{}", c["name"]);
    }
}

#[test]
fn meshes_measure_as_in_typescript() {
    for c in cases() {
        let m = mesh(&c["oriented"]);
        assert_eq!(json!(edge_defects(&m.indices)), json!([c["open"], c["overShared"]]), "{}", c["name"]);
        assert_eq!(Some(m.area()), c["area"].as_f64(), "{}", c["name"]);
        assert_eq!(m.is_closed().then(|| m.signed_volume()), c["volume"].as_f64(), "{}", c["name"]);
    }
}

#[test]
fn flat_faces_are_those_recorded() {
    let mut compared = 0;
    for c in cases() {
        let Some(wanted) = c["facets"].as_array() else { continue };
        let found = planar_facets(&mesh(&c["oriented"]), c["tolerance"].as_f64().unwrap());
        assert_eq!(found.len(), wanted.len(), "{}", c["name"]);
        for (f, w) in found.iter().zip(wanted) {
            assert_eq!(bits([f.origin, f.normal].as_flattened()), bits(&[numbers(&w["origin"]), numbers(&w["normal"])].concat()), "{}", c["name"]);
            let loops: Vec<Vec<_>> = w["loops"].as_array().unwrap().iter().map(|l| l.as_array().unwrap().iter().map(|p| bits(&numbers(p))).collect()).collect();
            assert_eq!(f.loops.iter().map(|l| l.iter().map(|p| bits(p)).collect::<Vec<_>>()).collect::<Vec<_>>(), loops, "{}", c["name"]);
        }
        compared += 1;
    }
    assert!(compared >= 6);
}
