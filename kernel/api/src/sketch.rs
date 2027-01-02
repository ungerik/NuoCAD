//! Solving a sketch. A sketch goes in as plain data and what is answered comes back as plain data: nothing is kept between
//! two requests, so a request holds everything its answer depends on.
//!
//! No request carries a time limit or a budget of work. The solver has no limit a caller can set that ends a solve
//! reliably, so there is no field for one.

use crate::{Failure, Vec2, Vec3};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

/// One request about a sketch, told by its `op`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SketchRequest {
    /// Moves the sketch's points and radii so that its constraints hold.
    SolveSketch(SolveSketch),
    /// Which points and curves the constraints of a solved sketch leave no freedom.
    SketchDetermined { sketch: Sketch },
    /// Which coordinates and radii of a solved sketch are free.
    SketchFreedoms {
        sketch: Sketch,
        /// What is known to be determined, and is not looked at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        determined: Option<Determined>,
    },
    /// Moves the points of 3D curves so that what holds them holds, or takes some of them as near to a place as that lets
    /// them go.
    SolveWires(SolveWires),
    /// Ends the instance with a panic: for the tests of what a crash does.
    CrashSketch,
}

impl SketchRequest {
    /// Its `op`.
    pub fn op(&self) -> &'static str {
        match self {
            Self::SolveSketch(_) => "solveSketch",
            Self::SketchDetermined { .. } => "sketchDetermined",
            Self::SketchFreedoms { .. } => "sketchFreedoms",
            Self::SolveWires(_) => "solveWires",
            Self::CrashSketch => "crashSketch",
        }
    }
}

/// By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request, and for the schema.
#[cfg(feature = "ts")]
#[derive(TS, JsonSchema)]
#[ts(rename_all = "camelCase")]
#[schemars(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct SketchAnswers {
    solve_sketch: SolvedSketch,
    sketch_determined: Determined,
    sketch_freedoms: SketchFreedoms,
    solve_wires: SolvedWires,
    crash_sketch: bool,
}

/// A sketch as a solve reads it. Every id is the caller's, and points, curves and constraints each have ids of their own.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Sketch {
    pub points: Vec<SketchPoint>,
    pub curves: Vec<SketchCurve>,
    /// Those that hold the sketch. A dimension that only measures is left out.
    pub constraints: Vec<SketchConstraint>,
    /// Curves that keep a distance from others.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<SketchOffset>>"))]
    pub offsets: Vec<SketchOffset>,
    /// Curves that keep their shape among each other and move as one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<SketchGroup>>"))]
    pub groups: Vec<SketchGroup>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchPoint {
    pub id: String,
    pub pos: Vec2,
    /// It stays where it is: the origin, and the points of geometry projected from elsewhere.
    pub fixed: bool,
}

