// Global keys (ui-egui toolbar.rs:1376-1453, keymap.rs, navigation.rs:184-221): ignored while a text field has focus.
// S opens the S box at the pointer; Shift+R repeats the last tool or dialog; Esc finishes the tool, else cancels the
// dialog, else clears the selection, and a second Esc within ESCAPE_TWICE_MS finishes the open sketch (one nothing was
// drawn in is retracted instead); command keys start their command; arrows turn the view 15° (Shift 90°).

import { escapeSketch, escapeTwice, otherKey, repeatLast, start } from "./actions";
import { COMMANDS } from "./commands";
import { editFeature } from "./shell/Browser";
import { useDimEdit } from "./sketch/SketchOverlay";
import { resetToolPending, shiftChanged, toolEscape } from "./sketch/tools";
import { useStore } from "./store";
import { camera, orbit, ORBIT_RAD_PER_PX, pan } from "./viewport/camera";
import { deleteSketchSelection, fitView } from "./viewport/Viewport";
import { view } from "./viewport/view";

let pointer = { x: innerWidth / 2, y: innerHeight / 2 };
const MODIFIERS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

export function installKeys(): () => void {
  const move = (e: PointerEvent) => (pointer = { x: e.clientX, y: e.clientY });
  const key = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
    const s = useStore.getState();
    if (e.key === "Shift" && !e.repeat) shiftChanged(true);
    // Only Esc pressed twice in a row finishes a sketch: any other key in between resets it (modifiers alone are not keys).
    if (e.key !== "Escape" && !MODIFIERS.has(e.key)) otherKey();
    const mod = e.ctrlKey || e.metaKey;
    // A held key repeats: undo, redo, delete and command keys act once per press.
    if (mod && e.key.toLowerCase() === "z") return e.preventDefault(), void (e.repeat || start(e.shiftKey ? "edit.redo" : "edit.undo"));
    if (mod && e.key.toLowerCase() === "y") return e.preventDefault(), void (e.repeat || start("edit.redo"));
    if (mod && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const k = 0.1 * view.height;
      const dx = e.key === "ArrowLeft" ? -k : e.key === "ArrowRight" ? k : 0, dy = e.key === "ArrowUp" ? -k : e.key === "ArrowDown" ? k : 0;
      return camera.animateTo(pan(camera.get(), dx, dy, view.height));
    }
    if (mod || e.altKey) return;
    switch (e.key) {
      case "Escape":
        if (s.sbox) return s.openSBox(null);
        if (useDimEdit.getState().id) return useDimEdit.setState({ id: null });
        // A quick second press in a sketch finishes it; not while a tool is still out (its first Esc only dropped its
        // pending points): this press puts it down, and the next quick one finishes (toolbar.rs shortcuts).
        if (!e.repeat && escapeTwice(e.timeStamp ?? performance.now()) && !s.tool && !s.dialog && s.snapshot?.state.activeSketch != null) return otherKey(), void escapeSketch();
        if (s.tool) return toolEscape();
        if (s.dialog) return void (s.busy || s.openDialog(null)); // an applied edit in flight is not cancelled
        return s.select(null);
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
        // Sketch entities first: Delete removes them from the open sketch (selection.delete upstream).
        if (s.selection.some((x) => x.kind === "skpoint" || x.kind === "skcurve" || x.kind === "skcons")) return resetToolPending(), void deleteSketchSelection();
        const f = s.selection.find((x) => x.kind === "feature");
        if (f && f.kind === "feature") resetToolPending(), void s.mutate({ op: "retract", stepId: f.step }, "delete the selected feature");
        return;
      }
      case "Enter": {
        const f = s.selection.find((x) => x.kind === "feature");
        if (f && f.kind === "feature" && !s.dialog) void editFeature(f.step);
        return;
      }
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown": {
        e.preventDefault();
        const a = ((e.shiftKey ? 90 : 15) * Math.PI) / 180 / ORBIT_RAD_PER_PX; // pixels of orbit for 15° or 90°
        const dx = e.key === "ArrowLeft" ? -a : e.key === "ArrowRight" ? a : 0;
        const dy = e.key === "ArrowUp" ? -a : e.key === "ArrowDown" ? a : 0;
        return camera.animateTo(orbit(camera.get(), dx, dy));
      }
    }
    // Command keys (CommandSpec .key): a sketch tool's key outside a sketch starts Create Sketch first (keymap.rs:114-134).
    const sketching = s.snapshot?.state.activeSketch != null;
    const k = e.key.toUpperCase();
    const hit = COMMANDS.find((c) => c.shortcut === k);
    const pick = sketching ? COMMANDS.find((c) => c.shortcut === k && c.tab === "SKETCH") ?? hit : COMMANDS.find((c) => c.shortcut === k && c.tab !== "SKETCH") ?? hit;
    if (pick) {
      e.preventDefault();
      if (!e.repeat) void start(pick.id);
    }
  };
  // The other Shift may still be held; a window that loses focus gets no keyup, so Shift counts as released.
  const up = (e: KeyboardEvent) => {
    if (e.key === "Shift") shiftChanged(e.shiftKey);
  };
  const blur = () => shiftChanged(false);
  addEventListener("pointermove", move, true);
  addEventListener("keydown", key);
  addEventListener("keyup", up);
  addEventListener("blur", blur);
  return () => {
    removeEventListener("pointermove", move, true);
    removeEventListener("keydown", key);
    removeEventListener("keyup", up);
    removeEventListener("blur", blur);
  };
}
