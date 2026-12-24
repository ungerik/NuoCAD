import cadquery as cq

result = (
    cq.Workplane("XY")
    .placeSketch(
            cq.Sketch()
            .circle(1.485)
            .face(cq.Workplane("XY").moveTo(-0.89949, 1.20038).threePointArc((-0.64705, 0.54444), (0.0, 0.27)).threePointArc((0.69244, 0.39384), (1.29904, 0.75)).threePointArc((0.30103, 1.46948), (-0.89949, 1.20038)).close().val(), mode="s")
            .face(cq.Workplane("XY").moveTo(-0.89949, 1.20038).threePointArc((-0.64705, 0.54444), (0.0, 0.27)).threePointArc((0.69244, 0.39384), (1.29904, 0.75)).threePointArc((0.30103, 1.46948), (-0.89949, 1.20038)).close().rotate((0,0,0),(0,0,1),180.0).val(), mode="s")
            .clean()
        )
    .twistExtrude(12.6, 225.335)
    .cut(
        cq.Workplane("XY")
            .workplane(offset=11.699)
            .circle(3.0)
            .circle(1.485)
            .extrude(1.001)
            .union(
        cq.Workplane("XY")
            .workplane(offset=11.699)
            .circle(1.485)
            .extrude(1.001)
            .cut(
        cq.Workplane("XY")
            .workplane(offset=11.699)
            .circle(1.485)
            .workplane(offset=0.901)
            .circle(0.05)
            .loft(combine=True)
    )
    )
    )
)

# Export
show_object(result)
