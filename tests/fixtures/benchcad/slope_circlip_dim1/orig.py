import cadquery as cq

# --- parameters ---
# shaft_diameter
# ring_od
# ring_id
# ring_width
# thickness
# gap_angle

result = (
    cq.Workplane("XY")
    .faces("XY").workplane()
    .moveTo(15.9748, 5.0368)
    .threePointArc((-16.75, 0.0), (15.9748, -5.0368))
    .lineTo(9.5372, -3.0071)
    .threePointArc((-10.0, 0.0), (9.5372, 3.0071))
    .close()
    .extrude(1.2)
)

# Export
show_object(result)