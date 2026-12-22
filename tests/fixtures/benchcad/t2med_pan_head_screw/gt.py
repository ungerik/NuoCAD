import cadquery as cq

# --- parameters ---
# nominal_size = 2.5
# head_d_dk = 5.0
# head_h_k = 1.5
# slot_width_n = 0.6
# slot_depth_t = 1.4
# screw_length_l = 12.0

result = (
    cq.Workplane("XY")
    .circle(1.25)
    .extrude(12.0)
    .faces(">Z").workplane()
    .circle(2.5)
    .extrude(1.5)
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, 13.2), rotate=cq.Vector(0, 0, 0))
            .box(5.4, 0.6, 1.4)
    )
)

# Export
show_object(result)
