// One picture by the software renderer: an agent's picture without an app (headless.ts), and in the app each one that is
// drawn another way than its viewport draws (`drawnApart` in src/mcp/view.ts), so that both look the same.

import type { RenderAnswer, RenderRequest } from "../mcp/view.js";
import { encodePng } from "../project/png.js";
import { labelAnswer } from "./answers.js";
import { viewCamera } from "./cameras.js";
import { writeLabel, type Box } from "./font.js";
import type { OrbitCamera } from "./orbit.js";
import { screenFor } from "./project.js";
import { renderScene, renderTransparent } from "./render.js";
import type { ViewScene } from "./scene.js";

/** `s`, as `pictureScene` derived it and with no section cut yet, seen by `c`. */
export function softwarePicture(s: ViewScene, c: OrbitCamera, r: RenderRequest, warnings: readonly string[] = []): RenderAnswer {
  const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
  const guides = { grid: r.grid, axes: r.axes };
  const { img, pixels } = r.transparent ? { img: renderTransparent(s, c, r.width, r.height, guides), pixels: null } : renderScene(s, c, r.width, r.height, ids, guides);
  const taken: Box[] = [];
  const { labelled, unlabelled, more, hidden } = labelAnswer(r.labels, s, pixels, screenFor(c, r.width, r.height), (tag, at) => writeLabel(img, tag, at, taken));
  const legend = (r.shown?.paint ?? []).flatMap((e) => (e.means ? [{ color: e.color, means: e.means }] : []));
  return { png: encodePng(img.data, r.width, r.height), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "software", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(legend.length ? { legend } : {}), ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
}
