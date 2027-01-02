//! What is asked: every operation by its `op`, with the family it belongs to and the type of its answer. The operations'
//! own fields stand in one file per family.

use crate::*;
use serde::{Deserialize, Deserializer, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

/// Writes [`Request`], what is told of each by its variant, and `Answers` from one table: variant, fields, `op`, family,
/// answer.
macro_rules! requests {
    ($($(#[doc = $doc:literal])* $variant:ident($fields:ty) = $op:literal in $family:ident -> $answer:ty;)*) => {
        /// One operation, told by its `op`.
        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[serde(tag = "op", rename_all = "camelCase")]
        #[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
        pub enum Request {
            $($(#[doc = $doc])* $variant($fields),)*
        }

        impl Request {
            /// Every `op`, with its family, in the order of the families.
            pub const ALL: &[(&str, Family)] = &[$(($op, Family::$family)),*];

            /// Its `op`.
            pub fn op(&self) -> &'static str {
                match self { $(Self::$variant(_) => $op,)* }
            }

            pub fn family(&self) -> Family {
                match self { $(Self::$variant(_) => Family::$family,)* }
            }
        }

        /// By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request.
        #[cfg(feature = "ts")]
        #[derive(TS, JsonSchema)]
        #[allow(dead_code, non_snake_case)]
        pub struct Answers {
            $(#[ts(rename = $op)] #[schemars(rename = $op)] $variant: $answer,)*
        }
    };
}

/// What belongs together: the operations of a family stand in one file of this crate and in one of `kernel/ops`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    /// Solids from sizes and profiles, booleans, and everything that is read off a body.
    Solids,
    /// Rounds, bevels, walls and offsets.
    Rounds,
    Sweeps,
    /// Surface bodies.
    Surfaces,
    /// Files, and bodies from meshes.
    Exchange,
    /// Sections and outlines.
    Sections,
    /// What is measured on exact edges and faces: curves, bends, seams, rays.
    Inspection,
    /// Faces of a finished body moved, split or taken away, and bodies resized and repaired.
    Edits,
    /// The session's own: bodies as bytes, and failures on request.
    Session,
}

requests! {
    /// A basic solid on a frame. A box's faces are `+x`, `-x`, `+y`, `-y`, `+z` and `-z` by the frame's axes; a cylinder's
    /// `side`, `bottom` and `top`; a sphere's and a torus's `side`.
    Primitive(Primitive) = "primitive" in Solids -> Built;
    /// Closed profiles on a frame made solid along its normal, joined where they touch. Faces: `top`, `bottom` and
    /// `side:<curve id>`.
    Extrude(Extrude) = "extrude" in Solids -> Built;
    /// Where a taper closes its profile before the extrude ends, as a sentence; null where it does not. `extrude` can build on
    /// past there.
    CheckTaper(CheckTaper) = "checkTaper" in Solids -> Option<String>;
    /// Bodies joined, cut or intersected. Every operand is a closed solid.
    Boolean(Boolean) = "boolean" in Solids -> BooleanResult;
    /// The separate solids of a body, each a body of its own. None for a surface body.
    Lumps(OfBody) = "lumps" in Solids -> Vec<BodyId>;
    /// A copy moved by a matrix. Its faces keep their order.
    Transform(Transform) = "transform" in Solids -> BodyId;
    /// The pockets, holes or bosses that picked faces of a solid are the walls of, closed where they open.
    FaceSetTool(FaceSet) = "faceSetTool" in Solids -> FaceSetAnswer;
    /// A flat face swept along its normal into a slab: `top`, `bottom` and `wall:<k>`.
    FaceSlab(FaceSlab) = "faceSlab" in Solids -> Built;
    Measure(OfBody) = "measure" in Solids -> Measures;
    /// A body's parts, numbered: `face:<k>`, `edge:<k>`.
    Topology(OfBody) = "topology" in Solids -> crate::Topology;
    /// A body's triangles, for drawing (with normals and edge lines) or for print (one closed mesh).
    Tessellate(Tessellate) = "tessellate" in Solids -> Tessellation;
    /// A body's triangles, their corners rounded to single precision and answered as doubles.
    Triangles(Triangles) = "triangles" in Solids -> ExactTriangles;
    /// The edge through a point, as a curve; null where none passes.
    EdgeCurve(AtPoint) = "edgeCurve" in Solids -> Option<crate::EdgeCurve>;
    /// The edge through a point, as exact pieces the way its curve runs; null where none passes.
    EdgePieces(AtPoint) = "edgePieces" in Solids -> Option<Vec<SpacePiece>>;
    /// Every edge through a point.
    EdgesAt(AtPoint) = "edgesAt" in Solids -> Vec<EdgeAt>;
    /// Both ends of every edge that has a curve.
    EdgeEnds(OfBody) = "edgeEnds" in Solids -> Vec<crate::EdgeEnds>;
    /// How a body's edges and faces hang together.
    EdgeTopology(OfBody) = "edgeTopology" in Solids -> crate::EdgeTopology;
    /// The face that holds a point, as a plane and loops; null where none does.
    FaceGeometry(AtPoint) = "faceGeometry" in Solids -> Option<crate::FaceGeometry>;
    /// The surface under each face, in the body's order of faces.
    FaceSurfaces(OfBody) = "faceSurfaces" in Solids -> Vec<FaceSurface>;
    /// Each face by what tells it again in another read of the same file, in the body's order of faces.
    FaceDescriptors(OfBody) = "faceDescriptors" in Solids -> Vec<FaceDescriptor>;
    /// The faces that hold a point.
    FacesAt(FacesAt) = "facesAt" in Solids -> Vec<u32>;
    /// How chosen faces of a body lie to one another, in their order.
    FacesAmong(OfTheseFaces) = "facesAmong" in Solids -> Vec<FaceAmong>;
    /// A point on a face itself; null where the body has no such face.
    FaceInside(OfFace) = "faceInside" in Solids -> Option<Vec3>;
    /// Which way a face faces at its point nearest to a place, out of a solid; null where the body has no such face.
    FaceNormal(NearFace) = "faceNormal" in Solids -> Option<Vec3>;
    /// The point of a face nearest to a place, and which way the face faces there; null where the body has no such face.
    FaceNearest(NearFace) = "faceNearest" in Solids -> Option<NearestPoint>;
    /// A face and every face joined to it across smooth edges, one after another.
    SmoothFaces(OfFace) = "smoothFaces" in Solids -> Vec<u32>;
    /// Whether a point is in a solid or on one of its faces; of a surface body, on a face.
    Holds(AtPoint) = "holds" in Solids -> bool;
    /// Where points lie against a solid's exact faces, in their order.
    Where(AtPoints) = "where" in Solids -> Vec<Place>;
    /// Whether two bodies touch or overlap.
    Meets(Meets) = "meets" in Solids -> bool;
    /// The shortest distance between two bodies, or between chosen faces of each.
    Distance(Distance) = "distance" in Solids -> BodyDistance;
    /// How far points lie from the skin of a closed solid, in their order.
    SignedDistances(AtPoints) = "signedDistances" in Solids -> Vec<PointToSkin>;
    /// Whether two faces lie on one another in part, and whether they look the same way.
    FacesShare(FacesShare) = "facesShare" in Solids -> Option<Facing>;
    /// Whether a part of a face lies on a face of an earlier body and on the given faces of every body between.
    FaceStays(FaceStays) = "faceStays" in Solids -> bool;
    /// How many edges bound a face on one side only.
    OpenEdges(OfBody) = "openEdges" in Solids -> u32;

    /// A round on a body's edges.
    Fillet(Fillet) = "fillet" in Rounds -> Built;
    /// The end between two parallel sides made one half round.
    FullRound(FullRound) = "fullRound" in Rounds -> FullRounded;
    /// A flat bevel on edges and on each one's whole tangent chain.
    Chamfer(Chamfer) = "chamfer" in Rounds -> Built;
    /// A body hollowed out, chosen faces left open.
    Shell(Shell) = "shell" in Rounds -> Shelled;
    /// Faces of a body tilted about where each meets a plane.
    DraftFaces(DraftFaces) = "draftFaces" in Rounds -> Built;
    /// Faces of a body offset along their normals into a new surface body.
    OffsetFaces(OffsetFaces) = "offsetFaces" in Rounds -> Built;
    /// A surface body grown into a solid.
    Thicken(Thicken) = "thicken" in Rounds -> Built;

    /// A closed section swept along a path on a plane, its y axis held on a direction.
    Sweep(Sweep) = "sweep" in Sweeps -> Built;
    /// A region swept along a path in space.
    SweepPath(SweepPath) = "sweepPath" in Sweeps -> Built;
    /// Whether a region swept along a path in space folds or runs into itself.
    CheckSweep(CheckSweep) = "checkSweep" in Sweeps -> SweepFlaws;
    /// A closed section carried by a screw motion.
    ScrewSweep(ScrewSweep) = "screwSweep" in Sweeps -> Built;
    /// A closed section turned about an axis in its plane.
    Revolve(Revolve) = "revolve" in Sweeps -> Built;
    /// Profiles turned about an axis in their plane.
    RevolveProfiles(RevolveProfiles) = "revolveProfiles" in Sweeps -> Built;
    /// A solid through profiles in order.
    LoftProfiles(LoftProfiles) = "loftProfiles" in Sweeps -> Lofted;
    /// Profiles wrapped round a cylinder's wall into a solid.
    Wrap(Wrap) = "wrap" in Sweeps -> Built;

    /// Chains of curves swept along their plane's normal: walls only.
    ExtrudeSheet(ExtrudeSheet) = "extrudeSheet" in Surfaces -> Built;
    /// Chains of curves turned about an axis in their plane.
    RevolveSheet(RevolveSheet) = "revolveSheet" in Surfaces -> Built;
    /// Chains of curves swept along a path on a plane.
    SweepSheet(SweepSheet) = "sweepSheet" in Surfaces -> Built;
    /// A surface through chains of curves in order.
    LoftSheet(LoftSheet) = "loftSheet" in Surfaces -> Built;
    /// Surface bodies sewn where their edges coincide; a solid where the result closes.
    Stitch(Stitch) = "stitch" in Surfaces -> Stitched;
    /// Faces of a body taken out into a surface body of their own.
    Unstitch(OfFaces) = "unstitch" in Surfaces -> Unstitched;
    /// Faces of a surface body turned over.
    ReverseFaces(OfFaces) = "reverseFaces" in Surfaces -> Built;
    /// Regions of a plane, a flat face each.
    PatchRegions(PatchRegions) = "patchRegions" in Surfaces -> Built;
    /// A closed loop of edges filled with one face.
    PatchEdges(PatchEdges) = "patchEdges" in Surfaces -> Built;
    /// A surface body cut, and what is picked of it kept.
    Trim(Trim) = "trim" in Surfaces -> Built;
    /// A body cut into its connected pieces. `joinLumps` makes bodies of them.
    Split(Split) = "split" in Surfaces -> SplitLumps;
    /// Pieces of one split made one body, which shares no face or edge with them.
    JoinLumps(JoinLumps) = "joinLumps" in Surfaces -> Built;
    /// Holes of a face, or all its bounds, taken away.
    Untrim(Untrim) = "untrim" in Surfaces -> Built;
    /// A surface body grown past open edges.
    Extend(Extend) = "extend" in Surfaces -> Extended;
    /// A strip of straight lines off a chain of edges.
    Ruled(Ruled) = "ruled" in Surfaces -> Built;
    /// A surface between two chains of edges.
    Blend(Blend) = "blend" in Surfaces -> Built;
    /// A patch through a loop of one sketch's curves.
    BoundaryLoop(BoundaryLoop) = "boundaryLoop" in Surfaces -> Built;
    /// A surface through a network of curves.
    BoundaryNetwork(BoundaryNetwork) = "boundaryNetwork" in Surfaces -> NetworkSurface;
    /// A round or a bevel where two bodies meet.
    SurfaceCorner(SurfaceCorner) = "surfaceCorner" in Surfaces -> Built;
    /// A face rebuilt so that one side of it lies on another body's edges.
    MatchSurface(MatchSurface) = "matchSurface" in Surfaces -> Built;
    /// Free-form faces smoothed in place.
    FairFaces(FairFaces) = "fairFaces" in Surfaces -> Faired;

    /// The bodies of a STEP file.
    ReadStep(ReadStep) = "readStep" in Exchange -> StepRead;
    /// Bodies as a STEP file: text in UTF-8.
    WriteStep(WriteStep) = "writeStep" in Exchange -> Bytes;
    /// Products placed in one another as a STEP file: text in UTF-8.
    WriteStepAssembly(WriteStepAssembly) = "writeStepAssembly" in Exchange -> Bytes;
    /// A closed mesh as a solid of flat faces.
    MeshToSolid(MeshToSolid) = "meshToSolid" in Exchange -> Built;

    /// The curves where a plane cuts a body.
    Section(Section) = "section" in Sections -> Vec<crate::EdgeCurve>;
    /// The curves where a plane cuts a body, each as exact pieces end to end.
    SectionPieces(SectionPieces) = "sectionPieces" in Sections -> Vec<Vec<SpacePiece>>;
    /// The separate regions where a plane cuts a solid, largest first.
    SectionRegions(SectionRegions) = "sectionRegions" in Sections -> Vec<SectionRegion>;
    /// A body's outline seen along a frame's normal, laid onto the frame's plane.
    Silhouette(Silhouette) = "silhouette" in Sections -> Vec<crate::EdgeCurve>;

    /// Every edge of a body, but the points a surface closes to (a ball's poles): what curve it runs along, how long it is, where.
    EdgeShapes(OfBody) = "edgeShapes" in Inspection -> Vec<EdgeShape>;
    /// Every face as the kernel holds it, in the body's order of faces.
    FaceForms(OfBody) = "faceForms" in Inspection -> Vec<FaceForm>;
    /// Places spread over faces, and how each face bends there; per face that was picked, in their order.
    SampleFaces(SampleFaces) = "sampleFaces" in Inspection -> Vec<Vec<FaceSample>>;
    /// Faces' surfaces and borders as exact polynomial patches and pieces, for bounds; per face that was picked, in their order.
    FaceNets(FaceNets) = "faceNets" in Inspection -> Vec<FaceNet>;
    /// The smallest radius that faces and edges bend with.
    Tightest(Tightest) = "tightest" in Inspection -> TightestBends;
    /// How the faces at edges meet, place by place; null for an edge that has not two faces.
    Seams(Seams) = "seams" in Inspection -> Vec<Option<Seam>>;
    /// Where rays first meet a body's faces; null for one that meets none.
    Rays(Rays) = "rays" in Inspection -> Vec<Option<RayHit>>;
    /// The curves in which faces of two bodies meet, each as exact pieces.
    Crossings(Crossings) = "crossings" in Inspection -> Vec<Vec<SpacePiece>>;
    /// Curves laid onto faces, each as exact pieces.
    ProjectOnto(ProjectOnto) = "projectOnto" in Inspection -> Vec<Vec<SpacePiece>>;

    /// A body made larger or smaller. Its faces keep their order.
    Scale(Scale) = "scale" in Edits -> BodyId;
    /// Faces of a solid taken away, the faces round them grown until they close the gap.
    RemoveFaces(OfFaces) = "removeFaces" in Edits -> Built;
    /// Faces of a solid moved, one after another.
    MoveFaces(MoveFaces) = "moveFaces" in Edits -> Built;
    /// Faces of a body cut in pieces where tools cross them. The body keeps its shape.
    SplitFaces(SplitFaces) = "splitFaces" in Edits -> Built;
    /// Everything a solid passes through as it slides or turns.
    CarryBody(CarryBody) = "carryBody" in Edits -> Built;
    /// A body that a file or an operation left open or faulty, sewn and made anew where it is.
    Repair(Repair) = "repair" in Edits -> Repaired;

    /// Bodies as bytes that `readBodies` takes in any session of the same kernel. Parts they share stay shared.
    WriteBodies(WriteBodies) = "writeBodies" in Session -> Bytes;
    /// The bodies of such bytes, in their order.
    ReadBodies(ReadBodies) = "readBodies" in Session -> Vec<BodyId>;
    /// For the tests of what a failure does.
    Fail(Fail) = "fail" in Session -> bool;
}

/// A body of a session. A session gives each id out once, so a late release never frees another body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BodyId {
    pub session: u32,
    /// Below 2^53, so that JavaScript's numbers hold it exactly.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub serial: u64,
}

/// A question about one body.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct OfBody {
    pub body: BodyId,
}

/// A body and the name of each of its faces, in its order of faces.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RoledBody {
    pub body: BodyId,
    pub face_roles: Vec<String>,
}

/// A body with the names of its parts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NamedBody {
    pub body: BodyId,
    pub topology: Topology,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PickedFaces {
    pub body: BodyId,
    pub faces: Vec<u32>,
}

/// Edges by their midpoints, or every edge.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum EdgePick {
    All(All),
    At(
        #[serde(deserialize_with = "places")]
        #[cfg_attr(feature = "ts", schemars(with = "Vec<[Option<f64>; 3]>"))]
        Vec<Vec3>,
    ),
}

