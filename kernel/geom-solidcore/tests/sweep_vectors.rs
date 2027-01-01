// SPDX-License-Identifier: Apache-2.0
//! The arithmetic of sweeps, coils and tapers: `sweep_vectors.json` has the inputs and the answers. Those of the pieces of a path
//! (`piece`) the app's TypeScript has as well: tests/kernel-sweep-vectors.test.ts checks them and says how to write them
//! again. The others were written by the TypeScript this was translated from, which is gone since 2027-01-01: an answer
//! that is meant to change is changed in the file.

use nuocad_kernel_api::{Axis, Degrees, Extent, Frame, Profile, ProfileLoop, SpacePiece, SweepOrientation, Vec2, Vec3};
use nuocad_kernel_geom::frame::in_space;
use nuocad_kernel_geom::helix::{screw_check, screw_frame, screw_walls, section_curves, section_polygon};
use nuocad_kernel_geom::mitre::{RunEnd, has_corner, mitre_cut, mitred_path, mitres_hold};
use nuocad_kernel_geom::twist::{
    End, at_path_start, centre_of, outline_points, runs_into_itself, section_reach, turns_onto_itself, twist_crosses, twist_motion, twisted_loop,
};
use nuocad_kernel_geom_solidcore::bend::folding_bend;
use nuocad_kernel_geom_solidcore::space_path::{READS, piece_end, piece_length, piece_numbers, piece_point, piece_start, piece_tangent, split_piece};
use nuocad_kernel_geom_solidcore::taper::{Part, built_past_closing, closing_words, first_closing};
use serde_json::{Value, from_value, json};

/// Every so many numbers of a long list, with its length.
fn some<T: Into<Value> + Copy>(all: &[T]) -> Value {
    json!({ "count": all.len(), "some": all.iter().step_by(37).map(|x| (*x).into()).collect::<Vec<Value>>() })
}
fn flat(net: &[Vec<Vec3>]) -> Value {
    some(&net.iter().flatten().flatten().copied().collect::<Vec<f64>>())
}
fn flat2(points: &[Vec2]) -> Value {
    some(points.as_flattened())
}
/// The refusal or the value, as the file has either.
fn told<T>(made: Result<T, String>, show: impl Fn(T) -> Value) -> Value {
    made.map_or_else(|e| json!(e), show)
}
fn loops_of(a: &Value) -> Vec<ProfileLoop> {
    from_value(a["loops"].clone()).unwrap()
}

fn piece(a: &Value) -> Value {
    let (p, t): (SpacePiece, f64) = (from_value(a["piece"].clone()).unwrap(), a["t"].as_f64().unwrap());
    json!({
        "point": piece_point(&p, t), "start": piece_start(&p), "end": piece_end(&p), "tangent": piece_tangent(&p, t), "length": piece_length(&p),
        "numbers": piece_numbers(&p), "split": split_piece(&p, t),
    })
}

struct PathCase {
    pieces: Vec<SpacePiece>,
    orientation: SweepOrientation,
    frame: Frame,
}
fn path_case(a: &Value) -> PathCase {
    PathCase {
        pieces: from_value(a["pieces"].clone()).unwrap(),
        orientation: from_value(a["orientation"].clone()).unwrap(),
        frame: from_value(a["frame"].clone()).unwrap(),
    }
}

