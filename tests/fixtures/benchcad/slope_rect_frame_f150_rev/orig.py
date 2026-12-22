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
    .edges("|Z and (>>X or <<X)").fillet(8.0)
)

# Export
show_object(result)