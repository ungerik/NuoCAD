import cadquery as cq

# --- parameters ---
# shaft_diameter
# key_width
# key_height
# key_length
# chamfer_length
# groove_width
# groove_depth

result = (
    cq.Workplane("XY")
    .box(18.0, 2.0, 2.0)
    .edges("|X")
    .chamfer(0.3)
    .faces(">Z").workplane()
    .rect(14.4, 0.6)
    .cutBlind(-0.4)
)

# Export

result = result.union(result.mirror('YZ').translate((30, 0, 0)))

show_object(result)
