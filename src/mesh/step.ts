// A mesh as AP242 tessellated geometry (ISO 10303-42 TRIANGULATED_FACE), the form OCCT reads into a shape whose one
// face holds the mesh as its triangulation and no surface (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step M5).
// replicad-opencascadejs binds no BRep_Builder to give a face a triangulation directly, so a mesh body goes to OCCT's
// STEP writer this way: this text, read back with read.step.tessellated on (OCCT's default), gives the shape, and the
// writer (write.step.tessellated 2, its default) writes it as TESSELLATED_SOLID or TESSELLATED_SHELL beside the B-rep
// bodies, under the name the writer gives it.

import type { TriMesh } from "./trimesh.js";

/** A number as a STEP REAL: the shortest text that reads back to it, with the decimal point STEP needs. */
export function stepReal(v: number): string {
  if (!Number.isFinite(v)) throw new Error(`a STEP real must be finite, not ${v}`);
  const s = String(v);
  const e = s.indexOf("e");
  if (e < 0) return s.includes(".") ? s : `${s}.`;
  const mantissa = s.slice(0, e);
  return `${mantissa.includes(".") ? mantissa : `${mantissa}.`}E${s.slice(e + 1)}`;
}

/** The STEP text of one product holding `mesh` as one TRIANGULATED_FACE: a TESSELLATED_SOLID when `solid` (the mesh
 *  closes), else a TESSELLATED_SHELL. Millimetres; points as the mesh has them, triangles in its winding. */
export function meshStepText(mesh: TriMesh, solid: boolean): string {
  const points = mesh.positions.length / 3;
  if (!points || !mesh.indices.length) throw new Error("the mesh has no triangles");
  const coords: string[] = new Array(points);
  for (let i = 0; i < points; i++) coords[i] = `(${stepReal(mesh.positions[3 * i]!)},${stepReal(mesh.positions[3 * i + 1]!)},${stepReal(mesh.positions[3 * i + 2]!)})`;
  const triangles: string[] = new Array(mesh.indices.length / 3);
  for (let t = 0; t < triangles.length; t++) triangles[t] = `(${mesh.indices[3 * t]! + 1},${mesh.indices[3 * t + 1]! + 1},${mesh.indices[3 * t + 2]! + 1})`;
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('NuoCAD mesh body'),'2;1');",
    "FILE_NAME('mesh','',(''),(''),'NuoCAD','NuoCAD','');",
    "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));",
    "ENDSEC;",
    "DATA;",
    "#1=APPLICATION_CONTEXT('managed model based 3d engineering');",
    "#2=APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2011,#1);",
    "#3=PRODUCT_CONTEXT('',#1,'mechanical');",
    "#4=PRODUCT('Mesh','Mesh','',(#3));",
    "#5=PRODUCT_DEFINITION_FORMATION('','',#4);",
    "#6=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');",
    "#7=PRODUCT_DEFINITION('design','',#5,#6);",
    "#8=PRODUCT_DEFINITION_SHAPE('','',#7);",
    "#9=SHAPE_DEFINITION_REPRESENTATION(#8,#10);",
    "#10=TESSELLATED_SHAPE_REPRESENTATION('',(#20),#11);",
    "#11=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#15)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#12,#13,#14)) REPRESENTATION_CONTEXT('',''));",
    "#12=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
    "#13=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));",
    "#14=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());",
    "#15=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#12,'distance_accuracy_value','');",
    `#20=${solid ? "TESSELLATED_SOLID" : "TESSELLATED_SHELL"}('',(#22),$);`,
    `#21=COORDINATES_LIST('',${points},(${coords.join(",")}));`,
    // No normals, no geometric link, no point index (the triangles index the coordinates list).
    `#22=TRIANGULATED_FACE('',#21,${points},(),$,(),(${triangles.join(",")}));`,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}
