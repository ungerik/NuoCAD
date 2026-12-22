# BenchCAD's edit records: which are test cases

Written by `uv run scripts/benchcad-lift.py selection` from BenchCAD 1.0's 748 edit records (dataset revision
`5919f578`), the folders here and the port ledger. Only the **Note** column is written by hand; the script keeps
it. After a merge conflict in this file, keep both sides' notes and run the script again.

- **kept (core)** runs with every `scripts/test.sh`; **kept (optional)** only with `scripts/test.sh --bench`.
- **candidate**: its CadQuery calls no method NuoCAD lacks, and its STEP files fit. That is read from the method names
  alone: read its code before choosing it.
- **dropped**: looked at and not taken; the note starts with `Dropped:` and says why.
- **waiting for** a command the ledger has as `not_started` (the script's `GAPS`).
- **too large**: its two STEP files are over 200 kB together.

Counts: 339 candidate, 279 waiting for a command, 81 too large, 39 dropped, 9 kept (core), 1 kept (optional).

## ball_knob

| Record | Edit | State | Note |
|---|---|---|---|
| `ball_knob_cylinder_radius_f130` | T1 dim | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `topup_ball_knob_axial_hole` | T4 add_hole | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `topup_ball_knob_axial_hole_rev` | T4 remove_hole | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `topup_ball_knob_axial_hole_rev_compute` | T4 add_feature | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `t2med_ball_knob` | T3 dim | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `t5hard_ball_knob_S_a` | T5 rebuild | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |

## battery_holder

| Record | Edit | State | Note |
|---|---|---|---|
| `battery_holder_box_y_f130` | T1 dim | candidate |  |
| `battery_holder_cylinder_height_f130` | T1 dim | candidate |  |
| `battery_holder_cylinder_radius_f130` | T1 dim | kept (core) |  |
| `battery_holder_box_y_f130_compute` | T4 remove_slot | candidate |  |
| `t3med_battery_holder` | T2 rotate | waiting for solid.move |  |
| `t2med_battery_holder` | T3 dim | candidate |  |
| `t5hard_battery_holder_T_a` | T5 rebuild | waiting for solid.chamfer; solid.move |  |

## bearing_retainer_cap

| Record | Edit | State | Note |
|---|---|---|---|
| `bearing_retainer_cap_cylinder_radius_f130` | T1 dim | candidate |  |
| `bearing_retainer_cap_extrude_f130` | T1 dim | candidate |  |
| `user_bearing_retainer_cap_bigger_collar` | T4 dim | waiting for solid.chamfer |  |
| `slope_bearing_retainer_cap_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_bearing_retainer_cap_f150` | T5 slope | candidate |  |
| `slope_bearing_retainer_cap_f70` | T5 slope | waiting for solid.chamfer |  |
| `bearing_retainer_cap_cylinder_radius_f130_compute` | T4 remove_hole | candidate |  |
| `slope_bearing_retainer_cap_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_bearing_retainer_cap_f150_rev` | T4 remove_slope | candidate |  |
| `slope_bearing_retainer_cap_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t2med_bearing_retainer_cap` | T3 dim | candidate |  |

## bellows

| Record | Edit | State | Note |
|---|---|---|---|
| `user_bellows_add_through_bore` | T4 add_hole | candidate |  |
| `user_bellows_dim1` | T1 dim | candidate |  |
| `user_bellows_dim3` | T1 dim | candidate |  |
| `user_bellows_dim3_compute` | T4 remove_feature | candidate |  |
| `t2med_bellows` | T3 dim | candidate |  |
| `t5hard_bellows_T_a` | T5 rebuild | too large (651 kB) |  |

## bevel_gear

| Record | Edit | State | Note |
|---|---|---|---|
| `bevel_gear_widen_bore` | T4 add_hole | too large (1480 kB) |  |
| `bevel_gear_widen_bore_rev` | T4 remove_hole | too large (1480 kB) |  |
| `user_bevel_gear_dim1` | T1 dim | too large (1480 kB) |  |
| `user_bevel_gear_dim2` | T1 dim | too large (1480 kB) |  |
| `user_bevel_gear_dim1_compute` | T4 add_feature | too large (1486 kB) |  |
| `t2med_bevel_gear` | T3 dim | too large (1672 kB) |  |
| `t5hard_bevel_gear_V_a` | T5 rebuild | too large (2665 kB) |  |

## bolt

| Record | Edit | State | Note |
|---|---|---|---|
| `bolt_circle_radius_f130` | T1 dim | candidate |  |
| `topup_bolt_top_slot` | T4 add_slot | candidate |  |
| `topup_bolt_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_bolt_U_a` | T5 rebuild | waiting for solid.chamfer; solid.coil, solid.thread (a helix) |  |
| `t3medplus_bolt_rot_diag45` | T2 rotate | waiting for solid.move |  |
| `t2medplus_bolt_shaftlen_3x_headfaf` | T3 dim | candidate |  |

## bucket

| Record | Edit | State | Note |
|---|---|---|---|
| `user_bucket_dim1` | T1 dim | candidate |  |
| `user_bucket_dim2` | T1 dim | candidate |  |
| `user_bucket_dim3` | T1 dim | candidate |  |
| `user_bucket_dim1_compute` | T3 dim | candidate |  |
| `t2med_bucket` | T3 dim | candidate |  |
| `t5hard_bucket_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## cable_routing_panel

| Record | Edit | State | Note |
|---|---|---|---|
| `cable_routing_panel_box_y_f130` | T1 dim | too large (215 kB) |  |
| `cable_routing_panel_rect_b_f130` | T1 dim | too large (205 kB) |  |
| `topup_rot_cable_routing_panel_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `cable_routing_panel_box_y_f130_compute` | T4 add_slot | too large (221 kB) |  |
| `t2med_cable_routing_panel` | T3 dim | too large (205 kB) |  |
| `t5hard_cable_routing_panel_T_a` | T5 rebuild | waiting for solid.chamfer; solid.move |  |

## cam

| Record | Edit | State | Note |
|---|---|---|---|
| `cam_cylinder_height_f130` | T1 dim | too large (528 kB) |  |
| `cam_cylinder_radius_f130` | T1 dim | too large (532 kB) |  |
| `topup_rot_cam_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `cam_cylinder_height_f130_compute` | T3 dim | too large (517 kB) |  |
| `t2med_cam` | T3 dim | too large (528 kB) |  |
| `t5hard_cam_V_a` | T5 rebuild | too large (553 kB) |  |

## capsule

| Record | Edit | State | Note |
|---|---|---|---|
| `capsule_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_capsule_axial_hole` | T4 add_hole | candidate |  |
| `topup_capsule_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_capsule_axial_hole_rev_compute` | T4 remove_feature | candidate |  |
| `t3med_capsule` | T2 rotate | waiting for solid.move |  |
| `t2med_capsule` | T3 dim | candidate |  |
| `t5hard_capsule_U_a` | T5 rebuild | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |

## chair

| Record | Edit | State | Note |
|---|---|---|---|
| `chair_box_x_f130` | T1 dim | candidate |  |
| `chair_box_y_f130` | T1 dim | candidate |  |
| `chair_box_z_f130` | T1 dim | candidate |  |
| `chair_box_x_f130_compute` | T4 add_slot | candidate |  |
| `t2med_chair` | T3 dim | candidate |  |
| `t5hard_chair_T_a` | T5 rebuild | waiting for solid.chamfer |  |

## circlip

| Record | Edit | State | Note |
|---|---|---|---|
| `circlip_extrude_f150` | T1 dim | candidate |  |
| `user_circlip_dim1` | T1 dim | candidate |  |
| `user_circlip_dim2` | T1 dim | candidate |  |
| `slope_circlip_f150` | T5 slope | candidate |  |
| `slope_circlip_dim1` | T5 slope | waiting for solid.chamfer |  |
| `slope_circlip_dim2` | T5 slope | waiting for solid.chamfer |  |
| `user_circlip_dim2_compute` | T3 dim | candidate |  |
| `slope_circlip_f150_rev` | T5 remove_slope | candidate |  |
| `slope_circlip_dim1_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_circlip_dim2_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t2med_circlip` | T3 dim | candidate |  |

## clevis

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_clevis_axial_hole` | T4 add_hole | candidate |  |
| `topup_clevis_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_rot_clevis_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_clevis_rotate_X90_compute` | T4 remove_feature | candidate |  |
| `t2med_clevis` | T3 dim | candidate |  |
| `t5hard_clevis_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## clevis_pin

| Record | Edit | State | Note |
|---|---|---|---|
| `user_clevis_pin_much_longer` | T1 dim | candidate |  |
| `user_clevis_pin_shorter` | T1 dim | candidate |  |
| `user_clevis_pin_thicker` | T1 dim | candidate |  |
| `user_clevis_pin_thinner` | T1 dim | candidate |  |
| `user_clevis_pin_much_longer_compute` | T4 add_feature | waiting for solid.chamfer |  |
| `t3med_clevis_pin` | T2 rotate | waiting for solid.move |  |
| `t2med_clevis_pin` | T3 dim | candidate |  |
| `t5hard_clevis_pin_T_a` | T5 rebuild | waiting for solid.chamfer |  |

## coil_spring

| Record | Edit | State | Note |
|---|---|---|---|
| `coil_spring_circle_radius_f130` | T1 dim | too large (2572 kB) |  |
| `topup_rot_coil_spring_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `user_coil_spring_thicker_wire` | T1 dim | too large (2576 kB) |  |
| `user_coil_spring_thicker_wire_compute` | T4 remove_feature | too large (2405 kB) |  |
| `t2med_coil_spring` | T3 dim | too large (6281 kB) |  |
| `t3med_coil_spring` | T2 mirror | waiting for solid.mirror |  |
| `t5hard_coil_spring_U_a` | T5 rebuild | too large (2796 kB) |  |

## connecting_rod

| Record | Edit | State | Note |
|---|---|---|---|
| `connecting_rod_cylinder_radius_f130` | T1 dim | candidate |  |
| `connecting_rod_big_end_widen` | T4 add_hole | candidate |  |
| `connecting_rod_big_end_widen_rev` | T4 remove_hole | candidate |  |
| `connecting_rod_big_end_widen_compute` | T4 add_feature | waiting for solid.chamfer |  |
| `t2med_connecting_rod` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `t5hard_connecting_rod_V_a` | T5 rebuild | candidate |  |

## connector_faceplate

| Record | Edit | State | Note |
|---|---|---|---|
| `connector_faceplate_box_x_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_dim_connector_faceplate` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_connector_faceplate_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `connector_faceplate_box_x_f130_compute` | T4 remove_slot | waiting for solid.chamfer |  |
| `t2med_connector_faceplate` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_connector_faceplate_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## cotter_pin

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_dim_cotter_pin` | T1 dim | candidate |  |
| `topup_rot_cotter_pin_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rm_cotter_pin_remove_second_leg` | T4 remove_feature | dropped | Dropped: the kernel's booleans of its two shapes do not return within 10 s. |
| `topup_rm_cotter_pin_remove_second_leg_rev` | T4 add_feature | dropped | Dropped: the kernel's booleans of its two shapes do not return within 10 s. |
| `t5hard_cotter_pin_U_a` | T5 rebuild | candidate |  |
| `t3medplus_cotter_pin_rot_diag45` | T2 rotate | waiting for solid.move |  |

## cruciform

| Record | Edit | State | Note |
|---|---|---|---|
| `cruciform_extrude_f130` | T1 dim | candidate |  |
| `cruciform_extrude_f150` | T1 dim | candidate |  |
| `cruciform_extrude_f70` | T1 dim | candidate |  |
| `slope_cruciform_f130` | T5 slope | candidate |  |
| `slope_cruciform_f150` | T5 slope | candidate |  |
| `slope_cruciform_f70` | T5 slope | candidate |  |
| `cruciform_extrude_f130_compute` | T3 dim | candidate |  |
| `slope_cruciform_f130_rev` | T5 remove_slope | candidate |  |
| `slope_cruciform_f150_rev` | T5 remove_slope | candidate |  |
| `slope_cruciform_f70_rev` | T5 remove_slope | candidate |  |
| `t3med_cruciform` | T2 rotate | waiting for solid.move |  |
| `t2med_cruciform` | T3 dim | candidate |  |

## dog_bone

| Record | Edit | State | Note |
|---|---|---|---|
| `dog_bone_extrude_f130` | T1 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `dog_bone_extrude_f150` | T1 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `dog_bone_extrude_f70` | T1 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `slope_dog_bone_f130` | T5 slope | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `slope_dog_bone_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_dog_bone_f70` | T5 slope | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `dog_bone_extrude_f130_compute` | T4 remove_feature | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `slope_dog_bone_f130_rev` | T4 remove_slope | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `slope_dog_bone_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_dog_bone_f70_rev` | T5 remove_slope | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `t2med_dog_bone` | T3 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |

## dome_cap

| Record | Edit | State | Note |
|---|---|---|---|
| `user_dome_cap_bigger_radius` | T1 dim | candidate |  |
| `user_dome_cap_smaller` | T1 dim | candidate |  |
| `user_dome_cap_bore` | T4 add_hole | candidate |  |
| `t2med_dome_cap` | T3 dim | candidate |  |
| `t5hard_dome_cap_V_a` | T5 rebuild | candidate |  |
| `t3medplus_dome_cap_rot_diag90` | T2 rotate | waiting for solid.move |  |

## double_simplex_sprocket

| Record | Edit | State | Note |
|---|---|---|---|
| `double_simplex_sprocket_circle_radius_f130` | T1 dim | waiting for solid.chamfer |  |
| `double_simplex_sprocket_extrude_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_double_simplex_sprocket_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `slope_double_simplex_sprocket_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_double_simplex_sprocket_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_double_simplex_sprocket_f70` | T5 slope | waiting for solid.chamfer |  |
| `double_simplex_sprocket_circle_radius_f130_compute` | T3 dim | waiting for solid.chamfer |  |
| `slope_double_simplex_sprocket_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_double_simplex_sprocket_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_double_simplex_sprocket_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t3med_double_simplex_sprocket` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `t2med_double_simplex_sprocket` | T3 dim | waiting for solid.chamfer |  |

## dovetail_slide

| Record | Edit | State | Note |
|---|---|---|---|
| `dovetail_slide_extrude_f130` | T1 dim | candidate |  |
| `dovetail_slide_extrude_f70` | T1 dim | candidate |  |
| `topup_rot_dovetail_slide_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `slope_dovetail_slide_f130` | T5 slope | candidate |  |
| `slope_dovetail_slide_f70` | T5 slope | candidate |  |
| `slope_dovetail_slide_f150` | T5 slope | candidate |  |
| `dovetail_slide_extrude_f130_compute` | T4 remove_feature | candidate |  |
| `slope_dovetail_slide_f130_rev` | T1 remove_slope | candidate |  |
| `slope_dovetail_slide_f70_rev` | T4 remove_slope | candidate |  |
| `slope_dovetail_slide_f150_rev` | T5 remove_slope | candidate |  |
| `t3med_dovetail_slide` | T2 rotate | waiting for solid.move |  |
| `t2med_dovetail_slide` | T3 dim | kept (core) |  |

## dowel_pin

| Record | Edit | State | Note |
|---|---|---|---|
| `dowel_pin_cylinder_radius_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_dowel_pin_hex_socket` | T4 add_feature | waiting for solid.chamfer |  |
| `topup_dowel_pin_hex_socket_rev` | T4 remove_feature | waiting for solid.chamfer |  |
| `t5hard_dowel_pin_W_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_dowel_pin_rot_diag60` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `t2medplus_dowel_pin_len_12x_radius` | T4 dim | waiting for solid.chamfer |  |

## duct_elbow

| Record | Edit | State | Note |
|---|---|---|---|
| `duct_elbow_rect_a_f90` | T4 add_hole | candidate |  |
| `duct_elbow_rect_a_f130` | T5 dim | candidate |  |
| `duct_elbow_rect_b_f130` | T1 dim | candidate |  |
| `t3med_duct_elbow` | T2 rotate | waiting for solid.move |  |
| `t2med_duct_elbow` | T3 dim | candidate |  |
| `t5hard_duct_elbow_T_a` | T5 rebuild | candidate |  |

## enclosure

| Record | Edit | State | Note |
|---|---|---|---|
| `enclosure_box_y_f130` | T1 dim | waiting for solid.shell |  |
| `enclosure_box_y_f70` | T1 dim | waiting for solid.shell |  |
| `enclosure_box_z_f130` | T1 dim | waiting for solid.shell |  |
| `enclosure_box_z_f130_compute` | T4 remove_feature | waiting for solid.shell |  |
| `t2med_enclosure` | T3 dim | waiting for solid.shell |  |
| `t5hard_enclosure_V_a` | T5 rebuild | waiting for solid.shell |  |

## eyebolt

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_eyebolt_axial_hole` | T4 add_hole | too large (347 kB) |  |
| `topup_eyebolt_axial_hole_rev` | T4 remove_hole | too large (347 kB) |  |
| `user_eyebolt_eye_ring_bigger` | T1 dim | too large (278 kB) |  |
| `user_eyebolt_longer_shank` | T1 dim | too large (283 kB) |  |
| `topup_eyebolt_axial_hole_compute` | T4 remove_feature | candidate |  |
| `t2med_eyebolt` | T3 dim | too large (294 kB) |  |
| `t5hard_eyebolt_V_a` | T5 rebuild | too large (442 kB) |  |

## fan_shroud

| Record | Edit | State | Note |
|---|---|---|---|
| `fan_shroud_circle_radius_f130` | T1 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 4). |
| `topup_dim_fan_shroud` | T1 dim | candidate |  |
| `topup_rot_fan_shroud_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_fan_shroud_rotate_X90_compute` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 4). |
| `t3med_fan_shroud` | T2 rotate | waiting for solid.move |  |
| `t2med_fan_shroud` | T3 dim | candidate |  |
| `t5hard_fan_shroud_U_a` | T5 rebuild | candidate |  |

