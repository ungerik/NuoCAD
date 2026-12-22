import cadquery as cq

# --- parameters ---
# knob_diameter
# thread_m
# base_radius
# top_radius
# total_height

result = (
    cq.Workplane("XY")
    .circle(8.0)
    .extrude(22.0, taper=9.293)
)

# Export
show_object(result)