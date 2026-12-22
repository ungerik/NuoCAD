import cadquery as cq

# --- parameters ---
# inlet_radius
# outlet_radius
# length
# wall_thickness

result = (
    cq.Workplane("XY")
    .moveTo(0.0, 22.4)
    .lineTo(70.1, 7.0)
    .lineTo(70.1, 4.9)
    .lineTo(0.0, 20.3)
    .close()
    .revolve(360, (0, 0, 0), (1, 0, 0))
)

# Export
show_object(result)