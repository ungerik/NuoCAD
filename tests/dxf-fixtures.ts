// DXF drawings the DXF filter and Insert DXF dialog tests share.

/** A DXF from code/value pairs. */
export const dxf = (...pairs: (string | number)[]) => {
  let s = "";
  for (let i = 0; i < pairs.length; i += 2) s += `${pairs[i]}\n${pairs[i + 1]}\n`;
  return s;
};

/** Layers WALLS (ACI 7), NOTES (red) and OFF (switched off); a block B of one line. ENTITIES records: 0 LWPOLYLINE,
 *  1 LINE (red by its layer), 2 TEXT, 3 LINE on the layer that is off, 4 CIRCLE in a true colour, 5 DIMENSION,
 *  6 HATCH, 7 POLYLINE with 8-9 VERTEX and 10 SEQEND, 11 INSERT of B with 12 ATTRIB and 13 SEQEND. */
export const PLAN_DXF = dxf(
  0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
  0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER",
  0, "LAYER", 2, "WALLS", 70, 0, 62, 7,
  0, "LAYER", 2, "NOTES", 70, 0, 62, 1,
  0, "LAYER", 2, "OFF", 70, 0, 62, -3,
  0, "ENDTAB", 0, "ENDSEC",
  0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 10, 21, 0, 0, "ENDBLK", 0, "ENDSEC",
  0, "SECTION", 2, "ENTITIES",
  0, "LWPOLYLINE", 8, "WALLS", 90, 4, 70, 1, 10, 0, 20, 0, 10, 90, 20, 0, 10, 90, 20, 40, 10, 0, 20, 40,
  0, "LINE", 8, "NOTES", 10, 10, 20, 10, 11, 60, 21, 10,
  0, "TEXT", 8, "NOTES", 10, 20, 20, 30, 40, 2, 1, "Hi",
  0, "LINE", 8, "OFF", 10, 0, 20, 0, 11, 90, 21, 40,
  0, "CIRCLE", 8, "WALLS", 420, 0xff8000, 10, 45, 20, 20, 40, 5,
  0, "DIMENSION", 8, "NOTES", 2, "*D1", 10, 0, 20, 0,
  0, "HATCH", 8, "WALLS", 2, "ANSI31", 70, 0,
  0, "POLYLINE", 8, "WALLS", 66, 1, 70, 0, 0, "VERTEX", 8, "WALLS", 10, 0, 20, -10, 0, "VERTEX", 8, "WALLS", 10, 90, 20, -10, 0, "SEQEND", 8, "WALLS",
  0, "INSERT", 8, "WALLS", 66, 1, 2, "B", 10, 100, 20, 0, 0, "ATTRIB", 8, "WALLS", 10, 100, 20, 5, 40, 2, 1, "TAG", 2, "T", 0, "SEQEND", 8, "WALLS",
  0, "ENDSEC", 0, "EOF",
);