## flat_link

| Record | Edit | State | Note |
|---|---|---|---|
| `flat_link_extrude_f130` | T1 dim | candidate |  |
| `flat_link_extrude_f150` | T1 dim | candidate |  |
| `flat_link_extrude_f70` | T1 dim | candidate |  |
| `slope_flat_link_f130` | T5 slope | candidate |  |
| `slope_flat_link_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_flat_link_f70` | T5 slope | candidate |  |
| `flat_link_extrude_f130_compute` | T3 dim | candidate |  |
| `slope_flat_link_f130_rev` | T4 remove_slope | candidate |  |
| `slope_flat_link_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_flat_link_f70_rev` | T5 remove_slope | candidate |  |
| `t2med_flat_link` | T3 dim | candidate |  |

## grease_nipple

| Record | Edit | State | Note |
|---|---|---|---|
| `grease_nipple_circle_radius_f130` | T1 dim | kept (core) |  |
| `grease_nipple_circle_radius_f70` | T1 dim | candidate |  |
| `user_grease_nipple_bigger_hex` | T1 dim | candidate |  |
| `user_grease_nipple_longer` | T3 dim | candidate |  |
| `t2med_grease_nipple` | T3 dim | candidate |  |
| `t5hard_grease_nipple_U_a` | T5 rebuild | candidate |  |