fn path(a: &Value) -> Value {
    let (PathCase { pieces, orientation, frame }, loops) = (path_case(a), loops_of(a));
    let loops: Vec<&ProfileLoop> = loops.iter().collect();
    let start = at_path_start(&READS, &pieces, &orientation, &frame, centre_of(loops[0], &frame));
    let made = mitred_path(&READS, &pieces, &orientation, &frame, &loops);
    let (mut cuts, mut hold) = (Value::Null, Value::Null);
    if let Ok(Some(path)) = &made {
        let of_run = |(i, run)| {
            let one = |(end, k): (RunEnd, usize)| {
                path.mitres[k].as_ref().map(|m| {
                    let c = mitre_cut(&READS, run, m, end, loops[0]);
                    json!({ "lead": c.lead, "frame": c.frame, "size": c.size })
                })
            };
            json!([one((RunEnd::Start, i)), one((RunEnd::End, i + 1))])
        };
        cuts = path.runs.iter().enumerate().map(of_run).collect();
        hold = json!(mitres_hold(&READS, path, loops[0]));
    }
    let mitred = told(made, |path| {
        path.map_or(Value::Null, |path| {
            json!({
                "runs": path.runs.iter().map(|r| json!({ "pieces": r.pieces, "poses": r.poses })).collect::<Vec<_>>(),
                "mitres": path.mitres.iter().map(|m| m.map(|m| json!({ "at": m.at, "normal": m.normal, "axis": m.axis }))).collect::<Vec<_>>(),
                "closed": path.closed,
            })
        })
    });
    let bend = folding_bend(&pieces, &orientation, &frame, &loops).map(|b| json!({ "at": b.at, "radius": b.radius, "reach": b.reach, "allowed": b.allowed }));
    json!({
        "start": told(start, |f| json!(f)), "corner": has_corner(&READS, &pieces), "mitred": mitred, "cuts": cuts, "hold": hold,
        "bend": bend, "into": runs_into_itself(&READS, &pieces, &orientation, &frame, &loops),
        "points": loops.iter().map(|l| flat2(&outline_points(l))).collect::<Vec<_>>(),
    })
}

fn twist(a: &Value) -> Value {
    let (PathCase { pieces, orientation, frame }, loops) = (path_case(a), loops_of(a));
    let start = match at_path_start(&READS, &pieces, &orientation, &frame, centre_of(&loops[0], &frame)) {
        Ok(start) => start,
        Err(e) => return json!(e),
    };
    let reach = section_reach(&loops, &start, piece_start(&pieces[0]));
    let onto: Vec<bool> = loops.iter().map(|l| turns_onto_itself(&pieces, &start, l)).collect();
    let motion = match twist_motion(&READS, &pieces, &orientation, a["twist"].as_f64().unwrap(), reach) {
        Ok(motion) => motion,
        Err(e) => return json!({ "start": start, "reach": reach, "onto": onto, "motion": e }),
    };
    let of_loop = |l: &ProfileLoop| {
        told(twisted_loop(&motion, &start, l), |made| {
            let wall = |w: &nuocad_kernel_geom::twist::TwistWall| {
                json!({
                    "curveId": w.curve.curve_id, "center": w.center, "poles": flat(&w.poles), "knots": some(&w.motion.knots), "mults": some(&w.motion.repeats),
                    "degree": w.motion.degree,
                })
            };
            let at = [made.at([1.0, 2.0], End::Start), made.at([1.0, 2.0], End::End)];
            json!({ "volume": made.volume, "at": at, "walls": made.walls.iter().map(wall).collect::<Vec<_>>() })
        })
    };
    json!({
        "start": start, "reach": reach, "onto": onto,
        "motion": { "closed": motion.closed, "spans": motion.pieces.iter().map(|p| p.spans).collect::<Vec<_>>() },
        "crosses": twist_crosses(&motion, &start, &loops[0]), "loops": loops.iter().map(of_loop).collect::<Vec<_>>(),
    })
}

fn screw(a: &Value) -> Value {
    let (section, frame): (ProfileLoop, Frame) = (from_value(a["section"].clone()).unwrap(), from_value(a["frame"].clone()).unwrap());
    let axis: Axis = from_value(a["axis"].clone()).unwrap();
    let (pitch, turns) = (a["pitch"].as_f64().unwrap(), a["turns"].as_f64().unwrap());
    let Some(f) = screw_frame(axis.origin, axis.direction) else { return Value::Null };
    let place = |p: Vec2| in_space(&frame, p);
    let curves = section_curves(&section);
    let (polygon, q) = (section_polygon(&curves), f.coordinates(place([1.0, 2.0])));
    let checked = match screw_check(&f, &polygon, place, frame.normal, pitch, turns) {
        Ok(volume) => json!({ "volume": volume }),
        Err(error) => json!({ "error": error }),
    };
    let curve = |c: &nuocad_kernel_geom::helix::SectionCurve| json!({ "curveId": c.curve_id, "poles": c.poles, "weights": c.weights, "knots": c.knots, "mults": c.repeats, "degree": c.degree });
    let wall = |w: &nuocad_kernel_geom::helix::ScrewWall| json!({ "role": w.role, "poles": flat(&w.poles), "knots": some(&w.motion.knots), "mults": some(&w.motion.repeats), "degree": w.motion.degree });
    json!({
        "frame": { "origin": f.origin, "x": f.x, "y": f.y, "k": f.k }, "coordinates": q, "point": f.point(q, pitch, 1.25), "polygon": flat2(&polygon),
        "checked": checked, "curves": curves.iter().map(curve).collect::<Vec<_>>(),
        "walls": screw_walls(&f, &curves, place, pitch, turns).iter().map(wall).collect::<Vec<_>>(),
    })
}

