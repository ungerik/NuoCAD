import cadquery as cq

# --- parameters ---
# wire_diameter
# wire_radius
# spring_index
# coil_radius
# mean_coil_diameter
# n_coils
# pitch
# height
# leg_length

result = (
    cq.Workplane("XY")
    .transformed(offset=cq.Vector(8.0, 0, 0), rotate=cq.Vector(-85.2803, 0, 0))
    .circle(0.8)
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