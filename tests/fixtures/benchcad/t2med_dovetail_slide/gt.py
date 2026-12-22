import cadquery as cq

# --- parameters ---
# width_top = 60.6
# width_bottom = 60.6
# height = 11.2
# length = 56.0
# angle_deg = 60.0
# block_width = 60.6
# block_height = 11.2

result = (
    cq.Workplane("XY")
    .polyline([(-30.3, 0.0), (30.3, 0.0), (30.3, 11.2), (6.55, 11.2), (16.6, 2.8), (-16.6, 2.8), (-6.55, 11.2), (-30.3, 11.2)])
    .close()
    .extrude(56.0)
)

# Export
show_object(result)
