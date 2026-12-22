import cadquery as cq

# --- parameters ---
# base_diameter
# top_diameter
# height

result = (
    cq.Workplane("XY")
    .circle(33.4)
    .transformed(offset=cq.Vector(0, 0, 73.3), rotate=cq.Vector(0, 0, 0))
    .circle(12.15)
    .loft(combine=True)
)

# Export
show_object(result)