## gridfinity_bin

| Record | Edit | State | Note |
|---|---|---|---|
| `gridfinity_bin_box_x_f130` | T1 dim | waiting for solid.chamfer |  |
| `gridfinity_bin_box_y_f130` | T1 dim | waiting for solid.chamfer |  |
| `gridfinity_bin_box_z_f130` | T1 dim | waiting for solid.chamfer |  |
| `gridfinity_bin_box_z_f130_compute` | T4 remove_feature | waiting for solid.chamfer |  |
| `t3med_gridfinity_bin` | T2 array | waiting for solid.chamfer; solid.move |  |
| `t2med_gridfinity_bin` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_gridfinity_bin_T_a` | T5 rebuild | waiting for solid.chamfer; solid.move |  |

## grommet

| Record | Edit | State | Note |
|---|---|---|---|
| `user_grommet_dim1` | T4 dim | candidate |  |
| `user_grommet_dim2` | T1 dim | candidate |  |
| `topup_grommet_hex_socket` | T4 add_feature | candidate |  |
| `topup_grommet_hex_socket_rev` | T4 remove_feature | candidate |  |
| `t5hard_grommet_V_a` | T5 rebuild | candidate |  |
| `t3medplus_grommet_rot_tilt30` | T2 rotate | waiting for solid.move |  |

## gusseted_bracket

| Record | Edit | State | Note |
|---|---|---|---|
| `gusseted_bracket_extrude_f130` | T1 dim | candidate |  |
| `gusseted_bracket_extrude_f150` | T1 dim | candidate |  |
| `gusseted_bracket_extrude_f70` | T1 dim | candidate |  |
| `slope_gusseted_bracket_f130` | T5 slope | candidate |  |
| `slope_gusseted_bracket_f150` | T5 slope | candidate |  |
| `slope_gusseted_bracket_f70` | T5 slope | waiting for solid.chamfer |  |
| `gusseted_bracket_extrude_f70_compute` | T4 remove_feature | candidate |  |
| `slope_gusseted_bracket_f130_rev` | T1 remove_slope | candidate |  |
| `slope_gusseted_bracket_f150_rev` | T5 remove_slope | candidate |  |
| `slope_gusseted_bracket_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t2med_gusseted_bracket` | T3 dim | candidate |  |

## handwheel

| Record | Edit | State | Note |
|---|---|---|---|
| `handwheel_bore_widen` | T4 add_hole | waiting for solid.chamfer |  |
| `handwheel_bore_widen_rev` | T4 remove_hole | waiting for solid.chamfer |  |
| `user_handwheel_rim_bigger` | T1 dim | waiting for solid.chamfer |  |
| `user_handwheel_rim_bigger_compute` | T4 remove_feature | waiting for solid.chamfer |  |
| `t2med_handwheel` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_handwheel_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## heat_sink

| Record | Edit | State | Note |
|---|---|---|---|
| `heat_sink_box_x_f130` | T1 dim | too large (232 kB) |  |
| `heat_sink_box_y_f130` | T1 dim | too large (232 kB) |  |
| `topup_rot_heat_sink_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_heat_sink_rotate_X90_compute` | T4 remove_feature | candidate |  |
| `t2med_heat_sink` | T3 dim | too large (232 kB) |  |
| `t5hard_heat_sink_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## helical_gear

| Record | Edit | State | Note |
|---|---|---|---|
| `helical_gear_bore_widen` | T4 add_hole | too large (2906 kB) |  |
| `helical_gear_bore_widen_rev` | T4 remove_hole | too large (2906 kB) |  |
| `topup_helical_gear_axial_hole` | T4 add_hole | too large (2906 kB) |  |
| `topup_helical_gear_axial_hole_rev` | T4 remove_hole | too large (2906 kB) |  |
| `t3med_helical_gear` | T2 rotate | waiting for solid.move |  |
| `t2med_helical_gear` | T3 dim | too large (2906 kB) |  |
| `t5hard_helical_gear_V_a` | T5 rebuild | too large (3816 kB) |  |

## hex_key_organizer

| Record | Edit | State | Note |
|---|---|---|---|
| `hex_key_organizer_box_x_f130` | T1 dim | candidate |  |
| `hex_key_organizer_box_y_f130` | T1 dim | candidate |  |
| `topup_rot_hex_key_organizer_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `hex_key_organizer_box_y_f130_compute` | T3 dim | candidate |  |
| `t2med_hex_key_organizer` | T3 dim | candidate |  |
| `t5hard_hex_key_organizer_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## hex_nut

