import cadquery as cq

# --- parameters ---
# d_thread
# s
# h
# l
# d2
# b
# z
# bore_d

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
            .circle(1.25)
            .extrude(18.0)
    )
)

# Export
show_object(result)