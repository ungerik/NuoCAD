// SPDX-License-Identifier: Apache-2.0
//! Whether a twisted sweep crosses itself, where that is hard to tell: many pieces, strands close together, many waves.

use nuocad_kernel_api::{Frame, ProfileLoop, SpacePiece, SweepOrientation, Vec2};
use nuocad_kernel_geom::twist::{twist_crosses, twist_motion};
use nuocad_kernel_geom_solidcore::space_path::READS;
use serde_json::{Value, from_value, json};
use std::f64::consts::PI;

fn crosses(pieces: Value, (twist, reach): (f64, f64), frame: Value, segments: Value) -> Option<&'static str> {
    let (pieces, frame): (Vec<SpacePiece>, Frame) = (from_value(pieces).unwrap(), from_value(frame).unwrap());
    let outer: ProfileLoop = from_value(json!({ "segments": segments })).unwrap();
    let motion = twist_motion(&READS, &pieces, &SweepOrientation::Perpendicular, twist, reach).unwrap();
    twist_crosses(&motion, &frame, &outer)
}
fn flat() -> Value {
    json!({ "origin": [0, 0, 0], "xDir": [1, 0, 0], "yDir": [0, 1, 0], "normal": [0, 0, 1] })
}
fn circle(x: f64, r: f64) -> Value {
    json!([{ "kind": "circle", "center": [x, 0], "r": r, "curveId": "c" }])
}

#[test]
fn a_path_of_six_hundred_pieces_is_clear_for_a_round_profile_beside_it() {
    let pieces = (0..600).map(|i| json!({ "kind": "line", "from": [0, 0, i], "to": [0, 0, i + 1], "curveId": format!("u{i}") })).collect();
    assert_eq!(crosses(pieces, (90.0, 4.0), flat(), circle(3.0, 1.0)), None);
}

/// Half circles, each 1.025 wider than the one before. The profile reaches 1 to its one side.
#[test]
fn close_strands_of_a_flat_spiral_are_told_apart_with_a_twentieth_between_them() {
    let (mut pieces, mut r, mut cx) = (Vec::new(), 3.0, 3.0);
    for i in 0..6 {
        let (start, way) = if i % 2 == 1 { (0.0, -1.0) } else { (180.0, 1.0) };
        let end = cx + way * r;
        pieces.push(json!({ "kind": "arc", "center": [cx, 0, 0], "x": [1, 0, 0], "y": [0, 1, 0], "radius": r, "start": start, "end": start + 180.0, "curveId": format!("s{i}") }));
        r += 1.025;
        cx = end - way * r;
    }
    let across = json!({ "origin": [0, 0, 0], "xDir": [1, 0, 0], "yDir": [0, 0, 1], "normal": [0, -1, 0] });
    assert_eq!(crosses(pieces.clone().into(), (360.0, 1.0), across.clone(), circle(0.2, 0.8)), None);
    assert!(crosses(pieces.into(), (360.0, 1.0), across, circle(0.2, 1.1)).unwrap().contains("two stretches"));
}

/// 240 points in turn 5 and 6 from the middle, carried round bends hardly wider than that.
#[test]
fn a_profile_of_many_small_waves_is_not_taken_for_a_wider_one() {
    let at = |i: usize| -> Vec2 {
        let (a, r) = (i as f64 * PI / 240.0, 5.5 + 0.5 * (i as f64 * PI / 2.0).cos());
        [r * a.cos(), r * a.sin()]
    };
    let wave = |i: usize| {
        let (from, mid, to) = (at(2 * i), at(2 * i + 1), at((2 * i + 2) % 480));
        let through = [0, 1].map(|k| 2.0 * mid[k] - f64::midpoint(from[k], to[k]));
        json!({ "kind": "bezier", "pieces": [[from, through, to]], "from": from, "to": to, "curveId": format!("w{i}") })
    };
    let round = |radius: f64| {
        let bend =
            json!([{ "kind": "arc", "center": [radius, 0, 0], "x": [-1, 0, 0], "y": [0, 0, 1], "radius": radius, "start": 0, "end": 90, "curveId": "bend" }]);
        crosses(bend, (10.0, 6.0), flat(), (0..240).map(wave).collect())
    };
    assert_eq!(round(6.3), None);
    assert!(round(5.9).unwrap().contains("crosses itself"));
}
