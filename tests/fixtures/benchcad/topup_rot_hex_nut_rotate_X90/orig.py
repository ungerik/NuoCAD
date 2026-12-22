import cadquery as cq

# --- parameters ---
# nominal_size
# across_flats
# across_corners
# height
# bore_diameter
# chamfer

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
show_object(result)