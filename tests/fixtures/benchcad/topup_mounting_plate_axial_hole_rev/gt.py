import cadquery as cq

# --- parameters ---
# length = 166.0
# width = 83.5
# thickness = 17.2
# hole_diameter = 10.3
# hole_inset_x = 15.9
# hole_inset_y = 10.0

result = (
    cq.Workplane("XY")
    .box(166.0, 83.5, 17.2)
    .faces(">Z")
    .faces(">Z").workplane()
    .pushPoints([(-67.1, -31.75), (-67.1, 31.75), (67.1, -31.75), (67.1, 31.75)])
    .hole(10.3)
)

# Export
show_object(result)