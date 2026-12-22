import cadquery as cq

# --- parameters ---
# length = 82.9
# width = 58.2
# thickness = 5.3
# mount_inset_x = 10.0
# mount_inset_y = 10.0
# post_height = 13.6
# post_outer_diameter = 8.1
# post_bore_diameter = 4.4

result = (
    cq.Workplane("XY")
    .box(82.9, 58.2, 5.3)
    .faces(">Z").workplane()
    .pushPoints([(31.45, 19.1), (31.45, -19.1), (-31.45, 19.1), (-31.45, -19.1)])
    .hole(4.4)
)

# Export
show_object(result)
