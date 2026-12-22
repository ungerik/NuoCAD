import cadquery as cq

# --- parameters ---
# d_thread = 6.0
# s = 7.0
# h = 16.0
# l = 5.5
# d2 = 6.5
# b = 3.0
# z = 0.7
# bore_d = 2.5

result = (
    cq.Workplane("XZ")
    .moveTo(0.0, 0.0)
    .lineTo(2.3, 0.0)
    .lineTo(3.0, 0.7)
    .lineTo(3.0, 5.5)
    .lineTo(2.75, 5.5)
    .lineTo(2.75, 8.5)
    .lineTo(2.75, 12.3)
    .lineTo(3.25, 12.8)
    .lineTo(1.788, 16.0)
    .lineTo(0.0, 16.0)
    .close()
    .revolve(360, (0, 0, 0), (0, 1, 0))
    .union(
        cq.Workplane("XY")
            .workplane(offset=5.5)
            .polygon(6, 8.083)
            .extrude(3.0)
    )
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, -1), rotate=cq.Vector(0, 0, 0))
            .circle(1.62)
            .extrude(18.0)
    )
)

# Export
show_object(result)