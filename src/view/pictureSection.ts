// The Section Analysis of one picture (`section` of `screenshot`; upstream's `solidcraft snapshot --section`): the picture
// is cut, and the section on show, which the user sees too, stays as it is. A pick in that picture meets what it shows.

import { IDENTITY_MAT } from "../geom/placement.js";
import { PICTURE_SECTION_WORDS, ViewRefused } from "../mcp/view.js";
import { clip } from "../ops/errors.js";
import { changeSection, NO_SECTION, savedSectionError, showSaved, type SectionParams, type SectionRefusal, type SectionState } from "../ops/section.js";
import { givenPlane, planeInView, type SectionPlanes } from "../ops/sectionCalls.js";
import { pictureSectionSchema, type PictureSection } from "../ops/section-params.js";
import type { ViewScene } from "./scene.js";
import { sceneSection } from "./section.js";

/** The section `asked` cuts the picture of `s` with. Refused as inspect.section refuses it; with `lenient` a section that
 *  can no longer be made (a pick in a picture of a design that changed since) is the one on show. */
export function pictureSection(s: ViewScene, asked: PictureSection, lenient = false): SectionState | null {
  const state = s.snapshot!.state;
  if (asked === false) return null;
  const no = (r: SectionRefusal): SectionState | null => {
    if (lenient) return sceneSection(s);
    throw new ViewRefused("BadParams", `section${r.pointer}: ${r.why}`, "fix `section` and call again (inspect.section.list names the saved sections)");
  };
  if (pictureSectionSchema.check(asked, "")) return no({ pointer: "", why: `it must be ${PICTURE_SECTION_WORDS}` });
  if (typeof asked === "string") {
    const saved = state.savedSections?.find((x) => x.name === asked);
    if (!saved) return no({ pointer: "", why: `no saved section \`${clip(asked)}\`` });
    const wrong = savedSectionError(saved), shown = wrong ? null : showSaved(NO_SECTION, saved, false);
    if (!shown || "refused" in shown) return no({ pointer: "", why: wrong ?? (shown as { refused: SectionRefusal }).refused.why });
    return shown;
  }
  const planes: SectionPlanes = {
    // A snapshot has its planes where the view draws them.
    find: (key) => {
      const found = planeInView(s.snapshot!, key);
      return found === null || found === "unbuilt" || !("plane" in found) ? found : { frame: found.plane.frame, world: IDENTITY_MAT };
    },
  };
  const list = (Array.isArray(asked) ? asked : [asked]) as readonly SectionParams[];
  let section: SectionState = NO_SECTION;
  for (const [i, one] of list.entries()) {
    const r = changeSection(section, { ...one, add: true }, () => givenPlane(one.plane, planes));
    if ("refused" in r) return no({ pointer: Array.isArray(asked) ? `/${i}${r.refused.pointer}` : r.refused.pointer, why: r.refused.why });
    section = r.state;
  }
  return section;
}
