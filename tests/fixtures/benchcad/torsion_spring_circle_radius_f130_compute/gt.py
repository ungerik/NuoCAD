import cadquery as cq

# --- parameters ---
# wire_diameter = 1.6
# wire_radius = 0.8
# spring_index = 5.19
# coil_radius = 4.15
# mean_coil_diameter = 8.3
# n_coils = 1.56
# pitch = 8.0
# height = 12.45
# leg_length = 0

result = (
    cq.Workplane("XY")
    .transformed(offset=cq.Vector(8.0, 0, 0), rotate=cq.Vector(-85.2803, 0, 0))
    .circle(0.8)
    .sweep(cq.Wire.makeHelix(4.15, 12.45, 8.0), isFrenet=True)
)

# Export
show_object(result)
