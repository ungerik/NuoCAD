import cadquery as cq

# --- parameters ---
# outer_radius = 21.1
# wall_thickness = 10.55
# inner_radius = 10.55
# lead_length = 42.2
# bend_radius = 47.6
# trail_length = 42.2

result = (
    cq.Workplane("XY")
    .circle(21.1)
    .sweep(
        cq.Workplane("XZ").moveTo(0.0,0.0).lineTo(0.0,42.2).radiusArc((47.6,89.80000000000001),47.6).lineTo(89.80000000000001,89.80000000000001),
        isFrenet=True)
    .cut(
        cq.Workplane("XY")
            .circle(10.55)
            .sweep(
        cq.Workplane("XZ").moveTo(0.0,0.0).lineTo(0.0,42.2).radiusArc((47.6,89.80000000000001),47.6).lineTo(89.80000000000001,89.80000000000001),
        isFrenet=True)
    )
)

# Export
show_object(result)