/// JSON writes a number that is not finite as `null`. A midpoint with one names no edge, and the operation says so.
pub(crate) fn places<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Vec3>, D::Error> {
    let given = Vec::<[Option<f64>; 3]>::deserialize(from)?;
    Ok(given.into_iter().map(|p| p.map(|x| x.unwrap_or(f64::NAN))).collect())
}

/// Faces by their place in the body's order, or every face.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FacePick {
    All(All),
    At(Vec<u32>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum All {
    All,
}

/// A naming rule as data: the name of what was replaced, between two texts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NameRule {
    pub before: String,
    pub after: String,
}

impl NameRule {
    pub fn name(&self, replaced: &str) -> String {
        format!("{}{replaced}{}", self.before, self.after)
    }
}

/// How long a request may take, from the start of the call.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Budget {
    /// OCCT is asked to stop then. It looks only at some points of a boolean, a meshing and a STEP read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub deadline_ms: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WriteBodies {
    pub bodies: Vec<BodyId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ReadBodies {
    pub file: Bytes,
    /// The bytes hold one compound, and what it is made of are the bodies: OCCT's own writer takes one shape, so another
    /// program keeps the parts that several bodies share by putting them into one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub apart: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Fail {
    pub how: FailHow,
    /// A body it asks the session for first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub body: Option<BodyId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FailHow {
    /// A panic in the Rust code.
    Panic,
    /// A panic while the bodies go into the session, which leaves it half changed.
    PanicHalfway,
    /// A trap in the C++ code, which ends the instance.
    Trap,
    /// An answer with a number that is not finite.
    NotFinite,
}
