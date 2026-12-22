import cadquery as cq

# --- parameters ---
# units_x
# units_y
# units_z
# cell_size
# stack_h
# wall_t
# base_chamfer

result = (
    cq.Workplane("XY")
    .box(42.0, 42.0, 28.0)
    .edges("<Z")
    .chamfer(1.6)
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, 0.8000000000000007), rotate=cq.Vector(0, 0, 0))
            .box(38.8, 38.8, 26.6)
    )
)

# Export

result = result.union(result.translate((50, 0, 0)))

show_object(result)
