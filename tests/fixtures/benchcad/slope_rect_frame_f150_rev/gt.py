import cadquery as cq

# --- parameters ---
# outer_length
# outer_width
# rail_width
# thickness

result = (
    cq.Workplane("XY")
    .rect(60.0, 100.0)
    .extrude(10.0)
    .faces(">Z").workplane()
    .rect(38.4, 78.4)
    .cutThruAll()
)

# Export
show_object(result)