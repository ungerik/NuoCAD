import cadquery as cq

# --- parameters ---
# top_length
# top_width
# top_thickness
# leg_width
# leg_height

result = (
    cq.Workplane("XY")
    .box(206.2, 133.9, 13.4)
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(93.75, 57.6, -78.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 143.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(93.75, -57.6, -78.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 143.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(-93.75, 57.6, -78.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 143.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(-93.75, -57.6, -78.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 143.1)
    )
)

# Export
show_object(result)