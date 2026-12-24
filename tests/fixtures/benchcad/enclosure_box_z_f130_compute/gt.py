import cadquery as cq

# --- parameters ---
# length = 93.1
# width = 67.4
# height = 20.6
# wall = 2.0

result = (
    cq.Workplane("XY")
    .box(93.1, 67.4, 20.6)
)

# Export
show_object(result)