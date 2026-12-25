import cadquery as cq

# --- parameters ---
# rod_radius = 10.0
# rod_length = 112.9
# pitch = 115.3
# tip_angle = 140.0

result = (
    cq.Workplane("XY")
    .placeSketch(
            cq.Sketch()
            .circle(12.87)
            .face(cq.Workplane("XY").moveTo(-5.99658, 8.00256).threePointArc((-4.31366, 3.62959), (0.0, 1.8)).threePointArc((4.61628, 2.62559), (8.66025, 5.0)).threePointArc((2.0069, 9.79655), (-5.99658, 8.00256)).close().val(), mode="s")
            .face(cq.Workplane("XY").moveTo(-5.99658, 8.00256).threePointArc((-4.31366, 3.62959), (0.0, 1.8)).threePointArc((4.61628, 2.62559), (8.66025, 5.0)).threePointArc((2.0069, 9.79655), (-5.99658, 8.00256)).close().rotate((0,0,0),(0,0,1),180.0).val(), mode="s")
            .clean()
        )
    .twistExtrude(112.9, 352.507)
    .cut(
        cq.Workplane("XY")
            .workplane(offset=109.26)
            .circle(20.0)
            .circle(10.0)
            .extrude(3.74)
            .union(
        cq.Workplane("XY")
            .workplane(offset=109.26)
            .circle(10.0)
            .extrude(3.74)
            .cut(
        cq.Workplane("XY")
            .workplane(offset=109.26)
            .circle(10.0)
            .workplane(offset=3.64)
            .circle(0.05)
            .loft(combine=True)
    )
    )
    )
)

# Export
show_object(result)