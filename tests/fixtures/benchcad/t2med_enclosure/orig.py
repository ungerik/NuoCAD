import cadquery as cq

# --- parameters ---
# length
# width
# height
# wall

result = (
    cq.Workplane("XY")
    .box(93.1, 67.4, 20.6)
    .faces(">Z")
    .shell(-2.0)
)

# Export
show_object(result)