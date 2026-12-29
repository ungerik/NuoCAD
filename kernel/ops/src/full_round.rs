//! The end between two parallel sides made one half round. Translated from src/kernel/replicad.ts: `fullRoundSection` and
//! `fullRoundShape`.

use crate::body::Body;
use crate::boolean::{Operand, run};
use crate::fault::{Explain, Result, not_built, refused};
use crate::fillet::places::{edge_owners, plane_of};
use crate::fillet::{OPEN_BODY, blend_names};
use crate::names::{face, named_topology};
use crate::parts::{faces_of, solid_count};
use crate::{MIN_LENGTH_MM, recorded, trace};
use nuocad_kernel_api::{FilletNames, History, Topology, Vec3};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::vec3::{along, cross, dot, sub, unit};
use nuocad_kernel_occt::{BooleanKind, Kind, Shape, arc, flat_face, line, prism, wire};

const PICKS: &str = "a full round needs three distinct flat faces of one solid in order: a side, the end to round and the parallel side";
const PRISM: &str = "a full round needs a four-edged end between parallel sides, with flat caps square to the two edges to round";
const LEAVES: &str = "the full round must replace the whole end and leave both sides";
/// How far from parallel the two sides may be, and from square the caps: as a sine.
const ANGLE: f64 = 1e-9;

/// The section of a full round, seen along the two edges it takes away: `at` is the axis of the round, on the middle plane
/// of the sides; `across` runs from the first side to the second and `up` out of the end, at a right angle to it. `end` is
/// the end's normal and `corners` how far over the axis it meets either side.
struct Section {
    at: Vec3,
    across: Vec3,
    up: Vec3,
    end: Vec3,
    corners: [f64; 2],
    radius: f64,
    /// How far the end reaches along its edges, measured from `at`.
    along: [f64; 2],
}

/// An edge of the end and the face on its other side.
struct Beside {
    by: Option<usize>,
    from: Vec3,
    to: Vec3,
}

/// Where a round tangent to all three faces lies: the end may slope between the sides, its two other neighbours are flat and
/// square to the edges it takes away.
fn section(faces: &[Shape], picks: [usize; 3]) -> Result<Section> {
    let [first, end, last] = picks;
    let refuse = |what: &str| refused("fullRound", what, format!("faces {first}, {end} and {last}"));
    if first == end || end == last || first == last || picks.iter().any(|k| *k >= faces.len()) {
        return Err(refuse(PICKS));
    }
    let (Some(a), Some(m), Some(b)) = (plane_of(&faces[first])?, plane_of(&faces[end])?, plane_of(&faces[last])?) else { return Err(refuse(PICKS)) };
    let ring: Vec<_> = edge_owners(faces)?.into_iter().filter(|x| x.faces.contains(&end)).collect();
    if faces[end].explore(Kind::Wire)?.len() != 1 || ring.len() != 4 {
        return Err(refuse(PRISM));
    }
    let (mut besides, mut straight) = (Vec::new(), true);
    for x in &ring {
        straight &= x.edge.curve()?.is_line();
        let [from, to] = x.edge.ends()?;
        besides.push(Beside { by: x.faces.iter().copied().find(|k| *k != end), from, to });
    }
    let at_side = |k: usize| besides.iter().filter(|x| x.by == Some(k)).collect::<Vec<_>>();
    let (nears, fars) = (at_side(first), at_side(last));
    let caps: Vec<_> = besides.iter().filter(|x| x.by != Some(first) && x.by != Some(last)).collect();
    let ([near], [far], [cap, other]) = (&nears[..], &fars[..], &caps[..]) else { return Err(refuse(PRISM)) };
    if !straight || cap.by == other.by {
        return Err(refuse(PRISM));
    }
    let edge = unit(sub(near.to, near.from));
    let slant = |x: Vec3, y: Vec3| hypot(&cross(x, y));
    if slant(a.1, b.1) > ANGLE || slant(unit(sub(far.to, far.from)), edge) > ANGLE {
        return Err(refuse(PRISM));
    }
    for x in [cap, other] {
        let Some(by) = x.by else { return Err(refuse(PRISM)) };
        if slant(plane_of(&faces[by])?.map_or(a.1, |p| p.1), edge) > ANGLE {
            return Err(refuse(PRISM));
        }
    }
    let across = b.1;
    let width = dot(across, sub(b.0, a.0));
    // Sides that face each other are the walls of a slot, whose bottom a round would fill instead of taking it away.
    if dot(a.1, b.1) > 0.0 || width <= 0.0 {
        return Err(refuse(LEAVES));
    }
    let radius = width / 2.0;
    let lean = dot(m.1, across);
    let up = unit([m.1[0] - lean * across[0], m.1[1] - lean * across[1], m.1[2] - lean * across[2]]);
    let rise = dot(m.1, up);
    // From a corner of the end to the middle plane and along the end's slope, then back in by the radius.
    let over = dot(across, sub(near.from, a.0));
    let middle = along(near.from, across, radius - over);
    let at = along(along(middle, up, -((radius - over) * lean) / rise), up, -radius / rise);
    // The section is drawn on a plane whose normal is `across` x `up`: `along` is measured that way.
    let way = if dot(cross(across, up), edge) > 0.0 { 1.0 } else { -1.0 };
    let reach = [near.from, near.to, far.from, far.to].map(|p| way * dot(edge, sub(p, at)));
    Ok(Section {
        at,
        across,
        up,
        end: m.1,
        corners: [(radius + radius * lean) / rise, (radius - radius * lean) / rise],
        radius,
        along: [reach.into_iter().fold(f64::INFINITY, f64::min), reach.into_iter().fold(f64::NEG_INFINITY, f64::max)],
    })
}

