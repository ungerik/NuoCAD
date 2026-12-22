import cadquery as cq

# --- parameters ---
# top_length = 206.2
# top_width = 133.9
# top_thickness = 13.4
# leg_width = 18.7
# leg_height = 103.1

result = (
    cq.Workplane("XY")
    .box(206.2, 133.9, 13.4)
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(93.75, 57.6, -58.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 103.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(93.75, -57.6, -58.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 103.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(-93.75, 57.6, -58.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 103.1)
    )
    .union(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(-93.75, -57.6, -58.25), rotate=cq.Vector(0, 0, 0))
            .box(18.7, 18.7, 103.1)
    )
)

# Export
show_object(result)
