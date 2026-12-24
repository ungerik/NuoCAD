import cadquery as cq

# --- parameters ---
# length = 93.1
# width = 67.4
# height = 20.6
# wall = 5.15

result = (
    cq.Workplane("XY")
    .box(93.1, 67.4, 20.6)
    .faces(">Z")
    .shell(-5.15)
)

# Export
show_object(result)
