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
show_object(result)