fn taper(a: &Value) -> Value {
    let (profiles, extent): (Vec<Profile>, Extent) = (from_value(a["profiles"].clone()).unwrap(), from_value(a["extent"].clone()).unwrap());
    let closing = |inward: bool| {
        first_closing(&profiles, inward).map(|c| {
            let part = match c.part {
                Part::Strip => "strip",
                Part::Gap => "gap",
                Part::Arc => "arc",
                Part::Side => "side",
            };
            let words = closing_words(&c, if inward { -10.0 } else { 10.0 }, Some(3.0), Some(4.0));
            json!({ "part": part, "size": c.size, "offset": c.offset, "words": words })
        })
    };
    json!({ "past": built_past_closing(&profiles, &extent), "closing": [closing(true), closing(false)] })
}

/// Where two answers differ by more than rounding does: the sines and cosines of two engines differ in the last place.
fn apart(a: &Value, b: &Value, at: &str) -> Option<String> {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64()?, y.as_f64()?);
            ((x - y).abs() > 1e-9 * x.abs().max(1.0)).then(|| format!("{at}: {x} and {y}"))
        }
        (Value::Array(x), Value::Array(y)) if x.len() == y.len() => x.iter().zip(y).enumerate().find_map(|(i, (x, y))| apart(x, y, &format!("{at}[{i}]"))),
        (Value::Object(x), Value::Object(y)) => {
            x.keys().chain(y.keys()).find_map(|k| apart(x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null), &format!("{at}.{k}")))
        }
        _ => (a != b).then(|| format!("{at}: {a} and {b}")),
    }
}

#[test]
fn the_arithmetic_gives_the_answers_in_the_file() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("sweep_vectors.json")).unwrap();
    assert!(cases.len() > 100);
    let mut wrong = Vec::new();
    for c in &cases {
        let a = &c["args"];
        let answer = match c["call"].as_str().unwrap() {
            "piece" => piece(a),
            "path" => path(a),
            "twist" => twist(a),
            "screw" => screw(a),
            "taper" => taper(a),
            other => panic!("no call {other}"),
        };
        wrong.extend(apart(&c["answer"], &answer, "").map(|w| format!("{}: {}{w}", c["call"], c["name"])));
    }
    assert!(wrong.is_empty(), "{} of {} differ:\n{}", wrong.len(), cases.len(), wrong.join("\n"));
    // Degrees stay plain numbers in both.
    assert_eq!(json!(Degrees(30.0)), json!(30.0));
}

/// A small curve far from the origin: as many spans as near it, and the same turned frame.
#[test]
fn a_twist_moves_with_its_path() {
    let at = |z: f64| {
        let piece = json!({ "kind": "bezier", "points": [[0.0, 0.0, z], [0.0, 0.0, z + 0.1], [0.2, 0.0, z + 0.1]], "weights": [1.0, std::f64::consts::FRAC_1_SQRT_2, 1.0], "curveId": "p" });
        twist_motion(&READS, &[from_value(piece).unwrap()], &from_value(json!("perpendicular")).unwrap(), 90.0, 0.01).unwrap()
    };
    let (here, there) = (at(0.0), at(900_000.0));
    assert_eq!(here.pieces[0].spans, there.pieces[0].spans);
    for (a, b) in here.pieces[0].states.iter().zip(&there.pieces[0].states) {
        for (x, y) in a.e.iter().zip(&b.e) {
            assert!(x[0].iter().zip(&y[0]).all(|(x, y)| (x - y).abs() < 1e-8));
        }
    }
}
