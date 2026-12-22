import cadquery as cq

# clevis_pin: simple 100mm long × 5mm dia pin
result = (
    cq.Workplane("XY")
    .cylinder(100.0, 4.0)
)
show_object(result)
