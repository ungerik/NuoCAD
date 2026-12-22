import cadquery as cq
# clevis_pin: 100 long × 5 diameter cylinder
result = (
    cq.Workplane("XY")
    .cylinder(100.0, 2.5)
    .edges("%CIRCLE")
    .chamfer(1.0)
)
show_object(result)
