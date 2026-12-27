// The section the viewport cuts the bodies by: the one the Section Analysis dialog would leave, while it is open, else the
// one the design is seen with (its section on show, or the open sketch's Slice). Everything of the app that draws or picks a body's mesh takes the cut one from here.

import { sectionOn, type SectionState } from "../../ops/section";
import { designSection, sectionedScene } from "../../view/section";
import type { ViewScene } from "../../view/scene";
import type { AppState } from "../store";
import { isSectionDialog, sectionPreview, type SectionDialogState } from "./dialog";

type Shows = Pick<AppState, "snapshot" | "dialog">;

/** What the open dialog would leave, worked out once for each state of it. */
let last: { readonly d: SectionDialogState; readonly on: SectionState | undefined; readonly preview: ReturnType<typeof sectionPreview> } | null = null;
export function dialogPreview(s: Shows): ReturnType<typeof sectionPreview> | null {
  const d = s.dialog, on = s.snapshot?.state.section;
  if (!isSectionDialog(d)) return null;
  if (last?.d !== d || last.on !== on) last = { d, on, preview: sectionPreview(d, on) };
  return last.preview;
}

/** The section the view is cut by now; null when nothing is cut. */
export function shownSection(s: Shows): SectionState | null {
  const state = dialogPreview(s)?.state ?? designSection(s.snapshot);
  return sectionOn(state) ? state : null;
}

type Design = Pick<AppState, "snapshot" | "dialog" | "meshes" | "hiddenBodies">;
let cut: { readonly of: Design; readonly section: SectionState | null; readonly scene: ViewScene } | null = null;
/** The committed bodies as the view shows them, cut: what the pointer picks. Kept until one of them changes. */
export function cutDesign(s: Design): ViewScene {
  const section = shownSection(s);
  if (cut?.section === section && cut.of.snapshot === s.snapshot && cut.of.meshes === s.meshes && cut.of.hiddenBodies === s.hiddenBodies) return cut.scene;
  const scene = sectionedScene({ snapshot: s.snapshot, meshes: s.meshes, hiddenBodies: s.hiddenBodies }, section);
  cut = { of: s, section, scene };
  return scene;
}
