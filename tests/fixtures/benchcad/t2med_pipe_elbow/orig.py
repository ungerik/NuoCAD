import cadquery as cq

# --- parameters ---
# outer_radius
# wall_thickness
# inner_radius
# lead_length
# bend_radius
# trail_length

result = (
    cq.Workplane("XY")
    .circle(21.1)
    .sweep(
        cq.Workplane("XZ").moveTo(0.0,0.0).lineTo(0.0,42.2).radiusArc((47.6,89.80000000000001),47.6).lineTo(89.80000000000001,89.80000000000001),
        isFrenet=True)
    .cut(
        cq.Workplane("XY")
            .circle(17.54)
            .sweep(
        cq.Workplane("XZ").moveTo(0.0,0.0).lineTo(0.0,42.2).radiusArc((47.6,89.80000000000001),47.6).lineTo(89.80000000000001,89.80000000000001),
        isFrenet=True)
    )
)

# Export
show_object(result)