| Record | Edit | State | Note |
|---|---|---|---|
| `hex_nut_circle_radius_f130` | T1 dim | waiting for solid.chamfer |  |
| `hex_nut_extrude_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_hex_nut_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `slope_hex_nut_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_hex_nut_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_hex_nut_f70` | T5 slope | waiting for solid.chamfer |  |
| `hex_nut_circle_radius_f130_compute` | T4 remove_feature | waiting for solid.chamfer |  |
| `slope_hex_nut_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_hex_nut_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_hex_nut_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t3med_hex_nut` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `t2med_hex_nut` | T3 dim | waiting for solid.chamfer |  |

## hex_standoff

| Record | Edit | State | Note |
|---|---|---|---|
| `hex_standoff_extrude_f130` | T1 dim | candidate |  |
| `hex_standoff_extrude_f50` | T1 dim | candidate |  |
| `hex_standoff_extrude_f70` | T1 dim | candidate |  |
| `slope_hex_standoff_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_hex_standoff_f50` | T5 slope | waiting for solid.chamfer |  |
| `slope_hex_standoff_f70` | T5 slope | waiting for solid.move |  |
| `hex_standoff_extrude_f50_compute` | T4 remove_feature | candidate |  |
| `slope_hex_standoff_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_hex_standoff_f50_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_hex_standoff_f70_rev` | T4 remove_slope | waiting for solid.move |  |
| `t3med_hex_standoff` | T2 rotate | waiting for solid.move |  |
| `t2med_hex_standoff` | T3 dim | candidate |  |

## hinge

| Record | Edit | State | Note |
|---|---|---|---|
| `hinge_cylinder_radius_f130` | T1 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 1). |
| `topup_hinge_axial_hole` | T4 add_hole | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `topup_hinge_axial_hole_rev` | T4 remove_hole | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `topup_hinge_axial_hole_rev_compute` | T5 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 3). |
| `t2med_hinge` | T3 dim | dropped | Dropped: not one solid (orig.step holds 3, gt.step 1). |
| `t5hard_hinge_U_a` | T5 rebuild | too large (204 kB) |  |

## hollow_tube

| Record | Edit | State | Note |
|---|---|---|---|
| `hollow_tube_box_y_f130` | T1 dim | candidate |  |
| `hollow_tube_box_z_f130` | T1 dim | candidate |  |
| `hollow_tube_rect_a_f130` | T1 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `hollow_tube_box_z_f130_compute` | T4 remove_feature | candidate |  |
| `t2med_hollow_tube` | T3 dim | candidate |  |
| `t5hard_hollow_tube_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## i_beam

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_i_beam_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `topup_rot_i_beam_rotate_Y90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `user_i_beam_dim1` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_i_beam_rotate_X90_compute` | T4 remove_feature | waiting for solid.chamfer |  |
| `t3med_i_beam` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `t2med_i_beam` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_i_beam_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## impeller

| Record | Edit | State | Note |
|---|---|---|---|
| `impeller_circle_radius_f130` | T1 dim | too large (392 kB) |  |
| `impeller_bore_widen` | T4 add_hole | too large (390 kB) |  |
| `impeller_bore_widen_rev` | T4 remove_hole | too large (390 kB) |  |
| `impeller_circle_radius_f130_compute` | T4 remove_feature | too large (223 kB) |  |
| `t2med_impeller` | T3 dim | too large (392 kB) |  |
| `t5hard_impeller_T_a` | T5 rebuild | too large (517 kB) |  |

## j_hook

| Record | Edit | State | Note |
|---|---|---|---|
| `j_hook_circle_radius_f130` | T1 dim | candidate |  |
| `topup_rot_j_hook_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_j_hook_rotate_Y90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_j_hook_rotate_Y90_compute` | T4 remove_feature | candidate |  |
| `t2med_j_hook` | T3 dim | candidate |  |
| `t5hard_j_hook_V_a` | T5 rebuild | too large (239 kB) |  |

## keyhole_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `keyhole_plate_cylinder_radius_f130` | T1 dim | candidate |  |
| `keyhole_plate_extrude_f130` | T1 dim | candidate |  |
| `keyhole_plate_rect_a_f130` | T1 dim | candidate |  |
| `slope_keyhole_plate_f130` | T5 slope | candidate |  |
| `slope_keyhole_plate_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_keyhole_plate_f70` | T5 slope | candidate |  |
| `keyhole_plate_extrude_f130_compute` | T3 dim | candidate |  |
| `slope_keyhole_plate_f130_rev` | T5 remove_slope | candidate |  |
| `slope_keyhole_plate_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_keyhole_plate_f70_rev` | T5 remove_slope | candidate |  |
| `t3med_keyhole_plate` | T2 rotate | waiting for solid.move |  |
| `t2med_keyhole_plate` | T3 dim | candidate |  |

## knob

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_knob_hex_socket` | T4 add_feature | kept (core) | CadQuery's tapered extrude is `distance * cos(taper)` high: it measures the distance along the slanted wall. |
| `topup_knob_hex_socket_rev` | T4 remove_feature | candidate |  |
| `topup_knob_top_slot` | T4 add_slot | candidate |  |
| `topup_knob_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_knob_T_a` | T5 rebuild | too large (833 kB) |  |
| `t3medplus_knob_rot_diag60` | T2 rotate | waiting for solid.move |  |

## l_bracket

| Record | Edit | State | Note |
|---|---|---|---|
| `l_bracket_box_x_f130` | T1 dim | candidate |  |
| `l_bracket_box_y_f130` | T1 dim | candidate |  |
| `l_bracket_rect_a_f70` | T1 dim | candidate |  |
| `l_bracket_box_y_f130_compute` | T4 remove_feature | candidate |  |
| `t3med_l_bracket` | T2 rotate | waiting for solid.move |  |
| `t2med_l_bracket` | T3 dim | candidate |  |
| `t5hard_l_bracket_U_a` | T5 rebuild | candidate |  |

## lathe_turned_part

| Record | Edit | State | Note |
|---|---|---|---|
| `user_lathe_turned_part_dim1` | T1 dim | candidate |  |
| `user_lathe_turned_part_dim2` | T1 dim | candidate |  |
| `user_lathe_turned_part_dim3` | T5 dim | candidate |  |
| `user_lathe_turned_part_dim2_compute` | T4 remove_feature | candidate |  |
| `t3med_lathe_turned_part` | T2 rotate | waiting for solid.move |  |
| `t2med_lathe_turned_part` | T3 dim | candidate |  |
| `t5hard_lathe_turned_part_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## lobed_knob

| Record | Edit | State | Note |
|---|---|---|---|
| `lobed_knob_circle_radius_f130` | T1 dim | candidate |  |
| `lobed_knob_bore_add` | T4 add_hole | candidate |  |
| `lobed_knob_bore_add_rev` | T4 remove_hole | candidate |  |
| `lobed_knob_circle_radius_f130_compute` | T4 remove_feature | candidate |  |
| `t2med_lobed_knob` | T3 dim | candidate |  |
| `t5hard_lobed_knob_U_a` | T5 rebuild | candidate |  |

## locator_block

