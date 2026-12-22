import cadquery as cq

# --- parameters ---
# module = 2.5
# z1 = 1
# d1 = 20.0
# alpha = 20.0
# z2 = 20
# thread_length = 30.5
# shaft_length = 53.7

result = (
    cq.Workplane("XY")
    .transformed(offset=cq.Vector(0.0, 0.0, -11.6), rotate=cq.Vector(0.0, 0.0, 0.0))
    .circle(7.0)
    .extrude(53.7)
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0.0, 0.0, 0.0), rotate=cq.Vector(90.0, 0.0, 0.0))
            .center(7.0, 0.0)
            .polyline([[0.0, -3.055], [5.5, -1.054], [5.5, 1.054], [0.0, 3.055]])
            .close()
            .sweep(cq.Wire.makeHelix(7.854, 30.5, 7.0), isFrenet=True)
    )
)

# Export
result = result.faces('>Z').workplane(centerOption='CenterOfBoundBox').slot2D(10.00,3.75).cutBlind(-10.00)

show_object(result)