pub struct Rounded {
    pub built: (Shape, Topology),
    pub radius: f64,
    pub history: History,
}

const ROUND: &str = "\0round";
const CUT: &str = "\0cut";

/// The end `picks[1]` of a solid made a half round between the parallel sides picks[0] and picks[2]: what lies past a
/// cylinder tangent to all three is cut away, in two wedges that meet where it touches the end. OCCT's own fillet of the
/// end's two edges gives up at just this radius, where nothing of the end is left between the rounds (StdFail_NotDone,
/// measured 2026-12-25). A hole the round runs over stays, open on the round.
pub fn full_round(body: &Body, picks: [u32; 3], names: Option<FilletNames>) -> Result<Rounded> {
    let summary = format!("faces {}, {}, {}", picks[0], picks[1], picks[2]);
    let made = || -> Result<Rounded> {
        if solid_count(&body.shape)? == 0 {
            return Err(refused("fullRound", OPEN_BODY, &summary));
        }
        rounded(body, picks.map(|k| k as usize), &blend_names(names, &body.shape)?)
    };
    made().explain("fullRound", || summary.clone())
}

fn rounded(body: &Body, picks: [usize; 3], names: &FilletNames) -> Result<Rounded> {
    let s = section(&faces_of(&body.shape)?, picks)?;
    let r = s.radius;
    if !(r >= MIN_LENGTH_MM) {
        return Err(refused("fullRound", format!("the sides are {} mm apart, too close for a round", number(2.0 * r)), format!("radius {}", number(r))));
    }
    let normal = cross(s.across, s.up);
    let world = |x: f64, y: f64| along(along(along(s.at, s.across, x), s.up, y), normal, s.along[0]);
    let touch = [r * dot(s.end, s.across), r * dot(s.end, s.up)];
    let wedge = |side: f64, over: f64| -> Result<(Body, Vec<String>)> {
        let halfway = hypot(&[side * r + touch[0], touch[1]]);
        let mid = world(((side * r + touch[0]) * r) / halfway, (touch[1] * r) / halfway);
        let (start, corner, end) = (world(side * r, 0.0), world(side * r, over), world(touch[0], touch[1]));
        let outline = wire(&[line(start, corner)?, line(corner, end)?, arc(end, mid, start)?])?;
        let length = s.along[1] - s.along[0];
        let solid = prism(&flat_face(&outline, &[])?, normal.map(|x| x * length))?;
        let mut roles = Vec::new();
        for f in faces_of(&solid)? {
            roles.push(if f.is_plane()? { CUT } else { ROUND }.to_owned());
        }
        Ok((Body::of(solid), roles))
    };
    let mut named: Vec<_> = names.topology.faces.iter().collect();
    named.sort_by_key(|f| f.index);
    let own: Vec<String> = (0..named.len()).map(|k| k.to_string()).collect();
    let wedges = trace::stage("wedges", || Ok::<_, crate::fault::Fault>([wedge(-1.0, s.corners[0])?, wedge(1.0, s.corners[1])?]))?;
    let tools = wedges.each_ref().map(|(body, roles)| Operand { body, roles });
    let made = run(BooleanKind::Cut, &[Operand { body, roles: &own }], &tools, true)?;
    // A flat face of a wedge that is left is a wall where a side ended before the round reached it.
    let cut_into = made.roles.iter().zip(&made.also).any(|(role, also)| role.as_deref().is_none_or(|r| r == CUT) || also.iter().any(|x| x == CUT));
    let has = |k: usize| {
        let k = k.to_string();
        made.roles.iter().zip(&made.also).any(|(role, also)| role.as_ref() == Some(&k) || also.contains(&k))
    };
    let is_round = made.roles.iter().any(|x| x.as_deref() == Some(ROUND));
    let input = || format!("radius {}", number(r));
    let whole = !cut_into && !has(picks[1]) && has(picks[0]) && has(picks[2]) && is_round && solid_count(&made.body.shape)? == solid_count(&body.shape)?;
    if !trace::check("the round takes the end and leaves both sides", whole) {
        return Err(not_built("fullRound", LEAVES, input()));
    }
    if !made.body.is_valid()? {
        return Err(not_built("fullRound", "the kernel could not build this round (the result is not a valid solid)", input()));
    }
    let role_at = |k: usize| named.get(k).map_or("undefined", |f| f.role.as_str());
    let name_of = |role: &str| if role == ROUND { names.blend.name(role_at(picks[1])) } else { role_at(role.parse().unwrap_or(usize::MAX)).to_owned() };
    let mut raw = Vec::new();
    for (k, f) in faces_of(&made.body.shape)?.iter().enumerate() {
        let mut one = face(k, name_of(made.roles[k].as_deref().unwrap_or_default()), f.center()?, f.normal()?);
        one.also = Some(made.also[k].iter().map(|x| name_of(x)).collect::<Vec<_>>()).filter(|x| !x.is_empty());
        raw.push(one);
    }
    let topology = named_topology(&made.body.shape, raw)?;
    // The wedges are no inputs of the request.
    let origins = made.origins.into_iter().filter(|o| o.input == 0).collect();
    Ok(Rounded { built: (made.body.shape, topology), radius: r, history: recorded(origins) })
}