| Record | Edit | State | Note |
|---|---|---|---|
| `locator_block_box_x_f130` | T1 dim | candidate |  |
| `locator_block_box_y_f130` | T1 dim | candidate |  |
| `topup_rot_locator_block_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `locator_block_box_x_f130_compute` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `t3med_locator_block` | T2 rotate | waiting for solid.move |  |
| `t2med_locator_block` | T3 dim | candidate |  |
| `t5hard_locator_block_T_a` | T5 rebuild | too large (320 kB) |  |

## manifold_block

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_manifold_block_axial_hole` | T4 add_hole | candidate |  |
| `topup_manifold_block_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_rot_manifold_block_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_manifold_block_axial_hole_rev_compute` | T4 dim | candidate |  |
| `t2med_manifold_block` | T3 dim | candidate |  |
| `t5hard_manifold_block_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## mesh_panel

| Record | Edit | State | Note |
|---|---|---|---|
| `mesh_panel_box_x_f130` | T1 dim | candidate |  |
| `mesh_panel_circle_radius_f130` | T1 dim | candidate |  |
| `topup_rot_mesh_panel_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `mesh_panel_box_x_f130_compute` | T4 remove_hole | candidate |  |
| `t3med_mesh_panel` | T2 array | waiting for solid.move |  |
| `t2med_mesh_panel` | T3 dim | candidate |  |
| `t5hard_mesh_panel_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## motor_end_cap

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_motor_end_cap_axial_hole` | T4 add_hole | waiting for solid.chamfer |  |
| `topup_motor_end_cap_axial_hole_rev` | T4 remove_hole | waiting for solid.chamfer |  |
| `motor_end_cap_bore_widen` | T4 add_hole | waiting for solid.chamfer |  |
| `motor_end_cap_bore_widen_rev` | T4 remove_hole | waiting for solid.chamfer |  |
| `t5hard_motor_end_cap_V_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_motor_end_cap_array_x2` | T1 array | waiting for solid.chamfer; solid.move |  |

## mounting_angle

| Record | Edit | State | Note |
|---|---|---|---|
| `mounting_angle_box_x_f130` | T1 dim | too large (212 kB) |  |
| `mounting_angle_box_y_f130` | T1 dim | too large (212 kB) |  |
| `mounting_angle_rect_a_f70` | T1 dim | candidate |  |
| `mounting_angle_box_x_f130_compute` | T4 remove_feature | dropped | Dropped: BenchCAD's gt.step contradicts the instruction: it moves the six holes it says are kept by 1.5 mm in X and Y. |
| `t2med_mounting_angle` | T3 dim | candidate |  |
| `t5hard_mounting_angle_U_a` | T5 rebuild | candidate |  |

## mounting_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_mounting_plate_axial_hole` | T4 add_hole | candidate |  |
| `topup_mounting_plate_axial_hole_rev` | T4 remove_hole | kept (core) |  |
| `topup_rot_mounting_plate_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_mounting_plate_axial_hole_rev_compute` | T4 remove_hole | candidate |  |
| `t3med_mounting_plate` | T2 rotate | waiting for solid.move |  |
| `t2med_mounting_plate` | T3 dim | candidate |  |
| `t5hard_mounting_plate_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## nozzle

| Record | Edit | State | Note |
|---|---|---|---|
| `user_nozzle_dim2` | T1 dim | candidate |  |
| `user_nozzle_dim3` | T1 dim | candidate |  |
| `user_nozzle_dim4` | T1 dim | candidate |  |
| `user_nozzle_dim2_compute` | T1 dim | candidate |  |
| `t2med_nozzle` | T3 dim | kept (core) |  |
| `t5hard_nozzle_T_a` | T5 rebuild | candidate |  |

## pan_head_screw

| Record | Edit | State | Note |
|---|---|---|---|
| `pan_head_screw_circle_radius_f90` | T4 dim | candidate |  |
| `pan_head_screw_circle_radius_f130` | T1 dim | candidate |  |
| `pan_head_screw_extrude_f130` | T1 dim | candidate |  |
| `t3med_pan_head_screw` | T2 rotate | waiting for solid.move |  |
| `t2med_pan_head_screw` | T3 dim | candidate |  |
| `t5hard_pan_head_screw_U_a` | T5 rebuild | waiting for solid.coil, solid.thread (a helix) |  |

## parallel_key

| Record | Edit | State | Note |
|---|---|---|---|
| `parallel_key_box_x_f130` | T5 dim | waiting for solid.chamfer |  |
| `parallel_key_box_y_f130` | T1 dim | waiting for solid.chamfer |  |
| `parallel_key_box_z_f130` | T1 dim | waiting for solid.chamfer |  |
| `parallel_key_box_y_f130_compute` | T4 remove_slot | waiting for solid.chamfer |  |
| `t3med_parallel_key` | T2 mirror | waiting for solid.chamfer; solid.move; solid.mirror |  |
| `t2med_parallel_key` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_parallel_key_T_a` | T5 rebuild | waiting for solid.chamfer |  |

## pcb_standoff_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_pcb_standoff_plate_axial_hole` | T4 add_hole | candidate |  |
| `topup_pcb_standoff_plate_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_rot_pcb_standoff_plate_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_pcb_standoff_plate_axial_hole_rev_compute` | T4 remove_feature | kept (core) | Retracting the posts orphans the bores' sketch on their top; the edit answers with a rebind to the plate. |
| `t2med_pcb_standoff_plate` | T3 dim | candidate |  |
| `t5hard_pcb_standoff_plate_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## phone_stand

| Record | Edit | State | Note |
|---|---|---|---|
| `phone_stand_box_x_f130` | T3 dim | candidate |  |
| `phone_stand_box_y_f90` | T4 dim | waiting for solid.move |  |
| `phone_stand_box_y_f130` | T1 dim | candidate |  |
| `phone_stand_box_y_f130_compute` | T4 remove_feature | candidate |  |
| `phone_stand_box_y_f90_rev` | T4 dim | waiting for solid.move |  |
| `t3med_phone_stand` | T2 rotate | waiting for solid.move |  |
| `t2med_phone_stand` | T3 dim | candidate |  |
| `t5hard_phone_stand_V_a` | T5 rebuild | too large (287 kB) |  |

## pillow_block

| Record | Edit | State | Note |
|---|---|---|---|
| `pillow_block_cylinder_height_f130` | T1 dim | candidate |  |
| `pillow_block_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_rot_pillow_block_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `pillow_block_cylinder_height_f130_compute` | T4 remove_hole | candidate |  |
| `t2med_pillow_block` | T3 dim | candidate |  |
| `t5hard_pillow_block_U_a` | T5 rebuild | candidate |  |

## pipe_elbow

| Record | Edit | State | Note |
|---|---|---|---|
| `pipe_elbow_circle_radius_f130` | T1 dim | candidate |  |
| `topup_dim_pipe_elbow` | T1 dim | candidate |  |
| `topup_rot_pipe_elbow_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_pipe_elbow_rotate_X90_compute` | T4 remove_feature | candidate |  |
| `t2med_pipe_elbow` | T3 dim | kept (optional) | CadQuery's `isFrenet=True` on this planar path is NuoCAD's perpendicular sweep. The IoU is by sample points: OCCT's booleans fail on two coinciding elbows. |
| `t5hard_pipe_elbow_U_a` | T5 rebuild | too large (305 kB) |  |

## pipe_flange

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_pipe_flange_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `pipe_flange_bore_widen` | T4 add_hole | candidate |  |
| `pipe_flange_bore_widen_rev` | T4 remove_hole | candidate |  |
| `t5hard_pipe_flange_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_pipe_flange_compound_z45_x30` | T2 rotate | waiting for solid.move |  |
| `t2medplus_pipe_flange_thick_one_tenth_length` | T4 dim | waiting for solid.chamfer |  |

## piston

| Record | Edit | State | Note |
|---|---|---|---|
| `user_piston_dim1` | T1 dim | candidate |  |
| `user_piston_dim2` | T1 dim | candidate |  |
| `piston_side_hole` | T4 add_hole | candidate |  |
| `piston_side_hole_rev` | T4 remove_hole | candidate |  |
| `t5hard_piston_U_a` | T5 rebuild | candidate |  |
| `t3medplus_piston_rot_diag45` | T2 rotate | waiting for solid.move |  |

## propeller

| Record | Edit | State | Note |
|---|---|---|---|
| `propeller_circle_radius_f130` | T1 dim | candidate |  |
| `propeller_bore_widen` | T4 add_hole | candidate |  |
| `propeller_bore_widen_rev` | T4 remove_hole | candidate |  |
| `propeller_bore_widen_compute` | T4 remove_feature | candidate |  |
| `t2med_propeller` | T3 dim | candidate |  |
| `t5hard_propeller_T_a` | T5 rebuild | too large (407 kB) |  |

