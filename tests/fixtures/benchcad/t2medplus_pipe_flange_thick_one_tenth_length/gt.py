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
    .box(187.3, 197.1, 18.73)
    .edges("|Z")
    .fillet(0.8)
    .faces(">Z").workplane()
    .hole(55.7)
    .faces(">Z").workplane()
    .pushPoints([(-43.35, -48.25), (-43.35, 48.25), (43.35, -48.25), (43.35, 48.25)])
    .hole(5.5)
    .faces(">Z").workplane()
    .circle(35.6)
    .extrude(14.0)
    .faces(">Z").workplane()
    .hole(55.7)
    .faces(">Z")
    .chamfer(1.8)
)

# Export
show_object(result)