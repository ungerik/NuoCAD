// Global keys (ui-egui toolbar.rs:1376-1453, keymap.rs, navigation.rs:184-221): ignored while a text field has focus.
// S opens the S box at the pointer; Shift+R repeats the last tool or dialog; Esc finishes the tool, else cancels the
// dialog, else clears the selection, and with "Double Esc finishes the sketch" on (off by default) a second Esc within
// ESCAPE_TWICE_MS finishes the open sketch (a blank one, nothing left in it, is taken away instead); Enter edits the selected feature outside a sketch; command keys start their command; arrows turn the view 15° (Shift 90°), and held
// past a tap keep turning it at a steady rate (upstream #4090); Ctrl+arrows pan at once; an open menu or a focused
// window keeps the arrows.
// Ctrl+A selects all (selectAll.ts); Esc first ends a nav-bar mode. Ctrl+S saves (Ctrl+Shift+S: Save As…), Ctrl+O loads and Ctrl+N starts a new design, Ctrl+, opens Preferences, from a text field too, before the
// browser saves or opens a page; leaving the page asks first while the design has changes its file does not hold.

import { escapeSketch, escapeTwice, otherKey, repeatLast, start } from "./actions";
import { COMMANDS, IMPLEMENTED } from "./commands";
import { SHOW_UNPORTED } from "./unported";
import { openPreferences } from "./dialogs/prefsPages";
import { inViewer } from "./inViewer";
import { anyModalOpen } from "./modals";
import { useStorageDialog } from "./dialogs/storageState";
import { useExporting } from "./exporting";
import { prefs } from "./prefs";
import { editFeature } from "./shell/Browser";
import { bodiesMadeBy } from "./shell/features";
import { endRunningCommand } from "./shell/Toolbar";
import { dropPendingDimensionEdit, useDimEdit } from "./sketch/SketchOverlay";
import { resetToolPending, shiftChanged, toolEscape, undoSplinePoint } from "./sketch/tools";
import { dragCancel } from "./sketch/drag";
import { deleteJoints, editJoint, selectedJoints, toggleJoints, useJoints } from "./joints";
import { canvasDragCancel } from "./viewport/canvasPick";
import { partDragCancel } from "./viewport/partDrag";
import { boxCancel } from "./viewport/boxSelect";
import { cancelFeatureDrag, hideFeatureDims } from "./viewport/featureDims";
import { deleteCanvases, selectedCanvases, setCanvasVisible, useCanvasRename } from "./canvasActions";
import { datumById, deleteDatum, isStepSel, selectedDatums, useDatumRename } from "./planeActions";
import { renameSectionRow, toggleSectionRow } from "./section/actions";
import { closeSectionCard } from "./section/SectionStatus";
import { loadCommand, newDesign, saveAsCommand, saveCommand } from "./file";
import { pause, play, stopReplay } from "./replay";
import { unsaved, useStore } from "./store";
import { voiceBusy } from "./voice";
import { camera, pan } from "./viewport/camera";
import { arrowTurn } from "./viewport/navigation";
import { pickedPlaces } from "./picked";
import { removePlacements } from "./shell/itemMenus";
import { deleteSketchSelection, fitView } from "./viewport/Viewport";
import { view } from "./viewport/view";
import { useNavMode } from "./viewport/NavBar";
import { selectAll } from "./selectAll";
import { designView } from "./viewport/designViews";
import { REPORT_CLASS, WINDOW_CLASS } from "./shell/focus";

let pointer = { x: innerWidth / 2, y: innerHeight / 2 };

/** Where the pointer last was in the window (a menu a key or a button opens goes there). */
export function pointerAt(): { x: number; y: number } {
  return pointer;
}
const MODIFIERS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/** A press shorter than this is one animated step; held longer, an arrow turns the view continuously (navigation.rs
 *  TAP_SECONDS). */
export const TAP_MS = 150;
/** How fast a held arrow turns the view, in degrees per second (Shift: twice as fast). */
export const HOLD_DEG_PER_S = 90;

/** An arrow turning the view that is still down (ViewportState::key_hold). */
let hold: { key: string; shift: boolean; since: number; last: number } | null = null;