## pull_handle

| Record | Edit | State | Note |
|---|---|---|---|
| `pull_handle_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_dim_pull_handle` | T1 dim | candidate |  |
| `topup_rot_pull_handle_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_pull_handle_rotate_X90_compute` | T4 remove_feature | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `t3med_pull_handle` | T2 rotate | waiting for solid.move |  |
| `t2med_pull_handle` | T3 dim | candidate |  |
| `t5hard_pull_handle_U_a` | T5 rebuild | candidate |  |

## pulley

| Record | Edit | State | Note |
|---|---|---|---|
| `pulley_bore_widen` | T4 add_hole | candidate |  |
| `pulley_bore_widen_rev` | T4 remove_hole | candidate |  |
| `topup_rot_pulley_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `pulley_bore_widen_compute` | T1 dim | candidate |  |
| `t3med_pulley` | T2 rotate | waiting for solid.move |  |
| `t2med_pulley` | T3 dim | candidate |  |
| `t5hard_pulley_U_a` | T5 rebuild | too large (253 kB) |  |

## ratchet_sector

| Record | Edit | State | Note |
|---|---|---|---|
| `ratchet_sector_extrude_f130` | T1 dim | candidate |  |
| `ratchet_sector_extrude_f150` | T1 dim | candidate |  |
| `ratchet_sector_extrude_f70` | T1 dim | candidate |  |
| `slope_ratchet_sector_f130` | T5 slope | candidate |  |
| `slope_ratchet_sector_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_ratchet_sector_f70` | T5 slope | waiting for solid.chamfer |  |
| `ratchet_sector_extrude_f150_compute` | T4 add_hole | candidate |  |
| `slope_ratchet_sector_f130_rev` | T1 remove_slope | candidate |  |
| `slope_ratchet_sector_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_ratchet_sector_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t2med_ratchet_sector` | T3 dim | candidate |  |

## rect_frame

| Record | Edit | State | Note |
|---|---|---|---|
| `rect_frame_extrude_f130` | T1 dim | candidate |  |
| `topup_dim_rect_frame` | T1 dim | candidate |  |
| `topup_rot_rect_frame_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `slope_rect_frame_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_rect_frame_f150` | T5 slope | candidate |  |
| `slope_rect_frame_f70` | T5 slope | candidate |  |
| `rect_frame_extrude_f130_compute` | T4 remove_feature | candidate |  |
| `slope_rect_frame_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_rect_frame_f150_rev` | T4 remove_slope | kept (core) |  |
| `slope_rect_frame_f70_rev` | T5 remove_slope | candidate |  |
| `t2med_rect_frame` | T3 dim | candidate |  |

## rib_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rib_plate_axial_hole` | T4 add_hole | candidate |  |
| `topup_rib_plate_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_rot_rib_plate_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_rib_plate_rotate_X90_compute` | T4 remove_feature | candidate |  |
| `t2med_rib_plate` | T3 dim | candidate |  |
| `t5hard_rib_plate_V_a` | T5 rebuild | too large (213 kB) |  |

## rivet

| Record | Edit | State | Note |
|---|---|---|---|
| `rivet_end_chamfer` | T1 dim | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `rivet_end_chamfer_rev` | T1 dim | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `topup_rot_rivet_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `rivet_end_chamfer_rev_compute` | T4 remove_feature | dropped | Dropped: not one solid (orig.step holds 2, gt.step 1). |
| `t3med_rivet` | T2 rotate | waiting for solid.move |  |
| `t2med_rivet` | T3 dim | dropped | Dropped: not one solid (orig.step holds 2, gt.step 2). |
| `t5hard_rivet_V_a` | T5 rebuild | candidate |  |

## round_flange

| Record | Edit | State | Note |
|---|---|---|---|
| `round_flange_cylinder_height_f130` | T1 dim | waiting for solid.chamfer |  |
| `round_flange_cylinder_radius_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_round_flange_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `topup_rot_round_flange_rotate_X90_compute` | T4 remove_feature | waiting for solid.chamfer |  |
| `t3med_round_flange` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `t2med_round_flange` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_round_flange_V_a` | T5 rebuild | candidate |  |

## shaft_collar

| Record | Edit | State | Note |
|---|---|---|---|
| `shaft_collar_cylinder_height_f130` | T1 dim | candidate |  |
| `shaft_collar_cylinder_radius_f130` | T1 dim | candidate |  |
| `shaft_collar_cylinder_radius_f70` | T1 dim | candidate |  |
| `shaft_collar_cylinder_radius_f70_compute` | T4 remove_hole | candidate |  |
| `t2med_shaft_collar` | T3 dim | candidate |  |
| `t5hard_shaft_collar_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## sheet_metal_tray

| Record | Edit | State | Note |
|---|---|---|---|
| `sheet_metal_tray_box_x_f70` | T1 dim | waiting for solid.shell |  |
| `sheet_metal_tray_box_y_f70` | T1 dim | waiting for solid.shell |  |
| `sheet_metal_tray_box_z_f130` | T1 dim | waiting for solid.shell |  |
| `sheet_metal_tray_box_y_f70_compute` | T4 remove_feature | waiting for solid.shell |  |
| `t2med_sheet_metal_tray` | T3 dim | waiting for solid.shell |  |
| `t5hard_sheet_metal_tray_V_a` | T5 rebuild | waiting for solid.chamfer; solid.shell |  |

## slotted_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_slotted_plate_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_slotted_plate_axial_hole` | T4 add_hole | candidate |  |
| `topup_slotted_plate_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_slotted_plate_axial_hole_rev_compute` | T4 remove_slot | candidate |  |
| `t3med_slotted_plate` | T2 array | waiting for solid.move |  |
| `t2med_slotted_plate` | T3 dim | candidate |  |
| `t5hard_slotted_plate_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## snap_clip

| Record | Edit | State | Note |
|---|---|---|---|
| `snap_clip_extrude_f130` | T1 dim | candidate |  |
| `snap_clip_extrude_f150` | T1 dim | candidate |  |
| `topup_rot_snap_clip_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `slope_snap_clip_f130` | T5 slope | candidate |  |
| `slope_snap_clip_f150` | T5 slope | waiting for solid.chamfer |  |
| `slope_snap_clip_f70` | T5 slope | waiting for solid.chamfer |  |
| `snap_clip_extrude_f130_compute` | T3 dim | candidate |  |
| `slope_snap_clip_f130_rev` | T1 remove_slope | candidate |  |
| `slope_snap_clip_f150_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_snap_clip_f70_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `t3med_snap_clip` | T2 rotate | waiting for solid.move |  |
| `t2med_snap_clip` | T3 dim | candidate |  |

## spacer_ring

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_dim_spacer_ring` | T1 dim | candidate |  |
| `topup_rot_spacer_ring_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rm_spacer_ring_remove_hole` | T4 remove_hole | candidate |  |
| `topup_rm_spacer_ring_remove_hole_rev` | T4 add_hole | candidate |  |
| `t5hard_spacer_ring_U_a` | T5 rebuild | candidate |  |
| `t3medplus_spacer_ring_rot_x30` | T2 rotate | waiting for solid.move |  |

## spline_hub

| Record | Edit | State | Note |
|---|---|---|---|
| `spline_hub_extrude_f130` | T1 dim | waiting for solid.chamfer |  |
| `user_spline_hub_set_thickness` | T1 dim | too large (795 kB) |  |
| `user_spline_hub_hub_radius_plus5pct` | T3 dim | too large (794 kB) |  |
| `t2med_spline_hub` | T3 dim | too large (794 kB) |  |
| `t5hard_spline_hub_U_a` | T5 rebuild | too large (3581 kB) |  |
| `t3medplus_spline_hub_compound_x60_y30` | T2 rotate | waiting for solid.move |  |

