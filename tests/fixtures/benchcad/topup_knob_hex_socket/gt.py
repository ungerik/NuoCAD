import cadquery as cq

# --- parameters ---
# knob_diameter = 16.0
# thread_m = 6.0
# base_radius = 8.0
# top_radius = 4.4
# total_height = 22.0

result = (
    cq.Workplane("XY")
    .circle(8.0)
    .extrude(22.0, taper=9.293)
)

# Export
result = result.faces('>Z').workplane(centerOption='CenterOfBoundBox').polygon(6,4.00).cutBlind(-5.43)

show_object(result)