import cadquery as cq

# --- parameters ---
# inlet_radius = 28.0
# outlet_radius = 7.0
# length = 70.1
# wall_thickness = 2.1

result = (
    cq.Workplane("XY")
    .moveTo(0.0, 28.0)
    .lineTo(70.1, 7.0)
    .lineTo(70.1, 4.9)
    .lineTo(0.0, 25.9)
    .close()
    .revolve(360, (0, 0, 0), (1, 0, 0))
)

# Export
show_object(result)
