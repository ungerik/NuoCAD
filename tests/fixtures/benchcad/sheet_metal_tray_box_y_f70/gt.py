import cadquery as cq

# --- parameters ---
# length = 112.5
# width = 106.1
# height = 27.2
# sheet_thickness = 3.2

result = (
    cq.Workplane("XY")
    .box(112.5, 74.27, 27.2)
    .faces(">Z")
    .shell(-3.2)
)

# Export
show_object(result)