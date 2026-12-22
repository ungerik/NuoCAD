import cadquery as cq

# --- parameters ---
# length
# width
# thickness
# mount_inset
# post_height
# post_outer_diameter
# post_bore_diameter

result = (
    cq.Workplane("XY")
    .box(82.9, 58.2, 5.3)
    .faces(">Z").workplane()
    .pushPoints([(31.45, 19.1), (31.45, -19.1), (-31.45, 19.1), (-31.45, -19.1)])
    .circle(4.05)
    .extrude(13.6)
    .faces(">Z").workplane()
    .pushPoints([(31.45, 19.1), (31.45, -19.1), (-31.45, 19.1), (-31.45, -19.1)])
    .hole(4.4)
)

# Export
result = result.cut(cq.Workplane('XY').cylinder(60.0,6.98))

show_object(result)