/// A curve on points of the sketch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchCurve {
    pub id: String,
    /// Projected from elsewhere: a circle or an ellipse keeps its radius.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub linked: Option<bool>,
    #[serde(flatten)]
    #[cfg_attr(feature = "ts", ts(flatten))]
    pub shape: SketchShape,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SketchShape {
    Line {
        start: String,
        end: String,
    },
    Circle {
        center: String,
        r: f64,
    },
    /// Counter-clockwise from `start` to `end`.
    Arc {
        center: String,
        start: String,
        end: String,
    },
    /// `major` is the end of one axis, `r` the radius across it.
    Ellipse {
        center: String,
        major: String,
        r: f64,
    },
    /// Through its points, or with `control` a clamped uniform B-spline of `degree` over them. A `periodic` one closes
    /// smoothly, and its last point is its first. With `weights`, one for each point, the points of a `control` one are those
    /// of rational Bézier pieces of `degree`, end to end, each starting on the last point of the one before. With `handles`,
    /// one for each fit point (a periodic one's last shares the first's), the curve leaves each fit point towards its handle:
    /// the handle less the point, by a third of the mean chord beside it, is the derivative there per unit of chord. The last
    /// handle of an open one lies behind its end.
    Spline {
        points: Vec<String>,
        control: bool,
        degree: u8,
        periodic: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        weights: Option<Vec<f64>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        handles: Option<Vec<String>>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchConstraint {
    pub id: String,
    pub kind: SketchConstraintKind,
}

/// What a constraint holds. `curve`, and `a` and `b` where they are no points, name curves. Angles are radians.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SketchConstraintKind {
    Horizontal {
        curve: String,
    },
    Vertical {
        curve: String,
    },
    HorizontalPoints {
        a: String,
        b: String,
    },
    VerticalPoints {
        a: String,
        b: String,
    },
    Coincident {
        a: String,
        b: String,
    },
    PointOnCurve {
        point: String,
        curve: String,
    },
    /// The point lies on the curve where the share `at` of its length, from 0 to 1, is behind it. A circle starts on its
    /// point toward +X, an ellipse at the end of its major axis.
    PointAlong {
        point: String,
        curve: String,
        at: f64,
    },
    Midpoint {
        point: String,
        curve: String,
    },
    Parallel {
        a: String,
        b: String,
    },
    Perpendicular {
        a: String,
        b: String,
    },
    Collinear {
        a: String,
        b: String,
    },
    Tangent {
        a: String,
        b: String,
    },
    /// Equal lengths, equal radii, and of two ellipses both half-axes.
    Equal {
        a: String,
        b: String,
    },
    Concentric {
        a: String,
        b: String,
    },
    /// The curves share an end, where they have one tangent and one curvature.
    Smooth {
        a: String,
        b: String,
    },
    /// Points `a` and `b` mirror each other about the line `curve`.
    Symmetric {
        a: String,
        b: String,
        curve: String,
    },
    Fix {
        point: String,
        at: Vec2,
    },
    Distance {
        a: String,
        b: String,
        value: f64,
    },
    DistanceX {
        a: String,
        b: String,
        value: f64,
    },
    DistanceY {
        a: String,
        b: String,
        value: f64,
    },
    PointLineDistance {
        point: String,
        curve: String,
        value: f64,
    },
    Length {
        curve: String,
        value: f64,
    },
    /// From sketch +X to the line's direction, signed.
    LineAngle {
        curve: String,
        value: f64,
    },
    Radius {
        curve: String,
        value: f64,
    },
    Diameter {
        curve: String,
        value: f64,
    },
    /// From the line `a` to the edge of the circle or arc `b`: the gap, or with `inside` how far the edge reaches past the
    /// line, or with `far` to the edge that faces away.
    LineCircleDistance {
        a: String,
        b: String,
        value: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        inside: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        far: Option<bool>,
    },
    /// From a point to the edge of a circle or arc, as `LineCircleDistance`; straight, or along an axis.
    PointCircleDistance {
        point: String,
        curve: String,
        value: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        inside: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        far: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        axis: Option<SketchAxis>,
    },
    /// Between the edges of two circles or arcs; straight, or along an axis. Without `circles` they lie apart.
    CircleDistance {
        a: String,
        b: String,
        value: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        circles: Option<TwoCircles>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        axis: Option<SketchAxis>,
    },
    ArcLength {
        curve: String,
        value: f64,
    },
    /// From the direction of line `a` to that of line `b`, counter-clockwise; `flip` turns `b`'s round.
    Angle {
        a: String,
        b: String,
        value: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        flip: Option<bool>,
    },
    /// The copy `q` is `p` turned by `angle` about `center`, moved by `offset`, and moved along and across lines.
    PatternPoint {
        p: String,
        q: String,
        center: Option<String>,
        angle: f64,
        offset: Vec2,
        directions: Vec<Option<(String, Vec2)>>,
    },
    /// The copy `b` keeps the radius of `a`.
    PatternRadius {
        a: String,
        b: String,
    },
    /// The gap between the radii of two circles or arcs.
    RadiusGap {
        a: String,
        b: String,
        value: f64,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SketchAxis {
    Horizontal,
    Vertical,
}

/// Which edges of two circles a distance lies between, when they do not lie apart: they cross, one lies in the other, or it
/// goes to the far edge of both, of `a` or of `b`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum TwoCircles {
    Crossing,
    Nested,
    Overall,
    FarA,
    FarB,
}

/// A chain of curves with its copy at a distance. A solve keeps the copies where they are, unless a constraint ties one to
/// its source; whoever asks moves them after their sources.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchOffset {
    pub sources: Vec<SketchOffsetSource>,
    /// The copy of each source, in their order; null for one that is not in the sketch now.
    pub copies: Vec<Option<String>>,
    /// To the left of the chain as it is walked, negative to its right.
    pub distance: f64,
    pub closed: bool,
    /// The copy of a closed outline with rounded corners, whose arcs may come and go.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub rounded: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchOffsetSource {
    pub curve: String,
    /// The chain walks it from its start to its end.
    pub forward: bool,
}

/// Curves that keep their places in the frame of a line, the axis: its start is the frame's origin, and its direction and its
/// length are the frame's first direction and unit. What holds the curves among each other has no part in a solve, and the
/// request leaves it out.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchGroup {
    /// The axis, a line of the sketch.
    pub axis: String,
    /// The axis keeps this length; without one the group may grow and shrink with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub length: Option<f64>,
    /// The points of its curves, each with its place in the frame.
    pub points: Vec<(String, Vec2)>,
    /// The radii of its circles and ellipses, as shares of the axis's length.
    pub radii: Vec<(String, f64)>,
}

/// The sketch to solve, and what holds for this solve only.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SolveSketch {
    pub sketch: Sketch,
    /// Points that stay where they are.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub hold: Vec<String>,
    /// Circles, arcs and ellipses that keep their radius.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub hold_radii: Vec<String>,
    /// What is dragged, and where to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub toward: Option<SketchDrag>,
    /// The state this sketch was last solved in, where the sketch does not stand in it: the solve starts there and goes
    /// from its values to the sketch's. Not read by a solve that holds or drags something.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub solved: Option<SolvedState>,
}

