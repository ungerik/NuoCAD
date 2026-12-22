import cadquery as cq

# --- parameters ---
# wire_diameter = 1.6
# wire_radius = 0.8
# spring_index = 10.0
# coil_radius = 8.0
# mean_coil_diameter = 16.0
# n_coils = 3.0
# pitch = 4.15
# height = 12.45
# leg_length = 20.1

result = (
    cq.Workplane("XY")
    .transformed(offset=cq.Vector(8.0, 0, 0), rotate=cq.Vector(-85.2803, 0, 0))
    .circle(1.04)
    .sweep(cq.Wire.makeHelix(4.15, 12.45, 8.0), isFrenet=True)
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(8.0, 0, 0), rotate=cq.Vector(-85.2803, 0, 0))
            .circle(0.8)
            .extrude(-20.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(8.0, 0, 12.45), rotate=cq.Vector(-85.2803, 0, 0))
            .circle(0.8)
            .extrude(20.1)
    )
)

# Export
show_object(result)