## sprocket

| Record | Edit | State | Note |
|---|---|---|---|
| `sprocket_bore_widen` | T4 add_hole | waiting for solid.chamfer |  |
| `sprocket_bore_widen_rev` | T4 remove_hole | waiting for solid.chamfer |  |
| `topup_sprocket_top_slot` | T4 add_slot | waiting for solid.chamfer |  |
| `topup_sprocket_top_slot_rev` | T4 remove_slot | waiting for solid.chamfer |  |
| `t5hard_sprocket_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_sprocket_compound_diag` | T2 rotate | waiting for solid.chamfer; solid.move |  |

## spur_gear

| Record | Edit | State | Note |
|---|---|---|---|
| `spur_gear_circle_radius_f130` | T1 dim | too large (2623 kB) |  |
| `spur_gear_bore_widen` | T4 add_hole | too large (2605 kB) |  |
| `spur_gear_bore_widen_rev` | T4 remove_hole | too large (2603 kB) |  |
| `spur_gear_bore_widen_rev_compute` | T4 remove_feature | too large (2588 kB) |  |
| `t2med_spur_gear` | T3 dim | too large (2582 kB) |  |
| `t5hard_spur_gear_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## standoff

| Record | Edit | State | Note |
|---|---|---|---|
| `standoff_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_standoff_radial_hole` | T4 add_hole | candidate |  |
| `topup_standoff_radial_hole_rev` | T4 remove_hole | candidate |  |
| `t5hard_standoff_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_standoff_rot_diag45` | T2 rotate | waiting for solid.move |  |
| `t2medplus_standoff_or_one_third_height` | T3 dim | candidate |  |

## star_blank

| Record | Edit | State | Note |
|---|---|---|---|
| `star_blank_extrude_f130` | T1 dim | candidate |  |
| `star_blank_extrude_f150` | T1 dim | candidate |  |
| `star_blank_extrude_f70` | T1 dim | candidate |  |
| `slope_star_blank_f130` | T5 slope | waiting for solid.chamfer |  |
| `slope_star_blank_f150` | T5 slope | candidate |  |
| `slope_star_blank_f70` | T5 slope | waiting for solid.move |  |
| `star_blank_extrude_f130_compute` | T4 remove_feature | candidate |  |
| `slope_star_blank_f130_rev` | T4 remove_slope | waiting for solid.chamfer |  |
| `slope_star_blank_f150_rev` | T1 remove_slope | candidate |  |
| `slope_star_blank_f70_rev` | T4 remove_slope | waiting for solid.move |  |
| `t2med_star_blank` | T3 dim | candidate |  |

## stepped_shaft

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_stepped_shaft_hex_socket` | T4 add_feature | candidate |  |
| `topup_stepped_shaft_hex_socket_rev` | T4 remove_feature | candidate |  |
| `topup_stepped_shaft_top_slot` | T4 add_slot | candidate |  |
| `topup_stepped_shaft_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_stepped_shaft_V_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_stepped_shaft_rot_diag60` | T2 rotate | waiting for solid.move |  |

## t_pipe_fitting

| Record | Edit | State | Note |
|---|---|---|---|
| `t_pipe_fitting_cylinder_radius_f90` | T5 dim | candidate |  |
| `t_pipe_fitting_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_rot_t_pipe_fitting_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `t_pipe_fitting_cylinder_radius_f130_compute` | T4 remove_feature | candidate |  |
| `t_pipe_fitting_cylinder_radius_f90_rev` | T1 rotate | candidate |  |
| `t3med_t_pipe_fitting` | T2 rotate | waiting for solid.move |  |
| `t2med_t_pipe_fitting` | T3 dim | candidate |  |
| `t5hard_t_pipe_fitting_U_a` | T5 rebuild | too large (218 kB) |  |

## t_slot_rail

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_t_slot_rail_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_t_slot_rail_axial_hole` | T4 add_hole | candidate |  |
| `topup_t_slot_rail_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_t_slot_rail_axial_hole_rev_compute` | T4 remove_slot | candidate |  |
| `t2med_t_slot_rail` | T3 dim | candidate |  |
| `t5hard_t_slot_rail_V_a` | T5 rebuild | too large (638 kB) |  |

## table

| Record | Edit | State | Note |
|---|---|---|---|
| `table_box_x_f130` | T1 dim | candidate |  |
| `table_box_y_f130` | T1 dim | candidate |  |
| `table_box_z_f130` | T1 dim | candidate |  |
| `table_box_x_f130_compute` | T4 remove_feature | candidate |  |
| `t3med_table` | T2 rotate | waiting for solid.move |  |
| `t2med_table` | T3 dim | candidate |  |
| `t5hard_table_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## taper_pin

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_taper_pin_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_taper_pin_rotate_Z90` | T2 rotate | waiting for solid.move |  |
| `user_taper_pin_dim1` | T1 dim | candidate |  |
| `user_taper_pin_dim2` | T1 dim | candidate |  |
| `user_taper_pin_dim1_compute` | T5 dim | candidate |  |
| `t3med_taper_pin` | T2 rotate | waiting for solid.move |  |
| `t2med_taper_pin` | T3 dim | candidate |  |
| `t5hard_taper_pin_T_a` | T5 rebuild | waiting for solid.chamfer |  |

## tapered_boss

| Record | Edit | State | Note |
|---|---|---|---|
| `tapered_boss_bore_widen` | T4 add_hole | candidate |  |
| `tapered_boss_bore_widen_rev` | T4 remove_hole | candidate |  |
| `topup_tapered_boss_top_slot` | T4 add_slot | candidate |  |
| `topup_tapered_boss_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_tapered_boss_V_a` | T5 rebuild | too large (212 kB) |  |
| `t2medplus_tapered_boss_topr_06x_baser` | T3 dim | kept (core) |  |

## tee_nut

| Record | Edit | State | Note |
|---|---|---|---|
| `tee_nut_cylinder_radius_f130` | T1 dim | candidate |  |
| `topup_tee_nut_top_slot` | T4 add_slot | candidate |  |
| `topup_tee_nut_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_tee_nut_T_a` | T5 rebuild | too large (232 kB) |  |
| `t3medplus_tee_nut_array_x2_close` | T1 array | waiting for solid.move |  |
| `t2medplus_tee_nut_barrel_06x_flange` | T3 dim | candidate |  |

## threaded_adapter

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_threaded_adapter_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_threaded_adapter_top_slot` | T4 add_slot | candidate |  |
| `topup_threaded_adapter_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_threaded_adapter_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_threaded_adapter_compound_z90_x45` | T2 rotate | waiting for solid.move |  |
| `t2medplus_threaded_adapter_shoulder_4x_stub` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |

## torsion_spring

| Record | Edit | State | Note |
|---|---|---|---|
| `torsion_spring_circle_radius_f130` | T1 dim | waiting for solid.coil, solid.thread (a helix) |  |
| `torsion_spring_circle_radius_f150` | T1 parameter | waiting for solid.coil, solid.thread (a helix) |  |
| `torsion_spring_circle_radius_f70` | T1 dim | waiting for solid.coil, solid.thread (a helix) |  |
| `torsion_spring_circle_radius_f130_compute` | T4 remove_feature | waiting for solid.coil, solid.thread (a helix) |  |
| `t2med_torsion_spring` | T3 dim | waiting for solid.coil, solid.thread (a helix) |  |
| `t5hard_torsion_spring_U_a` | T5 rebuild | waiting for solid.coil, solid.thread (a helix) |  |

## torus_link

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_torus_link_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_torus_link_axial_hole` | T4 add_hole | candidate |  |
| `topup_torus_link_axial_hole_rev` | T4 remove_hole | candidate |  |
| `topup_rot_torus_link_rotate_X90_compute` | T3 dim | candidate |  |
| `t2med_torus_link` | T3 dim | candidate |  |
| `t5hard_torus_link_U_a` | T5 rebuild | candidate |  |

