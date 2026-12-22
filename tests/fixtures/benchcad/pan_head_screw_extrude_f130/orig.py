import cadquery as cq

# --- parameters ---
# nominal_size
# head_d_dk
# head_h_k
# slot_width_n
# slot_depth_t
# screw_length_l

result = (
    cq.Workplane("XY")
    .circle(1.25)
    .extrude(6.0)
    .faces(">Z").workplane()
    .circle(2.5)
    .extrude(1.5)
    .cut(
        cq.Workplane("XY")
            .transformed(offset=cq.Vector(0, 0, 7.2), rotate=cq.Vector(0, 0, 0))
            .box(5.4, 0.6, 1.4)
    )
)

# Export
show_object(result)