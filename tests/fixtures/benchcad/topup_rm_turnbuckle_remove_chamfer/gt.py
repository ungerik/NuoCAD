import cadquery as cq

# --- parameters ---
# d = 10.0
# L1 = 100.0
# b = 10.0
# boss_d = 22.0
# boss_L = 30.0
# total_length = 160.0

result = (
    cq.Workplane("XY")
    .transformed(offset=cq.Vector(0, 0, 0), rotate=cq.Vector(0, 0, 0))
    .box(109.0, 28.6, 28.6)
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(-65.0, 0, 0), rotate=cq.Vector(0, 90, 0))
            .cylinder(30.0, 11.0)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(65.0, 0, 0), rotate=cq.Vector(0, 90, 0))
            .cylinder(30.0, 11.0)
    )
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, 0), rotate=cq.Vector(0, 0, 0))
            .box(75.0, 17.16, 30.6)
    )
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, 0), rotate=cq.Vector(0, 0, 0))
            .box(75.0, 30.6, 17.16)
    )
)

# Export
show_object(result)