## turnbuckle

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_turnbuckle_rotate_Y90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_turnbuckle_rotate_Z90` | T2 rotate | waiting for solid.move |  |
| `topup_rm_turnbuckle_remove_chamfer` | T4 remove_chamfer | waiting for solid.chamfer |  |
| `t2med_turnbuckle` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_turnbuckle_V_a` | T5 rebuild | candidate |  |

## twisted_bracket

| Record | Edit | State | Note |
|---|---|---|---|
| `twisted_bracket_rect_a_f130` | T1 dim | candidate |  |
| `twisted_bracket_rect_b_f130` | T1 dim | candidate |  |
| `topup_rot_twisted_bracket_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `twisted_bracket_rect_a_f130_compute` | T4 remove_feature | candidate |  |
| `t2med_twisted_bracket` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `t5hard_twisted_bracket_V_a` | T5 rebuild | candidate |  |

## twisted_drill

| Record | Edit | State | Note |
|---|---|---|---|
| `twisted_drill_circle_radius_f130` | T1 dim | waiting for solid.move; twist on solid.sweep |  |
| `user_twisted_drill_radius_minus3pct` | T3 dim | waiting for solid.move; twist on solid.sweep |  |
| `user_twisted_drill_radius_minus3pct_rev` | T3 dim | waiting for solid.move; twist on solid.sweep |  |
| `user_twisted_drill_radius_minus3pct_compute` | T1 dim | waiting for solid.move; twist on solid.sweep |  |
| `t2med_twisted_drill` | T3 dim | waiting for solid.move; twist on solid.sweep |  |
| `t5hard_twisted_drill_U_a` | T5 rebuild | waiting for solid.move; twist on solid.sweep |  |

## u_bolt

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_u_bolt_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_u_bolt_top_slot` | T4 add_slot | too large (380 kB) |  |
| `topup_u_bolt_top_slot_rev` | T4 remove_slot | too large (380 kB) |  |
| `t5hard_u_bolt_U_a` | T5 rebuild | too large (546 kB) |  |
| `t3medplus_u_bolt_rot_tilt30` | T2 rotate | waiting for solid.move |  |
| `t2medplus_u_bolt_rod_one_sixth_cd` | T3 dim | too large (261 kB) |  |

## u_channel

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_dim_u_channel` | T1 dim | candidate |  |
| `topup_rot_u_channel_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rm_u_channel_remove_channel` | T4 remove_feature | candidate |  |
| `topup_rm_u_channel_remove_channel_rev` | T4 add_feature | candidate |  |
| `t5hard_u_channel_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t2medplus_u_channel_slot_half_armh` | T4 dim | candidate |  |

## vented_panel

| Record | Edit | State | Note |
|---|---|---|---|
| `vented_panel_box_x_f130` | T1 dim | waiting for solid.chamfer |  |
| `topup_rot_vented_panel_rotate_X90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `topup_rot_vented_panel_rotate_Y90` | T2 rotate | waiting for solid.chamfer; solid.move |  |
| `topup_rot_vented_panel_rotate_X90_compute` | T4 dim | waiting for solid.chamfer |  |
| `t3med_vented_panel` | T2 array | waiting for solid.chamfer; solid.move |  |
| `t2med_vented_panel` | T3 dim | waiting for solid.chamfer |  |
| `t5hard_vented_panel_V_a` | T5 rebuild | waiting for solid.chamfer |  |

## venturi_tube

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_venturi_tube_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_rot_venturi_tube_rotate_Z90` | T2 rotate | waiting for solid.move |  |
| `user_venturi_dim1` | T1 dim | candidate |  |
| `user_venturi_dim2` | T1 dim | candidate |  |
| `user_venturi_dim2_compute` | T4 remove_feature | candidate |  |
| `t3med_venturi_tube` | T2 rotate | waiting for solid.move |  |
| `t2med_venturi_tube` | T3 dim | candidate |  |
| `t5hard_venturi_tube_U_a` | T5 rebuild | candidate |  |

## waffle_plate

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_waffle_plate_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_waffle_plate_top_slot` | T4 add_slot | candidate |  |
| `topup_waffle_plate_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_waffle_plate_V_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_waffle_plate_mirror_pair_yz` | T1 array | waiting for solid.move; solid.mirror |  |
| `t2medplus_waffle_plate_thick_one_third_length` | T3 dim | candidate |  |

## wall_anchor

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_wall_anchor_hex_socket` | T4 add_feature | candidate |  |
| `topup_wall_anchor_hex_socket_rev` | T4 remove_feature | candidate |  |
| `topup_wall_anchor_top_slot` | T4 add_slot | candidate |  |
| `topup_wall_anchor_top_slot_rev` | T4 remove_slot | candidate |  |
| `t5hard_wall_anchor_V_a` | T5 rebuild | too large (407 kB) |  |
| `t2medplus_wall_anchor_shaftL_5x_flangeH` | T3 dim | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |

## washer

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_washer_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `topup_washer_radial_hole` | T4 add_hole | dropped | Dropped: not one solid (orig.step holds 1, gt.step 2). |
| `topup_washer_radial_hole_rev` | T4 remove_hole | dropped | Dropped: not one solid (orig.step holds 2, gt.step 1). |
| `t5hard_washer_U_a` | T5 rebuild | waiting for solid.chamfer |  |
| `t3medplus_washer_rot_offset_axis` | T2 rotate | waiting for solid.move |  |
| `t2medplus_washer_thick_half_or` | T3 dim | candidate |  |

## wing_nut

| Record | Edit | State | Note |
|---|---|---|---|
| `wing_nut_circle_radius_f90` | T5 slope | too large (231 kB) |  |
| `wing_nut_circle_radius_f130` | T1 dim | too large (205 kB) |  |
| `topup_rot_wing_nut_rotate_X90` | T2 rotate | waiting for solid.move |  |
| `t2med_wing_nut` | T3 dim | too large (204 kB) |  |
| `t5hard_wing_nut_T_a` | T5 rebuild | too large (210 kB) |  |

## wire_grid

| Record | Edit | State | Note |
|---|---|---|---|
| `wire_grid_box_x_f130` | T1 dim | too large (664 kB) |  |
| `wire_grid_rect_a_f130` | T1 dim | too large (663 kB) |  |
| `wire_grid_rect_b_f130` | T1 dim | too large (663 kB) |  |
| `wire_grid_rect_b_f130_compute` | T4 remove_hole | too large (537 kB) |  |
| `t3med_wire_grid` | T2 rotate | waiting for solid.move |  |
| `t2med_wire_grid` | T3 dim | too large (665 kB) |  |
| `t5hard_wire_grid_U_a` | T5 rebuild | waiting for solid.chamfer |  |

## worm_screw

| Record | Edit | State | Note |
|---|---|---|---|
| `topup_rot_worm_screw_rotate_X90` | T2 rotate | waiting for solid.move; solid.coil, solid.thread (a helix) |  |
| `topup_worm_screw_top_slot` | T4 add_slot | waiting for solid.coil, solid.thread (a helix) |  |
| `topup_worm_screw_top_slot_rev` | T4 remove_slot | waiting for solid.coil, solid.thread (a helix) |  |
| `t5hard_worm_screw_U_a` | T5 rebuild | waiting for solid.chamfer; solid.coil, solid.thread (a helix) |  |
| `t3medplus_worm_screw_compound_y90_z45` | T2 rotate | waiting for solid.move; solid.coil, solid.thread (a helix) |  |

## z_bracket

| Record | Edit | State | Note |
|---|---|---|---|
| `z_bracket_box_x_f130` | T1 dim | candidate |  |
| `z_bracket_box_y_f130` | T1 dim | candidate |  |
| `z_bracket_box_z_f130` | T1 dim | candidate |  |
| `z_bracket_box_y_f130_compute` | T4 remove_feature | candidate |  |
| `t2med_z_bracket` | T3 dim | candidate |  |
| `t5hard_z_bracket_V_a` | T5 rebuild | waiting for solid.chamfer |  |
