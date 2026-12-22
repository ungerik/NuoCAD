import cadquery as cq

# --- parameters ---
# module
# z1
# d1
# alpha
# z2
# thread_length
# shaft_length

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