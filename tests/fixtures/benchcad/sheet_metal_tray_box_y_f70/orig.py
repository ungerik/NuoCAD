import cadquery as cq

# --- parameters ---
# length
# width
# height
# sheet_thickness

result = (
    cq.Workplane("XY")
    .box(112.5, 106.1, 27.2)
    .faces(">Z")
    .shell(-3.2)
)

# Export
show_object(result)