import cadquery as cq

# --- parameters ---
# width_top
# width_bottom
# height
# length
# angle_deg
# block_width
# block_height

result = (
    cq.Workplane("XY")
    .polyline([(-30.3, 0.0), (30.3, 0.0), (30.3, 11.2), (6.55, 11.2), (16.6, 2.8), (-16.6, 2.8), (-6.55, 11.2), (-30.3, 11.2)])
    .close()
    .extrude(161.9)
)

# Export
show_object(result)