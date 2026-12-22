import cadquery as cq

# --- parameters ---
# r1
# h1
# r2
# h2

result = (
    cq.Workplane("XY")
    .cylinder(11.2, 22.7)
    .faces(">Z").workplane()
    .circle(9.2)
    .extrude(24.1)
)

# Export
show_object(result)