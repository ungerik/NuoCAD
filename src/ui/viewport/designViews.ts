// The standard views and Home of the open design: as it says it faces (view.frame), or as the world's axes say.

import { standardIn } from "../../view/viewFrame";
import { useStore } from "../store";
import { HOME, type OrbitCamera } from "./camera";

const frame = () => useStore.getState().snapshot?.state.viewFrame;

/** The camera turned to standard view `i` (0 Front … 6 Isometric) of the open design. */
export const designView = (c: OrbitCamera, i: number): OrbitCamera => standardIn(c, i, frame());

/** The camera turned to the open design's Home. */
export const designHome = (c: OrbitCamera): OrbitCamera => (frame() ? designView(c, 6) : { ...c, ...HOME });
