import cadquery as cq

# --- parameters ---
# length = 187.3
# width = 197.1
# thickness = 26.7
# bore_diameter = 55.7
# bolt_diameter = 5.5
# bolt_inset = 50.3
# fillet_radius = 0.8
# boss_radius = 35.6
# boss_height = 14.0
# chamfer_length = 1.8

result = (
    cq.Workplane("XY")
    .box(187.3, 197.1, 26.7)
)

# Export
result = result.cut(cq.Workplane('XY').cylinder(100.0, 35.0))

show_object(result)