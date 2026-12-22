import cadquery as cq

# --- parameters ---
# length
# width
# thickness
# hole_diameter
# hole_inset_x
# hole_inset_y

result = (
    cq.Workplane("XY")
    .box(166.0, 83.5, 17.2)
    .faces(">Z")
    .faces(">Z").workplane()
    .pushPoints([(-67.1, -31.75), (-67.1, 31.75), (67.1, -31.75), (67.1, 31.75)])
    .hole(10.3)
)

# Export
result = result.cut(cq.Workplane('XY').cylinder(60.0,10.02))

show_object(result)