//! Geometry that needs no kernel. Some of it is in the app's TypeScript as well, which each file names, held to this by
//! shared vectors. The order of the arithmetic is part of the answer: names and sentences hang on its last bits.

pub mod bezier;
pub mod boolean_check;
pub mod chain;
pub mod crossing;
pub mod curvature;
pub mod curve;
pub mod facets;
pub mod fair;
pub mod frame;
pub mod helix;
pub mod js;
pub mod mesh;
pub mod mitre;
pub mod path;
pub mod points;
pub mod polygon;
pub mod profile;
pub mod shell_samples;
pub mod step_text;
pub mod trimesh;
pub mod turn;
pub mod twist;
pub mod vec3;
pub mod windings;
pub mod wrap;
