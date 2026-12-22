import cadquery as cq

# --- parameters ---
# r1 = 22.7
# h1 = 11.2
# r2 = 9.2
# h2 = 24.1

result = (
    cq.Workplane("XY")
    .cylinder(11.2, 22.7)
    .faces(">Z").workplane()
    .circle(9.2)
    .extrude(24.1)
)

# Export
result = result.faces('>Z').workplane(centerOption='CenterOfBoundBox').polygon(6,9.08).cutBlind(-8.00)

show_object(result)