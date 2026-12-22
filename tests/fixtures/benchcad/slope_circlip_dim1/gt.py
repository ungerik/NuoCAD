import math

import cadquery as cq

# --- parameters ---
# shaft_diameter
# ring_od
# ring_id
# ring_width
# thickness
# gap_angle

top_slope_length = 0.5
top_slope_angle = 45.0
top_slope_drop = top_slope_length * math.tan(math.radians(top_slope_angle))

result = (
    cq.Workplane("XY")
    .faces("XY").workplane()
    .moveTo(15.9748, 5.0368)
    .threePointArc((-16.75, 0.0), (15.9748, -5.0368))
    .lineTo(9.5372, -3.0071)
    .threePointArc((-10.0, 0.0), (9.5372, 3.0071))
    .close()
    .extrude(1.2)
    .faces(">Z").edges().chamfer(top_slope_length, top_slope_drop)
)

# Export
show_object(result)