/// Points and radii that go toward a place, as near as the constraints let them. A place that cannot be reached is no
/// conflict.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchDrag {
    pub points: Vec<(String, Vec2)>,
    pub radii: Vec<(String, f64)>,
    /// Where the points are the two ends of a line that was grabbed at one spot: when both cannot be met, the spot goes as
    /// near to its place as the line lets it, and the line may turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub grabbed: Option<GrabbedLine>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct GrabbedLine {
    pub line: String,
    /// The spot in the line's own frame: along it from its start, then across it to its left, each as a share of the line's
    /// length.
    pub spot: Vec2,
}

/// Where a sketch stood when it was last solved, and for which values. What it leaves out is taken as the sketch has it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SolvedState {
    pub points: BTreeMap<String, Vec2>,
    /// Of circles and ellipses.
    pub radii: BTreeMap<String, f64>,
    /// The values of the dimensions, by constraint. One that is left out is measured where the sketch stood.
    pub values: BTreeMap<String, f64>,
}

/// A sketch whose constraints hold. A sketch that cannot be solved is a [`Failure`] of the kind `notBuilt`, whose alerts
/// name the constraints at fault: `conflict` those that cannot hold together, `turnedOver` those that hold only with a part
/// of the sketch turned over.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SolvedSketch {
    /// Where each point is, in the sketch's order.
    pub points: Vec<Vec2>,
    /// The radius of each curve, in the sketch's order; null for one without a radius of its own.
    pub radii: Vec<Option<f64>>,
    /// The degrees of freedom left.
    pub dof: u32,
    /// The constraints that hold and take no freedom away.
    pub redundant: Vec<String>,
}

/// Ids of points and curves with no freedom left.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Determined {
    pub points: Vec<String>,
    pub curves: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchFreedoms {
    /// The points that can move, and along which axes. One that can only move aslant is free along both.
    pub points: Vec<FreePoint>,
    /// The circles and ellipses whose radius can change.
    pub radii: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FreePoint {
    pub point: String,
    pub x: bool,
    pub y: bool,
}

/// The 3D curves of a sketch and what holds them. The curves on the sketch's plane have no part in it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SolveWires {
    pub wires: Vec<SketchWire>,
    pub constraints: Vec<WireConstraint>,
    /// Points that are to go somewhere. They keep their places to each other, and a move that what holds them does not let
    /// them make is refused.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<WireMove>>"))]
    pub moves: Vec<WireMove>,
}

/// A 3D curve by the points it was drawn through: one is a point, two are a line, more a curve through them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchWire {
    pub id: String,
    pub fit: Vec<Vec3>,
    /// The three points are an arc's start, a point on it and its end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub arc: Option<bool>,
    /// The points are the control points of a clamped uniform B-spline of this degree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub control: Option<u8>,
}

/// One of the points a 3D curve was drawn through.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WirePoint {
    pub wire: String,
    pub index: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WireMove {
    pub point: WirePoint,
    pub to: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WireConstraint {
    pub id: String,
    pub kind: WireConstraintKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum WireConstraintKind {
    Coincident {
        a: WirePoint,
        b: WirePoint,
    },
    /// The line runs along an axis of the coordinates the points are in.
    AlongAxis {
        line: String,
        axis: SpaceAxis,
    },
    /// The point lies on the plane through `origin` square to `normal`.
    OnPlane {
        point: WirePoint,
        origin: Vec3,
        normal: Vec3,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SpaceAxis {
    X,
    Y,
    Z,
}

/// 3D curves as what holds them leaves them. Where something does not hold, its points stay where they were.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SolvedWires {
    /// The points of each curve, in the order of the request.
    pub fits: Vec<Vec<Vec3>>,
    /// The degrees of freedom left: three for a point, less what is held.
    pub dof: u32,
    /// The constraints that do not hold.
    pub failing: Vec<String>,
    /// Why not, where no constraint is at fault: too many curves hang together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub reason: Option<String>,
}

/// What the sketch solver's file was built from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchBuildInfo {
    /// The file's name, a hash of everything it is built from (`scripts/kernel/sketch-file.sh --id`), and which build it is.
    pub id: String,
    /// The commit of upstream's solver, and the names of the patches to it.
    pub solver: String,
    pub kernel: String,
    pub rust: String,
    pub flags: String,
}

/// A failed request as a file. A request about a sketch holds everything its answer depends on, so the file is always
/// complete: the same build fails the same way on it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SketchReproduction {
    /// What the file is: `nuocad-sketch-reproduction`.
    pub format: String,
    pub version: u32,
    pub build: SketchBuildInfo,
    pub request: SketchRequest,
    pub failure: Failure,
}
