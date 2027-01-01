//! What holds a sketch's 3D curves, which upstream solves apart from the curves on its plane.

use crate::fault::Fault;
use crate::trace;
use nuocad_kernel_api::{SolveWires, SolvedWires, SpaceAxis, Vec3, WireConstraintKind as Kind, WirePoint};
use serde_json::{Value, json};
use solidcraft_sketch as up;

fn point(p: &WirePoint) -> Value {
    json!({ "wire": p.wire, "index": p.index })
}

fn axis(a: SpaceAxis) -> &'static str {
    match a {
        SpaceAxis::X => "x",
        SpaceAxis::Y => "y",
        SpaceAxis::Z => "z",
    }
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn unit(v: Vec3) -> Option<Vec3> {
    let length = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    (length > 0.0 && length.is_finite()).then(|| v.map(|x| x / length))
}

/// A plane as upstream holds a point to one of the model, found already. `of` tells it from every other.
fn plane(of: &str, origin: Vec3, normal: Vec3) -> Result<up::PlaneOf, Fault> {
    let n = unit(normal).ok_or_else(|| Fault::input(&format!("the plane of {of} has no normal")))?;
    let least = (0..3).min_by(|&i, &j| n[i].abs().total_cmp(&n[j].abs())).unwrap_or(0);
    let x = unit(cross(std::array::from_fn(|i| f64::from(u8::from(i == least))), n)).unwrap_or([1.0, 0.0, 0.0]);
    let resolved = serde_json::from_value(json!({ "origin": origin, "x_dir": x, "y_dir": cross(n, x) })).map_err(Fault::unread)?;
    Ok(up::PlaneOf::Model(Box::new(up::ModelPlane {
        source: up::LinkSource::Origin,
        face_name: Some(of.to_owned()),
        resolved: Some(resolved),
        resolved_face: None,
    })))
}

fn read(r: &SolveWires) -> Result<up::Sketch, Fault> {
    let mut out = up::Sketch::new();
    out.wires_joined = true;
    for w in &r.wires {
        let mut wire: up::Wire = serde_json::from_value(json!({
            "id": w.id, "pts": [], "space": "component", "fit": w.fit, "control": w.control.map(|degree| json!({ "degree": degree })),
        }))
        .map_err(Fault::unread)?;
        if w.arc == Some(true) {
            let [a, b, c] = w.fit[..] else { return Err(Fault::input(&format!("the arc {} has {} points, not 3", w.id, w.fit.len()))) };
            wire.arc = Some(up::arc_from_3_points(a.into(), b.into(), c.into()).ok_or_else(|| Fault::input(&format!("the points of {} make no arc", w.id)))?);
        }
        out.wires.push(wire);
    }
    let known = |p: &WirePoint| r.wires.iter().any(|w| w.id == p.wire && (p.index as usize) < w.fit.len());
    for c in &r.constraints {
        let read = |v: Value| serde_json::from_value::<up::WireConstraintKind>(v).map_err(Fault::unread);
        let named: Vec<&WirePoint> = match &c.kind {
            Kind::Coincident { a, b } => vec![a, b],
            Kind::OnPlane { point, .. } => vec![point],
            Kind::AlongAxis { .. } => Vec::new(),
        };
        if let Some(p) = named.into_iter().find(|p| !known(p)) {
            return Err(Fault::missing("3D point", &format!("{}.{}", p.wire, p.index)));
        }
        let kind = match &c.kind {
            Kind::Coincident { a, b } => read(json!({ "type": "coincident", "a": point(a), "b": point(b) }))?,
            Kind::AlongAxis { line, axis: along } => {
                if !out.is_drawn_line(line) {
                    return Err(Fault::input(&format!("{line} is not a 3D line")));
                }
                read(json!({ "type": "along_axis", "line": line, "axis": axis(*along) }))?
            }
            Kind::OnPlane { point: p, origin, normal } => {
                let mut on = read(json!({ "type": "on_plane", "p": point(p), "plane": "xy" }))?;
                if let up::WireConstraintKind::OnPlane { plane: of, .. } = &mut on {
                    *of = plane(&c.id, *origin, *normal)?;
                }
                on
            }
        };
        out.wire_constraints.push(up::WireConstraint { id: c.id.clone(), kind, param: None, driven: false, driven_param: None });
    }
    Ok(out)
}

pub fn solve(r: &SolveWires) -> Result<SolvedWires, Fault> {
    let mut sketch = trace::stage("read", || read(r))?;
    if !r.moves.is_empty() {
        let moves: Vec<_> = r.moves.iter().map(|m| (m.point.wire.clone(), m.point.index as usize, m.to.into())).collect();
        trace::stage("move", || sketch.move_drawn_points_towards(&moves)).map_err(|e| Fault::input(&e.to_string()))?;
    }
    let report = trace::stage("solve", || sketch.solve_wires(None));
    let reason = (!report.ok && report.failing.is_empty()).then(|| report.failure(str::to_owned));
    Ok(SolvedWires {
        fits: sketch.wires.iter().map(|w| w.fit.iter().map(|&p| p.into()).collect()).collect(),
        dof: u32::try_from(report.dof).unwrap_or(u32::MAX),
        failing: report.failing,
        reason,
    })
}
