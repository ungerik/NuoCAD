import cadquery as cq

# --- parameters ---
# nominal_size = 42
# across_flats = 65.0
# across_corners = 75.06
# height = 34.0
# bore_diameter = 42.0
# chamfer = 2.0

result = (
    cq.Workplane("XY")
    .polygon(6, 75.06)
    .extrude(34.0)
    .faces(">Z").workplane()
    .circle(21.0)
    .cutThruAll()
    .edges("|Z")
    .chamfer(2.0)
)

# Export
result = result.rotate((0,0,0), (1,0,0), 90)

show_object(result)