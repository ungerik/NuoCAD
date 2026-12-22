import cadquery as cq

# --- parameters ---
# length
# width
# thickness
# bore_diameter
# bolt_diameter
# bolt_inset
# fillet_radius
# boss_radius
# boss_height
# chamfer_length

result = (
    cq.Workplane("XY")
    .box(187.3, 197.1, 26.7)
)

# Export
result = result.rotate((0,0,0),(0,0,1),45).rotate((0,0,0),(1,0,0),30)
show_object(result)