/** One frame of a held arrow (navigation.rs step_key_hold): past a tap it turns the view by the frame's time. The turn
 *  moves where the tap's step is going rather than cancelling it (upstream cancels it, so a press just past a tap
 *  ended short of its step), so a press is one step plus the steady turn. Returns whether an arrow is still held. */
export function stepKeyHold(now: number): boolean {
  if (!hold) return false;
  const dt = Math.min(0.1, Math.max(0, (now - hold.last) / 1000));
  hold.last = now;
  if (now - hold.since < TAP_MS || dt <= 0) return true;
  camera.retarget(arrowTurn(camera.goal(), hold.key, (hold.shift ? 2 : 1) * HOLD_DEG_PER_S * dt));
  return true;
}

/** Whether the view keys are not ours (view_keys_blocked): a text field, the S box, a menu or a modal window has the
 *  keyboard, or a window beside the command dialog or anything in a dialog has the focus (upstream #33315). A window takes
 *  the focus when it opens or is pressed, and a click in the view takes it away; the command dialog itself, focused as it
 *  opens, leaves the view its keys. */
function keysElsewhere(): boolean {
  const t = typeof document === "undefined" ? null : document.activeElement;
  const s = useStore.getState();
  const field = Boolean(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT"));
  const inWindow = Boolean(t?.closest?.(`.${WINDOW_CLASS}, .${REPORT_CLASS}, .dialog :focus`));
  return field || inWindow || s.sbox !== null || s.menus > 0 || anyModalOpen();
}

function startHold(key: string, shift: boolean, now: number): void {
  const h = (hold = { key, shift, since: now, last: now });
  const raf = globalThis.requestAnimationFrame;
  if (!raf) return;
  const frame = (t: number) => {
    if (hold !== h) return;
    if (keysElsewhere()) return void (hold = null);
    stepKeyHold(t);
    raf(frame);
  };
  raf(frame);
}

export function installKeys(): () => void {
  const move = (e: PointerEvent) => (pointer = { x: e.clientX, y: e.clientY });
  // The file keys, also from a text field or a box that keeps its keys to itself (a value box, the S box): this listener
  // runs in the capture phase, first. preventDefault keeps the browser from saving the page (S) or opening a file (O);
  // Chrome keeps Ctrl+N for a new window, so New Design is in the File menu.
  const fileKey = (e: KeyboardEvent) => {
    if (inViewer(e) || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    // Ctrl+, opens Preferences (prefs.rs; NuoCAD › Preferences… names the key), also from a field.
    const run = k === "s" ? (e.shiftKey ? saveAsCommand : saveCommand) : e.shiftKey ? null : k === "o" ? loadCommand : k === "n" ? newDesign : k === "," ? () => openPreferences() : null;
    if (!run) return;
    e.preventDefault();
    // Not behind any modal window (Preferences, Demos, About, MCP Tutorial, the storage Save and Open dialogs): Ctrl+,
    // there would start Preferences over at its first page. This listener runs before the windows' own, so they cannot stop it.
    if (!e.repeat && !anyModalOpen()) void run();
  };
  const WINDOW_KEYS = new Set(["Escape", "Enter", "Delete", "Backspace", " "]);
  const key = (e: KeyboardEvent) => {
    if (inViewer(e)) return;
    if (useStorageDialog.getState().dialog) return;
    const s = useStore.getState();
    const t = e.target as HTMLElement;
    if (
      t.tagName === "INPUT" ||
      t.tagName === "TEXTAREA" ||
      t.tagName === "SELECT" ||
      t.isContentEditable ||
      Boolean(t.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'))
    ) {
      return;
    }
    // Esc, Enter, Delete and Space pressed in a window beside the command dialog (Design Properties) are that window's (its
    // Frame handles Esc and Enter, Space presses its focused button): Esc there must not also close the command dialog,
    // nor Delete retract the selected feature. Undo, the view keys and the tool keys still reach the app.
    if (WINDOW_KEYS.has(e.key) && t.closest?.(`.${WINDOW_CLASS}`)) return;
    if (e.key === "Shift" && !e.repeat) shiftChanged(true);
    // Only Esc pressed twice in a row finishes a sketch: any other key in between resets it (modifiers alone are not keys).
    if (e.key !== "Escape" && !MODIFIERS.has(e.key)) otherKey();
    const mod = e.ctrlKey || e.metaKey;
    // A key released while Cmd is down sends no keyup (macOS): a held arrow ends when Cmd or Ctrl goes down.
    if (e.key === "Meta" || e.key === "Control") hold = null;
    // A held key repeats: undo, redo, delete and command keys act once per press.
    if (mod && e.key.toLowerCase() === "z") return e.preventDefault(), void (e.repeat || start(e.shiftKey ? "edit.redo" : "edit.undo"));
    if (mod && e.key.toLowerCase() === "y") return e.preventDefault(), void (e.repeat || start("edit.redo"));
    // Select All (upstream #18329); the browser would select the page's text.
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") return e.preventDefault(), void (e.repeat || selectAll());
    // Ctrl/Cmd+1…7 turn the view to Front … Isometric (upstream 8cbde001, #5058). Chrome keeps Cmd+1…8 for its tabs
    // on macOS, so there Ctrl is the key that reaches the page.
    if (mod && !e.shiftKey && !e.altKey && /^[1-7]$/.test(e.key)) {
      e.preventDefault();
      if (!e.repeat) camera.animateTo(designView(camera.goal(), Number(e.key) - 1));
      return;
    }
    if (mod && e.key.startsWith("Arrow")) {
      if (keysElsewhere()) return;
      e.preventDefault();
      // A pan applies at once, as upstream's camera_motion does (orbit, pan and zoom are instant; view changes glide).
      const k = 0.1 * view.height;
      const dx = e.key === "ArrowLeft" ? -k : e.key === "ArrowRight" ? k : 0, dy = e.key === "ArrowUp" ? -k : e.key === "ArrowDown" ? k : 0;
      return camera.set(pan(camera.get(), dx, dy, view.height));
    }
    if (mod || e.altKey) return;
    switch (e.key) {
      case "Escape":
        dropPendingDimensionEdit();
        // A nav-bar Orbit, Pan or Zoom mode ends first; the next Esc reaches the tool or dialog (upstream #4233).
        if (useNavMode.getState().mode) return useNavMode.setState({ mode: null });
        if (s.replay && !s.dialog && !s.sbox) return void stopReplay();
        if (dragCancel()) return; // the drag is dropped; the geometry stays where it was
        if (canvasDragCancel()) return; // a canvas being dragged stays where it was
        if (partDragCancel()) return; // so does a part dragged within its joints
        if (cancelFeatureDrag()) return; // a value being dragged on the model stays as it was
        if (boxCancel()) return; // a box being dragged selects nothing
        if (s.sbox) return s.openSBox(null);
        if (useDimEdit.getState().id) return useDimEdit.setState({ id: null });
        // A quick second press in a sketch finishes it; not while a tool is still out (its first Esc only dropped its
        // pending points): this press puts it down, and the next quick one finishes (toolbar.rs shortcuts).
        // Preferences › Sketch › "Double Esc finishes the sketch" off (the default since upstream f44cc19ede): Esc never
        // leaves it (toolbar.rs, upstream 6f5894683).
        if (!e.repeat && escapeTwice(e.timeStamp ?? performance.now()) && prefs().escape_twice_finishes_sketch && !s.tool && !s.dialog && s.snapshot?.state.activeSketch != null) return otherKey(), void escapeSketch();
        if (s.tool) return toolEscape();
        if (s.dialog) return void (s.busy || s.cancelDialog()); // an applied edit in flight is not cancelled
        if (closeSectionCard()) return;
        hideFeatureDims();
        return s.select(null);
      case " ":
        // Space stops a replay (a demo) where it is, and plays it on; not on a focused button, which Space clicks, and not
        // while Export Video records it (the replay bar locks its playback then too; End Replay cancels the export).
        if (!s.replay || s.dialog || t.tagName === "BUTTON" || e.repeat || useExporting.getState()) return;
        e.preventDefault();
        return s.replay.playing ? pause() : void play();
      case "s":
      case "S":
        if (e.shiftKey) return;
        e.preventDefault();
        return s.openSBox(pointer);
      case "F6":
        e.preventDefault();
        return fitView();
      case "R":
      case "r":
        // Shift+R repeats the last tool or dialog (keymap.rs REPEAT_KEY, upstream #3045); R alone is the rectangle.
        if (!e.shiftKey) break;
        e.preventDefault();
        if (!e.repeat) repeatLast();
        return;
      case "Delete":
      case "Backspace": {
        // A dialog's picks are not the selection: Delete there must not retract the feature it edits.
        if (e.repeat || s.dialog) return;
        // A spline being drawn takes back its last point before anything is deleted (tools.rs undo_spline_point).
        if (e.key === "Backspace" && undoSplinePoint()) return;
        // Sketch entities first: Delete removes them from the open sketch (selection.delete upstream).
        if (s.selection.some((x) => x.kind === "skpoint" || x.kind === "skcurve" || x.kind === "skcons")) return resetToolPending(), void deleteSketchSelection();
        // A line's midpoint alone is no entity to delete: says so rather than nothing (upstream delete.rs skips it).
        if (s.selection.some((x) => x.kind === "skmid")) return s.say("A midpoint belongs to its line: select the line itself to delete it");
        // Canvases picked: canvas.delete, the locked ones left out (upstream delete.rs `canvases`).
        const canvases = selectedCanvases();
        if (canvases.length) return void deleteCanvases(canvases.map((c) => c.id));
        const joints = selectedJoints();
        if (joints.length) return resetToolPending(), void deleteJoints(joints);
        // What belongs to a finished sketch goes with it, a placement alone (upstream delete.rs).
        const places = pickedPlaces(s.selection, s.snapshot);
        if (places.length) return resetToolPending(), void removePlacements(places.map((p) => p.occurrence));
        if (s.selection.some((x) => x.kind === "region")) return s.say("A profile goes with its sketch: edit the sketch to delete a region, or select the body's faces", true);
        if (s.selection.some((x) => x.kind === "excurve" || x.kind === "expoint")) return s.say("Edit the source sketch to delete its geometry", true);
        const f = s.selection.find(isStepSel);
        if (f) resetToolPending(), void (datumById(f.step) ? deleteDatum(f.step) : s.mutate({ op: "retract", stepId: f.step }, "delete the selected feature"));
        return;
      }
      case "F2": {
        // Rename the canvas, the construction geometry or the saved section picked (upstream's F2), in its browser row.
        if (renameSectionRow(!e.repeat && !s.dialog)) return e.preventDefault();
        const joint = selectedJoints().at(-1);
        if (joint && !e.repeat && !s.dialog) return e.preventDefault(), useJoints.setState({ renaming: joint });
        const c = selectedCanvases().at(-1);
        const datum = c ? undefined : selectedDatums().at(-1);
        if ((!c && !datum) || e.repeat || s.dialog) return;
        e.preventDefault();
        if (!c) return useDatumRename.setState({ id: datum!.id });
        return useCanvasRename.setState({ id: c.id });
      }
      case "v":
      case "V": {
        // Show/Hide the canvases picked (upstream's V), and the bodies the picked Features rows made (upstream dd4a40b25c,
        // #31675): hidden all when any shows, else shown; and the row picked in the Analysis folder. With none picked V is no key of NuoCAD's.
        if (!e.shiftKey && toggleSectionRow(!e.repeat && !s.dialog)) return e.preventDefault();
        const picked = selectedCanvases();
        const made = s.snapshot ? bodiesMadeBy(s.snapshot, s.selection.flatMap((x) => (x.kind === "feature" ? [x.step] : []))) : [];
        const planes = selectedDatums().map((p) => p.id), joints = selectedJoints();
        if ((!picked.length && !made.length && !planes.length && !joints.length) || e.shiftKey) break;
        e.preventDefault();
        if (e.repeat || s.dialog) return;
        for (const c of picked) void setCanvasVisible(c.id, !c.visible);
        if (joints.length) toggleJoints(joints);
        const hide = made.some((b) => !s.hiddenBodies.has(b));
        for (const b of made) if (s.hiddenBodies.has(b) !== hide) s.toggleBody(b);
        const hidePlanes = planes.some((id) => !s.hiddenPlanes.has(id));
        for (const id of planes) if (s.hiddenPlanes.has(id) !== hidePlanes) s.togglePlane(id);
        return;
      }
      case "Enter": {
        // Outside a sketch only: in one, Enter belongs to the tool and its boxes (upstream binds no Edit Feature to it),
        // and Edit Feature would finish the sketch. Held, it opens the dialog once.
        const joint = selectedJoints()[0];
        if (joint && !e.repeat && !s.dialog && s.snapshot?.state.activeSketch == null) return void editJoint(joint);
        const f = s.selection.find(isStepSel);
        if (f && !e.repeat && !s.dialog && s.snapshot?.state.activeSketch == null) void editFeature(f.step);
        return;
      }
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown": {
        // An open menu or a window with the focus has the arrows.
        if (keysElsewhere()) return;
        e.preventDefault();
        // The browser's key repeat does nothing: a held arrow turns the view at its own rate (stepKeyHold).
        if (e.repeat) return;
        // A tap turns from where a step in flight is going, so taps add up in the one animation.
        // Upright, left and right turn about the up axis and up raises the eye; rolled, they follow the screen
        // (navigation.ts arrowTurn, view_navigation.rs turn).
        camera.animateTo(arrowTurn(camera.goal(), e.key, e.shiftKey ? 90 : 15));
        return startHold(e.key, e.shiftKey, e.timeStamp ?? performance.now());
      }
    }
    // Command keys (CommandSpec .key): a sketch tool's key outside a sketch starts Create Sketch first (keymap.rs:114-134).
    const pick = commandForKey(e.key, s.snapshot?.state.activeSketch != null);
    if (pick) {
      e.preventDefault();
      // Pressed again, the running tool or dialog's key closes it (upstream #18071); a held key does nothing more.
      if (!e.repeat && !endRunningCommand(pick.id, "key")) void start(pick.id);
    }
  };
  // The other Shift may still be held; a window that loses focus gets no keyup, so Shift counts as released.
  const up = (e: KeyboardEvent) => {
    if (e.key === "Shift") shiftChanged(e.shiftKey);
    if (e.key === hold?.key || e.key === "Meta") hold = null;
  };
  const blur = () => {
    shiftChanged(false);
    hold = null;
  };
  // The design lives in the runtime until it is saved: a reload or a closed tab asks first while it has unsaved changes,
  // a voice note being recorded included.
  const leave = (e: BeforeUnloadEvent) => {
    if (unsaved(useStore.getState()) || voiceBusy()) e.preventDefault();
  };
  addEventListener("pointermove", move, true);
  addEventListener("keydown", fileKey, true);
  addEventListener("keydown", key);
  addEventListener("keyup", up);
  addEventListener("blur", blur);
  addEventListener("beforeunload", leave);
  return () => {
    removeEventListener("pointermove", move, true);
    removeEventListener("keydown", fileKey, true);
    removeEventListener("keydown", key);
    removeEventListener("keyup", up);
    removeEventListener("blur", blur);
    removeEventListener("beforeunload", leave);
  };
}

/** Whether a command's key runs in a sketch and in the model alike when Preferences keeps their keys apart (keymap.rs
 *  runs_everywhere): one on no tab, and inspecting, views and files wherever their buttons sit (Measure's I). */
function runsEverywhere(c: (typeof COMMANDS)[number]): boolean {
  return !c.tab || ["inspect.", "view.", "file."].some((p) => c.id.startsWith(p));
}

/** The command a key runs (keymap.rs command_for): one of the mode the view is in (a sketch command while a sketch is
 *  open, a model command otherwise) before any other. With Preferences › Shortcuts › "Keep model keys out of sketches"
 *  on (upstream 6be5be7f0, #7675), only one of that mode or one that works everywhere: a model command's key pressed in
 *  a sketch (E, F) runs nothing, nor a sketch tool's in the model. */
export function commandForKey(key: string, sketching: boolean, keysOnly = prefs().sketch_keys_only): (typeof COMMANDS)[number] | undefined {
  const k = key.toUpperCase();
  const bound = COMMANDS.filter((c) => c.shortcut === k);
  const mine = bound.find((c) => (c.tab === "SKETCH") === sketching);
  const pick = keysOnly ? (mine ?? bound.find(runsEverywhere)) : (mine ?? bound[0]);
  return pick && (SHOW_UNPORTED || IMPLEMENTED.has(pick.id)) ? pick : undefined;
}
